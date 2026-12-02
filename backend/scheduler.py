"""Vaasal — scheduled background jobs (CR-11).

A daemon thread started by main.startup() wakes every VAASAL_SCHEDULER_INTERVAL seconds (default 60)
and runs whatever is due. Every job instance is claimed by inserting a JobRun row with a unique
run_key, so a job (or a one-off notification) can never run twice, even with several workers.

  job              when (IST)                                   run_key
  monthly_reports  last calendar day of the month, from 23:59   monthly_reports:YYYY-MM
                   (+ catch-up for the previous 2 months)
  retention        daily, from 02:00                            retention:YYYY-MM-DD
  subscriptions    hourly                                       subscriptions:YYYY-MM-DDTHH
                   - expires plans past their validity / order limit (services.sync_subscription)
                   - expiry reminders 7 days and 1 day before   notice:expiry:<merchant>:<expiry>:<days>
                   - zero point balance validation / notice     (MerchantPoints.zero_notified)

Disable with VAASAL_SCHEDULER=0 (e.g. when running several API workers, keep it on in one only;
the unique run keys make it safe either way).
"""
import os
import threading
import time
import traceback
from datetime import date, datetime

from sqlalchemy.exc import IntegrityError

import ledger
import models
import reports
import retention
import services
from database import SessionLocal

INTERVAL = int(os.environ.get("VAASAL_SCHEDULER_INTERVAL", "60") or 60)
ENABLED = os.environ.get("VAASAL_SCHEDULER", "1") != "0"
RETENTION_HOUR = 2
_started = False
_last_tick = {"at": None, "error": ""}


def _claim(db, job: str, key: str) -> bool:
    try:
        db.add(models.JobRun(job=job, run_key=key, started_at=services.now_str(), status="running"))
        db.commit()
        return True
    except IntegrityError:
        db.rollback()
        return False


def _finish(db, key: str, status: str, detail: str = ""):
    r = db.query(models.JobRun).filter(models.JobRun.run_key == key).first()
    if r:
        r.status, r.finished_at, r.detail = status, services.now_str(), (detail or "")[:500]
        db.commit()


def _once(db, key: str) -> bool:
    """One-off notice guard."""
    return _claim(db, "notice", key)


# ------------------------------------------------------------------ jobs
def job_monthly_reports(db, now=None, force_month: str = None, actor: str = "scheduler") -> list:
    out = []
    months = [force_month] if force_month else reports.due_months(now)
    for m in months:
        key = "monthly_reports:%s" % m + (":manual:%s" % services.now_exact() if force_month else "")
        if not _claim(db, "monthly_reports", key):
            continue
        try:
            res = reports.generate_month(db, m, actor=actor)
            db.commit()
            _finish(db, key, "ok", str(res))
            out.append(res)
        except Exception as e:
            db.rollback()
            _finish(db, key, "failed", repr(e))
            raise
    return out


def job_retention(db, now=None, force: bool = False, actor=None):
    now = now or reports.now_ist()
    if not force and now.hour < RETENTION_HOUR:
        return None
    key = "retention:%s" % now.strftime("%Y-%m-%d") + (":manual:%s" % services.now_exact() if force else "")
    if not _claim(db, "retention", key):
        return None
    try:
        r = retention.run(db, "manual" if force else "scheduler", actor)
        db.commit()
        _finish(db, key, "ok", "archived %d, purged %d" % (r.archived_count, r.purged_count))
        return r
    except Exception as e:
        db.rollback()
        _finish(db, key, "failed", repr(e))
        raise


def job_subscriptions(db, now=None, force: bool = False):
    now = now or reports.now_ist()
    key = "subscriptions:%s" % now.strftime("%Y-%m-%dT%H") + (":manual:%s" % services.now_exact() if force else "")
    if not _claim(db, "subscriptions", key):
        return None
    try:
        expired, reminders, zero = 0, 0, 0
        today = date.today()
        for m in db.query(models.Merchant).all():
            if services.sync_subscription(db, m):
                expired += 1
            exp = services.parse_date(m.plan_expiry)
            if m.status in ("active", "trial") and exp:
                left = (exp - today).days
                for days in (7, 1):
                    if left == days and _once(db, "notice:expiry:%s:%s:%d" % (m.id, m.plan_expiry, days)):
                        services.notify_merchant_users(db, m.id, "Subscription expiring soon",
                                                       "Your subscription ends on %s (%d day%s left). Renew to keep receiving orders." % (
                                                           m.plan_expiry, days, "" if days == 1 else "s"))
                        reminders += 1
            w = db.query(models.MerchantPoints).get(m.id)
            if w and m.status == "active" and w.balance_paise <= 0 and not w.zero_notified and ledger.is_paid_plan(db, m):
                ledger._maybe_zero_notice(db, m, w)
                zero += 1
        db.commit()
        _finish(db, key, "ok", "expired %d, reminders %d, zero-balance notices %d" % (expired, reminders, zero))
        return {"expired": expired, "reminders": reminders, "zero_balance": zero}
    except Exception as e:
        db.rollback()
        _finish(db, key, "failed", repr(e))
        raise


JOBS = {"monthly_reports": job_monthly_reports, "retention": job_retention, "subscriptions": job_subscriptions}


def tick(now=None):
    db = SessionLocal()
    try:
        job_monthly_reports(db, now)
        job_retention(db, now)
        job_subscriptions(db, now)
        _last_tick["at"], _last_tick["error"] = services.now_str(), ""
    except Exception as e:
        _last_tick["error"] = repr(e)
        traceback.print_exc()
    finally:
        db.close()


def _loop():
    time.sleep(5)                       # let start-up finish first
    while True:
        tick()
        time.sleep(INTERVAL)


def start():
    global _started
    if _started or not ENABLED:
        return
    _started = True
    threading.Thread(target=_loop, name="vaasal-scheduler", daemon=True).start()
    print("[scheduler] started (every %ds)" % INTERVAL)


def status(db) -> dict:
    now = reports.now_ist()
    m = reports.month_of(now)
    runs = db.query(models.JobRun).filter(models.JobRun.job != "notice").order_by(models.JobRun.id.desc()).limit(30).all()
    return {
        "enabled": ENABLED and _started, "interval_seconds": INTERVAL, "timezone": reports.TZ_NAME,
        "now": now.strftime("%Y-%m-%d %H:%M:%S"), "last_tick": _last_tick["at"], "last_error": _last_tick["error"],
        "schedule": [
            {"job": "monthly_reports", "when": "Last day of each month at 23:59 IST",
             "next": reports.generation_time(m).strftime("%Y-%m-%d %H:%M") if now < reports.generation_time(m)
             else reports.generation_time(_next_month(m)).strftime("%Y-%m-%d %H:%M")},
            {"job": "retention", "when": "Daily from 02:00 IST"},
            {"job": "subscriptions", "when": "Hourly (expiry, reminders, zero-balance check)"},
        ],
        "runs": [{"job": r.job, "key": r.run_key, "status": r.status, "started_at": r.started_at,
                  "finished_at": r.finished_at, "detail": r.detail} for r in runs],
    }


def _next_month(m: str) -> str:
    y, mo = int(m[:4]), int(m[5:7])
    y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
    return "%04d-%02d" % (y, mo)
