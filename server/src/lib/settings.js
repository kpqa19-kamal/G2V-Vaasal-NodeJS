"use strict";
/* Vaasal — central application settings (readers, encryption, public config). Port of the reading half of
   backend/settings_service.py; the section definitions are exported into settings_data.json.
   Secrets are a Fernet token (same key derivation as Python), so values saved by the Python app stay readable. */
const crypto = require("crypto");
const config = require("../config");
const D = require("./settings_data.json");

// ---------------------------------------------------------------- Fernet
function fernetKey() {
  const seed = config.SETTINGS_KEY || config.SECRET;
  return crypto.createHash("sha256").update("vaasal-settings|" + seed, "utf8").digest();   // 32 bytes: sign(16) | encrypt(16)
}
const b64u = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");

function encrypt(obj) {
  if (!obj || !Object.keys(obj).length) return "";
  const key = fernetKey();
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv("aes-128-cbc", key.subarray(16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), "utf8")), c.final()]);
  const ts = Buffer.alloc(8); ts.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const body = Buffer.concat([Buffer.from([0x80]), ts, iv, ct]);
  const mac = crypto.createHmac("sha256", key.subarray(0, 16)).update(body).digest();
  return b64u(Buffer.concat([body, mac]));
}

function decrypt(blob) {
  if (!blob) return {};
  try {
    const key = fernetKey();
    const raw = unb64u(blob);
    if (raw[0] !== 0x80 || raw.length < 57) return {};
    const body = raw.subarray(0, raw.length - 32), mac = raw.subarray(raw.length - 32);
    const want = crypto.createHmac("sha256", key.subarray(0, 16)).update(body).digest();
    if (!crypto.timingSafeEqual(mac, want)) return {};
    const iv = body.subarray(9, 25), ct = body.subarray(25);
    const d = crypto.createDecipheriv("aes-128-cbc", key.subarray(16), iv);
    return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString("utf8"));
  } catch (e) {
    return {};
  }
}

// ---------------------------------------------------------------- cache + readers
const cache = new Map();
const invalidate = (section) => (section ? cache.delete(section) : cache.clear());
const defaults = (section) => Object.fromEntries(D.SECTIONS[section].fields.map((f) => [f.name, f.default]));

async function load(db, section) {
  const hit = cache.get(section);
  if (hit && hit.until > Date.now()) return hit.val;
  const row = await db.get("app_settings", section);
  const data = Object.assign(defaults(section), (row && row.data) || {});
  const val = { data, enabled: row ? !!row.enabled : !!D.DEFAULT_ENABLED[section], secrets: row && row.secrets ? decrypt(row.secrets) : {} };
  cache.set(section, { until: Date.now() + 15000, val });
  return val;
}
const get = async (db, section) => (await load(db, section)).data;
const enabled = async (db, section) => (await load(db, section)).enabled;
const secret = async (db, section, name) => (await load(db, section)).secrets[name] || "";
const currencySymbol = async (db) => D.CURRENCIES[(await get(db, "general")).default_currency] || "₹";

async function publicConfig(db) {
  const g = await get(db, "general"), d = await get(db, "delivery"), m = await get(db, "maps");
  return {
    app_name: g.app_name, logo_url: g.logo_url, favicon_url: g.favicon_url, contact_number: g.contact_number,
    support_email: g.support_email, company_address: g.company_address, country: g.default_country,
    currency: g.default_currency, currency_symbol: await currencySymbol(db), timezone: g.timezone,
    date_format: g.date_format, version: g.app_version, maintenance: !!g.maintenance_mode,
    maintenance_message: g.maintenance_message, delivery_enabled: !!d.delivery_enabled,
    payment_enabled: await enabled(db, "payment"), maps_enabled: (await enabled(db, "maps")) && !!(await secret(db, "maps", "api_key")),
    default_radius_km: m.default_search_radius_km, max_radius_km: m.max_search_radius_km,
  };
}

const mask = (v) => (v && v.length > 4 ? "•".repeat(8) + v.slice(-4) : "•".repeat(8));

module.exports = Object.assign({}, D, { encrypt, decrypt, invalidate, defaults, load, get, enabled, secret, currencySymbol, publicConfig, mask });
