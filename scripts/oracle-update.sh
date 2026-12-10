#!/usr/bin/env bash
# Update UniSched on the server to the latest version from GitHub.
#   bash scripts/oracle-update.sh
# Keeps .env and the database (they are not in GitHub).
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

DB="$(grep '^DB_FILE=' .env 2>/dev/null | cut -d= -f2- || true)"
if [ -n "$DB" ] && [ -f "$DB" ]; then
  cp "$DB" "$DB.before-update"
  echo "Backed up the database to $DB.before-update"
fi

echo "==> Getting the latest code"
git pull --ff-only
echo "==> Installing packages"
npm ci --omit=dev --no-audit --no-fund
echo "==> Restarting"
sudo systemctl restart unisched
sleep 3
if curl -fsS --max-time 5 http://localhost:3000/api/health >/dev/null; then
  echo "✅ Updated and running."
else
  echo "⚠️  Not answering yet. Check:  sudo journalctl -u unisched -n 50"
fi
