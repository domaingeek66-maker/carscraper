#!/bin/bash
# ╔══════════════════════════════════════════════════════════════╗
# ║  Car Scraper SaaS — Complete VPS Installer v2.0             ║
# ║  Installeert scraper + dashboard + browser in één commando  ║
# ║                                                             ║
# ║  Gebruik:                                                   ║
# ║    1. Upload alle bestanden naar je VPS                     ║
# ║    2. chmod +x install.sh                                   ║
# ║    3. sudo bash install.sh                                  ║
# ╚══════════════════════════════════════════════════════════════╝

set -e

# Kleuren
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

# Bronmap
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"

# Installatie paden
SCRAPER_DIR="/opt/car-scraper"
DASHBOARD_DIR="/opt/car-scraper-dashboard"

# ── Functies ──────────────────────────────────────────────────
stap() { echo -e "\n${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"; echo -e "${BOLD}  $1${NC}"; echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"; }
ok()   { echo -e "  ${GREEN}✓${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC} $1"; }
fout() { echo -e "  ${RED}✗${NC} $1"; exit 1; }

# ── Root check ────────────────────────────────────────────────
if [ "$EUID" -ne 0 ]; then
  fout "Dit script moet als root uitgevoerd worden: sudo bash install.sh"
fi

# ── Banner ────────────────────────────────────────────────────
clear
echo -e "${CYAN}"
echo "  ╔═══════════════════════════════════════════════╗"
echo "  ║                                               ║"
echo "  ║   🚗  Car Scraper SaaS — Installer v2.0  🚗   ║"
echo "  ║                                               ║"
echo "  ║   Scraper  •  Dashboard  •  Telegram Bot     ║"
echo "  ║   Marktplaats  •  AutoScout24  •  Gaspedaal   ║"
echo "  ║                                               ║"
echo "  ╚═══════════════════════════════════════════════╝"
echo -e "${NC}"

# ── Bestanden check ───────────────────────────────────────────
stap "📋 Stap 1/10 — Bestanden controleren"

VEREISTE_BESTANDEN=(
  "scraper.js"
  "dashboard-server.js"
  "index.html"
  "config.json"
  "package.json"
  "dashboard-package.json"
  "discover-marktplaats-ids.js"
  "fix-adblock.js"
  "supabase.sql"
)

ONTBREKEND=0
for bestand in "${VEREISTE_BESTANDEN[@]}"; do
  if [ -f "$SOURCE_DIR/$bestand" ]; then
    ok "$bestand"
  else
    warn "$bestand ontbreekt!"
    ONTBREKEND=$((ONTBREKEND + 1))
  fi
done

if [ $ONTBREKEND -gt 3 ]; then
  fout "Te veel bestanden ontbreken. Zorg dat alle projectbestanden in dezelfde map staan."
fi

# ── OS Check ──────────────────────────────────────────────────
stap "🖥️  Stap 2/10 — Systeem controleren"

OS_VERSION=$(lsb_release -rs 2>/dev/null || echo "onbekend")
OS_NAME=$(lsb_release -is 2>/dev/null || echo "onbekend")
ARCH=$(uname -m)
RAM=$(free -m | awk '/^Mem:/{print $2}')

ok "OS: $OS_NAME $OS_VERSION ($ARCH)"
ok "RAM: ${RAM}MB"

if [ "$RAM" -lt 1500 ]; then
  warn "Minder dan 2GB RAM gedetecteerd — scraper kan traag draaien"
fi

# ── Systeem updaten ───────────────────────────────────────────
stap "📦 Stap 3/10 — Systeem updaten"

apt-get update -qq
apt-get upgrade -y -qq 2>/dev/null
ok "Systeem bijgewerkt"

# ── Node.js installeren ──────────────────────────────────────
stap "⚡ Stap 4/10 — Node.js installeren"

if command -v node &>/dev/null; then
  NODE_VER=$(node -v)
  ok "Node.js al geïnstalleerd: $NODE_VER"
else
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - &>/dev/null
  apt-get install -y nodejs -qq
  ok "Node.js geïnstalleerd: $(node -v)"
fi

# PM2 installeren
if command -v pm2 &>/dev/null; then
  ok "PM2 al geïnstalleerd: $(pm2 -v)"
else
  npm install -g pm2 --quiet 2>/dev/null
  ok "PM2 geïnstalleerd: $(pm2 -v)"
fi

# ── Playwright afhankelijkheden ────────────────────────────────
stap "🎭 Stap 5/10 — Browser afhankelijkheden installeren"

apt-get install -y -qq \
  libglib2.0-0t64 libnss3 libnspr4 libdbus-1-3 \
  libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 \
  libdrm2 libxcomposite1 libxdamage1 libxfixes3 \
  libxrandr2 libgbm1 libxkbcommon0 libasound2t64 \
  libpango-1.0-0 libcairo2 libx11-6 libxext6 libxcb1 \
  fonts-liberation xdg-utils 2>/dev/null

ok "Systeemafhankelijkheden geïnstalleerd"

# ── .env configuratie ─────────────────────────────────────────
stap "🔑 Stap 6/10 — Configuratie instellen"

ENV_FILE="$SCRAPER_DIR/.env"

if [ -f "$SOURCE_DIR/.env" ]; then
  # Gebruik bestaand .env bestand
  mkdir -p "$SCRAPER_DIR"
  cp "$SOURCE_DIR/.env" "$ENV_FILE"
  ok "Bestaand .env bestand gekopieerd"
else
  # Interactieve setup
  echo ""
  echo -e "  ${BOLD}Vul je API-gegevens in:${NC}"
  echo -e "  ${CYAN}(Druk Enter om de standaardwaarde te gebruiken)${NC}"
  echo ""

  read -p "  Supabase URL: " INPUT_SUPA_URL
  read -p "  Supabase Key: " INPUT_SUPA_KEY
  read -p "  Telegram Bot Token: " INPUT_TG_TOKEN
  read -p "  Telegram Chat ID: " INPUT_TG_CHAT

  mkdir -p "$SCRAPER_DIR"
  cat > "$ENV_FILE" << EOF
SUPABASE_URL=${INPUT_SUPA_URL}
SUPABASE_KEY=${INPUT_SUPA_KEY}
TELEGRAM_TOKEN=${INPUT_TG_TOKEN}
TELEGRAM_CHAT_ID=${INPUT_TG_CHAT}
EOF

  ok ".env aangemaakt met jouw gegevens"
fi

# ── Scraper installeren ───────────────────────────────────────
stap "🔧 Stap 7/10 — Scraper installeren"

mkdir -p "$SCRAPER_DIR"

# Kopieer alle bestanden
SCRAPER_FILES=(
  "scraper.js"
  "config.json"
  "package.json"
  "discover-marktplaats-ids.js"
  "fix-adblock.js"
  "supabase.sql"
)

for bestand in "${SCRAPER_FILES[@]}"; do
  if [ -f "$SOURCE_DIR/$bestand" ]; then
    cp "$SOURCE_DIR/$bestand" "$SCRAPER_DIR/$bestand"
  fi
done

# Optionele bestanden
[ -f "$SOURCE_DIR/check-db.js" ] && cp "$SOURCE_DIR/check-db.js" "$SCRAPER_DIR/"
[ -f "$SOURCE_DIR/test-dom.js" ] && cp "$SOURCE_DIR/test-dom.js" "$SCRAPER_DIR/"

cd "$SCRAPER_DIR"
npm install --quiet 2>/dev/null
ok "Scraper pakketten geïnstalleerd"

# Playwright Chromium
echo -e "  ${YELLOW}→${NC} Chromium downloaden (~170 MB, even geduld)..."
npx playwright install chromium 2>/dev/null
npx playwright install-deps 2>/dev/null || true
ok "Chromium browser geïnstalleerd"

# ── Dashboard installeren ─────────────────────────────────────
stap "📊 Stap 8/10 — Dashboard installeren"

mkdir -p "$DASHBOARD_DIR/public"

# Dashboard bestanden
cp "$SOURCE_DIR/dashboard-server.js" "$DASHBOARD_DIR/dashboard-server.js"
cp "$SOURCE_DIR/dashboard-package.json" "$DASHBOARD_DIR/package.json"
cp "$SOURCE_DIR/index.html" "$DASHBOARD_DIR/public/index.html"

# Config ook in dashboard voor referentie
[ -f "$SOURCE_DIR/config.json" ] && cp "$SOURCE_DIR/config.json" "$DASHBOARD_DIR/config.json"

# .env kopiëren naar dashboard
cp "$ENV_FILE" "$DASHBOARD_DIR/.env"

# discover-marktplaats-ids ook in dashboard (wordt vanuit daar aangeroepen)
[ -f "$SOURCE_DIR/discover-marktplaats-ids.js" ] && cp "$SOURCE_DIR/discover-marktplaats-ids.js" "$DASHBOARD_DIR/"

cd "$DASHBOARD_DIR"
npm install --quiet 2>/dev/null
ok "Dashboard pakketten geïnstalleerd"

# ── DNS fix (Node v22 compatibiliteit) ────────────────────────
stap "🌐 Stap 9/10 — Netwerk & DNS configureren"

# Zorg voor werkende DNS
if ! grep -q "8.8.8.8" /etc/resolv.conf 2>/dev/null; then
  echo "nameserver 8.8.8.8" >> /etc/resolv.conf
  echo "nameserver 1.1.1.1" >> /etc/resolv.conf
  ok "Google/Cloudflare DNS toegevoegd"
else
  ok "DNS al geconfigureerd"
fi

# Firewall
if command -v ufw &>/dev/null; then
  ufw allow 3000/tcp &>/dev/null 2>&1 || true
  ufw allow out 443/tcp &>/dev/null 2>&1 || true
  ok "Firewall: poort 3000 (dashboard) + 443 (HTTPS out) open"
else
  ok "Geen UFW gevonden — controleer zelf poort 3000"
fi

# Test DNS
if curl -s --max-time 5 https://google.com > /dev/null 2>&1; then
  ok "Internetverbinding werkt"
else
  warn "Kan google.com niet bereiken — controleer je netwerk"
fi

# ── PM2 starten ───────────────────────────────────────────────
stap "🚀 Stap 10/10 — Alles opstarten"

# Stop bestaande processen
pm2 delete car-scraper          2>/dev/null || true
pm2 delete car-scraper-dashboard 2>/dev/null || true

# Start scraper
pm2 start "$SCRAPER_DIR/scraper.js" \
  --name car-scraper \
  --cwd "$SCRAPER_DIR" \
  --max-memory-restart 500M

# Start dashboard
pm2 start "$DASHBOARD_DIR/dashboard-server.js" \
  --name car-scraper-dashboard \
  --cwd "$DASHBOARD_DIR"

# Opslaan en auto-start na reboot
pm2 save
pm2 startup systemd -u root --hp /root 2>/dev/null | tail -1 | bash 2>/dev/null || true

ok "Scraper gestart"
ok "Dashboard gestart"

# ── Server IP ophalen ─────────────────────────────────────────
SERVER_IP=$(curl -s --max-time 5 ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')

# ── Klaar ─────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}"
echo "  ╔═══════════════════════════════════════════════╗"
echo "  ║                                               ║"
echo "  ║      ✅  INSTALLATIE VOLTOOID!                ║"
echo "  ║                                               ║"
echo "  ╚═══════════════════════════════════════════════╝"
echo -e "${NC}"
echo ""
echo -e "  ${BOLD}📊 Dashboard:${NC}  ${CYAN}http://${SERVER_IP}:3000${NC}"
echo -e "  ${BOLD}🔍 DB Test:${NC}    ${CYAN}http://${SERVER_IP}:3000/api/test-db${NC}"
echo ""
echo -e "  ${BOLD}📂 Bestanden:${NC}"
echo "     Scraper:    $SCRAPER_DIR/"
echo "     Dashboard:  $DASHBOARD_DIR/"
echo "     Config:     $SCRAPER_DIR/.env"
echo ""
echo -e "  ${BOLD}🛠️  Handige commando's:${NC}"
echo "     pm2 status                    — Status bekijken"
echo "     pm2 logs car-scraper          — Scraper logs"
echo "     pm2 logs car-scraper-dashboard — Dashboard logs"
echo "     pm2 restart all               — Alles herstarten"
echo ""
echo -e "  ${BOLD}⚠️  Vergeet niet:${NC}"
echo "     1. Voer de SQL uit in Supabase SQL Editor:"
echo "        cat $SCRAPER_DIR/supabase.sql"
echo "     2. Pas filters aan via het dashboard of:"
echo "        nano $SCRAPER_DIR/config.json"
echo ""
