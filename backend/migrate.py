# -*- coding: utf-8 -*-
"""Vaasal — in-place schema migration + data backfill.

Runs on every start-up and is idempotent:
  * creates missing tables,
  * adds missing columns to existing tables (SQLite `ALTER TABLE ADD COLUMN`),
  * creates unique indexes SQLite can't add via ALTER,
  * back-fills new data (PIN reference data, service areas, merchant short
    codes / subscription windows, order numbers, plan catalogue, payment methods).
Existing rows are never deleted.
"""
import re
from datetime import date, datetime, timedelta

from sqlalchemy import func, inspect, text

from database import Base, engine, SessionLocal
import models
import geo
import pricing
import services
import rbac
from auth import hash_password

# PIN reference data (approximate locality centroids — good for ~km-level
# distance estimates; merchants/customers can supply exact lat/lng).
PINCODES = [
    ("600017", "T. Nagar", "Chennai", 13.0418, 80.2341),
    ("600020", "Adyar", "Chennai", 13.0067, 80.2570),
    ("600042", "Velachery", "Chennai", 12.9815, 80.2180),
    ("600040", "Anna Nagar", "Chennai", 13.0850, 80.2101),
    ("600090", "Besant Nagar", "Chennai", 13.0002, 80.2668),
    ("600004", "Mylapore", "Chennai", 13.0339, 80.2707),
    ("600034", "Nungambakkam", "Chennai", 13.0569, 80.2425),
    ("600032", "Guindy", "Chennai", 13.0067, 80.2206),
    ("600045", "Tambaram", "Chennai", 12.9249, 80.1000),
    ("600008", "Egmore", "Chennai", 13.0732, 80.2609),
    ("600028", "R.A. Puram", "Chennai", 13.0270, 80.2709),
    ("600041", "Thiruvanmiyur", "Chennai", 12.9830, 80.2594),
    ("600096", "Perungudi", "Chennai", 12.9650, 80.2461),
    ("600083", "Ashok Nagar", "Chennai", 13.0373, 80.2123),
    ("600078", "K.K. Nagar", "Chennai", 13.0415, 80.1996),
    ("600024", "Kodambakkam", "Chennai", 13.0521, 80.2255),
    ("600061", "Nanganallur", "Chennai", 12.9810, 80.1947),
    ("600100", "Medavakkam", "Chennai", 12.9171, 80.1920),
]

PLAN_REV = 3
# Subscription catalogue (rev 3). Prices are the monthly BASE price; GST and the 3-month
# discount are applied by pricing.py. `orders_month` is the cap per calendar month and
# `orders` is the total allowed in one plan term (a plan ends at its validity or that
# total, whichever comes first). "Unlimited" is stored as the string "Unlimited".
PLAN_DEFS = [
    dict(id="p0", name="Trial", monthly_base=0, price=0, cycle="30 Days", featured=False, duration_days=30, sort_order=0,
         tagline="Try Vaasal risk-free",
         limits={"products": 20, "orders_month": 20, "orders": 20, "staff": 1, "branches": 1, "zones": 1, "max_order_value": 10000},
         permissions={"rev": PLAN_REV, "export_reports": False, "priority_listing": False, "status_notifications": False},
         limitations=["One-time 30-day trial for new stores", "No live status updates to customers", "No order export"]),
    dict(id="p1", name="Starter", monthly_base=499, price=499, cycle="Per Month", featured=False, duration_days=30, sort_order=1,
         tagline="For new neighbourhood stores",
         limits={"products": 100, "orders_month": 20, "orders": 600, "staff": 3, "branches": 2, "zones": 2, "max_order_value": 25000},
         permissions={"rev": PLAN_REV, "export_reports": False, "priority_listing": False, "status_notifications": True},
         limitations=["No order export"]),
    dict(id="p2", name="Growth", monthly_base=1499, price=1499, cycle="Per Month", featured=True, duration_days=30, sort_order=2,
         tagline="Most popular for busy marts",
         limits={"products": 500, "orders_month": 30, "orders": 900, "staff": 10, "branches": 5, "zones": 5, "max_order_value": 250000},
         permissions={"rev": PLAN_REV, "export_reports": True, "priority_listing": True, "status_notifications": True},
         limitations=[]),
    dict(id="p3", name="Enterprise", monthly_base=4999, price=4999, cycle="Per Month", featured=False, duration_days=30, sort_order=3,
         tagline="For multi-location chains",
         limits={"products": 5000, "orders_month": 50, "orders": 1500, "staff": 50, "branches": 25, "zones": 20, "max_order_value": "Unlimited"},
         permissions={"rev": PLAN_REV, "export_reports": True, "priority_listing": True, "status_notifications": True},
         limitations=[]),
]
PLAN_DEFAULTS = dict(discount_pct=10.0, gst_pct=18.0)

PAYMENT_METHODS = [
    dict(code="cod", label="Cash on Delivery", kind="offline", logo="assets/pay/cod.svg",
         description="Pay in cash when your order arrives", sort_order=0),
    dict(code="card", label="Card Payment", kind="card", logo="assets/pay/card.svg",
         description="Credit or debit card (secure test gateway)", sort_order=1),
    dict(code="upi", label="UPI", kind="upi", logo="assets/pay/upi.svg",
         description="Pay with Google Pay, PhonePe, Paytm or any UPI ID", sort_order=2),
    dict(code="qr", label="Scan QR Code", kind="qr", logo="assets/pay/upi.svg",
         description="Scan the store's QR code with any UPI app and pay the store directly", sort_order=3),
]
# Older builds listed these as separate methods; they are now options inside UPI.
RETIRED_PAYMENT_METHODS = ("gpay", "phonepe", "paytm")

# Category taxonomy (ids match the codes already stored on merchant products)
CATEGORY_DEFS = [
    ("staples", "Rice & Dal", "அரிசி பருப்பு", "🍚", ["Rice", "Dals & Pulses", "Flours & Grains"]),
    ("spices", "Spices", "மசாலா", "🌶️", ["Whole Spices", "Powders & Masalas"]),
    ("beverages", "Beverages", "பானங்கள்", "🧃", ["Tea & Coffee", "Juices & Drinks"]),
    ("snacks", "Snacks", "தின்பண்டங்கள்", "🍿", ["Biscuits", "Namkeen & Chips"]),
    ("household", "Household", "வீட்டு பொருட்கள்", "🧼", ["Cleaning", "Kitchen & Care"]),
]

# Demo merchant geography, used only to back-fill the original seed stores.
MERCHANT_PINS = {"m1": "600017", "m2": "600020", "m3": "600042", "m4": "600040", "m5": "600090", "m6": "600004"}
MERCHANT_CODES = {"m1": "AFM", "m2": "GVO", "m3": "DNS", "m4": "MSH", "m5": "CKI", "m6": "SGPS"}
RIDER_PINS = {"r1": "600042", "r2": "600017", "r3": "600040"}


# --------------------------------------------------------------------------
def _sqlite_default(col):
    d = col.default
    if d is not None and getattr(d, "is_scalar", False):
        v = d.arg
        if isinstance(v, bool):
            return " DEFAULT %d" % int(v)
        if isinstance(v, (int, float)):
            return " DEFAULT %s" % v
        if isinstance(v, str):
            return " DEFAULT '%s'" % v.replace("'", "''")
    return ""


def upgrade_schema():
    Base.metadata.create_all(bind=engine)
    insp = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            existing = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name in existing:
                    continue
                ddl = "ALTER TABLE %s ADD COLUMN %s %s%s" % (
                    table.name, col.name, col.type.compile(engine.dialect), _sqlite_default(col))
                for fk in col.foreign_keys:               # keep the relationship in the database, not just the ORM
                    ddl += " REFERENCES %s(%s)" % (fk.column.table.name, fk.column.name)
                conn.execute(text(ddl))
        # Unique guards (NULLs are allowed to repeat in SQLite unique indexes)
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_order_no ON orders(order_no)"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_idem ON orders(idempotency_key)"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_merchants_short_code ON merchants(short_code)"))
        # a merchant can hold a given master product only once (manual products have master_id NULL)
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_products_master ON products(merchant_id, master_id) WHERE master_id IS NOT NULL"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_users_role_merchant ON users(role, merchant_id)"))
        # product search / browsing
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_products_merchant_cat ON products(merchant_id, category)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_products_brand ON products(brand)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_products_name ON products(name)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_orders_placed_at ON orders(placed_at)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_users_phone_norm ON users(phone_norm)"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users(username) WHERE username IS NOT NULL"))
        conn.execute(text("UPDATE products SET created_at='2026-01-01 00:00' WHERE created_at IS NULL OR created_at=''"))


def _match_pin(db, text_value):
    t = (text_value or "").lower()
    if not t:
        return None
    for p in db.query(models.Pincode).all():
        if p.area and p.area.lower() in t:
            return p.pincode
    m = re.search(r"\b[1-9]\d{5}\b", t)
    return m.group(0) if m else None


def backfill(db):
    # --- PIN reference ---
    for pin, area, city, lat, lng in PINCODES:
        if not db.query(models.Pincode).get(pin):
            db.add(models.Pincode(pincode=pin, area=area, city=city, state="Tamil Nadu", lat=lat, lng=lng))
    db.flush()

    # --- Plans: move to the current subscription rules (once per revision) ---
    for d in PLAN_DEFS:
        row = db.query(models.Plan).get(d["id"])
        if row is None:
            row = models.Plan(id=d["id"], name=d["name"], price=d["price"])
            db.add(row)
        elif (row.permissions or {}).get("rev") == PLAN_REV:
            continue
        for k, v in dict(PLAN_DEFAULTS, **d).items():
            setattr(row, k, v)
        row.features = pricing.default_features(row)
        last = db.query(func.max(models.PlanVersion.version)).filter(models.PlanVersion.plan_id == row.id).scalar()
        row.version = (last or 0) + 1                    # history starts at v1 for plans with no snapshots yet
        row.updated_at = services.now_str()
        db.flush()
        if not db.query(models.PlanVersion).filter_by(plan_id=row.id, version=row.version).first():
            db.add(models.PlanVersion(plan_id=row.id, version=row.version, snapshot=pricing.snapshot(row),
                                      note="Subscription rules rev %d (GST 18%%, 3-month discount, new limits)" % PLAN_REV,
                                      changed_by="system", changed_at=services.now_str()))
    db.flush()

    # --- Payment methods ---
    for d in PAYMENT_METHODS:
        row = db.query(models.PaymentMethod).get(d["code"])
        if not row:
            db.add(models.PaymentMethod(enabled=True, **d))
        else:                                   # refresh display data, keep the admin's enabled flag
            for k, v in d.items():
                setattr(row, k, v)
    for code in RETIRED_PAYMENT_METHODS:
        row = db.query(models.PaymentMethod).get(code)
        if row:
            row.enabled = False

    # --- Merchants ---
    taken = {m.short_code for m in db.query(models.Merchant).all() if m.short_code}
    for m in db.query(models.Merchant).order_by(models.Merchant.joined).all():
        if not m.short_code:
            code = MERCHANT_CODES.get(m.id)
            if not code or code in taken:
                code = services.suggest_short_code(db, m.name)
            m.short_code = code
            taken.add(code)
            db.flush()
        if not m.pincode:
            m.pincode = MERCHANT_PINS.get(m.id) or _match_pin(db, m.area)
        if m.pincode and (m.lat is None or m.lng is None):
            pt = geo.pin_point(db, m.pincode)
            if pt:
                m.lat, m.lng = pt
        if not m.address:
            m.address = m.area or ""
        if not m.quota_start:
            m.quota_start = (m.plan_start + " 00:00") if m.plan_start else services.now_str()
        if m.pickup_enabled is None:
            m.pickup_enabled = True
        if m.status in ("active", "trial") and not m.plan_expiry and m.plan_id:
            plan = db.query(models.Plan).get(m.plan_id)
            m.plan_start = date.today().isoformat()
            m.plan_expiry = (date.today() + timedelta(days=(plan.duration_days if plan else 30) or 30)).isoformat()
        elif m.status == "expired" and not m.plan_expiry:
            m.plan_start = (date.today() - timedelta(days=60)).isoformat()
            m.plan_expiry = (date.today() - timedelta(days=1)).isoformat()
        # service areas: every PIN whose centroid is within the service radius
        if m.lat is not None and not geo.service_pins(db, "merchant", m.id):
            plan_for_zones = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
            for pin in geo.zone_pins(db, m, (m.service_radius_km or 10) * 0.6, services.plan_limit(plan_for_zones, "zones")):
                db.add(models.ServiceArea(owner_type="merchant", owner_id=m.id, pincode=pin))
        services.sync_subscription(db, m)
    db.flush()

    # --- Riders ---
    for r in db.query(models.Rider).all():
        if not r.pincode:
            r.pincode = RIDER_PINS.get(r.id) or _match_pin(db, r.zone)
        if r.pincode and (r.lat is None or r.lng is None):
            pt = geo.pin_point(db, r.pincode)
            if pt:
                r.lat, r.lng = pt
        if r.lat is not None and not geo.service_pins(db, "rider", r.id):
            pins = {r.pincode} if r.pincode else set()
            for p in db.query(models.Pincode).all():
                if p.lat is not None and geo.haversine_km(r.lat, r.lng, p.lat, p.lng) <= 7:
                    pins.add(p.pincode)
            for pin in pins:
                db.add(models.ServiceArea(owner_type="rider", owner_id=r.id, pincode=pin))
    db.flush()

    # --- Customers: derive PIN from saved area/address text when possible ---
    for u in db.query(models.User).filter(models.User.role == "customer").all():
        if not u.pincode:
            u.pincode = _match_pin(db, (u.area or "") + " " + (u.address or ""))
        if u.pincode and (u.lat is None or u.lng is None):
            pt = geo.pin_point(db, u.pincode)
            if pt:
                u.lat, u.lng = pt
        # Make sure every customer with an address has a saved Address row
        if u.address and u.pincode and not db.query(models.Address).filter(models.Address.user_id == u.id).count():
            db.add(models.Address(user_id=u.id, label="Home", name=u.name, phone=u.phone or "",
                                  line1=u.address, area=u.area or "", pincode=u.pincode,
                                  lat=u.lat, lng=u.lng, is_default=True))
    db.flush()

    # --- Orders: normalise statuses, PIN, and permanent order numbers ---
    pending = (db.query(models.Order).filter(models.Order.order_no.is_(None))
               .order_by(models.Order.placed_at, models.Order.id).all())
    for o in pending:
        if not o.merchant_id:
            continue
        m = db.query(models.Merchant).get(o.merchant_id)
        if not m or not m.short_code:
            continue
        try:
            when = datetime.strptime(o.placed_at, "%Y-%m-%d %H:%M")
        except (ValueError, TypeError):
            when = datetime.now()
        o.order_no = services.next_order_no(db, m, when)
        if not o.pincode:
            o.pincode = _match_pin(db, o.area) or m.pincode
        o.payment_status = o.payment_status or "pending"
        if (o.payment or "").lower().startswith("cash"):
            o.payment_method = "cod"
            o.payment_status = "paid" if o.status == "delivered" else "cod"
        if o.tax is None:
            o.tax = 0
        o.delivery_method = o.delivery_method or "delivery"
        if not o.placed_exact:
            o.placed_exact = (o.placed_at or "") + ":00.000000"
        db.flush()
    db.flush()
    # --- Audit history: give every order created before the audit table existed a starting row ---
    have = {r[0] for r in db.query(models.OrderStatusHistory.order_id).distinct().all()}
    for o in db.query(models.Order).all():
        if o.id not in have:
            db.add(models.OrderStatusHistory(
                order_id=o.id, order_no=o.order_no or o.id, from_status="", to_status=o.status or "placed", kind="created",
                changed_by_role="system", changed_by_name="System", reason="Recorded when order audit history was enabled",
                changed_at=(o.placed_at or "")[:16] + ":00" if o.placed_at else ""))
    backfill_rbac(db)
    backfill_prices(db)
    backfill_identity_and_orders(db)
    db.commit()


def backfill_identity_and_orders(db):
    """Login identifiers, order <-> customer links, and repair of the customer-name bug (see README)."""
    for u in db.query(models.User).filter(models.User.phone_norm.is_(None)).all():
        u.phone_norm = models.normalize_phone(u.phone) or None
    for a in db.query(models.Address).all():
        if not a.state or not a.city:
            row = db.query(models.Pincode).get(a.pincode) if a.pincode else None
            if row:
                a.state = a.state or row.state or ""
                a.city = a.city or row.city or ""
    db.flush()
    users = {u.email: u for u in db.query(models.User).all()}
    names = {u.name.strip().lower() for u in users.values()}
    fixed = []
    for o in db.query(models.Order).filter(models.Order.customer_id.is_(None)).all():
        u = users.get(o.customer_email or "")
        if not u:
            continue
        o.customer_id = u.id
        o.customer_phone = o.customer_phone or u.phone or ""
        # Root cause of the wrong customer name: the checkout form kept the PREVIOUS user's name in a module-level
        # variable and the API trusted it. Orders whose name belongs to a different account are corrected here.
        if (o.customer or "").strip().lower() != u.name.strip().lower() and (o.customer or "").strip().lower() in names:
            fixed.append({"order": o.order_no or o.id, "was": o.customer, "now": u.name})
            o.customer = u.name
    if fixed:
        rbac.audit(db, None, "migration.customer_names", "orders", "", {"corrected": fixed})
    db.flush()


def backfill_prices(db):
    for p in db.query(models.Product).filter(models.Product.list_price.is_(None)).all():
        p.list_price = models._effective_price(p)
    db.flush()


def backfill_rbac(db):
    """RBAC, taxonomy, master catalogue and tax-state data. Idempotent; never deletes anything."""
    # --- accounts: status defaults, one Super Admin ---
    for u in db.query(models.User).all():
        if not u.status:
            u.status = "active"
        if u.token_version is None:
            u.token_version = 0
    db.flush()
    if not db.query(models.User).filter(models.User.role == "superadmin").count():
        admins = db.query(models.User).filter(models.User.role == "admin").order_by(models.User.id).all()
        first = next((a for a in admins if a.email == "admin@vaasal.app"), admins[0] if admins else None)
        if first:
            first.role = "superadmin"          # the existing platform admin becomes the Super Admin
            first.token_version = (first.token_version or 0) + 1
            rbac.audit(db, None, "migration.superadmin", "user", first.id, {"email": first.email})
    # any other pre-existing admin keeps exactly the access it had before RBAC (all grantable permissions)
    for a in db.query(models.User).filter(models.User.role == "admin").all():
        if not db.query(models.UserPermission).filter(models.UserPermission.user_id == a.id).count() \
                and not (a.created_by_id):
            for p in rbac.ADMIN_GRANTABLE:
                db.add(models.UserPermission(user_id=a.id, permission=p))
    db.flush()
    rbac.seed_role_permissions(db)

    # --- categories & subcategories ---
    for i, (code, name, ta, emoji, subs) in enumerate(CATEGORY_DEFS):
        c = db.query(models.Category).filter(models.Category.code == code).first()
        if not c:
            c = models.Category(code=code, name=name, ta=ta, emoji=emoji, sort_order=i)
            db.add(c)
            db.flush()
        for sname in subs:
            scode = re.sub(r"[^a-z0-9]+", "-", sname.lower()).strip("-")
            if not db.query(models.Subcategory).filter_by(category_id=c.id, code=scode).first():
                db.add(models.Subcategory(category_id=c.id, code=scode, name=sname))
    db.flush()
    # categories already in use by merchant products but missing from the taxonomy
    known = {c.code for c in db.query(models.Category).all()}
    for (code,) in db.query(models.Product.category).distinct().all():
        if code and code not in known:
            db.add(models.Category(code=code, name=code.replace("-", " ").title(), sort_order=99))
    db.flush()

    # --- master catalogue: seeded once from the distinct products merchants already sell ---
    flag = db.query(models.PlatformSetting).get("master_seeded")
    if not flag and db.query(models.MasterProduct).count() == 0:
        cats = {c.code: c for c in db.query(models.Category).all()}
        seen, n = set(), 0
        for p in db.query(models.Product).order_by(models.Product.name).all():
            key = ((p.name or "").strip().lower(), (p.unit or "").strip().lower())
            if key in seen or not p.name:
                continue
            seen.add(key)
            n += 1
            db.add(models.MasterProduct(
                sku="MP-%05d" % n, name=p.name, ta=p.ta or "", unit=p.unit or "", tax_pct=p.tax_pct or 0.0,
                image_url=p.image_url or "", emoji=p.emoji or "🛒", keywords=p.keywords or "",
                category_id=cats[p.category].id if p.category in cats else None, suggested_price=p.price,
                created_at=services.now_str(), updated_at=services.now_str()))
        db.add(models.PlatformSetting(key="master_seeded", value="1", updated_at=services.now_str(), updated_by="system"))
    db.flush()

    # --- place of supply for subscription GST ---
    for m in db.query(models.Merchant).all():
        if not (m.state or "").strip() and m.pincode:
            row = db.query(models.Pincode).get(m.pincode)
            if row and row.state:
                m.state = row.state
    # payments made before CGST/SGST tracking keep their single GST line (tax_type stays empty)
    db.flush()

    # --- demo accounts for the limited roles (only on the bundled demo database) ---
    demo_admin = db.query(models.User).filter(models.User.email == "admin@vaasal.app").first()
    if demo_admin and db.query(models.Merchant).get("m1"):
        for email, name, role, extra in [
            ("catalog@vaasal.app", "Catalog Admin", "admin", {}),
            ("staff@annam.store", "Meena (Staff)", "staff", {"merchant_id": "m1"}),
        ]:
            if not db.query(models.User).filter(models.User.email == email).first():
                u = models.User(email=email, name=name, role=role, password_hash=hash_password("vaasal123"),
                                status="active", created_by_id=demo_admin.id, **extra)
                db.add(u)
                db.flush()
                if role == "admin":
                    for p in ("catalog.view", "catalog.manage", "categories.manage", "merchants.view", "reports.view"):
                        db.add(models.UserPermission(user_id=u.id, permission=p, granted_by=demo_admin.id))
    db.flush()


def run():
    upgrade_schema()
    db = SessionLocal()
    try:
        backfill(db)
    finally:
        db.close()


if __name__ == "__main__":
    run()
    print("Migration complete.")
