"use strict";
/* Copy all data from the Python app's SQLite database into MySQL / MariaDB.
     node tools/import_sqlite.js ../backend/vaasal.db            # into an EMPTY database
     node tools/import_sqlite.js ../backend/vaasal.db --replace  # empties the MySQL tables first
   Runs the migrations first. Booleans, JSON and dates are converted; row counts are verified. */
process.removeAllListeners("warning");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { db, META, close } = require("../src/db");
const { migrate } = require("../src/db/migrate");

async function main() {
  const file = process.argv[2];
  const replace = process.argv.includes("--replace");
  if (!file) { console.error("usage: node tools/import_sqlite.js <vaasal.db> [--replace]"); process.exit(2); }
  const src = new DatabaseSync(path.resolve(file), { readOnly: true });
  await migrate({ quiet: true });
  const srcTables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  const tables = Object.keys(META).filter((t) => srcTables.has(t));
  if (!replace) {
    for (const t of tables) {
      if (await db.val("SELECT COUNT(*) FROM `" + t + "`")) {
        console.error("Target table `%s` is not empty. Use --replace to overwrite (a backup of MySQL is recommended).", t);
        process.exit(1);
      }
    }
  }
  await db.query("SET FOREIGN_KEY_CHECKS = 0");
  if (replace) {
    await db.query("UPDATE ledger_guard SET allow_purge = 1 WHERE id = 1");
    for (const t of tables) await db.query("DELETE FROM `" + t + "`");
    await db.query("UPDATE ledger_guard SET allow_purge = 0 WHERE id = 1");
  }
  const report = [];
  for (const t of tables) {
    const cols = Object.keys(META[t].cols);
    const srcCols = new Set(src.prepare("PRAGMA table_info(" + t + ")").all().map((r) => r.name));
    const use = cols.filter((c) => srcCols.has(c));
    const rows = src.prepare("SELECT " + use.map((c) => '"' + c + '"').join(",") + " FROM " + t).all();
    const types = META[t].cols;
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200);
      const values = [];
      for (const r of batch) {
        for (const c of use) {
          let v = r[c];
          if (v !== null && v !== undefined) {
            if (types[c] === "bool") v = v ? 1 : 0;
            else if (types[c] === "json" && typeof v !== "string") v = JSON.stringify(v);
            else if (types[c] === "datetime" && typeof v === "string") v = v.replace("T", " ").slice(0, 19);
          }
          values.push(v === undefined ? null : v);
        }
      }
      const sql = "INSERT INTO `" + t + "` (" + use.map((c) => "`" + c + "`").join(",") + ") VALUES " +
        batch.map(() => "(" + use.map(() => "?").join(",") + ")").join(",");
      await db.query(sql, values);
    }
    const n = await db.val("SELECT COUNT(*) FROM `" + t + "`");
    report.push([t, rows.length, Number(n)]);
    if (Number(n) !== rows.length) { console.error("Row count mismatch in %s: %d vs %d", t, rows.length, n); process.exit(1); }
  }
  await db.query("SET FOREIGN_KEY_CHECKS = 1");
  for (const [t, a] of report) if (a) console.log(String(a).padStart(6), t);
  console.log("Imported %d tables, %d rows.", report.length, report.reduce((s, r) => s + r[1], 0));
  await close();
}
main().catch(async (e) => { console.error(e); await close(); process.exit(1); });
