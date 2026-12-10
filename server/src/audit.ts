import { execute, pool, query, type Rows } from './db';
import type { PoolConnection } from 'mysql2/promise';

type Executor = PoolConnection | typeof pool;

export interface ActivityInput {
  /** Pakai waktu transaksi (@waktu_tx) agar sama persis dengan created_at. */
  waktuTx?: boolean;
  /** Waktu eksplisit (dipakai bila tidak memakai @waktu_tx). */
  waktu?: Date;
  modul: 'Santri' | 'Pendaftaran' | 'Syahriyah' | 'Kilatan' | 'Iuran' | 'Kas' | 'Pengaturan' | 'Sistem';
  aksi: 'Tambah' | 'Ubah' | 'Hapus' | 'Impor' | 'Pembayaran' | 'Pembatalan' | 'Restore' | 'Login';
  deskripsi: string;
  ref_id?: string | null;
  userId?: string | null;
}

/**
 * Tulis audit trail. Boleh memakai koneksi transaksi yang sama.
 * Tidak ada pemangkasan: log keuangan harus lengkap. Pengarsipan per tahun
 * dilakukan terpisah bila ukurannya menjadi masalah.
 */
export async function logActivity(input: ActivityInput, executor: Executor = pool): Promise<void> {
  await executor.execute(
    `INSERT INTO activity_log (id, waktu, modul, aksi, deskripsi, ref_id, user_id)
     VALUES (?, ${input.waktuTx ? '@waktu_tx' : '?'}, ?, ?, ?, ?, ?)`,
    [
      `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ...(input.waktuTx ? [] : [input.waktu ?? new Date()]),
      input.modul,
      input.aksi,
      input.deskripsi.slice(0, 500),
      input.ref_id ?? null,
      input.userId ?? null,
    ]
  );
}

export async function getRecentActivity(limit = 100): Promise<Rows> {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return query(`SELECT * FROM activity_log ORDER BY waktu DESC LIMIT ${safeLimit}`);
}
