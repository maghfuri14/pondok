/**
 * Uji konkurensi deterministik (tanpa HTTP) untuk tambah/kurangi total bayar.
 * Jalankan: npx tsx server/tests/konkurensi.ts (membutuhkan MySQL dengan skema terpasang).
 */
import assert from 'node:assert/strict';
import { pool, withTransaction } from '../src/db';
import { MATRIKS_SYAHRIYAH, tambahDibayar } from '../src/keuangan';

const SANTRI = 'konk-unit';
const TAHUN = 2099;

async function setup(): Promise<void> {
  await pool.execute('DELETE FROM syahriyah_bulan WHERE santri_id = ?', [SANTRI]);
  await pool.execute('DELETE FROM santri WHERE id = ?', [SANTRI]);
  await pool.execute(
    `INSERT INTO santri (id, nis, nama, nama_wali, no_hp_santri, no_hp_wali, kategori, status, tanggal_masuk, created_at, updated_at)
     VALUES (?, 'KONKUNIT', 'Konkurensi Unit', 'W', '1', '1', 'Mukim', 'Aktif', '2099-01-01', NOW(), NOW())`,
    [SANTRI]
  );
  await pool.execute(
    `INSERT INTO syahriyah_bulan (id, santri_id, tahun, bulan, nominal_tagihan, total_dibayar, status)
     VALUES ('mat-konk-unit', ?, ?, 1, 300000, 0, 'Belum')`,
    [SANTRI, TAHUN]
  );
}

async function totalSekarang(): Promise<number> {
  const [rows] = await pool.query(
    'SELECT total_dibayar FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = 1',
    [SANTRI, TAHUN]
  );
  return Number((rows as Array<{ total_dibayar: number }>)[0].total_dibayar);
}

async function cleanup(): Promise<void> {
  await pool.execute('DELETE FROM syahriyah_bulan WHERE santri_id = ?', [SANTRI]);
  await pool.execute('DELETE FROM santri WHERE id = ?', [SANTRI]);
}

/** Pola LAMA: baca total (snapshot), tulis hasil baca + nominal. Urutan dipaksa agar lost update terlihat. */
async function reproduksiPolaLama(): Promise<number> {
  await setup();
  const a = await pool.getConnection();
  const b = await pool.getConnection();
  try {
    await a.beginTransaction();
    await b.beginTransaction();
    const [ra] = await a.query('SELECT total_dibayar FROM syahriyah_bulan WHERE id = ?', ['mat-konk-unit']);
    const [rb] = await b.query('SELECT total_dibayar FROM syahriyah_bulan WHERE id = ?', ['mat-konk-unit']);
    const totalA = Number((ra as any[])[0].total_dibayar) + 200000;
    const totalB = Number((rb as any[])[0].total_dibayar) + 200000;
    await b.execute('UPDATE syahriyah_bulan SET total_dibayar = ? WHERE id = ?', [totalB, 'mat-konk-unit']);
    await b.commit();
    await a.execute('UPDATE syahriyah_bulan SET total_dibayar = ? WHERE id = ?', [totalA, 'mat-konk-unit']);
    await a.commit();
  } finally {
    a.release();
    b.release();
  }
  const hasil = await totalSekarang();
  await cleanup();
  return hasil;
}

/** Pola BARU: dua pembayaran 200rb bersamaan lewat helper atomik. */
async function dua_pembayaran_baru(): Promise<{ sukses: number; gagal: number; total: number }> {
  await setup();
  const satu = () =>
    withTransaction(async (conn) => {
      await tambahDibayar(conn, MATRIKS_SYAHRIYAH, { santriId: SANTRI, tahun: TAHUN, nilai: 1 }, 200000, 'bulan 1/2099');
    });
  const hasil = await Promise.allSettled([satu(), satu()]);
  const sukses = hasil.filter((h) => h.status === 'fulfilled').length;
  const gagal = hasil.length - sukses;
  const total = await totalSekarang();
  await cleanup();
  return { sukses, gagal, total };
}

async function main(): Promise<void> {
  const lama = await reproduksiPolaLama();
  console.log(`pola lama  : total = ${lama} (seharusnya 400000 bila dua pembayaran tercatat)`);
  assert.equal(lama, 200000, 'pola lama harus menunjukkan lost update (200000)');

  for (let i = 0; i < 20; i += 1) {
    const r = await dua_pembayaran_baru();
    assert.equal(r.sukses, 1, `ronde ${i}: tepat satu pembayaran harus sukses`);
    assert.equal(r.gagal, 1, `ronde ${i}: satu pembayaran harus ditolak`);
    assert.equal(r.total, 200000, `ronde ${i}: total harus 200000`);
  }
  console.log('pola baru  : 20/20 ronde, tepat satu sukses, total = 200000 (tanpa lost update)');
  console.log('UJI KONKURENSI LULUS');
  await pool.end();
}

main().catch(async (err) => {
  console.error('UJI KONKURENSI GAGAL:', err);
  await pool.end();
  process.exitCode = 1;
});
