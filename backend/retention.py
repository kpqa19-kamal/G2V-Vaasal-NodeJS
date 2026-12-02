"""Vaasal — order archival and data retention (CR-11).

Policy (Super Admin -> Data retention)
  * archive: closed orders (Completed / Cancelled) placed more than N months ago are moved out of the
    active order listings (orders.archived = 1). They stay in the database, in the Archived Orders
    section and in every report. Open orders are never archived.
  * permanent deletion (OFF by default; enabling it needs the typed confirmation "DELETE"):
    archived orders older than M months (M > N) have their DETAILS deleted: item lines, delivery
    address, landmark, phone numbers and the customer's name / e-mail, plus their notifications.
    Kept for legal, accounting and audit purposes: the order row with its number, dates, status and
    every amount (subtotal, discounts, GST, delivery, fees, total, payment method / reference),
    commission transactions, the points ledger, subscription records and the status audit history.
  * every run is recorded in retention_runs and the audit log.
"""
from datetime import date
from typing import Optional

from sqlalchemy.orm import Session

import models
import rbac
import services

KEYS = {"archive_enabled": "retention_archive_enabled", "archive_after_months": "retention_archive_months",
        "delete_enabled": "retention_delete_enabled", "delete_after_months": "retention_delete_months"}
CLOSED = ("delivered", "cancelled")
CONFIRM_TEXT = "DELETE"


def _get(db, key, default=""):
    row = db.query(models.PlatformSetting).get(key)
    return row.value if row and row.value is not None else default


def _set(db, key, value, actor):
    row = db.query(models.PlatformSetting).get(key)
    if not row:
        row = models.PlatformSetting(key=key)
        db.add(row)
    row.value, row.updated_at, row.updated_by = str(value), services.now_str(), actor


def settings(db: Session) -> dict:
    return {
        "archive_enabled": _get(db, KEYS["archive_enabled"], "1") == "1",
        "archive_after_months": int(_get(db, KEYS["archive_after_months"], "12") or 12),
        "delete_enabled": _get(db, KEYS["delete_enabled"], "0") == "1",
        "delete_after_months": int(_get(db, KEYS["delete_after_months"], "36") or 36),
        "confirm_text": CONFIRM_TEXT,
    }


def save(db: Session, data: dict, actor: models.User, ip: str = "") -> dict:
    cur = settings(db)
    new = dict(cur)
    for k in ("archive_enabled", "delete_enabled"):
        if k in data and data[k] is not None:
            new[k] = bool(data[k])
    for k in ("archive_after_months", "delete_after_months"):
        if k in data and data[k] is not None:
            try:
                v = int(data[k])
            except (TypeError, ValueError):
                raise ValueError("Months must be a whole number")
            if not 1 <= v <= 240:
                raise ValueError("Months must be between 1 and 240")
            new[k] = v
    if new["delete_enabled"]:
        if new["delete_after_months"] <= new["archive_after_months"]:
            raise ValueError("Permanent deletion must come after archival (more months than the archive period)")
        if not cur["delete_enabled"] and (data.get("confirm_text") or "").strip() != CONFIRM_TEXT:
            raise ValueError('Type %s to confirm that order details will be permanently deleted' % CONFIRM_TEXT)
    for k, key in KEYS.items():
        _set(db, key, ("1" if new[k] else "0") if isinstance(new[k], bool) else new[k], actor.email)
    changed = {k: [cur[k], new[k]] for k in KEYS if cur[k] != new[k]}
    if changed:
        rbac.audit(db, actor, "retention.settings", "settings", "retention", changed, ip)
    return settings(db)


def months_ago(today: date, months: int) -> str:
    y, m = today.year, today.month - months
    while m <= 0:
        m += 12
        y -= 1
    import calendar
    d = min(today.day, calendar.monthrange(y, m)[1])
    return date(y, m, d).isoformat()


def run(db: Session, trigger: str = "scheduler", actor: Optional[models.User] = None, today: Optional[date] = None) -> models.RetentionRun:
    s = settings(db)
    today = today or date.today()
    archived_ids, purged_ids = [], []
    if s["archive_enabled"]:
        cut = months_ago(today, s["archive_after_months"])
        for o in db.query(models.Order).filter(models.Order.archived == False, models.Order.status.in_(CLOSED),  # noqa: E712
                                               models.Order.placed_at < cut).all():
            o.archived, o.archived_at = True, services.now_str()
            archived_ids.append(o.id)
    if s["delete_enabled"]:
        cut = months_ago(today, s["delete_after_months"])
        for o in db.query(models.Order).filter(models.Order.purged == False, models.Order.status.in_(CLOSED),  # noqa: E712
                                               models.Order.placed_at < cut).all():
            if not o.archived:
                o.archived, o.archived_at = True, services.now_str()
            o.lines = []
            o.address, o.landmark, o.phone, o.customer_phone = "", "", "", ""
            o.customer, o.customer_email = "Deleted (retention)", ""
            o.purged = True
            db.query(models.Notification).filter(models.Notification.order_id == o.id).delete()
            purged_ids.append(o.id)
    r = models.RetentionRun(run_at=services.now_str(), trigger=trigger, archive_after_months=s["archive_after_months"] if s["archive_enabled"] else None,
                            delete_enabled=s["delete_enabled"], delete_after_months=s["delete_after_months"] if s["delete_enabled"] else None,
                            archived_count=len(archived_ids), purged_count=len(purged_ids),
                            details={"archived": archived_ids[:500], "purged": purged_ids[:500]},
                            by_user=actor.email if actor else "scheduler")
    db.add(r)
    if archived_ids:
        rbac.audit(db, actor, "orders.archive", "order", "", {"count": len(archived_ids), "orders": archived_ids[:50], "trigger": trigger})
    if purged_ids:
        rbac.audit(db, actor, "orders.purge", "order", "", {"count": len(purged_ids), "orders": purged_ids[:50], "trigger": trigger,
                                                            "kept": "amounts, status, dates, commission, ledger, audit history"})
    db.flush()
    return r


def run_out(r: models.RetentionRun) -> dict:
    return {"id": r.id, "run_at": r.run_at, "trigger": r.trigger, "archive_after_months": r.archive_after_months,
            "delete_enabled": r.delete_enabled, "delete_after_months": r.delete_after_months,
            "archived_count": r.archived_count, "purged_count": r.purged_count, "by": r.by_user}
