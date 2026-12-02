"""Vaasal — role-based access control (RBAC) and audit logging.

Roles (highest to lowest):
    superadmin   complete control; the only role that creates Admin accounts / grants permissions
    admin        only the permissions Super Admin granted to that account (UserPermission rows)
    merchant     owns one store: products, orders, staff, delivery partners, payments, settings
    staff        linked to ONE merchant; only what the merchant assigned (default: view orders / bills / delivery;
                 "Manage Orders" lets them confirm / process / dispatch that store's orders)
    rider        delivery partner registered by (and linked to) one merchant
    customer     browses, orders, tracks (every active customer holds "orders.place")

Every check lives on the backend. The front-end hides what a role may not do, but hiding is cosmetic.
"""
import re
from typing import Iterable, Optional, Set

from sqlalchemy.orm import Session

import models
import services

ROLES = ("superadmin", "admin", "merchant", "staff", "rider", "customer")
ROLE_LABELS = {"superadmin": "Super Admin", "admin": "Admin", "merchant": "Merchant", "staff": "Staff",
               "rider": "Delivery Partner", "customer": "Customer"}

# Permission catalogue: key -> label
PERMISSIONS = {
    # --- platform (Admin accounts, granted one by one by Super Admin) ---
    "catalog.view": "View the Master Product Catalogue",
    "catalog.manage": "Add, edit and delete master products",
    "categories.manage": "Manage categories and subcategories",
    "merchants.view": "View merchant records",
    "merchants.manage": "Edit merchant records",
    "customers.view": "View customers",
    "customers.manage": "Edit and delete customers",
    "riders.view": "View delivery partners",
    "riders.manage": "Manage delivery partners",
    "orders.view": "View orders",
    "reports.view": "View reports and application data",
    "transactions.view": "View transactions and payment records",
    # --- Super Admin only (never grantable to an Admin) ---
    "admins.manage": "Create, edit, suspend and delete Admin accounts",
    "staff.manage_all": "Manage staff accounts of every merchant",
    "subscriptions.manage": "Manage subscriptions and subscription plans",
    "settings.manage": "Manage application settings (GST, payment, terms)",
    "roles.manage": "Manage role permissions",
    "accounts.status": "Activate, deactivate or suspend accounts",
    "audit.view": "View the audit log",
    "users.manage": "Register, edit, suspend, reset and delete any user",
    # --- store level ---
    "products.write": "Add, edit, delete products and manage price / stock",
    "products.import": "Import products from the Master Catalogue",
    "orders.manage": "Manage orders (status, assignment, payment marking)",
    "staff.manage": "Register and manage staff accounts",
    "riders.register": "Register and manage delivery partners",
    "payments.manage": "Initiate and manage payments / subscriptions",
    "payments.view": "View payment records",
    "bills.view": "View bills and invoices",
    "store.settings": "Manage store settings",
    "delivery.track": "Track deliveries",
    "preferred.manage": "Manage Preferred Customers and their discount",
    "points.view": "View subscription points and commission",
    "store.unsubscribe": "Unsubscribe the store from the portal",
    # --- platform (Super Admin only) ---
    "commission.manage": "Set commission rates and adjust merchant points",
    "retention.manage": "Configure order archival / retention",
    # --- customer ---
    "orders.place": "Place orders",
    "addresses.manage": "Manage own delivery addresses",
    # --- delivery partner ---
    "deliveries.view": "View assigned deliveries",
    "deliveries.update": "Update delivery status",
}

ADMIN_GRANTABLE = ["catalog.view", "catalog.manage", "categories.manage", "merchants.view", "merchants.manage",
                   "customers.view", "customers.manage", "riders.view", "riders.manage", "orders.view",
                   "reports.view", "transactions.view"]
SUPERADMIN_ONLY = ["admins.manage", "staff.manage_all", "subscriptions.manage", "settings.manage",
                   "roles.manage", "accounts.status", "audit.view", "users.manage", "commission.manage", "retention.manage"]

MERCHANT_PERMS = ["products.write", "products.import", "orders.manage", "staff.manage", "riders.register",
                  "payments.manage", "payments.view", "bills.view", "store.settings", "delivery.track",
                  "reports.view", "orders.view", "preferred.manage", "points.view", "store.unsubscribe"]
STAFF_PERMS = ["orders.view", "bills.view", "payments.view", "delivery.track"]
RIDER_PERMS = ["deliveries.view", "deliveries.update"]
CUSTOMER_PERMS = ["orders.place", "addresses.manage"]
# What a MERCHANT may switch on / off for each of its own staff members (merchant Staff screen).
MERCHANT_STAFF_GRANTABLE = ["orders.view", "orders.manage", "bills.view", "payments.view", "delivery.track", "reports.view"]

# Defaults used to seed `role_permissions`; Super Admin can change them (within the limits below).
ROLE_DEFAULTS = {
    "merchant": MERCHANT_PERMS,
    "staff": STAFF_PERMS,
    "rider": RIDER_PERMS,
    "admin": ADMIN_GRANTABLE,      # template offered when creating an Admin account
}

# Staff can NEVER hold these, whatever the role-permission table says (hard lock, checked in code).
STAFF_FORBIDDEN = {"products.write", "products.import", "staff.manage", "riders.register",
                   "payments.manage", "store.settings", "preferred.manage", "store.unsubscribe", "points.view"} | set(SUPERADMIN_ONLY)
# Permissions each editable role may be given
ROLE_ASSIGNABLE = {
    "admin": set(ADMIN_GRANTABLE),
    "staff": set(STAFF_PERMS) | {"reports.view", "orders.manage"},
    "merchant": set(MERCHANT_PERMS),
    "rider": set(RIDER_PERMS),
}


def _role_rows(db: Session, role: str) -> Optional[Set[str]]:
    rows = db.query(models.RolePermission.permission).filter(models.RolePermission.role == role).all()
    return {r[0] for r in rows} if rows else None


def permissions_of(db: Session, user: models.User) -> Set[str]:
    """Effective permission keys of a user."""
    if user.role == "superadmin":
        return set(PERMISSIONS)
    if user.role == "admin":
        rows = db.query(models.UserPermission.permission).filter(models.UserPermission.user_id == user.id).all()
        return {r[0] for r in rows} & set(ADMIN_GRANTABLE)
    if user.role == "customer":
        return set(CUSTOMER_PERMS) if (user.status or "active") == "active" else set()
    if user.role == "staff":                     # per-person staff permissions (merchant / Super Admin), else the role default
        rows = db.query(models.UserPermission.permission).filter(models.UserPermission.user_id == user.id).all()
        if rows or getattr(user, "perm_override", False):
            return {r[0] for r in rows} & (ROLE_ASSIGNABLE["staff"] - STAFF_FORBIDDEN)
    if user.role in ("merchant", "staff", "rider"):
        perms = _role_rows(db, user.role)
        if perms is None:
            perms = set(ROLE_DEFAULTS[user.role])
        perms &= ROLE_ASSIGNABLE[user.role]
        if user.role == "staff":
            perms -= STAFF_FORBIDDEN
        return perms
    return set()


def has_perm(db: Session, user: Optional[models.User], perm: str) -> bool:
    return bool(user) and perm in permissions_of(db, user)


# ---------------------------------------------------------------------
# Which permission an Admin needs for the legacy "admin" endpoints.
# Anything not listed here is Super Admin only.
# ---------------------------------------------------------------------
_R = re.compile
ADMIN_RULES = [
    # (path regex, methods, permission)
    (_R(r"^/api/merchants(/[^/]+)?$"), {"GET"}, "merchants.view"),
    (_R(r"^/api/merchants(/[^/]+)?$"), {"PUT"}, "merchants.manage"),
    (_R(r"^/api/admin/customers"), {"GET"}, "customers.view"),
    (_R(r"^/api/admin/customers"), {"PUT", "DELETE"}, "customers.manage"),
    (_R(r"^/api/riders(/[^/]+)?$"), {"GET"}, "riders.view"),
    (_R(r"^/api/riders(/[^/]+)?$"), {"POST", "PUT", "DELETE"}, "riders.manage"),
    (_R(r"^/api/orders"), {"GET"}, "orders.view"),
    (_R(r"^/api/subscription/history$"), {"GET"}, "transactions.view"),
    (_R(r"^/api/uploads$"), {"POST"}, "catalog.manage"),
    (_R(r"^/api/translate$"), {"GET"}, "catalog.manage"),
]


def admin_needs(path: str, method: str) -> Optional[str]:
    for rx, methods, perm in ADMIN_RULES:
        if method in methods and rx.match(path):
            return perm
    return None


# Read-only endpoints a Staff member may call (they are scoped to their merchant in the handlers).
STAFF_GET_RULES = [
    _R(r"^/api/orders(/[^/]+)?$"),
    _R(r"^/api/orders/[^/]+/(invoice|invoice\.pdf|history|pay-info|riders)$"),
    _R(r"^/api/riders$"),
    _R(r"^/api/merchants/[^/]+$"),
    _R(r"^/api/merchants/me/dashboard$"),
    _R(r"^/api/subscription/history$"),
    _R(r"^/api/subscription/[^/]+/invoice(\.pdf)?$"),
]


# Order actions a staff member with "orders.manage" may perform (handlers re-check store + permission).
STAFF_MANAGE_RULES = [
    _R(r"^/api/orders/[^/]+/(status|advance|stage|assign)$"),
]


def staff_may(path: str, method: str, perms: Optional[Set[str]] = None) -> bool:
    if method == "GET" and any(rx.match(path) for rx in STAFF_GET_RULES):
        return True
    if method == "POST" and perms and "orders.manage" in perms and any(rx.match(path) for rx in STAFF_MANAGE_RULES):
        return True
    return False


# ---------------------------------------------------------------------
# Audit log
# ---------------------------------------------------------------------
def audit(db: Session, actor: Optional[models.User], action: str, entity: str = "", entity_id="",
          detail: Optional[dict] = None, ip: str = "") -> None:
    db.add(models.AuditLog(
        actor_id=actor.id if actor else None, actor_email=actor.email if actor else "system",
        actor_role=actor.role if actor else "system", action=action, entity=entity,
        entity_id=str(entity_id), detail=detail or {}, ip=ip or "", created_at=services.now_str()))


def seed_role_permissions(db: Session) -> None:
    """Create the default rows once (never overwrites what Super Admin has changed)."""
    for role, perms in ROLE_DEFAULTS.items():
        if db.query(models.RolePermission).filter(models.RolePermission.role == role).count():
            continue
        for p in perms:
            db.add(models.RolePermission(role=role, permission=p))
