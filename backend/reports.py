"""Vaasal — consolidated monthly sales reports (CR-11).

Reporting month and timezone
  * The reporting timezone is Asia/Kolkata (IST). Order timestamps (orders.placed_at) are written in
    server local time, which is IST on the Vaasal server; a month is "YYYY-MM" of placed_at.
  * An order belongs to the month it was PLACED in. Its status, amounts and commission are read at the
    time the report is generated (a month-end snapshot).
  * Automatic generation: at 23:59 IST on the last calendar day of the month (scheduler.py). If the
    server was down at that moment, the missing month is generated on the next start (catch-up).
  * report_key (scope:merchant:month) is unique, so a month can never be generated twice; the Super
    Admin may explicitly regenerate, which overwrites the snapshot and increases its version (audited).
"""
import calendar
import csv
import io
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

import ledger
import models
import services

try:
    from zoneinfo import ZoneInfo
    TZ = ZoneInfo("Asia/Kolkata")
except Exception:                     # pragma: no cover - fall back to a fixed +05:30 offset
    TZ = timezone(timedelta(hours=5, minutes=30))
TZ_NAME = "Asia/Kolkata"
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
GEN_HOUR, GEN_MINUTE = 23, 59


def now_ist() -> datetime:
    return datetime.now(TZ)


def valid_month(m: str) -> bool:
    return bool(m and MONTH_RE.match(m))


def month_of(dt: datetime) -> str:
    return dt.strftime("%Y-%m")


def prev_month(m: str) -> str:
    y, mo = int(m[:4]), int(m[5:7])
    y, mo = (y - 1, 12) if mo == 1 else (y, mo - 1)
    return "%04d-%02d" % (y, mo)


def generation_time(m: str) -> datetime:
    """When the month's report is due: 23:59 IST on its last calendar day."""
    y, mo = int(m[:4]), int(m[5:7])
    last = calendar.monthrange(y, mo)[1]
    return datetime(y, mo, last, GEN_HOUR, GEN_MINUTE, tzinfo=TZ)


def due_months(now: Optional[datetime] = None, lookback: int = 2) -> list:
    """Months whose report should exist by `now` (current month on its last day after 23:59,
    plus the previous `lookback` months for catch-up)."""
    now = now or now_ist()
    out, m = [], month_of(now)
    for _ in range(lookback + 1):
        if now >= generation_time(m):
            out.append(m)
        m = prev_month(m)
    return sorted(out)


def _key(scope: str, merchant_id: Optional[str], month: str) -> str:
    return "%s:%s:%s" % (scope, merchant_id or "-", month)


# ------------------------------------------------------------------ metrics
def _orders(db: Session, month: str, merchant_id: Optional[str] = None):
    q = db.query(models.Order).filter(models.Order.placed_at.like(month + "%"))      # includes archived orders
    if merchant_id:
        q = q.filter(models.Order.merchant_id == merchant_id)
    return q.all()


def _commission_by_order(db: Session, order_ids):
    out = {}
    if not order_ids:
        return out
    ids = list(order_ids)
    for i in range(0, len(ids), 500):
        for t in db.query(models.CommissionTransaction).filter(models.CommissionTransaction.order_id.in_(ids[i:i + 500])):
            a = out.setdefault(t.order_id, [0, 0])
            a[0] += t.amount_paise
            a[1] += t.deducted_paise
    return out


def _sum_orders(orders, comm) -> dict:
    done = [o for o in orders if o.status == "delivered"]
    canc = [o for o in orders if o.status == "cancelled"]
    gross = sum(ledger.to_paise(o.total) for o in done)
    commission = sum(comm.get(o.id, [0, 0])[0] for o in done)
    deducted = sum(comm.get(o.id, [0, 0])[1] for o in done)
    return {
        "orders_total": len(orders), "orders_completed": len(done), "orders_cancelled": len(canc),
        "orders_in_progress": len(orders) - len(done) - len(canc),
        "gross_sales": ledger.rupees(gross),
        "item_sales": ledger.rupees(sum(ledger.to_paise(o.subtotal) for o in done)),
        "discounts": ledger.rupees(sum(ledger.to_paise((o.discount or 0) + (o.preferred_discount or 0)) for o in done)),
        "preferred_discounts": ledger.rupees(sum(ledger.to_paise(o.preferred_discount or 0) for o in done)),
        "gst": ledger.rupees(sum(ledger.to_paise(o.tax or 0) for o in done)),
        "delivery_charges": ledger.rupees(sum(ledger.to_paise(o.delivery or 0) for o in done)),
        "convenience_fees": ledger.rupees(sum(ledger.to_paise(o.convenience_fee or 0) for o in done)),
        "eligible_sales": ledger.rupees(sum(ledger.eligible_paise(o) for o in done)),
        "commission": ledger.rupees(commission),
        "commission_points_deducted": ledger.rupees(deducted),
        "net_sales": ledger.rupees(gross - commission),
        "cancelled_value": ledger.rupees(sum(ledger.to_paise(o.total) for o in canc)),
        "average_order_value": ledger.rupees(gross // len(done)) if done else 0.0,
    }


def merchant_report(db: Session, merchant_id: str, month: str) -> dict:
    m = db.query(models.Merchant).get(merchant_id)
    orders = _orders(db, month, merchant_id)
    comm = _commission_by_order(db, [o.id for o in orders])
    data = _sum_orders(orders, comm)
    days = {}
    for o in orders:
        if o.status == "delivered":
            k = (o.placed_at or "")[:10]
            days.setdefault(k, [0, 0])
            days[k][0] += 1
            days[k][1] += ledger.to_paise(o.total)
    data.update({
        "scope": "merchant", "month": month, "timezone": TZ_NAME,
        "merchant": {"id": merchant_id, "name": m.name if m else merchant_id, "short_code": m.short_code if m else ""},
        "daily": [{"date": k, "completed": v[0], "sales": ledger.rupees(v[1])} for k, v in sorted(days.items())],
    })
    return data


def platform_report(db: Session, month: str) -> dict:
    orders = _orders(db, month)
    comm = _commission_by_order(db, [o.id for o in orders])
    data = _sum_orders(orders, comm)
    by_m = {}
    for o in orders:
        by_m.setdefault(o.merchant_id, []).append(o)
    names = {m.id: m for m in db.query(models.Merchant).all()}
    rows = []
    for mid, lst in by_m.items():
        r = _sum_orders(lst, comm)
        m = names.get(mid)
        rows.append({"merchant_id": mid, "name": m.name if m else "(removed store)", "status": m.status if m else "",
                     "orders_total": r["orders_total"], "orders_completed": r["orders_completed"],
                     "orders_cancelled": r["orders_cancelled"], "gross_sales": r["gross_sales"],
                     "commission": r["commission"], "net_sales": r["net_sales"]})
    rows.sort(key=lambda r: -r["gross_sales"])
    paid = db.query(models.SubscriptionPayment).filter(models.SubscriptionPayment.status == "paid",
                                                       models.SubscriptionPayment.paid_at.like(month + "%")).all()
    credits = db.query(func.coalesce(func.sum(models.PointLedger.points_paise), 0)).filter(
        models.PointLedger.points_paise > 0, models.PointLedger.kind.in_(["subscription_credit", "opening_balance", "adjustment"]),
        models.PointLedger.created_at.like(month + "%")).scalar() or 0
    data.update({
        "scope": "platform", "month": month, "timezone": TZ_NAME,
        "active_merchants": len(rows),
        "merchants": rows,
        "subscriptions": {
            "payments": len(paid),
            "base_amount": ledger.rupees(sum(ledger.to_paise(p.base_amount if p.base_amount is not None else p.amount) for p in paid)),
            "gst": ledger.rupees(sum(ledger.to_paise(p.gst_amount or 0) for p in paid)),
            "collected": ledger.rupees(sum(ledger.to_paise(p.final_amount if p.final_amount is not None else p.amount) for p in paid)),
        },
        "points_allocated": ledger.rupees(int(credits)),
        "commission_earned": data["commission"],
        "new_merchants": db.query(models.Merchant).filter(models.Merchant.joined.like(month + "%")).count(),
        "new_customers": db.query(models.User).filter(models.User.role == "customer",
                                                      func.strftime("%Y-%m", models.User.created_at) == month).count(),
    })
    return data


# ------------------------------------------------------------------ snapshots
def _store(db: Session, scope: str, merchant_id: Optional[str], month: str, data: dict, actor: str, force: bool):
    key = _key(scope, merchant_id, month)
    row = db.query(models.MonthlyReport).filter(models.MonthlyReport.report_key == key).first()
    if row and not force:
        return row, False
    stamp = now_ist().strftime("%Y-%m-%d %H:%M:%S")
    if row:
        row.data, row.version, row.generated_at, row.generated_by = data, (row.version or 1) + 1, stamp, actor
    else:
        row = models.MonthlyReport(report_key=key, scope=scope, merchant_id=merchant_id, month=month, timezone=TZ_NAME,
                                   data=data, version=1, generated_at=stamp, generated_by=actor)
        db.add(row)
    db.flush()
    return row, True


def generate_month(db: Session, month: str, actor: str = "scheduler", force: bool = False) -> dict:
    """Generate (or, with force, regenerate) the platform report and one report per merchant."""
    created, regenerated = 0, 0
    _, new = _store(db, "platform", None, month, platform_report(db, month), actor, force)
    created += 1 if new else 0
    mids = {r[0] for r in db.query(models.Order.merchant_id).filter(models.Order.placed_at.like(month + "%")).distinct()}
    mids |= {m.id for m in db.query(models.Merchant).all()}
    fresh = []
    for mid in sorted(x for x in mids if x):
        if not db.query(models.Merchant).get(mid):
            continue
        row, new = _store(db, "merchant", mid, month, merchant_report(db, mid, month), actor, force)
        if new:
            fresh.append(mid)
    if force:
        regenerated = len(fresh)
    else:
        created += len(fresh)
    # notify (once per generated report)
    for mid in fresh:
        services.notify_merchant_users(db, mid, "Monthly report available",
                                       "Your sales report for %s is ready under Reports." % month_label(month))
    if created or regenerated:
        for a in db.query(models.User).filter(models.User.role == "superadmin", models.User.status == "active"):
            services.notify(db, a.id, "Monthly report available", "The consolidated sales report for %s is ready under Reports." % month_label(month))
    return {"month": month, "created": created, "regenerated": regenerated}


def month_label(m: str) -> str:
    try:
        return datetime(int(m[:4]), int(m[5:7]), 1).strftime("%B %Y")
    except Exception:
        return m


def report_out(r: models.MonthlyReport, with_data: bool = True) -> dict:
    d = {"id": r.id, "scope": r.scope, "merchant_id": r.merchant_id, "month": r.month, "month_label": month_label(r.month),
         "timezone": r.timezone, "version": r.version, "generated_at": r.generated_at, "generated_by": r.generated_by}
    if with_data:
        d["data"] = r.data
    else:
        x = r.data or {}
        d["summary"] = {k: x.get(k) for k in ("orders_total", "orders_completed", "orders_cancelled", "gross_sales", "commission", "net_sales")}
        if r.scope == "merchant":
            d["merchant_name"] = (x.get("merchant") or {}).get("name", "")
    return d


# ------------------------------------------------------------------ downloads
SUMMARY_FIELDS = [
    ("orders_total", "Orders placed"), ("orders_completed", "Completed orders"), ("orders_cancelled", "Cancelled orders"),
    ("orders_in_progress", "Orders in progress"), ("gross_sales", "Total sales (completed, Rs)"),
    ("item_sales", "Item sales (Rs)"), ("discounts", "Discounts (Rs)"), ("preferred_discounts", "Preferred customer discounts (Rs)"),
    ("gst", "GST (Rs)"), ("delivery_charges", "Delivery charges (Rs)"), ("convenience_fees", "Convenience fees (Rs)"),
    ("eligible_sales", "Commission-eligible sales (Rs)"), ("commission", "Commission (Rs)"),
    ("commission_points_deducted", "Commission points deducted"), ("net_sales", "Net sales after commission (Rs)"),
    ("cancelled_value", "Cancelled order value (Rs)"), ("average_order_value", "Average order value (Rs)"),
]


def to_csv(r: models.MonthlyReport) -> str:
    d = r.data or {}
    buf = io.StringIO()
    w = csv.writer(buf)
    title = "Vaasal monthly sales report" if r.scope == "platform" else "Monthly sales report: %s" % (d.get("merchant") or {}).get("name", "")
    w.writerow([title])
    w.writerow(["Month", month_label(r.month), "Timezone", r.timezone, "Generated", r.generated_at, "Version", r.version])
    w.writerow([])
    w.writerow(["Metric", "Value"])
    for k, label in SUMMARY_FIELDS:
        w.writerow([label, d.get(k, "")])
    if r.scope == "platform":
        s = d.get("subscriptions") or {}
        w.writerow(["Subscription payments", s.get("payments", 0)])
        w.writerow(["Subscription revenue excl. GST (Rs)", s.get("base_amount", 0)])
        w.writerow(["Subscription GST (Rs)", s.get("gst", 0)])
        w.writerow(["Points allocated", d.get("points_allocated", 0)])
        w.writerow(["New merchants", d.get("new_merchants", 0)])
        w.writerow(["New customers", d.get("new_customers", 0)])
        w.writerow([])
        w.writerow(["Merchant", "Orders", "Completed", "Cancelled", "Sales (Rs)", "Commission (Rs)", "Net (Rs)"])
        for m in d.get("merchants", []):
            w.writerow([m["name"], m["orders_total"], m["orders_completed"], m["orders_cancelled"], m["gross_sales"], m["commission"], m["net_sales"]])
    else:
        w.writerow([])
        w.writerow(["Date", "Completed orders", "Sales (Rs)"])
        for x in d.get("daily", []):
            w.writerow([x["date"], x["completed"], x["sales"]])
    return buf.getvalue()


def to_pdf(r: models.MonthlyReport) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.pdfgen import canvas
    d = r.data or {}
    buf = io.BytesIO()
    W, H = A4
    c = canvas.Canvas(buf, pagesize=A4)
    green = colors.HexColor("#145a32")
    L, R = 18 * mm, W - 18 * mm

    def header():
        c.setFillColor(green)
        c.rect(0, H - 8 * mm, W, 8 * mm, stroke=0, fill=1)
        c.setFillColor(colors.black)
        c.setFont("Helvetica-Bold", 16)
        name = "Vaasal - consolidated sales report" if r.scope == "platform" else "Sales report - %s" % (d.get("merchant") or {}).get("name", "")
        c.drawString(L, H - 20 * mm, name[:70])
        c.setFont("Helvetica", 9)
        c.drawString(L, H - 26 * mm, "%s  |  timezone %s  |  generated %s  |  version %s" % (month_label(r.month), r.timezone, r.generated_at, r.version))
        return H - 36 * mm

    y = header()
    c.setFont("Helvetica-Bold", 10)
    c.drawString(L, y, "Summary")
    y -= 6 * mm
    c.setFont("Helvetica", 9.5)
    rows = [(label, d.get(k, "")) for k, label in SUMMARY_FIELDS]
    if r.scope == "platform":
        s = d.get("subscriptions") or {}
        rows += [("Subscription payments", s.get("payments", 0)), ("Subscription revenue excl. GST (Rs)", s.get("base_amount", 0)),
                 ("Points allocated", d.get("points_allocated", 0)), ("New merchants", d.get("new_merchants", 0)),
                 ("New customers", d.get("new_customers", 0))]
    for label, v in rows:
        c.drawString(L, y, str(label))
        c.drawRightString(R, y, str(v))
        y -= 5.2 * mm
    y -= 4 * mm
    if r.scope == "platform" and d.get("merchants"):
        c.setFont("Helvetica-Bold", 10)
        c.drawString(L, y, "Merchant-wise sales")
        y -= 6 * mm
        cols = [L, L + 70 * mm, L + 88 * mm, L + 106 * mm, L + 128 * mm, R]
        c.setFont("Helvetica-Bold", 8.5)
        for x, t in zip(cols[:5], ["Merchant", "Orders", "Done", "Sales", "Commission"]):
            c.drawString(x, y, t)
        c.drawRightString(R, y, "Net")
        y -= 5 * mm
        c.setFont("Helvetica", 8.5)
        for m in d["merchants"]:
            if y < 20 * mm:
                c.showPage()
                y = header()
                c.setFont("Helvetica", 8.5)
            c.drawString(cols[0], y, str(m["name"])[:40])
            c.drawString(cols[1], y, str(m["orders_total"]))
            c.drawString(cols[2], y, str(m["orders_completed"]))
            c.drawString(cols[3], y, str(m["gross_sales"]))
            c.drawString(cols[4], y, str(m["commission"]))
            c.drawRightString(R, y, str(m["net_sales"]))
            y -= 4.8 * mm
    c.setFont("Helvetica", 7.5)
    c.setFillColor(colors.grey)
    c.drawString(L, 12 * mm, "Orders are counted in the month they were placed. Commission is charged on completed orders. 1 point = Rs 1.00.")
    c.showPage()
    c.save()
    return buf.getvalue()
