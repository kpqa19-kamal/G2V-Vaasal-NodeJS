# Vaasal · G2V — Grocery to your doorstep
**மளிகை உங்கள் வாசலுக்கு** — a multi-merchant grocery ordering platform with customer, merchant, delivery and admin modules.
Stack: **FastAPI + SQLite** backend, **vanilla JS** front-end (no build step). The backend also serves the front-end, so everything runs from one origin.

## Run it
```bash
cd backend
./run.sh            # creates the venv, installs deps, seeds on first run, starts on :8000
```
Open **http://127.0.0.1:8000** (Swagger at `/docs`). Existing databases are upgraded in place on start-up (`migrate.py`); nothing is deleted.

Re-seed from scratch (wipes data): `cd backend && .venv/bin/python seed.py`

## Sign in
The login page has four categories: **Customer** (default), **Merchant** (owners and their staff), **Delivery Partner** and **Admin** (Super Admin and Admin). Each has its own login and a **Register** link below the form (deep links `#/login/<role>`, `#/register/<role>`):
- Customer: public registration. Merchant: merchant registration (Terms & Conditions required).
- Delivery Partner: no public registration; the page explains that an authorised **Merchant** registers partners (Merchant → Delivery).
- Admin: no public registration; only the **Super Admin** creates Admin accounts.
- Staff are registered by their Merchant (Merchant → Staff) and sign in through the Merchant category. OTP login is available for Customer / Merchant / Delivery Partner only; admins always use their password. Suspended accounts cannot sign in and their tokens stop working at once.
Account recovery (Forgot Username / Password) is unchanged and now also signs the user out everywhere.
Seed accounts (password `vaasal123`): `divya@vaasal.app` (customer), `karthik@annam.store` (merchant), `staff@annam.store` (staff of Annam Fresh Mart), `mani@vaasal.app` (delivery), `admin@vaasal.app` (**Super Admin**), `catalog@vaasal.app` (Admin with catalogue permissions only).

## Roles and permissions (RBAC)
| Role | Can do |
|---|---|
| Super Admin | Everything: Admin accounts and their permissions, staff of any merchant, merchants, customers, delivery partners, master catalogue, categories, subscriptions/plans, GST and payment settings, role permissions, account status, transactions, reports, audit log |
| Admin | Only what Super Admin granted per account: catalogue view/manage, categories, merchants view/manage, customers, delivery partners, orders, reports, transactions |
| Merchant | Own store: products (add / edit / import), orders, delivery, bills and payments, staff, delivery partners, subscription, settings |
| Staff | Linked to one merchant, **read-only**: orders, bills, payment records, delivery tracking. Cannot add/edit/delete products, change price or stock, pay, change settings, or see another merchant |
| Delivery Partner | Registered by (and linked to) one merchant; sees and updates only assigned deliveries |
| Customer | Shop, order, track |
Enforcement is on the server (`backend/rbac.py`, `deps.require_role` / `require_perm`); the UI only hides what a role cannot do. Staff are blocked from write endpoints and from any data outside their merchant (other stores' orders return 404). Staff can never be granted product, payment or settings permissions, even through the role-permission editor. Every administrative change is written to the audit log (`audit_logs`).

## Master Product Catalogue
Super Admin / authorised Admins manage a central catalogue (SKU, name, Tamil name, brand, description, category / subcategory, unit, tax, image, active flag) with search, category / subcategory / brand filters and pagination. A merchant's **Add product** offers **Import from Master Catalogue** (search, select one or many, bulk import, set own price and stock) or **Add individual product**. Imports are merchant-owned records linked by `master_id` (and `product_imports`); a master product can be imported once per merchant; master-owned fields (name, unit, brand, tax, ...) are locked on the merchant copy; merchants cannot edit master records. Deleting a master product keeps merchants' copies and only removes the link.

## Product search & browsing (Android-first)
Customers get a bottom navigation bar (Home · Categories · Search · Cart · Account) on phones and small tablets. **Search** has a sticky search bar (Android search keyboard), autocomplete (product names, brands, categories), recent searches, recently viewed, trending products, category chips, a filter sheet (brand, price range, availability), sorting (relevance, price low/high, newest, name), "search all nearby stores", infinite scroll with a "Show more" fallback, and a product details page (`#/product/<id>`) with the seller. **Categories** lists categories with counts and brands. **Account** shows profile, default address and favourite store.
All of it is served by `catalog_api.py`: `GET /api/products/search` (SQL filtering, sorting and pagination, optional facets), `/api/products/suggest`, `/api/products/trending`, `/api/products/{id}`, `GET /api/merchants/me/products` (the merchant's own products with private cost and own SKU), and cached thumbnails at `/thumbs/{120|240|480}/<file>`. Images use `loading="lazy"`; suggestions and trending are cached on the server for 30–60 s and search results for 20 s in the browser.
**Tile / List view** (`js/views/productlist.js`) is one reusable component used by the customer shop and search, the merchant My Products and Master Catalogue import, and the Admin / Super Admin Master Catalogue. Tile shows 2 / 3 / 4–5 products per row (phone / tablet / desktop); List shows image, name, brand, description, price, stock and Add to Cart on one row. The choice is remembered for the browser session and switching never refetches or clears the query, filters or selection.
**Master Catalogue for merchants** (Products → Add product → *Add Product from Master Catalogue*): live data from `/api/master/products` with search by name / SKU / brand / description, category, subcategory and brand filters, sorting, pagination, Select all / Deselect all / "Select all N matching", single import (pre-filled, read-only master data; selling price, MRP, purchase price, stock, own SKU), bulk import with a review step, a confirmation dialog and a success / skipped summary. Imports create merchant-owned products linked by `master_id` and `product_imports`; a master product can be imported once per merchant (deleting the merchant product lets it be imported again); merchants can never change master records.
**Orders date filter**: From / To dates with Today / 7 days / 30 days shortcuts for customers, merchants, staff and in the Admin Orders tab (`GET /api/orders?date_from=&date_to=`).
Tests: `cd backend && .venv/bin/python tests/catalog_test.py`.

## Rounding and GST
Every calculated amount is a whole-rupee round-off value (discounts, order tax, subscription base, CGST/SGST/IGST and the payable total). **GST applies to subscription payments only**, never to product prices or customer orders (orders keep each product's own tax %). The total rate (default 18 %) is split into **CGST + SGST** (default 9 % + 9 %, split configurable) when the merchant's state equals the platform's state, or charged as **IGST** when it differs (place of supply = merchant state, set in Store profile or taken from the PIN code). Checkout, payment history, admin tables and PDF/on-screen invoices show Subscription base amount, CGST, SGST (or IGST), total GST and final payable; the breakup is stored with each payment and old invoices never change. Super Admin edits the total rate, CGST share, platform state and GSTIN under Settings. Examples: Starter monthly 499 + 45 + 45 = 589; 3 months 1,497 − 150 = 1,347 + 121 + 121 = 1,589.

## What's in this version
- **Merchant**: dashboard with clickable order widgets (Total / New / Pending / Confirmed / Processing / Out for delivery / Completed / Cancelled) that deep-link to `#/orders?status=…`; order list with search + PIN filter; full order detail (customer, items, qty, price, tax, delivery, total), status actions, delivery-partner assignment, payment marking; products with **English → Tamil auto-translation** (editable, never overwrites manual edits; validated), images and GST; customers / delivery partners limited to the store's service area; store profile (logo, GSTIN, UPI, radius, extra PINs, delivery fee/ETA); subscription page.
- **Customer**: location (PIN or GPS) → stores within 10 km (5/10/15/25/50 selectable) with distance + availability, default store (favourite → nearest available), change store manually, clear message when none; product cards with image, English + Tamil names (EN / தமிழ் / Both), stock, **Add to Cart**, quantity steppers, cart bar; checkout with saved addresses (add / edit / delete), validated mobile + address, serviceability check, payment methods, order confirmation (bill copy) and a final **Confirm Order**; My Orders widgets with deep links, detail page, reorder, cancel (before confirmation).
- **Payments**: Cash on Delivery, Card Payment, UPI (Google Pay / PhonePe / Paytm / other app, with sample UPI IDs to pick). Card and UPI go through a **test gateway** — no real money moves; card numbers are never stored. A live gateway must be wired into `extras.gateway_charge` before production (live mode currently refuses to charge).
- **Order numbers**: `VAASAL_<MERCHANT>_<DDMMYYYY>_<SEQ>` e.g. `VAASAL_SGPS_07112026_0001`. Per-merchant, resets daily, allocated with an atomic counter in the same transaction as the order (concurrency tested), unique index as backstop, saved permanently, shown everywhere. Duplicate submits are prevented with idempotency keys.
- **Invoices**: merchant-branded (logo or initials badge, address, contact, GSTIN), **bilingual English + Tamil**, A4 and 80 mm receipt layouts, on-screen preview, print, **PDF download** (Tamil shaped with HarfBuzz + bundled Noto Sans Tamil, SIL OFL), share (Web Share / WhatsApp fallback).
- **Subscriptions** (rules live in `backend/pricing.py` + `backend/billing.py`; the admin edits all values):
  - Plans: **Trial** (free, 30 days), **Starter** ₹499, **Growth** ₹1,499, **Enterprise** ₹4,999 per month (base price, before GST). Each plan has limits for products, orders/month, total orders per plan term, staff, branches, active delivery zones and maximum order value (a number or *Unlimited*).
  - **GST** (default 18%, configurable per plan or for all paid plans at once) is added on top and shown separately. Monthly: `payable = base + GST` (Starter ₹589, Growth ₹1,769, Enterprise ₹5,899).
  - **3 months**: base = monthly × 3 less 10 % (before GST); each amount is rounded to a whole rupee: Starter ₹1,589, Growth ₹4,775, Enterprise ₹15,927. See "Rounding and GST".
  - **Server-side pricing**: checkout takes only `plan_id` + `billing_cycle`; every amount is calculated on the server. Each payment stores gross, discount %/amount, base, GST %/amount, round-off, final amount, plan version and terms version. **Invoices** (`/api/subscription/{id}/invoice[.pdf]`) are rendered from those stored values, so later price or GST changes never alter them.
  - **Versioning**: every admin change to a plan creates a new version (history viewer in Admin → Subscription Plans). Payments record the version they were bought on.
  - **Enforced limits**: products, total orders (plan ends at validity or this total, whichever is first), orders per calendar month (new orders pause until next month), maximum single-order value, and **active delivery zones**. Only active zones count; a zone removed from the list becomes inactive (kept, free, can be re-enabled). Merchants can't open zones beyond the limit, but editing/swapping existing zones needs no extra capacity. The staff limit is now enforced when a merchant registers staff; branch limits are stored and displayed only.
  - **Terms & Conditions**: versioned text managed by the admin (Admin → Terms & Conditions). Merchants must accept the current version to register and before buying or renewing a plan; every acceptance (who, when, version, where) is stored. Publishing a new version notifies merchants and asks them to accept again. The bundled text is a starting draft: have it reviewed by your legal adviser.
  - **Paying by UPI transfer**: Admin → Payment settings holds the platform **UPI ID** (and optionally an uploaded QR image). Merchants then get a "Pay to G2V-Vaasal" option in the payment dialog: a QR with the exact amount (drawn on the server), the UPI ID, an "Open UPI app" link and a field for the UPI reference (UTR). The payment waits as *Awaiting verification* until Admin approves it in Subscription payments (the plan starts and the invoice is issued then) or rejects it with a reason. A UTR can't be reused. The card/UPI-ID options remain the built-in test gateway.
  - Plan ends at validity or total-order limit (whichever is first); while expired customers can't order and product editing is locked; renewing starts a fresh quota. Card/UPI use the test gateway.
- **Merchant payment settings**: Merchant console → **Payment settings** holds the store's own **UPI ID** (same value as in Store profile), an optional **QR image** and a message for customers. On an online-paid order the customer sees a QR with the exact amount (`GET /api/orders/{id}/pay-info`, readable only by that customer, the store and the admin), and the merchant marks the order paid; the page also lists online orders still awaiting payment confirmation.
- **Checkout "Scan QR Code"**: stores that have a UPI ID or QR (Merchant → Payment settings) get a fourth payment option. The customer sees the store's QR with the exact bill amount (`GET /api/merchants/{id}/pay-qr?amount=`), the UPI ID (copy / open UPI app) and the store's message, pays in their own UPI app, then enters the UPI reference (UTR). The order is placed with payment *pending* and the UTR saved; the store checks it and marks the payment received. A UTR can't be reused for another order, and stores without a UPI ID / QR don't offer the option.
- **Delivery methods**: customers choose **Home delivery** or **Store pickup** at checkout (merchant can switch pickup off in Store profile). Pickup: no address needed, no delivery charge, no rider; statuses read "Ready for pickup" / "Picked up"; invoices show "Store pickup".
- **PIN-code model**: `pincodes` reference table, `service_areas` (merchant / rider ↔ PIN), lat/lng where available with PIN-centroid then PIN fallback. Orders, customers, riders and assignments are scoped by role and service area.
- **Notifications**: bell with unread count — new order (merchant), confirmed / processing / dispatched / delivered / cancelled (customer).
- **Admin**: merchants (PIN, short code, plan dates), plans (validity, permissions), delivery agents, **customers with edit / delete** (delete is blocked while orders are in progress; completed orders stay on record), orders, subscription payments — all with PIN filters.
- The "Delivery in 30 mins" claim is removed everywhere. A delivery time is shown only if the merchant configures one.

## Branding
Logo mark: green arch with gold dots, "G2V" lettering (the 2 in gold) and a gold base bar (`assets/vaasal-mark.svg`, lock-up in `assets/vaasal-logo.svg`; both are SVG redraws of the supplied logo). To use the original artwork, drop the file into `assets/` and point `UI.icons.logo` / the favicon at it. Palette: green `#1b6b3c`, gold `#f5b120`, cream `#fff6e0`. Payment logos in `assets/pay/` are stylised stand-ins; replace with official brand assets before launch.

## Architecture
```
index.html, styles.css, assets/
js/  api.js · store.js (cache + routing) · components.js · invoice.js · app.js
     views/ auth · customer · orders (shared list/detail) · merchant · subscription · rider · admin
backend/
  main.py        auth, merchants, products, riders, orders, static serving
  extras.py      stores/nearby, addresses, payments, translate, uploads, notifications, subscriptions, invoices
  models.py · schemas.py · migrate.py · services.py · geo.py · translate.py · invoice.py · deps.py · seed.py
  fonts/         Noto Sans Tamil (OFL)
  tests/smoke_test.py
```
Only `index.html`, `styles.css`, `/js`, `/assets` and `/uploads` are served — backend source and the database are not exposed.

## Tests
With the server running: `cd backend && .venv/bin/python tests/smoke_test.py` (creates throw-away users/orders; afterwards run `.venv/bin/python tests/cleanup_test_data.py`, because test orders count toward a store's monthly order cap). It covers auth/roles, translation + validation, PIN/distance filtering, serviceability, payments, order numbering + concurrency, idempotency, status flow, notifications, invoices/PDF, admin customer management, subscriptions, stock restore.

## RBAC tests
`cd backend && .venv/bin/python tests/rbac_test.py` (server running) covers login categories, registration rules, staff restrictions, merchant isolation, delivery flow, admin permissions, master catalogue CRUD, imports, CGST/SGST/IGST and cleans up after itself.

## Migration notes
Start-up migration is additive: new tables (`role_permissions`, `user_permissions`, `audit_logs`, `categories`, `subcategories`, `master_products`, `product_imports`), new columns (users status/token_version/created_by, products master_id/sku/brand/description/subcategory, merchants state, subscription_payments tax breakup) and a unique index so a merchant imports a master product once. The existing `admin@vaasal.app` becomes the Super Admin; other existing admins keep full admin permissions; the master catalogue is seeded once from products already sold; the `Delivery partners` registered before this release with no merchant remain available as legacy platform partners.

## Platform release: user management, settings, address-first, sequenced checkout
- **Login by mobile or email**: one field ("Mobile Number / Email Address") auto-detects the type. Mobiles are normalised (last 10 digits, `users.phone_norm`, indexed). Show/Hide password, Remember Me (30-day session, otherwise 1 day), Forgot Password (OTP for mobile, OTP/link for email). Wrong category gives 403, bad credentials 401, a mobile shared by several accounts 409 (use email). Suspended or inactive accounts are refused. Password policy: 8+ characters with a letter and a number.
- **Super Admin → User Management** (`/api/superadmin/users`): register, view, edit, activate / deactivate / suspend, delete, reset password, search, filter by category / status / registration date, registration history. Only the Super Admin can create Admin or Super Admin accounts. Mobile and email are unique, staff are linked to a merchant, and every action is audit-logged.
- **Super Admin → Settings** (`/api/superadmin/settings`): Payment Gateway, WhatsApp, SMS, Email, Google Maps, Application General, Tax & Subscription, Delivery. Each section has Save / Cancel, Test Connection, an enable switch and change history. Secrets are Fernet-encrypted at rest (key from `VAASAL_SETTINGS_KEY`, otherwise derived from the app secret), never returned to the browser (masked) and logged in history only as "changed" / "cleared". Settings drive the real services: payment methods offered, OTP / order notifications (`notifier.py`, logged in `notification_log`), geocoding fallback, currency / maintenance mode, GST / invoice prefix and footer, delivery fee, free-delivery threshold, home-delivery switch.
- **Customer name fix**: orders now take the customer's name, mobile and email from the authenticated account (the old front-end draft leaked the previous user's name and the API trusted it). Orders store `customer_id`, `customer_phone`, `city`, `state`, `landmark`; a migration repaired historical orders.
- **PIN serviceability**: `GET /api/serviceability/pin/{pin}` checks real active merchants that serve the PIN (several allowed). The "Area is not in our directory" warning no longer appears when a merchant serves the PIN; otherwise "Currently, no merchants are available for this PIN Code."
- **Address first**: a customer without an address is sent to Add Address; addresses (Home / Office / Other, default, edit, delete, select) are validated server-side, and products are only shown for merchants serving the selected PIN.
- **Checkout**: Step 1 Delivery Information, Step 2 Payment Method, Step 3 Order Details, Step 4 Pay Now (last on the page; "Place Order" for COD). Idempotency key plus a client guard prevent duplicate orders and payments.
- **Not implemented / limits**: net banking and wallets; live capture through Razorpay / Stripe (Test Connection and the signed `POST /api/webhooks/payment` only); WhatsApp / SMS / Email connection tests need real credentials.
- **Tests**: `tests/platform_test.py` (settings, encryption, users, login, serviceability, name fix) joins `smoke_test.py`, `rbac_test.py` and `catalog_test.py`. Run `tests/cleanup_test_data.py` afterwards.
- **DB migrations (additive)**: `users.phone_norm`, `users.username`; `addresses.state/landmark`; `orders.customer_id/customer_phone/city/state/landmark`; tables `app_settings`, `settings_history`, `notification_log`; indexes `ix_users_phone_norm`, `ux_users_username`.

## CR-11 release
Preferred Customers, widget dashboards (Super Admin + Merchant) with clickable figures, staff *Manage orders* permission, customer *Place order* permission, merchant Unsubscribe portal, address-first customer landing, plan-based commission with subscription points (1 point = ₹1), monthly sales reports (auto at 23:59 IST on the last day of the month), order archival / retention, and background jobs (`backend/scheduler.py`). Full documentation: [docs/CR-11.md](docs/CR-11.md). Tests: `backend/tests/cr11_test.py`.
