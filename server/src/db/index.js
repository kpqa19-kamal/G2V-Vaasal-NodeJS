"use strict";
/* Vaasal — MySQL / MariaDB access.
   * one pool for the process; `db` = the pool, or a transaction connection inside tx()
   * rows are normalised with meta.json (generated from the Python models): TINYINT -> boolean,
     JSON strings (MariaDB) -> objects, DATETIME kept as "YYYY-MM-DD HH:MM:SS" strings
   * helpers: all / one / val / insert / update / del / tx */
const mysql = require("mysql2/promise");
const config = require("../config");
const META = require("./meta.json");

let pool = null;
function getPool() {
  if (!pool) {
    pool = mysql.createPool(Object.assign({}, config.db, {
      waitForConnections: true, charset: "utf8mb4", dateStrings: true, decimalNumbers: true,
      timezone: "+05:30", supportBigNumbers: true, namedPlaceholders: false,
    }));
  }
  return pool;
}

function normRow(table, row) {
  const m = META[table];
  if (!m || !row) return row;
  for (const [k, t] of Object.entries(m.cols)) {
    if (!(k in row)) continue;
    const v = row[k];
    if (v === null || v === undefined) continue;
    if (t === "bool") row[k] = !!Number(v);
    else if (t === "json" && typeof v === "string") { try { row[k] = JSON.parse(v); } catch (e) { /* keep text */ } }
    else if (t === "float" && typeof v === "string") row[k] = Number(v);
  }
  return row;
}

function prepVal(table, col, v) {
  const t = META[table] && META[table].cols[col];
  if (v === undefined) return null;
  if (t === "json") return v === null ? null : JSON.stringify(v);
  if (t === "bool") return v === null ? null : (v ? 1 : 0);
  return v;
}

// Derived columns the Python models kept in sync with SQLAlchemy events.
function normalizePhone(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}
function effectivePrice(sizes, price) {
  try { if (Array.isArray(sizes) && sizes.length && sizes[0].price !== undefined) { const n = parseInt(sizes[0].price, 10); if (!Number.isNaN(n)) return n; } } catch (e) { /* fall through */ }
  return parseInt(price || 0, 10) || 0;
}
function hooks(table, data) {
  if (table === "users" && data.phone !== undefined) data.phone_norm = normalizePhone(data.phone) || null;
  if (table === "products" && (data.sizes !== undefined || data.price !== undefined) && data.__full !== false) {
    if (data.sizes !== undefined && data.price !== undefined) data.list_price = effectivePrice(data.sizes, data.price);
  }
  return data;
}

// A thin wrapper so the same helpers work on the pool and inside a transaction.
class Db {
  constructor(conn) { this.conn = conn; }
  async query(sql, params) {
    const [rows] = await (this.conn || getPool()).query(sql, params || []);
    return rows;
  }
  // SELECT returning normalised rows of `table` (pass table = null to skip normalising)
  async all(table, sql, params) {
    const rows = await this.query(sql, params);
    return table ? rows.map((r) => normRow(table, r)) : rows;
  }
  async one(table, sql, params) {
    const rows = await this.all(table, sql, params);
    return rows[0] || null;
  }
  async val(sql, params) {
    const rows = await this.query(sql, params);
    if (!rows.length) return null;
    return Object.values(rows[0])[0];
  }
  async get(table, id) {
    const pk = META[table].pk[0];
    return this.one(table, "SELECT * FROM `" + table + "` WHERE `" + pk + "` = ? LIMIT 1", [id]);
  }
  async insert(table, data) {
    data = hooks(table, Object.assign({}, data));
    const cols = Object.keys(data).filter((k) => data[k] !== undefined && META[table].cols[k]);
    const sql = "INSERT INTO `" + table + "` (" + cols.map((c) => "`" + c + "`").join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")";
    const [res] = await (this.conn || getPool()).query(sql, cols.map((c) => prepVal(table, c, data[c])));
    return res.insertId;
  }
  async update(table, where, data) {
    data = hooks(table, Object.assign({}, data));
    const cols = Object.keys(data).filter((k) => data[k] !== undefined && META[table].cols[k]);
    if (!cols.length) return 0;
    const w = Object.keys(where);
    const sql = "UPDATE `" + table + "` SET " + cols.map((c) => "`" + c + "` = ?").join(", ") + " WHERE " + w.map((c) => "`" + c + "` = ?").join(" AND ");
    const [res] = await (this.conn || getPool()).query(sql, cols.map((c) => prepVal(table, c, data[c])).concat(w.map((c) => where[c])));
    return res.affectedRows;
  }
  async del(table, where) {
    const w = Object.keys(where);
    const [res] = await (this.conn || getPool()).query("DELETE FROM `" + table + "` WHERE " + w.map((c) => "`" + c + "` = ?").join(" AND "), w.map((c) => where[c]));
    return res.affectedRows;
  }
  // run fn(db) in a transaction; nested calls reuse the outer transaction
  async tx(fn) {
    if (this.conn) return fn(this);
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();
      const out = await fn(new Db(conn));
      await conn.commit();
      return out;
    } catch (e) {
      try { await conn.rollback(); } catch (er) { /* ignore */ }
      throw e;
    } finally {
      conn.release();
    }
  }
}

const db = new Db(null);
const isDup = (e) => e && (e.code === "ER_DUP_ENTRY" || e.errno === 1062);
module.exports = { normalizePhone, effectivePrice, db, Db, getPool, normRow, META, isDup, close: async () => { if (pool) { await pool.end(); pool = null; } } };
