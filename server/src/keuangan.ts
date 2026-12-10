import type { PoolConnection } from 'mysql2/promise';
import { badRequest, conflict } from './errors';
import { newId } from './id';

/**
 * Helper keuangan bersama. Semua fungsi di sini WAJIB dipanggil di dalam
 * transaksi (withTransaction) dan menerima koneksi transaksi yang sama.
 */

export type StatusBayar = 'Lunas' | 'Sebagian' | 'Belum';

/** Tidak ada yang terutang → Lunas. Sebagian bila sudah ada pembayaran tapi belum lunas. */
export function statusDari(tagihan: number, dibayar: number): StatusBayar {
  if (dibayar >= tagihan) return 'Lunas';
  if (dibayar > 0) return 'Sebagian';
  return 'Belum';
}

export type TabelMatriks = {
  tabel: 'syahriyah_bulan' | 'kilatan_bulan';
  /** Kolom kedua pada kunci matriks: `bulan` (syahriyah) atau `event` (kilatan). */
  kolom: 'bulan' | 'event';
};

export const MATRIKS_SYAHRIYAH: TabelMatriks = { tabel: 'syahriyah_bulan', kolom: 'bulan' };
export const MATRIKS_KILATAN: TabelMatriks = { tabel: 'kilatan_bulan', kolom: 'event' };

type Kunci = { santriId: string; tahun: number; nilai: string | number };

async function barisAda(conn: PoolConnection, m: TabelMatriks, k: Kunci): Promise<boolean> {
  const [rows] = await conn.query(
    `SELECT 1 AS ada FROM \`${m.tabel}\` WHERE santri_id = ? AND tahun = ? AND \`${m.kolom}\` = ?`,
    [k.santriId, k.tahun, k.nilai]
  );
  return (rows as unknown[]).length > 0;
}

async function setStatus(conn: PoolConnection, m: TabelMatriks, k: Kunci): Promise<void> {
  const [rows] = await conn.query(
    `SELECT nominal_tagihan, total_dibayar FROM \`${m.tabel}\`
     WHERE santri_id = ? AND tahun = ? AND \`${m.kolom}\` = ?`,
    [k.santriId, k.tahun, k.nilai]
  );
  const baris = (rows as Array<{ nominal_tagihan: number; total_dibayar: number }>)[0];
  if (!baris) throw badRequest('Data tagihan tidak ditemukan');
  // Baris ini sudah dikunci oleh UPDATE sebelumnya di transaksi yang sama,
  // jadi pembacaan ini melihat nilai terbaru (termasuk perubahan kita sendiri).
  await conn.execute(
    `UPDATE \`${m.tabel}\` SET status = ?
     WHERE santri_id = ? AND tahun = ? AND \`${m.kolom}\` = ?`,
    [
      statusDari(Number(baris.nominal_tagihan), Number(baris.total_dibayar)),
      k.santriId,
      k.tahun,
      k.nilai,
    ]
  );
}

/**
 * Tambah pembayaran ke matriks secara atomik.
 * UPDATE bersyarat memastikan total tidak pernah melebihi tagihan, meskipun
 * dua pembayaran berjalan bersamaan (tidak ada lost update).
 */
export async function tambahDibayar(
  conn: PoolConnection,
  m: TabelMatriks,
  k: Kunci,
  nominal: number,
  label: string
): Promise<void> {
  const [result] = await conn.execute(
    `UPDATE \`${m.tabel}\` SET total_dibayar = total_dibayar + ?
     WHERE santri_id = ? AND tahun = ? AND \`${m.kolom}\` = ?
       AND total_dibayar + ? <= nominal_tagihan`,
    [nominal, k.santriId, k.tahun, k.nilai, nominal]
  );
  const affected = (result as { affectedRows: number }).affectedRows;
  if (affected === 0) {
    if (!(await barisAda(conn, m, k))) throw badRequest(`Data tagihan ${label} tidak ditemukan`);
    throw badRequest(`Pembayaran ${label} melebihi sisa tagihan`);
  }
  await setStatus(conn, m, k);
}

/** Kurangi pembayaran dari matriks saat pembatalan. Total tidak boleh menjadi negatif. */
export async function kurangiDibayar(
  conn: PoolConnection,
  m: TabelMatriks,
  k: Kunci,
  nominal: number,
  label: string
): Promise<void> {
  const [result] = await conn.execute(
    `UPDATE \`${m.tabel}\` SET total_dibayar = total_dibayar - ?
     WHERE santri_id = ? AND tahun = ? AND \`${m.kolom}\` = ?
       AND total_dibayar >= ?`,
    [nominal, k.santriId, k.tahun, k.nilai, nominal]
  );
  const affected = (result as { affectedRows: number }).affectedRows;
  if (affected === 0) {
    if (!(await barisAda(conn, m, k))) throw badRequest(`Data matriks ${label} tidak ditemukan; pembatalan dibatalkan`);
    throw conflict(`Total bayar ${label} tidak konsisten; pembatalan dibatalkan`);
  }
  await setStatus(conn, m, k);
}

/**
 * Buat entri pembalik untuk entri kas asli. Entri asli tidak diubah atau
 * dihapus. UNIQUE pada pembalik_dari_id mencegah pembalikan ganda.
 */
export async function buatPembalikKas(
  conn: PoolConnection,
  sumberModul: string,
  sumberRefId: string,
  alasan: string,
  userId: string | null,
  tanggalWib: string
): Promise<void> {
  const [rows] = await conn.query(
    'SELECT id, nominal, kategori_nama FROM buku_kas WHERE sumber_modul = ? AND sumber_ref_id = ? FOR UPDATE',
    [sumberModul, sumberRefId]
  );
  const asli = (rows as Array<{ id: string; nominal: number; kategori_nama: string }>)[0];
  if (!asli) throw badRequest('Entri kas terkait tidak ditemukan; pembatalan dibatalkan');
  await conn.execute(
    `INSERT INTO buku_kas
       (id, tanggal, jenis, kategori_nama, nominal, keterangan, sumber_modul, sumber_ref_id, pembalik_dari_id, created_at, created_by)
     VALUES (?, ?, 'Pengeluaran', 'Pembalikan', ?, ?, NULL, NULL, ?, @waktu_tx, ?)`,
    [newId('kb'), tanggalWib, asli.nominal, `Pembalikan ${asli.kategori_nama}: ${alasan}`, asli.id, userId]
  );
}

/** Tanggal hari ini menurut WIB, format YYYY-MM-DD. */
export function tanggalWibHariIni(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
}

/** Bulan dan tahun WIB saat ini. */
export function bulanTahunWibHariIni(): { tahun: number; bulan: number } {
  const [tahun, bulan] = tanggalWibHariIni().split('-').map(Number);
  return { tahun, bulan };
}

/** Tanggal entri kas/pembayaran harus hari ini (WIB). Kiriman lain ditolak. */
export function pastikanTanggalHariIni(tanggal: unknown, label = 'Tanggal'): string {
  const hariIni = tanggalWibHariIni();
  if (tanggal !== hariIni) {
    throw badRequest(`${label} otomatis hari ini (${hariIni}) dan tidak dapat diubah`);
  }
  return hariIni;
}
