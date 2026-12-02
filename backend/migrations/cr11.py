"""CR-11 database migration (idempotent; runs on every start-up after migrate.upgrade_schema()).

Schema changes (columns/tables are created by migrate.upgrade_schema from models.py):
  ALTER TABLE users     ADD COLUMN perm_override BOOLEAN DEFAULT 0
  ALTER TABLE merchants ADD COLUMN preferred_discount_pct FLOAT DEFAULT 0.0
  ALTER TABLE merchants ADD COLUMN commission_override_pct FLOAT
  ALTER TABLE plans     ADD COLUMN commission_pct FLOAT
  ALTER TABLE orders    ADD COLUMN preferred_pct FLOAT DEFAULT 0.0
  ALTER TABLE orders    ADD COLUMN preferred_discount INTEGER DEFAULT 0
  ALTER TABLE orders    ADD COLUMN commission_pct FLOAT
  ALTER TABLE orders    ADD COLUMN archived BOOLEAN DEFAULT 0
  ALTER TABLE orders    ADD COLUMN archived_at VARCHAR DEFAULT ''
  ALTER TABLE orders    ADD COLUMN purged BOOLEAN DEFAULT 0
  CREATE TABLE preferred_customers, unsubscribe_requests, commission_rate_changes, commission_transactions,
               merchant_points, point_ledger, monthly_reports, retention_runs, job_runs   (see models.py)

This module adds what create_all can't:
  * append-only guard on point_ledger (triggers) + ledger_guard table (purge switch used ONLY by the
    test-data cleanup script; normal code paths never touch it)
  * indexes for the archived-order listings
  * default commission % per plan (Trial 2.00, Starter 1.00, Growth 0.75, Enterprise 0.50)
  * opening point balances for merchants already on a paid plan, so the zero-balance rule
    does not block existing stores on deployment
  * default retention settings (archive after 12 months, permanent deletion OFF)

Rollback: see migrations/cr11_rollback.sql
"""
from sqlalchemy import text

import ledger
import models
import services

STEPS_SQL = [
    "CREATE TABLE IF NOT EXISTS ledger_guard (id INTEGER PRIMARY KEY CHECK (id = 1), allow_purge INTEGER NOT NULL DEFAULT 0)",
    "INSERT OR IGNORE INTO ledger_guard (id, allow_purge) VALUES (1, 0)",
    """CREATE TRIGGER IF NOT EXISTS trg_point_ledger_no_update BEFORE UPDATE ON point_ledger
       BEGIN SELECT RAISE(ABORT, 'point_ledger is append-only'); END""",
    """CREATE TRIGGER IF NOT EXISTS trg_point_ledger_no_delete BEFORE DELETE ON point_ledger
       WHEN (SELECT allow_purge FROM ledger_guard WHERE id = 1) = 0
       BEGIN SELECT RAISE(ABORT, 'point_ledger is append-only'); END""",
    """CREATE TRIGGER IF NOT EXISTS trg_commission_tx_no_update BEFORE UPDATE ON commission_transactions
       BEGIN SELECT RAISE(ABORT, 'commission_transactions is append-only'); END""",
    """CREATE TRIGGER IF NOT EXISTS trg_commission_tx_no_delete BEFORE DELETE ON commission_transactions
       WHEN (SELECT allow_purge FROM ledger_guard WHERE id = 1) = 0
       BEGIN SELECT RAISE(ABORT, 'commission_transactions is append-only'); END""",
    "CREATE INDEX IF NOT EXISTS ix_orders_archived_placed ON orders(archived, placed_at)",
    "CREATE INDEX IF NOT EXISTS ix_orders_merchant_archived ON orders(merchant_id, archived)",
    "CREATE INDEX IF NOT EXISTS ix_orders_customer_email ON orders(customer_email)",
    "UPDATE orders SET archived = 0 WHERE archived IS NULL",
    "UPDATE orders SET purged = 0 WHERE purged IS NULL",
    "UPDATE orders SET preferred_discount = 0 WHERE preferred_discount IS NULL",
    "UPDATE merchants SET preferred_discount_pct = 0 WHERE preferred_discount_pct IS NULL",
    "UPDATE users SET perm_override = 0 WHERE perm_override IS NULL",
    # data fix: permission rows of deleted users (SQLite may reuse their id for a new account)
    "DELETE FROM user_permissions WHERE user_id NOT IN (SELECT id FROM users)",
]

NEW_MERCHANT_PERMS = ["preferred.manage", "points.view", "store.unsubscribe"]
RETENTION_DEFAULTS = {"retention_archive_enabled": "1", "retention_archive_months": "12",
                      "retention_delete_enabled": "0", "retention_delete_months": "36"}


def apply(engine, SessionLocal) -> dict:
    report = {"plans": 0, "opening_balances": 0}
    with engine.begin() as conn:
        for sql in STEPS_SQL:
            conn.execute(text(sql))
    db = SessionLocal()
    try:
        for p in db.query(models.Plan).all():
            if p.commission_pct is None:
                p.commission_pct = float(ledger.default_rate_for(p))
                report["plans"] += 1
        # new merchant permissions for stores whose role permissions were customised (rows exist)
        if db.query(models.RolePermission).filter(models.RolePermission.role == "merchant").count():
            have = {r.permission for r in db.query(models.RolePermission).filter(models.RolePermission.role == "merchant")}
            for perm in NEW_MERCHANT_PERMS:
                if perm not in have:
                    db.add(models.RolePermission(role="merchant", permission=perm))
                    report.setdefault("merchant_perms", []).append(perm)
        for k, v in RETENTION_DEFAULTS.items():
            if not db.query(models.PlatformSetting).get(k):
                db.add(models.PlatformSetting(key=k, value=v))
        db.flush()
        for m in db.query(models.Merchant).all():
            ledger.wallet(db, m.id)
            if m.status != "active" or not ledger.is_paid_plan(db, m):
                continue
            key = "opening:%s" % m.id
            if db.query(models.PointLedger.id).filter(models.PointLedger.idem_key == key).first():
                continue
            if db.query(models.PointLedger.id).filter(models.PointLedger.merchant_id == m.id).first():
                continue              # already has points history
            pay = (db.query(models.SubscriptionPayment)
                   .filter(models.SubscriptionPayment.merchant_id == m.id, models.SubscriptionPayment.status == "paid")
                   .order_by(models.SubscriptionPayment.paid_at.desc()).first())
            plan = db.query(models.Plan).get(m.plan_id)
            if pay and pay.end_date and pay.end_date >= services.today_str():
                value, ref_type, ref_id = (pay.base_amount if pay.base_amount is not None else pay.amount), "subscription_payment", pay.id
            else:
                value, ref_type, ref_id = (plan.monthly_base or plan.price or 0), "plan_assignment", m.plan_id
            pts = ledger.to_paise(value)
            if pts > 0:
                ledger.credit_subscription(db, m, pts, ref_type, ref_id, key,
                                           "Opening balance for the current %s subscription (CR-11 go-live)" % (plan.name if plan else ""),
                                           "migration", kind="opening_balance")
                report["opening_balances"] += 1
        db.commit()
    finally:
        db.close()
    return report
