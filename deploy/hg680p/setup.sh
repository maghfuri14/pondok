#!/usr/bin/env bash
# Setup produksi di HG680P / Armbian (Debian-based ARM).
# Jalankan DI PERANGKAT setelah artifact dari PC disalin ke satu folder.
set -euo pipefail

ARTIFACT_DIR="${1:-$(pwd)}"
APP_DIR="/opt/pondok/app"
WEB_DIR="/var/www/pondok/dist"
PORT=3001
DB_NAME="al_hidayah"
DB_USER="pondok"

log() { echo "[pondok] $*"; }

if [[ $EUID -ne 0 ]]; then
  echo "Jalankan dengan root: sudo bash setup.sh /tmp/pondok" >&2
  exit 1
fi

for file in dist/index.html dist-server/index.cjs MIGRASI_DB.md; do
  if [[ ! -f "$ARTIFACT_DIR/$file" ]]; then
    echo "Artifact tidak ditemukan: $ARTIFACT_DIR/$file" >&2
    echo "Build dulu di PC: npm run build && npm run build:server" >&2
    exit 1
  fi
done

log "Deteksi arsitektur..."
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  armv7l|armhf) NODE_ARCH="armv7l" ;;
  *) echo "Arsitektur tidak didukung: $ARCH" >&2; exit 1 ;;
esac
log "Arsitektur: $ARCH -> node-$NODE_ARCH"

log "Install paket sistem..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates xz-utils nginx mariadb-server mariadb-client openssl >/dev/null

NODE_BIN="$(command -v node 2>/dev/null || true)"
if [[ -z "$NODE_BIN" ]] || ! "$NODE_BIN" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" >/dev/null 2>&1; then
  log "Install Node.js 20 ($NODE_ARCH)..."
  LATEST="$(curl -fsSL https://nodejs.org/dist/latest-v20.x/ | grep -oE 'v20\.[0-9]+\.[0-9]+' | head -n1)"
  TARBALL="node-${LATEST}-linux-${NODE_ARCH}.tar.xz"
  curl -fsSL "https://nodejs.org/dist/latest-v20.x/${TARBALL}" -o "/tmp/${TARBALL}"
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "/tmp/${TARBALL}" -C /usr/local/lib/nodejs --strip-components=1
  ln -sf /usr/local/lib/nodejs/bin/node /usr/local/bin/node
  ln -sf /usr/local/lib/nodejs/bin/npm /usr/local/bin/npm
  rm -f "/tmp/${TARBALL}"
  hash -r
  NODE_BIN="/usr/local/bin/node"
fi
log "Node: $($NODE_BIN -v) ($NODE_BIN)"

DEVICE_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
DEVICE_IP="${DEVICE_IP:-localhost}"
DB_PASS="$(openssl rand -hex 16)"
SESSION_SECRET="$(openssl rand -hex 48)"

log "Siapkan direktori..."
id -u pondok >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin pondok
mkdir -p "$APP_DIR" "$WEB_DIR"
cp -r "$ARTIFACT_DIR/dist/." "$WEB_DIR/"
cp -r "$ARTIFACT_DIR/dist-server/." "$APP_DIR/dist-server/"
cp "$ARTIFACT_DIR/MIGRASI_DB.md" "$APP_DIR/MIGRASI_DB.md"
chmod -R a+rX "$WEB_DIR" "$APP_DIR"

log "Konfigurasi MariaDB..."
mysql -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL

cat > "$APP_DIR/.env" <<ENV
NODE_ENV=production
PORT=${PORT}
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=${DB_USER}
DB_PASSWORD=${DB_PASS}
DB_NAME=${DB_NAME}
CORS_ORIGIN=https://${DEVICE_IP}
SESSION_SECRET=${SESSION_SECRET}
SESSION_TTL_HOURS=12
ENV
chmod 600 "$APP_DIR/.env"
chown -R pondok:pondok "$APP_DIR"

log "Jalankan migrasi database..."
(cd "$APP_DIR" && "$NODE_BIN" "$APP_DIR/dist-server/migrate.cjs")

log "Buat sertifikat HTTPS self-signed untuk ${DEVICE_IP}..."
openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
  -keyout /etc/ssl/private/pondok.key \
  -out /etc/ssl/certs/pondok.crt \
  -subj "/CN=${DEVICE_IP}" \
  -addext "subjectAltName=IP:${DEVICE_IP},DNS:pondok.local" >/dev/null 2>&1
chmod 600 /etc/ssl/private/pondok.key

cat > /etc/nginx/sites-available/pondok <<NGINX
server {
    listen 80;
    server_name ${DEVICE_IP} pondok.local _;
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
    server_name ${DEVICE_IP} pondok.local _;

    ssl_certificate     /etc/ssl/certs/pondok.crt;
    ssl_certificate_key /etc/ssl/private/pondok.key;

    root ${WEB_DIR};
    index index.html;
    client_max_body_size 12m;

    location /api/ {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
NGINX
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/pondok /etc/nginx/sites-enabled/pondok
nginx -t

cat > /etc/systemd/system/pondok-api.service <<SERVICE
[Unit]
Description=Pondok Al Hidayah API
After=network-online.target mariadb.service
Wants=network-online.target

[Service]
Type=simple
User=pondok
Group=pondok
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${NODE_BIN} ${APP_DIR}/dist-server/index.cjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
SERVICE

log "Aktifkan service..."
systemctl daemon-reload
systemctl enable --now mariadb nginx pondok-api

log "Selesai."
echo "Aplikasi : https://${DEVICE_IP}/"
echo "API      : https://${DEVICE_IP}/api/health"
echo "DB user  : ${DB_USER}"
echo "DB pass  : ${DB_PASS}  (juga tersimpan di ${APP_DIR}/.env)"
echo "Catatan  : sertifikat self-signed — browser akan menampilkan peringatan, klik lanjutkan."
echo "Log API  : journalctl -u pondok-api -f"
