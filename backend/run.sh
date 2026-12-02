#!/usr/bin/env bash
# Vaasal backend — one-shot setup & run.
set -e
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  echo "Creating virtualenv..."
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/pip install -r requirements.txt
fi

# Seed the DB if it doesn't exist yet.
if [ ! -f "vaasal.db" ]; then
  echo "Seeding database..."
  .venv/bin/python seed.py
fi

# Local only by default. For phone testing on the same Wi-Fi:  VAASAL_HOST=0.0.0.0 ./run.sh
HOST="${VAASAL_HOST:-127.0.0.1}"
echo "Starting Vaasal on http://$HOST:8000 ..."
exec .venv/bin/python -m uvicorn main:app --host "$HOST" --port 8000
