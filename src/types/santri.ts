export type KategoriSantri = 'Mukim' | 'Nduduk' | 'Kilatan';
export type StatusSantri = 'Aktif' | 'Tidak Aktif';

/**
 * Satu periode santri tidak aktif.
 * - `selesai`: bulan terakhir yang TIDAK ditagih (inklusif) — format baru.
 * - `sampai`: bulan aktif kembali (eksklusif) — format lama, tetap didukung
 *   agar riwayat yang sudah tersimpan tidak berubah artinya.
 */
export interface PeriodeNonaktif {
  mulai: string;    // tanggal tidak aktif (YYYY-MM-DD)
  selesai?: string; // tanggal bulan terakhir tidak aktif (inklusif)
  sampai?: string;  // legacy: tanggal aktif kembali (bulan ini ditagih lagi)
}

export interface Santri {
  id: string;
  nis: string;
  nama: string;
  nama_wali: string;
  no_hp_santri: string;
  no_hp_wali: string;
  alamat?: string;
  tanggal_lahir?: string; // ISO date 'YYYY-MM-DD'
  kategori: KategoriSantri;
  status: StatusSantri;
  tanggal_masuk: string;  // ISO date 'YYYY-MM-DD'
  tanggal_keluar?: string; // tanggal keluar terakhir (YYYY-MM-DD) — untuk tampilan/kompatibilitas
  periode_nonaktif?: PeriodeNonaktif[]; // riwayat tidak aktif; bulan sela tidak ditagih
  foto?: string;          // URL atau base64
  catatan?: string;
  created_at: string;
  updated_at: string;
}
