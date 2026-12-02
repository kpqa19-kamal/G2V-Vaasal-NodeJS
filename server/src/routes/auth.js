"use strict";
/* Vaasal — authentication routes (port of the AUTH section of backend/main.py). */
const crypto = require("crypto");
const express = require("express");
const { db } = require("../db");
const config = require("../config");
const { hashPassword, verifyPassword, createToken, decodeToken } = require("../lib/auth");
const { fail, parse, S, wrap, ValueError } = require("../lib/http");
const { requireUser, clientIp, ADMIN_ROLES } = require("../lib/deps");
const rbac = require("../lib/rbac");
const geo = require("../lib/geo");
const services = require("../lib/services");
const settings = require("../lib/settings");
const T = require("../lib/time");
const v = require("../lib/validators");

const router = express.Router();
const REMEMBER_TTL = 30 * 86400, SESSION_TTL = 86400;

const token = (u, remember = false) => createToken({ uid: u.id, role: u.role, tv: u.token_version || 0, rm: remember ? 1 : 0 }, remember ? REMEMBER_TTL : SESSION_TTL);
const remembered = (req) => { const p = decodeToken(((req.headers.authorization || "").split(" ")[1]) || ""); return !!(p && p.rm); };

async function storeName(user) {
  if (!user.merchant_id) return "";
  const m = await db.get("merchants", user.merchant_id);
  return m ? m.name : "";
}

async function authOut(user, tok) {
  return {
    token: tok, role: user.role, name: user.name, email: user.email, merchant_id: user.merchant_id || null, rider_id: user.rider_id || null,
    address: user.address || "", area: user.area || "", phone: user.phone || "", favorite_shop: user.favorite_shop || null,
    pincode: user.pincode === undefined ? null : user.pincode, lat: user.lat === undefined ? null : user.lat, lng: user.lng === undefined ? null : user.lng,
    permissions: [...(await rbac.permissionsOf(db, user))].sort(), role_label: rbac.ROLE_LABELS[user.role] || user.role,
    store_name: await storeName(user),
  };
}

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function classifyIdentifier(raw) {
  let s = String(raw || "").trim();
  if (!s) fail(422, "Enter your registered mobile number or email address");
  if (s.includes("@")) {
    s = s.toLowerCase();
    if (!EMAIL_OK.test(s)) fail(422, "Enter a valid email address");
    return ["email", s];
  }
  if (/[A-Za-z]/.test(s) || /[^\d\s+\-()]/.test(s)) fail(422, "Enter a valid mobile number or email address");
  let d = s.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) fail(422, "Enter a valid 10-digit mobile number");
  return ["phone", d];
}

const LOGIN_CATEGORIES = { customer: ["customer"], merchant: ["merchant", "staff"], rider: ["rider"], admin: ["admin", "superadmin"] };
const CATEGORY_NAMES = { customer: "Customer", merchant: "Merchant", rider: "Delivery Partner", admin: "Admin" };
const ownCategory = (role) => Object.keys(LOGIN_CATEGORIES).find((c) => LOGIN_CATEGORIES[c].includes(role)) || role;

const LoginIn = { identifier: S.str({ nullable: true }), email: S.str({ nullable: true }), password: S.str({ required: true }), role: S.str({ nullable: true }), remember: S.bool({ default: false }) };

router.post("/api/auth/login", wrap(async (req) => {
  const body = parse(LoginIn, req.body);
  const [kind, value] = classifyIdentifier(body.identifier || body.email);
  let cands = kind === "email" ? await db.all("users", "SELECT * FROM users WHERE email = ?", [value])
    : await db.all("users", "SELECT * FROM users WHERE phone_norm = ?", [value]);
  if (body.role) {
    if (!LOGIN_CATEGORIES[body.role]) fail(422, "Choose Customer, Merchant, Delivery Partner or Admin");
    const inCat = cands.filter((u) => LOGIN_CATEGORIES[body.role].includes(u.role));
    cands = inCat.length ? inCat : cands;
  }
  const matches = cands.filter((u) => verifyPassword(body.password, u.password_hash));
  if (!cands.length) verifyPassword(body.password, "pbkdf2_sha256$120000$00$00");
  if (!matches.length) fail(401, `Invalid credentials. Check your ${kind === "email" ? "email address" : "mobile number"} and password.`);
  if (matches.length > 1) fail(409, "More than one account uses this mobile number. Please sign in with your email address.");
  const user = matches[0];
  if (body.role && !LOGIN_CATEGORIES[body.role].includes(user.role)) {
    const own = CATEGORY_NAMES[ownCategory(user.role)] || user.role;
    fail(403, `This is a ${own} account. Please choose the ${own} category to sign in.`);
  }
  if ((user.status || "active") !== "active") fail(403, `This account is ${user.status || "inactive"}. Contact your administrator.`);
  user.last_login = T.nowStr();
  await db.update("users", { id: user.id }, { last_login: user.last_login });
  return authOut(user, token(user, body.remember));
}));

const SignupIn = {
  email: S.str({ required: true, check: v.email }), password: S.str({ required: true, check: v.password }), name: S.str({ required: true }),
  role: S.str({ default: "customer" }), phone: S.str({ default: "" }), address: S.str({ default: "" }), area: S.str({ default: "" }),
  pincode: S.str({ default: "" }), store_name: S.str({ default: "" }), short_code: S.str({ default: "" }), vehicle: S.str({ default: "" }),
  accept_terms: S.bool({ default: false }), terms_version: S.str({ default: "" }),
};

async function defaultServiceArea(d, ownerType, obj, radiusFactor = 0.6) {
  const radius = ownerType === "merchant" ? (obj.service_radius_km || 10.0) * radiusFactor : 7.0;
  let limit = null;
  if (ownerType === "merchant") limit = services.planLimit(await services.getPlan(d, obj.plan_id), "zones");
  for (const pin of await geo.zonePins(d, obj, radius, limit)) {
    await d.query("INSERT INTO service_areas (owner_type, owner_id, pincode, active) VALUES (?, ?, ?, 1)", [ownerType, obj.id, pin]);
  }
}

router.post("/api/auth/signup", wrap(async (req) => {
  const body = parse(SignupIn, req.body);
  if (body.role === "rider") fail(403, "Delivery partners can only be registered by an authorised Merchant. Please contact your store.");
  if (body.role === "staff") fail(403, "Staff accounts can only be registered by their Merchant.");
  if (["admin", "superadmin"].includes(body.role)) fail(403, "Admin accounts can only be created by the Super Admin.");
  if (!["customer", "merchant"].includes(body.role)) fail(403, "This account type cannot self-register");
  const email = body.email;
  if (await db.val("SELECT 1 FROM users WHERE email = ? LIMIT 1", [email])) fail(409, "Email already registered");
  await v.ensureUnique(db, { phone: body.phone });
  const name = body.name.trim().replace(/\s+/g, " ");
  if (name.length < 2) fail(422, "Enter your full name");
  let phone;
  try { phone = v.phoneOk(body.phone); } catch (e) { fail(422, e.message); }
  const pincode = (body.pincode || "").trim();
  if (!geo.validPincode(pincode)) fail(422, "Enter a valid 6-digit PIN code");
  const user = { email, name, role: body.role, phone, password_hash: hashPassword(body.password), pincode,
    address: body.address.trim(), area: body.area.trim(), lat: null, lng: null };
  const pt = await geo.pinPoint(db, pincode);
  if (pt) [user.lat, user.lng] = pt;
  const pinRow = await db.get("pincodes", pincode);
  if (!user.area && pinRow) user.area = pinRow.area;

  const out = await db.tx(async (t) => {
    if (body.role === "customer") {
      if (body.address.trim().length < 5) fail(422, "Enter your delivery address (door no, street)");
      user.id = await t.insert("users", user);
      await t.insert("addresses", { user_id: user.id, label: "Home", name, phone, line1: user.address, area: user.area, pincode,
        lat: user.lat, lng: user.lng, is_default: true });
    } else {
      const store = (body.store_name || "").trim().replace(/\s+/g, " ");
      if (store.length < 3) fail(422, "Enter your store name");
      let code = (body.short_code || "").trim().toUpperCase();
      if (code) {
        if (!services.SHORT_CODE_RE.test(code)) fail(422, "Short code must be 2-6 letters/digits (e.g. SGPS)");
        if (await t.val("SELECT 1 FROM merchants WHERE short_code = ? LIMIT 1", [code])) fail(409, "That store short code is already taken");
      } else code = await services.suggestShortCode(t, store);
      const terms = await t.one("terms", "SELECT * FROM terms ORDER BY id DESC LIMIT 1");
      if (!body.accept_terms || (terms && body.terms_version && body.terms_version !== terms.version)) fail(422, "Please read and accept the Merchant Terms & Conditions to register");
      const free = await t.get("plans", "p0");
      const delivery = await settings.get(t, "delivery");
      const m = { id: "m" + crypto.randomBytes(5).toString("hex"), name: store, owner: name, area: user.area, phone, status: "trial",
        plan_id: free ? free.id : null, joined: T.todayStr(), login_email: email, short_code: code, pincode, lat: user.lat, lng: user.lng,
        delivery_fee: delivery.default_delivery_fee, free_delivery_above: delivery.default_free_above,
        address: body.address.trim() || user.area, email, state: pinRow && pinRow.state ? pinRow.state : "", rating: 5.0 };
      if (free) { services.activatePlan(m, free, false); m.status = "trial"; }
      await t.insert("merchants", m);
      await defaultServiceArea(t, "merchant", m);
      user.merchant_id = m.id;
      user.id = await t.insert("users", user);
      if (terms) {
        await t.insert("terms_acceptances", { merchant_id: m.id, user_id: user.id, user_email: email, version: terms.version,
          context: "signup", accepted_at: T.nowStr(), ip: clientIp(req) });
      }
    }
    return t.get("users", user.id);
  });
  return authOut(out, token(out));
}));

router.get("/api/auth/me", requireUser, wrap(async (req) => authOut(req.user, token(req.user, remembered(req)))));

const ProfileIn = { name: S.str({ nullable: true }), address: S.str({ nullable: true }), area: S.str({ nullable: true }), phone: S.str({ nullable: true }),
  favorite_shop: S.str({ nullable: true }), pincode: S.str({ nullable: true }), lat: S.float({ nullable: true }), lng: S.float({ nullable: true }) };

router.put("/api/auth/profile", requireUser, wrap(async (req) => {
  const body = parse(ProfileIn, req.body);
  const u = req.user, patch = {};
  if (body.name !== null && body.name.trim()) patch.name = body.name.trim();
  if (body.address !== null) patch.address = body.address;
  if (body.area !== null) patch.area = body.area;
  if (body.phone !== null) {
    if (body.phone.trim()) {
      let p;
      try { p = v.phoneOk(body.phone); } catch (e) { fail(422, e.message); }
      await v.ensureUnique(db, { phone: p, excludeId: u.id });
      patch.phone = p;
    } else patch.phone = "";
  }
  if (body.favorite_shop !== null) patch.favorite_shop = body.favorite_shop || null;
  if (body.pincode !== null) {
    if (body.pincode && !geo.validPincode(body.pincode)) fail(422, "Enter a valid 6-digit PIN code");
    if ((body.pincode || null) !== (u.pincode || null)) {
      patch.pincode = body.pincode || null;
      const pt = await geo.pinPoint(db, patch.pincode);
      [patch.lat, patch.lng] = pt || [null, null];
    }
  }
  if (body.lat !== null && body.lng !== null) { patch.lat = body.lat; patch.lng = body.lng; }
  if (Object.keys(patch).length) await db.update("users", { id: u.id }, patch);
  const fresh = await db.get("users", u.id);
  return authOut(fresh, token(fresh, remembered(req)));
}));

// ---------- Login with OTP ----------
const normPhone = (raw) => { const d = String(raw || "").replace(/\D/g, ""); return d.length > 10 ? d.slice(-10) : d; };
async function userByPhone(raw) {
  const n = normPhone(raw);
  if (!n) return null;
  return db.one("users", "SELECT * FROM users WHERE phone_norm = ? ORDER BY id LIMIT 1", [n]);
}

router.post("/api/auth/otp/request", wrap(async (req) => {
  const body = parse({ phone: S.str({ required: true }) }, req.body);
  const n = normPhone(body.phone);
  if (!n || n.length < 10) fail(400, "Enter a valid 10-digit mobile number");
  const user = await userByPhone(body.phone);
  if (!user) return { sent: true, phone: body.phone, demo_code: null, message: "If an account exists for this number, a code has been sent." };
  const notifier = require("../lib/notifier");
  const ttl = await notifier.otpTtlSeconds(db);
  const code = Array.from({ length: 6 }, () => crypto.randomInt(10)).join("");
  await db.insert("otp_codes", { phone: n, code, expires_at: Math.floor(Date.now() / 1000) + ttl, used: false });
  const real = await notifier.channelsForOtp(db, "phone");
  if (real.length) notifier.sendOtp("phone", n, code, Math.floor(ttl / 60));
  console.log(`[OTP] login code for ${body.phone} (${n}): ${code} (valid ${Math.floor(ttl / 60)} min)${real.length ? " [sent]" : ""}`);
  const show = config.DEMO_OTP && !real.length;
  return { sent: true, phone: body.phone, demo_code: show ? code : null,
    message: show ? "Demo: use the code shown below (also printed in the server log)." : "A 6-digit code has been sent to your mobile number." };
}));

router.post("/api/auth/otp/verify", wrap(async (req) => {
  const body = parse({ phone: S.str({ required: true }), code: S.str({ required: true }), role: S.str({ nullable: true }) }, req.body);
  const n = normPhone(body.phone), code = body.code.trim(), now = Math.floor(Date.now() / 1000);
  const rec = await db.one("otp_codes", "SELECT * FROM otp_codes WHERE phone = ? AND code = ? AND used = 0 ORDER BY id DESC LIMIT 1", [n, code]);
  if (!rec || rec.expires_at < now) fail(401, "Invalid or expired code");
  const user = await userByPhone(body.phone);
  if (!user) fail(404, "Account not found for this number");
  if (ADMIN_ROLES.includes(user.role)) fail(403, "Admin accounts must sign in with their password.");
  if (body.role && !(LOGIN_CATEGORIES[body.role] || []).includes(user.role)) {
    const own = CATEGORY_NAMES[ownCategory(user.role)] || user.role;
    fail(403, `This is a ${own} account. Please choose the ${own} category to sign in.`);
  }
  if ((user.status || "active") !== "active") fail(403, `This account is ${user.status || "inactive"}. Contact your administrator.`);
  await db.update("otp_codes", { id: rec.id }, { used: true });
  await db.update("users", { id: user.id }, { last_login: T.nowStr() });
  return authOut(user, token(user));
}));

module.exports = { router, authOut, token, classifyIdentifier, LOGIN_CATEGORIES, defaultServiceArea, normPhone, userByPhone };
