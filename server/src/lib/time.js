"use strict";
/* Vaasal — date/time helpers. The Python app used the server's local clock (IST on the Vaasal Mac);
   hosted servers usually run in UTC, so every timestamp here is computed in Asia/Kolkata explicitly. */
const TZ = "Asia/Kolkata";
const FMT = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

// parts of `d` (a Date, default now) in IST: {y, m, d, H, M, S, ms}
function ist(d) {
  d = d || new Date();
  const p = Object.fromEntries(FMT.formatToParts(d).filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour, M: +p.minute, S: +p.second, ms: d.getMilliseconds() };
}
const pad = (n, w = 2) => String(n).padStart(w, "0");

const todayStr = (d) => { const t = ist(d); return `${t.y}-${pad(t.m)}-${pad(t.d)}`; };                         // 2026-12-02
const nowStr = (d) => { const t = ist(d); return `${t.y}-${pad(t.m)}-${pad(t.d)} ${pad(t.H)}:${pad(t.M)}`; };     // 2026-12-02 16:05
const nowSec = (d) => { const t = ist(d); return `${t.y}-${pad(t.m)}-${pad(t.d)} ${pad(t.H)}:${pad(t.M)}:${pad(t.S)}`; };
const nowExact = (d) => { const t = ist(d); return `${nowSec(d)}.${pad(t.ms, 3)}000`; };                       // microseconds like Python
const dayKey = (d) => { const t = ist(d); return `${pad(t.d)}${pad(t.m)}${t.y}`; };                               // DDMMYYYY (order numbers)
const monthStr = (d) => { const t = ist(d); return `${t.y}-${pad(t.m)}`; };

// calendar dates as "YYYY-MM-DD" strings (no time zone involved)
function parseDate(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? s : null;
}
function addDays(s, n) {
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
function daysBetween(a, b) {               // b - a in whole days
  const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

module.exports = { TZ, ist, pad, todayStr, nowStr, nowSec, nowExact, dayKey, monthStr, parseDate, addDays, daysBetween };
