# -*- coding: utf-8 -*-
"""Vaasal — feature routes: store discovery, addresses, payment methods,
translation, uploads, notifications, subscriptions and invoices."""
import ledger
import base64
import csv
import io
import math
import os
import re
import uuid
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from database import get_db, SessionLocal
import models
import schemas
import geo
import services
import pricing
import billing
import serviceability as pin_service
import settings_service
import translate as tr
import invoice as inv
from deps import current_user, require_user, require_role, my_merchant, get_order_for

router = APIRouter()
UPLOAD_DIR = inv.UPLOAD_DIR


# ============================================================ PIN codes
@router.get("/api/pincodes/{pincode}")
def lookup_pincode(pincode: str, db: Session = Depends(get_db)):
    if not geo.valid_pincode(pincode):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    r = pin_service.check_pin(db, pincode)       # directory data + REAL merchant coverage
    return {"pincode": pincode, "known": r["known"], "area": r["area"], "city": r["city"], "state": r["state"],
            "lat": r["lat"], "lng": r["lng"], "serviceable": r["serviceable"], "merchant_count": r["merchant_count"], "message": r["message"]}


@router.get("/api/serviceability/pin/{pincode}")
def pin_serviceability(pincode: str, db: Session = Depends(get_db)):
    """Which active merchants deliver to this PIN code right now (used by the address form, checkout and browsing)."""
    return pin_service.check_pin(db, pincode)


# ====================================================== Store discovery
def _store_card(db: Session, m: models.Merchant, origin, user, plan_cache: dict) -> Optional[dict]:
    dist, method = geo.distance_between(db, m, origin)
    serviceable, _, _ = geo.merchant_serves(db, m, origin)
    plan = plan_cache.get(m.plan_id)
    if plan is None and m.plan_id:
        plan = db.query(models.Plan).get(m.plan_id)
        plan_cache[m.plan_id] = plan
    note, available = "", True
    if m.status in ("expired", "cancelled", "pending", "inactive"):
        available, note = False, "Temporarily unavailable"
    elif ledger.block_reason(db, m):
        available, note = False, "Temporarily unavailable"
    elif not m.accepting_orders:
        available, note = False, "Not accepting orders right now"
    else:
        olimit = services.plan_limit(plan, "orders")
        if olimit is not None and services.plan_orders_used(db, m) >= olimit:
            available, note = False, "Busy - not taking new orders"
        mlimit = services.plan_limit(plan, "orders_month")
        if available and mlimit is not None and services.month_orders_used(db, m) >= mlimit:
            available, note = False, "Busy - back next month"
    in_stock = db.query(models.Product).filter(models.Product.merchant_id == m.id,
                                               models.Product.stock > 0).count()
    if available and in_stock == 0:
        available, note = False, "No items in stock"
    if available and not serviceable:
        note = "Outside this store's delivery area"
    return {
        "id": m.id, "name": m.name, "area": m.area, "address": m.address, "pincode": m.pincode,
        "lat": m.lat, "lng": m.lng, "rating": m.rating, "logo_url": m.logo_url or "",
        "distance_km": dist, "match": method, "serviceable": serviceable,
        "available": available, "availability_note": note, "item_count": in_stock,
        "plan_name": plan.name if plan else None,
        "priority": bool(services.plan_perm(plan, "priority_listing")),
        "delivery_eta": m.delivery_eta or "", "delivery_fee": m.delivery_fee,
        "pickup_enabled": bool(m.pickup_enabled),
        "free_delivery_above": m.free_delivery_above, "convenience_fee": m.convenience_fee or 0,
        "is_favorite": bool(user and user.favorite_shop == m.id),
    }


@router.get("/api/stores/nearby")
def nearby_stores(pincode: Optional[str] = None, lat: Optional[float] = None, lng: Optional[float] = None,
                  radius_km: float = 10, db: Session = Depends(get_db),
                  user: Optional[models.User] = Depends(current_user)):
    """Stores around a customer. Uses latitude/longitude when known and falls
    back to PIN codes (centroid distance, then same-PIN / same-district match)."""
    origin = geo.Point(pincode=(pincode or "").strip() or None, lat=lat, lng=lng)
    source = "coordinates" if lat is not None and lng is not None else "pincode"
    if user and user.role == "customer" and not origin.pincode and origin.lat is None:
        origin.pincode, origin.lat, origin.lng = user.pincode, user.lat, user.lng
        source = "profile"
    if origin.pincode and not geo.valid_pincode(origin.pincode):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    if origin.lat is None and origin.pincode:
        pt = geo.pin_point(db, origin.pincode)
        if pt:
            origin.lat, origin.lng = pt
    if not origin.pincode and origin.lat is None:
        raise HTTPException(status_code=422, detail="Add a PIN code or share your location to find stores near you")
    mx = float(settings_service.get(db, "maps")["max_search_radius_km"])
    radius = max(1.0, min(float(radius_km), mx))
    prow = db.query(models.Pincode).get(origin.pincode) if origin.pincode else None

    cards, beyond = [], []
    cache = {}
    changed = False
    for m in db.query(models.Merchant).all():
        changed = services.sync_subscription(db, m) or changed
        card = _store_card(db, m, origin, user, cache)
        d, method = card["distance_km"], card["match"]
        if method in ("geo", "pin-centroid") and d is not None:
            (cards if d <= radius else beyond).append(card)
        elif method in ("pincode", "area"):
            cards.append(card)
        elif origin.pincode and origin.pincode in geo.service_pins(db, "merchant", m.id):
            cards.append(card)
    if changed:
        db.commit()

    def key(c):
        d = c["distance_km"]
        bucket = int(d // 2) if d is not None else 99
        return (not c["available"], not c["serviceable"], bucket, not c["priority"], d if d is not None else 999)
    cards.sort(key=key)
    msg = ""
    if not cards:
        nearest = sorted((c for c in beyond if c["distance_km"] is not None), key=lambda c: c["distance_km"])
        msg = "No stores found within %g km of %s." % (radius, ("PIN " + origin.pincode) if origin.pincode else "your location")
        if nearest:
            msg += " The nearest store, %s, is %.1f km away - try a larger radius." % (nearest[0]["name"], nearest[0]["distance_km"])
        else:
            msg += " Try a different PIN code or a larger radius."
    return {"origin": {"pincode": origin.pincode, "lat": origin.lat, "lng": origin.lng,
                       "area": prow.area if prow else "", "source": source},
            "radius_km": radius, "stores": cards, "message": msg}


@router.get("/api/stores/{merchant_id}/serviceability")
def serviceability(merchant_id: str, pincode: str, lat: Optional[float] = None, lng: Optional[float] = None,
                   db: Session = Depends(get_db)):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Store not found")
    if not geo.valid_pincode(pincode):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    target = geo.Point(pincode=pincode, lat=lat, lng=lng)
    if lat is None:
        pt = geo.pin_point(db, pincode)
        if pt:
            target.lat, target.lng = pt
    ok, dist, method = geo.merchant_serves(db, m, target)
    services.sync_subscription(db, m)
    open_ = m.status not in ("expired", "cancelled", "pending", "inactive") and m.accepting_orders and not ledger.block_reason(db, m)
    msg = "" if ok and open_ else (
        "%s doesn't deliver to PIN code %s." % (m.name, pincode) if not ok else "%s isn't accepting orders right now." % m.name)
    return {"serviceable": ok and open_, "distance_km": dist, "method": method, "message": msg}


# ================================================================ Addresses
def _require_serviceable(db: Session, pincode: str):
    """An address can only be saved when real, active merchants deliver to its PIN code."""
    r = pin_service.check_pin(db, pincode)
    if not r["serviceable"]:
        raise HTTPException(status_code=422, detail=r["message"])


def _fill_geo(db: Session, a: models.Address):
    if a.pincode and (not a.city or not a.state):
        row = db.query(models.Pincode).get(a.pincode)
        if row:
            a.city, a.state = a.city or row.city or "", a.state or row.state or ""
    if a.pincode and (a.lat is None or a.lng is None):
        pt = geo.pin_point(db, a.pincode)
        if pt:
            a.lat, a.lng = pt
    if a.pincode and not a.area:
        row = db.query(models.Pincode).get(a.pincode)
        if row:
            a.area, a.city = row.area, a.city or row.city


def _sync_user_default(db: Session, user: models.User):
    d = db.query(models.Address).filter(models.Address.user_id == user.id,
                                        models.Address.is_default == True).first()  # noqa: E712
    if d:
        user.address, user.area, user.pincode, user.lat, user.lng = d.line1, d.area, d.pincode, d.lat, d.lng
        if d.phone and not user.phone:
            user.phone = d.phone


def _only_default(db: Session, user: models.User, keep_id: int):
    db.query(models.Address).filter(models.Address.user_id == user.id,
                                    models.Address.id != keep_id).update({"is_default": False})


@router.get("/api/addresses")
def list_addresses(db: Session = Depends(get_db), user: models.User = Depends(require_role("customer"))):
    rows = (db.query(models.Address).filter(models.Address.user_id == user.id)
            .order_by(models.Address.is_default.desc(), models.Address.id).all())
    return [schemas.AddressOut.model_validate(r).model_dump() for r in rows]


@router.post("/api/addresses")
def add_address(body: schemas.AddressIn, db: Session = Depends(get_db),
                user: models.User = Depends(require_role("customer"))):
    _require_serviceable(db, body.pincode)
    count = db.query(models.Address).filter(models.Address.user_id == user.id).count()
    if count >= 10:
        raise HTTPException(status_code=409, detail="You can save up to 10 addresses")
    a = models.Address(user_id=user.id, **body.model_dump())
    a.name = a.name or user.name
    a.phone = a.phone or user.phone or ""
    a.is_default = body.is_default or count == 0
    _fill_geo(db, a)
    db.add(a)
    db.flush()
    if a.is_default:
        _only_default(db, user, a.id)
        _sync_user_default(db, user)
    db.commit()
    db.refresh(a)
    return schemas.AddressOut.model_validate(a).model_dump()


@router.put("/api/addresses/{address_id}")
def update_address(address_id: int, body: schemas.AddressIn, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("customer"))):
    a = db.query(models.Address).get(address_id)
    if not a or a.user_id != user.id:
        raise HTTPException(status_code=404, detail="Address not found")
    _require_serviceable(db, body.pincode)
    pin_changed = body.pincode != a.pincode
    for k, v in body.model_dump().items():
        setattr(a, k, v)
    if pin_changed and body.lat is None:
        a.lat = a.lng = None
    _fill_geo(db, a)
    if body.is_default:
        _only_default(db, user, a.id)
    db.flush()
    _sync_user_default(db, user)
    db.commit()
    db.refresh(a)
    return schemas.AddressOut.model_validate(a).model_dump()


@router.delete("/api/addresses/{address_id}")
def delete_address(address_id: int, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("customer"))):
    a = db.query(models.Address).get(address_id)
    if not a or a.user_id != user.id:
        raise HTTPException(status_code=404, detail="Address not found")
    was_default = a.is_default
    db.delete(a)
    db.flush()
    if was_default:
        nxt = db.query(models.Address).filter(models.Address.user_id == user.id).order_by(models.Address.id).first()
        if nxt:
            nxt.is_default = True
    _sync_user_default(db, user)
    db.commit()
    return {"ok": True}


# ======================================================== Payment methods
def platform_methods(db: Session):
    """Payment options the platform allows right now (Super Admin switches + payment gateway)."""
    gateway_on = settings_service.enabled(db, "payment")        # Settings → Payment Gateway master switch
    return [pm for pm in db.query(models.PaymentMethod).filter(models.PaymentMethod.enabled == True)  # noqa: E712
            .order_by(models.PaymentMethod.sort_order).all()
            if not (pm.kind in ("card", "upi") and not gateway_on)]


def store_methods(db: Session, store: Optional[models.Merchant]):
    """Payment options a store offers ITS customers: platform options the merchant switched on.
    "Scan QR Code" also needs the store's UPI ID / QR. NULL choice = every platform option."""
    out = []
    has_qr = bool(store and (store.upi_id or store.upi_qr_url))
    chosen = store.payment_methods if store is not None else None
    for pm in platform_methods(db):
        if pm.kind == "qr" and not has_qr:
            continue
        if chosen is not None and pm.code not in chosen:
            continue
        out.append(pm)
    return out


@router.get("/api/payment-methods")
def payment_methods(merchant_id: Optional[str] = None, db: Session = Depends(get_db)):
    """Payment options shown at checkout. With merchant_id: only what that store offers its customers."""
    out = []
    store = db.query(models.Merchant).get(merchant_id) if merchant_id else None
    if merchant_id and not store:
        raise HTTPException(status_code=404, detail="Store not found")
    for pm in (store_methods(db, store) if store else [p for p in platform_methods(db) if p.kind != "qr"]):
        out.append({"code": pm.code, "label": pm.label, "kind": pm.kind, "logo": pm.logo,
                    "description": pm.description, "enabled": True, "available": True,
                    "note": ("Test mode: no real money is charged" if pm.kind in ("card", "upi") and PAYMENT_MODE == "test"
                         else "You pay the store directly. It confirms the payment." if pm.kind == "qr" else "")})
    return out


@router.put("/api/payment-methods/{code}")
def toggle_payment_method(code: str, enabled: bool, db: Session = Depends(get_db),
                          user: models.User = Depends(require_role("admin"))):
    pm = db.query(models.PaymentMethod).get(code)
    if not pm:
        raise HTTPException(status_code=404, detail="Unknown payment method")
    pm.enabled = enabled
    db.commit()
    return {"code": code, "enabled": enabled}


# ======================================================== Tamil translation
@router.get("/api/translate")
def translate_name(text: str, db: Session = Depends(get_db),
                   user: models.User = Depends(require_role("merchant", "admin"))):
    text = re.sub(r"\s+", " ", (text or "").strip())
    if len(text) > 80:
        raise HTTPException(status_code=422, detail="Product name is too long")
    if not text:
        return {"text": "", "tamil": "", "source": "empty", "approximate": False}
    # Reuse a merchant's earlier translation of the same name first.
    prior = (db.query(models.Product)
             .filter(models.Product.name.ilike(text), models.Product.ta != "").first())
    if prior and tr.TAMIL_RE.search(prior.ta or ""):
        return {"text": text, "tamil": prior.ta, "source": "catalog", "approximate": False}
    tamil, source, approx = tr.translate(text)
    return {"text": text, "tamil": tamil, "source": source, "approximate": approx}


# ================================================================ Uploads
MAX_UPLOAD = 2 * 1024 * 1024


@router.post("/api/uploads")
def upload_image(body: schemas.UploadIn, user: models.User = Depends(require_role("merchant", "admin"))):
    from PIL import Image
    m = re.match(r"^data:image/(png|jpeg|jpg|webp);base64,(.+)$", body.data_url or "", re.S)
    if not m:
        raise HTTPException(status_code=422, detail="Upload a PNG, JPG or WebP image")
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except Exception:
        raise HTTPException(status_code=422, detail="The image could not be read")
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="Image is too large (max 2 MB)")
    kind = "logo" if body.kind == "logo" else "product"
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except Exception:
        raise HTTPException(status_code=422, detail="That file is not a valid image")
    limit = 600 if kind == "logo" else 800
    img.thumbnail((limit, limit))
    folder = os.path.join(UPLOAD_DIR, kind + "s")
    os.makedirs(folder, exist_ok=True)
    name = uuid.uuid4().hex
    if kind == "logo":
        fname = name + ".png"
        img.convert("RGBA").save(os.path.join(folder, fname), "PNG", optimize=True)
    else:
        fname = name + ".jpg"
        img.convert("RGB").save(os.path.join(folder, fname), "JPEG", quality=85, optimize=True)
    return {"url": "/uploads/%ss/%s" % (kind, fname)}


# ========================================================== Notifications
@router.get("/api/notifications")
def list_notifications(db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    rows = (db.query(models.Notification).filter(models.Notification.user_id == user.id)
            .order_by(models.Notification.id.desc()).limit(50).all())
    unread = db.query(models.Notification).filter(models.Notification.user_id == user.id,
                                                  models.Notification.read == False).count()  # noqa: E712
    return {"unread": unread, "items": [schemas.NotificationOut.model_validate(r).model_dump() for r in rows]}


@router.post("/api/notifications/read")
def mark_notifications_read(db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    db.query(models.Notification).filter(models.Notification.user_id == user.id,
                                         models.Notification.read == False).update({"read": True})  # noqa: E712
    db.commit()
    return {"ok": True}


# ========================================================== Subscriptions
PAYMENT_MODE = os.environ.get("VAASAL_PAYMENT_MODE", "test")   # test | live
UPI_RE = re.compile(r"^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]{1,}$")


def _luhn(num: str) -> bool:
    digits = [int(c) for c in num if c.isdigit()]
    if len(digits) < 12:
        return False
    s = 0
    for i, d in enumerate(reversed(digits)):
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        s += d
    return s % 10 == 0


def gateway_charge(method: str, amount: int, upi_id: str, card_number: str, card_expiry: str = None, card_cvv: str = None):
    """Subscription payment gateway.

    Only a TEST gateway is built in (no real money moves): it validates the
    instrument and returns a reference. Set VAASAL_PAYMENT_MODE=live only after
    wiring a real provider here; until then live mode refuses to charge.
    Returns (ok, reference, failure_reason)."""
    _db = SessionLocal()
    try:
        _st = settings_service.load(_db, "payment")
    finally:
        _db.close()
    if not _st["enabled"]:
        return False, "", "Online payments are currently disabled by the administrator"
    if PAYMENT_MODE != "test" or _st["data"]["mode"] != "test" or _st["data"]["gateway"] != "test":
        return False, "", "No live payment gateway is configured on this server"
    ref = "TEST-" + uuid.uuid4().hex[:12].upper()
    if method == "upi":
        if not UPI_RE.match(upi_id or ""):
            return False, ref, "Invalid UPI ID"
    elif method == "card":
        digits = re.sub(r"\D", "", card_number or "")
        if not _luhn(digits):
            return False, ref, "Invalid card number"
        if card_expiry is not None:
            m = re.match(r"^(0[1-9]|1[0-2])\s*/\s*(\d{2})$", (card_expiry or "").strip())
            if not m:
                return False, ref, "Enter the card expiry as MM/YY"
            now = datetime.now()
            if (2000 + int(m.group(2)), int(m.group(1))) < (now.year, now.month):
                return False, ref, "Card has expired"
        if card_cvv is not None and not re.match(r"^\d{3,4}$", (card_cvv or "").strip()):
            return False, ref, "Invalid CVV"
        if digits == "4000000000000002":
            return False, ref, "Card declined by issuer"
    elif method != "netbanking":
        return False, ref, "Unsupported payment method"
    return True, ref, ""


def _payment_out(db: Session, p: models.SubscriptionPayment) -> dict:
    d = schemas.SubscriptionPaymentOut.model_validate(p).model_dump()
    plan = db.query(models.Plan).get(p.plan_id)
    m = db.query(models.Merchant).get(p.merchant_id)
    d["plan_name"] = p.plan_name or (plan.name if plan else p.plan_id)
    if d.get("final_amount") is None:                 # payments made before GST tracking
        d["final_amount"] = float(p.amount or 0)
    d["merchant_name"] = m.name if m else p.merchant_id
    return d


@router.get("/api/subscription/current")
def current_subscription(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    if services.sync_subscription(db, m):
        db.commit()
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    info = services.subscription_info(db, m)
    info["usage"] = {
        "products": db.query(models.Product).filter(models.Product.merchant_id == m.id).count(),
        "products_limit": services.plan_limit(plan, "products"),
        "orders_used": info["orders_used"],
        "orders_limit": services.plan_limit(plan, "orders"),
    }
    info["usage"].update({
        "month_orders_used": info["month_orders_used"], "month_orders_limit": info["month_orders_limit"],
        "zones_used": info["zones_used"], "zones_limit": info["zones_limit"],
        "max_order_value": info["max_order_value"],
    })
    info["terms"] = billing.terms_status(db, m.id)
    info["permissions"] = (plan.permissions if plan else {}) or {}
    info["status_notifications"] = bool(services.plan_perm(plan, "status_notifications"))
    info["used_free"] = db.query(models.SubscriptionPayment).filter(
        models.SubscriptionPayment.merchant_id == m.id, models.SubscriptionPayment.plan_id == "p0",
        models.SubscriptionPayment.status == "paid").count() > 0
    return info


@router.get("/api/subscription/history")
def subscription_history(merchant_id: Optional[str] = None, db: Session = Depends(get_db),
                         user: models.User = Depends(require_role("merchant", "admin"))):
    q = db.query(models.SubscriptionPayment)
    if user.role in ("merchant", "staff"):
        q = q.filter(models.SubscriptionPayment.merchant_id == user.merchant_id)
    elif merchant_id:
        q = q.filter(models.SubscriptionPayment.merchant_id == merchant_id)
    return [_payment_out(db, p) for p in q.order_by(models.SubscriptionPayment.created_at.desc()).limit(200).all()]


@router.post("/api/subscription/checkout")
def subscription_checkout(body: schemas.SubscribeIn, request: Request, db: Session = Depends(get_db),
                          user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    plan = db.query(models.Plan).get(body.plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail="Plan not found")
    if m.status == "inactive":
        raise HTTPException(status_code=403, detail="Your store is inactive after an unsubscribe request. Contact the Super Admin to reactivate it.")
    services.sync_subscription(db, m)
    current = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    exp = services.parse_date(m.plan_expiry)
    live = m.status == "active" and exp and exp >= datetime.now().date()
    if live and current and plan.price < current.price:
        raise HTTPException(status_code=409,
                            detail="You can move to a lower plan after your current plan expires on %s." % m.plan_expiry)
    is_free = not (plan.monthly_base and plan.monthly_base > 0)
    if is_free:
        if db.query(models.SubscriptionPayment).filter(
                models.SubscriptionPayment.merchant_id == m.id,
                models.SubscriptionPayment.plan_id == plan.id,
                models.SubscriptionPayment.status == "paid").count() or (current and current.monthly_base and current.monthly_base > 0):
            raise HTTPException(status_code=409, detail="The Trial plan is a one-time 30-day trial for new stores.")
    elif body.billing_cycle not in pricing.CYCLES:
        raise HTTPException(status_code=422, detail="Choose monthly or 3-month billing")

    # Terms & Conditions: the merchant must have accepted the CURRENT version
    terms = billing.current_terms(db)
    if terms and billing.accepted_version(db, m.id) != terms.version:
        if not (body.accept_terms and body.terms_version == terms.version):
            raise HTTPException(status_code=428, detail="Please read and accept the Merchant Terms & Conditions (version %s) to continue." % terms.version)
        billing.record_acceptance(db, m.id, user, "subscription", terms, request.client.host if request.client else "")

    ctx = pricing.tax_context(db, m)                    # place of supply -> CGST + SGST or IGST
    q = pricing.quote(plan, body.billing_cycle, ctx["tax_type"], ctx["cgst_share"])   # server-side price: nothing from the client is trusted
    p = models.SubscriptionPayment(
        id="sub_" + uuid.uuid4().hex[:14], merchant_id=m.id, plan_id=plan.id, amount=int(round(q["final_amount"])),
        status="pending", created_at=services.now_str(),
        billing_cycle=q["cycle"], months=q["months"], gross_amount=q["gross_amount"], discount_pct=q["discount_pct"],
        discount_amount=q["discount_amount"], base_amount=q["base_amount"], gst_pct=q["gst_pct"],
        gst_amount=q["gst_amount"], rounding_adjustment=q["rounding_adjustment"], final_amount=q["final_amount"],
        plan_version=plan.version or 1, plan_name=plan.name, terms_version=terms.version if terms else "",
        tax_type=q["tax_type"], place_of_supply=ctx["place_of_supply"], supplier_state=ctx["supplier_state"],
        cgst_pct=q["cgst_pct"], cgst_amount=q["cgst_amount"], sgst_pct=q["sgst_pct"], sgst_amount=q["sgst_amount"],
        igst_pct=q["igst_pct"], igst_amount=q["igst_amount"])
    db.add(p)
    if is_free:
        services.activate_plan(db, m, plan, renew_same=False)
        m.status = "trial" if m.status != "active" else "active"
        p.status, p.method, p.txn_ref = "paid", "free", "FREE-" + uuid.uuid4().hex[:8].upper()
        p.paid_at, p.start_date, p.end_date = services.now_str(), m.plan_start, m.plan_expiry
    db.commit()
    db.refresh(p)
    return _payment_out(db, p)


@router.post("/api/subscription/{payment_id}/pay")
def subscription_pay(payment_id: str, body: schemas.SubscriptionPayIn, db: Session = Depends(get_db),
                     user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    p = db.query(models.SubscriptionPayment).get(payment_id)
    if not p or p.merchant_id != m.id:
        raise HTTPException(status_code=404, detail="Payment not found")
    if p.status == "paid":
        return _payment_out(db, p)                    # idempotent
    plan = db.query(models.Plan).get(p.plan_id)
    if body.method == "upi_transfer":
        cfg = billing.payment_config(db)
        if not (cfg["upi_id"] or cfg["qr_url"]):
            raise HTTPException(status_code=409, detail="UPI transfer isn't available yet. Please use another payment method.")
        if p.status == "verifying":
            return _payment_out(db, p)                # idempotent: already waiting for Admin
        billing.submit_transfer(db, p, body.utr)
        db.commit()
        db.refresh(p)
        return _payment_out(db, p)
    ok, ref, reason = gateway_charge(body.method, p.final_amount if p.final_amount is not None else p.amount,
                                     body.upi_id, body.card_number)
    p.method, p.txn_ref = body.method, ref
    if not ok:
        p.status, p.failure_reason = "failed", reason
        db.commit()
        raise HTTPException(status_code=402, detail="Payment failed: " + reason)
    billing.activate_payment(db, p)
    db.commit()
    db.refresh(p)
    return _payment_out(db, p)


# ================================================================ Invoices
def _invoice_order(db, user, order_id):
    if user.role == "rider":
        raise HTTPException(status_code=403, detail="Invoices are not available for this role")
    return get_order_for(db, user, order_id)


@router.get("/api/orders/{order_id}/invoice")
def invoice_json(order_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    return inv.build_invoice(db, _invoice_order(db, user, order_id))


@router.get("/api/orders/{order_id}/invoice.pdf")
def invoice_pdf(order_id: str, layout: str = "a4", db: Session = Depends(get_db),
                user: models.User = Depends(require_user)):
    o = _invoice_order(db, user, order_id)
    layout = "receipt" if layout == "receipt" else "a4"
    pdf = inv.render_pdf(inv.build_invoice(db, o), layout)
    fname = "%s%s.pdf" % (o.order_no or o.id, "_receipt" if layout == "receipt" else "")
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="%s"' % fname})


@router.get("/api/export/orders.csv")
def export_orders(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    if not services.plan_perm(plan, "export_reports"):
        raise HTTPException(status_code=403, detail="Order export is available on the Growth and Enterprise plans. Upgrade to use it.")
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Order No", "Date", "Customer", "Phone", "PIN", "Status", "Items", "Subtotal", "Discount", "Tax", "Delivery", "Convenience fee", "Total", "Payment", "Payment status"])
    for o in db.query(models.Order).filter(models.Order.merchant_id == m.id).order_by(models.Order.placed_at.desc()).all():
        w.writerow([o.order_no or o.id, o.placed_at, o.customer, o.phone, o.pincode, o.status, o.items,
                    o.subtotal, o.discount, o.tax, o.delivery, o.convenience_fee or 0, o.total, o.payment, o.payment_status])
    return Response(content=buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="orders.csv"'})
