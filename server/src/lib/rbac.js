"use strict";
/* Vaasal — role-based access control and audit logging (port of backend/rbac.py; the permission
   catalogue, defaults and route rules are exported from the Python module into rbac_data.json). */
const D = require("./rbac_data.json");
const { nowStr } = require("./time");

const ADMIN_RULES = D.ADMIN_RULES.map(([rx, methods, perm]) => [new RegExp(rx), new Set(methods), perm]);
const STAFF_GET_RULES = D.STAFF_GET_RULES.map((rx) => new RegExp(rx));
const STAFF_MANAGE_RULES = D.STAFF_MANAGE_RULES.map((rx) => new RegExp(rx));
const STAFF_FORBIDDEN = new Set(D.STAFF_FORBIDDEN);
const ASSIGNABLE = Object.fromEntries(Object.entries(D.ROLE_ASSIGNABLE).map(([k, v]) => [k, new Set(v)]));

async function roleRows(db, role) {
  const rows = await db.query("SELECT permission FROM role_permissions WHERE role = ?", [role]);
  return rows.length ? new Set(rows.map((r) => r.permission)) : null;
}

const inter = (a, b) => new Set([...a].filter((x) => b.has(x)));
const minus = (a, b) => new Set([...a].filter((x) => !b.has(x)));

// Effective permission keys of a user (Set)
async function permissionsOf(db, user) {
  if (!user) return new Set();
  if (user.role === "superadmin") return new Set(Object.keys(D.PERMISSIONS));
  if (user.role === "admin") {
    const rows = await db.query("SELECT permission FROM user_permissions WHERE user_id = ?", [user.id]);
    return inter(new Set(rows.map((r) => r.permission)), new Set(D.ADMIN_GRANTABLE));
  }
  if (user.role === "customer") return (user.status || "active") === "active" ? new Set(D.CUSTOMER_PERMS) : new Set();
  if (user.role === "staff") {
    const rows = await db.query("SELECT permission FROM user_permissions WHERE user_id = ?", [user.id]);
    if (rows.length || user.perm_override) return inter(new Set(rows.map((r) => r.permission)), minus(ASSIGNABLE.staff, STAFF_FORBIDDEN));
  }
  if (["merchant", "staff", "rider"].includes(user.role)) {
    let perms = await roleRows(db, user.role);
    if (perms === null) perms = new Set(D.ROLE_DEFAULTS[user.role] || []);
    perms = inter(perms, ASSIGNABLE[user.role]);
    if (user.role === "staff") perms = minus(perms, STAFF_FORBIDDEN);
    return perms;
  }
  return new Set();
}

async function hasPerm(db, user, perm) {
  return !!user && (await permissionsOf(db, user)).has(perm);
}

function adminNeeds(path, method) {
  for (const [rx, methods, perm] of ADMIN_RULES) if (methods.has(method) && rx.test(path)) return perm;
  return null;
}

function staffMay(path, method, perms) {
  if (method === "GET" && STAFF_GET_RULES.some((rx) => rx.test(path))) return true;
  if (method === "POST" && perms && perms.has("orders.manage") && STAFF_MANAGE_RULES.some((rx) => rx.test(path))) return true;
  return false;
}

async function audit(db, actor, action, entity = "", entityId = "", detail = null, ip = "") {
  await db.insert("audit_logs", {
    actor_id: actor ? actor.id : null, actor_email: actor ? actor.email : "system", actor_role: actor ? actor.role : "system",
    action, entity, entity_id: String(entityId === null || entityId === undefined ? "" : entityId), detail: detail || {}, ip: ip || "", created_at: nowStr(),
  });
}

async function seedRolePermissions(db) {
  for (const [role, perms] of Object.entries(D.ROLE_DEFAULTS)) {
    if (await db.val("SELECT COUNT(*) FROM role_permissions WHERE role = ?", [role])) continue;
    for (const p of perms) await db.query("INSERT IGNORE INTO role_permissions (role, permission) VALUES (?, ?)", [role, p]);
  }
}

module.exports = Object.assign({}, D, { STAFF_FORBIDDEN, ROLE_ASSIGNABLE: ASSIGNABLE, permissionsOf, hasPerm, adminNeeds, staffMay, audit, seedRolePermissions });
