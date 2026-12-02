"""Vaasal — FastAPI application.

REST API backing the Vaasal grocery app: auth, catalog, merchants,
subscription plans, riders, and orders (with live delivery stage updates).
Also serves the static front-end so everything runs from one origin.
"""
import os
import re
import time
import uuid
import random
from datetime import datetime
from typing import Optional, List

from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from fastapi.responses import JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import engine, get_db, SessionLocal
import models
import schemas
import geo
import services
import migrate
from deps import current_user, require_user, require_role, require_perm, my_merchant, my_rider, get_order_for, STORE_ROLES, ADMIN_ROLES
import rbac
from geo import rider_serves
from auth import hash_password, verify_password, create_token
import seed as seed_module
import extras
import recovery
import billing
import admin_api
import ledger
import catalog_api
import settings_api
import user_admin
import identity
import settings_service
import notifier

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.dirname(BASE_DIR)  # project root (index.html, js/, styles.css)
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

STAGES = ["placed", "packing", "out", "delivered"]   # legacy stage -> status names

app = FastAPI(title="Vaasal API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def no_stale_frontend(request: Request, call_next):
    """Front-end files are revalidated on every load (ETag keeps this cheap), so a
    normal refresh always picks up a new release instead of a cached old script."""
    response = await call_next(request)
    p = request.url.path
    if p == "/" or p == "/index.html" or p == "/styles.css" or p.startswith(("/js/", "/assets/")):
        response.headers["Cache-Control"] = "no-cache"
    return response


MAINTENANCE_OPEN = ("/api/config/public", "/api/health", "/api/auth/")


@app.middleware("http")
async def maintenance_mode(request: Request, call_next):
    """Maintenance mode (Settings → Application): only Super Admin / Admin may use the API."""
    p = request.url.path
    if p.startswith("/api/") and not p.startswith(MAINTENANCE_OPEN):
        db = SessionLocal()
        try:
            g = settings_service.get(db, "general")
        finally:
            db.close()
        if g.get("maintenance_mode"):
            from auth import decode_token
            tok = (request.headers.get("authorization") or "").split(" ", 1)[-1]
            payload = decode_token(tok) if tok else None
            if not payload or payload.get("role") not in ("admin", "superadmin"):
                return JSONResponse(status_code=503, content={"detail": g.get("maintenance_message") or "Under maintenance"}, headers={"X-Maintenance": "1"})
    return await call_next(request)


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    """Return a readable `detail` string (plus per-field errors) instead of
    pydantic's raw list so the UI can show meaningful messages."""
    errors = {}
    msgs = []
    for e in exc.errors():
        loc = [str(p) for p in e.get("loc", []) if p != "body"]
        field = ".".join(loc)
        msg = str(e.get("msg", "Invalid value"))
        msg = re.sub(r"^Value error, ", "", msg)
        errors[field] = msg
        msgs.append(msg)
    return JSONResponse(status_code=422, content={"detail": msgs[0] if msgs else "Invalid request",
                                                  "errors": errors})


@app.on_event("startup")
def startup():
    migrate.upgrade_schema()
    db = SessionLocal()
    try:
        empty = db.query(models.Plan).count() == 0
    finally:
        db.close()
    if empty:
        seed_module.run()           # first run: seed demo data
    else:
        migrate.run()               # existing DB: upgrade in place
    from migrations import cr11
    print("[migrate] CR-11:", cr11.apply(engine, SessionLocal))
    db = SessionLocal()
    try:
        billing.ensure_defaults(db)
        for m in db.query(models.Merchant).all():
            services.sync_subscription(db, m)
        db.commit()
    finally:
        db.close()
    import scheduler
    scheduler.start()


# ============================================================
# AUTH
# ============================================================
def auth_out(user: models.User, token: str) -> schemas.AuthOut:
    return schemas.AuthOut(
        token=token, role=user.role, name=user.name, email=user.email,
        merchant_id=user.merchant_id, rider_id=user.rider_id,
        address=user.address or "", area=user.area or "", phone=user.phone or "",
        favorite_shop=user.favorite_shop, pincode=user.pincode, lat=user.lat, lng=user.lng,
        permissions=sorted(_perms_for(user)), role_label=rbac.ROLE_LABELS.get(user.role, user.role),
        store_name=_store_name(user),
    )


def _perms_for(user: models.User):
    db = SessionLocal()
    try:
        return rbac.permissions_of(db, user)
    finally:
        db.close()


def _store_name(user: models.User) -> str:
    if not user.merchant_id:
        return ""
    db = SessionLocal()
    try:
        m = db.query(models.Merchant).get(user.merchant_id)
        return m.name if m else ""
    finally:
        db.close()


REMEMBER_TTL, SESSION_TTL = 60 * 60 * 24 * 30, 60 * 60 * 24


def _token(user, remember: bool = False):
    return create_token({"uid": user.id, "role": user.role, "tv": user.token_version or 0, "rm": 1 if remember else 0},
                        REMEMBER_TTL if remember else SESSION_TTL)


def _remembered(request: Request) -> bool:
    from auth import decode_token
    p = decode_token((request.headers.get("authorization") or "").split(" ", 1)[-1] or "")
    return bool(p and p.get("rm"))


EMAIL_OK = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def classify_identifier(raw: str):
    """The same box accepts a mobile number or an e-mail. Returns ("email", value) or ("phone", 10 digits)."""
    v = (raw or "").strip()
    if not v:
        raise HTTPException(status_code=422, detail="Enter your registered mobile number or email address")
    if "@" in v:
        v = v.lower()
        if not EMAIL_OK.match(v):
            raise HTTPException(status_code=422, detail="Enter a valid email address")
        return "email", v
    if re.search(r"[A-Za-z]", v) or re.search(r"[^\d\s+\-()]", v):
        raise HTTPException(status_code=422, detail="Enter a valid mobile number or email address")
    d = re.sub(r"\D", "", v)
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    if not re.match(r"^[6-9]\d{9}$", d):
        raise HTTPException(status_code=422, detail="Enter a valid 10-digit mobile number")
    return "phone", d


# The four login categories on the sign-in screen and the account roles each one accepts.
LOGIN_CATEGORIES = {
    "customer": ("customer",),
    "merchant": ("merchant", "staff"),      # staff sign in through their merchant's category
    "rider": ("rider",),
    "admin": ("admin", "superadmin"),
}
CATEGORY_NAMES = {"customer": "Customer", "merchant": "Merchant", "rider": "Delivery Partner", "admin": "Admin"}


@app.post("/api/auth/login", response_model=schemas.AuthOut)
def login(body: schemas.LoginIn, db: Session = Depends(get_db)):
    kind, value = classify_identifier(body.identifier or body.email)
    q = db.query(models.User)
    cands = q.filter(models.User.email == value).all() if kind == "email" else q.filter(models.User.phone_norm == value).all()
    if body.role:
        if body.role not in LOGIN_CATEGORIES:
            raise HTTPException(status_code=422, detail="Choose Customer, Merchant, Delivery Partner or Admin")
        in_cat = [u for u in cands if u.role in LOGIN_CATEGORIES[body.role]]
        cands = in_cat or cands                      # fall through to the "wrong category" message below
    matches = [u for u in cands if verify_password(body.password, u.password_hash)]
    if not cands:
        verify_password(body.password, "pbkdf2_sha256$120000$00$00")          # keep timing similar for unknown accounts
    if not matches:
        raise HTTPException(status_code=401, detail="Invalid credentials. Check your %s and password." % ("email address" if kind == "email" else "mobile number"))
    if len(matches) > 1:
        raise HTTPException(status_code=409, detail="More than one account uses this mobile number. Please sign in with your email address.")
    user = matches[0]
    if body.role and user.role not in LOGIN_CATEGORIES[body.role]:
        own = next((c for c, roles in LOGIN_CATEGORIES.items() if user.role in roles), user.role)
        raise HTTPException(status_code=403,
                            detail="This is a %s account. Please choose the %s category to sign in." % (
                                CATEGORY_NAMES.get(own, own), CATEGORY_NAMES.get(own, own)))
    if (user.status or "active") != "active":
        raise HTTPException(status_code=403, detail="This account is %s. Contact your administrator." % (user.status or "inactive"))
    user.last_login = services.now_str()
    db.commit()
    return auth_out(user, _token(user, body.remember))


@app.post("/api/auth/signup", response_model=schemas.AuthOut)
def signup(body: schemas.SignupIn, request: Request, db: Session = Depends(get_db)):
    """Self-registration for customers, merchants and delivery partners.
    Admin accounts can never be created here."""
    request_ip = request.client.host if request.client else ""
    if body.role == "rider":
        raise HTTPException(status_code=403, detail="Delivery partners can only be registered by an authorised Merchant. Please contact your store.")
    if body.role == "staff":
        raise HTTPException(status_code=403, detail="Staff accounts can only be registered by their Merchant.")
    if body.role in ("admin", "superadmin"):
        raise HTTPException(status_code=403, detail="Admin accounts can only be created by the Super Admin.")
    if body.role not in ("customer", "merchant"):
        raise HTTPException(status_code=403, detail="This account type cannot self-register")
    email = body.email
    if db.query(models.User).filter(models.User.email == email).first():
        raise HTTPException(status_code=409, detail="Email already registered")
    identity.ensure_unique(db, phone=body.phone)
    name = re.sub(r"\s+", " ", body.name.strip())
    if len(name) < 2:
        raise HTTPException(status_code=422, detail="Enter your full name")
    try:
        phone = schemas._phone_ok(body.phone)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    pincode = (body.pincode or "").strip()
    if body.role != "admin" and not geo.valid_pincode(pincode):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")

    user = models.User(email=email, name=name, role=body.role, phone=phone,
                       password_hash=hash_password(body.password), pincode=pincode,
                       address=body.address.strip(), area=body.area.strip())
    pt = geo.pin_point(db, pincode)
    if pt:
        user.lat, user.lng = pt
    pin_row = db.query(models.Pincode).get(pincode)
    if not user.area and pin_row:
        user.area = pin_row.area

    if body.role == "customer":
        if len(body.address.strip()) < 5:
            raise HTTPException(status_code=422, detail="Enter your delivery address (door no, street)")
        db.add(user)
        db.flush()
        db.add(models.Address(user_id=user.id, label="Home", name=name, phone=phone,
                              line1=user.address, area=user.area, pincode=pincode,
                              lat=user.lat, lng=user.lng, is_default=True))
    elif body.role == "merchant":
        store = re.sub(r"\s+", " ", (body.store_name or "").strip())
        if len(store) < 3:
            raise HTTPException(status_code=422, detail="Enter your store name")
        code = (body.short_code or "").strip().upper()
        if code:
            if not services.SHORT_CODE_RE.match(code):
                raise HTTPException(status_code=422, detail="Short code must be 2-6 letters/digits (e.g. SGPS)")
            if db.query(models.Merchant).filter(models.Merchant.short_code == code).first():
                raise HTTPException(status_code=409, detail="That store short code is already taken")
        else:
            code = services.suggest_short_code(db, store)
        cur_terms = billing.current_terms(db)
        if not body.accept_terms or (cur_terms and body.terms_version and body.terms_version != cur_terms.version):
            raise HTTPException(status_code=422, detail="Please read and accept the Merchant Terms & Conditions to register")
        free = db.query(models.Plan).get("p0")
        mid = "m" + uuid.uuid4().hex[:10]
        m = models.Merchant(
            id=mid, name=store, owner=name, area=user.area, phone=phone, status="trial",
            plan_id=free.id if free else None, joined=datetime.now().strftime("%Y-%m-%d"),
            login_email=email, short_code=code, pincode=pincode, lat=user.lat, lng=user.lng,
            delivery_fee=settings_service.get(db, "delivery")["default_delivery_fee"],
            free_delivery_above=settings_service.get(db, "delivery")["default_free_above"],
            address=body.address.strip() or user.area, email=email,
            state=(pin_row.state if pin_row and pin_row.state else ""))
        if free:
            services.activate_plan(db, m, free, renew_same=False)
            m.status = "trial"
        db.add(m)
        db.flush()
        _default_service_area(db, "merchant", m)
        user.merchant_id = mid
        db.add(user)
        db.flush()
        billing.record_acceptance(db, m.id, user, "signup", cur_terms, request_ip)
    else:  # rider
        rid = "r" + uuid.uuid4().hex[:10]
        r = models.Rider(id=rid, name=name, phone=phone, vehicle=body.vehicle.strip(),
                         zone=user.area, pincode=pincode, lat=user.lat, lng=user.lng, online=True)
        db.add(r)
        db.flush()
        _default_service_area(db, "rider", r)
        user.rider_id = rid
        db.add(user)
    db.commit()
    db.refresh(user)
    return auth_out(user, _token(user))


def _default_service_area(db: Session, owner_type: str, obj, radius_factor: float = 0.6):
    """Seed a new merchant/rider's service area: its own PIN plus the nearest PINs
    inside the service radius (merchants: capped at the plan's delivery-zone limit)."""
    radius = ((getattr(obj, "service_radius_km", None) or 10.0) * radius_factor) if owner_type == "merchant" else 7.0
    limit = None
    if owner_type == "merchant":      # a store starts within its plan's delivery-zone limit
        plan = db.query(models.Plan).get(obj.plan_id) if obj.plan_id else None
        limit = services.plan_limit(plan, "zones")
    for pin in geo.zone_pins(db, obj, radius, limit):
        db.add(models.ServiceArea(owner_type=owner_type, owner_id=obj.id, pincode=pin))


@app.get("/api/auth/me", response_model=schemas.AuthOut)
def me(request: Request, user: models.User = Depends(require_user)):
    return auth_out(user, _token(user, _remembered(request)))


@app.put("/api/auth/profile", response_model=schemas.AuthOut)
def update_profile(body: schemas.ProfileIn, request: Request, db: Session = Depends(get_db),
                   user: models.User = Depends(require_user)):
    if body.name is not None and body.name.strip():
        user.name = body.name.strip()
    if body.address is not None:
        user.address = body.address
    if body.area is not None:
        user.area = body.area
    if body.phone is not None:
        if body.phone.strip():
            try:
                newp = schemas._phone_ok(body.phone)
                identity.ensure_unique(db, phone=newp, exclude_id=user.id)
                user.phone = newp
            except ValueError as e:
                raise HTTPException(status_code=422, detail=str(e))
        else:
            user.phone = ""
    if body.favorite_shop is not None:
        user.favorite_shop = body.favorite_shop or None
    if body.pincode is not None:
        if body.pincode and not geo.valid_pincode(body.pincode):
            raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
        if (body.pincode or None) != user.pincode:
            user.pincode = body.pincode or None
            pt = geo.pin_point(db, user.pincode)
            user.lat, user.lng = (pt if pt else (None, None))
    if body.lat is not None and body.lng is not None:
        user.lat, user.lng = body.lat, body.lng
    db.commit()
    db.refresh(user)
    return auth_out(user, _token(user, _remembered(request)))


# ---------- Login with OTP (by mobile number, all roles) ----------
# In this build there is no SMS provider: the 6-digit code is returned in the
# response as `demo_code` (set VAASAL_DEMO_OTP=0 to hide it and just log it).
OTP_TTL_SECONDS = 300          # default; the Super Admin can change it under Settings → SMS
DEMO_OTP = os.environ.get("VAASAL_DEMO_OTP", "1") != "0"


def _normalize_phone(raw: str) -> str:
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    return digits[-10:] if len(digits) > 10 else digits


def _find_user_by_phone(db: Session, raw_phone: str):
    norm = _normalize_phone(raw_phone)
    if not norm:
        return None
    return db.query(models.User).filter(models.User.phone_norm == norm).order_by(models.User.id).first()


@app.post("/api/auth/otp/request", response_model=schemas.OtpRequestOut)
def otp_request(body: schemas.OtpRequestIn, db: Session = Depends(get_db)):
    norm = _normalize_phone(body.phone)
    if not norm or len(norm) < 10:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit mobile number")
    user = _find_user_by_phone(db, body.phone)
    if not user:
        return schemas.OtpRequestOut(sent=True, phone=body.phone,
                                     message="If an account exists for this number, a code has been sent.")
    ttl = notifier.otp_ttl_seconds(db)
    code = "".join(random.choices("0123456789", k=6))
    db.add(models.OtpCode(phone=norm, code=code, expires_at=int(time.time()) + ttl, used=False))
    db.commit()
    real = notifier.channels_for_otp(db, "phone")
    if real:
        notifier.send_otp("phone", norm, code, ttl // 60)          # delivered by SMS: the code is never echoed back
    print(f"[OTP] login code for {body.phone} ({norm}): {code} (valid {ttl // 60} min){' [sent by SMS]' if real else ''}")
    show = DEMO_OTP and not real
    return schemas.OtpRequestOut(
        sent=True, phone=body.phone, demo_code=code if show else None,
        message="Demo: use the code shown below (also printed in the server log)." if show
        else "A 6-digit code has been sent to your mobile number.",
    )


@app.post("/api/auth/otp/verify", response_model=schemas.AuthOut)
def otp_verify(body: schemas.OtpVerifyIn, db: Session = Depends(get_db)):
    norm = _normalize_phone(body.phone)
    code = body.code.strip()
    now = int(time.time())
    rec = (db.query(models.OtpCode)
           .filter(models.OtpCode.phone == norm, models.OtpCode.code == code,
                   models.OtpCode.used == False)  # noqa: E712
           .order_by(models.OtpCode.id.desc())
           .first())
    if not rec or rec.expires_at < now:
        raise HTTPException(status_code=401, detail="Invalid or expired code")
    user = _find_user_by_phone(db, body.phone)
    if not user:
        raise HTTPException(status_code=404, detail="Account not found for this number")
    if user.role in ADMIN_ROLES:
        raise HTTPException(status_code=403, detail="Admin accounts must sign in with their password.")
    if body.role and user.role not in LOGIN_CATEGORIES.get(body.role, ()):
        own = next((c for c, roles in LOGIN_CATEGORIES.items() if user.role in roles), user.role)
        raise HTTPException(status_code=403, detail="This is a %s account. Please choose the %s category to sign in." % (
            CATEGORY_NAMES.get(own, own), CATEGORY_NAMES.get(own, own)))
    if (user.status or "active") != "active":
        raise HTTPException(status_code=403, detail="This account is %s. Contact your administrator." % (user.status or "inactive"))
    rec.used = True
    user.last_login = services.now_str()
    db.commit()
    return auth_out(user, _token(user))


# ============================================================
# PLANS
# ============================================================
# Plan endpoints (list / create / update / delete / versions) live in billing.py


# ============================================================
# MERCHANTS
# ============================================================
def merchant_out(m: models.Merchant, user: Optional[models.User]) -> dict:
    d = schemas.MerchantOut.model_validate(m).model_dump()
    allowed = user and (user.role == "superadmin" or (user.role == "admin" and "merchants.view" in _perms_for(user))
                        or (user.role in STORE_ROLES and user.merchant_id == m.id))
    if not allowed:
        d["login_email"] = None          # never expose account usernames publicly
        d["gstin"] = d["gstin"] if d.get("gstin") else ""
    return d


@app.get("/api/merchants", response_model=List[schemas.MerchantOut])
def list_merchants(pincode: Optional[str] = None, db: Session = Depends(get_db),
                   user: Optional[models.User] = Depends(current_user)):
    rows = db.query(models.Merchant).all()
    changed = False
    for m in rows:
        changed = services.sync_subscription(db, m) or changed
    if changed:
        db.commit()
    if pincode:
        if not geo.valid_pincode(pincode):
            raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
        target = geo.Point(pincode=pincode)
        pt = geo.pin_point(db, pincode)
        if pt:
            target.lat, target.lng = pt
        rows = [m for m in rows if geo.merchant_serves(db, m, target)[0]]
    return [merchant_out(m, user) for m in rows]


@app.get("/api/merchants/{merchant_id}", response_model=schemas.MerchantOut)
def get_merchant(merchant_id: str, db: Session = Depends(get_db),
                 user: Optional[models.User] = Depends(current_user)):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    return merchant_out(m, user)


def _apply_merchant_geo(db: Session, m: models.Merchant):
    if m.pincode and (m.lat is None or m.lng is None):
        pt = geo.pin_point(db, m.pincode)
        if pt:
            m.lat, m.lng = pt
    if m.pincode and not (m.state or "").strip():          # place of supply for subscription GST
        row = db.query(models.Pincode).get(m.pincode)
        if row and row.state:
            m.state = row.state


def _ensure_code_unique(db: Session, code: Optional[str], exclude_id: Optional[str] = None):
    if not code:
        return
    q = db.query(models.Merchant).filter(models.Merchant.short_code == code)
    if exclude_id:
        q = q.filter(models.Merchant.id != exclude_id)
    if q.first():
        raise HTTPException(status_code=409, detail="That store short code is already taken")


@app.post("/api/merchants", response_model=schemas.MerchantOut)
def create_merchant(body: schemas.MerchantCreate, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("admin"))):
    mid = "m" + uuid.uuid4().hex[:10]
    login_email = (body.login_email or "").strip().lower() or None
    if login_email:
        if not body.password or len(body.password) < 6:
            raise HTTPException(status_code=400, detail="Password (min 6 characters) is required when a login email is given")
        if db.query(models.User).filter(models.User.email == login_email).first():
            raise HTTPException(status_code=409, detail="That login email is already registered")
    _ensure_code_unique(db, body.short_code)
    data = body.model_dump(exclude={"login_email", "password"})
    if user.role != "superadmin":
        data["convenience_fee"] = 0                      # only the Super Admin sets the convenience fee
    elif (data.get("convenience_fee") or 0) < 0:
        raise HTTPException(status_code=422, detail="Convenience fee cannot be negative")
    data["short_code"] = body.short_code or services.suggest_short_code(db, body.name)
    data["joined"] = body.joined or datetime.now().strftime("%Y-%m-%d")
    m = models.Merchant(id=mid, login_email=login_email, **data)
    _apply_merchant_geo(db, m)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    if plan and m.status in ("active", "trial"):
        services.activate_plan(db, m, plan, renew_same=False)
        m.status = body.status
    db.add(m)
    db.flush()
    _default_service_area(db, "merchant", m)
    if login_email:
        db.add(models.User(
            email=login_email, name=body.owner or body.name, role="merchant",
            password_hash=hash_password(body.password), merchant_id=mid, phone=body.phone,
        ))
    db.commit()
    db.refresh(m)
    return merchant_out(m, user)


@app.put("/api/merchants/{merchant_id}", response_model=schemas.MerchantOut)
def update_merchant(merchant_id: str, body: schemas.MerchantIn, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("admin"))):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    _ensure_code_unique(db, body.short_code, merchant_id)
    old_fee = m.convenience_fee or 0
    if (body.convenience_fee or 0) != old_fee:
        if user.role != "superadmin":
            raise HTTPException(status_code=403, detail="Only the Super Admin can change the convenience fee")
        if body.convenience_fee < 0:
            raise HTTPException(status_code=422, detail="Convenience fee cannot be negative")
    old_plan, old_pin, old_ll = m.plan_id, m.pincode, (m.lat, m.lng)
    for f in ("name", "owner", "area", "phone", "rating", "plan_id", "status", "address", "email",
              "gstin", "logo_url", "upi_id", "pincode", "lat", "lng", "service_radius_km",
              "accepting_orders", "delivery_fee", "free_delivery_above", "delivery_eta", "pickup_enabled"):
        setattr(m, f, getattr(body, f))
    if (body.convenience_fee or 0) != old_fee:
        m.convenience_fee = body.convenience_fee
        rbac.audit(db, user, "merchant.convenience_fee", "merchant", m.id, {"from": old_fee, "to": body.convenience_fee})
    if body.short_code and body.short_code != m.short_code:
        m.short_code = body.short_code
    if (body.state or "").strip():
        m.state = body.state.strip()
    if (m.pincode or None) != (old_pin or None) and (m.lat, m.lng) == old_ll:
        # PIN moved but the old coordinates were kept: they no longer describe the store
        m.lat = m.lng = None
    if m.pincode:
        _apply_merchant_geo(db, m)
        if not db.query(models.ServiceArea).filter_by(owner_type="merchant", owner_id=m.id, pincode=m.pincode).first():
            db.add(models.ServiceArea(owner_type="merchant", owner_id=m.id, pincode=m.pincode))
    if m.plan_id and m.plan_id != old_plan:
        plan = db.query(models.Plan).get(m.plan_id)
        if plan:
            services.activate_plan(db, m, plan, renew_same=False)
            m.status = body.status
    db.commit()
    db.refresh(m)
    return merchant_out(m, user)


@app.put("/api/merchants/me/profile", response_model=schemas.MerchantOut)
def update_my_store(body: schemas.MerchantProfileIn, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    data = body.model_dump(exclude_unset=True)
    pins = data.pop("service_pincodes", None)
    if m.status == "inactive" and data:
        raise HTTPException(status_code=403, detail="Your store is inactive after an unsubscribe request. Contact the Super Admin to reactivate it.")
    if "short_code" in data:
        code = (data.pop("short_code") or "").strip().upper()
        if code and code != m.short_code:
            if not services.SHORT_CODE_RE.match(code):
                raise HTTPException(status_code=422, detail="Short code must be 2-6 letters/digits (e.g. SGPS)")
            if db.query(models.Order).filter(models.Order.merchant_id == m.id).count():
                raise HTTPException(status_code=409, detail="Short code can't change after orders exist (it is part of order numbers)")
            _ensure_code_unique(db, code, m.id)
            m.short_code = code
    if "phone" in data and data["phone"]:
        try:
            data["phone"] = schemas._phone_ok(data["phone"])
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
    if data.get("pincode") is not None:
        if data["pincode"] and not geo.valid_pincode(data["pincode"]):
            raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    if data.get("upi_id"):
        if not re.match(r"^[A-Za-z0-9.\-_]{2,}@[A-Za-z]{2,}[A-Za-z0-9.]*$", data["upi_id"]):
            raise HTTPException(status_code=422, detail="Enter a valid UPI ID (e.g. store@bank)")
    if data.get("service_radius_km") is not None and not (1 <= data["service_radius_km"] <= 50):
        raise HTTPException(status_code=422, detail="Service radius must be between 1 and 50 km")
    for k in ("delivery_fee", "free_delivery_above"):
        if data.get(k) is not None and data[k] < 0:
            raise HTTPException(status_code=422, detail="Delivery amounts cannot be negative")
    if data.get("logo_url") and not data["logo_url"].startswith("/uploads/"):
        raise HTTPException(status_code=422, detail="Upload the logo using the logo uploader")
    pin_changed = "pincode" in data and data["pincode"] != m.pincode
    for k, v in data.items():
        setattr(m, k, v)
    if pin_changed and "lat" not in data:
        m.lat = m.lng = None
        _apply_merchant_geo(db, m)
    if pins is not None:
        _set_merchant_zones(db, m, pins)
    db.commit()
    db.refresh(m)
    return merchant_out(m, user)


def _set_merchant_zones(db: Session, m: models.Merchant, pins) -> None:
    """Apply the merchant's chosen delivery zones.

    * Only ACTIVE zones count toward the plan's zone limit; zones that are dropped from the
      list are kept as inactive (they cost nothing and can be switched back on later).
    * Opening more active zones than the plan allows is refused. Editing the existing set
      (swapping a zone, or reducing) never needs extra capacity, so it is always allowed.
    """
    wanted = {p.strip() for p in pins if geo.valid_pincode(p.strip())}
    if m.pincode:
        wanted.add(m.pincode)
    rows = {r.pincode: r for r in db.query(models.ServiceArea).filter(
        models.ServiceArea.owner_type == "merchant", models.ServiceArea.owner_id == m.id).all()}
    now_active = {p for p, r in rows.items() if r.active is not False}
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    limit = services.plan_limit(plan, "zones")
    if limit is not None and len(wanted) > limit and len(wanted) > len(now_active):
        raise HTTPException(
            status_code=403,
            detail="Your %s plan allows %d active delivery zone%s. Deactivate a zone or upgrade your plan to add more." % (
                plan.name if plan else "current", limit, "" if limit == 1 else "s"))
    for pin in wanted:
        if pin in rows:
            rows[pin].active = True
        else:
            db.add(models.ServiceArea(owner_type="merchant", owner_id=m.id, pincode=pin, active=True))
    for pin, r in rows.items():
        if pin not in wanted:
            r.active = False


@app.get("/api/merchants/me/service-areas")
def my_service_areas(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    return sorted(geo.service_pins(db, "merchant", m.id))


@app.get("/api/merchants/me/zones")
def my_zones(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    """Delivery zones with their state and how much of the plan's zone allowance is used."""
    m = my_merchant(db, user)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    rows = db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "merchant",
                                               models.ServiceArea.owner_id == m.id).order_by(models.ServiceArea.pincode).all()
    return {"zones": [{"pincode": r.pincode, "active": r.active is not False} for r in rows],
            "active": sum(1 for r in rows if r.active is not False), "limit": services.plan_limit(plan, "zones"),
            "plan": plan.name if plan else None}


@app.delete("/api/merchants/{merchant_id}")
def delete_merchant(merchant_id: str, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("admin"))):
    m = db.query(models.Merchant).get(merchant_id)
    if m:
        if db.query(models.Order).filter(models.Order.merchant_id == merchant_id).count():
            raise HTTPException(status_code=409, detail="This store has orders; cancel or archive it instead of deleting")
        db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "merchant",
                                            models.ServiceArea.owner_id == merchant_id).delete()
        for pr in db.query(models.Rider).filter(models.Rider.created_by_merchant_id == merchant_id).all():
            _delete_rider(db, pr)
        db.query(models.User).filter(models.User.merchant_id == merchant_id,
                                     models.User.role == "merchant").delete()
        db.delete(m)
        db.commit()
    return {"ok": True}


@app.post("/api/merchants/{merchant_id}/subscription", response_model=schemas.MerchantOut)
def assign_plan(merchant_id: str, body: schemas.AssignPlanIn, db: Session = Depends(get_db),
                user: models.User = Depends(require_role("admin"))):
    m = db.query(models.Merchant).get(merchant_id)
    plan = db.query(models.Plan).get(body.plan_id)
    if not m or not plan:
        raise HTTPException(status_code=404, detail="Merchant or plan not found")
    status = body.status or "active"
    if status in ("active", "trial"):
        services.activate_plan(db, m, plan, renew_same=False)
        m.status = status
        pts = ledger.to_paise(plan.monthly_base or plan.price or 0)
        if pts > 0:
            ledger.credit_subscription(db, m, pts, "plan_assignment", plan.id, "assign:%s:%s:%s" % (m.id, plan.id, m.plan_start),
                                       "%s plan assigned by %s" % (plan.name, user.email), user.email)
    else:
        m.plan_id = plan.id
        m.status = status
        if status == "expired":
            m.plan_expiry = (datetime.now().date()).isoformat()
    db.commit()
    db.refresh(m)
    return merchant_out(m, user)


@app.post("/api/merchants/{merchant_id}/login", response_model=schemas.MerchantOut)
def set_merchant_login(merchant_id: str, body: schemas.MerchantLoginIn,
                       db: Session = Depends(get_db),
                       user: models.User = Depends(require_role("admin"))):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    new_email = (body.login_email or "").strip().lower()
    if not new_email or not body.password:
        raise HTTPException(status_code=400, detail="Username and password are required")
    if len(body.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")

    existing = db.query(models.User).filter(
        models.User.merchant_id == merchant_id, models.User.role == "merchant").first()
    clash = db.query(models.User).filter(models.User.email == new_email).first()
    if clash and (not existing or clash.id != existing.id):
        raise HTTPException(status_code=409, detail="That login email is already registered")

    if existing:
        existing.email = new_email
        existing.password_hash = hash_password(body.password)
    else:
        db.add(models.User(
            email=new_email, name=m.owner or m.name, role="merchant",
            password_hash=hash_password(body.password), merchant_id=merchant_id, phone=m.phone,
        ))
    m.login_email = new_email
    db.commit()
    db.refresh(m)
    return merchant_out(m, user)


# ---- PIN-scoped people lists -------------------------------------------------
@app.get("/api/merchants/me/customers")
def my_customers(pincode: Optional[str] = None, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("merchant"))):
    """Customers relevant to this merchant: people who ordered from the store,
    plus customers living in its service area. Nobody outside that is returned."""
    m = my_merchant(db, user)
    pins = geo.service_pins(db, "merchant", m.id) | ({m.pincode} if m.pincode else set())
    order_stats = {}
    for o in db.query(models.Order).filter(models.Order.merchant_id == m.id).all():
        if o.customer_email:
            s = order_stats.setdefault(o.customer_email, {"orders": 0, "spent": 0, "last": ""})
            s["orders"] += 1
            if o.status != "cancelled":
                s["spent"] += o.total
            s["last"] = max(s["last"], o.placed_at or "")
    out = []
    preferred = {r[0] for r in db.query(models.PreferredCustomer.customer_id).filter(models.PreferredCustomer.merchant_id == m.id)}
    for u in db.query(models.User).filter(models.User.role == "customer").all():
        ok, dist, _ = geo.merchant_serves(db, m, u)
        in_area = (u.pincode in pins) or ok
        if not in_area and u.email not in order_stats:
            continue
        if pincode and u.pincode != pincode:
            continue
        st = order_stats.get(u.email, {"orders": 0, "spent": 0, "last": ""})
        out.append({"id": u.id, "preferred": u.id in preferred, "name": u.name, "email": u.email, "phone": u.phone, "pincode": u.pincode,
                    "area": u.area, "distance_km": dist, "orders": st["orders"],
                    "spent": st["spent"], "last_order": st["last"]})
    out.sort(key=lambda r: (-r["orders"], r["name"]))
    return out


@app.get("/api/admin/customers")
def admin_customers(pincode: Optional[str] = None, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("admin"))):
    q = db.query(models.User).filter(models.User.role == "customer")
    if pincode:
        q = q.filter(models.User.pincode == pincode)
    counts = {}
    for o in db.query(models.Order).all():
        counts[o.customer_email] = counts.get(o.customer_email, 0) + 1
    return [{"id": u.id, "name": u.name, "email": u.email, "phone": u.phone, "pincode": u.pincode,
             "area": u.area, "address": u.address, "orders": counts.get(u.email, 0)}
            for u in q.order_by(models.User.name).all()]


def _customer_or_404(db: Session, customer_id: int) -> models.User:
    u = db.query(models.User).get(customer_id)
    if not u or u.role != "customer":
        raise HTTPException(status_code=404, detail="Customer not found")
    return u


@app.put("/api/admin/customers/{customer_id}")
def admin_update_customer(customer_id: int, body: schemas.CustomerAdminIn, db: Session = Depends(get_db),
                          user: models.User = Depends(require_role("admin"))):
    u = _customer_or_404(db, customer_id)
    u.name, u.phone, u.address, u.area = body.name, body.phone, body.address.strip(), body.area.strip()
    if (body.pincode or None) != u.pincode:
        u.pincode = body.pincode or None
        pt = geo.pin_point(db, u.pincode)
        u.lat, u.lng = pt if pt else (None, None)
    # keep the default saved address in step with the profile
    d = db.query(models.Address).filter(models.Address.user_id == u.id,
                                        models.Address.is_default == True).first()  # noqa: E712
    if d and u.pincode:
        d.name, d.phone, d.line1, d.area, d.pincode, d.lat, d.lng = (
            u.name, u.phone or d.phone, u.address or d.line1, u.area, u.pincode, u.lat, u.lng)
    db.commit()
    return {"id": u.id, "name": u.name, "email": u.email, "phone": u.phone, "pincode": u.pincode,
            "area": u.area, "address": u.address}


@app.delete("/api/admin/customers/{customer_id}")
def admin_delete_customer(customer_id: int, db: Session = Depends(get_db),
                          user: models.User = Depends(require_role("admin"))):
    """Remove a customer account. Orders in progress block deletion; completed
    or cancelled orders stay on record for the stores' books."""
    u = _customer_or_404(db, customer_id)
    open_orders = db.query(models.Order).filter(
        models.Order.customer_email == u.email,
        ~models.Order.status.in_(["delivered", "cancelled"])).count()
    if open_orders:
        raise HTTPException(status_code=409, detail="This customer has %d order(s) in progress. Complete or cancel them first." % open_orders)
    db.query(models.Address).filter(models.Address.user_id == u.id).delete()
    db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
    db.delete(u)
    db.commit()
    return {"ok": True}


# ============================================================
# PRODUCTS
# ============================================================
def _check_store_writable(db: Session, m: models.Merchant):
    services.sync_subscription(db, m)
    if m.status == "inactive":
        raise HTTPException(status_code=403, detail="Your store is inactive after an unsubscribe request. Contact the Super Admin to reactivate it.")
    if m.status in ("expired", "cancelled"):
        raise HTTPException(status_code=402,
                            detail="Your subscription has expired. Renew your plan to manage products.")
    if ledger.block_reason(db, m):
        raise HTTPException(status_code=402, detail="Your subscription points are used up. Renew your subscription to manage products.")


@app.get("/api/products", response_model=List[schemas.ProductOut])
def list_products(merchant_id: Optional[str] = None, category: Optional[str] = None,
                  q: Optional[str] = None, db: Session = Depends(get_db)):
    query = db.query(models.Product)
    if merchant_id:
        query = query.filter(models.Product.merchant_id == merchant_id)
    if category and category != "all":
        query = query.filter(models.Product.category == category)
    rows = query.all()
    if q:
        terms = [t for t in q.lower().strip().split() if t]

        def haystack(p):
            return " ".join([
                (p.name or "").lower(), (p.ta or ""), (p.category or "").lower(),
                (p.keywords or "").lower(), (p.unit or "").lower(),
            ])
        rows = [p for p in rows if all(t in haystack(p) for t in terms)]
    return rows


MASTER_LOCKED = ("name", "ta", "brand", "description", "sku", "category", "subcategory", "unit", "tax_pct")


def _own_product(db, user, product_id):
    p = db.query(models.Product).get(product_id)
    if not p:
        raise HTTPException(status_code=404, detail="Product not found")
    if user.role == "merchant" and p.merchant_id != user.merchant_id:
        raise HTTPException(status_code=403, detail="That product belongs to another store")
    return p


@app.post("/api/products", response_model=schemas.ProductOut)
def create_product(body: schemas.ProductIn, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("merchant", "admin"))):
    if user.role == "merchant" and not rbac.has_perm(db, user, "products.write"):
        raise HTTPException(status_code=403, detail="You do not have permission to add products")
    mid = user.merchant_id if user.role == "merchant" else body.merchant_id
    m = db.query(models.Merchant).get(mid) if mid else None
    if not m:
        raise HTTPException(status_code=422, detail="Choose a store for this product")
    _check_store_writable(db, m)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    limit = services.plan_limit(plan, "products")
    count = db.query(models.Product).filter(models.Product.merchant_id == m.id).count()
    if limit is not None and count >= limit:
        raise HTTPException(status_code=403,
                            detail="Your %s plan allows %d products. Upgrade your plan to add more." % (
                                plan.name if plan else "current", limit))
    dup = db.query(models.Product).filter(models.Product.merchant_id == m.id).all()
    if any(p.name.lower() == body.name.lower() and (p.unit or "").lower() == (body.unit or "").lower() for p in dup):
        raise HTTPException(status_code=409, detail="You already have a product with this name and unit")
    data = body.model_dump()
    data["merchant_id"] = m.id
    p = models.Product(id="p" + uuid.uuid4().hex[:12], **data)
    db.add(p)
    db.commit()
    db.refresh(p)
    return p


@app.put("/api/products/{product_id}", response_model=schemas.ProductOut)
def update_product(product_id: str, body: schemas.ProductIn, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("merchant", "admin"))):
    if user.role == "merchant" and not rbac.has_perm(db, user, "products.write"):
        raise HTTPException(status_code=403, detail="You do not have permission to edit products")
    p = _own_product(db, user, product_id)
    m = db.query(models.Merchant).get(p.merchant_id)
    if m:
        _check_store_writable(db, m)
    data = body.model_dump()
    data["merchant_id"] = p.merchant_id          # a product can't be moved between stores
    if p.master_id:                              # imported products: master-owned fields are read-only
        for k in MASTER_LOCKED:
            data[k] = getattr(p, k)
    for k, v in data.items():
        setattr(p, k, v)
    db.commit()
    db.refresh(p)
    return p


@app.delete("/api/products/{product_id}")
def delete_product(product_id: str, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("merchant", "admin"))):
    p = db.query(models.Product).get(product_id)
    if p:
        _own_product(db, user, product_id)
        if user.role == "merchant" and not rbac.has_perm(db, user, "products.write"):
            raise HTTPException(status_code=403, detail="You do not have permission to delete products")
        db.query(models.ProductImport).filter(models.ProductImport.product_id == p.id).delete()   # allows importing it again later
        db.delete(p)
        db.commit()
    return {"ok": True}


# ============================================================
# RIDERS
# ============================================================
def rider_belongs_to(r: models.Rider, merchant_id: Optional[str]) -> bool:
    """Tenant rule: a platform partner (no owner) works for every store; a partner registered by a
    merchant works only for that merchant."""
    return r.created_by_merchant_id in (None, merchant_id)


def rider_out(db: Session, r: models.Rider, ref=None, with_login: bool = False) -> dict:
    d = schemas.RiderOut.model_validate(r).model_dump()
    if with_login:
        u = db.query(models.User).filter(models.User.rider_id == r.id, models.User.role == "rider").first()
        d["login_email"] = u.email if u else None
    d["service_pincodes"] = sorted(geo.service_pins(db, "rider", r.id) | ({r.pincode} if r.pincode else set()))
    if ref is not None:
        d["distance_km"] = geo.distance_between(db, r, ref)[0]
    return d


@app.get("/api/riders")
def list_riders(pincode: Optional[str] = None, db: Session = Depends(get_db),
                user: models.User = Depends(require_role("admin", "merchant", "rider"))):
    """Delivery personnel visible to the caller:
    admin = everyone (optionally by PIN), merchant = riders serving the store's
    area (sorted by proximity), rider = their own profile only."""
    if user.role == "rider":
        return [rider_out(db, my_rider(db, user))]
    riders = db.query(models.Rider).all()
    if user.role in STORE_ROLES:
        m = my_merchant(db, user)
        pins = geo.service_pins(db, "merchant", m.id) | ({m.pincode} if m.pincode else set())
        res = []
        for r in riders:
            if not rider_belongs_to(r, m.id):       # another store's private partner
                continue
            rp = geo.service_pins(db, "rider", r.id) | ({r.pincode} if r.pincode else set())
            if rp & pins or r.created_by_merchant_id == m.id:
                res.append(rider_out(db, r, m))
        if pincode:
            res = [r for r in res if pincode in r["service_pincodes"]]
        res.sort(key=lambda r: (r["distance_km"] is None, r["distance_km"] or 0))
        return res
    res = [rider_out(db, r, with_login=True) for r in riders]
    if pincode:
        res = [r for r in res if pincode in r["service_pincodes"]]
    return res


def _set_rider_services(db: Session, r: models.Rider, pins):
    pins = sorted(set(pins) | {r.pincode})
    db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "rider",
                                        models.ServiceArea.owner_id == r.id).delete()
    for p in pins:
        db.add(models.ServiceArea(owner_type="rider", owner_id=r.id, pincode=p))


def _rider_login(db: Session, r: models.Rider, body: schemas.RiderAdminIn, creating: bool):
    email = (body.login_email or "").strip().lower()
    if not email and not body.password:
        return
    if not email or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(status_code=422, detail="Enter a valid login email for the agent")
    existing = db.query(models.User).filter(models.User.rider_id == r.id, models.User.role == "rider").first()
    clash = db.query(models.User).filter(models.User.email == email).first()
    if clash and (not existing or clash.id != existing.id):
        raise HTTPException(status_code=409, detail="That login email is already registered")
    if existing:
        existing.email = email
        existing.name, existing.phone = r.name, r.phone
        if body.password:
            if len(body.password) < 6:
                raise HTTPException(status_code=422, detail="Password must be at least 6 characters")
            existing.password_hash = hash_password(body.password)
    else:
        if not body.password or len(body.password) < 6:
            raise HTTPException(status_code=422, detail="Set a password of at least 6 characters for the agent's login")
        db.add(models.User(email=email, name=r.name, role="rider", phone=r.phone,
                           password_hash=hash_password(body.password), rider_id=r.id,
                           pincode=r.pincode, lat=r.lat, lng=r.lng))


def _merchant_zone_pins(db: Session, m: models.Merchant) -> set:
    return geo.service_pins(db, "merchant", m.id) | ({m.pincode} if m.pincode else set())


def _rider_for_writer(db: Session, user: models.User, rider_id: str) -> models.Rider:
    """Admin may edit any partner; a merchant only the partners they registered."""
    r = db.query(models.Rider).get(rider_id)
    if not r:
        raise HTTPException(status_code=404, detail="Delivery agent not found")
    if user.role == "merchant" and not rbac.has_perm(db, user, "riders.register"):
        raise HTTPException(status_code=403, detail="You do not have permission to manage delivery partners")
    if user.role == "merchant" and r.created_by_merchant_id != user.merchant_id:
        raise HTTPException(status_code=403, detail="You can only manage delivery partners registered by your own store")
    return r


def _check_partner_area(db: Session, user: models.User, body: schemas.RiderAdminIn):
    """A store's own partners must work inside that store's delivery zones."""
    if user.role != "merchant":
        return
    zones = _merchant_zone_pins(db, my_merchant(db, user))
    outside = sorted({p for p in ([body.pincode] + list(body.service_pincodes or [])) if p not in zones})
    if outside:
        raise HTTPException(status_code=422, detail="PIN code%s %s %s outside your store's delivery zones." % (
            "" if len(outside) == 1 else "s", ", ".join(outside), "is" if len(outside) == 1 else "are"))


@app.post("/api/riders")
def create_rider(body: schemas.RiderAdminIn, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("admin", "merchant"))):
    """Delivery partners are registered ONLY by G2V-Vaasal Admin or a Merchant Admin.
    (Public self-registration is closed.) A merchant's partners are private to that store."""
    owner_mid = None
    if user.role == "merchant":
        if not rbac.has_perm(db, user, "riders.register"):
            raise HTTPException(status_code=403, detail="You do not have permission to register delivery partners")
        m = my_merchant(db, user)
        _check_store_writable(db, m)
        _check_partner_area(db, user, body)
        if not (body.login_email or "").strip() or not body.password:
            raise HTTPException(status_code=422, detail="Set a login email and password so the delivery partner can sign in")
        owner_mid = m.id
    else:
        # Super Admin registers a partner on behalf of a merchant: every new partner belongs to one
        if not body.merchant_id or not db.query(models.Merchant).get(body.merchant_id):
            raise HTTPException(status_code=422, detail="Choose the merchant this delivery partner works for")
        owner_mid = body.merchant_id
    r = models.Rider(id="r" + uuid.uuid4().hex[:10], name=body.name, phone=body.phone, vehicle=body.vehicle.strip(),
                     zone=body.zone.strip(), pincode=body.pincode, online=body.online, rating=5.0,
                     created_by_merchant_id=owner_mid)
    pt = geo.pin_point(db, r.pincode)
    if pt:
        r.lat, r.lng = pt
    db.add(r)
    db.flush()
    _set_rider_services(db, r, body.service_pincodes or ([r.pincode]))
    _rider_login(db, r, body, True)
    ruser = db.query(models.User).filter(models.User.rider_id == r.id, models.User.role == "rider").first()
    if ruser:
        ruser.created_by_id = user.id
    rbac.audit(db, user, "rider.create", "rider", r.id, {"name": r.name, "merchant_id": owner_mid})
    db.commit()
    return rider_out(db, r, with_login=True)


@app.put("/api/riders/{rider_id}")
def update_rider(rider_id: str, body: schemas.RiderAdminIn, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("admin", "merchant"))):
    r = _rider_for_writer(db, user, rider_id)
    _check_partner_area(db, user, body)
    pin_changed = body.pincode != r.pincode
    r.name, r.phone, r.vehicle, r.zone, r.pincode, r.online = (
        body.name, body.phone, body.vehicle.strip(), body.zone.strip(), body.pincode, body.online)
    if pin_changed:
        pt = geo.pin_point(db, r.pincode)
        r.lat, r.lng = pt if pt else (None, None)
    _set_rider_services(db, r, body.service_pincodes or ([r.pincode]))
    _rider_login(db, r, body, False)
    db.commit()
    return rider_out(db, r, with_login=True)


def _delete_rider(db: Session, r: models.Rider):
    # keep history: finished orders simply lose the rider link
    db.query(models.Order).filter(models.Order.assigned_to == r.id).update({"assigned_to": None})
    db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "rider",
                                        models.ServiceArea.owner_id == r.id).delete()
    for u in db.query(models.User).filter(models.User.rider_id == r.id, models.User.role == "rider").all():
        db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
        db.delete(u)
    db.delete(r)


@app.delete("/api/riders/{rider_id}")
def delete_rider(rider_id: str, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("admin", "merchant"))):
    r = db.query(models.Rider).get(rider_id)
    if not r:
        return {"ok": True}
    r = _rider_for_writer(db, user, rider_id)
    active = db.query(models.Order).filter(models.Order.assigned_to == r.id,
                                           ~models.Order.status.in_(["delivered", "cancelled"])).count()
    if active:
        raise HTTPException(status_code=409, detail="%s has %d delivery(ies) in progress. Reassign or complete them first." % (r.name, active))
    _delete_rider(db, r)
    db.commit()
    return {"ok": True}


@app.put("/api/riders/me/profile")
def update_rider_profile(body: schemas.RiderProfileIn, db: Session = Depends(get_db),
                         user: models.User = Depends(require_role("rider"))):
    r = my_rider(db, user)
    d = body.model_dump(exclude_unset=True)
    pins = d.pop("service_pincodes", None)
    if d.get("pincode"):
        if not geo.valid_pincode(d["pincode"]):
            raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
        if d["pincode"] != r.pincode:
            pt = geo.pin_point(db, d["pincode"])
            d["lat"], d["lng"] = pt if pt else (None, None)
    for k, v in d.items():
        setattr(r, k, v)
    if pins is not None:
        clean = sorted({p.strip() for p in pins if geo.valid_pincode(p.strip())} | ({r.pincode} if r.pincode else set()))
        db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "rider",
                                            models.ServiceArea.owner_id == r.id).delete()
        for p in clean:
            db.add(models.ServiceArea(owner_type="rider", owner_id=r.id, pincode=p))
    db.commit()
    db.refresh(r)
    return rider_out(db, r)


@app.post("/api/riders/{rider_id}/toggle-online", response_model=schemas.RiderOut)
def toggle_online(rider_id: str, db: Session = Depends(get_db),
                  user: models.User = Depends(require_role("rider", "admin"))):
    if user.role == "rider" and user.rider_id != rider_id:
        raise HTTPException(status_code=403, detail="You can only change your own status")
    r = db.query(models.Rider).get(rider_id)
    if not r:
        raise HTTPException(status_code=404, detail="Rider not found")
    r.online = not r.online
    db.commit()
    db.refresh(r)
    return r


# ============================================================
# ORDERS
# ============================================================
@app.get("/api/orders", response_model=List[schemas.OrderOut])
def list_orders(status: Optional[str] = None, pincode: Optional[str] = None,
                q: Optional[str] = None, merchant_id: Optional[str] = None,
                date_from: Optional[str] = None, date_to: Optional[str] = None,
                mine: bool = False, archived: bool = False, limit: int = 500, db: Session = Depends(get_db),
                user: models.User = Depends(require_user)):
    """Orders scoped by role: customers see their own, merchants their store's,
    riders their deliveries plus unassigned jobs in their service area, admins all."""
    if user.role == "staff" and not rbac.has_perm(db, user, "orders.view"):
        raise HTTPException(status_code=403, detail="You don't have permission to view orders")
    # archived orders are kept out of the active listings (Archived Orders section: archived=true)
    query = db.query(models.Order).filter(models.Order.archived == bool(archived))
    if user.role == "customer":
        query = query.filter(models.Order.customer_email == user.email)
    elif user.role in STORE_ROLES:
        query = query.filter(models.Order.merchant_id == (user.merchant_id or "-"))
    elif user.role == "admin" and not rbac.has_perm(db, user, "orders.view"):
        raise HTTPException(status_code=403, detail="You do not have permission to view orders")
    elif user.role == "rider":
        r = my_rider(db, user)
        pins = list(geo.service_pins(db, "rider", r.id) | ({r.pincode} if r.pincode else set()))
        from sqlalchemy import or_, and_
        open_jobs = [models.Order.assigned_to.is_(None), models.Order.status.in_(["confirmed", "packing"]),
                     models.Order.delivery_method != "pickup", models.Order.pincode.in_(pins or ["-"])]
        if r.created_by_merchant_id:       # a store's own partner only sees that store's open jobs
            open_jobs.append(models.Order.merchant_id == r.created_by_merchant_id)
        query = query.filter(or_(models.Order.assigned_to == r.id, and_(*open_jobs)))
    elif merchant_id:
        query = query.filter(models.Order.merchant_id == merchant_id)
    if mine:
        query = query.filter(models.Order.staff_id == user.id)
    if status:
        query = query.filter(models.Order.status.in_([s.strip() for s in status.split(",") if s.strip()]))
    if pincode:
        query = query.filter(models.Order.pincode == pincode)
    for label, val in (("date_from", date_from), ("date_to", date_to)):
        if val and not re.match(r"^\d{4}-\d{2}-\d{2}$", val):
            raise HTTPException(status_code=422, detail="%s must be a date like 2026-11-30" % label)
    if date_from:                                   # placed_at is "YYYY-MM-DD HH:MM"
        query = query.filter(models.Order.placed_at >= date_from)
    if date_to:
        query = query.filter(models.Order.placed_at <= date_to + " 23:59:59")
    rows = query.order_by(models.Order.placed_at.desc(), models.Order.id.desc()).limit(max(1, min(limit, 1000))).all()
    if q:
        ql = q.lower().strip()
        rows = [o for o in rows if ql in " ".join([(o.order_no or ""), o.id, o.customer or "", o.phone or ""]).lower()]
    return rows


@app.get("/api/orders/{order_id}", response_model=schemas.OrderOut)
def get_order(order_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    return get_order_for(db, user, order_id)


def _line_price(p: models.Product, unit: str):
    """Authoritative (price, unit) for a catalog line — never trust the client."""
    if p.sizes:
        sz = next((s for s in p.sizes if s.get("unit") == unit), None) or p.sizes[0]
        return int(sz["price"]), sz["unit"]
    return int(p.price), p.unit


COUPONS = {"SAVE10": 10}


UPI_APPS = {"gpay": "Google Pay", "phonepe": "PhonePe", "paytm": "Paytm", "other": "Other UPI app"}


def _payment_choice(db: Session, m: models.Merchant, code: str):
    pm = db.query(models.PaymentMethod).get(code or "cod")
    if not pm or not pm.enabled:
        raise HTTPException(status_code=422, detail="That payment method is not available")
    if pm.kind in ("card", "upi") and not settings_service.enabled(db, "payment"):
        raise HTTPException(status_code=422, detail="Online payments are currently unavailable. Please choose another payment method.")
    if pm.code not in {x.code for x in extras.store_methods(db, m)}:      # the merchant chooses what its customers may use
        raise HTTPException(status_code=422, detail="%s doesn't accept %s. Please choose another payment method." % (m.name, pm.label))
    return pm


@app.post("/api/orders", response_model=schemas.OrderOut)
def place_order(body: schemas.OrderIn, db: Session = Depends(get_db),
                user: models.User = Depends(require_role("customer"))):
    # every active customer holds "orders.place" (independent of any merchant / staff permission)
    if not rbac.has_perm(db, user, "orders.place"):
        raise HTTPException(status_code=403, detail="This account can't place orders. Please contact support.")
    # --- idempotency: the same key always returns the same order ---
    key = (body.idempotency_key or "").strip() or None
    if key:
        prior = db.query(models.Order).filter(models.Order.idempotency_key == key).first()
        if prior:
            if prior.customer_email != user.email:
                raise HTTPException(status_code=409, detail="Duplicate request key")
            return prior
    if not body.lines:
        raise HTTPException(status_code=400, detail="Cart is empty")

    # --- delivery details: a saved address (owned by THIS customer) is the source of truth ---
    saved = None
    if body.address_id:
        saved = db.query(models.Address).get(body.address_id)
        if not saved or saved.user_id != user.id:
            raise HTTPException(status_code=404, detail="Delivery address not found")
        body.address, body.area, body.pincode, body.lat, body.lng = saved.line1, saved.area or "", saved.pincode or "", saved.lat, saved.lng
        body.phone = saved.phone or body.phone or user.phone or ""
    try:
        phone = schemas._phone_ok(body.phone or user.phone or "")
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    pickup = body.delivery_method == "pickup"
    if not pickup and not settings_service.get(db, "delivery")["delivery_enabled"]:
        raise HTTPException(status_code=409, detail="Home delivery is paused right now. Please choose store pickup.")

    # --- products (one store per order) ---
    ids = [l.id for l in body.lines]
    prods = {p.id: p for p in db.query(models.Product).filter(models.Product.id.in_(ids)).all()}
    for l in body.lines:
        if l.id not in prods:
            raise HTTPException(status_code=400, detail="An item in your cart is no longer available")
    merchant_ids = {prods[i].merchant_id for i in ids}
    if len(merchant_ids) != 1:
        raise HTTPException(status_code=400, detail="Your cart has items from more than one store. Please order from one store at a time.")
    m = db.query(models.Merchant).get(merchant_ids.pop())
    if not m:
        raise HTTPException(status_code=400, detail="Store not found")

    # --- store availability, subscription & plan limits ---
    services.sync_subscription(db, m)
    if m.status in ("expired", "cancelled", "pending", "inactive") or not m.accepting_orders:
        raise HTTPException(status_code=409, detail="%s is not accepting orders right now." % m.name)
    if ledger.block_reason(db, m):           # paid plan with no subscription points left: renewal needed
        raise HTTPException(status_code=409, detail="%s is not accepting orders right now." % m.name)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    olimit = services.plan_limit(plan, "orders")
    if olimit is not None and services.plan_orders_used(db, m) >= olimit:
        raise HTTPException(status_code=409, detail="%s has reached its plan's order limit and isn't taking new orders." % m.name)
    mlimit = services.plan_limit(plan, "orders_month")
    if mlimit is not None and services.month_orders_used(db, m) >= mlimit:
        raise HTTPException(status_code=409, detail="%s has reached its monthly order limit and isn't taking new orders until next month." % m.name)

    # --- delivery method: home delivery needs an address in the service area; pickup uses the store ---
    if pickup:
        if not m.pickup_enabled:
            raise HTTPException(status_code=422, detail="%s doesn't offer store pickup." % m.name)
        address = "Store pickup: " + (m.address or m.area or m.name)
        pincode = m.pincode or ""
        area = m.area or ""
    else:
        address = re.sub(r"\s+", " ", body.address.strip())
        if len(address) < 5:
            raise HTTPException(status_code=422, detail="Enter a complete delivery address (door no, street)")
        pincode = (body.pincode or "").strip()
        if not geo.valid_pincode(pincode):
            raise HTTPException(status_code=422, detail="Enter a valid 6-digit delivery PIN code")
        area = body.area.strip()
        target = geo.Point(pincode=pincode, lat=body.lat, lng=body.lng)
        if target.lat is None:
            pt = geo.pin_point(db, pincode)
            if pt:
                target.lat, target.lng = pt
        ok, dist, _ = geo.merchant_serves(db, m, target)
        if not ok:
            raise HTTPException(status_code=422, detail="%s doesn't deliver to PIN code %s." % (m.name, pincode))

    pm = _payment_choice(db, m, body.payment_method)
    pay_label, pay_status, pay_ref = pm.label, ("cod" if pm.kind == "offline" else "pending"), ""

    # --- authoritative pricing + stock ---
    lines = []
    for l in body.lines:
        p = prods[l.id]
        price, unit = _line_price(p, l.unit)
        if p.stock is not None and p.stock < l.qty:
            raise HTTPException(status_code=409, detail="Only %d of %s left in stock." % (max(p.stock, 0), p.name))
        lines.append({"id": p.id, "name": ("%s (%s)" % (p.name, unit)) if unit else p.name,
                      "base_name": p.name, "ta": p.ta, "qty": l.qty, "price": price, "emoji": p.emoji,
                      "unit": unit, "tax_pct": p.tax_pct or 0, "image_url": p.image_url or ""})
        p.stock = (p.stock or 0) - l.qty

    coupon = (body.coupon or "").strip().upper()
    pct = COUPONS.get(coupon, 0)
    if not pct:
        coupon = ""
    pref_pct = preferred_pct_for(db, m, user)
    t = services.compute_totals(lines, m, pct, pickup=pickup, preferred_pct=pref_pct)
    max_value = services.plan_limit(plan, "max_order_value")
    if max_value is not None and t["total"] > max_value:
        raise HTTPException(status_code=422, detail="%s accepts orders up to ₹%s. Please reduce your cart total (now ₹%s)." % (
            m.name, format(max_value, ","), format(t["total"], ",")))

    # --- "Scan QR Code": the customer paid the STORE directly; keep the UPI reference for the store to confirm ---
    if pm.kind == "qr":
        if not (m.upi_id or m.upi_qr_url):
            raise HTTPException(status_code=422, detail="%s hasn't set up QR payments. Please choose another payment method." % m.name)
        utr = ((body.payment_details or {}).get("utr") or "").strip().upper()
        if not billing.UTR_RE.match(utr):
            raise HTTPException(status_code=422, detail="Enter the UPI reference / UTR number from your payment app (10-22 letters or digits)")
        if db.query(models.Order).filter(models.Order.merchant_id == m.id, models.Order.payment_method == "qr",
                                         models.Order.payment_ref == utr, models.Order.status != "cancelled").count():
            raise HTTPException(status_code=409, detail="That UPI reference has already been used for another order")
        pay_label, pay_status, pay_ref = "UPI · QR scan", "pending", utr

    # --- online payment (card / UPI) goes through the gateway before the order exists ---
    if pm.kind in ("card", "upi"):
        d = body.payment_details or {}
        if pm.kind == "upi":
            app_name = UPI_APPS.get(d.get("upi_app", "other"), "UPI")
            pay_label = "UPI · " + app_name
        ok, ref, reason = extras.gateway_charge(
            pm.kind, t["total"], d.get("upi_id", ""), d.get("card_number", ""),
            d.get("card_expiry", ""), d.get("card_cvv", "")) if pm.kind == "card" else \
            extras.gateway_charge("upi", t["total"], d.get("upi_id", ""), "")
        if not ok:
            db.rollback()
            raise HTTPException(status_code=402, detail="Payment failed: " + reason)
        pay_status, pay_ref = "paid", ref
        if pm.kind == "card":
            pay_label = "Card ····" + "".join(ch for ch in d.get("card_number", "") if ch.isdigit())[-4:]

    now = datetime.now()
    try:
        order_no = services.next_order_no(db, m, now)
        # The order-number UPDATE above holds SQLite's write lock, so this recount is
        # serialised with every other order: the plan's order limit can't be overshot.
        used_now = services.plan_orders_used(db, m)
        if olimit is not None and used_now >= olimit:
            db.rollback()       # (a live gateway would refund the charge here)
            raise HTTPException(status_code=409, detail="%s has reached its plan's order limit and isn't taking new orders." % m.name)
        if mlimit is not None and services.month_orders_used(db, m) >= mlimit:
            db.rollback()
            raise HTTPException(status_code=409, detail="%s has reached its monthly order limit and isn't taking new orders until next month." % m.name)
        order = models.Order(
            id=order_no, order_no=order_no, merchant_id=m.id,
            customer=user.name, customer_email=user.email, customer_id=user.id, customer_phone=user.phone or "",
            area=area, address=address, phone=phone, pincode=pincode,
            city=(saved.city if saved else "") or "", state=(saved.state if saved else "") or "", landmark=(saved.landmark if saved else "") or "",
            delivery_method="pickup" if pickup else "delivery",
            payment=pay_label, payment_method=pm.code,
            payment_status=pay_status, payment_ref=pay_ref,
            items=t["items"], subtotal=t["subtotal"], delivery=t["delivery"], convenience_fee=t["convenience"], discount=t["discount"],
            preferred_pct=t["preferred_pct"], preferred_discount=t["preferred"],
            tax=t["tax"], coupon=coupon, total=t["total"], status="placed", stage=0,
            assigned_to=None, placed_at=now.strftime("%Y-%m-%d %H:%M"), placed_exact=services.now_exact(), lines=lines,
            idempotency_key=key,
        )
        ledger.snapshot_rate(db, order, m)          # commission % fixed at placement (prospective changes)
        db.add(order)
        db.flush()
        services.log_status(db, order, None, "placed", user, "Order placed", kind="created")
        if olimit is not None and used_now + 1 >= olimit:
            # this order used the last of the plan's quota: the plan ends now, until renewed
            services.expire_plan(db, m, "orders", plan)
        services.notify_customer(db, order, "Order placed", "Your order %s has been placed with %s%s." % (
            order_no, m.name, " for store pickup" if pickup else ""), event="order_confirmation")
        services.notify_merchant_users(db, m.id, "New order",
                                       "New order %s from %s (Rs. %d)." % (order_no, order.customer, order.total), order_no,
                                       event="merchant_new_order", ctx=services.order_ctx(db, order))
        db.commit()
    except IntegrityError:
        db.rollback()
        if key:
            prior = db.query(models.Order).filter(models.Order.idempotency_key == key).first()
            if prior:
                return prior
        raise HTTPException(status_code=409, detail="Could not create the order, please try again")
    db.refresh(order)
    return order


preferred_pct_for = services.preferred_pct_for


def _restock(db: Session, o: models.Order):
    for l in (o.lines or []):
        p = db.query(models.Product).get(l.get("id"))
        if p:
            p.stock = (p.stock or 0) + int(l.get("qty", 0))


def apply_status(db: Session, o: models.Order, new_status: str, user: models.User, reason: str = ""):
    if new_status not in services.STATUS_LABELS:
        raise HTTPException(status_code=422, detail="Unknown status")
    if new_status == o.status:
        return o
    if new_status not in services.TRANSITIONS.get(o.status, set()):
        raise HTTPException(status_code=409, detail="An order can't move from %s to %s." % (
            services.STATUS_LABELS[o.status][0], services.STATUS_LABELS[new_status][0]))
    role = user.role
    if role == "customer":
        if not (new_status == "cancelled" and o.status in ("placed", "pending")):
            raise HTTPException(status_code=403, detail="You can only cancel an order before it is confirmed")
    elif role == "rider":
        if o.assigned_to != user.rider_id or new_status not in ("out", "delivered"):
            raise HTTPException(status_code=403, detail="Riders can only dispatch and deliver their own orders")
    elif role == "staff" and new_status == "cancelled":
        raise HTTPException(status_code=403, detail="Only the merchant can cancel an order")
    old_status = o.status
    o.status = new_status
    o.stage = services.STAGE_OF[new_status]
    services.log_status(db, o, old_status, new_status, user, reason)
    if new_status == "cancelled":
        o.cancel_reason = (reason or ("Cancelled by customer" if role == "customer" else "Cancelled by store")).strip()[:200]
        _restock(db, o)
        if o.payment_status == "cod":
            o.payment_status = "cancelled"
    if new_status == "delivered" and o.payment_status in ("cod", "pending") and o.payment_method == "cod":
        o.payment_status = "paid"
    db.flush()
    ledger.on_status_change(db, o, old_status, new_status, user.email or user.role)
    method = o.delivery_method or "delivery"
    label = (services.PICKUP_NOTIFY.get(new_status) if method == "pickup" else None) or services.NOTIFY_ON.get(new_status)
    ref = services.order_label(o)
    if label:
        mer = db.query(models.Merchant).get(o.merchant_id) if o.merchant_id else None
        plan = db.query(models.Plan).get(mer.plan_id) if mer and mer.plan_id else None
        # full status-update notifications are a plan feature; basic plans get confirmed / cancelled only
        if services.plan_perm(plan, "status_notifications") or new_status in services.BASIC_NOTIFY:
            services.notify_customer(db, o, label, "Your order %s: %s." % (ref, services.status_label(new_status, method).lower()),
                                     event="order_cancelled" if new_status == "cancelled" else "delivery_update" if new_status in ("out", "delivered") else "order_status",
                                     status_code=new_status)
    if role == "customer" and new_status == "cancelled" and o.merchant_id:
        services.notify_merchant_users(db, o.merchant_id, "Order cancelled",
                                       "%s was cancelled by the customer." % ref, o.id, event="order_cancelled", ctx=services.order_ctx(db, o, "cancelled"))
    return o


def _order_for_action(db: Session, user: models.User, order_id: str) -> models.Order:
    o = db.query(models.Order).filter((models.Order.id == order_id) | (models.Order.order_no == order_id)).first()
    if not o:
        raise HTTPException(status_code=404, detail="Order not found")
    if user.role == "staff":
        if not rbac.has_perm(db, user, "orders.manage"):
            raise HTTPException(status_code=403, detail="You don't have the Manage Orders permission")
        if o.merchant_id != user.merchant_id:
            raise HTTPException(status_code=404, detail="Order not found")
    if user.role == "admin":
        raise HTTPException(status_code=403, detail="Only the Super Admin can change orders")
    if user.role == "merchant" and o.merchant_id != user.merchant_id:
        raise HTTPException(status_code=404, detail="Order not found")
    if user.role == "customer" and o.customer_email != user.email:
        raise HTTPException(status_code=404, detail="Order not found")
    return o


@app.post("/api/orders/{order_id}/status", response_model=schemas.OrderOut)
def set_status(order_id: str, body: schemas.StatusIn, db: Session = Depends(get_db),
               user: models.User = Depends(require_user)):
    o = _order_for_action(db, user, order_id)
    apply_status(db, o, body.status, user, body.reason)
    db.commit()
    db.refresh(o)
    return o


class AdminStatusIn(BaseModel):
    status: str
    reason: str
    notify: bool = True


@app.put("/api/admin/orders/{order_id}/status", response_model=schemas.OrderOut)
def admin_edit_order_status(order_id: str, body: AdminStatusIn, request: Request, db: Session = Depends(get_db),
                            user: models.User = Depends(require_role("admin"))):
    """G2V-Vaasal Admin override: set ANY status (including corrections the normal flow forbids).
    A reason is mandatory and the change is written to the audit history with the admin's identity and IP."""
    o = _order_for_action(db, user, order_id)
    new = (body.status or "").strip()
    if new not in services.STATUS_LABELS:
        raise HTTPException(status_code=422, detail="Unknown status")
    reason = re.sub(r"\s+", " ", (body.reason or "").strip())
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="Give a reason (at least 5 characters). It is saved in the audit history.")
    old = o.status
    if new == old:
        raise HTTPException(status_code=409, detail="The order is already %s." % services.STATUS_LABELS[old][0])
    if old == "cancelled" and new != "cancelled":      # reinstating: the stock must be available again
        short = []
        for l in (o.lines or []):
            p = db.query(models.Product).get(l.get("id"))
            if p and (p.stock or 0) < int(l.get("qty", 0)):
                short.append(p.name)
        if short:
            raise HTTPException(status_code=409, detail="Can't reinstate: not enough stock for " + ", ".join(short[:3]))
        for l in (o.lines or []):
            p = db.query(models.Product).get(l.get("id"))
            if p:
                p.stock = (p.stock or 0) - int(l.get("qty", 0))
        o.cancel_reason = ""
        if o.payment_method == "cod" and o.payment_status == "cancelled":
            o.payment_status = "cod"
    if new == "cancelled" and old != "cancelled":
        o.cancel_reason = ("Cancelled by admin: " + reason)[:200]
        _restock(db, o)
        if o.payment_status == "cod":
            o.payment_status = "cancelled"
    if new == "delivered" and o.payment_method == "cod" and o.payment_status in ("cod", "pending"):
        o.payment_status = "paid"
    if old == "delivered" and new != "delivered" and o.payment_method == "cod" and o.payment_status == "paid":
        o.payment_status = "cod"
    o.status = new
    o.stage = services.STAGE_OF[new]
    services.log_status(db, o, old, new, user, reason, kind="admin_edit", ip=request.client.host if request.client else "")
    db.flush()
    ledger.on_status_change(db, o, old, new, user.email)
    if body.notify:
        method = o.delivery_method or "delivery"
        msg = "Your order %s is now %s (updated by G2V-Vaasal Admin)." % (services.order_label(o), services.status_label(new, method).lower())
        services.notify_customer(db, o, "Order status updated", msg)
        if o.merchant_id:
            services.notify_merchant_users(db, o.merchant_id, "Order status updated by Admin",
                                           "%s: %s → %s. Reason: %s" % (services.order_label(o), services.status_label(old, method, False),
                                                                          services.status_label(new, method, False), reason), o.id)
    m = db.query(models.Merchant).get(o.merchant_id) if o.merchant_id else None
    if m:
        services.sync_subscription(db, m)      # re-opening / cancelling changes the plan's order count
    db.commit()
    db.refresh(o)
    return o


@app.get("/api/orders/{order_id}/history")
def order_history(order_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    """Status audit trail. Everyone who may see the order may see it, but identities are limited:
    admin sees full details, a merchant sees staff names, a customer/rider only sees roles."""
    o = get_order_for(db, user, order_id)
    rows = (db.query(models.OrderStatusHistory).filter(models.OrderStatusHistory.order_id == o.id)
            .order_by(models.OrderStatusHistory.id).all())
    method = o.delivery_method or "delivery"
    role_label = {"admin": "G2V-Vaasal Admin", "superadmin": "G2V-Vaasal Admin", "staff": "Store staff", "merchant": "Store", "rider": "Delivery partner",
                  "customer": "Customer", "system": "System"}
    out = []
    for r in rows:
        who = role_label.get(r.changed_by_role, r.changed_by_role or "System")
        if user.role in ADMIN_ROLES:
            who = "%s (%s)" % (r.changed_by_name or r.changed_by_email or who, role_label.get(r.changed_by_role, r.changed_by_role))
        elif user.role in STORE_ROLES and r.changed_by_role in ("merchant", "rider", "staff"):
            who = "%s (%s)" % (r.changed_by_name or who, role_label[r.changed_by_role])
        elif user.role == "customer" and r.changed_by_role == "customer":
            who = "You"
        item = {"id": r.id, "kind": r.kind, "from_status": r.from_status, "to_status": r.to_status,
                "from_label": services.status_label(r.from_status, method, user.role == "customer") if r.from_status else "",
                "to_label": services.status_label(r.to_status, method, user.role == "customer"),
                "changed_by": who, "changed_by_role": r.changed_by_role, "reason": r.reason, "changed_at": r.changed_at,
                "admin_override": r.kind == "admin_edit"}
        if user.role in ADMIN_ROLES:
            item["email"] = r.changed_by_email
            item["ip"] = r.ip
        out.append(item)
    return out


@app.post("/api/orders/{order_id}/advance", response_model=schemas.OrderOut)
def advance_order(order_id: str, db: Session = Depends(get_db),
                  user: models.User = Depends(require_role("rider", "merchant", "admin"))):
    o = _order_for_action(db, user, order_id)
    nxt = services.NEXT_STEP.get(o.status)
    if not nxt:
        raise HTTPException(status_code=409, detail="This order can't be advanced further")
    apply_status(db, o, nxt, user)
    db.commit()
    db.refresh(o)
    return o


@app.post("/api/orders/{order_id}/stage", response_model=schemas.OrderOut)
def set_stage(order_id: str, body: schemas.StageIn, db: Session = Depends(get_db),
              user: models.User = Depends(require_role("rider", "merchant", "admin"))):
    o = _order_for_action(db, user, order_id)
    target = STAGES[max(0, min(3, body.stage))]
    apply_status(db, o, target, user)
    db.commit()
    db.refresh(o)
    return o


@app.post("/api/orders/{order_id}/payment", response_model=schemas.OrderOut)
def update_payment(order_id: str, body: schemas.PaymentUpdateIn, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("merchant", "admin"))):
    o = _order_for_action(db, user, order_id)
    if body.payment_status not in ("paid", "pending"):
        raise HTTPException(status_code=422, detail="Invalid payment status")
    o.payment_status = body.payment_status
    o.payment_ref = body.payment_ref.strip()[:60]
    services.notify_customer(db, o, "Payment " + ("received" if body.payment_status == "paid" else "pending"),
                             "Payment for order %s is marked %s." % (services.order_label(o), body.payment_status),
                             event="payment_confirmation" if body.payment_status == "paid" else "general")
    db.commit()
    db.refresh(o)
    return o


@app.get("/api/orders/{order_id}/riders")
def order_rider_candidates(order_id: str, db: Session = Depends(get_db),
                           user: models.User = Depends(require_role("merchant", "admin"))):
    """Delivery partners that can serve this order's PIN, nearest first."""
    o = _order_for_action(db, user, order_id)
    if o.delivery_method == "pickup":
        return []
    target = geo.Point(pincode=o.pincode)
    pt = geo.pin_point(db, o.pincode)
    if pt:
        target.lat, target.lng = pt
    res = []
    for r in db.query(models.Rider).all():
        if rider_belongs_to(r, o.merchant_id) and rider_serves(db, r, o.pincode, target):
            res.append(rider_out(db, r, target))
    res.sort(key=lambda r: (not r["online"], r["distance_km"] is None, r["distance_km"] or 0))
    return res


@app.post("/api/orders/{order_id}/assign", response_model=schemas.OrderOut)
def assign_order(order_id: str, body: schemas.AssignOrderIn, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("rider", "merchant", "admin"))):
    o = _order_for_action(db, user, order_id)
    if o.status in ("delivered", "cancelled"):
        raise HTTPException(status_code=409, detail="This order is already closed")
    if o.delivery_method == "pickup":
        raise HTTPException(status_code=409, detail="This is a store-pickup order. It doesn't need a delivery partner.")
    r = db.query(models.Rider).get(body.rider_id)
    if not r:
        raise HTTPException(status_code=404, detail="Rider not found")
    if not rider_belongs_to(r, o.merchant_id):
        raise HTTPException(status_code=403, detail="This delivery partner works for a different store")
    if user.role != "rider" and not r.online and settings_service.get(db, "delivery")["require_online_partner"]:
        raise HTTPException(status_code=409, detail="%s is offline. Only online delivery partners can be assigned." % r.name)
    if user.role == "rider":
        if user.rider_id != r.id:
            raise HTTPException(status_code=403, detail="You can only accept orders for yourself")
        if o.assigned_to and o.assigned_to != r.id:
            raise HTTPException(status_code=409, detail="This order was already taken")
        if o.status not in ("confirmed", "packing"):
            raise HTTPException(status_code=409, detail="The store hasn't confirmed this order yet")
        if not r.online:
            raise HTTPException(status_code=409, detail="Go online to accept orders")
    target = geo.Point(pincode=o.pincode)
    pt = geo.pin_point(db, o.pincode)
    if pt:
        target.lat, target.lng = pt
    if not rider_serves(db, r, o.pincode, target):
        raise HTTPException(status_code=422, detail="%s doesn't serve PIN code %s." % (r.name, o.pincode or "-"))
    o.assigned_to = r.id
    if o.status == "confirmed":
        apply_status(db, o, "packing", user)
    db.commit()
    db.refresh(o)
    return o


@app.post("/api/orders/{order_id}/assign-staff", response_model=schemas.OrderOut)
def assign_staff(order_id: str, body: schemas.AssignStaffIn, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("merchant", "admin"))):
    """The merchant hands a confirmed order to one of the store's own staff members."""
    o = _order_for_action(db, user, order_id)
    if o.status not in ("confirmed", "packing", "out"):
        raise HTTPException(status_code=409, detail="Staff can be assigned only after the order is confirmed and while it is open")
    if body.staff_id is None:
        if o.staff_id:
            services.log_status(db, o, o.status, o.status, user, "Staff removed: %s" % (o.staff_name or o.staff_id), kind="staff")
        o.staff_id, o.staff_name = None, ""
    else:
        s = db.query(models.User).get(body.staff_id)
        if not s or s.role != "staff" or s.merchant_id != o.merchant_id:
            raise HTTPException(status_code=404, detail="Staff member not found for this store")
        if (s.status or "active") != "active":
            raise HTTPException(status_code=409, detail="%s is not active" % s.name)
        if o.staff_id == s.id:
            return o
        o.staff_id, o.staff_name = s.id, s.name
        services.log_status(db, o, o.status, o.status, user, "Assigned to staff: %s" % s.name, kind="staff")
        services.notify(db, s.id, "Order assigned to you", "Order %s has been assigned to you." % (o.order_no or o.id), o.id)
    db.commit()
    db.refresh(o)
    return o


# ---------- Health ----------
@app.get("/api/health")
def health():
    return {"status": "ok", "service": "vaasal", "time": datetime.now().isoformat()}


# Feature routers (stores, addresses, notifications, subscriptions, invoices, ...)
app.include_router(extras.router)
app.include_router(recovery.router)
app.include_router(billing.router)
app.include_router(catalog_api.router)
app.include_router(settings_api.router)
app.include_router(admin_api.router)
app.include_router(user_admin.router)
import cr_api  # noqa: E402  (CR-11 features)
app.include_router(cr_api.router)


# ============================================================
# STATIC FRONT-END
# Only the public front-end assets are served (never backend/*.py or the DB).
# ============================================================
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
app.mount("/js", StaticFiles(directory=os.path.join(FRONTEND_DIR, "js")), name="js")
if os.path.isdir(os.path.join(FRONTEND_DIR, "assets")):
    app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND_DIR, "assets")), name="assets")


@app.get("/styles.css", include_in_schema=False)
def styles():
    return FileResponse(os.path.join(FRONTEND_DIR, "styles.css"), media_type="text/css")


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
def index():
    return FileResponse(os.path.join(FRONTEND_DIR, "index.html"), media_type="text/html")
