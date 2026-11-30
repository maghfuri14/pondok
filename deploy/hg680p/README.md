# Deploy ke HG680P / Armbian

Setup menjalankan **frontend (`dist/`)** dan **API backend** di satu perangkat HG680P:
Nginx melayani SPA dan meneruskan `/api` ke Node.js, MariaDB berjalan lokal.

## 1. Build artifact di PC

Pastikan `VITE_API_URL` kosong di `.env.production` (sudah diset):

```bash
npm ci --legacy-peer-deps
npm run build
npm run build:server
```

Hasil yang dibutuhkan:
- `dist/` — frontend statis
- `dist-server/index.cjs` dan `dist-server/migrate.cjs`
- `MIGRASI_DB.md`

## 2. Salin ke perangkat

```bash
scp -r dist dist-server MIGRASI_DB.md deploy/hg680p/setup.sh root@IP_HG680P:/tmp/pondok/
```

## 3. Jalankan setup di perangkat

```bash
ssh root@IP_HG680P
bash /tmp/pondok/setup.sh /tmp/pondok
```

Script otomatis:
- deteksi arsitektur (arm64 / armv7l / x86_64) dan install Node 20
- install Nginx + MariaDB
- buat user DB `pondok` dengan password acak
- jalankan migrasi dari `MIGRASI_DB.md`
- buat `.env` produksi + `SESSION_SECRET` acak
- buat sertifikat HTTPS self-signed
- buat service systemd `pondok-api`

## 4. Akses

Buka `https://IP_HG680P/`. Karena sertifikat self-signed, browser akan memperingatkan — pilih lanjutkan.

- Health check: `https://IP_HG680P/api/health`
- Log API: `journalctl -u pondok-api -f`
- Restart: `systemctl restart pondok-api nginx mariadb`

## Catatan penting

- Cookie memakai `Secure`, jadi **harus HTTPS**. Jangan akses lewat `http://`.
- Password DB dan `SESSION_SECRET` tercetak di akhir setup dan tersimpan di `/opt/pondok/app/.env`.
- Simpan backup `.env` di tempat aman.
- Untuk HTTPS formal, ganti sertifikat self-signed dengan Let's Encrypt dan sesuaikan `CORS_ORIGIN` di `.env`, lalu restart service.

## Update aplikasi

```bash
# di PC
npm run build && npm run build:server

# salin artifact baru
scp -r dist/. root@IP:/var/www/pondok/dist/
scp -r dist-server/. root@IP:/opt/pondok/app/dist-server/
scp MIGRASI_DB.md root@IP:/opt/pondok/app/
ssh root@IP 'cd /opt/pondok/app && node dist-server/migrate.cjs && systemctl restart pondok-api nginx'
```
