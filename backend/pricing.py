"""Vaasal — subscription pricing. The ONLY place payable amounts are computed.

Rules (configurable by the platform admin):
  * GST applies to SUBSCRIPTION payments only (never to product prices or customer orders).
  * The total GST rate (default 18 %) is split into CGST + SGST for intra-state supply, or charged
    as IGST when the merchant's state differs from the platform's (place of supply).
  * Monthly:      base = monthly_base
  * Three months: base = monthly_base x 3 less the discount (discount BEFORE GST)
  * Every calculated amount (discount, base, CGST, SGST, IGST, payable) is a whole-rupee, round-off value.

Everything is Decimal arithmetic.
The front-end never calculates prices: it shows what these functions return.
"""
import re
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

import models

CYCLES = {
    "monthly":   {"months": 1, "days": 30, "label": "Monthly"},
    "quarterly": {"months": 3, "days": 90, "label": "3 months"},
}
DEFAULT_GST = 18.0
DEFAULT_DISCOUNT = 10.0

# Limit keys stored in Plan.limits (numbers, or the string "Unlimited").
LIMIT_KEYS = ("products", "orders_month", "orders", "staff", "branches", "zones", "max_order_value")
LIMIT_LABELS = {
    "products": "Products", "orders_month": "Orders per month", "orders": "Total orders (per plan term)",
    "staff": "Staff accounts", "branches": "Branches", "zones": "Delivery zones",
    "max_order_value": "Maximum order value",
}


def _d(v) -> Decimal:
    return Decimal(str(v if v is not None else 0))


def _q2(x: Decimal) -> Decimal:
    return x.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _f(x: Decimal) -> float:
    return float(_q2(x))


DEFAULT_CGST_SHARE = 50.0          # share of the GST rate that is CGST (the rest is SGST) for intra-state supply
DEFAULT_SUPPLIER_STATE = "Tamil Nadu"


def _r0(x: Decimal) -> Decimal:
    """Whole rupees, half-up. Every calculated amount in the app is a round-off value."""
    return x.quantize(Decimal("1"), rounding=ROUND_HALF_UP)


def norm_state(v) -> str:
    return re.sub(r"[^a-z]", "", (v or "").lower())


def tax_type_for(supplier_state, recipient_state) -> str:
    """Place of supply: same state -> CGST + SGST (intra); different state -> IGST (inter).
    When either state is unknown the supply is treated as intra-state."""
    a, b = norm_state(supplier_state), norm_state(recipient_state)
    return "inter" if a and b and a != b else "intra"


def tax_context(db, merchant=None) -> dict:
    """Supplier state / CGST share (platform settings) and the tax type for `merchant`."""
    def get(key, default):
        row = db.query(models.PlatformSetting).get(key)
        return row.value if row and row.value not in (None, "") else default
    supplier = get("gst_supplier_state", DEFAULT_SUPPLIER_STATE)
    try:
        share = float(get("gst_cgst_share", DEFAULT_CGST_SHARE))
    except ValueError:
        share = DEFAULT_CGST_SHARE
    share = min(100.0, max(0.0, share))
    state = ""
    if merchant is not None:
        state = (merchant.state or "").strip()
        if not state and merchant.pincode:
            row = db.query(models.Pincode).get(merchant.pincode)
            state = row.state if row and row.state else ""
    return {"supplier_state": supplier, "place_of_supply": state or supplier, "cgst_share": share,
            "tax_type": tax_type_for(supplier, state), "supplier_gstin": get("gst_supplier_gstin", "")}


def quote_for(monthly_base, discount_pct, gst_pct, cycle: str, tax_type: str = "intra",
              cgst_share: float = DEFAULT_CGST_SHARE) -> dict:
    """Full price breakdown for a billing cycle. Raises ValueError for an unknown cycle.

    base      = monthly x months, less the 3-month discount (discount BEFORE tax)
    intra     CGST = base x cgst%,  SGST = base x sgst%   (cgst% + sgst% = the GST rate)
    inter     IGST = base x GST rate
    payable   = base + taxes.   Each amount is rounded to a whole rupee, so nothing is left to round at the end.
    """
    base_m = _d(monthly_base)
    gst_rate = _d(DEFAULT_GST if gst_pct is None else gst_pct)
    disc_rate = _d(DEFAULT_DISCOUNT if discount_pct is None else discount_pct)
    zero_tax = dict(tax_type=tax_type, cgst_pct=0.0, cgst_amount=0.0, sgst_pct=0.0, sgst_amount=0.0,
                    igst_pct=0.0, igst_amount=0.0)
    if base_m <= 0:
        return dict(cycle="trial", label="Free", months=0, days=0, gross_amount=0.0, discount_pct=0.0,
                    discount_amount=0.0, base_amount=0.0, gst_pct=float(gst_rate), gst_amount=0.0,
                    rounding_adjustment=0.0, final_amount=0.0, is_free=True, **zero_tax)
    if cycle not in CYCLES:
        raise ValueError("Unknown billing cycle")
    cfg = CYCLES[cycle]
    gross = _r0(base_m * Decimal(cfg["months"]))
    if cycle == "quarterly":
        discount = _r0(gross * disc_rate / Decimal(100))
        applied_disc = disc_rate
    else:
        discount, applied_disc = Decimal(0), Decimal(0)
    base = gross - discount
    if tax_type == "inter":
        cg_pct = sg_pct = Decimal(0)
        ig_pct = gst_rate
    else:
        cg_pct = gst_rate * _d(cgst_share) / Decimal(100)
        sg_pct = gst_rate - cg_pct
        ig_pct = Decimal(0)
    cgst, sgst, igst = (_r0(base * cg_pct / Decimal(100)), _r0(base * sg_pct / Decimal(100)),
                        _r0(base * ig_pct / Decimal(100)))
    gst_total = cgst + sgst + igst
    final = base + gst_total
    return dict(cycle=cycle, label=cfg["label"], months=cfg["months"], days=cfg["days"],
                gross_amount=float(gross), discount_pct=float(applied_disc), discount_amount=float(discount),
                base_amount=float(base), gst_pct=float(gst_rate), gst_amount=float(gst_total),
                rounding_adjustment=0.0, final_amount=float(final), is_free=False,
                tax_type=tax_type, cgst_pct=float(_q2(cg_pct)), cgst_amount=float(cgst),
                sgst_pct=float(_q2(sg_pct)), sgst_amount=float(sgst),
                igst_pct=float(_q2(ig_pct)), igst_amount=float(igst))


def quote(plan: models.Plan, cycle: Optional[str], tax_type: str = "intra", cgst_share: float = DEFAULT_CGST_SHARE) -> dict:
    return quote_for(plan.monthly_base, plan.discount_pct, plan.gst_pct, cycle or "monthly", tax_type, cgst_share)


def quotes(plan: models.Plan, tax_type: str = "intra", cgst_share: float = DEFAULT_CGST_SHARE) -> dict:
    if not plan.monthly_base or plan.monthly_base <= 0:
        return {"trial": quote(plan, "monthly", tax_type, cgst_share)}
    return {c: quote(plan, c, tax_type, cgst_share) for c in CYCLES}


def plan_dict(plan: models.Plan, tax_type: str = "intra", cgst_share: float = DEFAULT_CGST_SHARE) -> dict:
    """API shape of a plan (config + server-computed pricing)."""
    return {
        "id": plan.id, "name": plan.name, "price": plan.price, "cycle": plan.cycle,
        "featured": bool(plan.featured), "tagline": plan.tagline or "",
        "limits": plan.limits or {}, "features": plan.features or [],
        "duration_days": plan.duration_days or 30, "permissions": plan.permissions or {},
        "limitations": plan.limitations or [], "sort_order": plan.sort_order or 0,
        "monthly_base": float(plan.monthly_base or 0), "discount_pct": float(DEFAULT_DISCOUNT if plan.discount_pct is None else plan.discount_pct),
        "gst_pct": float(DEFAULT_GST if plan.gst_pct is None else plan.gst_pct),
        "version": plan.version or 1, "updated_at": plan.updated_at or "",
        "is_free": not (plan.monthly_base and plan.monthly_base > 0),
        "pricing": quotes(plan, tax_type, cgst_share), "tax_type": tax_type,
    }


def snapshot(plan: models.Plan) -> dict:
    """What gets stored in a plan version (configuration + the prices it produced)."""
    d = plan_dict(plan)
    d.pop("updated_at", None)
    return d


# ---------- limits ----------
def normalise_limit(v):
    """Admin input -> int (>= 0) or the string "Unlimited"."""
    if v is None:
        return "Unlimited"
    if isinstance(v, bool):
        raise ValueError("Invalid limit")
    if isinstance(v, (int, float)):
        if v < 0 or int(v) != v:
            raise ValueError("Limits must be whole numbers, 0 or more")
        return int(v)
    t = str(v).strip().replace(",", "")
    if t.lower() in ("unlimited", "unlimit", "∞", ""):
        return "Unlimited"
    if t.isdigit():
        return int(t)
    raise ValueError("Limits must be a whole number or Unlimited")


def normalise_limits(limits: dict) -> dict:
    out = dict(limits or {})
    for k in LIMIT_KEYS:
        out[k] = normalise_limit(out.get(k, "Unlimited" if k == "max_order_value" else None))
    return out


def money_text(v) -> str:
    v = float(v)
    s = "{:,.2f}".format(v)
    return "₹" + (s[:-3] if s.endswith(".00") else s)


def limit_text(v) -> str:
    return "{:,}".format(v) if isinstance(v, int) else "Unlimited"


def default_features(plan: models.Plan) -> list:
    L = plan.limits or {}
    out = [
        "Up to %s products" % limit_text(L.get("products")),
        "%s orders per month · %s total orders per plan term" % (limit_text(L.get("orders_month")), limit_text(L.get("orders"))),
        "%s staff · %s branch%s · %s delivery zone%s" % (
            limit_text(L.get("staff")), limit_text(L.get("branches")), "" if L.get("branches") == 1 else "es",
            limit_text(L.get("zones")), "" if L.get("zones") == 1 else "s"),
        "Maximum order value: %s" % (money_text(L["max_order_value"]) if isinstance(L.get("max_order_value"), int) else "Unlimited"),
        "Home delivery + store pickup", "Merchant-branded invoices",
    ]
    perms = plan.permissions or {}
    out.append("Order status notifications (every step)" if perms.get("status_notifications")
               else "Basic order notifications (confirmed / cancelled)")
    if perms.get("priority_listing"):
        out.append("Priority store listing")
    if perms.get("export_reports"):
        out.append("Order export (CSV)")
    return out
