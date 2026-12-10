#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  UniSched — one-time setup on an Oracle Cloud (or any Ubuntu 22.04/24.04) server
#
#  Run from inside the cloned project:
#      bash scripts/oracle-setup.sh                      # http://<server-ip>
#      bash scripts/oracle-setup.sh myname.duckdns.org   # https://myname.duckdns.org (recommended)
#
#  What it does:
#    1. Installs Node.js 22, Caddy (web server with automatic HTTPS) and git
#    2. Opens ports 80 and 443 in the server firewall
#    3. Installs the app's packages
#    4. Creates .env (asks for the admin password) — database kept in ~/unisched-data
#    5. Runs UniSched as a service that starts on boot and restarts if it stops
#    6. Points Caddy at the app
#  Safe to run again: it keeps your existing .env and database.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="$HOME/unisched-data"
DOMAIN="${1:-}"
APP_USER="$(whoami)"

if [ ! -f "$APP_DIR/server.js" ]; then
  echo "Run this from the UniSched project (scripts/oracle-setup.sh)."; exit 1
fi

step() { echo; echo "==> $*"; }

step "Installing Node.js 22, git and Caddy (a few minutes)"
export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -y
sudo apt-get install -y curl git ca-certificates gnupg openssl debian-keyring debian-archive-keyring apt-transport-https netfilter-persistent iptables-persistent
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi
echo "Node $(node -v), Caddy $(caddy version | cut -d' ' -f1)"

step "Opening ports 80 and 443 in the server firewall"
for port in 80 443; do
  if ! sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null; then
    line="$(sudo iptables -L INPUT --line-numbers -n | awk '/REJECT/ {print $1; exit}')"
    if [ -n "$line" ]; then sudo iptables -I INPUT "$line" -p tcp --dport "$port" -j ACCEPT
    else sudo iptables -A INPUT -p tcp --dport "$port" -j ACCEPT; fi
  fi
done
sudo netfilter-persistent save >/dev/null 2>&1 || true

step "Installing the app's packages"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund

step "Settings (.env)"
mkdir -p "$DATA_DIR"
if [ -f "$APP_DIR/.env" ]; then
  echo "Keeping your existing .env"
else
  PUBLIC_IP="$(curl -fsS --max-time 5 https://ifconfig.me || hostname -I | awk '{print $1}')"
  if [ -n "$DOMAIN" ]; then APP_URL="https://$DOMAIN"; else APP_URL="http://$PUBLIC_IP"; fi
  while true; do
    read -r -s -p "Choose the admin password (at least 8 characters): " PASS1; echo
    read -r -s -p "Repeat it: " PASS2; echo
    if [ "${#PASS1}" -ge 8 ] && [ "$PASS1" = "$PASS2" ]; then break; fi
    echo "Passwords must match and be at least 8 characters. Try again."
  done
  read -r -p "Your email (for 'Forgot password', optional): " ADMIN_EMAIL
  umask 077
  cat > "$APP_DIR/.env" <<EOF
ADMIN_USER=admin
ADMIN_PASS=$PASS1
ADMIN_EMAIL=$ADMIN_EMAIL
SESSION_SECRET=$(openssl rand -hex 32)
APP_URL=$APP_URL
PORT=3000
DB_FILE=$DATA_DIR/unisched.db
# Email (optional) — Brevo works well:
# MAIL_FROM=Academic Office <you@yourdomain.com>
# BREVO_API_KEY=
DEFAULT_COUNTRY_CODE=+91
ENGINE_TIME_MS=6000
EOF
  umask 022
  echo "Saved $APP_DIR/.env"
fi

step "Running UniSched as a service"
sudo tee /etc/systemd/system/unisched.service >/dev/null <<EOF
[Unit]
Description=UniSched timetable planner
After=network.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now unisched
sudo systemctl restart unisched

step "Web server (Caddy)"
if [ -n "$DOMAIN" ]; then SITE="$DOMAIN"; else SITE=":80"; fi
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$SITE {
  encode gzip
  reverse_proxy localhost:3000
}
EOF
sudo systemctl enable caddy >/dev/null 2>&1 || true
sudo systemctl reload caddy || sudo systemctl restart caddy

sleep 3
echo
if curl -fsS --max-time 5 http://localhost:3000/api/health >/dev/null; then
  echo "✅ UniSched is running."
else
  echo "⚠️  The app did not answer yet. Check:  sudo journalctl -u unisched -n 50"
fi
URL="$(grep '^APP_URL=' "$APP_DIR/.env" | cut -d= -f2-)"
echo "   Open: $URL"
echo "   Log in as: admin  (the password you just chose)"
echo "   Database: $DATA_DIR/unisched.db   (daily copies in $DATA_DIR/backups)"
echo
echo "Useful commands:"
echo "   sudo systemctl status unisched      # is it running?"
echo "   sudo journalctl -u unisched -f      # live log"
echo "   bash scripts/oracle-update.sh       # update after you push new code to GitHub"
