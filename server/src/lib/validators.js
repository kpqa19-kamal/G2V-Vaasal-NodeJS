"use strict";
/* Vaasal — field rules shared by many routes (schemas._phone_ok, identity.check_password / ensure_unique, ...). */
const { ValueError, fail } = require("./http");
const { normalizePhone } = require("../db");

const clean = (s) => String(s || "").trim().replace(/\s+/g, " ");

function phoneOk(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("91") && d.length === 12) d = d.slice(2);
  if (!/^[6-9]\d{9}$/.test(d)) throw new ValueError("Enter a valid 10-digit Indian mobile number");
  return "+91 " + d.slice(0, 5) + " " + d.slice(5);
}

function email(vl) {
  const s = String(vl || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) throw new ValueError("Enter a valid email address");
  return s;
}

const PASSWORD_HELP = "Use at least 8 characters with a letter and a number";
function password(vl) {
  vl = vl || "";
  if (vl.length < 8 || !/[A-Za-z]/.test(vl) || !/\d/.test(vl)) throw new ValueError(PASSWORD_HELP);
  return vl;
}
// identity.check_password: same rule, raised as a 422 HTTP error
function checkPassword(pw, minimum = 8) {
  pw = pw || "";
  if (pw.length < minimum || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) fail(422, PASSWORD_HELP);
  if (pw.length > 128) fail(422, "Password is too long");
  return pw;
}

async function ensureUnique(db, { email: em, phone, username, excludeId } = {}) {
  const not = excludeId ? " AND id <> ?" : "";
  const args = (x) => (excludeId ? [x, excludeId] : [x]);
  if (em && (await db.val("SELECT 1 FROM users WHERE email = ?" + not + " LIMIT 1", args(String(em).trim().toLowerCase())))) fail(409, "That email address is already registered");
  const n = normalizePhone(phone);
  if (n && n.length === 10 && (await db.val("SELECT 1 FROM users WHERE phone_norm = ?" + not + " LIMIT 1", args(n)))) fail(409, "That mobile number is already registered");
  if (username && (await db.val("SELECT 1 FROM users WHERE username = ?" + not + " LIMIT 1", args(String(username).trim())))) fail(409, "That username is already taken");
}

module.exports = { clean, phoneOk, email, password, checkPassword, ensureUnique, PASSWORD_HELP };
