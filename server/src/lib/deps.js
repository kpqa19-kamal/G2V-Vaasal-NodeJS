"use strict";
/* Vaasal — authentication and role / permission gates (port of backend/deps.py).
   Every route handler gets req.db (pool-backed Db) and, after these middlewares, req.user. */
const { db } = require("../db");
const { decodeToken } = require("./auth");
const rbac = require("./rbac");
const geo = require("./geo");
const { HttpError, wrap } = require("./http");

const STORE_ROLES = ["merchant", "staff"];
const ADMIN_ROLES = ["admin", "superadmin"];

// Resolve the bearer token to a user (or null). Inactive accounts get 403, like the Python app.
async function resolveUser(req) {
  if (req._userResolved) return req.user;
  req._userResolved = true;
  req.user = null;
  const h = req.headers.authorization || "";
  if (!h.toLowerCase().startsWith("bearer ")) return null;
  const payload = decodeToken(h.split(" ", 2)[1] || h.slice(7));
  if (!payload) return null;
  const user = await db.get("users", payload.uid);
  if (!user) return null;
  if ((payload.tv || 0) !== (user.token_version || 0)) return null;
  if ((user.status || "active") !== "active") throw new HttpError(403, `This account is ${user.status || "inactive"}. Contact your administrator.`);
  req.user = user;
  req.tokenPayload = payload;
  return user;
}

const currentUser = wrap(async (req, res, next) => { await resolveUser(req); next(); });
const requireUser = wrap(async (req, res, next) => {
  if (!(await resolveUser(req))) throw new HttpError(401, "Not authenticated");
  next();
});

// Role gate (see deps.require_role): superadmin passes wherever "admin" is allowed; admin only with the
// permission rbac.adminNeeds(path) names; staff where "merchant" is allowed only for rbac.staffMay paths.
function requireRole(...roles) {
  return wrap(async (req, res, next) => {
    const user = await resolveUser(req);
    if (!user) throw new HttpError(401, "Not authenticated");
    const role = user.role, path = req.path, method = req.method;
    if (role === "admin") {
      if (roles.includes("admin")) {
        const need = rbac.adminNeeds(req.baseUrl + path, method);
        if (need && (await rbac.hasPerm(db, user, need))) return next();
      }
      throw new HttpError(403, "You do not have permission for this action");
    }
    if (roles.includes(role)) return next();
    if (role === "superadmin" && roles.includes("admin")) return next();
    if (role === "staff" && roles.includes("merchant") && rbac.staffMay(req.baseUrl + path, method, await rbac.permissionsOf(db, user))) return next();
    throw new HttpError(403, "Forbidden for role " + role);
  });
}

function requirePerm(...perms) {
  return wrap(async (req, res, next) => {
    const user = await resolveUser(req);
    if (!user) throw new HttpError(401, "Not authenticated");
    const have = await rbac.permissionsOf(db, user);
    if (!perms.some((p) => have.has(p))) throw new HttpError(403, "You do not have permission for this action");
    next();
  });
}

async function myMerchant(d, user) {
  const m = user.merchant_id ? await d.get("merchants", user.merchant_id) : null;
  if (!m) throw new HttpError(404, "No store is linked to this account");
  return m;
}

async function myRider(d, user) {
  const r = user.rider_id ? await d.get("riders", user.rider_id) : null;
  if (!r) throw new HttpError(404, "No delivery profile is linked to this account");
  return r;
}

async function canSee(d, user, o) {
  if (user.role === "superadmin") return true;
  if (user.role === "admin") return rbac.hasPerm(d, user, "orders.view");
  if (user.role === "customer") return o.customer_email === user.email;
  if (user.role === "staff" && !(await rbac.hasPerm(d, user, "orders.view"))) return false;
  if (STORE_ROLES.includes(user.role)) return !!user.merchant_id && o.merchant_id === user.merchant_id;
  if (user.role === "rider") {
    if (o.assigned_to === user.rider_id) return true;
    const r = await d.get("riders", user.rider_id);
    if (r && r.created_by_merchant_id !== null && r.created_by_merchant_id !== o.merchant_id) return false;
    return !!(r && !o.assigned_to && ["confirmed", "packing"].includes(o.status) && o.delivery_method !== "pickup"
      && (await geo.riderServes(d, r, o.pincode)));
  }
  return false;
}

async function getOrderFor(d, user, orderId) {
  const o = await d.one("orders", "SELECT * FROM orders WHERE id = ? OR order_no = ? LIMIT 1", [orderId, orderId]);
  if (!o || !(await canSee(d, user, o))) throw new HttpError(404, "Order not found");
  return o;
}

const clientIp = (req) => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || (req.socket && req.socket.remoteAddress) || "";

module.exports = { STORE_ROLES, ADMIN_ROLES, resolveUser, currentUser, requireUser, requireRole, requirePerm, myMerchant, myRider, canSee, getOrderFor, clientIp };
