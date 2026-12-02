"""Vaasal — CR-11 API: preferred customers & offers, merchant unsubscription, commission & subscription
points, monthly reports, order retention / archived orders, scheduled jobs, dashboard summaries.

Access (also enforced in every handler):
  Super Admin  everything below (commission.manage / retention.manage / accounts.status are Super Admin only)
  Admin        reports (reports.view), unsubscribe request list (merchants.view)
  Merchant     own store only: preferred customers, unsubscribe, points & commission, reports, dashboard
  Staff        own store reports if the merchant granted reports.view; never points / preferred / unsubscribe
  Customer     their own offers (is this customer preferred at a store)
"""
import re
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

import ledger
import models
import rbac
import reports
import retention
import scheduler
import services
from database import get_db
from deps import current_user, require_perm, require_role, require_user, my_merchant, get_order_for

router = APIRouter()
STANDARD_OFFERS = [{"code": "SAVE10", "pct": 10, "label": "10% off with coupon SAVE10"}]


def _ip(request: Request) -> str:
    return request.client.host if request and request.client else ""


def _merchant_user(user: models.User):
    if user.role != "merchant":
        raise HTTPException(status_code=403, detail="Only the store owner can do this")


# =====================================================================
# 1. Preferred customers
# =====================================================================
class PreferredSettingsIn(BaseModel):
    discount_pct: float


class PreferredAddIn(BaseModel):
    customer_id: Optional[int] = None
    identifier: Optional[str] = None       # registered mobile number or e-mail
    note: str = ""


def _pref_row(db, p: models.PreferredCustomer) -> dict:
    u = db.query(models.User).get(p.customer_id)
    return {"customer_id": p.customer_id, "name": u.name if u else "(removed)", "email": u.email if u else "",
            "phone": u.phone if u else "", "status": u.status if u else "", "since": p.created_at, "note": p.note}


@router.get("/api/merchants/me/preferred")
def my_preferred(db: Session = Depends(get_db), user: models.User = Depends(require_perm("preferred.manage"))):
    _merchant_user(user)
    m = my_merchant(db, user)
    rows = db.query(models.PreferredCustomer).filter(models.PreferredCustomer.merchant_id == m.id).order_by(models.PreferredCustomer.id.desc()).all()
    return {"discount_pct": float(m.preferred_discount_pct or 0), "customers": [_pref_row(db, p) for p in rows]}


@router.put("/api/merchants/me/preferred/settings")
def set_preferred_settings(body: PreferredSettingsIn, request: Request, db: Session = Depends(get_db),
                           user: models.User = Depends(require_perm("preferred.manage"))):
    _merchant_user(user)
    m = my_merchant(db, user)
    pct = round(float(body.discount_pct), 2)
    if not 0 <= pct <= 50:
        raise HTTPException(status_code=422, detail="Preferred customer discount must be between 0% and 50%")
    old = m.preferred_discount_pct or 0
    m.preferred_discount_pct = pct
    rbac.audit(db, user, "preferred.discount", "merchant", m.id, {"from": old, "to": pct}, _ip(request))
    db.commit()
    return {"discount_pct": pct}


@router.post("/api/merchants/me/preferred")
def add_preferred(body: PreferredAddIn, request: Request, db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm("preferred.manage"))):
    _merchant_user(user)
    m = my_merchant(db, user)
    u = None
    if body.customer_id:
        u = db.query(models.User).get(body.customer_id)
    elif (body.identifier or "").strip():
        ident = body.identifier.strip().lower()
        if "@" in ident:
            u = db.query(models.User).filter(func.lower(models.User.email) == ident).first()
        else:
            norm = models.normalize_phone(ident)
            if len(norm) != 10:
                raise HTTPException(status_code=422, detail="Enter the customer's 10-digit mobile number or e-mail address")
            u = db.query(models.User).filter(models.User.phone_norm == norm, models.User.role == "customer").first()
    else:
        raise HTTPException(status_code=422, detail="Choose a customer")
    if not u or u.role != "customer":
        raise HTTPException(status_code=404, detail="No registered customer found with those details")
    if db.query(models.PreferredCustomer).filter_by(merchant_id=m.id, customer_id=u.id).first():
        raise HTTPException(status_code=409, detail="%s is already a Preferred Customer" % u.name)
    p = models.PreferredCustomer(merchant_id=m.id, customer_id=u.id, note=(body.note or "").strip()[:120],
                                 created_at=services.now_str(), created_by_id=user.id)
    db.add(p)
    rbac.audit(db, user, "preferred.add", "user", u.id, {"merchant_id": m.id}, _ip(request))
    if (m.preferred_discount_pct or 0) > 0:
        services.notify(db, u.id, "You're a Preferred Customer",
                        "%s made you a Preferred Customer: %s%% off your orders." % (m.name, _pct(m.preferred_discount_pct)))
    db.commit()
    return _pref_row(db, p)


@router.delete("/api/merchants/me/preferred/{customer_id}")
def remove_preferred(customer_id: int, request: Request, db: Session = Depends(get_db),
                     user: models.User = Depends(require_perm("preferred.manage"))):
    _merchant_user(user)
    m = my_merchant(db, user)
    p = db.query(models.PreferredCustomer).filter_by(merchant_id=m.id, customer_id=customer_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Not a Preferred Customer of your store")
    db.delete(p)
    rbac.audit(db, user, "preferred.remove", "user", customer_id, {"merchant_id": m.id}, _ip(request))
    db.commit()
    return {"ok": True}


def _pct(v) -> str:
    return ("%.2f" % float(v or 0)).rstrip("0").rstrip(".")


@router.get("/api/offers")
def my_offers(merchant_id: str, db: Session = Depends(get_db), user: Optional[models.User] = Depends(current_user)):
    """Offers that apply to the signed-in customer at a store (the server applies the same rules at checkout)."""
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Store not found")
    pct = 0.0
    if user and user.role == "customer":
        pct = services.preferred_pct_for(db, m, user)
    return {"merchant_id": m.id, "preferred": pct > 0, "preferred_pct": pct, "standard": STANDARD_OFFERS,
            "message": ("You're a Preferred Customer at %s: %s%% off your items." % (m.name, _pct(pct))) if pct else ""}


# =====================================================================
# 5. Merchant unsubscription
# =====================================================================
class UnsubscribeIn(BaseModel):
    reason: str = ""
    confirm: bool = False


def _unsub_out(db, r: models.UnsubscribeRequest) -> dict:
    m = db.query(models.Merchant).get(r.merchant_id)
    return {"id": r.id, "merchant_id": r.merchant_id, "merchant_name": m.name if m else r.merchant_id, "merchant_status": m.status if m else "",
            "requested_by": r.requested_by, "reason": r.reason, "status": r.status, "previous_status": r.previous_status,
            "plan_id": r.plan_id, "created_at": r.created_at, "processed_at": r.processed_at, "processed_by": r.processed_by,
            "admin_note": r.admin_note}


@router.get("/api/merchants/me/unsubscribe")
def my_unsubscribe(db: Session = Depends(get_db), user: models.User = Depends(require_perm("store.unsubscribe"))):
    _merchant_user(user)
    m = my_merchant(db, user)
    rows = db.query(models.UnsubscribeRequest).filter_by(merchant_id=m.id).order_by(models.UnsubscribeRequest.id.desc()).all()
    return {"store_status": m.status, "requests": [_unsub_out(db, r) for r in rows]}


@router.post("/api/merchants/me/unsubscribe")
def request_unsubscribe(body: UnsubscribeIn, request: Request, db: Session = Depends(get_db),
                        user: models.User = Depends(require_perm("store.unsubscribe"))):
    _merchant_user(user)
    if not body.confirm:
        raise HTTPException(status_code=422, detail="Please confirm that you want to unsubscribe from the Vaasal portal")
    m = my_merchant(db, user)
    if m.status == "inactive":
        raise HTTPException(status_code=409, detail="Your store is already unsubscribed (inactive)")
    reason = re.sub(r"\s+", " ", (body.reason or "").strip())[:300]
    r = models.UnsubscribeRequest(merchant_id=m.id, requested_by_id=user.id, requested_by="%s <%s>" % (user.name, user.email),
                                  reason=reason, status="submitted", previous_status=m.status or "", plan_id=m.plan_id or "",
                                  created_at=services.now_str())
    db.add(r)
    m.status = "inactive"
    m.accepting_orders = False
    m.expiry_reason = "unsubscribed"
    db.flush()
    rbac.audit(db, user, "merchant.unsubscribe", "merchant", m.id, {"request": r.id, "previous_status": r.previous_status, "reason": reason}, _ip(request))
    for a in db.query(models.User).filter(models.User.role.in_(["superadmin", "admin"]), models.User.status == "active").all():
        if a.role == "admin" and not rbac.has_perm(db, a, "merchants.view"):
            continue
        services.notify(db, a.id, "Merchant unsubscribe request",
                        "%s (%s) asked to unsubscribe from the Vaasal portal.%s" % (m.name, m.short_code or m.id, (" Reason: " + reason) if reason else ""))
    services.notify_merchant_users(db, m.id, "Unsubscribe request received",
                                   "Your store is now inactive and no longer receives new orders. Your order history, bills and reports stay available.")
    db.commit()
    return _unsub_out(db, r)


@router.get("/api/superadmin/unsubscribe-requests")
def list_unsubscribe(status: str = "", db: Session = Depends(get_db), user: models.User = Depends(require_perm("merchants.view"))):
    q = db.query(models.UnsubscribeRequest)
    if status:
        q = q.filter(models.UnsubscribeRequest.status == status)
    return [_unsub_out(db, r) for r in q.order_by(models.UnsubscribeRequest.id.desc()).all()]


class ReactivateIn(BaseModel):
    note: str = ""


@router.post("/api/superadmin/unsubscribe-requests/{rid}/reactivate")
def reactivate_merchant(rid: int, body: ReactivateIn, request: Request, db: Session = Depends(get_db),
                        user: models.User = Depends(require_perm("accounts.status"))):
    r = db.query(models.UnsubscribeRequest).get(rid)
    if not r:
        raise HTTPException(status_code=404, detail="Request not found")
    if r.status != "submitted":
        raise HTTPException(status_code=409, detail="This request was already processed")
    m = db.query(models.Merchant).get(r.merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    m.status = r.previous_status if r.previous_status in ("active", "trial", "expired", "pending") else "expired"
    m.expiry_reason = ""
    m.accepting_orders = True
    services.sync_subscription(db, m)
    r.status, r.processed_at, r.processed_by, r.admin_note = "reactivated", services.now_str(), user.email, (body.note or "").strip()[:300]
    rbac.audit(db, user, "merchant.reactivate", "merchant", m.id, {"request": r.id, "status": m.status}, _ip(request))
    services.notify_merchant_users(db, m.id, "Store reactivated", "The Vaasal team reactivated your store (status: %s)." % m.status)
    db.commit()
    return _unsub_out(db, r)


# =====================================================================
# 8 / 9. Commission and subscription points
# =====================================================================
class RateIn(BaseModel):
    commission_pct: Optional[float] = None
    note: str = ""


def _history(db, scope, ref_id, old, new, user, note=""):
    db.add(models.CommissionRateChange(scope=scope, ref_id=ref_id, old_pct=old, new_pct=new, changed_by=user.email,
                                       changed_at=services.now_str(), note=(note or "")[:200]))


@router.get("/api/superadmin/commission")
def commission_overview(db: Session = Depends(get_db), user: models.User = Depends(require_perm("commission.manage"))):
    plans = []
    for p in db.query(models.Plan).order_by(models.Plan.sort_order, models.Plan.price).all():
        plans.append({"id": p.id, "name": p.name, "price": p.price, "commission_pct": float(ledger.plan_rate(p)),
                      "default_pct": float(ledger.default_rate_for(p)),
                      "merchants": db.query(models.Merchant).filter(models.Merchant.plan_id == p.id).count()})
    merchants = []
    for m in db.query(models.Merchant).order_by(models.Merchant.name).all():
        rate, src = ledger.effective_rate(db, m)
        w = db.query(models.MerchantPoints).get(m.id)
        plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
        merchants.append({"id": m.id, "name": m.name, "status": m.status, "plan": plan.name if plan else "",
                          "override_pct": m.commission_override_pct, "effective_pct": float(rate), "source": src,
                          "balance": ledger.rupees(w.balance_paise if w else 0), "outstanding": ledger.rupees(w.shortfall_paise if w else 0),
                          "commission_points": ledger.rupees(w.commission_paise if w else 0),
                          "subscription_points": ledger.rupees(w.credited_paise if w else 0),
                          "blocked": ledger.block_reason(db, m) == "points"})
    totals = db.query(func.coalesce(func.sum(models.CommissionTransaction.amount_paise), 0)).scalar() or 0
    hist = db.query(models.CommissionRateChange).order_by(models.CommissionRateChange.id.desc()).limit(50).all()
    return {"conversion": "1 point = Rs 1.00", "plans": plans, "merchants": merchants, "commission_earned": ledger.rupees(int(totals)),
            "history": [{"scope": h.scope, "ref_id": h.ref_id, "old_pct": h.old_pct, "new_pct": h.new_pct,
                         "changed_by": h.changed_by, "changed_at": h.changed_at, "note": h.note} for h in hist]}


@router.put("/api/superadmin/commission/plans/{plan_id}")
def set_plan_rate(plan_id: str, body: RateIn, request: Request, db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm("commission.manage"))):
    p = db.query(models.Plan).get(plan_id)
    if not p:
        raise HTTPException(status_code=404, detail="Plan not found")
    if body.commission_pct is None:
        raise HTTPException(status_code=422, detail="Enter the commission percentage")
    try:
        rate = ledger.clean_rate(body.commission_pct)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    old = p.commission_pct
    p.commission_pct = float(rate)
    _history(db, "plan", p.id, old, float(rate), user, body.note)
    rbac.audit(db, user, "commission.plan", "plan", p.id, {"from": old, "to": float(rate)}, _ip(request))
    db.commit()
    return {"id": p.id, "commission_pct": float(rate), "applies_to": "orders placed from now on"}


@router.put("/api/superadmin/commission/merchants/{merchant_id}")
def set_merchant_override(merchant_id: str, body: RateIn, request: Request, db: Session = Depends(get_db),
                          user: models.User = Depends(require_perm("commission.manage"))):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    if body.commission_pct is None:
        new = None
    else:
        try:
            new = float(ledger.clean_rate(body.commission_pct))
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
    old = m.commission_override_pct
    m.commission_override_pct = new
    _history(db, "merchant", m.id, old, new, user, body.note)
    rbac.audit(db, user, "commission.override", "merchant", m.id, {"from": old, "to": new}, _ip(request))
    db.commit()
    rate, src = ledger.effective_rate(db, m)
    return {"id": m.id, "override_pct": new, "effective_pct": float(rate), "source": src}


@router.get("/api/superadmin/commission/transactions")
def commission_transactions(merchant_id: str = "", month: str = "", limit: int = 200, db: Session = Depends(get_db),
                            user: models.User = Depends(require_perm("commission.manage"))):
    q = db.query(models.CommissionTransaction)
    if merchant_id:
        q = q.filter(models.CommissionTransaction.merchant_id == merchant_id)
    if month:
        if not reports.valid_month(month):
            raise HTTPException(status_code=422, detail="Month must look like 2026-11")
        q = q.filter(models.CommissionTransaction.created_at.like(month + "%"))
    return [ledger.commission_out(t) for t in q.order_by(models.CommissionTransaction.id.desc()).limit(max(1, min(limit, 1000))).all()]


@router.get("/api/superadmin/points/{merchant_id}/ledger")
def points_ledger_admin(merchant_id: str, limit: int = 200, db: Session = Depends(get_db),
                        user: models.User = Depends(require_perm("commission.manage"))):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    rows = db.query(models.PointLedger).filter(models.PointLedger.merchant_id == m.id).order_by(models.PointLedger.id.desc()).limit(max(1, min(limit, 1000))).all()
    return {"merchant": {"id": m.id, "name": m.name}, "summary": ledger.summary(db, m), "entries": [ledger.ledger_out(e) for e in rows]}


class AdjustIn(BaseModel):
    points: float
    reason: str


@router.post("/api/superadmin/points/{merchant_id}/adjust")
def points_adjust(merchant_id: str, body: AdjustIn, request: Request, db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm("commission.manage"))):
    m = db.query(models.Merchant).get(merchant_id)
    if not m:
        raise HTTPException(status_code=404, detail="Merchant not found")
    reason = (body.reason or "").strip()
    if len(reason) < 5:
        raise HTTPException(status_code=422, detail="Give a reason (at least 5 characters)")
    pts = ledger.to_paise(body.points)
    if pts == 0 or abs(pts) > ledger.to_paise(1_000_000):
        raise HTTPException(status_code=422, detail="Enter a non-zero number of points (max 10,00,000)")
    try:
        e = ledger.adjust(db, m, pts, reason, user.email, "adjust:%s:%s" % (m.id, uuid.uuid4().hex))
    except ValueError as ex:
        raise HTTPException(status_code=422, detail=str(ex))
    rbac.audit(db, user, "points.adjust", "merchant", m.id, {"points": body.points, "reason": reason}, _ip(request))
    db.commit()
    return ledger.ledger_out(e)


@router.get("/api/merchants/me/points")
def my_points(limit: int = 50, db: Session = Depends(get_db), user: models.User = Depends(require_perm("points.view"))):
    """Merchant view: only its own balance, allocations and commission deductions."""
    _merchant_user(user)
    m = my_merchant(db, user)
    rows = db.query(models.PointLedger).filter(models.PointLedger.merchant_id == m.id).order_by(models.PointLedger.id.desc()).limit(max(1, min(limit, 500))).all()
    subs = [e for e in rows if e.kind in ("subscription_credit", "opening_balance")]
    return {"summary": ledger.summary(db, m), "entries": [ledger.ledger_out(e) for e in rows],
            "allocations": [ledger.ledger_out(e) for e in subs]}


@router.get("/api/orders/{order_id}/commission")
def order_commission(order_id: str, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    if user.role not in ("merchant", "superadmin"):
        raise HTTPException(status_code=403, detail="Commission details are available to the store owner only")
    o = get_order_for(db, user, order_id)
    return ledger.order_commission(db, o)


# =====================================================================
# 10. Monthly reports
# =====================================================================
def _report_scope(db, user: models.User, merchant_id: Optional[str]):
    """-> ('platform', None) | ('merchant', id). Merchants / staff are always locked to their own store."""
    if user.role in ("merchant", "staff"):
        if user.role == "staff" and not rbac.has_perm(db, user, "reports.view"):
            raise HTTPException(status_code=403, detail="You don't have permission to view reports")
        if not user.merchant_id:
            raise HTTPException(status_code=404, detail="No store is linked to this account")
        if merchant_id and merchant_id != user.merchant_id:
            raise HTTPException(status_code=404, detail="Report not found")
        return "merchant", user.merchant_id
    if user.role in ("superadmin", "admin") and rbac.has_perm(db, user, "reports.view"):
        return ("merchant", merchant_id) if merchant_id else ("platform", None)
    raise HTTPException(status_code=403, detail="You don't have permission to view reports")


@router.get("/api/reports/monthly")
def live_report(month: str = "", merchant_id: str = "", db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    """Live (not stored) figures for any month; defaults to the current month in IST."""
    month = month or reports.month_of(reports.now_ist())
    if not reports.valid_month(month):
        raise HTTPException(status_code=422, detail="Month must look like 2026-11")
    scope, mid = _report_scope(db, user, merchant_id or None)
    if scope == "merchant" and not db.query(models.Merchant).get(mid):
        raise HTTPException(status_code=404, detail="Merchant not found")
    data = reports.platform_report(db, month) if scope == "platform" else reports.merchant_report(db, mid, month)
    data["live"] = True
    data["generated"] = bool(db.query(models.MonthlyReport.id).filter(models.MonthlyReport.report_key == reports._key(scope, mid, month)).first())
    return data


@router.get("/api/reports/generated")
def generated_reports(scope: str = "", merchant_id: str = "", db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    s, mid = _report_scope(db, user, merchant_id or None)
    q = db.query(models.MonthlyReport)
    if s == "merchant":
        q = q.filter(models.MonthlyReport.scope == "merchant", models.MonthlyReport.merchant_id == mid)
    elif scope in ("platform", "merchant"):
        q = q.filter(models.MonthlyReport.scope == scope)
    return [reports.report_out(r, with_data=False) for r in q.order_by(models.MonthlyReport.month.desc(), models.MonthlyReport.id).limit(500).all()]


def _report_for(db, user, rid: int) -> models.MonthlyReport:
    r = db.query(models.MonthlyReport).get(rid)
    if not r:
        raise HTTPException(status_code=404, detail="Report not found")
    s, mid = _report_scope(db, user, r.merchant_id)
    if s == "merchant" and r.merchant_id != mid:
        raise HTTPException(status_code=404, detail="Report not found")
    if user.role in ("merchant", "staff") and r.scope != "merchant":
        raise HTTPException(status_code=404, detail="Report not found")
    return r


@router.get("/api/reports/generated/{rid}")
def generated_report(rid: int, db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    return reports.report_out(_report_for(db, user, rid))


@router.get("/api/reports/generated/{rid}/download")
def download_report(rid: int, format: str = "csv", db: Session = Depends(get_db), user: models.User = Depends(require_user)):
    r = _report_for(db, user, rid)
    name = "vaasal-report-%s-%s" % (r.month, (r.data or {}).get("merchant", {}).get("short_code") or r.scope)
    if format == "pdf":
        return Response(content=reports.to_pdf(r), media_type="application/pdf",
                        headers={"Content-Disposition": 'attachment; filename="%s.pdf"' % name})
    if format != "csv":
        raise HTTPException(status_code=422, detail="Format must be csv or pdf")
    return Response(content=reports.to_csv(r), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="%s.csv"' % name})


class GenerateIn(BaseModel):
    month: str
    force: bool = False


@router.post("/api/superadmin/reports/generate")
def generate_reports(body: GenerateIn, request: Request, db: Session = Depends(get_db), user: models.User = Depends(require_role("superadmin"))):
    if not reports.valid_month(body.month):
        raise HTTPException(status_code=422, detail="Month must look like 2026-11")
    if body.month > reports.month_of(reports.now_ist()):
        raise HTTPException(status_code=422, detail="That month hasn't started yet")
    res = reports.generate_month(db, body.month, actor=user.email, force=body.force)
    rbac.audit(db, user, "reports.generate", "report", body.month, res, _ip(request))
    db.commit()
    return res


# =====================================================================
# 11. Retention & archived orders
# =====================================================================
class RetentionIn(BaseModel):
    archive_enabled: Optional[bool] = None
    archive_after_months: Optional[int] = None
    delete_enabled: Optional[bool] = None
    delete_after_months: Optional[int] = None
    confirm_text: str = ""


@router.get("/api/superadmin/retention")
def get_retention(db: Session = Depends(get_db), user: models.User = Depends(require_perm("retention.manage"))):
    runs = db.query(models.RetentionRun).order_by(models.RetentionRun.id.desc()).limit(20).all()
    return {"settings": retention.settings(db), "runs": [retention.run_out(r) for r in runs],
            "archived_orders": db.query(models.Order).filter(models.Order.archived == True).count(),  # noqa: E712
            "purged_orders": db.query(models.Order).filter(models.Order.purged == True).count()}  # noqa: E712


@router.put("/api/superadmin/retention")
def put_retention(body: RetentionIn, request: Request, db: Session = Depends(get_db), user: models.User = Depends(require_perm("retention.manage"))):
    try:
        s = retention.save(db, body.model_dump(), user, _ip(request))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    db.commit()
    return s


@router.post("/api/superadmin/retention/run")
def run_retention(request: Request, db: Session = Depends(get_db), user: models.User = Depends(require_perm("retention.manage"))):
    r = scheduler.job_retention(db, force=True, actor=user)
    return retention.run_out(r) if r else {"skipped": True}


# =====================================================================
# Scheduled jobs (Super Admin)
# =====================================================================
@router.get("/api/superadmin/jobs")
def jobs_status(db: Session = Depends(get_db), user: models.User = Depends(require_role("superadmin"))):
    return scheduler.status(db)


@router.post("/api/superadmin/jobs/{name}/run")
def run_job(name: str, db: Session = Depends(get_db), user: models.User = Depends(require_role("superadmin"))):
    if name == "subscriptions":
        return scheduler.job_subscriptions(db, force=True) or {"skipped": True}
    if name == "retention":
        r = scheduler.job_retention(db, force=True, actor=user)
        return retention.run_out(r) if r else {"skipped": True}
    if name == "monthly_reports":
        return {"generated": scheduler.job_monthly_reports(db)}
    raise HTTPException(status_code=404, detail="Unknown job")


# =====================================================================
# 2. Dashboard summaries (widget figures)
# =====================================================================
@router.get("/api/merchants/me/dashboard")
def merchant_dashboard(db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    """Figures for the merchant's dashboard widgets. Staff get only what their permissions allow."""
    m = my_merchant(db, user)
    perms = rbac.permissions_of(db, user)
    q = db.query(models.Order).filter(models.Order.merchant_id == m.id, models.Order.archived == False)  # noqa: E712
    out = {"store_status": m.status, "permissions": sorted(perms)}
    if "orders.view" in perms or user.role == "merchant":
        by = dict(q.with_entities(models.Order.status, func.count(models.Order.id)).group_by(models.Order.status).all())
        out["orders"] = {"total": sum(by.values()), "by_status": by,
                         "archived": db.query(models.Order).filter(models.Order.merchant_id == m.id, models.Order.archived == True).count()}  # noqa: E712
    if "delivery.track" in perms:
        out["delivery_partners"] = db.query(models.Rider).filter(models.Rider.created_by_merchant_id == m.id).count()
    last = db.query(models.MonthlyReport).filter(models.MonthlyReport.scope == "merchant", models.MonthlyReport.merchant_id == m.id).order_by(models.MonthlyReport.month.desc()).first()
    if "reports.view" in perms:
        out["latest_report"] = reports.month_label(last.month) if last else ""
    if user.role == "merchant":
        out["products"] = db.query(models.Product).filter(models.Product.merchant_id == m.id).count()
        out["staff"] = db.query(models.User).filter(models.User.role == "staff", models.User.merchant_id == m.id).count()
        out["preferred"] = {"count": db.query(models.PreferredCustomer).filter(models.PreferredCustomer.merchant_id == m.id).count(),
                            "discount_pct": float(m.preferred_discount_pct or 0)}
        out["customers"] = len({r[0] for r in db.query(models.Order.customer_email).filter(models.Order.merchant_id == m.id, models.Order.customer_email != "").distinct()})
        out["points"] = ledger.summary(db, m)
        open_req = db.query(models.UnsubscribeRequest).filter_by(merchant_id=m.id, status="submitted").first()
        out["unsubscribe"] = {"pending": bool(open_req), "since": open_req.created_at if open_req else ""}
    return out


@router.get("/api/superadmin/cr-stats")
def cr_stats(db: Session = Depends(get_db), user: models.User = Depends(require_perm("reports.view"))):
    """Extra dashboard figures (each is a drill-down link in the UI)."""
    perms = rbac.permissions_of(db, user)
    out = {
        "merchants_inactive": db.query(models.Merchant).filter(models.Merchant.status == "inactive").count(),
        "orders_pending": db.query(models.Order).filter(models.Order.status == "pending", models.Order.archived == False).count(),  # noqa: E712
        "orders_new": db.query(models.Order).filter(models.Order.status == "placed", models.Order.archived == False).count(),  # noqa: E712
        "orders_archived": db.query(models.Order).filter(models.Order.archived == True).count(),  # noqa: E712
        "reports": db.query(models.MonthlyReport).filter(models.MonthlyReport.scope == "platform").count(),
    }
    if "merchants.view" in perms:
        out["unsubscribe_pending"] = db.query(models.UnsubscribeRequest).filter_by(status="submitted").count()
    if "commission.manage" in perms:
        out["commission_earned"] = ledger.rupees(int(db.query(func.coalesce(func.sum(models.CommissionTransaction.amount_paise), 0)).scalar() or 0))
        out["merchants_zero_points"] = sum(1 for m in db.query(models.Merchant).filter(models.Merchant.status == "active").all() if ledger.block_reason(db, m))
    return out
