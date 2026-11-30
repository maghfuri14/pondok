export type EventKilatan = 'Jumadil Ula' | 'Maulid' | 'Romadhon' | 'Dzulhijjah';
export type StatusKilatan = 'Lunas' | 'Sebagian' | 'Belum';

export interface KilatanEvent {
  tahun: number;
  event: EventKilatan;
  nominal_tagihan: number;
  total_dibayar: number;
  status: StatusKilatan;
}

export interface KilatanItemInput {
  tahun: number;
  event: EventKilatan;
  nominal: number;
  jenis: 'Penuh' | 'Sebagian';
}

export interface KilatanIuranTambahanInput {
  /** Di UI: id baris lokal (React key). Saat dikirim ke API: id master. */
  id: string;
  /** Id master iuran tambahan; dipakai sebagai `id` saat submit. */
  master_id?: string;
  nama: string;
  nominal: number;
}

export interface KilatanTransaksiData {
  tanggal_bayar: string;
  metode: 'Tunai' | 'Transfer' | 'Lainnya';
  keterangan?: string;
  iuran_tambahan?: KilatanIuranTambahanInput[];
}

export interface KilatanTransaksiRecord {
  id: string;
  /** Nomor kuitansi resmi, format AH/tahun/nomor urut. */
  nomor_kuitansi?: string;
  /** Id entri kas yang dicatat dari pembayaran ini. */
  kas_id?: string;
  santri_id: string;
  santri_nama: string;
  santri_nis: string;
  items: KilatanItemInput[];
  transaksi_data: KilatanTransaksiData;
  total_pembayaran: number;
  created_at: string;
}
