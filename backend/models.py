"""Vaasal — SQLAlchemy ORM models.

All changes versus the original schema are additive (new columns / tables) so
existing databases keep working; `migrate.py` upgrades them in place.
"""
from datetime import datetime
from sqlalchemy import (
    Column, String, Integer, Float, Boolean, ForeignKey, DateTime, JSON, Text,
    UniqueConstraint, Index, CheckConstraint, func
)
from sqlalchemy import event
from sqlalchemy.orm import relationship
from database import Base


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    email = Column(String, unique=True, index=True, nullable=False)
    name = Column(String, nullable=False)
    role = Column(String, nullable=False)           # customer | merchant | staff | rider | admin | superadmin
    password_hash = Column(String, nullable=False)
    merchant_id = Column(String, nullable=True)     # for merchant users
    rider_id = Column(String, nullable=True)        # for rider users
    # Customer profile (saved for reuse on future orders)
    address = Column(String, default="")
    area = Column(String, default="")
    phone = Column(String, default="")
    favorite_shop = Column(String, nullable=True)   # preferred merchant id
    # Service-area data (customer's default delivery location)
    pincode = Column(String, index=True, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    created_at = Column(DateTime, server_default=func.now())
    # --- RBAC additions ---
    status = Column(String, default="active")        # active | suspended | inactive
    created_by_id = Column(Integer, nullable=True)   # who registered this account (staff / rider / admin)
    last_login = Column(String, default="")
    token_version = Column(Integer, default=0)       # bump to invalidate every issued token
    phone_norm = Column(String, index=True, nullable=True)   # last 10 digits of `phone`, kept in sync automatically (login lookup)
    username = Column(String, unique=True, index=True, nullable=True)
    perm_override = Column(Boolean, default=False)     # staff: permissions were set explicitly (UserPermission rows, may be none)


class Address(Base):
    """Saved delivery addresses for a customer."""
    __tablename__ = "addresses"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True, nullable=False)
    label = Column(String, default="Home")
    name = Column(String, default="")
    phone = Column(String, default="")
    line1 = Column(String, default="")
    area = Column(String, default="")
    city = Column(String, default="")
    pincode = Column(String, index=True, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    is_default = Column(Boolean, default=False)
    state = Column(String, default="")
    landmark = Column(String, default="")


class OtpCode(Base):
    __tablename__ = "otp_codes"
    id = Column(Integer, primary_key=True)
    phone = Column(String, index=True, nullable=False)   # normalized (digits only)
    code = Column(String, nullable=False)
    expires_at = Column(Integer, nullable=False)    # unix epoch seconds
    used = Column(Boolean, default=False)


class Pincode(Base):
    """Reference table: PIN code -> locality + approximate centroid."""
    __tablename__ = "pincodes"
    pincode = Column(String, primary_key=True)
    area = Column(String, default="")
    city = Column(String, default="")
    state = Column(String, default="")
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)


class ServiceArea(Base):
    """PIN codes a merchant / rider serves (many-to-many, scalable)."""
    __tablename__ = "service_areas"
    id = Column(Integer, primary_key=True)
    owner_type = Column(String, nullable=False)     # merchant | rider
    owner_id = Column(String, nullable=False)
    pincode = Column(String, nullable=False, index=True)
    # Delivery zone state: only ACTIVE zones count toward the plan's zone limit
    # and only active zones serve customers. Deactivated rows are kept so they can
    # be re-enabled later (subject to the limit).
    active = Column(Boolean, default=True)
    __table_args__ = (
        UniqueConstraint("owner_type", "owner_id", "pincode", name="uq_service_area"),
        Index("ix_service_owner", "owner_type", "owner_id"),
    )


class Plan(Base):
    __tablename__ = "plans"
    id = Column(String, primary_key=True)
    name = Column(String, nullable=False)
    price = Column(Integer, nullable=False)
    cycle = Column(String, default="month")         # display label of the validity
    featured = Column(Boolean, default=False)
    tagline = Column(String, default="")
    limits = Column(JSON, default=dict)             # {products, orders, commission}
    features = Column(JSON, default=list)           # [str]
    duration_days = Column(Integer, default=30)     # validity used for expiry
    permissions = Column(JSON, default=dict)        # {export_reports, priority_listing, ...}
    limitations = Column(JSON, default=list)        # [str] shown on comparison page
    sort_order = Column(Integer, default=0)
    # --- pricing (all payable amounts are derived server-side, see pricing.py) ---
    monthly_base = Column(Float, default=0.0)       # monthly price BEFORE GST
    discount_pct = Column(Float, default=10.0)      # discount on the 3-month bundle (applied before GST)
    gst_pct = Column(Float, default=18.0)           # GST rate for this plan
    version = Column(Integer, default=1)            # bumped on every admin change
    updated_at = Column(String, default="")
    commission_pct = Column(Float, nullable=True)   # platform commission on completed orders (NULL = default by plan name)


class PlanVersion(Base):
    """Immutable snapshot of a plan's configuration (one row per version)."""
    __tablename__ = "plan_versions"
    id = Column(Integer, primary_key=True)
    plan_id = Column(String, index=True, nullable=False)
    version = Column(Integer, nullable=False)
    snapshot = Column(JSON, default=dict)
    note = Column(String, default="")
    changed_by = Column(String, default="")
    changed_at = Column(String, default="")
    __table_args__ = (UniqueConstraint("plan_id", "version", name="uq_plan_version"),)


class Terms(Base):
    """Merchant Terms & Conditions, versioned. Publishing a new version asks merchants to re-accept."""
    __tablename__ = "terms"
    id = Column(Integer, primary_key=True)
    version = Column(String, unique=True, nullable=False)
    title = Column(String, default="")
    body = Column(Text, default="")
    published_at = Column(String, default="")
    published_by = Column(String, default="")


class TermsAcceptance(Base):
    __tablename__ = "terms_acceptances"
    id = Column(Integer, primary_key=True)
    merchant_id = Column(String, index=True, nullable=False)
    user_id = Column(Integer, nullable=True)
    user_email = Column(String, default="")
    version = Column(String, nullable=False)
    context = Column(String, default="")            # signup | subscription | prompt
    accepted_at = Column(String, default="")
    ip = Column(String, default="")


class Merchant(Base):
    __tablename__ = "merchants"
    id = Column(String, primary_key=True)
    name = Column(String, nullable=False)
    owner = Column(String, nullable=False)
    area = Column(String, default="")
    phone = Column(String, default="")
    rating = Column(Float, default=5.0)
    plan_id = Column(String, ForeignKey("plans.id"), nullable=True)
    status = Column(String, default="trial")        # active|trial|pending|expired|cancelled
    joined = Column(String, default="")
    login_email = Column(String, nullable=True)      # the merchant account's login username
    # Branding & contact (used on invoices)
    short_code = Column(String, index=True, nullable=True)   # e.g. SGPS
    address = Column(String, default="")
    email = Column(String, default="")
    gstin = Column(String, default="")
    logo_url = Column(String, default="")
    upi_id = Column(String, default="")
    upi_qr_url = Column(String, default="")     # store's own payment QR image (uploaded)
    upi_note = Column(String, default="")       # message shown to customers next to the UPI details
    # Location & service
    pincode = Column(String, index=True, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    service_radius_km = Column(Float, default=10.0)
    accepting_orders = Column(Boolean, default=True)
    # Delivery configuration (only configured values are shown to customers)
    delivery_fee = Column(Integer, default=29)
    free_delivery_above = Column(Integer, default=499)
    convenience_fee = Column(Integer, default=0)       # flat per-order fee, set by the Super Admin only
    payment_methods = Column(JSON, nullable=True)          # payment options this store offers (codes); NULL = every platform option
    preferred_discount_pct = Column(Float, default=0.0)   # discount for this merchant's Preferred Customers (0 = off)
    commission_override_pct = Column(Float, nullable=True)  # Super Admin override; NULL = use the plan's commission
    delivery_eta = Column(String, default="")
    # Subscription window
    plan_start = Column(String, nullable=True)       # YYYY-MM-DD
    plan_expiry = Column(String, nullable=True)      # YYYY-MM-DD
    quota_start = Column(String, nullable=True)      # "YYYY-MM-DD HH:MM": orders after this count toward the plan's order limit
    expiry_reason = Column(String, default="")       # "" | "duration" | "orders": why the plan expired
    pickup_enabled = Column(Boolean, default=True)   # customers may choose Store Pickup
    state = Column(String, default="")               # place of supply for subscription GST (e.g. Tamil Nadu)

    products = relationship("Product", back_populates="merchant", cascade="all, delete-orphan")


class Product(Base):
    __tablename__ = "products"
    id = Column(String, primary_key=True)
    name = Column(String, nullable=False)
    ta = Column(String, default="")
    category = Column(String, index=True)
    price = Column(Integer, nullable=False)
    was = Column(Integer, nullable=True)
    unit = Column(String, default="")
    emoji = Column(String, default="🛒")
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True)
    stock = Column(Integer, default=0)
    tags = Column(JSON, default=list)
    # Optional size/price options, e.g. [{"unit":"500 g","price":40}, ...].
    sizes = Column(JSON, default=list)
    # Free-text search aids (use-cases, aliases) e.g. "biryani pulao aromatic".
    keywords = Column(String, default="")
    image_url = Column(String, default="")
    tax_pct = Column(Float, default=0.0)             # GST % applied on top of price
    # --- master catalogue link (imported products are merchant-owned copies) ---
    master_id = Column(Integer, ForeignKey("master_products.id"), nullable=True, index=True)
    sku = Column(String, default="")
    brand = Column(String, default="")
    description = Column(Text, default="")
    subcategory = Column(String, default="")
    # --- merchant-private / listing data ---
    purchase_price = Column(Integer, nullable=True)      # never exposed on public product APIs
    merchant_sku = Column(String, default="")            # the merchant's own code (the master SKU stays in `sku`)
    created_at = Column(String, default=lambda: datetime.now().strftime("%Y-%m-%d %H:%M"), index=True)
    # price the customer sees first (first size's price when the product has sizes); used for price filters / sorting
    list_price = Column(Integer, index=True)

    merchant = relationship("Merchant", back_populates="products")


class Rider(Base):
    __tablename__ = "riders"
    id = Column(String, primary_key=True)
    name = Column(String, nullable=False)
    phone = Column(String, default="")
    vehicle = Column(String, default="")
    zone = Column(String, default="")
    rating = Column(Float, default=5.0)
    online = Column(Boolean, default=True)
    pincode = Column(String, index=True, nullable=True)
    lat = Column(Float, nullable=True)
    lng = Column(Float, nullable=True)
    # NULL = platform delivery partner (created by G2V-Vaasal Admin). Otherwise the id of the
    # merchant who registered the partner; that partner only works for that store.
    created_by_merchant_id = Column(String, ForeignKey("merchants.id"), nullable=True, index=True)


class Order(Base):
    __tablename__ = "orders"
    id = Column(String, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True)
    customer = Column(String, default="")
    customer_email = Column(String, index=True, nullable=True)
    area = Column(String, default="")
    address = Column(String, default="")
    phone = Column(String, default="")
    payment = Column(String, default="Cash on Delivery")
    items = Column(Integer, default=0)
    subtotal = Column(Integer, default=0)
    delivery = Column(Integer, default=0)
    discount = Column(Integer, default=0)            # coupon savings in rupees
    coupon = Column(String, default="")              # applied coupon code
    total = Column(Integer, default=0)
    # placed(New) | pending | confirmed | packing(Processing) | out | delivered | cancelled
    status = Column(String, default="placed", index=True)
    stage = Column(Integer, default=0)               # 0..3 (legacy delivery stage)
    assigned_to = Column(String, ForeignKey("riders.id"), nullable=True, index=True)
    placed_at = Column(String, default="")
    lines = Column(JSON, default=list)               # [{id,name,qty,price,emoji,unit,tax_pct,...}]
    # --- additions ---
    order_no = Column(String, index=True, nullable=True)   # VAASAL_<MERCHANT>_<DDMMYYYY>_<SEQ>
    pincode = Column(String, index=True, nullable=True)    # delivery PIN code
    tax = Column(Integer, default=0)
    staff_id = Column(Integer, nullable=True)           # store staff member handling the order (set after confirmation)
    staff_name = Column(String, default="")
    convenience_fee = Column(Integer, default=0)       # snapshot of the merchant's fee when the order was placed
    preferred_pct = Column(Float, default=0.0)          # Preferred Customer discount % applied (snapshot)
    preferred_discount = Column(Integer, default=0)     # Preferred Customer discount amount (Rs.)
    commission_pct = Column(Float, nullable=True)       # commission rate snapshot at placement (applied on completion)
    archived = Column(Boolean, default=False, index=True)   # moved out of the active order listings by retention
    archived_at = Column(String, default="")
    purged = Column(Boolean, default=False)             # details permanently deleted; financial values kept
    payment_method = Column(String, default="cod")         # payment method code
    payment_status = Column(String, default="pending")     # pending | paid | cod | failed
    payment_ref = Column(String, default="")
    idempotency_key = Column(String, nullable=True)
    cancel_reason = Column(String, default="")
    delivery_method = Column(String, default="delivery")   # delivery | pickup
    placed_exact = Column(String, index=True, nullable=True)
    # --- customer + delivery snapshot taken when the order is placed (history never changes afterwards) ---
    customer_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    customer_phone = Column(String, default="")      # the customer's own mobile (the delivery contact stays in `phone`)
    city = Column(String, default="")
    state = Column(String, default="")
    landmark = Column(String, default="")   # "YYYY-MM-DD HH:MM:SS.ffffff", used for the plan order quota


class OrderStatusHistory(Base):
    """Audit trail: one row for every order status change (who, when, from, to, why)."""
    __tablename__ = "order_status_history"
    id = Column(Integer, primary_key=True)
    order_id = Column(String, index=True, nullable=False)
    order_no = Column(String, default="")
    from_status = Column(String, default="")
    to_status = Column(String, nullable=False)
    kind = Column(String, default="status")          # created | status | admin_edit
    changed_by_id = Column(Integer, nullable=True)
    changed_by_email = Column(String, default="")
    changed_by_name = Column(String, default="")
    changed_by_role = Column(String, default="")     # customer | merchant | rider | admin | system
    reason = Column(String, default="")
    changed_at = Column(String, default="")
    ip = Column(String, default="")


class OrderSequence(Base):
    """Per merchant, per day counter that backs order numbers."""
    __tablename__ = "order_sequences"
    merchant_id = Column(String, primary_key=True)
    date_key = Column(String, primary_key=True)      # DDMMYYYY
    last_seq = Column(Integer, nullable=False, default=0)


class Notification(Base):
    __tablename__ = "notifications"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True, nullable=False)
    order_id = Column(String, nullable=True)
    title = Column(String, default="")
    body = Column(String, default="")
    read = Column(Boolean, default=False)
    created_at = Column(String, default="")


class SubscriptionPayment(Base):
    __tablename__ = "subscription_payments"
    id = Column(String, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True, nullable=False)
    plan_id = Column(String, ForeignKey("plans.id"), nullable=False)
    amount = Column(Integer, default=0)
    status = Column(String, default="pending")       # pending | paid | failed
    method = Column(String, default="")
    txn_ref = Column(String, default="")
    start_date = Column(String, nullable=True)
    end_date = Column(String, nullable=True)
    created_at = Column(String, default="")
    paid_at = Column(String, nullable=True)
    failure_reason = Column(String, default="")
    # --- stored transaction values (invoices are generated from these, never recomputed) ---
    billing_cycle = Column(String, default="monthly")   # monthly | quarterly | trial
    months = Column(Integer, default=1)
    gross_amount = Column(Float, nullable=True)         # monthly base x months, before discount
    discount_pct = Column(Float, nullable=True)
    discount_amount = Column(Float, nullable=True)
    base_amount = Column(Float, nullable=True)          # taxable value (after discount)
    gst_pct = Column(Float, nullable=True)
    gst_amount = Column(Float, nullable=True)
    rounding_adjustment = Column(Float, nullable=True)  # final - (base + gst)
    final_amount = Column(Float, nullable=True)         # amount payable
    plan_version = Column(Integer, nullable=True)
    plan_name = Column(String, default="")              # name at the time of purchase
    terms_version = Column(String, default="")
    invoice_no = Column(String, default="")
    # --- GST breakup of the subscription (intra-state: CGST + SGST, inter-state: IGST) ---
    tax_type = Column(String, default="")               # intra | inter
    place_of_supply = Column(String, default="")        # recipient (merchant) state
    supplier_state = Column(String, default="")
    cgst_pct = Column(Float, nullable=True)
    cgst_amount = Column(Float, nullable=True)
    sgst_pct = Column(Float, nullable=True)
    sgst_amount = Column(Float, nullable=True)
    igst_pct = Column(Float, nullable=True)
    igst_amount = Column(Float, nullable=True)


class PlatformSetting(Base):
    """Admin-managed key/value settings (e.g. the UPI ID / QR merchants send subscription money to)."""
    __tablename__ = "platform_settings"
    key = Column(String, primary_key=True)
    value = Column(Text, default="")
    updated_at = Column(String, default="")
    updated_by = Column(String, default="")


class PaymentMethod(Base):
    """Customer payment methods the platform supports."""
    __tablename__ = "payment_methods"
    code = Column(String, primary_key=True)          # cod | upi | gpay | phonepe | paytm
    label = Column(String, nullable=False)
    kind = Column(String, default="offline")         # offline | upi
    logo = Column(String, default="")
    description = Column(String, default="")
    enabled = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)


# ======================================================================
# RBAC, audit log and the master product catalogue
# ======================================================================
class RolePermission(Base):
    """Default permission set of a role (editable by Super Admin)."""
    __tablename__ = "role_permissions"
    id = Column(Integer, primary_key=True)
    role = Column(String, nullable=False, index=True)
    permission = Column(String, nullable=False)
    __table_args__ = (UniqueConstraint("role", "permission", name="uq_role_perm"),)


class UserPermission(Base):
    """Permissions granted to one Admin account by Super Admin."""
    __tablename__ = "user_permissions"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    permission = Column(String, nullable=False)
    granted_by = Column(Integer, nullable=True)
    __table_args__ = (UniqueConstraint("user_id", "permission", name="uq_user_perm"),)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True)
    actor_id = Column(Integer, nullable=True, index=True)
    actor_email = Column(String, default="")
    actor_role = Column(String, default="")
    action = Column(String, index=True, nullable=False)     # e.g. admin.create, product.import
    entity = Column(String, default="")
    entity_id = Column(String, default="")
    detail = Column(JSON, default=dict)
    ip = Column(String, default="")
    created_at = Column(String, default="", index=True)


class Category(Base):
    __tablename__ = "categories"
    id = Column(Integer, primary_key=True)
    code = Column(String, unique=True, nullable=False)      # slug; stored on merchant products (Product.category)
    name = Column(String, nullable=False)
    ta = Column(String, default="")
    emoji = Column(String, default="🛒")
    sort_order = Column(Integer, default=0)
    active = Column(Boolean, default=True)
    subcategories = relationship("Subcategory", back_populates="category", cascade="all, delete-orphan")


class Subcategory(Base):
    __tablename__ = "subcategories"
    id = Column(Integer, primary_key=True)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=False, index=True)
    code = Column(String, nullable=False)
    name = Column(String, nullable=False)
    active = Column(Boolean, default=True)
    category = relationship("Category", back_populates="subcategories")
    __table_args__ = (UniqueConstraint("category_id", "code", name="uq_subcategory"),)


class MasterProduct(Base):
    """Central catalogue entry. Merchants can import it but never edit it."""
    __tablename__ = "master_products"
    id = Column(Integer, primary_key=True)
    sku = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    ta = Column(String, default="")
    brand = Column(String, default="")
    description = Column(Text, default="")
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=True, index=True)
    subcategory_id = Column(Integer, ForeignKey("subcategories.id"), nullable=True, index=True)
    unit = Column(String, default="")
    tax_pct = Column(Float, default=0.0)
    image_url = Column(String, default="")
    emoji = Column(String, default="🛒")
    keywords = Column(String, default="")
    suggested_price = Column(Integer, nullable=True)         # optional hint, not binding
    active = Column(Boolean, default=True)
    created_by = Column(Integer, nullable=True)
    created_at = Column(String, default="")
    updated_at = Column(String, default="")
    category = relationship("Category")
    subcategory = relationship("Subcategory")


class ProductImport(Base):
    """Which master product a merchant product was imported from (also the duplicate guard)."""
    __tablename__ = "product_imports"
    id = Column(Integer, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), nullable=False, index=True)
    master_id = Column(Integer, ForeignKey("master_products.id"), nullable=False, index=True)
    product_id = Column(String, ForeignKey("products.id"), nullable=True, index=True)
    imported_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    batch_id = Column(String, default="")
    imported_at = Column(String, default="")
    __table_args__ = (UniqueConstraint("merchant_id", "master_id", name="uq_product_import"),)


def _effective_price(p):
    try:
        if p.sizes:
            return int(p.sizes[0]["price"])
    except (KeyError, TypeError, ValueError, IndexError):
        pass
    return int(p.price or 0)


@event.listens_for(Product, "before_insert")
@event.listens_for(Product, "before_update")
def _set_list_price(mapper, connection, target):
    target.list_price = _effective_price(target)


def normalize_phone(raw) -> str:
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    return digits[-10:] if len(digits) >= 10 else digits


@event.listens_for(User, "before_insert")
@event.listens_for(User, "before_update")
def _sync_phone_norm(mapper, connection, target):
    target.phone_norm = normalize_phone(target.phone) or None


# ======================================================================
# Central application settings (Super Admin)
# ======================================================================
class AppSetting(Base):
    """One row per settings section (payment, whatsapp, sms, email, maps, general, tax, delivery).
    `data` holds non-secret fields; `secrets` holds the credentials as one encrypted blob (never returned by the API)."""
    __tablename__ = "app_settings"
    section = Column(String, primary_key=True)
    data = Column(JSON, default=dict)
    secrets = Column(Text, default="")
    enabled = Column(Boolean, default=False)
    updated_at = Column(String, default="")
    updated_by = Column(String, default="")


class SettingsHistory(Base):
    """Configuration change history. Secret values are never stored here, only that they changed."""
    __tablename__ = "settings_history"
    id = Column(Integer, primary_key=True)
    section = Column(String, index=True, nullable=False)
    field = Column(String, default="")
    old_value = Column(String, default="")
    new_value = Column(String, default="")
    is_secret = Column(Boolean, default=False)
    changed_by = Column(String, default="")
    changed_at = Column(String, default="", index=True)
    ip = Column(String, default="")


class NotificationLog(Base):
    """Every external message (WhatsApp / SMS / e-mail) the app tried to send."""
    __tablename__ = "notification_log"
    id = Column(Integer, primary_key=True)
    channel = Column(String, index=True)
    event = Column(String, default="")
    recipient = Column(String, default="")
    status = Column(String, default="")          # sent | failed | skipped
    detail = Column(String, default="")
    created_at = Column(String, default="", index=True)



# =====================================================================
# CR-11: preferred customers, unsubscribe, commission, subscription points,
#        monthly reports, retention, scheduled jobs
# =====================================================================
class PreferredCustomer(Base):
    """A customer a merchant marked as Preferred. Kept per merchant (the same person can be preferred
    by one store and regular at another)."""
    __tablename__ = "preferred_customers"
    __table_args__ = (UniqueConstraint("merchant_id", "customer_id", name="ux_preferred_merchant_customer"),)
    id = Column(Integer, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True, nullable=False)
    customer_id = Column(Integer, ForeignKey("users.id"), index=True, nullable=False)
    note = Column(String, default="")
    created_at = Column(String, default="")
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)


class UnsubscribeRequest(Base):
    """A merchant's request to leave the portal (audit trail; never deleted)."""
    __tablename__ = "unsubscribe_requests"
    id = Column(Integer, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True, nullable=False)
    requested_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    requested_by = Column(String, default="")
    reason = Column(String, default="")
    status = Column(String, default="submitted", index=True)    # submitted | reactivated
    previous_status = Column(String, default="")
    plan_id = Column(String, default="")
    created_at = Column(String, default="", index=True)
    processed_at = Column(String, default="")
    processed_by = Column(String, default="")
    admin_note = Column(String, default="")


class CommissionRateChange(Base):
    """History of commission % changes (per plan or per-merchant override)."""
    __tablename__ = "commission_rate_changes"
    id = Column(Integer, primary_key=True)
    scope = Column(String, nullable=False)          # plan | merchant
    ref_id = Column(String, index=True, nullable=False)
    old_pct = Column(Float, nullable=True)
    new_pct = Column(Float, nullable=True)
    changed_by = Column(String, default="")
    changed_at = Column(String, default="", index=True)
    note = Column(String, default="")


class CommissionTransaction(Base):
    """One commission charge (order completed) or reversal (completed order cancelled / refunded).
    Amounts are integer paise. `idem_key` makes a second charge for the same order impossible."""
    __tablename__ = "commission_transactions"
    __table_args__ = (Index("ix_commission_merchant_created", "merchant_id", "created_at"),)
    id = Column(Integer, primary_key=True)
    order_id = Column(String, ForeignKey("orders.id"), index=True, nullable=False)
    order_no = Column(String, default="")
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True, nullable=False)
    kind = Column(String, nullable=False)           # charge | reversal
    base_paise = Column(Integer, default=0)         # eligible selling amount
    pct = Column(Float, default=0.0)
    amount_paise = Column(Integer, default=0)       # commission (+ charge, - reversal)
    deducted_paise = Column(Integer, default=0)     # points actually taken from (or given back to) the balance
    shortfall_paise = Column(Integer, default=0)    # part not covered by points (recovered from the next subscription)
    idem_key = Column(String, unique=True, nullable=False)
    created_at = Column(String, default="")
    created_by = Column(String, default="")


class MerchantPoints(Base):
    """Current point balance per merchant (derived from point_ledger, updated in the same transaction)."""
    __tablename__ = "merchant_points"
    __table_args__ = (CheckConstraint("balance_paise >= 0", name="ck_points_balance_nonneg"),
                      CheckConstraint("shortfall_paise >= 0", name="ck_points_shortfall_nonneg"))
    merchant_id = Column(String, ForeignKey("merchants.id"), primary_key=True)
    balance_paise = Column(Integer, default=0, nullable=False)
    credited_paise = Column(Integer, default=0)     # all subscription points ever allocated
    commission_paise = Column(Integer, default=0)   # net points taken for order commission
    shortfall_paise = Column(Integer, default=0, nullable=False)   # commission still owed (not covered by points)
    zero_notified = Column(Boolean, default=False)
    updated_at = Column(String, default="")


class PointLedger(Base):
    """Immutable ledger of point credits (+) and debits (-). 1 point = Rs 1.00; stored as paise.
    UPDATE / DELETE are blocked by database triggers (see migrations/cr11.py)."""
    __tablename__ = "point_ledger"
    __table_args__ = (CheckConstraint("balance_after_paise >= 0", name="ck_ledger_balance_nonneg"),
                      Index("ix_point_ledger_merchant", "merchant_id", "id"))
    id = Column(Integer, primary_key=True)
    merchant_id = Column(String, ForeignKey("merchants.id"), nullable=False)
    kind = Column(String, nullable=False)   # subscription_credit | opening_balance | commission_debit | commission_reversal | shortfall_recovery | adjustment
    points_paise = Column(Integer, nullable=False)
    balance_after_paise = Column(Integer, nullable=False)
    ref_type = Column(String, default="")   # subscription_payment | plan_assignment | order | admin
    ref_id = Column(String, default="")
    idem_key = Column(String, unique=True, nullable=False)
    note = Column(String, default="")
    created_at = Column(String, default="", index=True)
    created_by = Column(String, default="")


class MonthlyReport(Base):
    """A generated month-end sales report snapshot. report_key = scope:merchant:YYYY-MM (unique)."""
    __tablename__ = "monthly_reports"
    __table_args__ = (Index("ix_monthly_reports_scope_month", "scope", "month"),)
    id = Column(Integer, primary_key=True)
    report_key = Column(String, unique=True, nullable=False)
    scope = Column(String, nullable=False)          # platform | merchant
    merchant_id = Column(String, ForeignKey("merchants.id"), index=True, nullable=True)
    month = Column(String, nullable=False)          # YYYY-MM
    timezone = Column(String, default="Asia/Kolkata")
    data = Column(JSON, default=dict)
    version = Column(Integer, default=1)
    generated_at = Column(String, default="")
    generated_by = Column(String, default="")       # scheduler | user email


class RetentionRun(Base):
    """One run of the order archival / deletion job."""
    __tablename__ = "retention_runs"
    id = Column(Integer, primary_key=True)
    run_at = Column(String, default="", index=True)
    trigger = Column(String, default="scheduler")   # scheduler | manual
    archive_after_months = Column(Integer, nullable=True)
    delete_enabled = Column(Boolean, default=False)
    delete_after_months = Column(Integer, nullable=True)
    archived_count = Column(Integer, default=0)
    purged_count = Column(Integer, default=0)
    details = Column(JSON, default=dict)
    by_user = Column(String, default="")


class JobRun(Base):
    """Scheduled job bookkeeping. run_key is unique, so the same job instance (or one-off notice)
    can never run twice, even with several workers."""
    __tablename__ = "job_runs"
    id = Column(Integer, primary_key=True)
    job = Column(String, index=True, nullable=False)
    run_key = Column(String, unique=True, nullable=False)
    started_at = Column(String, default="")
    finished_at = Column(String, default="")
    status = Column(String, default="running")      # running | ok | failed
    detail = Column(String, default="")
