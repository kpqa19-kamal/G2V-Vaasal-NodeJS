"use strict";
/* Vaasal — Node.js server entry point (npm start).
   1. migrations (idempotent)  2. first-run seed when the database is empty  3. HTTP server  4. scheduler */
const config = require("./config");
const { db } = require("./db");
const { migrate } = require("./db/migrate");
const { createApp } = require("./app");

async function start() {
  await migrate();
  try {
    const seed = require("./db/seed");
    await seed.ensureBaseData(db);
  } catch (e) {
    if (e.code !== "MODULE_NOT_FOUND") throw e;
  }
  const app = createApp();
  const server = app.listen(config.PORT, config.HOST, () => console.log(`[vaasal] Node server on http://${config.HOST}:${config.PORT}`));
  try {
    const scheduler = require("./jobs/scheduler");
    if (config.SCHEDULER) scheduler.start();
  } catch (e) {
    if (e.code !== "MODULE_NOT_FOUND") throw e;
  }
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

start().catch((e) => { console.error("[vaasal] start-up failed:", e); process.exit(1); });
