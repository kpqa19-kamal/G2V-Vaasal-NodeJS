"""Vaasal — shared business logic (order numbers, statuses, subscriptions,
notifications). Kept separate from the HTTP layer so it is easy to test."""
import re
import calendar
from datetime import datetime, date, timedelta
from typing import Optional, List

from sqlalchemy import update, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import models

# ----------------------------------------------------------------- statuses
# Merchant-facing label / customer-facing label per stored status.
STATUS_LABELS = {
    "placed": ("New", "Placed"),
    "pending": ("Pending", "Pending"),
    "confirmed": ("Confirmed", "Confirmed"),
    "packing": ("Processing", "Processing"),
    "out": ("Out for delivery", "On the way"),
    "delivered": ("Completed", "Delivered"),
    "cancelled": ("Cancelled", "Cancelled"),
}
STATUS_ORDER = ["placed", "pending", "confirmed", "packing", "out", "delivered", "cancelled"]
STAGE_OF = {"placed": 0, "pending": 0, "confirmed": 0, "packing": 1, "out": 2, "delivered": 3, "cancelled": 0}

# Allowed transitions: current -> set(next)
TRANSITIONS = {
    "placed": {"pending", "confirmed", "cancelled"},
    "pending": {"confirmed", "cancelled"},
    "confirmed": {"packing", "cancelled"},
    "packing": {"out", "cancelled"},
    "out": {"delivered", "cancelled"},
    "delivered": set(),
    "cancelled": set(),
}
# Natural "next step" used by the legacy /advance endpoint.
NEXT_STEP = {"placed": "confirmed", "pending": "confirmed", "confirmed": "packing",
             "packing": "out", "out": "delivered"}

NOTIFY_ON = {
    "confirmed": "Order confirmed",
    "packing": "Order is being prepared",
    "out": "Order dispatched",
    "delivered": "Order delivered",
    "cancelled": "Order cancelled",
}
# Store-pickup orders use pickup wording for the last two steps.
PICKUP_LABELS = {"out": ("Ready for pickup", "Ready for pickup"), "delivered": ("Picked up", "Picked up")}
PICKUP_NOTIFY = {"out": "Ready for pickup", "delivered": "Order picked up"}
# Plans without the "status_notifications" permission only get the basic updates.
BASIC_NOTIFY = ("confirmed", "cancelled")


def status_label(status: str, method: str = "delivery", for_customer: bool = True) -> str:
    if method == "pickup" and status in PICKUP_LABELS:
        return PICKUP_LABELS[status][1 if for_customer else 0]
    pair = STATUS_LABELS.get(status, (status, status))
    return pair[1 if for_customer else 0]


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def now_exact() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")


def today_str() -> str:
    return date.today().isoformat()


# ------------------------------------------------------------ order numbers
ORDER_NO_FMT = "VAASAL_{code}_{date}_{seq:04d}"
SHORT_CODE_RE = re.compile(r"^[A-Z0-9]{2,6}$")


def next_order_no(db: Session, merchant: models.Merchant, when: Optional[datetime] = None) -> str:
    """Atomically allocate the next order number for this merchant and day.

    Policy: the sequence is per merchant and resets every calendar day
    (DDMMYYYY). The counter row is bumped with a single UPDATE inside the same
    transaction that inserts the order, so concurrent requests are serialised by
    the database write lock and each gets a distinct number; if the order insert
    fails the increment is rolled back too (no gaps). `orders.order_no` also has
    a UNIQUE index as a last line of defence.
    """
    when = when or datetime.now()
    key = when.strftime("%d%m%Y")
    S = models.OrderSequence
    for _ in range(5):
        res = db.execute(update(S).where(S.merchant_id == merchant.id, S.date_key == key)
                         .values(last_seq=S.last_seq + 1))
        if res.rowcount == 0:
            try:
                with db.begin_nested():
                    db.add(S(merchant_id=merchant.id, date_key=key, last_seq=1))
                    db.flush()
                seq = 1
            except IntegrityError:
                continue                # another request created the row first; retry UPDATE
        else:
            seq = db.query(S.last_seq).filter(S.merchant_id == merchant.id, S.date_key == key).scalar()
        return ORDER_NO_FMT.format(code=merchant.short_code, date=key, seq=seq)
    raise RuntimeError("Could not allocate an order number")


def suggest_short_code(db: Session, name: str) -> str:
    words = [w for w in re.split(r"[^A-Za-z0-9]+", name or "") if w]
    code = "".join(w[0] for w in words).upper()[:6]
    if len(code) < 2:
        code = (re.sub(r"[^A-Za-z0-9]", "", name or "").upper() + "XX")[:3]
    base, n = code, 1
    while db.query(models.Merchant).filter(models.Merchant.short_code == code).first():
        n += 1
        code = (base[:5] + str(n))[:6]
    return code


# ---------------------------------------------------------- subscriptions
def add_days(d: date, days: int) -> date:
    return d + timedelta(days=days)


def parse_date(s: Optional[str]) -> Optional[date]:
    try:
        return date.fromisoformat(s) if s else None
    except ValueError:
        return None


def plan_perm(plan: Optional[models.Plan], key: str, default=False):
    if not plan:
        return default
    return (plan.permissions or {}).get(key, default)


def plan_limit(plan: Optional[models.Plan], key: str) -> Optional[int]:
    """Numeric limit (products/orders) or None when unlimited."""
    if not plan:
        return None
    v = (plan.limits or {}).get(key)
    if isinstance(v, int):
        return v
    if isinstance(v, str) and v.replace(",", "").isdigit():
        return int(v.replace(",", ""))
    return None


def month_start_str() -> str:
    return datetime.now().strftime("%Y-%m-01 00:00")


def month_orders_used(db: Session, m: models.Merchant) -> int:
    """Orders counted against the plan's "orders per month" cap: this calendar month,
    but never before the current plan term started. Cancelled orders give the slot back."""
    since = max(month_start_str(), quota_start_of(m) or "")
    return db.query(models.Order).filter(
        models.Order.merchant_id == m.id, models.Order.status != "cancelled",
        func.coalesce(models.Order.placed_exact, models.Order.placed_at) >= since).count()


def active_zone_count(db: Session, owner_id: str, owner_type: str = "merchant") -> int:
    return db.query(models.ServiceArea).filter(
        models.ServiceArea.owner_type == owner_type, models.ServiceArea.owner_id == owner_id,
        func.coalesce(models.ServiceArea.active, True) == True).count()  # noqa: E712


def quota_start_of(m: models.Merchant) -> str:
    return m.quota_start or ((m.plan_start + " 00:00") if m.plan_start else "")


def plan_orders_used(db: Session, m: models.Merchant) -> int:
    """Orders counted against the current plan term (cancelled orders give the
    quota back). The term starts when the plan was bought or renewed."""
    q = db.query(models.Order).filter(models.Order.merchant_id == m.id, models.Order.status != "cancelled")
    qs = quota_start_of(m)
    if qs:
        q = q.filter(func.coalesce(models.Order.placed_exact, models.Order.placed_at) >= qs)
    return q.count()


def expire_plan(db: Session, m: models.Merchant, reason: str, plan: Optional[models.Plan] = None):
    m.status = "expired"
    m.expiry_reason = reason
    if reason == "orders":
        lim = plan_limit(plan, "orders")
        body = "Your %s plan's order limit (%s orders) has been reached, so the plan has ended before its validity. Renew to receive new orders." % (
            plan.name if plan else "current", lim)
    else:
        body = "Your %s plan has reached the end of its validity. Renew to receive new orders." % (plan.name if plan else "current")
    notify_merchant_users(db, m.id, "Subscription expired", body)


def sync_subscription(db: Session, m: models.Merchant) -> bool:
    """A plan ends at whichever comes first: its validity (days) or its order
    limit. Once expired it stays expired until the merchant renews.
    Returns True if the record changed."""
    if m.status not in ("active", "trial"):
        return False
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    exp = parse_date(m.plan_expiry)
    if exp and date.today() > exp:
        expire_plan(db, m, "duration", plan)
        return True
    lim = plan_limit(plan, "orders")
    if lim is not None and plan_orders_used(db, m) >= lim:
        expire_plan(db, m, "orders", plan)
        return True
    return False


def subscription_info(db: Session, m: models.Merchant) -> dict:
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    exp = parse_date(m.plan_expiry)
    days_left = (exp - date.today()).days if exp else None
    lim = plan_limit(plan, "orders")
    used = plan_orders_used(db, m)
    orders_left = None if lim is None else max(lim - used, 0)
    if m.status in ("expired", "cancelled") or (days_left is not None and days_left < 0):
        renewal = "expired"
    elif (days_left is not None and days_left <= 7) or (lim and orders_left is not None and orders_left <= max(1, int(lim * 0.1))):
        renewal = "expiring_soon"
    elif m.status == "pending":
        renewal = "pending"
    else:
        renewal = "active"
    return {
        "plan_id": m.plan_id, "plan_name": plan.name if plan else None,
        "status": m.status, "start_date": m.plan_start, "expiry_date": m.plan_expiry,
        "days_left": days_left, "renewal_status": renewal, "expiry_reason": m.expiry_reason or "",
        "orders_used": used, "orders_limit": lim, "orders_left": orders_left,
        "month_orders_used": month_orders_used(db, m), "month_orders_limit": plan_limit(plan, "orders_month"),
        "zones_used": active_zone_count(db, m.id), "zones_limit": plan_limit(plan, "zones"),
        "max_order_value": plan_limit(plan, "max_order_value"),
        "plan_version": plan.version if plan else None,
    }


def month_orders(db: Session, merchant_id: str) -> int:
    prefix = datetime.now().strftime("%Y-%m")
    return db.query(models.Order).filter(
        models.Order.merchant_id == merchant_id,
        models.Order.placed_at.like(prefix + "%"),
        models.Order.status != "cancelled").count()


def activate_plan(db: Session, m: models.Merchant, plan: models.Plan, renew_same: bool = True, days: Optional[int] = None):
    """Start (or extend) a subscription window for the merchant.
    `days` is the purchased billing period (30 monthly / 90 for 3 months); it defaults to the plan's validity."""
    start = date.today()
    span = days or plan.duration_days or 30
    exp = parse_date(m.plan_expiry)
    if renew_same and m.plan_id == plan.id and exp and exp >= start and m.status == "active":
        start_for_window = exp          # renewing before expiry extends the window
        new_exp = add_days(exp, span)
        m.plan_expiry = new_exp.isoformat()
    else:
        start_for_window = start
        m.plan_start = start.isoformat()
        m.plan_expiry = add_days(start, span).isoformat()
    m.plan_id = plan.id
    m.status = "active"
    # a purchase / renewal starts a fresh order quota and clears the expiry reason
    m.quota_start = now_exact()
    m.expiry_reason = ""
    return start_for_window


# --------------------------------------------------------------- audit trail
def log_status(db: Session, o: models.Order, old: Optional[str], new: str, user=None,
               reason: str = "", kind: str = "status", ip: str = "") -> None:
    """Record an order status change in the audit history (never edited or deleted)."""
    db.add(models.OrderStatusHistory(
        order_id=o.id, order_no=o.order_no or o.id, from_status=old or "", to_status=new, kind=kind,
        changed_by_id=getattr(user, "id", None), changed_by_email=getattr(user, "email", "") or "",
        changed_by_name=getattr(user, "name", "") or "", changed_by_role=getattr(user, "role", "") or "system",
        reason=(reason or "").strip()[:300], changed_at=datetime.now().strftime("%Y-%m-%d %H:%M:%S"), ip=ip or ""))


# ----------------------------------------------------------- notifications
def notify(db: Session, user_id: Optional[int], title: str, body: str, order_id: Optional[str] = None,
           event: str = "general", ctx: Optional[dict] = None):
    """In-app notification. For order events the same message is also sent over the channels the
    Super Admin enabled in Settings (WhatsApp / SMS / email), see notifier.py."""
    if not user_id:
        return
    db.add(models.Notification(user_id=user_id, order_id=order_id, title=title, body=body,
                               read=False, created_at=now_str()))
    if event != "general":
        try:
            import notifier
            notifier.fanout(db, db.query(models.User).get(user_id), event, title, body, ctx)
        except Exception as e:                       # external messaging must never break an order
            print("[notify] external fan-out failed:", e)


def order_ctx(db: Session, o: models.Order, status_code: Optional[str] = None) -> dict:
    m = db.query(models.Merchant).get(o.merchant_id) if o.merchant_id else None
    return {"order_no": o.order_no or o.id, "customer": o.customer, "store": m.name if m else "", "total": "Rs. %s" % o.total,
            "payment": o.payment_status, "status": status_label(status_code or o.status, o.delivery_method or "delivery", True).lower(),
            "status_code": status_code or o.status}


def notify_merchant_users(db: Session, merchant_id: str, title: str, body: str, order_id: Optional[str] = None,
                          event: str = "general", ctx: Optional[dict] = None):
    for u in db.query(models.User).filter(models.User.role.in_(["merchant", "staff"]),
                                          models.User.merchant_id == merchant_id).all():
        if u.role == "staff" and not order_id:      # staff only hear about orders, not billing
            continue
        if (u.status or "active") == "active":
            notify(db, u.id, title, body, order_id, event, ctx)


def notify_customer(db: Session, order: models.Order, title: str, body: str, event: str = "general", status_code: Optional[str] = None):
    if not order.customer_email:
        return
    u = db.query(models.User).filter(models.User.email == order.customer_email).first()
    if u:
        notify(db, u.id, title, body, order.id, event, order_ctx(db, order, status_code) if event != "general" else None)


def order_label(o: models.Order) -> str:
    return o.order_no or o.id


# -------------------------------------------------------------- order maths
def compute_totals(lines: List[dict], merchant: models.Merchant, discount_pct: int = 0, pickup: bool = False,
                   preferred_pct: float = 0) -> dict:
    """Totals from authoritative line prices. Tax is added on the discounted
    value of each line; delivery is free above the merchant's threshold.
    Discounts (both on the items subtotal): the standard coupon offer and, for this merchant's
    Preferred Customers, the merchant's preferred-customer percentage. They add up, capped at the subtotal."""
    subtotal = sum(l["price"] * l["qty"] for l in lines)
    discount = round(subtotal * discount_pct / 100) if discount_pct else 0
    preferred = round(subtotal * preferred_pct / 100) if preferred_pct else 0
    preferred = max(min(preferred, subtotal - discount), 0)
    factor = (subtotal - discount - preferred) / subtotal if subtotal else 1
    tax = 0.0
    for l in lines:
        pct = l.get("tax_pct") or 0
        l["line_total"] = l["price"] * l["qty"]
        l["line_tax"] = round(l["line_total"] * factor * pct / 100, 2)
        tax += l["line_tax"]
    tax_i = round(tax)
    discounted = subtotal - discount - preferred
    fee = merchant.delivery_fee if merchant.delivery_fee is not None else 29
    free_above = merchant.free_delivery_above if merchant.free_delivery_above is not None else 499
    delivery = 0 if pickup or (free_above is not None and discounted >= free_above) or subtotal == 0 else fee
    convenience = max(int(merchant.convenience_fee or 0), 0) if subtotal else 0
    return {"subtotal": subtotal, "discount": discount, "preferred": preferred, "preferred_pct": preferred_pct if preferred else 0,
            "tax": tax_i, "delivery": delivery, "convenience": convenience,
            "total": discounted + tax_i + delivery + convenience,
            "items": sum(l["qty"] for l in lines)}


def preferred_pct_for(db: Session, m: models.Merchant, user) -> float:
    """The merchant's Preferred Customer discount for this customer (0 if not preferred / not set)."""
    if not user or user.role != "customer" or not (m.preferred_discount_pct or 0) > 0:
        return 0
    hit = db.query(models.PreferredCustomer.id).filter(models.PreferredCustomer.merchant_id == m.id,
                                                       models.PreferredCustomer.customer_id == user.id).first()
    return float(m.preferred_discount_pct) if hit else 0
