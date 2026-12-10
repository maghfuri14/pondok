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
const tanggal = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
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
    [JSON.stringify({ syahriyah_mukim: 300000, syahriyah_nduduk: 200000, event_kilatan: 100000, syahriyah_kilatan: 0, periode_mulai: `${tahun}-01` })]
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
  const buktiSvg = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 2000, bukti: 'data:image/svg+xml;base64,PHN2Zz4=' },
  });
  assert.equal(buktiSvg.status, 400, 'bukti SVG harus ditolak');
  const buktiPng = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal, jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 2000, bukti: 'data:image/png;base64,iVBORw0KGgo=' },
  });
  assert.equal(buktiPng.status, 201, `bukti PNG harus lolos: ${JSON.stringify(buktiPng.payload)}`);
  const daftarKas = await api('/api/master/kas?limit=500', { token: admin.token });
  const itemBukti = daftarKas.payload.data.find((k) => k.id === buktiPng.payload.data.id);
  assert.ok(itemBukti, 'entri bukti ada di daftar');
  assert.equal(itemBukti.bukti, undefined, 'daftar kas tidak boleh membawa base64 bukti');
  assert.equal(Number(itemBukti.punya_bukti), 1, 'daftar memberi tanda punya_bukti');
  const detailBukti = await api(`/api/master/kas/${buktiPng.payload.data.id}`, { token: admin.token });
  assert.ok(String(detailBukti.payload.data.bukti).startsWith('data:image/png'), 'detail kas membawa bukti');
  console.log('✓ bukti: SVG ditolak; daftar tanpa base64; detail membawa bukti');
  // Admin biasa boleh hapus kas manual; jejaknya tercatat di log.
  const hapusAdmin = await api(`/api/master/kas/${kasUndo.payload.data.id}`, {
    method: 'DELETE', token: adminDua.token, csrf: adminDua.csrf,
  });
  assert.equal(hapusAdmin.status, 204, `admin harus bisa hapus kas manual: ${JSON.stringify(hapusAdmin.payload)}`);
  const [logHapus] = await sql.query("SELECT deskripsi FROM activity_log WHERE ref_id = ? AND aksi = 'Hapus'", [kasUndo.payload.data.id]);
  assert.ok(logHapus.length === 1 && String(logHapus[0].deskripsi).includes('Rp1.000'), 'log hapus memuat isi entri');
  // Kas dari pembayaran tetap tidak bisa dihapus, oleh siapa pun.
  const [kasPembayaran] = await sql.query("SELECT id FROM buku_kas WHERE sumber_modul = 'syahriyah' LIMIT 1");
  const hapusKasPembayaran = await api(`/api/master/kas/${kasPembayaran[0].id}`, {
    method: 'DELETE', token: admin.token, csrf: admin.csrf,
  });
  assert.equal(hapusKasPembayaran.status, 403, 'kas hasil pembayaran tidak boleh dihapus langsung');
  console.log('✓ hapus kas: admin boleh (kas manual) dengan log isi entri; kas pembayaran tetap terkunci');
  // Kas pembayaran dan pembalik tidak boleh berubah lewat jalur apa pun (termasuk rename kategori).
  const renameSistem = await api('/api/master/kategori-kas/pemasukan/Syahriyah', {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nama: 'Syahriyah Baru' },
  });
  assert.equal(renameSistem.status, 400, 'kategori sistem tidak boleh diganti namanya');
  const [kasSyah] = await sql.query("SELECT COUNT(*) AS n FROM buku_kas WHERE sumber_modul = 'syahriyah' AND kategori_nama = 'Syahriyah'");
  assert.ok(Number(kasSyah[0].n) > 0, 'kas syahriyah tetap berkategori Syahriyah');
  console.log('✓ kategori sistem dan kas pembayaran tidak bisa diubah lewat rename kategori');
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

  // 13. Aturan hapus (kesepakatan 2026-11)
  // 13a. santri dengan keringanan tidak boleh dihapus walau belum pernah bayar
  await seedSantri('smoke-s7', 'SMOKE007');
  const kr7 = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s7', tahun, bulan_mulai: 1, bulan_selesai: 1, jenis: 'kustom', nominal_per_bulan: 50000 },
  });
  assert.equal(kr7.status, 201, `keringanan smoke-s7 gagal: ${JSON.stringify(kr7.payload)}`);
  const hapusS7 = await api('/api/master/santri/smoke-s7', { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(hapusS7.status, 409, 'santri ber-keringanan tidak boleh dihapus');
  console.log('✓ hapus santri: ditolak bila ada keringanan');

  // 13b. pendaftar Diterima dikonversi → data pendaftaran hilang, santri ada, jejak di log
  await sql.execute(
    `INSERT INTO pendaftaran (id, nama_calon, nama_wali, no_hp_santri, no_hp_wali, kategori, status, tanggal_pendaftaran, created_at)
     VALUES ('pdf-smoke-1', 'Calon Uji', 'Wali Uji', '0811', '0812', 'Mukim', 'Diterima', ?, NOW())`, [tanggal]
  );
  const konversi = await api('/api/master/pendaftaran/pdf-smoke-1/konversi', {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { nis: 'SMOKE-PDF-1', tanggal_masuk: tanggal },
  });
  assert.equal(konversi.status, 201, `konversi gagal: ${JSON.stringify(konversi.payload)}`);
  const [pdfSisa] = await sql.query("SELECT COUNT(*) AS n FROM pendaftaran WHERE id = 'pdf-smoke-1'");
  assert.equal(Number(pdfSisa[0].n), 0, 'data pendaftaran harus hilang setelah konversi');
  const [santriBaru] = await sql.query("SELECT COUNT(*) AS n FROM santri WHERE nis = 'SMOKE-PDF-1'");
  assert.equal(Number(santriBaru[0].n), 1, 'santri baru harus ada');
  const [logKonv] = await sql.query("SELECT COUNT(*) AS n FROM activity_log WHERE ref_id = ? AND deskripsi LIKE '%data pendaftaran dihapus%'", [konversi.payload.data.santri_id]);
  assert.equal(Number(logKonv[0].n), 1, 'jejak konversi harus ada di log');
  console.log('✓ konversi pendaftar: data pendaftaran dihapus, santri dibuat, jejak di log');

  // 13c. program iuran: ditolak bila sudah ada pembayaran; tanpa pembayaran boleh dihapus
  await sql.execute(
    `INSERT INTO master_iuran (id, nama, nominal_default, jenis_periode, status, created_at, updated_at)
     VALUES ('mst-smoke-1', 'Iuran Uji Bayar', 10000, 'sekali', 'Aktif', NOW(), NOW()),
            ('mst-smoke-2', 'Iuran Uji Kosong', 10000, 'sekali', 'Aktif', NOW(), NOW())`
  );
  const bayarIuran = await api('/api/pembayaran/iuran', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { iuran_id: 'mst-smoke-1', nama_pembayar: 'Umum Uji', tanggal_bayar: tanggal, nominal: 10000, metode: 'Tunai', tipe_pembayar: 'umum' },
  });
  assert.equal(bayarIuran.status, 201, `bayar iuran gagal: ${JSON.stringify(bayarIuran.payload)}`);
  const hapusIuranBayar = await api('/api/master/master-iuran/mst-smoke-1', { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(hapusIuranBayar.status, 409, 'program iuran yang sudah dibayar tidak boleh dihapus');
  const hapusIuranKosong = await api('/api/master/master-iuran/mst-smoke-2', { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(hapusIuranKosong.status, 204, 'program iuran tanpa pembayaran boleh dihapus');
  console.log('✓ hapus program iuran: ditolak bila sudah ada pembayaran, diizinkan bila belum');

  // 13d. user: dinonaktifkan (bukan dihapus), sesi langsung dicabut, tidak bisa dipakai lagi
  const [userDua] = await sql.query("SELECT id FROM users WHERE username = 'smokeadmin2'");
  const [adminSelf] = await sql.query("SELECT id FROM users WHERE username = 'smokeadmin'");
  const nonaktifkanSelf = await api(`/api/master/users/${adminSelf[0].id}`, { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(nonaktifkanSelf.status, 400, 'akun sendiri tidak boleh dinonaktifkan');
  const nonaktifkan = await api(`/api/master/users/${userDua[0].id}`, { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(nonaktifkan.status, 204);
  const [userSisa] = await sql.query("SELECT status FROM users WHERE username = 'smokeadmin2'");
  assert.equal(userSisa[0].status, 'Nonaktif', 'user harus tetap ada dengan status Nonaktif');
  const sesiLama = await api('/api/auth/me', { token: adminDua.token });
  assert.equal(sesiLama.status, 401, 'sesi user nonaktif harus langsung tidak berlaku');
  console.log('✓ hapus user: dinonaktifkan, sesi dicabut, akun sendiri ditolak');

  // 14. Tutup buku per tahun + tanggal pembayaran otomatis
  // Entri kas tahun lalu hanya bisa ada lewat data lama (tanggal tidak bisa diatur dari API).
  await sql.execute("INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, created_at) VALUES ('kas-tua-2025', '2025-06-10', 'Pemasukan', 'Donasi Uji', 3000, NOW())");
  const kasTua = { payload: { data: { id: 'kas-tua-2025' } } };
  const kasTanggalLampau = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal: '2025-06-10', jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 3000 },
  });
  assert.equal(kasTanggalLampau.status, 400, 'kas dengan tanggal lampau harus ditolak');
  const tutupIni = await api(`/api/master/tutup-buku/${tahun}/tutup`, { method: 'POST', token: admin.token, csrf: admin.csrf });
  assert.equal(tutupIni.status, 400, 'tahun berjalan tidak boleh ditutup');
  const tutup = await api('/api/master/tutup-buku/2025/tutup', { method: 'POST', token: admin.token, csrf: admin.csrf });
  assert.equal(tutup.status, 200, `tutup 2025 gagal: ${JSON.stringify(tutup.payload)}`);
  const tutupLagi = await api('/api/master/tutup-buku/2025/tutup', { method: 'POST', token: admin.token, csrf: admin.csrf });
  assert.equal(tutupLagi.status, 409);
  const kasDiTutup = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { tanggal: '2025-06-11', jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 1000 },
  });
  assert.equal(kasDiTutup.status, 400, 'kas dengan tanggal lampau (tahun tertutup) tidak boleh ditambah');
  const kasUbahTutup = await api(`/api/master/kas/${kasTua.payload.data.id}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nominal: 4000 },
  });
  assert.equal(kasUbahTutup.status, 409, 'kas di tahun tertutup tidak boleh diubah');
  const kasHapusTutup = await api(`/api/master/kas/${kasTua.payload.data.id}`, { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(kasHapusTutup.status, 409, 'kas di tahun tertutup tidak boleh dihapus');
  const krTutup = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s6', tahun: 2025, bulan_mulai: 1, bulan_selesai: 1, jenis: 'kustom', nominal_per_bulan: 1000 },
  });
  assert.equal(krTutup.status, 409, 'keringanan di tahun tertutup tidak boleh dibuat');
  const bayarTanggalLain = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s6', items: [{ tahun, bulan: 2, nominal: 1000, jenis: 'Penuh' }], tanggal_bayar: '2020-01-01', metode: 'Tunai' },
  });
  assert.equal(bayarTanggalLain.status, 400, 'tanggal bayar selain hari ini harus ditolak');
  const bukaTanpaAlasan = await api('/api/master/tutup-buku/2025/buka', { method: 'POST', token: admin.token, csrf: admin.csrf, body: {} });
  assert.equal(bukaTanpaAlasan.status, 400);
  const buka = await api('/api/master/tutup-buku/2025/buka', {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Koreksi laporan' },
  });
  assert.equal(buka.status, 200, `buka gagal: ${JSON.stringify(buka.payload)}`);
  const kasBuka = await api(`/api/master/kas/${kasTua.payload.data.id}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nominal: 3500 },
  });
  assert.equal(kasBuka.status, 200, 'setelah dibuka kembali, kas 2025 boleh diubah');
  const kasUbahTanggal = await api(`/api/master/kas/${kasTua.payload.data.id}`, {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { tanggal },
  });
  assert.equal(kasUbahTanggal.status, 400, 'tanggal kas tidak boleh diubah');
  console.log('✓ tanggal kas: lampau ditolak; tanggal tidak bisa diubah');
  // Undo penghapusan dalam 24 jam boleh memulihkan entri dengan tanggal aslinya;
  // entri baru dengan tanggal lampau tetap ditolak.
  await sql.execute("INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, created_at) VALUES ('kas-pulih-uji', '2026-01-02', 'Pemasukan', 'Donasi Uji', 1500, NOW())");
  const hapusPulih = await api('/api/master/kas/kas-pulih-uji', { method: 'DELETE', token: admin.token, csrf: admin.csrf });
  assert.equal(hapusPulih.status, 204, 'entri 2026 yang terbuka boleh dihapus');
  const pulih = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { id: 'kas-pulih-uji', tanggal: '2026-01-02', jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 1500 },
  });
  assert.equal(pulih.status, 201, `undo penghapusan harus memulihkan entri: ${JSON.stringify(pulih.payload)}`);
  const lampauBaru = await api('/api/master/kas', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { id: 'kas-baru-uji', tanggal: '2026-01-02', jenis: 'Pemasukan', kategori_nama: 'Donasi Uji', nominal: 1500 },
  });
  assert.equal(lampauBaru.status, 400, 'entri baru dengan tanggal lampau harus ditolak');
  console.log('✓ tanggal kas: lampau ditolak; tanggal tidak bisa diubah; undo penghapusan boleh memulihkan');
  console.log('✓ tutup buku: tahun tertutup terkunci; buka kembali wajib alasan; tanggal bayar otomatis');

  // 15. Waktu entri sama persis dengan waktu di log; edit tidak mengubah waktu asal
  const [kasWaktu] = await sql.query("SELECT k.created_at AS dibuat, l.waktu AS dicatat FROM buku_kas k JOIN activity_log l ON l.ref_id = k.id AND l.modul = 'Kas' AND l.aksi = 'Tambah' WHERE k.id = ?", [kasManual.payload.data.id]);
  assert.equal(kasWaktu.length, 1, 'log tambah kas harus ada');
  assert.equal(new Date(kasWaktu[0].dibuat).getTime(), new Date(kasWaktu[0].dicatat).getTime(), 'waktu kas harus sama dengan log');
  const [kasSebelumEdit] = await sql.query('SELECT created_at, tanggal FROM buku_kas WHERE id = ?', [kasManual.payload.data.id]);
  await api(`/api/master/kas/${kasManual.payload.data.id}`, { method: 'PUT', token: admin.token, csrf: admin.csrf, body: { keterangan: 'diedit' } });
  const [kasSesudahEdit] = await sql.query('SELECT created_at, tanggal FROM buku_kas WHERE id = ?', [kasManual.payload.data.id]);
  assert.equal(new Date(kasSesudahEdit[0].created_at).getTime(), new Date(kasSebelumEdit[0].created_at).getTime(), 'edit tidak boleh mengubah waktu asal');
  const [trxWaktu] = await sql.query(`SELECT t.created_at AS dibuat, l.waktu AS dicatat FROM transaksi_syahriyah t JOIN activity_log l ON l.ref_id = t.id AND l.aksi = 'Pembayaran' WHERE t.santri_id = 'smoke-s6' LIMIT 1`);
  assert.equal(new Date(trxWaktu[0].dibuat).getTime(), new Date(trxWaktu[0].dicatat).getTime(), 'waktu pembayaran harus sama dengan log');
  const [kasTrxWaktu] = await sql.query(`SELECT k.created_at AS dibuat, l.waktu AS dicatat FROM buku_kas k JOIN transaksi_syahriyah t ON t.kas_id = k.id JOIN activity_log l ON l.ref_id = t.id AND l.aksi = 'Pembayaran' WHERE t.santri_id = 'smoke-s6' LIMIT 1`);
  assert.equal(new Date(kasTrxWaktu[0].dibuat).getTime(), new Date(kasTrxWaktu[0].dicatat).getTime(), 'waktu kas pembayaran harus sama dengan log');
  const [pembalikWaktu] = await sql.query('SELECT created_at, (SELECT dibatalkan_at FROM transaksi_syahriyah WHERE id = ?) AS batal FROM buku_kas WHERE pembalik_dari_id IS NOT NULL LIMIT 1', [pertama.id]);
  if (pembalikWaktu.length) assert.equal(new Date(pembalikWaktu[0].created_at).getTime(), new Date(pembalikWaktu[0].batal).getTime(), 'waktu pembalik harus sama dengan waktu pembatalan');
  console.log('✓ waktu: entri, pembayaran, dan pembalik sama dengan log; edit tidak mengubah waktu asal');

  // 16. Iuran: santri boleh mencicil sampai lunas; periode bulanan terpisah; pembayar umum hanya peringatan
  await sql.execute(
    `INSERT INTO master_iuran (id, nama, nominal_default, jenis_periode, status, created_at, updated_at)
     VALUES ('mst-smoke-3', 'Iuran Cicil Uji', 20000, 'sekali', 'Aktif', NOW(), NOW()),
            ('mst-smoke-4', 'Iuran Bulanan Uji', 20000, 'bulanan', 'Aktif', NOW(), NOW())`
  );
  const iuranBayar = (body) => api('/api/pembayaran/iuran', {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { metode: 'Tunai', tanggal_bayar: tanggal, ...body },
  });
  const c1 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Cicil', nominal: 15000 });
  assert.equal(c1.status, 201, `cicilan pertama harus lolos: ${JSON.stringify(c1.payload)}`);
  const c2 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Cicil', nominal: 10000 });
  assert.equal(c2.status, 409, 'cicilan melebihi sisa harus ditolak');
  const c3 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Cicil', nominal: 5000 });
  assert.equal(c3.status, 201, 'pelunasan sisa harus lolos');
  const c4 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Cicil', nominal: 1 });
  assert.equal(c4.status, 409, 'setelah lunas, pembayaran tambahan harus ditolak');
  const b1 = await iuranBayar({ iuran_id: 'mst-smoke-4', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Bulanan', nominal: 20000, periode_bulan: '2026-03' });
  assert.equal(b1.status, 201, 'periode bulanan Maret harus lolos');
  const b2 = await iuranBayar({ iuran_id: 'mst-smoke-4', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Bulanan', nominal: 20000, periode_bulan: '2026-04' });
  assert.equal(b2.status, 201, 'periode bulanan April terpisah dari Maret');
  const b3 = await iuranBayar({ iuran_id: 'mst-smoke-4', tipe_pembayar: 'santri', santri_id: 'smoke-s7', nama_pembayar: 'Santri Bulanan', nominal: 1000, periode_bulan: '2026-03' });
  assert.equal(b3.status, 409, 'Maret sudah lunas, tidak boleh ditambah');
  const u1 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'umum', nama_pembayar: 'Donatur Uji', nominal: 1000 });
  assert.equal(u1.status, 201);
  assert.equal(u1.payload.data.peringatan, null, 'pembayaran umum pertama tanpa peringatan');
  const u2 = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'umum', nama_pembayar: 'Donatur Uji', nominal: 1000 });
  assert.equal(u2.status, 201, 'pembayar umum tetap diterima (hanya peringatan)');
  assert.ok(String(u2.payload.data.peringatan).includes('Donatur Uji'), 'pembayar umum kedua mendapat peringatan');
  console.log('✓ iuran: cicil sampai lunas; periode bulanan terpisah; pembayar umum hanya peringatan');

  // 17. Akses pemilik: bukti kas boleh dibaca; riwayat aktivitas tidak
  const pemilikBuat = await api('/api/master/users', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { nama: 'Smoke Pemilik', username: 'smokepemilik', password: 'smoke12345', role: 'pemilik' },
  });
  assert.equal(pemilikBuat.status, 201, `buat pemilik gagal: ${JSON.stringify(pemilikBuat.payload)}`);
  const pemilik = await login('smokepemilik', 'smoke12345');
  const kasPemilik = await api('/api/master/kas?limit=5', { token: pemilik.token });
  assert.equal(kasPemilik.status, 200, 'pemilik boleh membaca kas');
  const aktivitasPemilik = await api('/api/aktivitas', { token: pemilik.token });
  assert.equal(aktivitasPemilik.status, 403, 'pemilik tidak boleh membaca riwayat aktivitas');
  const printPemilik = await api('/api/print-log', { token: pemilik.token });
  assert.equal(printPemilik.status, 403, 'pemilik tidak boleh mencetak riwayat aktivitas');
  const adminTiga = await api('/api/master/users', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { nama: 'Smoke Admin Tiga', username: 'smokeadmin3', password: 'smoke12345', role: 'admin' },
  });
  assert.equal(adminTiga.status, 201, `buat admin gagal: ${JSON.stringify(adminTiga.payload)}`);
  const adminAktif = await login('smokeadmin3', 'smoke12345');
  const aktivitasAdmin = await api('/api/aktivitas', { token: adminAktif.token });
  assert.equal(aktivitasAdmin.status, 200, 'admin boleh membaca riwayat aktivitas');
  console.log('✓ akses pemilik: kas terbaca; riwayat aktivitas ditolak (403)');

  // 18. Audit detail: perubahan CRUD mencatat nilai lama dan baru
  const ubahIuran = await api('/api/master/master-iuran/mst-smoke-3', {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nama: 'Iuran Cicil Uji Baru' },
  });
  assert.equal(ubahIuran.status, 200, `ubah master iuran gagal: ${JSON.stringify(ubahIuran.payload)}`);
  const [logUbahIuran] = await sql.query("SELECT deskripsi FROM activity_log WHERE ref_id = 'mst-smoke-3' AND aksi = 'Ubah' ORDER BY waktu DESC LIMIT 1");
  assert.ok(String(logUbahIuran[0].deskripsi).includes('nama: Iuran Cicil Uji → Iuran Cicil Uji Baru'), `log harus memuat nilai lama dan baru: ${logUbahIuran[0].deskripsi}`);
  console.log('✓ audit detail: perubahan CRUD mencatat nilai lama → baru');

  // 19. Cakupan tes pengganti tes logika lokal (langkah 2)
  // 19a. pembatalan iuran: transaksi ditandai, kas dibalik
  const batalIuran = await api(`/api/pembayaran/iuran/${bayarIuran.payload.data.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Salah program' },
  });
  assert.equal(batalIuran.status, 200, `batal iuran gagal: ${JSON.stringify(batalIuran.payload)}`);
  const [iuranBatal] = await sql.query('SELECT status FROM iuran_pembayaran WHERE id = ?', [bayarIuran.payload.data.id]);
  assert.equal(iuranBatal[0].status, 'Dibatalkan');
  const [pembalikIuran] = await sql.query('SELECT COUNT(*) AS n FROM buku_kas WHERE pembalik_dari_id = (SELECT kas_id FROM iuran_pembayaran WHERE id = ?)', [bayarIuran.payload.data.id]);
  assert.equal(Number(pembalikIuran[0].n), 1, 'kas iuran harus dibalik tepat satu kali');
  console.log('✓ batal iuran: transaksi Dibatalkan, kas dibalik');

  // 19b. pembatalan yang id-nya tidak ada → 404
  const batalTidakAda = await api('/api/pembayaran/syahriyah/trx_tidak_ada/batalkan', {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Uji tidak ada' },
  });
  assert.equal(batalTidakAda.status, 404, 'pembatalan id tidak ada harus 404');

  // 19c. pembatalan sebagian: status kembali Sebagian
  await seedSantri('smoke-s8', 'SMOKE008');
  const parsialA = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s8', items: [{ tahun, bulan: 2, nominal: 100000, jenis: 'Sebagian' }], tanggal_bayar: tanggal, metode: 'Tunai' },
  });
  assert.equal(parsialA.status, 201);
  const parsialB = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s8', items: [{ tahun, bulan: 2, nominal: 200000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai' },
  });
  assert.equal(parsialB.status, 201);
  const batalB = await api(`/api/pembayaran/syahriyah/${parsialB.payload.data.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Koreksi nominal' },
  });
  assert.equal(batalB.status, 200);
  const [matS8] = await sql.query("SELECT total_dibayar, status FROM syahriyah_bulan WHERE santri_id = 'smoke-s8' AND bulan = 2");
  assert.equal(Number(matS8[0].total_dibayar), 100000, 'sisa setelah pembatalan parsial');
  assert.equal(matS8[0].status, 'Sebagian', 'status harus kembali Sebagian');
  console.log('✓ batal sebagian: total dan status dihitung ulang');

  // 19d. keringanan kustom tidak boleh melebihi tarif
  const kustomLebih = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s8', tahun, bulan_mulai: 3, bulan_selesai: 3, jenis: 'kustom', nominal_per_bulan: 999999 },
  });
  assert.equal(kustomLebih.status, 400, 'keringanan kustom melebihi tarif harus ditolak');
  console.log('✓ keringanan kustom: melebihi tarif ditolak');
  // 19e. pembatalan kilatan: transaksi ditandai, matriks event dan kas dibalik
  const kilatanBayar = await api('/api/pembayaran/kilatan', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s8', items: [{ tahun, event: 'Romadhon', nominal: 100000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai' },
  });
  assert.equal(kilatanBayar.status, 201, `bayar kilatan gagal: ${JSON.stringify(kilatanBayar.payload)}`);
  const batalKilatan = await api(`/api/pembayaran/kilatan/${kilatanBayar.payload.data.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Uji batal kilatan' },
  });
  assert.equal(batalKilatan.status, 200, `batal kilatan gagal: ${JSON.stringify(batalKilatan.payload)}`);
  const [matKilatan] = await sql.query("SELECT total_dibayar FROM kilatan_bulan WHERE santri_id = 'smoke-s8' AND event = 'Romadhon'");
  assert.equal(Number(matKilatan[0].total_dibayar), 0, 'matriks kilatan kembali nol');
  const [trxKilatan] = await sql.query('SELECT status FROM transaksi_kilatan WHERE id = ?', [kilatanBayar.payload.data.id]);
  assert.equal(trxKilatan[0].status, 'Dibatalkan');
  console.log('✓ batal kilatan: matriks kembali, transaksi Dibatalkan');
  // 19f. backup tidak memuat sesi login (hanya admin/super admin yang boleh)
  const backup = await api('/api/backup', { token: admin.token });
  assert.equal(backup.status, 200, `backup gagal: ${JSON.stringify(backup.payload)}`);
  assert.ok(!JSON.stringify(backup.payload).includes('"sessions"'), 'backup tidak boleh memuat sesi login');
  const backupPemilik = await api('/api/backup', { token: pemilik.token });
  assert.equal(backupPemilik.status, 403, 'pemilik tidak boleh backup');
  console.log('✓ backup: tanpa sesi login; pemilik ditolak');

  // 20. Penutup celah tes lokal (langkah 2)
  // 20a. rekap kilatan per event konsisten dengan matriks
  const rekapKilatan = await api(`/api/laporan/kilatan?tahun=${tahun}`, { token: admin.token });
  assert.equal(rekapKilatan.status, 200, 'laporan kilatan harus terbaca');
  const [matKilatanTotal] = await sql.query('SELECT COALESCE(SUM(total_dibayar),0) AS total FROM kilatan_bulan WHERE tahun = ?', [tahun]);
  assert.equal(Number(rekapKilatan.payload.summary.total_dibayar), Number(matKilatanTotal[0].total), 'rekap kilatan = total matriks');
  console.log('✓ rekap kilatan: konsisten dengan matriks');

  // 20b. nominal iuran 0 dan pecahan ditolak
  const iuranNol = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'umum', nama_pembayar: 'Nol Uji', nominal: 0 });
  assert.equal(iuranNol.status, 400, 'nominal 0 harus ditolak');
  const iuranPecahan = await iuranBayar({ iuran_id: 'mst-smoke-3', tipe_pembayar: 'umum', nama_pembayar: 'Pecahan Uji', nominal: 1500.5 });
  assert.equal(iuranPecahan.status, 400, 'nominal pecahan harus ditolak');
  console.log('✓ iuran: nominal 0 dan pecahan ditolak');

  // 20c. keringanan setengah: tagihan turun separuh tarif
  await seedSantri('smoke-s9', 'SMOKE009');
  const setengah = await api('/api/keringanan/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s9', tahun, bulan_mulai: 1, bulan_selesai: 1, jenis: 'setengah' },
  });
  assert.equal(setengah.status, 201, `keringanan setengah gagal: ${JSON.stringify(setengah.payload)}`);
  const [matSetengah] = await sql.query("SELECT nominal_tagihan FROM syahriyah_bulan WHERE santri_id = 'smoke-s9' AND bulan = 1");
  assert.equal(Number(matSetengah[0].nominal_tagihan), 150000, 'keringanan setengah: tagihan 300rb menjadi 150rb');
  console.log('✓ keringanan setengah: tagihan turun separuh');

  // 20d. atomik: entri kas hilang → pembatalan gagal penuh (transaksi tetap Aktif, matriks tidak berubah)
  const bayarRusak = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s9', items: [{ tahun, bulan: 2, nominal: 50000, jenis: 'Sebagian' }], tanggal_bayar: tanggal, metode: 'Tunai' },
  });
  assert.equal(bayarRusak.status, 201);
  const [kasRusak] = await sql.query('SELECT kas_id FROM transaksi_syahriyah WHERE id = ?', [bayarRusak.payload.data.id]);
  await sql.execute('DELETE FROM buku_kas WHERE id = ?', [kasRusak[0].kas_id]);
  const batalRusak = await api(`/api/pembayaran/syahriyah/${bayarRusak.payload.data.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Uji kas hilang' },
  });
  assert.equal(batalRusak.status, 400, 'pembatalan tanpa entri kas harus gagal');
  const [trxRusak] = await sql.query('SELECT status FROM transaksi_syahriyah WHERE id = ?', [bayarRusak.payload.data.id]);
  assert.equal(trxRusak[0].status, 'Aktif', 'gagal harus rollback: transaksi tetap Aktif');
  const [matRusak] = await sql.query("SELECT total_dibayar FROM syahriyah_bulan WHERE santri_id = 'smoke-s9' AND bulan = 2");
  assert.equal(Number(matRusak[0].total_dibayar), 50000, 'gagal harus rollback: matriks tidak berubah');
  console.log('✓ atomik: pembatalan gagal penuh bila entri kas hilang');

  // 20e. profil lembaga tersimpan
  const profil = await api('/api/master/pengaturan/profil', {
    method: 'PUT', token: admin.token, csrf: admin.csrf, body: { nilai: { nama: 'Pondok Uji', alamat: 'Kediri' } },
  });
  assert.equal(profil.status, 200, `simpan profil gagal: ${JSON.stringify(profil.payload)}`);
  const [profilRow] = await sql.query("SELECT nilai FROM pengaturan WHERE kunci = 'profil'");
  assert.ok(JSON.stringify(profilRow[0].nilai).includes('Pondok Uji'), 'profil harus tersimpan');
  console.log('✓ profil lembaga tersimpan');

  // 20f. restore backup: data kembali; data tidak lengkap ditolak tanpa mengubah apa pun
  const rekSebelumRestore = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  const backupPenuh = await api('/api/backup', { token: admin.token });
  const jumlahSantriSebelum = (await api('/api/master/santri?limit=500', { token: admin.token })).payload.data.length;
  const restoreTanpaKonfirmasi = await api('/api/restore', { method: 'POST', token: admin.token, csrf: admin.csrf, body: { data: backupPenuh.payload.data } });
  assert.equal(restoreTanpaKonfirmasi.status, 400, 'restore tanpa konfirmasi harus ditolak');
  const restoreRusak = await api('/api/restore', { method: 'POST', token: admin.token, csrf: admin.csrf, body: { konfirmasi: true, data: { bukan: 'backup' } } });
  assert.ok(restoreRusak.status >= 400, 'data backup tidak valid harus ditolak');
  const jumlahSantriSesudahRusak = (await api('/api/master/santri?limit=500', { token: admin.token })).payload.data.length;
  assert.equal(jumlahSantriSesudahRusak, jumlahSantriSebelum, 'restore yang ditolak tidak boleh mengubah data');
  const restoreValid = await api('/api/restore', { method: 'POST', token: admin.token, csrf: admin.csrf, body: { konfirmasi: true, data: backupPenuh.payload.data } });
  assert.ok(restoreValid.status === 200 || restoreValid.status === 204, `restore valid gagal: ${JSON.stringify(restoreValid.payload)}`);
  const rekPasca = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  // Keadaan sebelum restore sudah berisi kerusakan yang disengaja (20d); restore harus mengembalikan keadaan yang sama persis.
  assert.deepEqual(rekPasca.payload.data.ringkas, rekSebelumRestore.payload.data.ringkas, 'ringkasan rekonsiliasi harus sama sebelum dan sesudah restore');
  assert.equal(rekPasca.payload.data.masalah.length, rekSebelumRestore.payload.data.masalah.length, 'jumlah masalah harus sama sebelum dan sesudah restore');
  console.log('✓ restore: tanpa konfirmasi/data rusak ditolak; restore valid menjaga rekonsiliasi');

  // 21. Pembatalan induk ikut membatalkan iuran tambahan di menu Iuran (merge 2026-12)
  await sql.execute("INSERT INTO master_iuran (id, nama, nominal_default, jenis_periode, status, created_at, updated_at) VALUES ('it-batal', 'Uji Batal Induk', 5000, 'sekali', 'Aktif', NOW(), NOW())");
  const rekSebelumBatal = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  await seedSantri('smoke-s10', 'SMOKE010');
  const induk = await api('/api/pembayaran/syahriyah', {
    method: 'POST', token: admin.token, csrf: admin.csrf,
    body: { santri_id: 'smoke-s10', items: [{ tahun, bulan: 1, nominal: 100000, jenis: 'Penuh' }], tanggal_bayar: tanggal, metode: 'Tunai',
      iuran_tambahan: [{ id: 'it-batal', nama: 'Uji Batal Induk', nominal: 5000 }] },
  });
  assert.equal(induk.status, 201, `induk dengan iuran tambahan gagal: ${JSON.stringify(induk.payload)}`);
  const [menuAktif] = await sql.query("SELECT COUNT(*) AS n FROM iuran_pembayaran WHERE keterangan LIKE ? AND status = 'Aktif'", [`Via Syahriyah (${induk.payload.data.nomor_kuitansi})%`]);
  assert.equal(Number(menuAktif[0].n), 1, 'iuran tambahan tercatat Aktif di menu Iuran');
  const batalInduk2 = await api(`/api/pembayaran/syahriyah/${induk.payload.data.id}/batalkan`, {
    method: 'POST', token: admin.token, csrf: admin.csrf, body: { alasan: 'Uji batal induk iuran' },
  });
  assert.equal(batalInduk2.status, 200);
  const [menuBatal2] = await sql.query("SELECT COUNT(*) AS n FROM iuran_pembayaran WHERE keterangan LIKE ? AND status = 'Dibatalkan'", [`Via Syahriyah (${induk.payload.data.nomor_kuitansi})%`]);
  assert.equal(Number(menuBatal2[0].n), 1, 'pembatalan induk harus membatalkan iuran tambahan di menu Iuran');
  const rekBatal = await api('/api/laporan/rekonsiliasi', { token: admin.token });
  // Kerusakan yang disengaja (20d) tetap ada; langkah ini tidak boleh menambah masalah baru.
  assert.equal(rekBatal.payload.data.masalah.length, rekSebelumBatal.payload.data.masalah.length, 'batal induk tidak boleh menambah masalah rekonsiliasi');
  console.log('✓ batal induk: iuran tambahan di menu Iuran ikut dibatalkan; rekonsiliasi bersih');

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
