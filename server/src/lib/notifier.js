"use strict";
/* Vaasal — outbound messages (WhatsApp / SMS / e-mail). Port of backend/notifier.py.
   PHASE 1: OTP channel selection and TTL are ported; sending is completed together with the
   settings senders (settings_service.send_sms / send_whatsapp / send_email) in phase 4.
   Until then every external message is recorded in notification_log as "skipped". */
const settings = require("./settings");
const T = require("./time");
const { db: pool } = require("../db");

const render = (tpl, ctx) => String(tpl || "").replace(/\{(\w+)\}/g, (m, k) => (ctx && ctx[k] !== undefined ? String(ctx[k]) : m));

async function log(d, channel, event, to, status, detail = "") {
  await d.insert("notification_log", { channel, event, recipient: to, status, detail: String(detail || "").slice(0, 300), created_at: T.nowStr() });
}

async function channelsForOtp(d, kind) {
  if (kind === "phone") {
    const ch = [];
    if ((await settings.enabled(d, "whatsapp")) && (await settings.get(d, "whatsapp")).send_otp) ch.push("whatsapp");
    if ((await settings.enabled(d, "sms")) && (await settings.get(d, "sms")).send_otp) ch.push("sms");
    return ch;
  }
  if (kind === "email" && (await settings.enabled(d, "email")) && (await settings.get(d, "email")).send_otp) return ["email"];
  return [];
}

async function otpTtlSeconds(d) {
  return parseInt((await settings.get(d, "sms")).otp_expiry_minutes, 10) * 60;
}

function sendOtp(kind, value, code, minutes) {
  setImmediate(async () => {
    try { await log(pool, kind === "phone" ? "sms" : "email", "otp", value, "skipped", "sender not yet ported to Node"); } catch (e) { /* ignore */ }
  });
}

async function fanout(d, user, event, title, body, ctx) { /* phase 4 */ }
function notifyAccount(user, subject, text, event = "account") { /* phase 4 */ }

module.exports = { render, channelsForOtp, otpTtlSeconds, sendOtp, fanout, notifyAccount };
