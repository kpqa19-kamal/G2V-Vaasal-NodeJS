"""Vaasal — shared FastAPI dependencies (authentication & role checks)."""
from typing import Optional

from fastapi import Depends, HTTPException, Header, Request
from sqlalchemy.orm import Session

from database import get_db
import models
import geo
import rbac
from auth import decode_token

STORE_ROLES = ("merchant", "staff")      # users bound to one store (merchant_id)
ADMIN_ROLES = ("admin", "superadmin")


def current_user(authorization: Optional[str] = Header(None),
                 db: Session = Depends(get_db)) -> Optional[models.User]:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    payload = decode_token(authorization.split(" ", 1)[1])
    if not payload:
        return None
    user = db.query(models.User).filter(models.User.id == payload.get("uid")).first()
    if not user:
        return None
    if (payload.get("tv") or 0) != (user.token_version or 0):
        return None                          # tokens are revoked when the password / status changes
    if (user.status or "active") != "active":
        raise HTTPException(status_code=403, detail="This account is %s. Contact your administrator." % (user.status or "inactive"))
    return user


def require_user(user: Optional[models.User] = Depends(current_user)) -> models.User:
    if not user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return user


def require_role(*roles):
    """Role gate used by every route. Beyond the plain role test it enforces:
      * Super Admin passes wherever "admin" is allowed;
      * Admin passes only if Super Admin granted the permission that path needs (rbac.ADMIN_RULES);
      * Staff passes where "merchant" is allowed ONLY for the read-only endpoints in rbac.STAFF_GET_RULES."""
    def checker(request: Request, user: models.User = Depends(require_user),
                db: Session = Depends(get_db)) -> models.User:
        role = user.role
        if role == "admin":                      # Admin: only what Super Admin granted, decided per route
            if "admin" in roles:
                need = rbac.admin_needs(request.url.path, request.method)
                if need and rbac.has_perm(db, user, need):
                    return user
            raise HTTPException(status_code=403, detail="You do not have permission for this action")
        if role in roles:
            return user
        if role == "superadmin" and "admin" in roles:
            return user
        if role == "staff" and "merchant" in roles and rbac.staff_may(request.url.path, request.method, rbac.permissions_of(db, user)):
            return user
        raise HTTPException(status_code=403, detail="Forbidden for role " + role)
    return checker


def require_perm(*perms):
    """Permission gate (any one of `perms`). Used for the new, fine-grained endpoints."""
    def checker(user: models.User = Depends(require_user), db: Session = Depends(get_db)) -> models.User:
        have = rbac.permissions_of(db, user)
        if not any(p in have for p in perms):
            raise HTTPException(status_code=403, detail="You do not have permission for this action")
        return user
    return checker


def my_merchant(db: Session, user: models.User) -> models.Merchant:
    """The merchant record a merchant-role user manages."""
    m = db.query(models.Merchant).get(user.merchant_id) if user.merchant_id else None
    if not m:
        raise HTTPException(status_code=404, detail="No store is linked to this account")
    return m


def my_rider(db: Session, user: models.User) -> models.Rider:
    r = db.query(models.Rider).get(user.rider_id) if user.rider_id else None
    if not r:
        raise HTTPException(status_code=404, detail="No delivery profile is linked to this account")
    return r


def can_see(db: Session, user: models.User, o: models.Order) -> bool:
    if user.role == "superadmin":
        return True
    if user.role == "admin":
        return rbac.has_perm(db, user, "orders.view")
    if user.role == "customer":
        return o.customer_email == user.email
    if user.role == "staff" and not rbac.has_perm(db, user, "orders.view"):
        return False
    if user.role in STORE_ROLES:
        return bool(user.merchant_id) and o.merchant_id == user.merchant_id
    if user.role == "rider":
        if o.assigned_to == user.rider_id:
            return True
        r = db.query(models.Rider).get(user.rider_id)
        if r and r.created_by_merchant_id not in (None, o.merchant_id):
            return False                      # a store's private partner can't see other stores' orders
        return bool(r and not o.assigned_to and o.status in ("confirmed", "packing")
                    and o.delivery_method != "pickup"
                    and geo.rider_serves(db, r, o.pincode))
    return False


def get_order_for(db: Session, user: models.User, order_id: str) -> models.Order:
    o = db.query(models.Order).filter((models.Order.id == order_id) | (models.Order.order_no == order_id)).first()
    if not o or not can_see(db, user, o):
        raise HTTPException(status_code=404, detail="Order not found")
    return o
