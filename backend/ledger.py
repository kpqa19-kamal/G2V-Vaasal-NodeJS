"""Vaasal — merchant commission and subscription points (CR-11).

Conversion: 1 point = Rs 1.00. Every amount is stored as integer paise (1 point = 100 paise),
all arithmetic uses Decimal with ROUND_HALF_UP, so no float rounding ever reaches the ledger.

Commission
  * rate = merchant override (Super Admin) or else the merchant's plan rate, or else the default
    for the plan name (Trial 2.00 %, Starter 1.00 %, Growth 0.75 %, Enterprise 0.50 %).
  * the rate is snapshotted on the order when it is PLACED (orders.commission_pct); later rate
    changes therefore only affect orders placed afterwards (prospective).
  * eligible selling amount = items subtotal - coupon discount - preferred-customer discount
    (GST, delivery charge and convenience fee are excluded).
  * charged when the order is completed (status "delivered", which is "picked up" for pickup orders);
    reversed when a completed order is cancelled / moved back by the Super Admin.
  * orders placed before CR-11 have no snapshot and are never charged.

Points
  * a paid subscription (or renewal) credits points = the taxable subscription value (excl. GST);
    a plan assigned by the Super Admin without payment credits one period of the plan's base price.
  * each commission charge deducts points; the balance can never go below zero. Commission that the
    balance cannot cover is kept as a shortfall and recovered from the next subscription credit.
  * a merchant on a PAID plan with a zero balance cannot receive new orders or edit products until it
    renews. Free / trial plans are not blocked (their commission accrues as shortfall).
  * point_ledger is append-only (database triggers reject UPDATE / DELETE).
"""
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional, Tuple

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import models
import services

POINT_PAISE = 100                     # 1 point = Rs 1.00 = 100 paise
DEFAULT_RATES = {"trial": Decimal("2.00"), "starter": Decimal("1.00"), "growth": Decimal("0.75"), "enterprise": Decimal("0.50")}
FALLBACK_RATE = Decimal("1.00")
MAX_RATE = Decimal("50")
TWO = Decimal("0.01")


# ------------------------------------------------------------------ helpers
def d(v) -> Decimal:
    return Decimal(str(v if v is not None else 0))


def to_paise(rupees) -> int:
    return int((d(rupees) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def rupees(paise: int) -> float:
    """For JSON output only (2 decimals)."""
    return float((Decimal(int(paise or 0)) / 100).quantize(TWO))


def clean_rate(v) -> Decimal:
    r = d(v).quantize(TWO, rounding=ROUND_HALF_UP)
    if r < 0 or r > MAX_RATE:
        raise ValueError("Commission must be between 0 and %s %%" % MAX_RATE)
    return r


def default_rate_for(plan: Optional[models.Plan]) -> Decimal:
    if not plan:
        return FALLBACK_RATE
    return DEFAULT_RATES.get((plan.name or "").strip().lower(), FALLBACK_RATE)


def plan_rate(plan: Optional[models.Plan]) -> Decimal:
    if plan and plan.commission_pct is not None:
        return d(plan.commission_pct).quantize(TWO)
    return default_rate_for(plan)


def effective_rate(db: Session, m: models.Merchant) -> Tuple[Decimal, str]:
    """(rate %, source) where source is 'override' or 'plan'."""
    if m.commission_override_pct is not None:
        return d(m.commission_override_pct).quantize(TWO), "override"
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    return plan_rate(plan), "plan"


def eligible_paise(o: models.Order) -> int:
    base = d(o.subtotal) - d(o.discount) - d(getattr(o, "preferred_discount", 0) or 0)
    return max(to_paise(base), 0)


def commission_paise(base_paise: int, pct) -> int:
    return int((Decimal(base_paise) * d(pct) / Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def is_paid_plan(db: Session, m: models.Merchant) -> bool:
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    return bool(plan and (plan.monthly_base or plan.price or 0) > 0)


# ------------------------------------------------------------------ balances
def wallet(db: Session, merchant_id: str) -> models.MerchantPoints:
    w = db.query(models.MerchantPoints).populate_existing().get(merchant_id)
    if not w:
        w = models.MerchantPoints(merchant_id=merchant_id, balance_paise=0, credited_paise=0, commission_paise=0,
                                  shortfall_paise=0, zero_notified=False, updated_at=services.now_str())
        db.add(w)
        db.flush()
    return w


def _entry(db, w: models.MerchantPoints, kind: str, delta: int, ref_type: str, ref_id: str, key: str, note: str, actor: str):
    new_bal = w.balance_paise + delta
    if new_bal < 0:                     # never happens by construction; the CHECK constraint is the backstop
        raise ValueError("Point balance cannot go below zero")
    w.balance_paise = new_bal
    w.updated_at = services.now_str()
    e = models.PointLedger(merchant_id=w.merchant_id, kind=kind, points_paise=delta, balance_after_paise=new_bal,
                           ref_type=ref_type, ref_id=str(ref_id or ""), idem_key=key, note=(note or "")[:200],
                           created_at=services.now_str(), created_by=actor or "system")
    db.add(e)
    return e


def credit_subscription(db: Session, m: models.Merchant, points_paise: int, ref_type: str, ref_id: str,
                        key: str, note: str = "", actor: str = "system", kind: str = "subscription_credit") -> Optional[dict]:
    """Allocate subscription points (idempotent on `key`). Recovers any commission shortfall first."""
    if points_paise <= 0:
        return None
    if db.query(models.PointLedger.id).filter(models.PointLedger.idem_key == key).first():
        return None                                  # already credited
    w = wallet(db, m.id)
    sp = db.begin_nested()
    try:
        _entry(db, w, kind, points_paise, ref_type, ref_id, key, note, actor)
        w.credited_paise = (w.credited_paise or 0) + points_paise
        recovered = min(w.shortfall_paise or 0, w.balance_paise)
        if recovered > 0:
            _entry(db, w, "shortfall_recovery", -recovered, "commission", "", key + ":recovery",
                   "Outstanding commission recovered from new subscription points", actor)
            w.shortfall_paise -= recovered
            w.commission_paise = (w.commission_paise or 0) + recovered
        if w.balance_paise > 0:
            w.zero_notified = False
        db.flush()
        sp.commit()
    except IntegrityError:
        sp.rollback()
        return None
    services.notify_merchant_users(db, m.id, "Subscription points added",
                                   "%s points were added to your balance. Available points: %s." % (
                                       _fmt(points_paise), _fmt(w.balance_paise)))
    return {"credited": points_paise, "recovered": recovered, "balance": w.balance_paise}


def adjust(db: Session, m: models.Merchant, points_paise: int, reason: str, actor: str, key: str) -> models.PointLedger:
    """Super Admin correction (+/-). Cannot take the balance below zero."""
    w = wallet(db, m.id)
    if points_paise < 0 and w.balance_paise + points_paise < 0:
        raise ValueError("The adjustment would make the balance negative (available %s points)" % _fmt(w.balance_paise))
    e = _entry(db, w, "adjustment", points_paise, "admin", "", key, reason, actor)
    if points_paise > 0:
        w.credited_paise = (w.credited_paise or 0) + points_paise
        w.zero_notified = False
    db.flush()
    _maybe_zero_notice(db, m, w)
    return e


def _fmt(paise: int) -> str:
    v = Decimal(int(paise or 0)) / 100
    return format(v.quantize(TWO), ",")


def _maybe_zero_notice(db: Session, m: models.Merchant, w: models.MerchantPoints):
    if w.balance_paise <= 0 and not w.zero_notified and is_paid_plan(db, m):
        w.zero_notified = True
        services.notify_merchant_users(db, m.id, "Points balance is zero",
                                       "Your subscription points are used up. New orders are paused until you renew your subscription.")


def block_reason(db: Session, m: models.Merchant) -> Optional[str]:
    """Why the merchant can't take new orders because of points (None = fine)."""
    if m.status not in ("active",) or not is_paid_plan(db, m):
        return None
    w = db.query(models.MerchantPoints).get(m.id)
    if w is None or w.balance_paise <= 0:
        return "points"
    return None


# ------------------------------------------------------------------ commission
def snapshot_rate(db: Session, o: models.Order, m: models.Merchant):
    rate, _ = effective_rate(db, m)
    o.commission_pct = float(rate)


def _net(db: Session, order_id: str):
    rows = db.query(models.CommissionTransaction).filter(models.CommissionTransaction.order_id == order_id).all()
    charges = [r for r in rows if r.kind == "charge"]
    net_amount = sum(r.amount_paise for r in rows)
    net_deducted = sum(r.deducted_paise for r in rows)
    net_short = sum(r.shortfall_paise for r in rows)
    return len(charges), net_amount, net_deducted, net_short, rows


def charge(db: Session, o: models.Order, actor: str = "system") -> Optional[models.CommissionTransaction]:
    """Charge commission for a completed order (once). Returns the transaction or None."""
    if o.commission_pct is None or not o.merchant_id:
        return None
    n, net_amount, _, _, _ = _net(db, o.id)
    if net_amount > 0:
        return None                                  # already charged and not reversed
    base = eligible_paise(o)
    amount = commission_paise(base, o.commission_pct)
    m = db.query(models.Merchant).get(o.merchant_id)
    if not m:
        return None
    w = wallet(db, m.id)
    deducted = min(w.balance_paise, amount)
    short = amount - deducted
    key = "order:%s:charge:%d" % (o.id, n + 1)
    sp = db.begin_nested()
    try:
        t = models.CommissionTransaction(order_id=o.id, order_no=o.order_no or o.id, merchant_id=m.id, kind="charge",
                                         base_paise=base, pct=float(o.commission_pct), amount_paise=amount,
                                         deducted_paise=deducted, shortfall_paise=short, idem_key=key,
                                         created_at=services.now_str(), created_by=actor)
        db.add(t)
        if deducted > 0:
            _entry(db, w, "commission_debit", -deducted, "order", o.id, key,
                   "Commission %s%% on order %s" % (d(o.commission_pct).quantize(TWO), o.order_no or o.id), actor)
        w.commission_paise = (w.commission_paise or 0) + deducted
        w.shortfall_paise = (w.shortfall_paise or 0) + short
        db.flush()
        sp.commit()
    except IntegrityError:
        sp.rollback()
        return None                                  # a concurrent request charged it first
    _maybe_zero_notice(db, m, w)
    return t


def reverse(db: Session, o: models.Order, reason: str, actor: str = "system") -> Optional[models.CommissionTransaction]:
    """Give back the commission of an order that is no longer completed."""
    n, net_amount, net_deducted, net_short, rows = _net(db, o.id)
    if net_amount <= 0:
        return None
    m = db.query(models.Merchant).get(o.merchant_id)
    w = wallet(db, o.merchant_id)
    give_back = min(net_short, w.shortfall_paise or 0)
    key = "order:%s:reversal:%d" % (o.id, len(rows) - n + 1)
    sp = db.begin_nested()
    try:
        t = models.CommissionTransaction(order_id=o.id, order_no=o.order_no or o.id, merchant_id=o.merchant_id, kind="reversal",
                                         base_paise=-eligible_paise(o), pct=float(o.commission_pct or 0), amount_paise=-net_amount,
                                         deducted_paise=-net_deducted, shortfall_paise=-give_back, idem_key=key,
                                         created_at=services.now_str(), created_by=actor)
        db.add(t)
        if net_deducted > 0:
            _entry(db, w, "commission_reversal", net_deducted, "order", o.id, key,
                   ("Commission reversed for order %s: %s" % (o.order_no or o.id, reason or ""))[:200], actor)
            w.commission_paise = max((w.commission_paise or 0) - net_deducted, 0)
            if w.balance_paise > 0:
                w.zero_notified = False
        w.shortfall_paise = max((w.shortfall_paise or 0) - give_back, 0)
        db.flush()
        sp.commit()
    except IntegrityError:
        sp.rollback()
        return None
    return t


def on_status_change(db: Session, o: models.Order, old: Optional[str], new: str, actor: str = "system"):
    """Hook called after every order status change."""
    if new == "delivered" and old != "delivered":
        charge(db, o, actor)
    elif old == "delivered" and new != "delivered":
        reverse(db, o, "status changed to %s" % new, actor)


# ------------------------------------------------------------------ read models
def summary(db: Session, m: models.Merchant) -> dict:
    """What the MERCHANT may see about its own points and commission (no platform figures)."""
    w = db.query(models.MerchantPoints).get(m.id)
    rate, source = effective_rate(db, m)
    bal = w.balance_paise if w else 0
    return {
        "points_per_rupee": 1, "unit": "1 point = Rs 1.00",
        "pending_points": rupees(bal),                          # current available balance
        "order_points": rupees(w.commission_paise if w else 0),  # points taken for order commission
        "subscription_points": rupees(w.credited_paise if w else 0),
        "outstanding_commission": rupees(w.shortfall_paise if w else 0),
        "commission_pct": float(rate), "commission_source": source,
        "paid_plan": is_paid_plan(db, m),
        "blocked": block_reason(db, m) == "points",
    }


def ledger_out(e: models.PointLedger) -> dict:
    return {"id": e.id, "kind": e.kind, "points": rupees(e.points_paise), "balance_after": rupees(e.balance_after_paise),
            "ref_type": e.ref_type, "ref_id": e.ref_id, "note": e.note, "created_at": e.created_at, "created_by": e.created_by}


def commission_out(t: models.CommissionTransaction) -> dict:
    return {"id": t.id, "order_id": t.order_id, "order_no": t.order_no, "merchant_id": t.merchant_id, "kind": t.kind,
            "base": rupees(t.base_paise), "pct": t.pct, "amount": rupees(t.amount_paise), "points_deducted": rupees(t.deducted_paise),
            "outstanding": rupees(t.shortfall_paise), "created_at": t.created_at}


def order_commission(db: Session, o: models.Order) -> dict:
    """Commission view of one order (merchant / Super Admin)."""
    _, net_amount, net_deducted, net_short, rows = _net(db, o.id)
    base = eligible_paise(o)
    est = commission_paise(base, o.commission_pct) if o.commission_pct is not None else 0
    return {"applies": o.commission_pct is not None, "pct": o.commission_pct, "eligible_amount": rupees(base),
            "estimated": rupees(est), "charged": rupees(net_amount), "points_deducted": rupees(net_deducted),
            "outstanding": rupees(net_short), "status": "charged" if net_amount > 0 else ("reversed" if rows else "pending"),
            "transactions": [commission_out(r) for r in rows]}
