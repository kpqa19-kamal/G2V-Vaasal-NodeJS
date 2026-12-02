"use strict";
/* Vaasal — Express application: API routes + the static front-end (same origin, like the FastAPI app). */
const path = require("path");
const fs = require("fs");
const express = require("express");
const config = require("./config");
const { db } = require("./db");
const { errorHandler, wrap } = require("./lib/http");
const { decodeToken } = require("./lib/auth");
const settings = require("./lib/settings");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.json({ limit: "12mb" }));

  // CORS: same as the FastAPI app (allow_origins=["*"], no credentials)
  app.use((req, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,PATCH,OPTIONS");
      res.set("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] || "*");
      return res.sendStatus(200);
    }
    next();
  });

  // front-end files are revalidated on every load so a release is picked up on a normal refresh
  app.use((req, res, next) => {
    const p = req.path;
    if (p === "/" || p === "/index.html" || p === "/styles.css" || p.startsWith("/js/") || p.startsWith("/assets/")) res.set("Cache-Control", "no-cache");
    next();
  });

  // maintenance mode (Settings → Application): only Super Admin / Admin may use the API
  const OPEN = ["/api/config/public", "/api/health", "/api/auth/"];
  app.use(wrap(async (req, res, next) => {
    const p = req.path;
    if (p.startsWith("/api/") && !OPEN.some((o) => p.startsWith(o))) {
      const g = await settings.get(db, "general");
      if (g.maintenance_mode) {
        const tok = (req.headers.authorization || "").split(" ").pop();
        const payload = tok ? decodeToken(tok) : null;
        if (!payload || !["admin", "superadmin"].includes(payload.role)) {
          return res.status(503).set("X-Maintenance", "1").json({ detail: g.maintenance_message || "Under maintenance" });
        }
      }
    }
    next();
  }));

  app.get("/api/health", (req, res) => res.json({ status: "ok", service: "vaasal", runtime: "node", time: new Date().toISOString() }));
  app.get("/api/config/public", wrap(async () => settings.publicConfig(db)));

  for (const r of require("./routes")) app.use(r);

  // unknown API paths: JSON 404 (never the HTML page)
  app.use("/api", (req, res) => res.status(404).json({ detail: "Not Found" }));

  // static front-end
  const send = (file, type) => (req, res) => res.type(type).sendFile(path.join(config.ROOT, file));
  app.get(["/", "/index.html"], send("index.html", "html"));
  app.get("/styles.css", send("styles.css", "css"));
  app.use("/js", express.static(path.join(config.ROOT, "js"), { etag: true }));
  if (fs.existsSync(path.join(config.ROOT, "assets"))) app.use("/assets", express.static(path.join(config.ROOT, "assets"), { etag: true }));
  fs.mkdirSync(config.UPLOAD_DIR, { recursive: true });
  app.use("/uploads", express.static(config.UPLOAD_DIR, { etag: true, maxAge: "7d" }));

  app.use((req, res) => res.status(404).json({ detail: "Not Found" }));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
