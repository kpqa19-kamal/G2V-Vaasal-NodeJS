# Vaasal — going live: system requirements and deployment

## 1. Server

| Item | Minimum | Recommended (up to ~50 stores, a few thousand orders / month) |
|---|---|---|
| OS | Ubuntu 22.04 / 24.04 LTS (any 64-bit Linux) | Ubuntu 24.04 LTS |
| CPU | 1 vCPU | 2 vCPU |
| RAM | 1 GB | 2 GB |
| Disk | 10 GB SSD | 20–40 GB SSD (database, product images, backups) |
| Python | 3.9 | 3.11 or 3.12 |
| Network | Public IP, ports 80 and 443 open | same + static IP |

Typical hosts: AWS Lightsail / EC2 (t3.small), DigitalOcean, Hostinger VPS, Azure B1ms. Shared hosting (cPanel PHP) is not suitable: the app is a Python service.

The app is one process: FastAPI serves the API **and** the web front-end (no Node.js, no build step). Data is in SQLite (`backend/vaasal.db`); uploaded images in `backend/uploads/`.

## 2. Software

* Python 3 with `venv` and `pip` (`sudo apt install python3 python3-venv python3-pip`)
* Python packages: `backend/requirements.txt` (FastAPI, Uvicorn, SQLAlchemy, Pydantic, ReportLab, Pillow, cryptography, uharfbuzz)
* Nginx (reverse proxy + HTTPS) and Certbot (free Let's Encrypt certificate)
* `sqlite3` command-line tool (backups / maintenance)
* systemd (keeps the app running and restarts it on reboot)

## 3. Domain, HTTPS and accounts you need

* A domain, e.g. `vaasal.in` / `app.vaasal.in`, with an A record pointing to the server IP.
* HTTPS is required (login tokens, payments, phone browsers' location permission).
* Optional integrations (Super Admin → Settings):
  * WhatsApp Cloud API (Meta Business account, registered number, Phone Number ID, access token, approved templates)
  * SMS gateway (MSG91 / TextLocal / other) for OTP
  * SMTP e-mail (Gmail Workspace, Zoho, SES…)
  * Google Maps API key (geocoding fallback)
  * Payment gateway (Razorpay / Stripe). **Live card / UPI capture is not integrated yet**; the built-in test gateway must not be used for real money. Cash on Delivery and the store's own UPI / QR work today.

## 4. Environment variables (set in the systemd unit, never in code)

| Variable | Required | Purpose |
|---|---|---|
| `VAASAL_SECRET` | **yes** | Signs login tokens. Long random value (`openssl rand -hex 32`). Changing it signs everyone out. |
| `VAASAL_SETTINGS_KEY` | **yes** | Encrypts saved integration secrets. Keep it safe and constant; losing it means re-entering all API keys. |
| `VAASAL_HOST` | yes | `127.0.0.1` behind Nginx |
| `VAASAL_DEMO_OTP` | **yes = 0** | `0` stops showing OTP codes on screen (live). |
| `VAASAL_PAYMENT_MODE` | yes = `live` | Refuses the test card / UPI gateway. |
| `VAASAL_SCHEDULER` | optional | `1` (default) runs month-end reports, retention and subscription checks. Keep it on in exactly one process. |

## 5. Install (Ubuntu)

```bash
sudo adduser --system --group vaasal
sudo mkdir -p /opt/vaasal && sudo chown vaasal: /opt/vaasal
# copy the project folder to /opt/vaasal (scp / rsync / git), without backend/.venv
cd /opt/vaasal/backend
sudo -u vaasal python3 -m venv .venv
sudo -u vaasal .venv/bin/python -m pip install --upgrade pip
sudo -u vaasal .venv/bin/python -m pip install -r requirements.txt
```

To move the current data: stop the app on the Mac, copy `backend/vaasal.db` and `backend/uploads/` to the server. (Do not copy `vaasal.db-wal` / `-shm` while the app runs. Use `sqlite3 vaasal.db ".backup vaasal-live.db"` instead.) Use the **same** `VAASAL_SETTINGS_KEY` as on the Mac if you keep the saved integration secrets; otherwise re-enter them in Settings.

`/etc/systemd/system/vaasal.service`:

```ini
[Unit]
Description=Vaasal
After=network.target

[Service]
User=vaasal
WorkingDirectory=/opt/vaasal/backend
Environment=VAASAL_SECRET=change-me-long-random
Environment=VAASAL_SETTINGS_KEY=change-me-long-random
Environment=VAASAL_DEMO_OTP=0
Environment=VAASAL_PAYMENT_MODE=live
ExecStart=/opt/vaasal/backend/.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8000 --workers 1 --proxy-headers
Restart=always

[Install]
WantedBy=multi-user.target
```

Use **one** worker: SQLite has a single writer, and the scheduler should run once.

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now vaasal
```

Nginx (`/etc/nginx/sites-available/vaasal`):

```nginx
server {
    server_name app.vaasal.in;
    client_max_body_size 8m;            # product image uploads
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/vaasal /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d app.vaasal.in
```

## 6. Before opening to the public

* Change the Super Admin password(s); remove test / demo accounts.
* Set the app name, support contact, GST state / GSTIN, invoice prefix (Settings).
* Set merchant Terms & Conditions, plans and prices, commission rates.
* Firewall: `sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable`.
* Server time zone: `sudo timedatectl set-timezone Asia/Kolkata` (orders and month-end reports use IST).

## 7. Backups and operations

* Daily database backup (cron), keep 30 days, copy off the server:
  `sqlite3 /opt/vaasal/backend/vaasal.db ".backup /var/backups/vaasal/vaasal-$(date +%F).db"`
* Back up `backend/uploads/` too (product and store images).
* Logs: `journalctl -u vaasal -f`. Health check: `https://app.vaasal.in/api/health`.
* Updates: stop the service, back up the DB, replace the code, `pip install -r requirements.txt`, start. Database migrations run automatically on start.

## 8. When to move beyond this setup

SQLite on one server is fine for a single region and moderate traffic. Plan a move to PostgreSQL and object storage for images if you expect many concurrent stores, need several app servers, or need managed high availability. That requires code changes.
