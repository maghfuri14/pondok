#!/usr/bin/env node
/**
 * Seed data demo LEWAT API server (bukan langsung ke database), sehingga semua
 * aturan keuangan (batas sisa, tutup buku, tanggal otomatis, log) ikut berlaku.
 *
 * Hanya untuk database demo. Wajib memakai flag --ya-demo agar tidak terjalankan
 * tanpa sengaja di produksi.
 *
 *   node server/scripts/seed-demo.mjs --ya-demo
 *   BASE_URL=http://localhost:3001/api DEMO_USER=demo DEMO_PASS=demo12345 node ... --ya-demo
 */

if (!process.argv.includes('--ya-demo')) {
  console.error('Seed ini hanya untuk database demo. Jalankan dengan flag --ya-demo.');
  process.exit(1);
}

const BASE = process.env.BASE_URL || 'http://localhost:3001/api';
const USER = process.env.DEMO_USER || 'demo';
const PASS = process.env.DEMO_PASS || 'demo12345';
const tahun = new Date().getFullYear();
const tanggal = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });

let cookie = '';
let csrf = '';

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  return { status: res.status, payload, setCookie: res.headers.get('set-cookie') };
}

function must(res, label, ok = [200, 201, 204]) {
  if (!ok.includes(res.status)) {
    throw new Error(`${label} gagal (${res.status}): ${JSON.stringify(res.payload)}`);
  }
  console.log(`✓ ${label}`);
  return res.payload?.data;
}

async function masuk() {
  const status = await api('/auth/setup-status');
  if (status.payload?.data?.needsSetup) {
    must(await api('/auth/setup', { method: 'POST', body: { nama: 'Demo Admin', username: USER, password: PASS } }), 'buat super admin demo');
  }
  const login = await api('/auth/login', { method: 'POST', body: { username: USER, password: PASS } });
  must(login, 'login super admin');
  cookie = (login.setCookie || '').split(';')[0];
  csrf = login.payload.data.csrfToken;
}

async function main() {
  await masuk();

  must(await api('/master/pengaturan/tarif', {
    method: 'PUT',
    body: { nilai: { syahriyah_mukim: 300000, syahriyah_nduduk: 200000, event_kilatan: 0, syahriyah_kilatan: 0, periode_mulai: `${tahun}-01` } },
  }), 'tarif syahriyah');

  const santri = [
    { nis: 'DEMO-001', nama: 'Ahmad Fauzi', kategori: 'Mukim' },
    { nis: 'DEMO-002', nama: 'Budi Santoso', kategori: 'Mukim' },
    { nis: 'DEMO-003', nama: 'Cahya Ramadhan', kategori: 'Nduduk' },
  ];
  const idSantri = {};
  for (const s of santri) {
    const data = must(await api('/master/santri', {
      method: 'POST',
      body: {
        ...s,
        nama_wali: `Wali ${s.nama}`,
        no_hp_santri: '081200000000',
        no_hp_wali: '081300000000',
        status: 'Aktif',
        tanggal_masuk: `${tahun}-01-01`,
      },
    }), `santri ${s.nama}`);
    idSantri[s.nis] = data.id;
  }

  const iuranKebersihan = must(await api('/master/master-iuran', {
    method: 'POST',
    body: { nama: 'Iuran Kebersihan', nominal_default: 20000, jenis_periode: 'bulanan', status: 'Aktif', keterangan: 'Demo' },
  }), 'program iuran kebersihan (bulanan)');
  must(await api('/master/master-iuran', {
    method: 'POST',
    body: { nama: 'Iuran Renovasi Masjid', nominal_default: 100000, jenis_periode: 'sekali', status: 'Aktif', keterangan: 'Demo' },
  }), 'program iuran renovasi (sekali)');

  // Syahriyah: Ahmad lunas 3 bulan, Budi mencicil bulan 1, Cahya belum bayar.
  for (const bulan of [1, 2, 3]) {
    must(await api('/pembayaran/syahriyah', {
      method: 'POST',
      body: { santri_id: idSantri['DEMO-001'], items: [{ tahun, bulan, nominal: 300000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai' },
    }), `syahriyah Ahmad bulan ${bulan}`);
  }
  must(await api('/pembayaran/syahriyah', {
    method: 'POST',
    body: { santri_id: idSantri['DEMO-002'], items: [{ tahun, bulan: 1, nominal: 150000, jenis: 'Sebagian' }], tanggal_bayar: tanggal, metode: 'Transfer' },
  }), 'syahriyah Budi bulan 1 (cicilan)');

  // Iuran: santri membayar kebersihan bulan ini; pembayar umum untuk renovasi.
  must(await api('/pembayaran/iuran', {
    method: 'POST',
    body: {
      iuran_id: iuranKebersihan.id, tipe_pembayar: 'santri', santri_id: idSantri['DEMO-001'],
      nama_pembayar: 'Ahmad Fauzi', tanggal_bayar: tanggal, nominal: 20000, metode: 'Tunai',
      periode_bulan: tanggal.slice(0, 7),
    },
  }), 'iuran kebersihan Ahmad');

  console.log('\nSeed demo selesai. Login dengan user', USER, '.');
}

main().catch((err) => {
  console.error('\nSeed gagal:', err.message);
  process.exit(1);
});
