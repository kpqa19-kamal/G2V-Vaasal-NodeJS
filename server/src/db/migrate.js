"use strict";
/* Vaasal — database migrations (idempotent, run on every start and by `npm run migrate`).
     1. db/schema.sql   all tables (CREATE TABLE IF NOT EXISTS), generated from the Python models
     2. extra objects   ledger_guard + append-only triggers on point_ledger / commission_transactions
     3. columns added to models later are added here with ensureColumn()
   Triggers need the TRIGGER privilege; on hosts without it the app still never edits the ledger
   (a warning is printed). */
const fs = require("fs");
const path = require("path");
const { db, close } = require("./index");

const SCHEMA = path.join(__dirname, "..", "..", "db", "schema.sql");

const EXTRA = [
  "CREATE TABLE IF NOT EXISTS ledger_guard (id INT NOT NULL PRIMARY KEY, allow_purge INT NOT NULL DEFAULT 0) ENGINE=InnoDB",
  "INSERT IGNORE INTO ledger_guard (id, allow_purge) VALUES (1, 0)",
  "CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(191) NOT NULL PRIMARY KEY, applied_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB",
];
const TRIGGERS = {
  trg_point_ledger_no_update: "CREATE TRIGGER trg_point_ledger_no_update BEFORE UPDATE ON point_ledger FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'point_ledger is append-only'",
  trg_point_ledger_no_delete: "CREATE TRIGGER trg_point_ledger_no_delete BEFORE DELETE ON point_ledger FOR EACH ROW BEGIN IF (SELECT allow_purge FROM ledger_guard WHERE id = 1) = 0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'point_ledger is append-only'; END IF; END",
  trg_commission_tx_no_update: "CREATE TRIGGER trg_commission_tx_no_update BEFORE UPDATE ON commission_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission_transactions is append-only'",
  trg_commission_tx_no_delete: "CREATE TRIGGER trg_commission_tx_no_delete BEFORE DELETE ON commission_transactions FOR EACH ROW BEGIN IF (SELECT allow_purge FROM ledger_guard WHERE id = 1) = 0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission_transactions is append-only'; END IF; END",
};

function statements(sql) {
  return sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean);
}

async function ensureColumn(table, col, ddl) {
  const n = await db.val("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?", [table, col]);
  if (!n) await db.query("ALTER TABLE `" + table + "` ADD COLUMN `" + col + "` " + ddl);
}

async function migrate({ quiet } = {}) {
  for (const s of statements(fs.readFileSync(SCHEMA, "utf8"))) await db.query(s);
  for (const s of EXTRA) await db.query(s);
  const have = new Set((await db.query("SELECT TRIGGER_NAME AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()")).map((r) => r.n));
  let warned = false;
  for (const [name, sql] of Object.entries(TRIGGERS)) {
    if (have.has(name)) continue;
    try { await db.query(sql); } catch (e) {
      if (!warned) console.warn("[migrate] could not create ledger triggers (%s). The app never edits the ledger, but ask your host for the TRIGGER privilege.", e.code || e.message);
      warned = true;
    }
  }
  // future column additions go here, e.g. await ensureColumn("merchants", "new_col", "VARCHAR(255) NULL");
  if (!quiet) console.log("[migrate] schema up to date");
}

module.exports = { migrate, ensureColumn };

if (require.main === module) {
  migrate().then(() => close()).catch((e) => { console.error(e); process.exit(1); });
}
