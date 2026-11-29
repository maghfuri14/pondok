# Deploy di STB (set-top box) Armbian/Debian — Full Production

Target ini **menjalankan aplikasi online dari STB** sendiri:

- Frontend: Vite/React production (`dist/`, dilayani **Nginx**)
- API: Express (`server/`, port **3001**, hanya listen di `127.0.0.1`)
- DB: **MariaDB** di STB (`127.0.0.1`, tidak di-expose ke internet)
- Kode sumber: `https://github.com/maghfuri14/pondok.git`
- Akses eksternal: **router port-forwarding** → STB, di depan **HTTPS reverse proxy**

> Dokumen ini **tambahan** khusus STB. Dokumentasi produksi umum tetap di
> [`DEPLOYMENT.md`](../DEPLOYMENT.md). DDL schema hanya di [`MIGRASI_DB.md`](../MIGRASI_DB.md).
> Semua aturan bisnis di [`PERBAIKAN_LOGIKA.md`](../PERBAIKAN_LOGIKA.md) & [`AGENTS.md`](../AGENTS.md).

---

## 0. Prasyarat STB

- STB **Armbian/Debian** (bukan OpenWrt/Android). Ini sudah masuk pilihan user.
  Saya tidak menyertakan langkah **flash image** Armbian; pakai image Armbian yang sudah ada
  (mis. `Armbian_*_amlogic_s905x_*` / `B860H-HG680P-Armbian-main.zip` di folder kerja Anda)
  dan pastikan STB boot ke Linux.
- Node akan dipasang **Node.js 20+** (LTS) via NodeSource. App butuh `npm install --legacy-peer-deps`.
- STB **online** (kabel LAN/ethernet lebih stabil dari Wi-Fi), **IP LAN statik** atau DHCP reservation.
- **Storage cukup** untuk `node_modules`, `dist`, DB MariaDB, dan backup. Jangan pakai SD card kualitas rendah.
- Akses **SSH** ke STB sebagai `root` atau user `sudo`. Catat IP LAN STB: `ip -4 addr`.
- **Kartu/akun**: tidak ada akun demo produksi. Super Admin pertama dibuat lewat aplikasi.
- **Hardware minimal sangat harapkan RAM ≥ 1 GB**; full production + MariaDB + Node di STB tipis bisa lambat.
  Kalau STB terlalu lemah, pakai mode ringan (lihat "Catatan mode lokal") atau pindahkan DB/API ke server lain.

---

## 1. Penting soal "mengonline kan" + port-forwarding + HTTPS

Aplikasi ini **mode produksi** memakai cookie **`Secure`** + CSRF + `NODE_ENV=production`
(`server/src/auth.ts`, `server/src/config.ts`). **HTTPS wajib** agar login & service worker jalan,
dan **`CORS_ORIGIN` harus sama persis** dengan origin yang dibuka pengguna.

**Port-forwarding saja tidak cukup.** Port-forwarding hanya meneruskan port; HTTPS tetap perlu.
Pilih salah satu:

### Opsi A (disarankan) — Domain + HTTPS (Let's Encrypt)

1. Punya **domain** (mis. `pondok.example.com`) dan arahkan **DNS A/AAAA** ke **IP publik** STB/router.
2. Router forward **WAN 80 → STB-LAN-IP :80** dan **WAN 443 → STB-LAN-IP :443**.
3. Jalankan skrip dengan:
   ```bash
   sudo env \
     PUBLIC_DOMAIN=pondok.example.com \
     PUBLIC_ORIGIN=https://pondok.example.com \
     WITH_CERTBOT=1 \
     CERTBOT_EMAIL=admin@example.com \
     bash stb/deploy-armbian.sh
   ```
   `certbot --nginx` akan meminta sertifikat & membuat blok HTTPS + redirect, kalau port 80/443 publik ter-forward
   dan DNS sudah benar. `CORS_ORIGIN` di-set `https://pondok.example.com`.
4. **Jangan** forward port **3001** ke internet. API hanya dicapai lewat Nginx `/api`.

### Opsi B — Tanpa domain publik: tunnel / reverse proxy HTTPS

Kalau tidak punya domain, IP publik, atau ada **CGNAT**, pakai **Cloudflare Tunnel** /
**Tailscale Funnel** / VPS reverse proxy di depan STB. Tunnel biasanya memberi **HTTPS** tanpa
membuka port router. Set `PUBLIC_DOMAIN`/`PUBLIC_ORIGIN` ke hostname HTTPS tunnel dan
`CORS_ORIGIN` sama. Port-forwarding lalu tidak dipakai.

### Opsi C — Hanya LAN (bukan "online publik")

Untuk uji di jaringan lokal, masih sebaiknya pakai HTTPS (self-signed/Caddy `tls internal`) karena
cookie `Secure`. **Jangan** menganggap `http://IP-STB` + `NODE_ENV=production` aman/berfungsi untuk login.
Saya tidak mengaktifkan mode insecure di kit ini.

---

## 2. Port-forwarding (router)

Karena permintaan user memilih **server lokal di STB + port-forwarding**, ini checklist router.
(Detail router beda-beda; cari menu **Port Forwarding / Virtual Server / NAT**.)

| Kebutuhan | WAN (publik) | LAN tujuan |
|---|---|---|
| HTTP (untuk certbot & redirect) | `80` | `STB-LAN-IP:80` |
| HTTPS aplikasi | `443` | `STB-LAN-IP:443` |
| **JANGAN** forward | `3001` | — (API hanya localhost; expose lewat Nginx) |
| **JANGAN** forward | `3306` (MariaDB) | — |

Langkah:

1. **STB IP LAN statik**: beri STB IP tetap, mis. `192.168.1.50`, atau DHCP reservation di router
   berdasarkan MAC STB. Pastikan `CORS_ORIGIN` & `VITE_API_URL` cocok dengan origin final.
2. **Dapatkan IP publik**: `curl -4 https://ifconfig.me`. Kalau IP publik ≠ IP WAN router, atau
   tidak bisa forward, kemungkinan **CGNAT** → pakai **Opsi B** (tunnel/VPS). IP publik yang berubah →
   pakai **dynamic DNS** (mis. `no-ip`, `DuckDNS`, router DDNS) + domain, atau tunnel.
3. **Buka/forward port** di router untuk 80/443 → `STB-LAN-IP`. Jangan forward 3001/3306.
4. **Firewall STB**: pastikan `ufw`/`iptables` mengizinkan 80/443 (dan SSH), dan MariaDB **hanya** localhost:
   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   # JANGAN: ufw allow 3001 ; ufw allow 3306
   ```
   MariaDB di kit di-bind default `127.0.0.1`. Jangan ubah `bind-address` ke `0.0.0.0`.
5. **Test dari luar** (jaringan lain / data seluler): `curl -fsS https://pondok.example.com/health`.

---

## 3. Install satu perintah di STB

SSH ke STB, lalu:

```bash
# Salin skrip ke STB (atau clone repo dulu). Contoh clone:
sudo apt-get update -y
sudo apt-get install -y git
sudo git clone https://github.com/maghfuri14/pondok.git /opt/al-hidayah-src
cd /opt/al-hidayah-src

# Review dulu:
less stb/deploy-armbian.sh

# Jalankan (Opsi A HTTPS):
sudo env PUBLIC_DOMAIN=pondok.example.com \
         PUBLIC_ORIGIN=https://pondok.example.com \
         WITH_CERTBOT=1 CERTBOT_EMAIL=admin@example.com \
         bash stb/deploy-armbian.sh
```

Atau tanpa HTTPS dulu (mis. menyiapkan tunnel terpisah), tapi **login tidak akan aman/jalan**
tanpa HTTPS di depan:

```bash
sudo bash stb/deploy-armbian.sh
```

Variabel yang bisa di-override (lihat header skrip):

- `REPO_URL`, `BRANCH`, `APP_DIR` (default `/opt/al-hidayah`)
- `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `SESSION_SECRET`
- `PUBLIC_DOMAIN`, `PUBLIC_ORIGIN`, `CORS_ORIGIN`-equivalent (`PUBLIC_ORIGIN`)
- `WITH_CERTBOT`, `CERTBOT_EMAIL`, `NODE_MAJOR`, `WRITE_ENV`

**Rahasia**: `.env` & `.env.production` **tidak** di-commit (`.gitignore` `.env*`). Skrip menulis
`.env`, `chmod 600`, owner `www-data`. `DB_PASSWORD`/`SESSION_SECRET` digenerate `openssl rand`
kalau kosong. Skrip **tidak mencetak** secret; baca dari `/opt/al-hidayah/.env`. **Jangan**
meng-commit `.env`, backup plaintext, atau file kredensial.

---

## 4. Apa yang dikerjakan skrip `deploy-armbian.sh`

Idempotent, **tidak menghapus data DB**, **tidak menimpa** `.env` yang sudah ada kecuali `WRITE_ENV=1`:

1. `apt-get` install: `git`, `curl`, `openssl`, `nginx`, `mariadb-server`, `mariadb-client`, `build-essential`.
2. Node.js `NODE_MAJOR` (default **20**) via NodeSource kalau belum ada.
3. `systemctl enable --now mariadb`.
4. `CREATE DATABASE IF NOT EXISTS al_hidayah` (`utf8mb4_unicode_ci`),
   `CREATE USER IF NOT EXISTS 'pondok'@'localhost'`, `ALTER USER`, `GRANT`, `FLUSH`.
   **DB hanya `127.0.0.1`.**
5. Clone/`git fetch` + `checkout` + `reset --hard origin/<BRANCH>`. (Untracked `.env*` tetap aman;
   `git reset --hard` tidak menghapus untracked. **Backup dulu sebelum update.**)
6. Tulis `.env` (server) + `.env.production` (Vite) kalau belum ada / `WRITE_ENV=1`.
   `VITE_API_MODE=api`, `VITE_API_URL=` (same-origin). `CORS_ORIGIN=PUBLIC_ORIGIN`.
7. `npm install --legacy-peer-deps` (`xlsx` tarball SheetJS 0.20.3; **jangan** downgrade).
8. `npm run db:migrate` (DDL dari `MIGRASI_DB.md`, `CREATE TABLE IF NOT EXISTS`, idempoten).
9. `npm run build` (production; warning chunk >500 kB ~2 MB **sudah dikenal, tidak memblokir**).
10. Pasang systemd `stb/alhidayah-api.service` → `/etc/systemd/system/alhidayah-api.service`,
    `daemon-reload`, `enable --now`, `restart`. `NODE_ENV=production`, `User=www-data`, `EnvironmentFile=.env`.
11. Pasang Nginx `stb/nginx-alhidayah.conf`, `nginx -t`, `reload`. Nonaktifkan symlink `sites-enabled/default`
    (file `sites-available/default` tidak dihapus; restore dengan `ln -s`).
12. Opsional `WITH_CERTBOT=1` → `certbot --nginx`. HTTPS lalu memerlukan `CORS_ORIGIN=https://domain`
    + restart API.

Template manual: [`env.server.example`](env.server.example), [`env.production.example`](env.production.example).

---

## 5. `.env` server (wajib, JANGAN di-commit)

Salin [`env.server.example`](env.server.example) → `/opt/al-hidayah/.env`. Minimal:

```ini
PORT=3001
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=pondok
DB_PASSWORD=<password-kuat>
DB_NAME=al_hidayah
CORS_ORIGIN=https://pondok.example.com     # PERSIS origin publik; bukan `*`; tidak diakhiri `/`
SESSION_SECRET=<openssl rand -hex 48>      # min 32 byte; ganti dari dev
SESSION_TTL_HOURS=12
```

- `NODE_ENV=production` diisi systemd; kalau `SESSION_SECRET` tetap `dev-only-session-secret`, server **menolak start**.
- `CORS_ORIGIN` tepat **satu** origin. Kalau domain berbeda untuk API, set `VITE_API_URL` origin API saja
  (**tanpa `/api`**, jangan `https://.../api` karena request sudah `/api/...`) + `CORS_ORIGIN` origin frontend,
  lalu **build ulang** (`VITE_*` tertanam saat `npm run build`).

`.env.production` (Vite): `VITE_API_MODE=api`, `VITE_API_URL=` (kosong=same-origin). Lihat
[`env.production.example`](env.production.example).

---

## 6. MariaDB di STB

Schema **satu sumber kebenaran** di `MIGRASI_DB.md`. Jangan duplikat DDL.

```bash
# Buat DB/user manual (kalau tidak pakai skrip):
sudo mariadb -e "CREATE DATABASE IF NOT EXISTS al_hidayah CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; \
CREATE USER IF NOT EXISTS 'pondok'@'localhost' IDENTIFIED BY '...'; \
GRANT ALL ON al_hidayah.* TO 'pondok'@'localhost'; FLUSH PRIVILEGES;"

cd /opt/al-hidayah
sudo npm run db:migrate
```

- `npm run db:migrate` membaca blok ```sql di `MIGRASI_DB.md`. **Jangan** ubah schema di tempat lain;
  perubahan schema wajib update `MIGRASI_DB.md` lalu migrate.
- User DB **bukan root**, hak hanya DB `al_hidayah`, password kuat. DB hanya `127.0.0.1`.
- Data produksi mulai **kosong**. **Super Admin pertama**: buka app, buat akun (`POST /api/auth/setup`,
  hanya saat `users` kosong; password min 8). **Tidak ada** `superadmin/admin123` produksi.
- `CSRF` header `x-csrf-token` wajib untuk mutation; cookie `al_hidayah_sid` httpOnly `Secure`.
- Backup `GET /api/backup`, restore `POST /api/restore`. Backup produksi **tidak** kirim `password_hash`.
  Simpan backup terenkripsi terpisah; jangan pakai backup localStorage plaintext produksi.

---

## 7. Nginx reverse proxy (disertakan)

`stb/nginx-alhidayah.conf`:

- root `/opt/al-hidayah/dist`, `try_files ... /index.html`, `client_max_body_size 10m`.
- `location /api/` → `http://127.0.0.1:3001`, header `Host`, `X-Real-IP`, `X-Forwarded-For`,
  **`X-Forwarded-Proto $scheme`** (penting cookie `Secure`/redirect di belakang proxy).
- `location /health` → `127.0.0.1:3001/health`.
- cache: `index.html`/`sw.js`/`manifest` no-cache; `/assets/` immutable.
- `listen 80`; **certbot** menambah `listen 443 ssl` + redirect. Service worker **butuh HTTPS**.

Verifikasi: `sudo nginx -t && sudo systemctl reload nginx`.

---

## 8. Operasi STB

```bash
sudo systemctl status alhidayah-api nginx mariadb
sudo systemctl restart alhidayah-api
sudo journalctl -u alhidayah-api -f
sudo journalctl -u nginx -f
sudo nginx -t

# Health (lokal di STB lalu dari luar)
curl -fsS http://127.0.0.1:3001/health
curl -fsS https://pondok.example.com/health

# Uji produksi lengkap (perlu MariaDB + .env; server boleh sudah jalan)
cd /opt/al-hidayah
npm run lint && npm run lint:server && npm test
npx tsx --test server/tests/*.test.ts
npm run test:smoke        # smoke DB live; butuh server + .env + DB_NAME
```

**Update** (setelah `git commit`/`push`; **backup DB & .env dulu**; `.env*` untracked tidak ikut reset):

```bash
cd /opt/al-hidayah
sudo git fetch --all --prune && sudo git checkout main && sudo git reset --hard origin/main
sudo npm install --legacy-peer-deps
sudo npm run db:migrate
sudo npm run build                      # kalau .env.production berubah, build ULANG
sudo systemctl restart alhidayah-api
sudo systemctl reload nginx
```

Atau re-run `sudo bash stb/deploy-armbian.sh` (`.env` tidak ditimpa). **Jangan** `git push` dari STB
tanpa kredensial; target repo `maghfuri14/pondok`.

---

## 9. Checklist keamanan publik (ringkas; lengkap di DEPLOYMENT.md)

- [ ] HTTPS aktif; HTTP→HTTPS redirect; cookie `Secure` (`NODE_ENV=production`).
- [ ] `CORS_ORIGIN` tepat satu origin publik; tidak `*`.
- [ ] `SESSION_SECRET` acak ≥32 byte; bukan nilai dev.
- [ ] `VITE_API_URL` tidak `localhost`, tidak `.../api`; rebuild setelah ubah `.env.production`.
- [ ] **Jangan forward** 3001 / 3306; MariaDB hanya `127.0.0.1`; user DB bukan root.
- [ ] Port forwarding hanya 80/443; SSH key; firewall; STB IP statik; backup `.env` & DB terenkripsi.
- [ ] Tidak ada akun demo; buat Super Admin; ganti password.
- [ ] `.env`, `.env.production`, backup, kredensial **tidak** di-commit (`.gitignore` `.env*`).
- [ ] Audit `activity_log`, backup otomatis, restore test di staging.
- [ ] CSRF `x-csrf-token`; `X-Forwarded-Proto` benar di Nginx.

---

## 10. Catatan mode lokal (bukan kit ini)

Kit ini **full production**. Proyek juga punya **mode lokal prototype** (`VITE_API_MODE=local`,
data di browser localStorage; dev `npm run dev`, **3 akun demo `admin123` hanya `npm run dev`**).
**Jangan** pakai mode lokal/dev untuk online produksi; backup lokal berisi **password plaintext**,
tidak ada auth server, race multi-tab. Mode lokal **bukan** jalur port-forwarding produksi.

---

## 11. Batas kejujuran

- Saya **tidak** punya akses SSH/kredensial/router STB Anda dari environment ini, dan saya **tidak**
  menjalankan app di STB Anda. Kit ini sudah dibuat; saya **tidak bisa memverifikasi** port-forwarding,
  DNS, CGNAT, HTTPS cert, atau service worker di perangkat Anda. Langkah di atas berdasar konfigurasi
  repo (`server/src`, `DEPLOYMENT.md`, Nginx template); verifikasi `/health`, login, CSRF, log,
  `nginx -t`, `systemctl status` di STB.
- Saya tidak meminta password/SSH key lewat chat. Jalankan skrip di STB Anda sendiri atau beri akses
  SSH yang aman. Jangan paste secret di chat.
