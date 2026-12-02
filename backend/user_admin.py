"""Vaasal — Super Admin user management: register, view, edit, status, password reset, delete, history.

Only Super Admin holds `users.manage`. Creating a Super Admin or an Admin is additionally checked here
(never delegated), every change is written to the audit log, e-mail / mobile / username stay unique and
passwords must satisfy the password policy.
"""
import re
import secrets
import string
import uuid
from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

import geo
import identity
import models
import notifier
import rbac
import schemas
import services
from auth import hash_password
from database import get_db
from deps import require_perm

router = APIRouter()
ROLES = ("customer", "merchant", "staff", "admin", "superadmin", "rider")
STATUSES = ("active", "inactive", "suspended")
GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$")
USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,30}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _ip(r: Request) -> str:
    return r.client.host if r.client else ""


def _clean(s) -> str:
    return re.sub(r"\s+", " ", (s or "").strip())


class UserIn(BaseModel):
    role: str
    name: str
    phone: str
    email: str
    username: Optional[str] = None
    password: Optional[str] = None
    confirm_password: Optional[str] = None
    address: str = ""
    area: str = ""
    city: str = ""
    state: str = ""
    pincode: str = ""
    status: str = "active"
    # merchant
    business_name: str = ""
    gstin: str = ""
    business_info: str = ""
    # staff / rider
    merchant_id: Optional[str] = None
    permissions: List[str] = []
    vehicle: str = ""

    @field_validator("role")
    @classmethod
    def _role(cls, v):
        if v not in ROLES:
            raise ValueError("Choose a user category")
        return v

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = _clean(v)
        if len(v) < 2 or len(v) > 80:
            raise ValueError("Enter the full name (2 to 80 characters)")
        return v

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = (v or "").strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v

    @field_validator("phone")
    @classmethod
    def _phone(cls, v):
        return schemas._phone_ok(v)

    @field_validator("username")
    @classmethod
    def _user(cls, v):
        v = (v or "").strip()
        if v and not USERNAME_RE.match(v):
            raise ValueError("Username: 3 to 30 letters, numbers, dot, dash or underscore")
        return v or None

    @field_validator("status")
    @classmethod
    def _status(cls, v):
        if v not in STATUSES:
            raise ValueError("Status must be active, inactive or suspended")
        return v


def _row(db: Session, u: models.User) -> dict:
    d = {"id": u.id, "name": u.name, "email": u.email, "phone": u.phone or "", "username": u.username or "", "role": u.role,
         "status": u.status or "active", "merchant_id": u.merchant_id, "rider_id": u.rider_id, "pincode": u.pincode or "",
         "address": u.address or "", "area": u.area or "", "created_at": str(u.created_at or "")[:16], "last_login": u.last_login or "",
         "created_by": None}
    if u.created_by_id:
        c = db.query(models.User).get(u.created_by_id)
        d["created_by"] = {"id": c.id, "name": c.name, "role": c.role} if c else None
    if u.merchant_id:
        m = db.query(models.Merchant).get(u.merchant_id)
        d["merchant_name"] = m.name if m else ""
        if m and u.role == "merchant":
            d.update({"business_name": m.name, "gstin": m.gstin or "", "business_address": m.address or "", "business_pincode": m.pincode or ""})
    if u.role in ("admin", "staff", "superadmin"):
        d["permissions"] = sorted(rbac.permissions_of(db, u))
    return d


# ---------------------------------------------------------------- list / detail / history
@router.get("/api/superadmin/users")
def list_users(role: str = "", status: str = "", q: str = "", date_from: str = "", date_to: str = "", merchant_id: str = "",
               page: int = 1, page_size: int = 25, db: Session = Depends(get_db), user: models.User = Depends(require_perm("users.manage"))):
    for lbl, v in (("date_from", date_from), ("date_to", date_to)):
        if v and not re.match(r"^\d{4}-\d{2}-\d{2}$", v):
            raise HTTPException(status_code=422, detail="%s must be a date like 2026-11-30" % lbl)
    query = db.query(models.User)
    if role:
        query = query.filter(models.User.role == role)
    if status:
        query = query.filter(models.User.status == status)
    if merchant_id:
        query = query.filter(models.User.merchant_id == merchant_id)
    if date_from:
        query = query.filter(func.date(models.User.created_at) >= date_from)
    if date_to:
        query = query.filter(func.date(models.User.created_at) <= date_to)
    if q.strip():
        like = "%" + q.strip().lower().replace("%", "") + "%"
        digits = models.normalize_phone(q)
        conds = [func.lower(models.User.name).like(like), func.lower(models.User.email).like(like), func.lower(models.User.username).like(like)]
        if len(digits) >= 4:
            conds.append(models.User.phone_norm.like("%" + digits + "%"))
        query = query.filter(or_(*conds))
    total = query.count()
    size = max(1, min(page_size, 100))
    pages = max(1, -(-total // size))
    page = max(1, min(page, pages))
    rows = query.order_by(models.User.id.desc()).offset((page - 1) * size).limit(size).all()
    return {"items": [_row(db, u) for u in rows], "total": total, "page": page, "page_size": size, "pages": pages}


@router.get("/api/superadmin/users/{uid}")
def user_detail(uid: int, db: Session = Depends(get_db), user: models.User = Depends(require_perm("users.manage"))):
    u = db.query(models.User).get(uid)
    if not u:
        raise HTTPException(status_code=404, detail="User not found")
    d = _row(db, u)
    if u.role == "customer":
        d["addresses"] = [{"id": a.id, "label": a.label, "line1": a.line1, "area": a.area, "city": a.city, "state": a.state, "pincode": a.pincode, "is_default": bool(a.is_default)}
                          for a in db.query(models.Address).filter(models.Address.user_id == u.id)]
        d["orders"] = db.query(models.Order).filter(models.Order.customer_id == u.id).count()
    if u.role == "rider" and u.rider_id:
        r = db.query(models.Rider).get(u.rider_id)
        if r:
            d.update({"vehicle": r.vehicle or "", "merchant_id": r.created_by_merchant_id})
    return d


@router.get("/api/superadmin/users/{uid}/history")
def user_history(uid: int, db: Session = Depends(get_db), user: models.User = Depends(require_perm("users.manage"))):
    """Registration + every administrative change made to this account."""
    u = db.query(models.User).get(uid)
    rows = (db.query(models.AuditLog).filter(models.AuditLog.entity == "user", models.AuditLog.entity_id == str(uid))
            .order_by(models.AuditLog.id).all())
    out = [{"at": r.created_at, "action": r.action, "by": r.actor_email, "role": r.actor_role, "detail": r.detail or {}, "ip": r.ip} for r in rows]
    if u and not any(x["action"].endswith(".create") for x in out):      # accounts that registered themselves
        c = db.query(models.User).get(u.created_by_id) if u.created_by_id else None
        out.insert(0, {"at": str(u.created_at or "")[:16], "action": "registered", "by": c.email if c else u.email, "role": c.role if c else u.role,
                       "detail": {"source": "created by " + c.email if c else "self-registration or seed data"}, "ip": ""})
    return out


# ---------------------------------------------------------------- create
def _perms_for(role: str, perms: List[str]) -> List[str]:
    perms = sorted(set(perms or []))
    if role == "admin":
        bad = [p for p in perms if p not in rbac.ADMIN_GRANTABLE]
        if bad:
            raise HTTPException(status_code=422, detail="Cannot be granted to an Admin: " + ", ".join(bad))
    elif role == "staff":
        bad = [p for p in perms if p not in rbac.ROLE_ASSIGNABLE["staff"] or p in rbac.STAFF_FORBIDDEN]
        if bad:
            raise HTTPException(status_code=422, detail="Staff can never be given: " + ", ".join(bad))
    return perms


def _set_perms(db, u, perms, actor):
    if u.role == "staff":
        u.perm_override = True
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    for p in perms:
        db.add(models.UserPermission(user_id=u.id, permission=p, granted_by=actor.id))


@router.post("/api/superadmin/users")
def register_user(body: UserIn, request: Request, db: Session = Depends(get_db), actor: models.User = Depends(require_perm("users.manage"))):
    # Only an existing Super Admin may create Super Admin / Admin accounts (an Admin can never reach this endpoint at all).
    if body.role in ("superadmin", "admin") and actor.role != "superadmin":
        raise HTTPException(status_code=403, detail="Only a Super Admin can register Admin and Super Admin accounts")
    if body.password != body.confirm_password:
        raise HTTPException(status_code=422, detail="Password and confirm password do not match")
    identity.check_password(body.password or "")
    identity.ensure_unique(db, body.email, body.phone, body.username)
    perms = _perms_for(body.role, body.permissions)
    pin = _clean(body.pincode)
    if body.role in ("customer", "merchant", "rider") and not geo.valid_pincode(pin):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    row = db.query(models.Pincode).get(pin) if pin else None
    u = models.User(email=body.email, name=body.name, role=body.role, phone=body.phone, username=body.username,
                    password_hash=hash_password(body.password), status=body.status, created_by_id=actor.id,
                    address=_clean(body.address), area=_clean(body.area) or (row.area if row else ""), pincode=pin or None)
    pt = geo.pin_point(db, pin) if pin else None
    if pt:
        u.lat, u.lng = pt
    import main as app_main                                            # shared helpers (service areas, rider cleanup)
    if body.role == "customer":
        if len(u.address) < 5:
            raise HTTPException(status_code=422, detail="Enter the delivery address (door no, street)")
        db.add(u); db.flush()
        db.add(models.Address(user_id=u.id, label="Home", name=u.name, phone=u.phone, line1=u.address, area=u.area, city=_clean(body.city) or (row.city if row else ""),
                              state=_clean(body.state) or (row.state if row else ""), pincode=pin, lat=u.lat, lng=u.lng, is_default=True))
    elif body.role == "merchant":
        store = _clean(body.business_name)
        if len(store) < 3:
            raise HTTPException(status_code=422, detail="Enter the business name")
        gstin = (body.gstin or "").strip().upper()
        if gstin and not GSTIN_RE.match(gstin):
            raise HTTPException(status_code=422, detail="Enter a valid 15-character GSTIN")
        if len(u.address) < 5:
            raise HTTPException(status_code=422, detail="Enter the business address")
        free = db.query(models.Plan).get("p0")
        m = models.Merchant(id="m" + uuid.uuid4().hex[:10], name=store, owner=u.name, area=u.area, phone=u.phone, status="trial",
                            plan_id=free.id if free else None, joined=datetime.now().strftime("%Y-%m-%d"), login_email=u.email,
                            short_code=services.suggest_short_code(db, store), pincode=pin, lat=u.lat, lng=u.lng, address=u.address,
                            email=u.email, gstin=gstin, state=(row.state if row else "") or _clean(body.state))
        if free:
            services.activate_plan(db, m, free, renew_same=False); m.status = "trial"
        db.add(m); db.flush()
        app_main._default_service_area(db, "merchant", m)
        u.merchant_id = m.id
        db.add(u); db.flush()
    elif body.role == "staff":
        m = db.query(models.Merchant).get(body.merchant_id) if body.merchant_id else None
        if not m:
            raise HTTPException(status_code=422, detail="Choose the merchant this staff member belongs to")
        u.merchant_id, u.pincode, u.area = m.id, m.pincode, m.area or ""
        db.add(u); db.flush()
        _set_perms(db, u, perms, actor)
    elif body.role == "rider":
        m = db.query(models.Merchant).get(body.merchant_id) if body.merchant_id else None
        if not m:
            raise HTTPException(status_code=422, detail="Choose the merchant this delivery partner works for")
        r = models.Rider(id="r" + uuid.uuid4().hex[:10], name=u.name, phone=u.phone, vehicle=_clean(body.vehicle), zone=u.area, pincode=pin,
                         lat=u.lat, lng=u.lng, online=True, created_by_merchant_id=m.id)
        db.add(r); db.flush()
        app_main._set_rider_services(db, r, [pin])
        u.rider_id = r.id
        db.add(u); db.flush()
    else:                                                               # admin / superadmin
        db.add(u); db.flush()
        if body.role == "admin":
            _set_perms(db, u, perms, actor)
    rbac.audit(db, actor, "user.create", "user", u.id, {"role": u.role, "email": u.email, "phone": u.phone, "merchant_id": u.merchant_id, "permissions": perms}, _ip(request))
    db.commit()
    notifier.notify_account(u, "Your Vaasal account", "Your Vaasal account was created. Sign in with this %s and the password you were given." % ("mobile number" if u.phone else "email"), "account_created")
    return _row(db, u)


# ---------------------------------------------------------------- edit
class UserEdit(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    username: Optional[str] = None
    status: Optional[str] = None
    address: Optional[str] = None
    area: Optional[str] = None
    pincode: Optional[str] = None
    business_name: Optional[str] = None
    gstin: Optional[str] = None
    merchant_id: Optional[str] = None
    permissions: Optional[List[str]] = None
    vehicle: Optional[str] = None


@router.put("/api/superadmin/users/{uid}")
def edit_user(uid: int, body: UserEdit, request: Request, db: Session = Depends(get_db), actor: models.User = Depends(require_perm("users.manage"))):
    u = db.query(models.User).get(uid)
    if not u:
        raise HTTPException(status_code=404, detail="User not found")
    before = {"name": u.name, "email": u.email, "phone": u.phone, "status": u.status}
    if body.name is not None:
        n = _clean(body.name)
        if len(n) < 2:
            raise HTTPException(status_code=422, detail="Enter the full name")
        u.name = n
    if body.email is not None:
        e = body.email.strip().lower()
        if not EMAIL_RE.match(e):
            raise HTTPException(status_code=422, detail="Enter a valid email address")
        identity.ensure_unique(db, email=e, exclude_id=u.id); u.email = e
    if body.phone is not None:
        try:
            p = schemas._phone_ok(body.phone)
        except ValueError as ex:
            raise HTTPException(status_code=422, detail=str(ex))
        identity.ensure_unique(db, phone=p, exclude_id=u.id); u.phone = p
    if body.username is not None:
        un = body.username.strip()
        if un and not USERNAME_RE.match(un):
            raise HTTPException(status_code=422, detail="Username: 3 to 30 letters, numbers, dot, dash or underscore")
        identity.ensure_unique(db, username=un or None, exclude_id=u.id); u.username = un or None
    if body.status is not None:
        if body.status not in STATUSES:
            raise HTTPException(status_code=422, detail="Status must be active, inactive or suspended")
        if body.status != "active" and (u.role == "superadmin" or u.id == actor.id):
            raise HTTPException(status_code=403, detail="This account cannot be deactivated or suspended")
        if body.status != (u.status or "active") and body.status != "active":
            u.token_version = (u.token_version or 0) + 1
        u.status = body.status
    if body.pincode is not None and body.pincode and not geo.valid_pincode(body.pincode):
        raise HTTPException(status_code=422, detail="Enter a valid 6-digit PIN code")
    if body.address is not None: u.address = _clean(body.address)
    if body.area is not None: u.area = _clean(body.area)
    if body.pincode is not None:
        u.pincode = body.pincode or None
    if u.role == "customer" and (body.address is not None or body.pincode is not None):
        d = db.query(models.Address).filter(models.Address.user_id == u.id, models.Address.is_default == True).first()  # noqa: E712
        if d:
            d.name, d.phone, d.line1, d.area, d.pincode = u.name, u.phone or d.phone, u.address or d.line1, u.area, u.pincode or d.pincode
    if u.role == "merchant" and u.merchant_id:
        m = db.query(models.Merchant).get(u.merchant_id)
        if m:
            if body.business_name is not None:
                if len(_clean(body.business_name)) < 3:
                    raise HTTPException(status_code=422, detail="Enter the business name")
                m.name = _clean(body.business_name)
            if body.gstin is not None:
                g = body.gstin.strip().upper()
                if g and not GSTIN_RE.match(g):
                    raise HTTPException(status_code=422, detail="Enter a valid 15-character GSTIN")
                m.gstin = g
            m.owner, m.phone, m.email, m.login_email = u.name, u.phone or m.phone, u.email, u.email
            if body.address is not None: m.address = u.address
            if body.pincode is not None and u.pincode: m.pincode = u.pincode
    if u.role == "staff":
        if body.merchant_id and body.merchant_id != u.merchant_id:
            if not db.query(models.Merchant).get(body.merchant_id):
                raise HTTPException(status_code=422, detail="Merchant not found")
            u.merchant_id = body.merchant_id
        if body.permissions is not None:
            _set_perms(db, u, _perms_for("staff", body.permissions), actor)
    if u.role == "admin" and body.permissions is not None:
        if actor.role != "superadmin":
            raise HTTPException(status_code=403, detail="Only a Super Admin can grant Admin permissions")
        _set_perms(db, u, _perms_for("admin", body.permissions), actor)
    if u.role == "rider" and u.rider_id:
        r = db.query(models.Rider).get(u.rider_id)
        if r:
            r.name, r.phone = u.name, u.phone or r.phone
            if body.vehicle is not None: r.vehicle = _clean(body.vehicle)
            if body.merchant_id and db.query(models.Merchant).get(body.merchant_id): r.created_by_merchant_id = body.merchant_id
    rbac.audit(db, actor, "user.update", "user", u.id, {"before": before, "after": {"name": u.name, "email": u.email, "phone": u.phone, "status": u.status},
                                                      "permissions": body.permissions}, _ip(request))
    db.commit()
    return _row(db, u)


# ---------------------------------------------------------------- password reset / delete
class ResetIn(BaseModel):
    password: Optional[str] = None


@router.post("/api/superadmin/users/{uid}/reset-password")
def reset_password(uid: int, body: ResetIn, request: Request, db: Session = Depends(get_db), actor: models.User = Depends(require_perm("users.manage"))):
    u = db.query(models.User).get(uid)
    if not u:
        raise HTTPException(status_code=404, detail="User not found")
    if u.role == "superadmin" and u.id != actor.id and actor.role != "superadmin":
        raise HTTPException(status_code=403, detail="Not allowed")
    generated = None
    pw = (body.password or "").strip()
    if not pw:
        alphabet = string.ascii_letters + string.digits
        pw = "".join(secrets.choice(alphabet) for _ in range(10)) + secrets.choice(string.ascii_letters) + secrets.choice(string.digits)
        generated = pw
    identity.check_password(pw)
    u.password_hash = hash_password(pw)
    u.token_version = (u.token_version or 0) + 1                         # signs the user out everywhere
    rbac.audit(db, actor, "user.password_reset", "user", u.id, {"email": u.email, "generated": bool(generated)}, _ip(request))
    db.commit()
    notifier.notify_account(u, "Your Vaasal password was reset", "An administrator reset your Vaasal password. Sign in with the new password you were given and change it.", "password_reset")
    return {"ok": True, "temporary_password": generated}


@router.delete("/api/superadmin/users/{uid}")
def delete_user(uid: int, request: Request, db: Session = Depends(get_db), actor: models.User = Depends(require_perm("users.manage"))):
    u = db.query(models.User).get(uid)
    if not u:
        return {"ok": True}
    if u.id == actor.id:
        raise HTTPException(status_code=403, detail="You cannot delete your own account")
    if u.role == "superadmin" and db.query(models.User).filter(models.User.role == "superadmin").count() <= 1:
        raise HTTPException(status_code=403, detail="The last Super Admin cannot be deleted")
    info = {"role": u.role, "email": u.email, "name": u.name}
    import main as app_main
    if u.role == "customer":
        open_orders = db.query(models.Order).filter(models.Order.customer_email == u.email, ~models.Order.status.in_(["delivered", "cancelled"])).count()
        if open_orders:
            raise HTTPException(status_code=409, detail="This customer has %d order(s) in progress. Complete or cancel them first." % open_orders)
        db.query(models.Address).filter(models.Address.user_id == u.id).delete()
    elif u.role == "merchant" and u.merchant_id:
        m = db.query(models.Merchant).get(u.merchant_id)
        if m:
            if db.query(models.Order).filter(models.Order.merchant_id == m.id).count():
                raise HTTPException(status_code=409, detail="This store has orders. Suspend the account instead of deleting it.")
            db.query(models.ServiceArea).filter(models.ServiceArea.owner_type == "merchant", models.ServiceArea.owner_id == m.id).delete()
            for r in db.query(models.Rider).filter(models.Rider.created_by_merchant_id == m.id).all():
                app_main._delete_rider(db, r)
            for s in db.query(models.User).filter(models.User.merchant_id == m.id, models.User.role == "staff").all():
                db.query(models.UserPermission).filter(models.UserPermission.user_id == s.id).delete()
                db.query(models.Notification).filter(models.Notification.user_id == s.id).delete()
                db.delete(s)
            db.query(models.ProductImport).filter(models.ProductImport.merchant_id == m.id).delete()
            db.query(models.Product).filter(models.Product.merchant_id == m.id).delete()
            db.flush()
    elif u.role == "rider" and u.rider_id:
        r = db.query(models.Rider).get(u.rider_id)
        if r:
            active = db.query(models.Order).filter(models.Order.assigned_to == r.id, ~models.Order.status.in_(["delivered", "cancelled"])).count()
            if active:
                raise HTTPException(status_code=409, detail="%s has %d delivery(ies) in progress." % (r.name, active))
            db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
            app_main._delete_rider(db, r)
            rbac.audit(db, actor, "user.delete", "user", uid, info, _ip(request))
            db.commit()
            return {"ok": True}
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
    merchant_id = u.merchant_id if u.role == "merchant" else None
    db.delete(u)
    db.flush()
    if merchant_id:
        m = db.query(models.Merchant).get(merchant_id)
        if m:
            db.delete(m)
    rbac.audit(db, actor, "user.delete", "user", uid, info, _ip(request))
    db.commit()
    return {"ok": True}
