"""Vaasal — Pydantic schemas (API contracts)."""
import re
from typing import Optional, List, Any, Dict
from pydantic import BaseModel, field_validator

import translate as tr
from geo import PIN_RE


def _clean(s: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (s or "").strip())


def _phone_ok(p: str) -> str:
    digits = re.sub(r"\D", "", p or "")
    if digits.startswith("91") and len(digits) == 12:
        digits = digits[2:]
    if not re.match(r"^[6-9]\d{9}$", digits):
        raise ValueError("Enter a valid 10-digit Indian mobile number")
    return "+91 " + digits[:5] + " " + digits[5:]


# ---------- Auth ----------
class LoginIn(BaseModel):
    """Sign in with ONE identifier: the registered mobile number or e-mail address (`email` is the legacy name)."""
    identifier: Optional[str] = None
    email: Optional[str] = None
    password: str
    role: Optional[str] = None
    remember: bool = False


class SignupIn(BaseModel):
    email: str
    password: str
    name: str
    role: str = "customer"            # customer | merchant | rider
    phone: str = ""
    address: str = ""
    area: str = ""
    pincode: str = ""
    # merchant registration
    store_name: str = ""
    short_code: str = ""
    # rider registration
    vehicle: str = ""
    # merchants must accept the Terms & Conditions to register
    accept_terms: bool = False
    terms_version: str = ""

    @field_validator("password")
    @classmethod
    def _pw(cls, v):
        v = v or ""
        if len(v) < 8 or not re.search(r"[A-Za-z]", v) or not re.search(r"\d", v):
            raise ValueError("Use at least 8 characters with a letter and a number")
        return v

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = (v or "").strip().lower()
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", v):
            raise ValueError("Enter a valid email address")
        return v


class AuthOut(BaseModel):
    token: str
    role: str
    name: str
    email: str
    merchant_id: Optional[str] = None
    rider_id: Optional[str] = None
    address: str = ""
    area: str = ""
    phone: str = ""
    favorite_shop: Optional[str] = None
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    permissions: List[str] = []
    role_label: str = ""
    store_name: str = ""


class ProfileIn(BaseModel):
    name: Optional[str] = None
    address: Optional[str] = None
    area: Optional[str] = None
    phone: Optional[str] = None
    favorite_shop: Optional[str] = None
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None


# ---------- Addresses ----------
class AddressIn(BaseModel):
    label: str = "Home"
    name: str = ""
    phone: str = ""
    line1: str
    area: str = ""
    city: str = ""
    state: str = ""
    landmark: str = ""
    pincode: str
    lat: Optional[float] = None
    lng: Optional[float] = None
    is_default: bool = False

    @field_validator("line1")
    @classmethod
    def _line(cls, v):
        v = _clean(v)
        if len(v) < 5:
            raise ValueError("Enter a complete delivery address (door no, street)")
        return v

    @field_validator("pincode")
    @classmethod
    def _pin(cls, v):
        v = (v or "").strip()
        if not PIN_RE.match(v):
            raise ValueError("Enter a valid 6-digit PIN code")
        return v

    @field_validator("phone")
    @classmethod
    def _ph(cls, v):
        return _phone_ok(v) if v else ""


class AddressOut(AddressIn):
    id: int

    class Config:
        from_attributes = True


# ---------- Plans ----------
class PlanIn(BaseModel):
    id: Optional[str] = None
    name: str
    price: int
    cycle: str = "month"
    featured: bool = False
    tagline: str = ""
    limits: Dict[str, Any] = {}
    features: List[str] = []
    duration_days: int = 30
    permissions: Dict[str, Any] = {}
    limitations: List[str] = []
    sort_order: int = 0


class PlanOut(PlanIn):
    id: str

    class Config:
        from_attributes = True


# ---------- Merchants ----------
class MerchantIn(BaseModel):
    name: str
    owner: str
    area: str = ""
    phone: str = ""
    rating: float = 5.0
    plan_id: Optional[str] = None
    status: str = "trial"
    joined: str = ""
    short_code: Optional[str] = None
    address: str = ""
    email: str = ""
    gstin: str = ""
    state: str = ""
    logo_url: str = ""
    upi_id: str = ""
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    service_radius_km: float = 10.0
    accepting_orders: bool = True
    delivery_fee: int = 29
    free_delivery_above: int = 499
    convenience_fee: int = 0
    delivery_eta: str = ""
    pickup_enabled: bool = True

    @field_validator("pincode")
    @classmethod
    def _pin(cls, v):
        if v in (None, ""):
            return None
        if not PIN_RE.match(v.strip()):
            raise ValueError("Enter a valid 6-digit PIN code")
        return v.strip()

    @field_validator("short_code")
    @classmethod
    def _code(cls, v):
        if v in (None, ""):
            return None
        v = v.strip().upper()
        if not re.match(r"^[A-Z0-9]{2,6}$", v):
            raise ValueError("Short code must be 2-6 letters/digits (e.g. SGPS)")
        return v


# Used only on create — carries login credentials for the merchant's account.
class MerchantCreate(MerchantIn):
    login_email: Optional[str] = None
    password: Optional[str] = None


class MerchantOut(MerchantIn):
    id: str
    login_email: Optional[str] = None
    plan_start: Optional[str] = None
    plan_expiry: Optional[str] = None
    expiry_reason: str = ""

    class Config:
        from_attributes = True


class MerchantProfileIn(BaseModel):
    """Fields a merchant may edit about their own store."""
    phone: Optional[str] = None
    address: Optional[str] = None
    email: Optional[str] = None
    gstin: Optional[str] = None
    state: Optional[str] = None
    logo_url: Optional[str] = None
    upi_id: Optional[str] = None
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    service_radius_km: Optional[float] = None
    accepting_orders: Optional[bool] = None
    delivery_fee: Optional[int] = None
    free_delivery_above: Optional[int] = None
    delivery_eta: Optional[str] = None
    pickup_enabled: Optional[bool] = None
    area: Optional[str] = None
    short_code: Optional[str] = None
    service_pincodes: Optional[List[str]] = None


class AssignPlanIn(BaseModel):
    plan_id: str
    status: Optional[str] = None


class MerchantLoginIn(BaseModel):
    login_email: str
    password: str


# ---------- OTP (by mobile number) ----------
class OtpRequestIn(BaseModel):
    phone: str


class OtpVerifyIn(BaseModel):
    phone: str
    code: str
    role: Optional[str] = None


class OtpRequestOut(BaseModel):
    sent: bool
    phone: str
    demo_code: Optional[str] = None
    message: str = ""


# ---------- Products ----------
class ProductBase(BaseModel):
    name: str
    ta: str = ""
    category: str
    price: int
    was: Optional[int] = None
    unit: str = ""
    emoji: str = "🛒"
    merchant_id: str = ""
    stock: int = 0
    tags: List[str] = []
    sizes: List[Dict[str, Any]] = []
    keywords: str = ""
    image_url: str = ""
    tax_pct: float = 0.0
    sku: str = ""
    brand: str = ""
    description: str = ""
    subcategory: str = ""


class ProductIn(ProductBase):
    """Create / update payload — names are validated strictly."""
    purchase_price: Optional[int] = None     # merchant-private
    merchant_sku: str = ""

    @field_validator("purchase_price")
    @classmethod
    def _pp(cls, v):
        if v is not None and v < 0:
            raise ValueError("Purchase price cannot be negative")
        return v

    @field_validator("merchant_sku")
    @classmethod
    def _msku(cls, v):
        v = (v or "").strip()
        if len(v) > 30:
            raise ValueError("Your SKU can be at most 30 characters")
        return v

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return tr.validate_english_name(v)

    @field_validator("ta")
    @classmethod
    def _ta(cls, v):
        return tr.validate_tamil_name(v)

    @field_validator("price")
    @classmethod
    def _price(cls, v):
        if v < 1:
            raise ValueError("Price must be at least ₹1")
        return v

    @field_validator("stock")
    @classmethod
    def _stock(cls, v):
        if v < 0:
            raise ValueError("Stock cannot be negative")
        return v

    @field_validator("tax_pct")
    @classmethod
    def _tax(cls, v):
        if v < 0 or v > 28:
            raise ValueError("Tax must be between 0% and 28%")
        return v


class ProductOut(ProductBase):
    id: str
    master_id: Optional[int] = None

    class Config:
        from_attributes = True


# ---------- Riders ----------
class RiderOut(BaseModel):
    id: str
    name: str
    phone: str = ""
    vehicle: str = ""
    zone: str = ""
    rating: float = 5.0
    online: bool = True
    pincode: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    service_pincodes: List[str] = []
    distance_km: Optional[float] = None
    created_by_merchant_id: Optional[str] = None     # None = platform partner

    class Config:
        from_attributes = True


class RiderProfileIn(BaseModel):
    pincode: Optional[str] = None
    zone: Optional[str] = None
    vehicle: Optional[str] = None
    phone: Optional[str] = None
    service_pincodes: Optional[List[str]] = None
    lat: Optional[float] = None
    lng: Optional[float] = None


# ---------- Orders ----------
class OrderLineIn(BaseModel):
    id: str
    name: str = ""
    qty: int
    price: int = 0          # ignored by the server; price comes from the catalog
    emoji: str = "🛒"
    unit: str = ""

    @field_validator("qty")
    @classmethod
    def _qty(cls, v):
        if v < 1 or v > 999:
            raise ValueError("Quantity must be between 1 and 999")
        return v


class OrderIn(BaseModel):
    customer: str = ""
    customer_email: Optional[str] = None
    area: str = ""
    address: str = ""
    phone: str = ""
    pincode: str = ""
    lat: Optional[float] = None
    lng: Optional[float] = None
    payment: str = "Cash on Delivery"
    payment_method: str = "cod"
    address_id: Optional[int] = None           # a saved address of the signed-in customer (preferred: the server reads it)
    coupon: str = ""
    lines: List[OrderLineIn] = []
    idempotency_key: Optional[str] = None
    # Transient payment instrument details (never stored): upi_app, upi_id,
    # card_number, card_expiry, card_cvv, card_name
    payment_details: Optional[Dict[str, str]] = None
    delivery_method: str = "delivery"          # delivery | pickup

    @field_validator("delivery_method")
    @classmethod
    def _dm(cls, v):
        if v not in ("delivery", "pickup"):
            raise ValueError("Choose Home delivery or Store pickup")
        return v


class OrderOut(BaseModel):
    id: str
    order_no: Optional[str] = None
    merchant_id: Optional[str] = None
    customer: str = ""
    customer_email: Optional[str] = None
    area: str = ""
    address: str = ""
    phone: str = ""
    pincode: Optional[str] = None
    payment: str = ""
    payment_method: str = "cod"
    payment_status: str = "pending"
    payment_ref: str = ""
    items: int = 0
    subtotal: int = 0
    delivery: int = 0
    convenience_fee: int = 0
    preferred_pct: Optional[float] = 0
    preferred_discount: Optional[int] = 0
    archived: Optional[bool] = False
    purged: Optional[bool] = False
    staff_id: Optional[int] = None
    staff_name: str = ""
    discount: int = 0
    tax: int = 0
    coupon: str = ""
    total: int = 0
    status: str = "placed"
    stage: int = 0
    assigned_to: Optional[str] = None
    placed_at: str = ""
    lines: List[Dict[str, Any]] = []
    cancel_reason: str = ""
    delivery_method: str = "delivery"

    customer_id: Optional[int] = None
    customer_phone: str = ""
    city: str = ""
    state: str = ""
    landmark: str = ""

    class Config:
        from_attributes = True


class StageIn(BaseModel):
    stage: int


class StatusIn(BaseModel):
    status: str
    reason: str = ""


class AssignOrderIn(BaseModel):
    rider_id: str


class AssignStaffIn(BaseModel):
    staff_id: Optional[int] = None          # null / omitted = remove the assignment


class PaymentUpdateIn(BaseModel):
    payment_status: str            # paid | pending
    payment_ref: str = ""


# ---------- Subscriptions ----------
class SubscribeIn(BaseModel):
    plan_id: str
    billing_cycle: str = "monthly"      # monthly | quarterly (ignored for the free trial)
    accept_terms: bool = False          # merchant ticked "I accept the Terms & Conditions"
    terms_version: str = ""             # the version that was shown to them
    # NOTE: no price is accepted from the client; amounts are computed server-side.


class SubscriptionPayIn(BaseModel):
    method: str = "upi"            # upi | card | netbanking | upi_transfer
    upi_id: str = ""
    card_number: str = ""
    utr: str = ""                  # UPI reference number, for method "upi_transfer"


class SubscriptionPaymentOut(BaseModel):
    id: str
    merchant_id: str
    plan_id: str
    amount: int
    status: str
    method: str = ""
    txn_ref: str = ""
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    created_at: str = ""
    paid_at: Optional[str] = None
    failure_reason: str = ""
    plan_name: Optional[str] = None
    merchant_name: Optional[str] = None
    billing_cycle: str = "monthly"
    months: int = 1
    gross_amount: Optional[float] = None
    discount_pct: Optional[float] = None
    discount_amount: Optional[float] = None
    base_amount: Optional[float] = None
    gst_pct: Optional[float] = None
    gst_amount: Optional[float] = None
    rounding_adjustment: Optional[float] = None
    final_amount: Optional[float] = None
    plan_version: Optional[int] = None
    terms_version: str = ""
    invoice_no: str = ""
    tax_type: Optional[str] = None
    place_of_supply: Optional[str] = None
    supplier_state: Optional[str] = None
    cgst_pct: Optional[float] = None
    cgst_amount: Optional[float] = None
    sgst_pct: Optional[float] = None
    sgst_amount: Optional[float] = None
    igst_pct: Optional[float] = None
    igst_amount: Optional[float] = None

    class Config:
        from_attributes = True


# ---------- Misc ----------
class UploadIn(BaseModel):
    kind: str = "product"          # product | logo
    data_url: str


class PaymentMethodOut(BaseModel):
    code: str
    label: str
    kind: str
    logo: str
    description: str = ""
    enabled: bool = True
    available: bool = True
    note: str = ""

    class Config:
        from_attributes = True


class NotificationOut(BaseModel):
    id: int
    order_id: Optional[str] = None
    title: str
    body: str
    read: bool
    created_at: str

    class Config:
        from_attributes = True


class CustomerAdminIn(BaseModel):
    """Admin edit of a customer's profile (the email is the account key and can't change)."""
    name: str
    phone: str = ""
    address: str = ""
    area: str = ""
    pincode: str = ""

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if len(v) < 2:
            raise ValueError("Enter the customer's full name")
        return v

    @field_validator("phone")
    @classmethod
    def _p(cls, v):
        return _phone_ok(v) if v else ""

    @field_validator("pincode")
    @classmethod
    def _pin(cls, v):
        v = (v or "").strip()
        if v and not PIN_RE.match(v):
            raise ValueError("Enter a valid 6-digit PIN code")
        return v


class RiderAdminIn(BaseModel):
    """Admin create / edit of a delivery agent (+ optional login account)."""
    name: str
    phone: str
    vehicle: str = ""
    zone: str = ""
    pincode: str
    online: bool = True
    service_pincodes: List[str] = []
    login_email: Optional[str] = None
    password: Optional[str] = None
    merchant_id: Optional[str] = None      # Super Admin must name the merchant the partner works for

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if len(v) < 2:
            raise ValueError("Enter the agent's name")
        return v

    @field_validator("phone")
    @classmethod
    def _p(cls, v):
        return _phone_ok(v)

    @field_validator("pincode")
    @classmethod
    def _pin(cls, v):
        v = (v or "").strip()
        if not PIN_RE.match(v):
            raise ValueError("Enter a valid 6-digit base PIN code")
        return v

    @field_validator("service_pincodes")
    @classmethod
    def _sp(cls, v):
        out = []
        for p in v:
            p = p.strip()
            if not PIN_RE.match(p):
                raise ValueError("Service PIN codes must be 6 digits each")
            out.append(p)
        return out
