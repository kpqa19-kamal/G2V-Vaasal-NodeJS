#!/bin/bash
# Double-click to start Vaasal (macOS). Sets up on first run, applies messaging.env, starts the server, opens the browser.
# Phone testing on the same Wi-Fi is on by default; set VAASAL_HOST=127.0.0.1 to keep it local only.
cd "$(dirname "$0")" || exit 1
ROOT="$(pwd)"
PORT=8000
export VAASAL_HOST="${VAASAL_HOST:-0.0.0.0}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required. Install it from https://www.python.org/downloads/ and run this file again."
  read -r -p "Press Enter to close..."; exit 1
fi

cd "$ROOT/backend" || exit 1
if [ ! -d ".venv" ]; then
  echo "First run: creating the virtual environment..."
  python3 -m venv .venv && .venv/bin/python -m pip install --upgrade pip && .venv/bin/python -m pip install -r requirements.txt \
    || { echo "Setup failed."; read -r -p "Press Enter to close..."; exit 1; }
fi
if [ ! -f "vaasal.db" ]; then
  echo "Seeding the database..."
  .venv/bin/python seed.py
fi

# Apply WhatsApp settings (OTP + merchant order alerts) from messaging.env, if it has credentials.
.venv/bin/python configure_messaging.py

# Stop an older copy still holding the port.
OLD="$(lsof -ti tcp:$PORT 2>/dev/null)"
if [ -n "$OLD" ]; then echo "Stopping the previous server on port $PORT..."; kill $OLD 2>/dev/null; sleep 1; fi

IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)"
echo
echo "Vaasal is starting:"
echo "   This Mac : http://127.0.0.1:$PORT"
[ -n "$IP" ] && [ "$VAASAL_HOST" = "0.0.0.0" ] && echo "   Phone    : http://$IP:$PORT  (same Wi-Fi)"
echo "Close this window or press Ctrl+C to stop."
echo

( for _ in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/config/public" && { open "http://127.0.0.1:$PORT"; break; }; sleep 0.5; done ) &

exec .venv/bin/python -m uvicorn main:app --host "$VAASAL_HOST" --port $PORT
