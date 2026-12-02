"use strict";
/* Vaasal — shared business logic (port of backend/services.py): order statuses and numbers,
   plan limits and subscription windows, status audit trail, in-app notifications, order totals.
   Functions take a `db` (pool or transaction) and plain row objects; callers persist row changes. */
const T = require("./time");
const { pyRound } = require("./geo");
const { isDup } = require("../db");

const STATUS_LABELS = {
  placed: ["New", "Placed"], pending: ["Pending", "Pending"], confirmed: ["Confirmed", "Confirmed"],
  packing: ["Processing", "Processing"], out: ["Out for delivery", "On the way"], delivered: ["Completed", "Delivered"],
  cancelled: ["Cancelled", "Cancelled"],
};
const STATUS_ORDER = ["placed", "pending", "confirmed", "packing", "out", "delivered", "cancelled"];
const STAGE_OF = { placed: 0, pending: 0, confirmed: 0, packing: 1, out: 2, delivered: 3, cancelled: 0 };
const TRANSITIONS = {
  placed: ["pending", "confirmed", "cancelled"], pending: ["confirmed", "cancelled"], confirmed: ["packing", "cancelled"],
  packing: ["out", "cancelled"], out: ["delivered", "cancelled"], delivered: [], cancelled: [],
};
const NEXT_STEP = { placed: "confirmed", pending: "confirmed", confirmed: "packing", packing: "out", out: "delivered" };
const NOTIFY_ON = { confirmed: "Order confirmed", packing: "Order is being prepared", out: "Order dispatched", delivered: "Order delivered", cancelled: "Order cancelled" };
const PICKUP_LABELS = { out: ["Ready for pickup", "Ready for pickup"], delivered: ["Picked up", "Picked up"] };
const PICKUP_NOTIFY = { out: "Ready for pickup", delivered: "Order picked up" };
const BASIC_NOTIFY = ["confirmed", "cancelled"];
const SHORT_CODE_RE = /^[A-Z0-9]{2,6}$/;

function statusLabel(status, method = "delivery", forCustomer = true) {
  if (method === "pickup" && PICKUP_LABELS[status]) return PICKUP_LABELS[status][forCustomer ? 1 : 0];
  const pair = STATUS_LABELS[status] || [status, status];
  return pair[forCustomer ? 1 : 0];
}

// ------------------------------------------------------------ order numbers
// Per merchant and calendar day (IST); the counter row is bumped inside the caller's transaction.
async function nextOrderNo(db, merchant, when) {
  const key = T.dayKey(when);
  for (let i = 0; i < 5; i++) {
    const res = await db.query("UPDATE order_sequences SET last_seq = last_seq + 1 WHERE merchant_id = ? AND date_key = ?", [merchant.id, key]);
    let seq;
    if (!res.affectedRows) {
      try {
        await db.query("INSERT INTO order_sequences (merchant_id, date_key, last_seq) VALUES (?, ?, 1)", [merchant.id, key]);
        seq = 1;
      } catch (e) {
        if (isDup(e)) continue;
        throw e;
      }
    } else {
      seq = await db.val("SELECT last_seq FROM order_sequences WHERE merchant_id = ? AND date_key = ?", [merchant.id, key]);
    }
    return `VAASAL_${merchant.short_code}_${key}_${String(seq).padStart(4, "0")}`;
  }
  throw new Error("Could not allocate an order number");
}

async function suggestShortCode(db, name) {
  const words = String(name || "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  let code = words.map((w) => w[0]).join("").toUpperCase().slice(0, 6);
  if (code.length < 2) code = (String(name || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase() + "XX").slice(0, 3);
  const base = code;
  let n = 1;
  while (await db.val("SELECT 1 FROM merchants WHERE short_code = ? LIMIT 1", [code])) {
    n += 1;
    code = (base.slice(0, 5) + String(n)).slice(0, 6);
  }
  return code;
}

// ---------------------------------------------------------- plans / subscriptions
const planPerm = (plan, key, dflt = false) => (plan ? ((plan.permissions || {})[key] !== undefined ? plan.permissions[key] : dflt) : dflt);
function planLimit(plan, key) {
  if (!plan) return null;
  const v = (plan.limits || {})[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^[\d,]+$/.test(v) && v.replace(/,/g, "") !== "") return parseInt(v.replace(/,/g, ""), 10);
  return null;
}
const monthStartStr = () => T.monthStr() + "-01 00:00";
const quotaStartOf = (m) => m.quota_start || (m.plan_start ? m.plan_start + " 00:00" : "");

async function monthOrdersUsed(db, m) {
  const qs = quotaStartOf(m) || "";
  const since = monthStartStr() > qs ? monthStartStr() : qs;
  return Number(await db.val("SELECT COUNT(*) FROM orders WHERE merchant_id = ? AND status <> 'cancelled' AND COALESCE(placed_exact, placed_at) >= ?", [m.id, since]));
}
async function activeZoneCount(db, ownerId, ownerType = "merchant") {
  return Number(await db.val("SELECT COUNT(*) FROM service_areas WHERE owner_type = ? AND owner_id = ? AND COALESCE(active, 1) = 1", [ownerType, ownerId]));
}
async function planOrdersUsed(db, m) {
  const qs = quotaStartOf(m);
  if (qs) return Number(await db.val("SELECT COUNT(*) FROM orders WHERE merchant_id = ? AND status <> 'cancelled' AND COALESCE(placed_exact, placed_at) >= ?", [m.id, qs]));
  return Number(await db.val("SELECT COUNT(*) FROM orders WHERE merchant_id = ? AND status <> 'cancelled'", [m.id]));
}
const getPlan = (db, id) => (id ? db.get("plans", id) : null);

async function expirePlan(db, m, reason, plan) {
  m.status = "expired";
  m.expiry_reason = reason;
  await db.update("merchants", { id: m.id }, { status: m.status, expiry_reason: reason });
  const body = reason === "orders"
    ? `Your ${plan ? plan.name : "current"} plan's order limit (${planLimit(plan, "orders")} orders) has been reached, so the plan has ended before its validity. Renew to receive new orders.`
    : `Your ${plan ? plan.name : "current"} plan has reached the end of its validity. Renew to receive new orders.`;
  await notifyMerchantUsers(db, m.id, "Subscription expired", body);
}

// Ends a plan at its validity or order limit, whichever comes first. Returns true when it changed.
async function syncSubscription(db, m) {
  if (!["active", "trial"].includes(m.status)) return false;
  const plan = await getPlan(db, m.plan_id);
  const exp = T.parseDate(m.plan_expiry);
  if (exp && T.todayStr() > exp) { await expirePlan(db, m, "duration", plan); return true; }
  const lim = planLimit(plan, "orders");
  if (lim !== null && (await planOrdersUsed(db, m)) >= lim) { await expirePlan(db, m, "orders", plan); return true; }
  return false;
}

async function subscriptionInfo(db, m) {
  const plan = await getPlan(db, m.plan_id);
  const exp = T.parseDate(m.plan_expiry);
  const daysLeft = exp ? T.daysBetween(T.todayStr(), exp) : null;
  const lim = planLimit(plan, "orders");
  const used = await planOrdersUsed(db, m);
  const left = lim === null ? null : Math.max(lim - used, 0);
  let renewal;
  if (["expired", "cancelled"].includes(m.status) || (daysLeft !== null && daysLeft < 0)) renewal = "expired";
  else if ((daysLeft !== null && daysLeft <= 7) || (lim && left !== null && left <= Math.max(1, Math.floor(lim * 0.1)))) renewal = "expiring_soon";
  else if (m.status === "pending") renewal = "pending";
  else renewal = "active";
  return {
    plan_id: m.plan_id, plan_name: plan ? plan.name : null, status: m.status, start_date: m.plan_start, expiry_date: m.plan_expiry,
    days_left: daysLeft, renewal_status: renewal, expiry_reason: m.expiry_reason || "",
    orders_used: used, orders_limit: lim, orders_left: left,
    month_orders_used: await monthOrdersUsed(db, m), month_orders_limit: planLimit(plan, "orders_month"),
    zones_used: await activeZoneCount(db, m.id), zones_limit: planLimit(plan, "zones"),
    max_order_value: planLimit(plan, "max_order_value"), plan_version: plan ? plan.version : null,
  };
}

// Start or extend a subscription window. Mutates `m` (caller saves it). Returns the window start date.
function activatePlan(m, plan, renewSame = true, days = null) {
  const start = T.todayStr();
  const span = days || plan.duration_days || 30;
  const exp = T.parseDate(m.plan_expiry);
  let windowStart;
  if (renewSame && m.plan_id === plan.id && exp && exp >= start && m.status === "active") {
    windowStart = exp;
    m.plan_expiry = T.addDays(exp, span);
  } else {
    windowStart = start;
    m.plan_start = start;
    m.plan_expiry = T.addDays(start, span);
  }
  m.plan_id = plan.id;
  m.status = "active";
  m.quota_start = T.nowExact();
  m.expiry_reason = "";
  return windowStart;
}
const PLAN_WINDOW_COLS = ["plan_id", "status", "plan_start", "plan_expiry", "quota_start", "expiry_reason"];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// --------------------------------------------------------------- audit trail
async function logStatus(db, o, oldStatus, newStatus, user, reason = "", kind = "status", ip = "") {
  await db.insert("order_status_history", {
    order_id: o.id, order_no: o.order_no || o.id, from_status: oldStatus || "", to_status: newStatus, kind,
    changed_by_id: user ? user.id : null, changed_by_email: (user && user.email) || "", changed_by_name: (user && user.name) || "",
    changed_by_role: (user && user.role) || "system", reason: String(reason || "").trim().slice(0, 300), changed_at: T.nowSec(), ip: ip || "",
  });
}

// ----------------------------------------------------------- notifications
async function notify(db, userId, title, body, orderId = null, event = "general", ctx = null) {
  if (!userId) return;
  await db.insert("notifications", { user_id: userId, order_id: orderId, title, body, read: false, created_at: T.nowStr() });
  if (event !== "general") {
    try {
      const notifier = require("./notifier");
      await notifier.fanout(db, await db.get("users", userId), event, title, body, ctx);
    } catch (e) {
      if (e.code !== "MODULE_NOT_FOUND") console.error("[notify] external fan-out failed:", e.message);
    }
  }
}

async function orderCtx(db, o, statusCode = null) {
  const m = o.merchant_id ? await db.get("merchants", o.merchant_id) : null;
  return { order_no: o.order_no || o.id, customer: o.customer, store: m ? m.name : "", total: `Rs. ${o.total}`,
    payment: o.payment_status, status: statusLabel(statusCode || o.status, o.delivery_method || "delivery", true).toLowerCase(),
    status_code: statusCode || o.status };
}

async function notifyMerchantUsers(db, merchantId, title, body, orderId = null, event = "general", ctx = null) {
  const users = await db.all("users", "SELECT id, role, status FROM users WHERE role IN ('merchant','staff') AND merchant_id = ?", [merchantId]);
  for (const u of users) {
    if (u.role === "staff" && !orderId) continue;          // staff only hear about orders, not billing
    if ((u.status || "active") === "active") await notify(db, u.id, title, body, orderId, event, ctx);
  }
}

async function notifyCustomer(db, order, title, body, event = "general", statusCode = null) {
  if (!order.customer_email) return;
  const u = await db.one("users", "SELECT id FROM users WHERE email = ? LIMIT 1", [order.customer_email]);
  if (u) await notify(db, u.id, title, body, order.id, event, event !== "general" ? await orderCtx(db, order, statusCode) : null);
}

const orderLabel = (o) => o.order_no || o.id;

// -------------------------------------------------------------- order maths
function computeTotals(lines, merchant, discountPct = 0, pickup = false, preferredPct = 0) {
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const discount = discountPct ? pyRound((subtotal * discountPct) / 100) : 0;
  let preferred = preferredPct ? pyRound((subtotal * preferredPct) / 100) : 0;
  preferred = Math.max(Math.min(preferred, subtotal - discount), 0);
  const factor = subtotal ? (subtotal - discount - preferred) / subtotal : 1;
  let tax = 0;
  for (const l of lines) {
    const pct = l.tax_pct || 0;
    l.line_total = l.price * l.qty;
    l.line_tax = pyRound((l.line_total * factor * pct) / 100, 2);
    tax += l.line_tax;
  }
  const taxI = pyRound(tax);
  const discounted = subtotal - discount - preferred;
  const fee = merchant.delivery_fee !== null && merchant.delivery_fee !== undefined ? merchant.delivery_fee : 29;
  const freeAbove = merchant.free_delivery_above !== null && merchant.free_delivery_above !== undefined ? merchant.free_delivery_above : 499;
  const delivery = pickup || discounted >= freeAbove || subtotal === 0 ? 0 : fee;
  const convenience = subtotal ? Math.max(parseInt(merchant.convenience_fee || 0, 10), 0) : 0;
  return { subtotal, discount, preferred, preferred_pct: preferred ? preferredPct : 0, tax: taxI, delivery, convenience,
    total: discounted + taxI + delivery + convenience, items: lines.reduce((s, l) => s + l.qty, 0) };
}

async function preferredPctFor(db, m, user) {
  if (!user || user.role !== "customer" || !((m.preferred_discount_pct || 0) > 0)) return 0;
  const hit = await db.val("SELECT id FROM preferred_customers WHERE merchant_id = ? AND customer_id = ? LIMIT 1", [m.id, user.id]);
  return hit ? Number(m.preferred_discount_pct) : 0;
}

module.exports = {
  STATUS_LABELS, STATUS_ORDER, STAGE_OF, TRANSITIONS, NEXT_STEP, NOTIFY_ON, PICKUP_LABELS, PICKUP_NOTIFY, BASIC_NOTIFY, SHORT_CODE_RE,
  statusLabel, nextOrderNo, suggestShortCode, planPerm, planLimit, monthStartStr, quotaStartOf, monthOrdersUsed, activeZoneCount,
  planOrdersUsed, getPlan, expirePlan, syncSubscription, subscriptionInfo, activatePlan, PLAN_WINDOW_COLS, pick,
  logStatus, notify, orderCtx, notifyMerchantUsers, notifyCustomer, orderLabel, computeTotals, preferredPctFor,
  nowStr: T.nowStr, nowExact: T.nowExact, todayStr: T.todayStr,
};
