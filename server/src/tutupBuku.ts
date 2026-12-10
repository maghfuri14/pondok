import type { PoolConnection } from 'mysql2/promise';
import { query, type Rows } from './db';
import { badRequest, conflict } from './errors';
import { tanggalWibHariIni } from './keuangan';

/**
 * Tutup buku per tahun. Tahun yang berstatus `Tutup` tidak boleh ditambah,
 * diedit, atau dibatalkan. Tahun tanpa baris di `tutup_buku` dianggap terbuka.
 */

export function tahunDari(value: Date | string | number): number {
  if (value instanceof Date) return value.getFullYear();
  if (typeof value === 'number') return value;
  return Number(String(value).slice(0, 4));
}

export async function cekTahunTertutup(conn: PoolConnection | null, tahun: number): Promise<void> {
  const sql = 'SELECT status FROM tutup_buku WHERE tahun = ?';
  let rows: Rows;
  if (conn) {
    const [hasil] = await conn.query(sql, [tahun]);
    rows = hasil as Rows;
  } else {
    rows = await query<Rows>(sql, [tahun]);
  }
  if (rows[0]?.status === 'Tutup') {
    throw conflict(`Buku tahun ${tahun} sudah ditutup; perubahan tidak diizinkan`);
  }
}

/**
 * Tanggal pembayaran selalu hari ini (WIB). Kiriman klien boleh kosong atau sama
 * dengan hari ini; tanggal lain ditolak agar tidak ada yang tampak tersimpan berbeda.
 */
export function tanggalBayarServer(kiriman: unknown): string {
  const hariIni = tanggalWibHariIni();
  if (kiriman === undefined || kiriman === null || kiriman === '') return hariIni;
  if (kiriman !== hariIni) {
    throw badRequest(`Tanggal bayar otomatis hari ini (${hariIni}) dan tidak dapat diubah`);
  }
  return hariIni;
}
