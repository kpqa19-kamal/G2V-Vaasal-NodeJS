#!/usr/bin/env bash
# Vaasal: one-shot setup on a fresh Ubuntu 22.04 / 24.04 VPS (run as root).
#
#   curl -fsSL https://raw.githubusercontent.com/kpqa19-kamal/g2V-Vaasal/main/deploy/setup_vps.sh -o setup_vps.sh
#   sudo bash setup_vps.sh g2v-vaasal.in you@example.com
#
# Installs Python, Nginx and Certbot; clones the app to /opt/vaasal; creates the `vaasal` systemd service
# (127.0.0.1:8000) behind Nginx; generates VAASAL_SECRET / VAASAL_SETTINGS_KEY once (kept in /etc/vaasal.env);
# turns on HTTPS when the domain already points to this server. Safe to run again (it updates the code).
set -euo pipefail

DOMAIN="${1:?usage: setup_vps.sh <domain> <email-for-certificate>}"
EMAIL="${2:?usage: setup_vps.sh <domain> <email-for-certificate>}"
REPO="${VAASAL_REPO:-https://github.com/kpqa19-kamal/g2V-Vaasal.git}"
APP=/opt/vaasal
ENVF=/etc/vaasal.env

[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "== packages"
apt-get update -y
apt-get install -y python3 python3-venv python3-pip nginx certbot python3-certbot-nginx sqlite3 git ufw
timedatectl set-timezone Asia/Kolkata || true

echo "== app user and code"
id vaasal >/dev/null 2>&1 || adduser --system --group --home "$APP" vaasal
if [ -d "$APP/.git" ]; then
  git -C "$APP" pull --ff-only
else
  rm -rf "$APP" && git clone "$REPO" "$APP"
fi
mkdir -p "$APP/backend/uploads" /var/backups/vaasal
chown -R vaasal:vaasal "$APP"

echo "== python environment"
sudo -u vaasal python3 -m venv "$APP/backend/.venv"
sudo -u vaasal "$APP/backend/.venv/bin/python" -m pip install --upgrade pip -q
sudo -u vaasal "$APP/backend/.venv/bin/python" -m pip install -r "$APP/backend/requirements.txt" -q

echo "== secrets (created once, never overwritten)"
if [ ! -f "$ENVF" ]; then
  cat > "$ENVF" <<EOF
VAASAL_SECRET=$(openssl rand -hex 32)
VAASAL_SETTINGS_KEY=$(openssl rand -hex 32)
VAASAL_DEMO_OTP=0
VAASAL_PAYMENT_MODE=live
EOF
  chmod 600 "$ENVF"
  echo "   created $ENVF (keep a copy of VAASAL_SETTINGS_KEY somewhere safe)"
fi

echo "== systemd service"
cat > /etc/systemd/system/vaasal.service <<EOF
[Unit]
Description=Vaasal
After=network.target

[Service]
User=vaasal
WorkingDirectory=$APP/backend
EnvironmentFile=$ENVF
ExecStart=$APP/backend/.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8000 --workers 1 --proxy-headers
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable vaasal >/dev/null
systemctl restart vaasal

echo "== nginx"
cat > /etc/nginx/sites-available/vaasal <<EOF
server {
    listen 80;
    server_name $DOMAIN www.$DOMAIN;
    client_max_body_size 8m;
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/vaasal /etc/nginx/sites-enabled/vaasal
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

echo "== firewall"
ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null

echo "== daily database backup (02:30, keeps 30 days)"
cat > /etc/cron.d/vaasal-backup <<EOF
30 2 * * * vaasal sqlite3 $APP/backend/vaasal.db ".backup /var/backups/vaasal/vaasal-\$(date +\%F).db" && find /var/backups/vaasal -name 'vaasal-*.db' -mtime +30 -delete
EOF
chown vaasal:vaasal /var/backups/vaasal

echo "== waiting for the app"
for i in $(seq 1 30); do curl -fs http://127.0.0.1:8000/api/health >/dev/null && break; sleep 1; done
curl -fs http://127.0.0.1:8000/api/health && echo || { echo "App did not start: journalctl -u vaasal -n 50"; exit 1; }

echo "== HTTPS"
MYIP=$(curl -fs https://api.ipify.org || true)
DNSIP=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
if [ -n "$MYIP" ] && [ "$MYIP" = "$DNSIP" ]; then
  certbot --nginx --non-interactive --agree-tos -m "$EMAIL" -d "$DOMAIN" -d "www.$DOMAIN" --redirect || \
  certbot --nginx --non-interactive --agree-tos -m "$EMAIL" -d "$DOMAIN" --redirect
  echo "Done: https://$DOMAIN/api/health"
else
  echo "DNS for $DOMAIN points to ${DNSIP:-nothing}, this server is ${MYIP:-unknown}."
  echo "Point the A records (@ and www) to $MYIP, wait a few minutes, then run:"
  echo "  certbot --nginx -m $EMAIL -d $DOMAIN -d www.$DOMAIN --redirect"
  echo "Meanwhile the app answers on http://$MYIP/"
fi
echo
echo "Copy your data (optional, from your Mac):"
echo "  scp backend/vaasal.db root@$MYIP:$APP/backend/ && scp -r backend/uploads root@$MYIP:$APP/backend/"
echo "  then on the server: chown -R vaasal:vaasal $APP/backend && systemctl restart vaasal"
