-- CR-11 rollback (run with the server STOPPED, after taking a backup):
--   sqlite3 backend/vaasal.db < backend/migrations/cr11_rollback.sql
-- Then restore the pre-CR-11 code. Columns added to existing tables are harmless to the old code and
-- are left in place (SQLite only drops columns on 3.35+; drop them manually if required).
-- Preferred-customer discounts and commission values already stored on orders stay in the orders table.

DROP TRIGGER IF EXISTS trg_point_ledger_no_update;
DROP TRIGGER IF EXISTS trg_point_ledger_no_delete;
DROP TRIGGER IF EXISTS trg_commission_tx_no_update;
DROP TRIGGER IF EXISTS trg_commission_tx_no_delete;
DROP INDEX IF EXISTS ix_orders_archived_placed;
DROP INDEX IF EXISTS ix_orders_merchant_archived;
DROP INDEX IF EXISTS ix_orders_customer_email;

-- Archived orders must reappear in the old (archive-unaware) listings:
UPDATE orders SET archived = 0;

-- Merchants made "inactive" by an unsubscribe request are unknown to the old code; put them back to expired:
UPDATE merchants SET status = 'expired' WHERE status = 'inactive';

DROP TABLE IF EXISTS ledger_guard;
DROP TABLE IF EXISTS point_ledger;
DROP TABLE IF EXISTS merchant_points;
DROP TABLE IF EXISTS commission_transactions;
DROP TABLE IF EXISTS commission_rate_changes;
DROP TABLE IF EXISTS preferred_customers;
DROP TABLE IF EXISTS unsubscribe_requests;
DROP TABLE IF EXISTS monthly_reports;
DROP TABLE IF EXISTS retention_runs;
DROP TABLE IF EXISTS job_runs;
DELETE FROM platform_settings WHERE key LIKE 'retention_%';
