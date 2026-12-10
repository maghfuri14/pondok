/**
 * Smoke test backend Fase 3 terhadap MySQL/MariaDB nyata.
 * Jalankan server dulu: npm run server
 * Lalu: node server/tests/smoke.mjs
 */
import assert from 'node:assert/strict';
import 'dotenv/config';
import mysql from 'mysql2/promise';

const API = 'http://localhost:3001';
const DB = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'al_hidayah',
};

const tahun = new Date().getFullYear();
const tanggal = `${tahun}-01-10`;
const sql = await mysql.createConnection(DB);

async function api(path, { method = 'GET', token, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.cookie = token;
  if (csrf) headers['x-csrf-token'] = csrf;
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  return { status: response.status, payload, setCookie: response.headers.get('set-cookie') };
}

const cookieOf = (response) => (response.setCookie || '').split(';')[0];

async function login(username, password) {
  const response = await api('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(response.status, 200, `login gagal: ${JSON.stringify(response.payload)}`);
  return { token: cookieOf(response), csrf: response.payload.data.csrfToken };
}

async function seedSantri(id, nis) {
  await sql.execute(
    `INSERT INTO santri (id, nis, nama, nama_wali, no_hp_santri, no_hp_wali, kategori, status, tanggal_masuk, created_at, updated_at)
     VALUES (?, ?, ?, 'Wali Smoke', '081234567890', '081234567891', 'Mukim', 'Aktif', ?, NOW(), NOW())`,
    [id, nis, `Santri ${id}`, `${tahun}-01-01`]
  );
  await sql.execute(
    `INSERT INTO syahriyah_bulan (id, santri_id, tahun, bulan, nominal_tagihan, total_dibayar, status)
     VALUES (?, ?, ?, 1, 300000, 0, 'Belum')`,
    [`mat-${id}`, id, tahun]
  );
}

async function fibayar(auth, santriId, nominal) {
  const response = await api('/api/pembayaran/syahriyah', {
    method: 'POST',
    token: auth.token,
    csrf: auth.csrf,
    body: {
      santri_id: santriId,
      items: [{ tahun, bulan: 1, nominal, jenis: 'Penuh' }],
      tanggal_bayar: tanggal,
      metode: 'Tunai',
    },
  });
  assert.equal(response.status, 201, `bayar gagal: ${JSON.stringify(response.payload)}`);
  return response.payload.data;
}

async function main() {
  // Tunggu server siap.
  for (let i = 0; i < 30; i += 1) {
    try {
      const health = await fetch(`${API}/health`);
      if (health.ok) break;
    } catch {
      // belum siap
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const setup = await api('/api/auth/setup-status');
  assert.equal(setup.status, 200);
  if (setup.payload.data.needsSetup) {
    const created = await api('/api/auth/setup', {
      method: 'POST',
      body: { nama: 'Smoke Admin', username: 'smokeadmin', password: 'smoke12345' },
    });
    assert.equal(created.status, 201, `setup gagal: ${JSON.stringify(created.payload)}`);
  }
  const admin = await login('smokeadmin', 'smoke12345');

  // Bersihkan sisa test sebelumnya.
  await sql.execute('DELETE FROM buku_kas');
  await sql.execute('DELETE FROM transaksi_syahriyah');
  await sql.execute('DELETE FROM keringanan_syahriyah');
  await sql.execute('DELETE FROM syahriyah_bulan');
  await sql.execute('DELETE FROM santri WHERE id LIKE "smoke-%"');
  await sql.execute('DELETE FROM users WHERE username IN ("smokeview", "smokeadmin2")');
  await sql.execute('UPDATE kuitansi_counter SET nilai_counter = 0');

  await sql.execute(
    `INSERT INTO pengaturan (kunci, nilai, updated_at) VALUES ('tarif', ?, NOW())
     ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)`,
    [JSON.stringify({ syahriyah_mukim: 300000, syahriyah_nduduk: 200000, event_kilatan: 0, syahriyah_kilatan: 0, periode_mulai: `${tahun}-01` })]
  );
  await sql.execute("DELETE FROM master_iuran WHERE id IN ('mi-smoke', 'mi-smoke-off')");
  await sql.execute(
    "INSERT INTO master_iuran (id, nama, nominal_default, jenis_periode, status, created_at, updated_at) VALUES ('mi-smoke', 'Uji Tambahan', 25000, 'sekali', 'Aktif', NOW(), NOW()), ('mi-smoke-off', 'Uji Nonaktif', 15000, 'sekali', 'Nonaktif', NOW(), NOW())"
  );
  await sql.execute("INSERT IGNORE INTO kategori_kas (jenis, nama) VALUES ('pemasukan', 'Donasi Uji'), ('pengeluaran', 'Operasional Uji')");
  await seedSantri('smoke-s1', 'SMOKE001');
  await seedSantri('smoke-s2', 'SMOKE002');
  await seedSantri('smoke-s3', 'SMOKE003');

  // 1. pembayaran & rollback dasar
  const pertama = await fibayar(admin, 'smoke-s1', 300000);
  assert.match(pertama.nomor_kuitansi, /^AH\/\d{4}\/001$/);

  const [trx] = await sql.query('SELECT * FROM transaksi_syahriyah WHERE id = ?', [pertama.id]);
  const [kas] = await sql.query('SELECT * FROM buku_kas WHERE sumber_ref_id = ?', [pertama.id]);
  const [mat] = await sql.query('SELECT * FROM syahriyah_bulan WHERE santri_id = ?', ['smoke-s1']);
  assert.equal(trx.length, 1, 'transaksi tersimpan');
  assert.equal(kas[0].sumber_modul, 'syahriyah');
  assert.equal(kas[0].nominal, 300000);
  assert.equal(Number(mat[0].total_dibayar), 300000);
  assert.equal(mat[0].status, 'Lunas');
  console.log('✓ bayar syahriyah: transaksi + kas + matriks + kuitansi');

  // 2. konkurensi: dua pembayaran bersamaan harus dapat nomor berbeda
  const [a, b] = await Promise.all([
    fibayar(admin, 'smoke-s2', 150000),
    fibayar(admin, 'smoke-s2', 150000),
  ]);
  assert.notEqual(a.nomor_kuitansi, b.nomor_kuitansi, 'nomor kuitansi harus unik');
  const [counter] = await sql.query('SELECT nilai_counter FROM kuitansi_counter WHERE tahun = ?', [tahun]);
  assert.equal(Number(counter[0].nilai_counter), 3);
  console.log('✓ konkurensi: kuitansi unik & counter = 3');

  // 3. pembatalan lunak: transaksi ditandai Dibatalkan, kas asli tetap, entri pembalik dibuat, counter tetap maju
  const batalTanpaAlasan = await api(`/api/pembayaran/syahriyah/${pertama.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: {},
  });
  assert.equal(batalTanpaAlasan.status, 400, 'pembatalan tanpa alasan harus ditolak');

  const batalkan = await api(`/api/pembayaran/syahriyah/${pertama.id}/batalkan`, {
    method: 'POST',
    token: admin.token,
    csrf: admin.csrf,
    body: { alasan: 'Salah input nominal' },
  });
  assert.equal(batalkan.status, 200, `batal gagal: ${JSON.stringify(batalkan.payload)}`);

  const [trx2] = await sql.query('SELECT * FROM transaksi_syahriyah WHERE id = ?', [pertama.id]);
  const [kasAsli] = await sql.query('SELECT * FROM buku_kas WHERE sumber_ref_id = ?', [pertama.id]);
  const [kasPembalik] = await sql.query('SELECT * FROM buku_kas WHERE pembalik_dari_id = ?', [kas[0].id]);
  const [mat2] = await sql.query('SELECT * FROM syahriyah_bulan WHERE santri_id = ? AND bulan = 1', ['smoke-s1']);
  const [counter2] = await sql.query('SELECT nilai_counter FROM kuitansi_counter WHERE tahun = ?', [tahun]);
  assert.equal(trx2.length, 1, 'transaksi tidak boleh dihapus');
  assert.equal(trx2[0].status, 'Dibatalkan');
  assert.equal(trx2[0].alasan_batal, 'Salah input nominal');
  assert.equal(kasAsli.length, 1, 'entri kas asli tidak boleh dihapus');
  assert.equal(kasPembalik.length, 1, 'entri pembalik harus dibuat');
  assert.equal(kasPembalik[0].jenis, 'Pengeluaran');
  assert.equal(Number(kasPembalik[0].nominal), 300000);
  assert.equal(Number(mat2[0].total_dibayar), 0);
  assert.equal(mat2[0].status, 'Belum');
  assert.equal(Number(counter2[0].nilai_counter), 3, 'counter tidak boleh mundur');
  console.log('✓ batalkan: transaksi ditandai, kas dibalik dengan pembalik, matriks kembali');

  const batalLagi = await api(`/api/pembayaran/syahriyah/${pertama.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Coba lagi' },
  });
  assert.equal(batalLagi.status, 409, 'pembatalan ganda harus ditolak');
  const [pembalikCount] = await sql.query('SELECT COUNT(*) AS n FROM buku_kas WHERE pembalik_dari_id = ?', [kas[0].id]);
  assert.equal(Number(pembalikCount[0].n), 1, 'hanya satu pembalik');
  console.log('✓ pembatalan ganda ditolak; hanya satu entri pembalik');

  // 4. otorisasi: pemilik tidak bisa mutation
  const user = await api('/api/master/users', {
    method: 'POST',
    token: admin.token,
    csrf: admin.csrf,
    body: { nama: 'Smoke Viewer', username: 'smokeview', password: 'smoke12345', role: 'pemilik' },
  });
  assert.equal(user.status, 201);
  const viewer = await login('smokeview', 'smoke12345');
  const ditolak = await api('/api/master/santri', {
    method: 'POST',
    token: viewer.token,
    csrf: viewer.csrf,
    body: { nis: 'SMOKE999', nama: 'Tidak boleh' },
  });
  assert.equal(ditolak.status, 403, 'pemilik harus ditolak');
  console.log('✓ otorisasi: pemilik mendapat 403 untuk mutation');

  const adminBiasa = await api('/api/master/users', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { nama: 'Smoke Admin Biasa', username: 'smokeadmin2', password: 'smoke12345', role: 'admin' },
  });
  assert.equal(adminBiasa.status, 201);
  const adminDua = await login('smokeadmin2', 'smoke12345');
  await seedSantri('smoke-s5', 'SMOKE005');
  const bayarDulu = await fibayar(admin, 'smoke-s5', 1);
  const batalOlehAdmin = await api(`/api/pembayaran/syahriyah/${bayarDulu.id}/batalkan`, {
    method: 'POST', token: adminDua.token, csrf: adminDua.csrf, body: { alasan: 'Oleh admin biasa' },
  });
  assert.equal(batalOlehAdmin.status, 403, 'hanya super_admin yang boleh membatalkan');
  console.log('✓ pembatalan hanya untuk super_admin (admin biasa 403)');

  // 5. keringanan Super Admin: potong tagihan lalu cabut → kembali ke nominal asli
  const keringanan = await api('/api/keringanan/syahriyah', {
    method: 'POST',
    token: admin.token,
    csrf: admin.csrf,
    body: {
      santri_id: 'smoke-s3',
      tahun,
      bulan_mulai: 1,
      bulan_selesai: 1,
      jenis: 'kustom',
      nominal_per_bulan: 100000,
      keterangan: 'Smoke test',
    },
  });
  assert.equal(keringanan.status, 201, `keringanan gagal: ${JSON.stringify(keringanan.payload)}`);

  const [matKeringanan] = await sql.query(
    'SELECT nominal_tagihan FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = 1',
    ['smoke-s3', tahun]
  );
  assert.equal(Number(matKeringanan[0].nominal_tagihan), 200000, 'tagihan dipotong 100rb');

  const daftarKeringanan = await api(`/api/keringanan?santri_id=smoke-s3&tahun=${tahun}`, {
    token: admin.token,
  });
  assert.equal(daftarKeringanan.payload.data.length, 1);
  console.log('✓ keringanan super admin: tagihan 300rb menjadi 200rb');

  const cabut = await api(`/api/keringanan/${keringanan.payload.data.id}`, {
    method: 'DELETE',
    token: admin.token,
    csrf: admin.csrf,
    body: { dariBulan: 1 },
  });
  assert.equal(cabut.status, 204);
  const [matPulih] = await sql.query(
    'SELECT nominal_tagihan FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = 1',
    ['smoke-s3', tahun]
  );
  assert.equal(Number(matPulih[0].nominal_tagihan), 300000, 'tagihan kembali setelah dicabut');
  console.log('✓ cabut keringanan: nominal asli dipulihkan');

  // 6. kelebihan bayar: keringanan ditolak bila tagihan baru < yang sudah dibayar
  const tolak = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s2', tahun, bulan_mulai: 1, bulan_selesai: 1, jenis: 'penuh', keterangan: 'uji' },
  });
  assert.equal(tolak.status, 409, 'keringanan penuh atas bulan yang sudah dibayar harus ditolak');
  console.log('✓ kelebihan bayar: keringanan ditolak dengan 409');

  // 7. konkurensi (K1): dua pembayaran 200rb bersamaan pada tagihan 300rb
  await seedSantri('smoke-s4', 'SMOKE004');
  const bayarBersamaan = () => api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s4', items: [{ tahun, bulan: 1, nominal: 200000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai' },
  });
  const duaSekaligus = await Promise.all([bayarBersamaan(), bayarBersamaan()]);
  const statuses = duaSekaligus.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 400], `tepat satu pembayaran harus lolos: ${statuses}`);
  const [matS4] = await sql.query('SELECT total_dibayar, status FROM syahriyah_bulan WHERE santri_id = ? AND bulan = 1', ['smoke-s4']);
  const [kasS4] = await sql.query("SELECT COALESCE(SUM(nominal),0) AS total FROM buku_kas WHERE sumber_modul = 'syahriyah' AND sumber_ref_id IN (SELECT id FROM transaksi_syahriyah WHERE santri_id = 'smoke-s4')");
  assert.equal(Number(matS4[0].total_dibayar), 200000, 'total matriks harus sama dengan satu pembayaran');
  assert.equal(Number(kasS4[0].total), 200000, 'kas harus sama dengan matriks');
  assert.equal(matS4[0].status, 'Sebagian');
  console.log('✓ konkurensi: tidak ada lost update; matriks = kas = 200rb');

  // 8. K2: keringanan bulan 12 dicabut sebelum bulan mulainya → bulan 12 kembali ke tarif penuh
  await sql.execute(
    `INSERT INTO syahriyah_bulan (id, santri_id, tahun, bulan, nominal_tagihan, total_dibayar, status)
     VALUES ('mat-s3-12', 'smoke-s3', ?, 12, 300000, 0, 'Belum')`, [tahun]);
  const k12 = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s3', tahun, bulan_mulai: 12, bulan_selesai: 12, jenis: 'kustom', nominal_per_bulan: 100000 },
  });
  assert.equal(k12.status, 201, `keringanan bulan 12 gagal: ${JSON.stringify(k12.payload)}`);
  const cabut12 = await api(`/api/keringanan/${k12.payload.data.id}`, {
    method: 'DELETE', token: admin.token, csrf: admin.csrf, body: { dariBulan: 11 },
  });
  assert.equal(cabut12.status, 204);
  const [mat12] = await sql.query('SELECT nominal_tagihan, keringanan FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = 12', ['smoke-s3', tahun]);
  assert.equal(Number(mat12[0].nominal_tagihan), 300000, 'bulan yang belum mulai harus kembali ke tarif penuh');
  assert.equal(Number(mat12[0].keringanan), 0);
  console.log('✓ cabut keringanan: bulan yang belum mulai ikut dipulihkan (K2)');

  // 9. K3: log audit tidak dipangkas (lebih dari 500 entri tetap tersimpan)
  const [sebelum] = await sql.query('SELECT COUNT(*) AS n FROM activity_log');
  const batchLog = [];
  for (let i = 0; i < 510; i += 1) {
    batchLog.push(['smoke-log-' + i + '-' + Date.now(), new Date(), 'Sistem', 'Ubah', 'uji retensi', null, null]);
  }
  await sql.query('INSERT INTO activity_log (id, waktu, modul, aksi, deskripsi, ref_id, user_id) VALUES ?', [batchLog]);
  await fibayar(admin, 'smoke-s4', 1).catch(() => null);
  const [sesudah] = await sql.query('SELECT COUNT(*) AS n FROM activity_log');
  assert.ok(Number(sesudah[0].n) >= Number(sebelum[0].n) + 510, 'activity_log tidak boleh dipangkas');
  console.log('✓ audit log tidak dipangkas (K3)');

  // 10. T1: iuran tambahan diverifikasi ke master_iuran
  await seedSantri('smoke-s6', 'SMOKE006');
  const tambahanNonaktif = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s6', items: [{ tahun, bulan: 1, nominal: 100000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai',
      iuran_tambahan: [{ id: 'mi-smoke-off', nama: 'Uji Nonaktif', nominal: 15000 }] },
  });
  assert.equal(tambahanNonaktif.status, 400, 'master iuran nonaktif harus ditolak');
  const tambahanAsli = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s6', items: [{ tahun, bulan: 1, nominal: 100000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai',
      iuran_tambahan: [{ id: 'mi-smoke', nama: 'Uji Tambahan', nominal: 25000 }] },
  });
  assert.equal(tambahanAsli.status, 201, `iuran tambahan benar harus lolos: ${JSON.stringify(tambahanAsli.payload)}`);
  const [kasTambahan] = await sql.query('SELECT nominal FROM buku_kas WHERE sumber_ref_id = ?', [tambahanAsli.payload.data.id]);
  assert.equal(Number(kasTambahan[0].nominal), 125000, 'kas = item + iuran tambahan dari master_iuran');
  console.log('✓ T1: iuran tambahan dicek ke master_iuran (nonaktif 400, aktif masuk kas)');

  // 11. T2: validasi kas manual dan proteksi entri pembalik
  const kasNegatif = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: -5 },
  });
  assert.equal(kasNegatif.status, 400, 'nominal negatif harus ditolak');
  const kasKategoriSistem = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal, jenis: 'Pemasukan', kategori_nama: 'Syahriyah', nominal: 5000 },
  });
  assert.equal(kasKategoriSistem.status, 400, 'kategori sistem tidak boleh dipakai manual');
  const kasTanggal = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal: '2026-02-31', jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 5000 },
  });
  assert.equal(kasTanggal.status, 400, 'tanggal mustahil harus ditolak');
  const kasManual = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 5000, keterangan: 'uji' },
  });
  assert.equal(kasManual.status, 201, `kas manual valid harus lolos: ${JSON.stringify(kasManual.payload)}`);
  const kasId = kasManual.payload.data.id;
  const kasUndo = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { id: 'kas-undo-uji', tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 1000 },
  });
  assert.equal(kasUndo.status, 201);
  assert.equal(kasUndo.payload.data.id, 'kas-undo-uji', 'undo harus mempertahankan id asli');
  const kasUndoDuplikat = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { id: 'kas-undo-uji', tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 1000 },
  });
  assert.equal(kasUndoDuplikat.status, 409, 'id kas ganda harus ditolak');
  const ubahNominal = await api(`/api/master/kas/${kasId}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nominal: 7000 },
  });
  assert.equal(ubahNominal.status, 200, `ubah kas manual valid: ${JSON.stringify(ubahNominal.payload)}`);
  const ubahKeNegatif = await api(`/api/master/kas/${kasId}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nominal: 0 },
  });
  assert.equal(ubahKeNegatif.status, 400, 'ubah ke nominal 0 harus ditolak');
  const [pembalikRows] = await sql.query('SELECT id FROM buku_kas WHERE pembalik_dari_id IS NOT NULL LIMIT 1');
  const pembalikS1 = pembalikRows[0];
  const ubahPembalik = await api(`/api/master/kas/${pembalikS1.id}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nominal: 1 },
  });
  assert.equal(ubahPembalik.status, 403, `entri pembalik tidak boleh diubah: ${pembalikS1.id} → ${JSON.stringify(ubahPembalik.payload)}`);
  console.log('✓ T2: kas manual divalidasi; entri pembalik dilindungi');

  // 12. S2: rekonsiliasi harus bersih setelah semua operasi di atas
  const rek = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  assert.equal(rek.status, 200);
  assert.equal(rek.payload.data.ok, true, `rekonsiliasi menemukan masalah: ${JSON.stringify(rek.payload.data.masalah)}`);
  console.log('✓ S2: rekonsiliasi transaksi, kas, dan matriks bersih');
  // 12b. S2 negatif: matriks dirusak harus terdeteksi, lalu dikembalikan
  await sql.execute("UPDATE syahriyah_bulan SET total_dibayar = total_dibayar + 1 WHERE santri_id = 'smoke-s4' AND bulan = 1");
  const rekRusak = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  assert.equal(rekRusak.payload.data.ok, false, 'matriks rusak harus terdeteksi');
  assert.ok(rekRusak.payload.data.masalah.some((m) => m.modul === 'syahriyah'), 'masalah harus menunjuk modul syahriyah');
  await sql.execute("UPDATE syahriyah_bulan SET total_dibayar = total_dibayar - 1 WHERE santri_id = 'smoke-s4' AND bulan = 1");
  const rekPulih = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  assert.equal(rekPulih.payload.data.ok, true, 'setelah dipulihkan, rekonsiliasi kembali bersih');
  console.log('✓ S2 negatif: kerusakan matriks terdeteksi dan kembali bersih');

  console.log('\nSMOKE TEST LULUS');
}

main()
  .catch((error) => {
    console.error('SMOKE TEST GAGAL:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sql.end();
  });
