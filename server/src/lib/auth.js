"use strict";
/* Vaasal — passwords and tokens, byte-compatible with backend/auth.py:
   * password hash  "pbkdf2_sha256$120000$<salt hex>$<hash hex>"  (PBKDF2-HMAC-SHA256)
   * token          base64url(JSON payload, no padding) + "." + hex HMAC-SHA256(secret, base64 part)
   Existing passwords and (with the same VAASAL_SECRET) existing sessions keep working. */
const crypto = require("crypto");
const config = require("../config");

const ITER = 120000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from(password, "utf8"), salt, ITER, 32, "sha256");
  return `pbkdf2_sha256$${ITER}$${salt.toString("hex")}$${dk.toString("hex")}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, iters, saltHex, hashHex] = String(stored || "").split("$");
    if (algo !== "pbkdf2_sha256" || !hashHex) return false;
    const dk = crypto.pbkdf2Sync(Buffer.from(password || "", "utf8"), Buffer.from(saltHex, "hex"), parseInt(iters, 10), hashHex.length / 2, "sha256");
    const a = Buffer.from(dk.toString("hex")), b = Buffer.from(hashHex);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

const b64e = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64d = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64");
const sign = (b) => crypto.createHmac("sha256", Buffer.from(config.SECRET, "utf8")).update(b).digest("hex");

// Python's json.dumps(separators=(",", ":")) output for flat payloads == JSON.stringify
function createToken(payload, ttl) {
  const body = Object.assign({}, payload, { exp: Math.floor(Date.now() / 1000) + (ttl || 7 * 86400) });
  const b = b64e(Buffer.from(JSON.stringify(body), "utf8"));
  return `${b}.${sign(b)}`;
}

function decodeToken(token) {
  try {
    const [b, sig] = String(token || "").split(".");
    if (!b || !sig) return null;
    const exp = Buffer.from(sign(b)), got = Buffer.from(sig);
    if (exp.length !== got.length || !crypto.timingSafeEqual(exp, got)) return null;
    const payload = JSON.parse(b64d(b).toString("utf8"));
    if ((payload.exp || 0) < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, createToken, decodeToken };
