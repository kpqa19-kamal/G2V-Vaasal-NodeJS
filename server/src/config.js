"use strict";
/* Vaasal — configuration from environment variables (optionally a .env file next to package.json).
   On Hostinger set them under the Node.js app's "Environment variables". */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");          // project root: index.html, js/, styles.css, assets/
const SERVER_DIR = path.resolve(__dirname, "..");

(function loadDotEnv() {
  const f = path.join(SERVER_DIR, ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
})();

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d);

module.exports = {
  ROOT,
  SERVER_DIR,
  UPLOAD_DIR: env("VAASAL_UPLOAD_DIR", path.join(ROOT, "backend", "uploads")),
  PORT: +env("PORT", 8000),
  HOST: env("VAASAL_HOST", "0.0.0.0"),
  SECRET: env("VAASAL_SECRET", "vaasal-dev-secret-change-me"),
  SETTINGS_KEY: env("VAASAL_SETTINGS_KEY", ""),
  DEMO_OTP: env("VAASAL_DEMO_OTP", "1") !== "0",
  PAYMENT_MODE: env("VAASAL_PAYMENT_MODE", "test"),
  SCHEDULER: env("VAASAL_SCHEDULER", "1") !== "0",
  SCHEDULER_INTERVAL: +env("VAASAL_SCHEDULER_INTERVAL", 60),
  TZ: "Asia/Kolkata",
  db: {
    host: env("DB_HOST", "127.0.0.1"),
    port: +env("DB_PORT", 3306),
    user: env("DB_USER", "vaasal"),
    password: env("DB_PASSWORD", ""),
    database: env("DB_NAME", "vaasal"),
    connectionLimit: +env("DB_POOL", 10),
  },
};
