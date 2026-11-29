#!/usr/bin/env bash
# Deploy Sistem Informasi Pondok Al Hidayah di STB Armbian/Debian (full production).
# Jalankan di STB sebagai root:  sudo bash stb/deploy-armbian.sh
# SELALU review skrip ini dulu. Tidak menghapus data apa pun; tidak menyentuh .env yang sudah ada
# selain menulis ulang kalau ANDA menjalankan dengan WRITE_ENV=1.
set -euo pipefail

# ----------------------------- Konfigurasi ------------------------------------
REPO_URL="${REPO_URL:-https://github.com/maghfuri14/pondok.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/opt/al-hidayah}"

DB_NAME="${DB_NAME:-al_hidayah}"
DB_USER="${DB_USER:-pondok}"
DB_PASSWORD="${DB_PASSWORD:-}"          # kosong => generate acak
SESSION_SECRET="${SESSION_SECRET:-}"    # kosong => generate acak
SESSION_TTL_HOURS="${SESSION_TTL_HOURS:-12}"

# Origin publik untuk CORS + build Vite. Contoh: pondok.example.com
PUBLIC_DOMAIN="${PUBLIC_DOMAIN:-}"      # tanpa https://
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-}"      # kosong => https://PUBLIC_DOMAIN, atau http://IP-LAN

# HTTPS via certbot (butuh PUBLIC_DOMAIN + DNS mengarah ke IP publik STB + port 80 ter-forward)
WITH_CERTBOT="${WITH_CERTBOT:-0}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

# Tulis .env/.env.production? Default: jangan timpa yang sudah ada.
WRITE_ENV="${WRITE_ENV:-0}"

SERVICE_NAME="alhidayah-api"
NODE_MAJOR="${NODE_MAJOR:-20}"

log() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\n\033[1;33m!! %s\033[0m\n' "$*" >&2; }

require_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    echo "Jalankan sebagai root: sudo bash $0" >&2
    exit 1
  fi
}

# ----------------------------- Prasyarat --------------------------------------
require_root

if ! grep -qiE 'debian|ubuntu' /etc/os-release; then
  warn "OS tidak terdeteksi Debian/Ubuntu. Skrip ini ditujukan untuk Armbian/Debian. Lanjut dengan risiko sendiri."
fi

ARCH="$(dpkg --print-architecture)"
log "Update apt & install prasyarat (arch=${ARCH})"
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git openssl \
  build-essential python3 \
  nginx mariadb-server mariadb-client

# ----------------------------- Node.js ----------------------------------------
need_node=1
if command -v node >/dev/null 2>&1; then
  cur="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [[ "${cur}" =~ ^[0-9]+$ ]] && [[ "${cur}" -ge "${NODE_MAJOR}" ]]; then
    need_node=0
    log "Node.js sudah ada: $(node -v)"
  fi
fi

if [[ "${need_node}" -eq 1 ]]; then
  log "Install Node.js ${NODE_MAJOR}.x via NodeSource"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi

node -v
npm -v

# ----------------------------- MariaDB ----------------------------------------
log "Aktifkan MariaDB"
systemctl enable --now mariadb

# Nama DB/user dibatasi huruf/angka/underscore supaya tidak perlu escaping SQL.
if ! [[ "${DB_NAME}" =~ ^[A-Za-z0-9_]+$ ]]; then echo "DB_NAME tidak valid: ${DB_NAME}" >&2; exit 1; fi
if ! [[ "${DB_USER}" =~ ^[A-Za-z0-9_]+$ ]]; then echo "DB_USER tidak valid: ${DB_USER}" >&2; exit 1; fi

if [[ -z "${DB_PASSWORD}" ]]; then
  DB_PASSWORD="$(openssl rand -hex 24)"
fi
if [[ -z "${SESSION_SECRET}" ]]; then
  SESSION_SECRET="$(openssl rand -hex 48)"
fi

# Escape single-quote untuk literal string SQL. Password generated hex; ini untuk input user.
sql_pw="$(printf '%s' "${DB_PASSWORD}" | sed "s/'/''/g")"

# DB hanya localhost. Tidak menghapus data; CREATE ... IF NOT EXISTS.
log "Buat database & user MariaDB"
mariadb <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${sql_pw}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${sql_pw}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL

# ----------------------------- Origin publik ----------------------------------
if [[ -z "${PUBLIC_ORIGIN}" ]]; then
  if [[ -n "${PUBLIC_DOMAIN}" ]]; then
    PUBLIC_ORIGIN="https://${PUBLIC_DOMAIN}"
  else
    lan_ip="$(hostname -I | awk '{print $1}')"
    PUBLIC_ORIGIN="http://${lan_ip}"
    warn "PUBLIC_DOMAIN kosong. CORS di-set ke ${PUBLIC_ORIGIN}."
    warn "Untuk akses internet publik + HTTPS, set PUBLIC_DOMAIN=pondok.example.com WITH_CERTBOT=1 CERTBOT_EMAIL=..."
    warn "Mode produksi memakai cookie Secure: TANPA HTTPS di depan STB, login tidak akan jalan. Lihat stb/README.md bagian 1."
  fi
fi

SERVER_NAME="${PUBLIC_DOMAIN:-_}"

# ----------------------------- Ambil kode -------------------------------------
log "Ambil kode ${REPO_URL} (branch ${BRANCH})"
if [[ -d "${APP_DIR}/.git" ]]; then
  git -C "${APP_DIR}" remote set-url origin "${REPO_URL}" || true
  git -C "${APP_DIR}" fetch --all --prune
  git -C "${APP_DIR}" checkout "${BRANCH}"
  git -C "${APP_DIR}" reset --hard "origin/${BRANCH}"
else
  mkdir -p "${APP_DIR}"
  git clone --branch "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
fi

# ----------------------------- Environment ------------------------------------
ENV_FILE="${APP_DIR}/.env"
ENV_PROD_FILE="${APP_DIR}/.env.production"

if [[ "${WRITE_ENV}" == "1" || ! -f "${ENV_FILE}" ]]; then
  log "Tulis ${ENV_FILE}"
  umask 077
  cat > "${ENV_FILE}" <<EOF
PORT=3001
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=${DB_USER}
DB_PASSWORD=${DB_PASSWORD}
DB_NAME=${DB_NAME}
CORS_ORIGIN=${PUBLIC_ORIGIN}
SESSION_SECRET=${SESSION_SECRET}
SESSION_TTL_HOURS=${SESSION_TTL_HOURS}
EOF
  umask 022
else
  warn "${ENV_FILE} sudah ada; tidak ditimpa. Pastikan CORS_ORIGIN=${PUBLIC_ORIGIN} & kredensial DB benar."
fi

if [[ "${WRITE_ENV}" == "1" || ! -f "${ENV_PROD_FILE}" ]]; then
  log "Tulis ${ENV_PROD_FILE}"
  cat > "${ENV_PROD_FILE}" <<EOF
VITE_API_MODE=api
# kosong = same-origin (API /api lewat reverse proxy Nginx). JANGAN tambahkan /api.
VITE_API_URL=
EOF
else
  warn "${ENV_PROD_FILE} sudah ada; tidak ditimpa."
fi

# ----------------------------- Build ------------------------------------------
log "npm install"
cd "${APP_DIR}"
npm install --legacy-peer-deps

log "Migrasi database (MIGRASI_DB.md)"
npm run db:migrate

log "Build production"
npm run build

# ----------------------------- systemd ----------------------------------------
log "Pasang systemd service ${SERVICE_NAME}"
chown -R www-data:www-data "${APP_DIR}"
chmod 600 "${ENV_FILE}"
chown www-data:www-data "${ENV_FILE}"

install -m 0644 "${APP_DIR}/stb/alhidayah-api.service" "/etc/systemd/system/${SERVICE_NAME}.service"
# Sesuaikan APP_DIR bila bukan /opt/al-hidayah
sed -i "s|/opt/al-hidayah|${APP_DIR}|g" "/etc/systemd/system/${SERVICE_NAME}.service"

systemctl daemon-reload
systemctl enable --now "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

# ----------------------------- Nginx ------------------------------------------
log "Pasang Nginx"
NGINX_SITE="/etc/nginx/sites-available/alhidayah"
install -m 0644 "${APP_DIR}/stb/nginx-alhidayah.conf" "${NGINX_SITE}"
sed -i "s|/opt/al-hidayah|${APP_DIR}|g" "${NGINX_SITE}"
sed -i "s|__SERVER_NAME__|${SERVER_NAME}|g" "${NGINX_SITE}"

ln -sfn "${NGINX_SITE}" /etc/nginx/sites-enabled/alhidayah
# Nonaktifkan symlink default site biar tidak konflik; file sites-available/default TIDAK dihapus
# (restore: ln -s /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default).
if [[ -L /etc/nginx/sites-enabled/default ]]; then rm -f /etc/nginx/sites-enabled/default; fi

nginx -t
systemctl enable --now nginx
systemctl reload nginx

# ----------------------------- HTTPS (opsional) -------------------------------
if [[ "${WITH_CERTBOT}" == "1" ]]; then
  if [[ -z "${PUBLIC_DOMAIN}" || -z "${CERTBOT_EMAIL}" ]]; then
    warn "WITH_CERTBOT=1 butuh PUBLIC_DOMAIN & CERTBOT_EMAIL. Lewati certbot."
  else
    log "Pasang certbot & minta sertifikat HTTPS"
    apt-get install -y certbot python3-certbot-nginx
    certbot --nginx -d "${PUBLIC_DOMAIN}" \
      --non-interactive --agree-tos -m "${CERTBOT_EMAIL}" --redirect
    systemctl reload nginx
    # CORS harus https setelah certbot. Perbarui & restart API + rebuild frontend.
    warn "Setelah HTTPS aktif, pastikan CORS_ORIGIN=https://${PUBLIC_DOMAIN} di ${ENV_FILE}, lalu:"
    warn "  sudo systemctl restart ${SERVICE_NAME}"
    warn "  cd ${APP_DIR} && npm run build   # VITE same-origin; rebuild tidak wajib kalau VITE_URL kosong"
  fi
fi

# ----------------------------- Ringkasan --------------------------------------
log "Selesai"
cat <<EOF

Aplikasi (di STB):   ${PUBLIC_ORIGIN}
API lokal di STB:    http://127.0.0.1:3001
Health:              ${PUBLIC_ORIGIN}/health
Log API:             sudo journalctl -u ${SERVICE_NAME} -f
Status:              sudo systemctl status ${SERVICE_NAME} nginx

Rahasia DB (disimpan di ${ENV_FILE}, mode 600, TIDAK di-commit):
  DB_NAME=${DB_NAME}
  DB_USER=${DB_USER}
  DB_PASSWORD=<lihat ${ENV_FILE}; TIDAK dicetak ulang>
  SESSION_SECRET=<lihat ${ENV_FILE}; TIDAK dicetak ulang>

Langkah berikutnya:
  1. Port-forwarding di router: external 443 -> STB LAN IP :443 ; external 80 -> :80.
     Lihat stb/README.md bagian "Port-forwarding".
  2. Pastikan STB punya IP LAN statik/DHCP reservation.
  3. Untuk akses internet publik + HTTPS, set PUBLIC_DOMAIN + WITH_CERTBOT=1 + CERTBOT_EMAIL,
     atau pakai reverse proxy/Cloudflare Tunnel di depan. HTTPS WAJIB untuk cookie Secure + service worker.
  4. Buat Super Admin pertama lewat aplikasi (POST /api/auth/setup saat tabel users kosong).
     Tidak ada akun demo produksi.
  5. Verifikasi: curl ${PUBLIC_ORIGIN}/health ; curl -fsSL ${PUBLIC_ORIGIN} >/dev/null

EOF
