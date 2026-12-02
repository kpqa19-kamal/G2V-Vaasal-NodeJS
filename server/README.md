# Vaasal server — Node.js + MySQL (migration in progress)

Replacement for the Python/FastAPI backend in `../backend`, with the **same API paths and JSON**, so the
front-end (`../index.html`, `../js`, `../styles.css`) is unchanged. Data moves from SQLite to MySQL / MariaDB.

## Run (development)

```bash
cd server
npm install
cp .env.example .env        # set DB_* and secrets
npm run migrate             # create / upgrade tables
node tools/import_sqlite.js ../backend/vaasal.db   # one-off: copy the Python app's data
npm start                   # http://localhost:8000
```

Environment: `DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME` (MySQL), `PORT`, `VAASAL_SECRET` (keep the Python value so
existing sessions stay valid), `VAASAL_SETTINGS_KEY` (same value as Python so saved API keys still decrypt),
`VAASAL_DEMO_OTP`, `VAASAL_PAYMENT_MODE`, `VAASAL_SCHEDULER`.

## Compatibility already verified

* password hashes (PBKDF2-SHA256) and login tokens: Python <-> Node both directions
* encrypted settings secrets (Fernet): Python <-> Node both directions
* SQLite -> MySQL import of a full database (38 tables, row counts checked; Tamil text, JSON, booleans)
* append-only triggers on the points ledger and commission transactions (MySQL 8.4)

## Migration status

| Phase | Python module(s) | Status |
|---|---|---|
| 1 Foundation | database, auth, deps, rbac, geo, services, settings (read), identity | **done** |
| 1 Auth API | main.py auth (login, signup, me, profile, OTP) | **done** |
| 2 Catalogue & stores | main.py merchants/products/riders, catalog_api, extras (stores, addresses, uploads, notifications, pincodes), serviceability, translate | to do |
| 3 Orders & checkout | main.py orders, payments, invoices (PDF + Tamil), billing (terms, plans, subscriptions, GST) , pricing | to do |
| 4 Admin & settings | admin_api, user_admin, settings_api / settings senders, notifier, recovery | to do |
| 5 CR-11 | ledger, reports, retention, scheduler, cr_api | to do |
| 6 Acceptance | all Python test suites run green against the Node server; cut-over docs | to do |

The Python backend stays the production server until phase 6 passes.
