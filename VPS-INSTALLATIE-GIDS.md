# 🚗 Car Scraper — Volledige VPS Installatie & Beveiligingsgids

> **Doelplatform:** Ubuntu 24.04 LTS VPS  
> **Componenten:** Scraper + Dashboard + Supabase + Telegram Bot  
> **Geschatte tijd:** 30–45 minuten

---

## 📋 Inhoudsopgave

1. [Benodigdheden vooraf](#1-benodigdheden-vooraf)
2. [VPS bestellen & eerste SSH-verbinding](#2-vps-bestellen--eerste-ssh-verbinding)
3. [Server beveiligen](#3-server-beveiligen)
4. [Supabase instellen](#4-supabase-instellen)
5. [Telegram Bot aanmaken](#5-telegram-bot-aanmaken)
6. [Projectbestanden uploaden](#6-projectbestanden-uploaden)
7. [Installatie uitvoeren](#7-installatie-uitvoeren)
8. [.env configureren](#8-env-configureren)
9. [Zoekfilters instellen](#9-zoekfilters-instellen)
10. [Dashboard beveiligen met Nginx + SSL](#10-dashboard-beveiligen-met-nginx--ssl)
11. [Monitoring & onderhoud](#11-monitoring--onderhoud)
12. [Troubleshooting](#12-troubleshooting)
13. [Volledige commandoreferentie](#13-volledige-commandoreferentie)

---

## 1. Benodigdheden vooraf

Zorg dat je het volgende klaar hebt **voordat** je begint:

| Item | Waar te krijgen | Gratis? |
|---|---|---|
| Ubuntu 24.04 VPS (min. 2 GB RAM) | DigitalOcean, Hetzner, Contabo, etc. | Vanaf ~€4/mnd |
| SSH-client | Windows Terminal / PuTTY / MobaXterm | ✅ |
| Supabase account | [supabase.com](https://supabase.com) | ✅ (gratis tier) |
| Telegram Bot Token | [@BotFather](https://t.me/BotFather) | ✅ |
| Telegram Chat ID | [@userinfobot](https://t.me/userinfobot) | ✅ |
| (Optioneel) Domeinnaam | Cloudflare, Namecheap, TransIP | Vanaf ~€10/jaar |

### Minimale VPS vereisten

- **OS:** Ubuntu 24.04 LTS (64-bit)
- **RAM:** 2 GB (Chromium heeft min. 1 GB nodig)
- **CPU:** 1 vCPU
- **Disk:** 20 GB SSD
- **Bandbreedte:** Onbeperkt of min. 100 GB/mnd

> ⚠️ **Let op:** VPS'en met 1 GB RAM zullen problemen geven met Playwright/Chromium. Kies minimaal 2 GB.

---

## 2. VPS bestellen & eerste SSH-verbinding

### 2.1 VPS bestellen

Bij je hosting provider (bijv. Hetzner):
1. Kies **Ubuntu 24.04** als besturingssysteem
2. Kies een plan met **minimaal 2 GB RAM**
3. Voeg een **SSH-key** toe (aanbevolen) OF onthoud het root-wachtwoord
4. Noteer het **IP-adres** van je server

### 2.2 SSH-key aanmaken (als je er nog geen hebt)

Op je Windows PC, open PowerShell:

```powershell
ssh-keygen -t ed25519 -C "car-scraper-vps"
```

Druk Enter voor de standaard locatie. Optioneel een passphrase instellen.
Je publieke key vind je in: `C:\Users\JOUW_NAAM\.ssh\id_ed25519.pub`

### 2.3 Verbinden met je VPS

```powershell
ssh root@JOUW_SERVER_IP
```

Bij de eerste keer: typ `yes` om de fingerprint te accepteren.

---

## 3. Server beveiligen

> 🔒 **Dit is de belangrijkste stap.** Sla dit NIET over.

### 3.1 Systeem updaten

```bash
apt update && apt upgrade -y
```

### 3.2 Nieuwe gebruiker aanmaken (niet als root werken)

```bash
# Maak een gebruiker aan
adduser scraper

# Geef sudo-rechten
usermod -aG sudo scraper

# Kopieer SSH-key naar nieuwe gebruiker
mkdir -p /home/scraper/.ssh
cp ~/.ssh/authorized_keys /home/scraper/.ssh/
chown -R scraper:scraper /home/scraper/.ssh
chmod 700 /home/scraper/.ssh
chmod 600 /home/scraper/.ssh/authorized_keys
```

### 3.3 SSH beveiligen

Bewerk het SSH-configuratiebestand:

```bash
nano /etc/ssh/sshd_config
```

Zoek en wijzig deze regels:

```
# Root login uitschakelen
PermitRootLogin no

# Wachtwoord-login uitschakelen (alleen SSH-keys)
PasswordAuthentication no

# Optioneel: SSH-poort wijzigen (bijv. naar 2222)
Port 2222

# Alleen SSH-key authenticatie
PubkeyAuthentication yes

# Lege wachtwoorden verbieden
PermitEmptyPasswords no

# Max inlogpogingen beperken
MaxAuthTries 3
```

SSH herstarten:

```bash
systemctl restart sshd
```

> ⚠️ **BELANGRIJK:** Open een **NIEUW** SSH-venster en probeer in te loggen als `scraper` voordat je het huidige venster sluit! Als je jezelf buitensluit, heb je een probleem.

```powershell
# Test vanuit je PC (nieuw venster!)
ssh scraper@JOUW_SERVER_IP -p 2222
```

### 3.4 Firewall instellen (UFW)

```bash
# Activeer UFW
sudo ufw default deny incoming
sudo ufw default allow outgoing

# SSH toestaan (gebruik je aangepaste poort als je die hebt gewijzigd)
sudo ufw allow 2222/tcp comment 'SSH'

# HTTP en HTTPS voor dashboard (later nodig voor Nginx)
sudo ufw allow 80/tcp comment 'HTTP'
sudo ufw allow 443/tcp comment 'HTTPS'

# Dashboard poort (tijdelijk, later via Nginx reverse proxy)
sudo ufw allow 3000/tcp comment 'Dashboard'

# Activeren
sudo ufw enable
sudo ufw status verbose
```

Output moet er zo uitzien:

```
Status: active

To                         Action      From
--                         ------      ----
2222/tcp                   ALLOW IN    Anywhere    # SSH
80/tcp                     ALLOW IN    Anywhere    # HTTP
443/tcp                    ALLOW IN    Anywhere    # HTTPS
3000/tcp                   ALLOW IN    Anywhere    # Dashboard
```

### 3.5 Fail2Ban installeren (brute-force bescherming)

```bash
sudo apt install fail2ban -y

# Configuratie aanmaken
sudo nano /etc/fail2ban/jail.local
```

Plak dit:

```ini
[DEFAULT]
bantime  = 3600
findtime = 600
maxretry = 3
action   = %(action_mwl)s

[sshd]
enabled  = true
port     = 2222
filter   = sshd
logpath  = /var/log/auth.log
maxretry = 3
bantime  = 86400
```

Activeren:

```bash
sudo systemctl enable fail2ban
sudo systemctl start fail2ban

# Status controleren
sudo fail2ban-client status sshd
```

### 3.6 Automatische beveiligingsupdates

```bash
sudo apt install unattended-upgrades -y
sudo dpkg-reconfigure -plow unattended-upgrades
```

Kies **Ja** wanneer gevraagd.

### 3.7 Swap-geheugen toevoegen (belangrijk voor 2 GB VPS)

Chromium kan veel geheugen gebruiken. Voeg swap toe als extra buffer:

```bash
# 2 GB swap aanmaken
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile

# Permanent maken
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Swappiness verlagen (zodat swap alleen als backup dient)
echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf
sudo sysctl -p

# Controleren
free -h
```

---

## 4. Supabase instellen

### 4.1 Project aanmaken

1. Ga naar [supabase.com](https://supabase.com) en maak een account
2. Klik **New Project**
3. Kies een naam (bijv. `car-scraper`)
4. Kies een **sterk wachtwoord** voor de database
5. Kies een regio dicht bij je VPS (bijv. `West EU (Ireland)`)

### 4.2 Database tabel aanmaken

1. Ga naar **SQL Editor** in je Supabase project
2. Klik **New query**
3. Plak de volledige inhoud van `supabase.sql`:

```sql
CREATE TABLE advertenties (
  id             UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  platform       TEXT        NOT NULL,
  externe_id     TEXT        NOT NULL,
  url            TEXT        NOT NULL,
  titel          TEXT,
  prijs          INTEGER,
  bouwjaar       INTEGER,
  merk           TEXT,
  model          TEXT,
  kilometerstand INTEGER,
  thumbnail_url  TEXT,
  gezien         BOOLEAN     DEFAULT FALSE,
  favoriet       BOOLEAN     DEFAULT FALSE,
  aangemaakt_op  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(platform, externe_id)
);

-- Indexen voor snelle filtering
CREATE INDEX idx_nieuw    ON advertenties(aangemaakt_op DESC);
CREATE INDEX idx_prijs    ON advertenties(prijs);
CREATE INDEX idx_platform ON advertenties(platform);
CREATE INDEX idx_merk     ON advertenties(merk);

-- View voor ongeziene advertenties
CREATE VIEW nieuwe_advertenties AS
SELECT * FROM advertenties
WHERE gezien = FALSE
ORDER BY aangemaakt_op DESC;
```

4. Klik **Run** om de tabel aan te maken

### 4.3 API-gegevens ophalen

Ga naar **Settings → API** en noteer:

| Veld | Waar te vinden |
|---|---|
| `SUPABASE_URL` | Project URL (bijv. `https://xxxxx.supabase.co`) |
| `SUPABASE_KEY` | `anon` / `public` key (begint met `eyJ...`) |

### 4.4 RLS (Row Level Security) instellen

Om te voorkomen dat iedereen met je API-key de data kan lezen:

```sql
-- RLS inschakelen
ALTER TABLE advertenties ENABLE ROW LEVEL SECURITY;

-- Policy: service_role mag alles (de scraper gebruikt dit)
CREATE POLICY "Service role full access"
ON advertenties
FOR ALL
USING (true)
WITH CHECK (true);
```

> 💡 Voor extra beveiliging kun je de **service_role key** gebruiken in je `.env` i.p.v. de `anon` key. Die geeft volledige toegang ongeacht RLS-policies.

---

## 5. Telegram Bot aanmaken

### 5.1 Bot Token ophalen

1. Open Telegram en zoek **@BotFather**
2. Stuur: `/newbot`
3. Geef een naam (bijv. `Car Scraper Alerts`)
4. Geef een username (bijv. `mijn_auto_scraper_bot`)
5. Kopieer het **Bot Token** (ziet er zo uit: `7123456789:AAH...`)

### 5.2 Chat ID ophalen

1. Start een chat met **je eigen bot** en stuur een willekeurig bericht
2. Open je browser en ga naar:
   ```
   https://api.telegram.org/bot<JOUW_TOKEN>/getUpdates
   ```
3. Zoek `"chat":{"id":` → dat getal is je **Chat ID**

**Of:** Stuur een bericht naar **@userinfobot** op Telegram, die geeft direct je Chat ID.

### 5.3 Testen

Vervang en plak dit in je browser om te testen:

```
https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<CHAT_ID>&text=Test%20bericht
```

Je zou nu een testbericht moeten ontvangen.

---

## 6. Projectbestanden uploaden

### 6.1 Via SCP (vanuit Windows PowerShell)

Navigeer naar de map met je bestanden en upload alles:

```powershell
# Alle bestanden uploaden naar de VPS
scp -P 2222 scraper.js config.json package.json install.sh .env dashboard-server.js dashboard-package.json index.html supabase.sql scraper@JOUW_SERVER_IP:/home/scraper/
```

> 💡 Als je een standaard SSH-poort (22) gebruikt, laat `-P 2222` weg.

### 6.2 Via SFTP (grafisch)

Gebruik een tool als **WinSCP** of **FileZilla**:

| Instelling | Waarde |
|---|---|
| Protocol | SCP of SFTP |
| Host | JOUW_SERVER_IP |
| Poort | 2222 (of 22 als je de poort niet hebt gewijzigd) |
| Gebruiker | scraper |
| Auth | SSH-key of wachtwoord |

Upload alle bestanden naar `/home/scraper/`.

---

## 7. Installatie uitvoeren

### 7.1 .env bestand aanmaken

Maak eerst het `.env` bestand aan op de server **voordat** je de installer runt:

```bash
# Inloggen op de VPS
ssh scraper@JOUW_SERVER_IP -p 2222

# Ga naar de uploadmap
cd /home/scraper

# Maak .env aan
nano .env
```

Plak dit en vul je eigen gegevens in:

```env
# ── Supabase ────────────────────────────────────
SUPABASE_URL=https://JOUW_PROJECT_ID.supabase.co
SUPABASE_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.JOUW_KEY_HIER

# ── Telegram ────────────────────────────────────
TELEGRAM_TOKEN=7123456789:AAH_JOUW_BOT_TOKEN_HIER
TELEGRAM_CHAT_ID=123456789

# ── Dashboard ───────────────────────────────────
DASHBOARD_PORT=3000
```

Sla op: `Ctrl + O` → `Enter` → `Ctrl + X`

### 7.2 Installer uitvoeren

```bash
# Installatiescript uitvoerbaar maken
chmod +x install.sh

# Uitvoeren als root
sudo bash install.sh
```

Het script doet automatisch:

1. ✅ Ubuntu versie controleren
2. ✅ Systeem updaten
3. ✅ Node.js 20 installeren
4. ✅ PM2 process manager installeren
5. ✅ Playwright/Chromium afhankelijkheden installeren
6. ✅ Scraper installeren in `/opt/car-scraper/`
7. ✅ Chromium browser downloaden (~170 MB)
8. ✅ Dashboard installeren in `/opt/car-scraper-dashboard/`
9. ✅ Beide processen starten met PM2
10. ✅ Firewall poort 3000 openen
11. ✅ PM2 auto-startup configureren

### 7.3 Controleren of alles draait

```bash
# Overzicht van processen
pm2 status

# Verwachte output:
# ┌────┬──────────────────────────┬──────┬───────┐
# │ id │ name                     │ mode │ status│
# ├────┼──────────────────────────┼──────┼───────┤
# │ 0  │ car-scraper              │ fork │ online│
# │ 1  │ car-scraper-dashboard    │ fork │ online│
# └────┴──────────────────────────┴──────┴───────┘

# Scraper logs bekijken
pm2 logs car-scraper --lines 20

# Dashboard logs bekijken
pm2 logs car-scraper-dashboard --lines 10
```

---

## 8. .env configureren

Als je later je `.env` wilt aanpassen:

```bash
# Scraper .env bewerken
sudo nano /opt/car-scraper/.env

# Dashboard .env bewerken (moet dezelfde waardes hebben)
sudo nano /opt/car-scraper-dashboard/.env

# Na wijzigingen: herstart beide processen
pm2 restart all
```

### Beveiligingstip voor .env

Zorg dat alleen de juiste gebruiker het bestand kan lezen:

```bash
sudo chmod 600 /opt/car-scraper/.env
sudo chmod 600 /opt/car-scraper-dashboard/.env
sudo chown root:root /opt/car-scraper/.env
sudo chown root:root /opt/car-scraper-dashboard/.env
```

---

## 9. Zoekfilters instellen

### Via het dashboard (aanbevolen)

Open `http://JOUW_SERVER_IP:3000` → klik **Zoekfilters** in de sidebar.

### Via de commandline

```bash
sudo nano /opt/car-scraper/config.json
```

Voorbeeld met meerdere filters:

```json
{
  "filters": [
    {
      "merk": "volkswagen",
      "model": "golf",
      "prijsMin": 5000,
      "prijsMax": 15000,
      "jaarMin": 2015,
      "kmMax": 150000
    },
    {
      "merk": "bmw",
      "model": "3-serie",
      "prijsMin": 8000,
      "prijsMax": 25000,
      "jaarMin": 2016,
      "kmMax": 120000
    }
  ]
}
```

Na wijzigingen:

```bash
pm2 restart car-scraper
```

---

## 10. Dashboard beveiligen met Nginx + SSL

> 🔒 Je dashboard draait nu onbeveiligd op poort 3000. Hieronder beveiligen we het met HTTPS en een wachtwoord.

### 10.1 Nginx installeren

```bash
sudo apt install nginx -y
sudo systemctl enable nginx
```

### 10.2 Basisauthenticatie (wachtwoord) instellen

```bash
# htpasswd tool installeren
sudo apt install apache2-utils -y

# Gebruiker + wachtwoord aanmaken
sudo htpasswd -c /etc/nginx/.htpasswd admin
# Typ twee keer een sterk wachtwoord
```

### 10.3 Nginx configuratie aanmaken

#### Optie A: Met domeinnaam + SSL (aanbevolen)

```bash
sudo nano /etc/nginx/sites-available/car-scraper
```

Plak dit (vervang `jouwdomein.nl`):

```nginx
server {
    listen 80;
    server_name jouwdomein.nl;

    # Redirect naar HTTPS (wordt actief na Certbot)
    location / {
        return 301 https://$server_name$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name jouwdomein.nl;

    # SSL wordt ingevuld door Certbot
    # ssl_certificate     /etc/letsencrypt/live/jouwdomein.nl/fullchain.pem;
    # ssl_certificate_key /etc/letsencrypt/live/jouwdomein.nl/privkey.pem;

    # Basisauthenticatie (wachtwoord)
    auth_basic "Car Scraper Dashboard";
    auth_basic_user_file /etc/nginx/.htpasswd;

    # Rate limiting headers
    limit_req_zone $binary_remote_addr zone=dashboard:10m rate=10r/s;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        limit_req zone=dashboard burst=20 nodelay;
    }

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
}
```

Activeren:

```bash
# Site inschakelen
sudo ln -s /etc/nginx/sites-available/car-scraper /etc/nginx/sites-enabled/

# Default site uitschakelen
sudo rm /etc/nginx/sites-enabled/default

# Config testen
sudo nginx -t

# Nginx herstarten
sudo systemctl restart nginx
```

#### SSL-certificaat installeren met Let's Encrypt:

```bash
# Certbot installeren
sudo apt install certbot python3-certbot-nginx -y

# Certificaat aanvragen (volg de prompts)
sudo certbot --nginx -d jouwdomein.nl

# Automatische vernieuwing testen
sudo certbot renew --dry-run
```

#### Optie B: Zonder domeinnaam (alleen wachtwoord)

```bash
sudo nano /etc/nginx/sites-available/car-scraper
```

```nginx
server {
    listen 80;
    server_name _;

    auth_basic "Car Scraper Dashboard";
    auth_basic_user_file /etc/nginx/.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
}
```

Activeren (zelfde als boven):

```bash
sudo ln -s /etc/nginx/sites-available/car-scraper /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl restart nginx
```

### 10.4 Directe toegang tot poort 3000 blokkeren

Nu het dashboard via Nginx (poort 80/443) loopt, hoeft poort 3000 niet meer open:

```bash
sudo ufw delete allow 3000/tcp
sudo ufw status
```

Het dashboard is nu bereikbaar via:
- **Met domein:** `https://jouwdomein.nl`
- **Zonder domein:** `http://JOUW_SERVER_IP` (poort 80)

---

## 11. Monitoring & onderhoud

### 11.1 Dagelijks checken

```bash
# Beide processen draaien?
pm2 status

# Geheugen/CPU gebruik
pm2 monit

# Laatste scraper logs
pm2 logs car-scraper --lines 50
```

### 11.2 PM2 commando's referentie

| Commando | Wat het doet |
|---|---|
| `pm2 status` | Overzicht van alle processen |
| `pm2 logs car-scraper` | Live logs bekijken |
| `pm2 restart car-scraper` | Scraper herstarten |
| `pm2 restart all` | Alles herstarten |
| `pm2 stop car-scraper` | Scraper stoppen |
| `pm2 delete car-scraper` | Scraper volledig verwijderen |
| `pm2 monit` | Realtime CPU/geheugen monitor |
| `pm2 save` | Huidige proceslijst opslaan |

### 11.3 Schijfruimte bewaken

```bash
df -h
```

Chromium-cache kan groeien. Periodiek opruimen:

```bash
# Chromium cache opruimen
rm -rf /root/.cache/ms-playwright/chromium-*/chrome-linux/Default/Cache/*
```

### 11.4 Server updaten (maandelijks)

```bash
sudo apt update && sudo apt upgrade -y

# Playwright/Chromium updaten als nodig
cd /opt/car-scraper
sudo npx playwright install chromium
pm2 restart all
```

### 11.5 Logrotatie configureren

PM2 logs kunnen snel groeien. Installeer logrotate voor PM2:

```bash
pm2 install pm2-logrotate

# Configuratie aanpassen
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

---

## 12. Troubleshooting

### "Scraper draait maar vindt 0 resultaten"

```bash
# Logs bekijken
pm2 logs car-scraper --lines 50

# Check of Chromium werkt
cd /opt/car-scraper
node -e "import('playwright-extra').then(p => p.chromium.launch({headless:true,args:['--no-sandbox']}).then(b => {console.log('OK');b.close()}))"
```

### "Error: browserType.launch: Executable doesn't exist"

Chromium is niet geïnstalleerd:

```bash
cd /opt/car-scraper
npx playwright install chromium
```

### "Error: net::ERR_NAME_NOT_RESOLVED"

DNS-probleem op de VPS:

```bash
# DNS testen
nslookup www.autoscout24.nl

# Fix: Google DNS instellen
echo "nameserver 8.8.8.8" | sudo tee /etc/resolv.conf
echo "nameserver 8.8.4.4" | sudo tee -a /etc/resolv.conf
```

### "Hoog geheugengebruik / OOM kills"

```bash
# Controleer geheugen
free -h

# Controleer of swap actief is
swapon --show

# PM2 geheugen limiet instellen
pm2 delete car-scraper
pm2 start /opt/car-scraper/scraper.js \
  --name car-scraper \
  --max-memory-restart 500M \
  --cwd /opt/car-scraper
pm2 save
```

### "Dashboard niet bereikbaar"

```bash
# 1. Draait het dashboard?
pm2 status

# 2. Luistert poort 3000?
sudo ss -tlnp | grep 3000

# 3. Firewall open?
sudo ufw status

# 4. Nginx foutlog (als je Nginx gebruikt)
sudo tail -20 /var/log/nginx/error.log
```

### "Telegram berichten komen niet aan"

```bash
# Test de bot handmatig
curl "https://api.telegram.org/bot<JOUW_TOKEN>/sendMessage?chat_id=<JOUW_CHAT_ID>&text=VPS+test"
```

---

## 13. Volledige commandoreferentie

### Snelle referentie na installatie

```bash
# ── Status ─────────────────────────────────────
pm2 status                         # Alles draait?
pm2 logs car-scraper --lines 20    # Laatste scraper logs

# ── Herstarten ─────────────────────────────────
pm2 restart car-scraper            # Alleen scraper
pm2 restart car-scraper-dashboard  # Alleen dashboard
pm2 restart all                    # Alles

# ── Configuratie ───────────────────────────────
sudo nano /opt/car-scraper/config.json     # Zoekfilters
sudo nano /opt/car-scraper/.env            # API keys
pm2 restart all                            # Na wijzigingen

# ── Scraper handmatig updaten ──────────────────
sudo nano /opt/car-scraper/scraper.js      # Code aanpassen
pm2 restart car-scraper                    # Opnieuw starten

# ── Server onderhoud ───────────────────────────
sudo apt update && sudo apt upgrade -y     # Updates
free -h                                    # Geheugen
df -h                                      # Schijfruimte
```

### Bestanden overzicht op de server

```
/opt/car-scraper/
├── scraper.js          ← Hoofd-scraper (Marktplaats + AutoScout24)
├── config.json         ← Zoekfilters (merk, model, prijs, etc.)
├── package.json        ← Node.js dependencies
├── .env                ← 🔒 API keys (Supabase, Telegram)
└── node_modules/       ← Geïnstalleerde pakketten

/opt/car-scraper-dashboard/
├── dashboard-server.js ← Express API server
├── package.json        ← Dashboard dependencies
├── .env                ← 🔒 API keys (zelfde als scraper)
├── node_modules/       ← Geïnstalleerde pakketten
└── public/
    └── index.html      ← Dashboard frontend
```

---

## ✅ Checklist — Alles goed ingesteld?

- [ ] VPS draait Ubuntu 24.04 met min. 2 GB RAM
- [ ] SSH beveiligd: geen root login, SSH-keys only, niet-standaard poort
- [ ] Fail2Ban actief voor brute-force bescherming
- [ ] Firewall (UFW) actief met alleen noodzakelijke poorten
- [ ] Swap-geheugen (2 GB) ingesteld
- [ ] Automatische beveiligingsupdates actief
- [ ] Supabase tabel + indexen aangemaakt
- [ ] Telegram Bot werkend en getest
- [ ] `.env` correct ingevuld en met juiste file permissions (600)
- [ ] `install.sh` succesvol uitgevoerd
- [ ] PM2: beide processen `online`
- [ ] Dashboard bereikbaar via browser
- [ ] Nginx reverse proxy met wachtwoord ingesteld
- [ ] SSL-certificaat (Let's Encrypt) actief — als je een domein hebt
- [ ] Poort 3000 geblokkeerd (alleen via Nginx)
- [ ] PM2 logrotate geconfigureerd

---

> 🎉 **Klaar!** Je Car Scraper draait nu veilig op je VPS. De scraper scant automatisch elke 5 minuten Marktplaats, AutoScout24 NL en AutoScout24 DE voor nieuwe auto's en stuurt Telegram-notificaties.
