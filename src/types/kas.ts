export type JenisKas = 'Pemasukan' | 'Pengeluaran';

export type SumberKas = 'syahriyah' | 'kilatan' | 'iuran';

export interface Kas {
  id: string;
  tanggal: string; // YYYY-MM-DD
  jenis: JenisKas;
  kategori_nama: string; // Contoh: Listrik, Donasi, ATK, Konsumsi, Perbaikan, Lainnya
  nominal: number;
  keterangan?: string;
  /** Bukti transaksi opsional berupa data URL gambar yang sudah dikompresi. */
  bukti?: string;
  /** Ada tidaknya bukti; daftar tidak membawa isinya. */
  punya_bukti?: boolean;
  /** Diisi jika entri berasal dari pembayaran. Entri ber-sumber tidak bisa diedit/dihapus langsung. */
  sumber?: { modul: SumberKas; ref_id: string };
  created_at: string;
}
