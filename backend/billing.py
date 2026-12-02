"""Vaasal — subscription administration & merchant Terms & Conditions.

* Plans: list / create / update / delete, with a full version history (every admin change
  creates an immutable snapshot, and every payment records the plan version it was bought on).
* Pricing: all payable amounts come from pricing.py on the server; endpoints here only expose them.
* GST: configurable per plan, plus a one-shot "apply to every paid plan".
* Terms & Conditions: versioned text published by the platform admin; merchants must accept the
  current version to register and before buying / renewing a plan. Every acceptance is recorded.
* Subscription invoices are rendered from the values stored on the payment (never recomputed), so
  they stay correct after prices or GST change.
"""
import io
import re
import base64
from urllib.parse import urlencode, quote
import uuid
from datetime import datetime
from typing import Optional, List, Dict, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, field_validator
from sqlalchemy.orm import Session

from database import get_db
from deps import require_role, require_user, current_user, my_merchant, get_order_for, STORE_ROLES
import rbac
import models
import pricing
import services

router = APIRouter()


# =====================================================================
# Terms & Conditions
# =====================================================================
DEFAULT_TERMS_TITLE = "Merchant Terms & Conditions"
DEFAULT_TERMS_BODY = """1. Agreement
By registering as a merchant on Vaasal (G2V) and by buying or renewing a subscription, you ("the Merchant") agree to these Terms & Conditions with the Vaasal platform ("Vaasal").

2. Subscription plans and fees
Plans, limits and prices are shown on the Subscription page. Monthly and 3-month fees are charged in advance. Prices are shown before GST; GST is added at the rate in force and shown separately on every invoice. The 3-month plan includes a discount that is applied before GST, and the final payable amount is rounded down to the nearest whole rupee.

3. Plan limits
Each plan sets limits for products, orders per month, total orders per plan term, staff accounts, branches, active delivery zones and the maximum value of a single order. A plan ends when its validity period ends or its total order limit is reached, whichever happens first. When a limit is reached, the related feature is paused until you renew, upgrade or the monthly count resets.

4. Changes to plans and prices
Vaasal may change plan prices, limits or GST rates. A change applies to purchases and renewals made after it is published. Amounts already paid and invoices already issued are not changed.

5. Payments and refunds
Payments are processed through the payment options offered at checkout. Subscription fees are non-refundable once a plan has been activated, except where required by law.

6. Merchant responsibilities
You are responsible for the accuracy of your store, product, price, stock and tax (GST) information, for the quality, safety and legal compliance of the goods you sell, for fulfilling orders you accept, and for keeping your login credentials confidential. You must hold every licence and registration needed to sell your products.

7. Orders, customers and data
Customer details received with an order may be used only to fulfil that order and for lawful purposes. You must not misuse customer data.

8. Suspension and termination
Vaasal may suspend or end a store that breaks these Terms, sells prohibited goods, or misuses the platform. You may stop using the service at any time; fees already paid for the current term are not refunded.

9. Liability
Vaasal provides the platform "as is". To the extent permitted by law, Vaasal is not liable for indirect or consequential loss, or for loss caused by events outside its reasonable control.

10. Updates to these Terms
Vaasal may publish a new version of these Terms. You will be asked to accept the new version before your next subscription purchase or renewal. Continuing to use the platform after a new version takes effect means you accept it.

11. Contact
Questions about these Terms can be sent to the Vaasal support team through the app."""


def ensure_defaults(db: Session) -> None:
    """Publish the starter Terms (v1.0) the first time the server runs."""
    if db.query(models.Terms).count() == 0:
        db.add(models.Terms(version="1.0", title=DEFAULT_TERMS_TITLE, body=DEFAULT_TERMS_BODY,
                            published_at=services.now_str(), published_by="system"))
        db.commit()


def current_terms(db: Session) -> Optional[models.Terms]:
    return db.query(models.Terms).order_by(models.Terms.id.desc()).first()


def accepted_version(db: Session, merchant_id: str) -> Optional[str]:
    row = (db.query(models.TermsAcceptance).filter(models.TermsAcceptance.merchant_id == merchant_id)
           .order_by(models.TermsAcceptance.id.desc()).first())
    return row.version if row else None


def terms_status(db: Session, merchant_id: str) -> dict:
    cur = current_terms(db)
    acc = accepted_version(db, merchant_id)
    return {"current_version": cur.version if cur else None, "accepted_version": acc,
            "needs_acceptance": bool(cur and acc != cur.version)}


def record_acceptance(db: Session, merchant_id: str, user, context: str, terms: Optional[models.Terms], ip: str = "") -> None:
    if not terms:
        return
    db.add(models.TermsAcceptance(merchant_id=merchant_id, user_id=getattr(user, "id", None),
                                  user_email=getattr(user, "email", "") or "", version=terms.version,
                                  context=context, accepted_at=services.now_str(), ip=ip or ""))


def _terms_out(t: models.Terms) -> dict:
    return {"version": t.version, "title": t.title, "body": t.body, "published_at": t.published_at}


@router.get("/api/terms/current")
def terms_current(db: Session = Depends(get_db)):
    t = current_terms(db)
    if not t:
        raise HTTPException(status_code=404, detail="Terms & Conditions are not published yet")
    return _terms_out(t)


class AcceptIn(BaseModel):
    version: str


@router.post("/api/terms/accept")
def terms_accept(body: AcceptIn, request: Request, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    t = current_terms(db)
    if not t or t.version != body.version:
        raise HTTPException(status_code=409, detail="A newer version of the Terms & Conditions is available. Please read it and accept again.")
    if accepted_version(db, m.id) != t.version:
        record_acceptance(db, m.id, user, "prompt", t, request.client.host if request.client else "")
        db.commit()
    return terms_status(db, m.id)


class TermsPublishIn(BaseModel):
    title: str = DEFAULT_TERMS_TITLE
    body: str

    @field_validator("body")
    @classmethod
    def _body(cls, v):
        v = (v or "").strip()
        if len(v) < 50:
            raise ValueError("The Terms & Conditions text is too short")
        if len(v) > 40000:
            raise ValueError("The Terms & Conditions text is too long")
        return v

    @field_validator("title")
    @classmethod
    def _title(cls, v):
        v = (v or "").strip()
        if not (3 <= len(v) <= 120):
            raise ValueError("Title must be 3 to 120 characters")
        return v


def _next_version(prev: Optional[str]) -> str:
    m = re.match(r"^(\d+)\.(\d+)$", prev or "")
    return "%d.%d" % (int(m.group(1)), int(m.group(2)) + 1) if m else "1.0"


@router.get("/api/admin/terms")
def admin_terms(db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    cur = current_terms(db)
    history = db.query(models.Terms).order_by(models.Terms.id.desc()).all()
    merchants = []
    for m in db.query(models.Merchant).order_by(models.Merchant.name).all():
        row = (db.query(models.TermsAcceptance).filter(models.TermsAcceptance.merchant_id == m.id)
               .order_by(models.TermsAcceptance.id.desc()).first())
        merchants.append({"merchant_id": m.id, "merchant_name": m.name,
                          "accepted_version": row.version if row else None,
                          "accepted_at": row.accepted_at if row else None,
                          "accepted_by": row.user_email if row else None,
                          "context": row.context if row else None,
                          "up_to_date": bool(cur and row and row.version == cur.version)})
    return {"current": _terms_out(cur) if cur else None,
            "history": [{"version": t.version, "title": t.title, "published_at": t.published_at,
                         "published_by": t.published_by} for t in history],
            "merchants": merchants}


@router.post("/api/admin/terms")
def admin_publish_terms(body: TermsPublishIn, db: Session = Depends(get_db),
                        user: models.User = Depends(require_role("admin"))):
    cur = current_terms(db)
    if cur and cur.body.strip() == body.body and cur.title == body.title:
        raise HTTPException(status_code=409, detail="Nothing changed. Edit the text to publish a new version.")
    t = models.Terms(version=_next_version(cur.version if cur else None), title=body.title, body=body.body,
                     published_at=services.now_str(), published_by=user.email)
    db.add(t)
    db.commit()
    # tell every merchant a new version needs their acceptance
    for m in db.query(models.Merchant).all():
        services.notify_merchant_users(db, m.id, "Updated Terms & Conditions",
                                       "Version %s of the Merchant Terms & Conditions is published. Please review and accept it before your next subscription purchase." % t.version)
    db.commit()
    return _terms_out(t)


# =====================================================================
# Plans (admin) + versioning
# =====================================================================
class PlanConfigIn(BaseModel):
    name: str
    monthly_base: float
    discount_pct: float = pricing.DEFAULT_DISCOUNT
    gst_pct: float = pricing.DEFAULT_GST
    cycle: str = "Per Month"
    featured: bool = False
    tagline: str = ""
    limits: Dict[str, Any] = {}
    features: List[str] = []
    auto_features: bool = False
    duration_days: int = 30
    permissions: Dict[str, Any] = {}
    limitations: List[str] = []
    sort_order: int = 0
    note: str = ""

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = re.sub(r"\s+", " ", (v or "").strip())
        if not (2 <= len(v) <= 40):
            raise ValueError("Plan name must be 2 to 40 characters")
        return v

    @field_validator("monthly_base")
    @classmethod
    def _base(cls, v):
        if v < 0 or v > 10_000_000:
            raise ValueError("Monthly base price must be between 0 and 1,00,00,000")
        return round(float(v), 2)

    @field_validator("discount_pct")
    @classmethod
    def _disc(cls, v):
        if v < 0 or v > 100:
            raise ValueError("Discount must be between 0 and 100 %")
        return float(v)

    @field_validator("gst_pct")
    @classmethod
    def _gst(cls, v):
        if v < 0 or v > 50:
            raise ValueError("GST must be between 0 and 50 %")
        return float(v)

    @field_validator("duration_days")
    @classmethod
    def _days(cls, v):
        if v < 1 or v > 1100:
            raise ValueError("Validity must be 1 to 1100 days")
        return v


def _admin_label(user) -> str:
    return getattr(user, "email", "") or "admin"


def _apply_config(plan: models.Plan, body: PlanConfigIn) -> None:
    try:
        limits = pricing.normalise_limits(body.limits)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    plan.name = body.name
    plan.monthly_base = body.monthly_base
    plan.price = int(round(body.monthly_base))          # legacy integer used for plan ordering
    plan.discount_pct = body.discount_pct
    plan.gst_pct = body.gst_pct
    plan.cycle = body.cycle.strip() or "Per Month"
    plan.featured = body.featured
    plan.tagline = body.tagline.strip()
    plan.limits = limits
    plan.duration_days = body.duration_days
    perms = dict(plan.permissions or {})
    perms.update(body.permissions or {})
    plan.permissions = perms
    plan.limitations = [x.strip() for x in body.limitations if x.strip()]
    plan.sort_order = body.sort_order
    plan.features = pricing.default_features(plan) if (body.auto_features or not body.features) \
        else [x.strip() for x in body.features if x.strip()]


def _save_version(db: Session, plan: models.Plan, user, note: str) -> None:
    db.flush()
    db.add(models.PlanVersion(plan_id=plan.id, version=plan.version, snapshot=pricing.snapshot(plan),
                              note=(note or "").strip()[:300], changed_by=_admin_label(user),
                              changed_at=services.now_str()))


def _comparable(plan: models.Plan) -> dict:
    d = pricing.snapshot(plan)
    d.pop("version", None)
    return d


@router.get("/api/plans")
def list_plans(db: Session = Depends(get_db), user: Optional[models.User] = Depends(current_user)):
    """Plans with server-computed pricing. A merchant sees the tax treatment (CGST+SGST or IGST)
    that applies to THEIR place of supply."""
    plans = db.query(models.Plan).order_by(models.Plan.sort_order, models.Plan.price).all()
    m = db.query(models.Merchant).get(user.merchant_id) if user and user.role in STORE_ROLES and user.merchant_id else None
    ctx = pricing.tax_context(db, m)
    return [pricing.plan_dict(p, ctx["tax_type"], ctx["cgst_share"]) for p in plans]


@router.post("/api/plans")
def create_plan(body: PlanConfigIn, db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    plan = models.Plan(id="p" + uuid.uuid4().hex[:8], name=body.name, price=0)
    plan.permissions = {}
    _apply_config(plan, body)
    plan.version = 1
    plan.updated_at = services.now_str()
    db.add(plan)
    _save_version(db, plan, user, body.note or "Plan created")
    db.commit()
    db.refresh(plan)
    return pricing.plan_dict(plan)


@router.put("/api/plans/{plan_id}")
def update_plan(plan_id: str, body: PlanConfigIn, db: Session = Depends(get_db),
                user: models.User = Depends(require_role("admin"))):
    plan = db.query(models.Plan).get(plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail="Plan not found")
    before = _comparable(plan)
    _apply_config(plan, body)
    if _comparable(plan) != before:
        plan.version = (plan.version or 1) + 1
        plan.updated_at = services.now_str()
        _save_version(db, plan, user, body.note or "Plan updated")
    db.commit()
    db.refresh(plan)
    return pricing.plan_dict(plan)


@router.delete("/api/plans/{plan_id}")
def delete_plan(plan_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    in_use = db.query(models.Merchant).filter(models.Merchant.plan_id == plan_id).count()
    if in_use:
        raise HTTPException(status_code=409, detail="%d merchant(s) use this plan" % in_use)
    if db.query(models.SubscriptionPayment).filter(models.SubscriptionPayment.plan_id == plan_id).count():
        raise HTTPException(status_code=409, detail="This plan has payment history and can't be deleted. Remove it from sale by editing it instead.")
    plan = db.query(models.Plan).get(plan_id)
    if plan:
        db.delete(plan)
        db.query(models.PlanVersion).filter(models.PlanVersion.plan_id == plan_id).delete()
        db.commit()
    return {"ok": True}


@router.get("/api/plans/{plan_id}/versions")
def plan_versions(plan_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    rows = (db.query(models.PlanVersion).filter(models.PlanVersion.plan_id == plan_id)
            .order_by(models.PlanVersion.version.desc()).all())
    return [{"version": r.version, "note": r.note, "changed_by": r.changed_by, "changed_at": r.changed_at,
             "snapshot": r.snapshot} for r in rows]


class PreviewIn(BaseModel):
    monthly_base: float
    discount_pct: float = pricing.DEFAULT_DISCOUNT
    gst_pct: float = pricing.DEFAULT_GST
    tax_type: str = "intra"


@router.post("/api/admin/plans/preview")
def preview_pricing(body: PreviewIn, db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    """Price breakdown for a draft configuration (the form never does its own maths)."""
    if body.monthly_base < 0 or not (0 <= body.discount_pct <= 100) or not (0 <= body.gst_pct <= 50):
        raise HTTPException(status_code=422, detail="Check the price, discount and GST values")
    ctx = pricing.tax_context(db)
    tt = "inter" if body.tax_type == "inter" else "intra"
    if body.monthly_base <= 0:
        return {"trial": pricing.quote_for(0, body.discount_pct, body.gst_pct, "monthly", tt, ctx["cgst_share"])}
    return {c: pricing.quote_for(body.monthly_base, body.discount_pct, body.gst_pct, c, tt, ctx["cgst_share"]) for c in pricing.CYCLES}


class GstIn(BaseModel):
    gst_pct: float
    note: str = ""


class GstSettingsIn(BaseModel):
    supplier_state: str
    supplier_gstin: str = ""
    cgst_share_pct: float = 50.0

    @field_validator("supplier_state")
    @classmethod
    def _st(cls, v):
        v = re.sub(r"\s+", " ", (v or "").strip())
        if len(v) < 2:
            raise ValueError("Enter the state the platform is registered in (place of supply)")
        return v

    @field_validator("supplier_gstin")
    @classmethod
    def _gstin(cls, v):
        v = (v or "").strip().upper()
        if v and not re.match(r"^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$", v):
            raise ValueError("Enter a valid 15-character GSTIN")
        return v

    @field_validator("cgst_share_pct")
    @classmethod
    def _sh(cls, v):
        if not (0 <= v <= 100):
            raise ValueError("CGST share must be between 0 and 100 %")
        return float(v)


def _gst_settings_out(db: Session) -> dict:
    ctx = pricing.tax_context(db)
    paid = db.query(models.Plan).filter(models.Plan.monthly_base > 0).first()
    total = float(paid.gst_pct if paid and paid.gst_pct is not None else pricing.DEFAULT_GST)
    share = ctx["cgst_share"]
    return {"supplier_state": ctx["supplier_state"], "supplier_gstin": ctx["supplier_gstin"],
            "cgst_share_pct": share, "gst_pct": total,
            "cgst_pct": round(total * share / 100, 2), "sgst_pct": round(total - total * share / 100, 2),
            "igst_pct": total}


@router.get("/api/admin/settings/gst")
def get_gst_settings(db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    """Super Admin only: the GST configuration used for subscription payments."""
    return _gst_settings_out(db)


@router.put("/api/admin/settings/gst")
def put_gst_settings(body: GstSettingsIn, request: Request, db: Session = Depends(get_db),
                     user: models.User = Depends(require_role("admin"))):
    before = _gst_settings_out(db)
    set_setting(db, "gst_supplier_state", body.supplier_state, user)
    set_setting(db, "gst_supplier_gstin", body.supplier_gstin, user)
    set_setting(db, "gst_cgst_share", str(body.cgst_share_pct), user)
    rbac.audit(db, user, "settings.gst", "platform_settings", "gst", {"before": before, "after": body.model_dump()},
               request.client.host if request.client else "")
    db.commit()
    return _gst_settings_out(db)


@router.put("/api/admin/subscription/gst")
def set_gst_for_all(body: GstIn, db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    """Set the GST rate on every paid plan at once (each changed plan gets a new version).
    Existing payments and invoices keep the GST that was charged at the time."""
    if not (0 <= body.gst_pct <= 50):
        raise HTTPException(status_code=422, detail="GST must be between 0 and 50 %")
    changed = []
    for plan in db.query(models.Plan).all():
        if not plan.monthly_base or plan.monthly_base <= 0:
            continue
        if float(plan.gst_pct if plan.gst_pct is not None else pricing.DEFAULT_GST) != float(body.gst_pct):
            plan.gst_pct = float(body.gst_pct)
            plan.version = (plan.version or 1) + 1
            plan.updated_at = services.now_str()
            _save_version(db, plan, user, body.note or "GST rate set to %s%% for all paid plans" % body.gst_pct)
            changed.append(plan.name)
    db.commit()
    return {"gst_pct": body.gst_pct, "updated_plans": changed}


# =====================================================================
# Subscription invoices (rendered from the stored payment values)
# =====================================================================
SELLER = {"name": "Vaasal (G2V)", "tagline": "Grocery to your doorstep",
          "address": "Vaasal platform", "gstin": ""}


def build_subscription_invoice(db: Session, p: models.SubscriptionPayment) -> dict:
    m = db.query(models.Merchant).get(p.merchant_id)
    plan = db.query(models.Plan).get(p.plan_id)
    final = p.final_amount if p.final_amount is not None else float(p.amount or 0)
    base = p.base_amount if p.base_amount is not None else final
    return {
        "invoice_no": p.invoice_no or "", "payment_id": p.id, "date": (p.paid_at or p.created_at or "")[:10],
        "status": p.status, "seller": dict(SELLER, gstin=get_setting(db, "gst_supplier_gstin", "")),
        "merchant": {"name": m.name if m else p.merchant_id, "owner": m.owner if m else "", "address": (m.address or m.area) if m else "",
                     "gstin": m.gstin if m else "", "email": m.email if m else "", "phone": m.phone if m else ""},
        "plan_name": p.plan_name or (plan.name if plan else p.plan_id), "plan_version": p.plan_version,
        "billing_cycle": p.billing_cycle or "monthly", "months": p.months or 1,
        "period": {"start": p.start_date, "end": p.end_date},
        "gross_amount": p.gross_amount if p.gross_amount is not None else base,
        "discount_pct": p.discount_pct or 0.0, "discount_amount": p.discount_amount or 0.0,
        "base_amount": base, "gst_pct": p.gst_pct if p.gst_pct is not None else 0.0,
        "gst_amount": p.gst_amount or 0.0, "rounding_adjustment": p.rounding_adjustment or 0.0,
        # tax breakup stored with the payment (payments made before CGST/SGST tracking have tax_type "")
        "tax_type": p.tax_type or "", "place_of_supply": p.place_of_supply or "", "supplier_state": p.supplier_state or "",
        "cgst_pct": p.cgst_pct or 0.0, "cgst_amount": p.cgst_amount or 0.0,
        "sgst_pct": p.sgst_pct or 0.0, "sgst_amount": p.sgst_amount or 0.0,
        "igst_pct": p.igst_pct or 0.0, "igst_amount": p.igst_amount or 0.0,
        "final_amount": final, "method": p.method, "txn_ref": p.txn_ref, "terms_version": p.terms_version or "",
        "footer": get_setting(db, "invoice_footer", ""),
    }


def _own_payment(db: Session, user, payment_id: str) -> models.SubscriptionPayment:
    p = db.query(models.SubscriptionPayment).get(payment_id)
    if not p or (user.role in STORE_ROLES and p.merchant_id != user.merchant_id):
        raise HTTPException(status_code=404, detail="Payment not found")
    return p


@router.get("/api/subscription/{payment_id}/invoice")
def subscription_invoice(payment_id: str, db: Session = Depends(get_db),
                         user: models.User = Depends(require_role("merchant", "admin"))):
    p = _own_payment(db, user, payment_id)
    if p.status != "paid" or not p.invoice_no:
        raise HTTPException(status_code=404, detail="No invoice for this payment")
    return build_subscription_invoice(db, p)


def _rs(n) -> str:
    n = float(n)
    return "Rs. {:,.2f}".format(n)


def render_subscription_pdf(inv: dict) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    W, H = A4
    x0, x1 = 20 * mm, W - 20 * mm
    y = H - 22 * mm
    c.setFont("Helvetica-Bold", 20)
    c.setFillColorRGB(0.106, 0.42, 0.235)
    c.drawString(x0, y, inv["seller"]["name"])
    c.setFillColorRGB(0, 0, 0)
    c.setFont("Helvetica-Bold", 14)
    c.drawRightString(x1, y, "TAX INVOICE")
    y -= 6 * mm
    c.setFont("Helvetica", 9)
    c.drawString(x0, y, inv["seller"]["tagline"])
    c.drawRightString(x1, y, "Invoice no: %s" % inv["invoice_no"])
    y -= 5 * mm
    c.drawRightString(x1, y, "Date: %s" % inv["date"])
    y -= 10 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(x0, y, "Billed to")
    y -= 5 * mm
    c.setFont("Helvetica", 9.5)
    mer = inv["merchant"]
    for line in [mer["name"], mer["owner"], mer["address"], ("GSTIN: " + mer["gstin"]) if mer["gstin"] else "", mer["email"]]:
        if line:
            c.drawString(x0, y, str(line)[:90])
            y -= 4.6 * mm
    y -= 6 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(x0, y, "Description")
    c.drawRightString(x1, y, "Amount")
    y -= 2 * mm
    c.line(x0, y, x1, y)
    y -= 6 * mm
    c.setFont("Helvetica", 10)
    cyc = "3 months" if inv["billing_cycle"] == "quarterly" else ("Trial" if inv["billing_cycle"] == "trial" else "1 month")
    c.drawString(x0, y, "%s plan - %s subscription%s" % (inv["plan_name"], cyc,
                                                          (" (plan v%s)" % inv["plan_version"]) if inv["plan_version"] else ""))
    c.drawRightString(x1, y, _rs(inv["gross_amount"]))
    y -= 5 * mm
    if inv["period"]["start"]:
        c.setFont("Helvetica", 8.5)
        c.drawString(x0, y, "Validity: %s to %s" % (inv["period"]["start"], inv["period"]["end"]))
        y -= 6 * mm
    c.setFont("Helvetica", 10)
    rows = []
    if inv["discount_amount"]:
        rows.append(("Discount (%s%%)" % ("%g" % inv["discount_pct"]), "- " + _rs(inv["discount_amount"])))
    rows.append(("Taxable value", _rs(inv["base_amount"])))
    if inv.get("tax_type") == "intra":
        rows.append(("CGST @ %s%%" % ("%g" % inv["cgst_pct"]), _rs(inv["cgst_amount"])))
        rows.append(("SGST @ %s%%" % ("%g" % inv["sgst_pct"]), _rs(inv["sgst_amount"])))
        rows.append(("Total GST", _rs(inv["gst_amount"])))
    elif inv.get("tax_type") == "inter":
        rows.append(("IGST @ %s%%" % ("%g" % inv["igst_pct"]), _rs(inv["igst_amount"])))
        rows.append(("Total GST", _rs(inv["gst_amount"])))
    else:
        rows.append(("GST @ %s%%" % ("%g" % inv["gst_pct"]), _rs(inv["gst_amount"])))
    if abs(inv["rounding_adjustment"]) >= 0.005:
        rows.append(("Round-off", ("- " if inv["rounding_adjustment"] < 0 else "+ ") + _rs(abs(inv["rounding_adjustment"]))))
    for label, val in rows:
        c.drawString(x0 + 70 * mm, y, label)
        c.drawRightString(x1, y, val)
        y -= 5.5 * mm
    c.line(x0 + 70 * mm, y + 2 * mm, x1, y + 2 * mm)
    y -= 3 * mm
    c.setFont("Helvetica-Bold", 12)
    c.drawString(x0 + 70 * mm, y, "Total paid")
    c.drawRightString(x1, y, _rs(inv["final_amount"]))
    y -= 12 * mm
    c.setFont("Helvetica", 8.5)
    if inv.get("place_of_supply"):
        c.drawString(x0, y, "Place of supply: %s  |  Supplier state: %s  |  Tax: %s" % (
            inv["place_of_supply"], inv.get("supplier_state") or "-", "IGST" if inv.get("tax_type") == "inter" else "CGST + SGST"))
        y -= 4.5 * mm
    c.drawString(x0, y, "Payment: %s  |  Reference: %s" % ((inv["method"] or "-").upper(), inv["txn_ref"] or "-"))
    y -= 4.5 * mm
    if inv["terms_version"]:
        c.drawString(x0, y, "Merchant Terms & Conditions accepted: version %s" % inv["terms_version"])
        y -= 4.5 * mm
    c.drawString(x0, y, "Amounts on this invoice are the values charged at the time of purchase.")
    if inv.get("footer"):
        y -= 4.5 * mm
        c.drawString(x0, y, str(inv["footer"])[:110])
    c.showPage()
    c.save()
    return buf.getvalue()


@router.get("/api/subscription/{payment_id}/invoice.pdf")
def subscription_invoice_pdf(payment_id: str, db: Session = Depends(get_db),
                             user: models.User = Depends(require_role("merchant", "admin"))):
    p = _own_payment(db, user, payment_id)
    if p.status != "paid" or not p.invoice_no:
        raise HTTPException(status_code=404, detail="No invoice for this payment")
    pdf = render_subscription_pdf(build_subscription_invoice(db, p))
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="%s.pdf"' % p.invoice_no})


def next_invoice_no(db: Session) -> str:
    prefix = (get_setting(db, "invoice_prefix", "VSI") or "VSI") + "-" + datetime.now().strftime("%Y%m%d") + "-"
    n = db.query(models.SubscriptionPayment).filter(models.SubscriptionPayment.invoice_no.like(prefix + "%")).count() + 1
    return "%s%04d" % (prefix, n)


# =====================================================================
# Platform payment settings: the UPI ID / QR merchants send subscription money to
# =====================================================================
UPI_RE = re.compile(r"^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]{1,}$")
UTR_RE = re.compile(r"^[A-Za-z0-9]{10,22}$")


def get_setting(db: Session, key: str, default: str = "") -> str:
    row = db.query(models.PlatformSetting).get(key)
    return row.value if row and row.value is not None else default


def set_setting(db: Session, key: str, value: str, user=None) -> None:
    row = db.query(models.PlatformSetting).get(key)
    if not row:
        row = models.PlatformSetting(key=key)
        db.add(row)
    row.value, row.updated_at, row.updated_by = value, services.now_str(), _admin_label(user)


def payment_config(db: Session) -> dict:
    return {"upi_id": get_setting(db, "upi_id"), "payee_name": get_setting(db, "upi_payee_name", "G2V-Vaasal"),
            "qr_url": get_setting(db, "upi_qr_url"), "note": get_setting(db, "upi_note")}


def qr_data_uri(text: str, size: int = 240) -> str:
    """QR code for `text` as an SVG data URI (drawn server-side, no external service)."""
    from reportlab.graphics.barcode import qr
    from reportlab.graphics.shapes import Drawing
    from reportlab.graphics import renderSVG
    w = qr.QrCodeWidget(text, barLevel="M")
    b = w.getBounds()
    d = Drawing(size, size, transform=[size / (b[2] - b[0]), 0, 0, size / (b[3] - b[1]), 0, 0])
    d.add(w)
    svg = renderSVG.drawToString(d)
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()


def upi_link(cfg: dict, amount: Optional[float] = None, note: str = "") -> str:
    q = [("pa", cfg["upi_id"]), ("pn", cfg["payee_name"] or "G2V-Vaasal"), ("cu", "INR")]
    if amount:
        q.append(("am", "%.2f" % amount))
    if note:
        q.append(("tn", note[:40]))
    return "upi://pay?" + urlencode(q, quote_via=lambda v, safe, enc, err: quote(v, safe="@."))


class PaymentSettingsIn(BaseModel):
    upi_id: str = ""
    payee_name: str = "G2V-Vaasal"
    qr_url: str = ""
    note: str = ""

    @field_validator("upi_id")
    @classmethod
    def _upi(cls, v):
        v = (v or "").strip()
        if v and not UPI_RE.match(v):
            raise ValueError("Enter a valid UPI ID, e.g. g2vvaasal@okbank")
        return v

    @field_validator("payee_name")
    @classmethod
    def _payee(cls, v):
        v = re.sub(r"\s+", " ", (v or "").strip())
        if not (2 <= len(v) <= 60):
            raise ValueError("Payee name must be 2 to 60 characters")
        return v

    @field_validator("qr_url")
    @classmethod
    def _qr(cls, v):
        v = (v or "").strip()
        if v and not v.startswith("/uploads/"):
            raise ValueError("Upload the QR image using the uploader")
        return v

    @field_validator("note")
    @classmethod
    def _note(cls, v):
        return (v or "").strip()[:200]


def _settings_out(db: Session) -> dict:
    cfg = payment_config(db)
    cfg["configured"] = bool(cfg["upi_id"] or cfg["qr_url"])
    cfg["preview_qr"] = qr_data_uri(upi_link(cfg), 220) if cfg["upi_id"] else ""
    row = db.query(models.PlatformSetting).get("upi_id")
    cfg["updated_at"] = row.updated_at if row else ""
    cfg["updated_by"] = row.updated_by if row else ""
    return cfg


@router.get("/api/admin/settings/payment")
def get_payment_settings(db: Session = Depends(get_db), user: models.User = Depends(require_role("admin"))):
    return _settings_out(db)


@router.put("/api/admin/settings/payment")
def put_payment_settings(body: PaymentSettingsIn, db: Session = Depends(get_db),
                         user: models.User = Depends(require_role("admin"))):
    set_setting(db, "upi_id", body.upi_id, user)
    set_setting(db, "upi_payee_name", body.payee_name, user)
    set_setting(db, "upi_qr_url", body.qr_url, user)
    set_setting(db, "upi_note", body.note, user)
    db.commit()
    return _settings_out(db)


@router.get("/api/subscription/{payment_id}/upi-transfer")
def upi_transfer_info(payment_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    """Where to send the money for this payment (UPI ID, QR with the exact amount, deep link)."""
    p = _own_payment(db, user, payment_id)
    cfg = payment_config(db)
    if not (cfg["upi_id"] or cfg["qr_url"]):
        return {"configured": False}
    amount = p.final_amount if p.final_amount is not None else float(p.amount or 0)
    ref = "G2V " + p.id[-8:]
    out = {"configured": True, "upi_id": cfg["upi_id"], "payee_name": cfg["payee_name"], "qr_url": cfg["qr_url"],
           "note": cfg["note"], "amount": amount, "reference": ref, "status": p.status, "txn_ref": p.txn_ref or ""}
    if cfg["upi_id"]:
        link = upi_link(cfg, amount, ref)
        out["upi_link"] = link
        out["qr_data_uri"] = qr_data_uri(link)
    return out


def activate_payment(db: Session, p: models.SubscriptionPayment) -> None:
    """Mark a payment paid and start / extend the merchant's plan (shared by the gateway and by Admin verification)."""
    m = db.query(models.Merchant).get(p.merchant_id)
    plan = db.query(models.Plan).get(p.plan_id)
    cyc = pricing.CYCLES.get(p.billing_cycle or "monthly") or pricing.CYCLES["monthly"]
    services.activate_plan(db, m, plan, renew_same=True, days=cyc["days"])
    p.status, p.paid_at, p.failure_reason = "paid", services.now_str(), ""
    p.start_date, p.end_date = m.plan_start, m.plan_expiry
    p.invoice_no = next_invoice_no(db)
    services.notify_merchant_users(db, m.id, "Subscription active", "%s plan is active until %s." % (plan.name, m.plan_expiry))
    # CR-11: subscription points = taxable subscription value (excl. GST); 1 point = Rs 1
    import ledger
    value = p.base_amount if p.base_amount is not None else p.amount
    ledger.credit_subscription(db, m, ledger.to_paise(value or 0), "subscription_payment", p.id, "sub:%s" % p.id,
                               "%s subscription %s to %s" % (plan.name, p.start_date or "", p.end_date or ""), "system")


def submit_transfer(db: Session, p: models.SubscriptionPayment, utr: str) -> None:
    """Merchant says they sent the money: hold the payment for Admin verification."""
    utr = (utr or "").strip().upper()
    if not UTR_RE.match(utr):
        raise HTTPException(status_code=422, detail="Enter the UPI reference / UTR number from your payment app (10-22 letters or digits)")
    dup = db.query(models.SubscriptionPayment).filter(
        models.SubscriptionPayment.txn_ref == utr, models.SubscriptionPayment.method == "upi_transfer",
        models.SubscriptionPayment.id != p.id, models.SubscriptionPayment.status.in_(["verifying", "paid"])).count()
    if dup:
        raise HTTPException(status_code=409, detail="That reference number has already been used for another payment")
    p.method, p.txn_ref, p.status, p.failure_reason = "upi_transfer", utr, "verifying", ""
    m = db.query(models.Merchant).get(p.merchant_id)
    amount = p.final_amount if p.final_amount is not None else p.amount
    for a in db.query(models.User).filter(models.User.role.in_(["superadmin", "admin"]), models.User.status == "active").all():
        if a.role == "admin" and not rbac.has_perm(db, a, "transactions.view"):
            continue
        services.notify(db, a.id, "Subscription payment to verify",
                        "%s sent ₹%s (%s plan). UPI reference %s. Please verify it in Subscription payments." % (
                            m.name if m else p.merchant_id, amount, p.plan_name or p.plan_id, utr))


class VerifyIn(BaseModel):
    approve: bool
    note: str = ""


@router.post("/api/admin/subscription/{payment_id}/verify")
def verify_transfer(payment_id: str, body: VerifyIn, db: Session = Depends(get_db),
                    user: models.User = Depends(require_role("admin"))):
    """Admin confirms (or rejects) that a UPI transfer reached the platform account."""
    p = db.query(models.SubscriptionPayment).get(payment_id)
    if not p:
        raise HTTPException(status_code=404, detail="Payment not found")
    if p.status != "verifying":
        raise HTTPException(status_code=409, detail="This payment is not waiting for verification (it is %s)." % p.status)
    if body.approve:
        activate_payment(db, p)
    else:
        note = re.sub(r"\s+", " ", (body.note or "").strip())
        if len(note) < 3:
            raise HTTPException(status_code=422, detail="Add a short reason so the merchant knows why it was rejected")
        p.status, p.failure_reason = "failed", ("Rejected by Admin: " + note)[:200]
        services.notify_merchant_users(db, p.merchant_id, "Subscription payment not verified",
                                       "We could not verify your UPI payment (reference %s). %s" % (p.txn_ref, p.failure_reason))
    db.commit()
    db.refresh(p)
    m = db.query(models.Merchant).get(p.merchant_id)
    d = schemas_payment(p)
    d["merchant_name"] = m.name if m else p.merchant_id
    return d


def schemas_payment(p: models.SubscriptionPayment) -> dict:
    import schemas
    return schemas.SubscriptionPaymentOut.model_validate(p).model_dump()


# =====================================================================
# Merchant payment settings: where CUSTOMERS send money for their orders
# =====================================================================
class StorePaymentIn(PaymentSettingsIn):
    """Same checks as the platform settings; the payee shown in the payment app is the store name."""
    payee_name: str = "store"
    payment_methods: Optional[List[str]] = None     # options offered to this store's customers (None = keep)


def _store_cfg(m: models.Merchant) -> dict:
    return {"upi_id": m.upi_id or "", "payee_name": m.name, "qr_url": m.upi_qr_url or "", "note": m.upi_note or ""}


def _store_pay_out(m: models.Merchant, db: Session = None) -> dict:
    cfg = _store_cfg(m)
    cfg["configured"] = bool(cfg["upi_id"] or cfg["qr_url"])
    cfg["preview_qr"] = qr_data_uri(upi_link(cfg), 220) if cfg["upi_id"] else ""
    if db is not None:
        import extras
        chosen = m.payment_methods
        cfg["methods"] = [{"code": p.code, "label": p.label, "kind": p.kind, "logo": p.logo, "description": p.description,
                           "enabled": chosen is None or p.code in chosen,          # the merchant's choice
                           "needs_upi": p.kind == "qr" and not cfg["configured"]}   # QR shows only once a UPI ID / QR exists
                          for p in extras.platform_methods(db)]
        cfg["offered"] = [p.code for p in extras.store_methods(db, m)]             # what customers see now
        cfg["methods_custom"] = m.payment_methods is not None
    return cfg


@router.get("/api/merchants/me/payment-settings")
def my_payment_settings(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    return _store_pay_out(my_merchant(db, user), db)


@router.put("/api/merchants/me/payment-settings")
def save_my_payment_settings(body: StorePaymentIn, db: Session = Depends(get_db),
                             user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    m.upi_id, m.upi_qr_url, m.upi_note = body.upi_id, body.qr_url, body.note
    if body.payment_methods is not None:
        import extras
        platform = {p.code: p for p in extras.platform_methods(db)}
        codes = sorted(set(body.payment_methods))
        bad = [c for c in codes if c not in platform]
        if bad:
            raise HTTPException(status_code=422, detail="Not available on Vaasal right now: " + ", ".join(bad))
        if not codes:
            raise HTTPException(status_code=422, detail="Keep at least one payment option for your customers")
        if any(platform[c].kind == "qr" for c in codes) and not (body.upi_id or body.qr_url):
            raise HTTPException(status_code=422, detail="Add your UPI ID or QR image to offer 'Scan QR Code'")
        if codes != sorted(m.payment_methods or []):
            rbac.audit(db, user, "store.payment_methods", "merchant", m.id, {"from": m.payment_methods, "to": codes})
        m.payment_methods = codes
    db.commit()
    db.refresh(m)
    return _store_pay_out(m, db)


@router.get("/api/merchants/{merchant_id}/pay-qr")
def store_pay_qr(merchant_id: str, amount: float, db: Session = Depends(get_db),
                 user: models.User = Depends(require_role("customer", "merchant", "admin"))):
    """Checkout "Scan QR Code": the store's UPI ID and a QR for `amount`, shown before the order exists.
    The order total is always recalculated by the server when the order is placed."""
    if not (0 < amount <= 1_000_000):
        raise HTTPException(status_code=422, detail="Invalid amount")
    m = db.query(models.Merchant).get(merchant_id)
    if not m or not (m.upi_id or m.upi_qr_url):
        return {"configured": False}
    cfg = _store_cfg(m)
    amount = round(float(amount), 2)
    out = {"configured": True, "upi_id": cfg["upi_id"], "payee_name": cfg["payee_name"], "qr_url": cfg["qr_url"],
           "note": cfg["note"], "amount": amount}
    if cfg["upi_id"]:
        link = upi_link(cfg, amount, "G2V order")
        out["upi_link"], out["qr_data_uri"] = link, qr_data_uri(link)
    return out


@router.get("/api/orders/{order_id}/pay-info")
def order_pay_info(order_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    """How to pay this order's store: UPI ID, a QR with the exact amount, and the store's own QR image.
    Only the order's customer, its store and the admin can read it."""
    if user.role not in ("customer", "merchant", "admin"):
        raise HTTPException(status_code=403, detail="Not available for your role")
    o = get_order_for(db, user, order_id)
    m = db.query(models.Merchant).get(o.merchant_id) if o.merchant_id else None
    if not m or not (m.upi_id or m.upi_qr_url):
        return {"configured": False}
    cfg = _store_cfg(m)
    ref = (o.order_no or o.id)[-30:]
    out = {"configured": True, "upi_id": cfg["upi_id"], "payee_name": cfg["payee_name"], "qr_url": cfg["qr_url"],
           "note": cfg["note"], "amount": float(o.total or 0), "reference": ref}
    if cfg["upi_id"]:
        link = upi_link(cfg, float(o.total or 0), ref)
        out["upi_link"], out["qr_data_uri"] = link, qr_data_uri(link)
    return out
