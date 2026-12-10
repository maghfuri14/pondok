import { lokalDilarang } from './apiClient';
import { storage } from './storage';
import { hanyaSuperAdmin } from './authz';
import { IuranPembayaran, TipePembayarIuran } from '../types/iuranPembayaran';
import { MasterIuran } from '../types/pengaturan';
import { masterIuranService } from './pengaturanService';
import { kasService, KAS_STORAGE_KEY } from './kasService';
import { activityLogService } from './activityLogService';
import { generateId, isNominalValid, readJsonStrict, snapshotKeys, DataRusakError, isValidCalendarDate, isValidYearMonth } from './core';

export const IURAN_PEMBAYARAN_KEY = 'al_hidayah_iuran_pembayaran';
const STORAGE_KEY = IURAN_PEMBAYARAN_KEY;
export const IURAN_TAMBAHAN_KEY = 'al_hidayah_iuran_tambahan';

export interface IuranTambahanItem {
  id: string;
  nama: string;
  tipe: 'Syahriyah' | 'Kilatan' | 'Keduanya';
  nominal: number;
}

const DEFAULT_IURAN_TAMBAHAN: IuranTambahanItem[] = [
  { id: 'iur-1', nama: 'Seragam', tipe: 'Keduanya', nominal: 50000 },
  { id: 'iur-2', nama: 'Kitab', tipe: 'Keduanya', nominal: 35000 },
];

function readAll(): IuranPembayaran[] {
  return readJsonStrict<IuranPembayaran[]>(STORAGE_KEY, []);
}

function writeAll(list: IuranPembayaran[]): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export interface CatatPembayaranIuranInput {
  iuran_id: string;
  tipe_pembayar: TipePembayarIuran;
  santri_id?: string;
  nama_pembayar: string;
  periode_bulan?: string;
  periode_tahun?: number;
  nominal: number;
  tanggal_bayar: string;
  metode?: string;
  keterangan?: string;
}

export const iuranPembayaranService = {
  getAll(): IuranPembayaran[] {
    return readAll().sort(
      (a, b) =>
        (b.tanggal_bayar || '').localeCompare(a.tanggal_bayar || '') ||
        (b.created_at || '').localeCompare(a.created_at || '')
    );
  },

  async catatPembayaran(input: CatatPembayaranIuranInput): Promise<IuranPembayaran> {
    throw lokalDilarang('catatPembayaran');
  },

  getByIuranId(iuranId: string): IuranPembayaran[] {
    return this.getAll().filter((r) => r.iuran_id === iuranId);
  },

  /** Total nominal per pembayar (untuk cicilan). */
  totalByPembayar(iuranId: string, namaPembayar: string, periodeKey?: string): number {
    return this.getAll()
      .filter((r) => {
        if (r.iuran_id !== iuranId) return false;
        if (r.nama_pembayar.toLowerCase() !== namaPembayar.trim().toLowerCase()) return false;
        if (periodeKey) {
          return r.periode_bulan === periodeKey || String(r.periode_tahun) === periodeKey;
        }
        return true;
      })
      .reduce((sum, r) => sum + (r.nominal || 0), 0);
  },

  /**
   * Batalkan pembayaran iuran:
   * - menghapus record pembayaran iuran
   * - menghapus entri kas terkait via kasService.deleteKasSumber('iuran', id)
   * Jika salah satu langkah gagal, seluruh perubahan dikembalikan.
   */
  async batalkanPembayaran(recordId: string, _alasan?: string): Promise<void> {
    throw lokalDilarang('batalkanPembayaran');
  },

  /**
   * Ambil daftar master iuran aktif (sumber tunggal dari menu Iuran) sebagai
   * opsi iuran tambahan pada form pembayaran Syahriyah & Kilatan.
   */
  async getOpsiIuranMaster(): Promise<MasterIuran[]> {
    return masterIuranService.getAktif();
  },

  /**
   * @deprecated Gunakan `getOpsiIuranMaster()`. Dipertahankan untuk kompatibilitas tes lama.
   */
  async getIuranTambahan(tipe?: 'Syahriyah' | 'Kilatan' | 'Keduanya'): Promise<IuranTambahanItem[]> {
    const stored = readJsonStrict<unknown>(IURAN_TAMBAHAN_KEY, null);
    if (stored === null) return [...DEFAULT_IURAN_TAMBAHAN];
    if (!Array.isArray(stored)) throw new DataRusakError(IURAN_TAMBAHAN_KEY);
    const items = stored as IuranTambahanItem[];
    if (!tipe) return items;
    return items.filter(
      (item) => item.tipe === tipe || item.tipe === 'Keduanya' || !item.tipe
    );
  },

  /** Simpan seluruh daftar iuran tambahan (dipakai menu Pengaturan). */
  async saveIuranTambahan(list: IuranTambahanItem[]): Promise<IuranTambahanItem[]> {
    throw lokalDilarang('saveIuranTambahan');
  },
};

export async function getMasterIuranAktif(): Promise<MasterIuran[]> {
  return masterIuranService.getAktif();
}

/**
 * Sinkronkan item iuran tambahan dari transaksi Syahriyah/Kilatan ke daftar
 * pembayaran iuran (mode lokal). Tidak membuat entri kas baru karena kas
 * sudah tercatat pada transaksi induknya.
 */
export async function catatIuranDariTransaksi(params: {
  modul: 'syahriyah' | 'kilatan';
  ref_id: string;
  nomor_kuitansi?: string;
  santri_id: string;
  santri_nama: string;
  tanggal_bayar: string;
  metode?: string;
  keterangan?: string;
  kas_id?: string;
  created_at: string;
  items: Array<{ id: string; nama: string; nominal: number }>;
}): Promise<void> {
  if (!params.items.length) return;
  const masters = await masterIuranService.getAll();
  const list = readAll();
  const labelModul = params.modul === 'syahriyah' ? 'Syahriyah' : 'Kilatan';
  const ketPrefix = params.nomor_kuitansi
    ? `Via ${labelModul} (${params.nomor_kuitansi})`
    : `Via ${labelModul}`;
  const keterangan = params.keterangan?.trim()
    ? `${ketPrefix} — ${params.keterangan.trim()}`
    : ketPrefix;

  const newRecords: IuranPembayaran[] = params.items.map((item) => {
    const master =
      masters.find((m) => m.id === item.id) ||
      masters.find((m) => m.nama.trim().toLowerCase() === item.nama.trim().toLowerCase());
    const jenisPeriode = master?.jenis_periode;
    const periodeBulan =
      jenisPeriode === 'bulanan' ? params.tanggal_bayar.slice(0, 7) : undefined;
    const periodeTahun =
      jenisPeriode === 'bulanan' || jenisPeriode === 'tahunan'
        ? parseInt(params.tanggal_bayar.slice(0, 4), 10)
        : undefined;

    return {
      id: generateId('ip'),
      iuran_id: master?.id || item.id,
      iuran_nama: master?.nama || item.nama,
      tipe_pembayar: 'santri',
      santri_id: params.santri_id,
      nama_pembayar: params.santri_nama,
      periode_bulan: periodeBulan,
      periode_tahun: Number.isFinite(periodeTahun) ? periodeTahun : undefined,
      nominal: item.nominal,
      tanggal_bayar: params.tanggal_bayar,
      metode: params.metode,
      keterangan,
      kas_id: params.kas_id,
      sumber: {
        modul: params.modul,
        ref_id: params.ref_id,
        nomor_kuitansi: params.nomor_kuitansi,
      },
      created_at: params.created_at,
    };
  });

  writeAll([...newRecords, ...list]);
  for (const r of newRecords) {
    activityLogService.catat({
      modul: 'Iuran',
      aksi: 'Pembayaran',
      deskripsi: `Pembayaran iuran ${r.iuran_nama} — ${r.nama_pembayar} Rp${r.nominal.toLocaleString('id-ID')} (${ketPrefix})`,
      ref_id: r.id,
    });
  }
}

/** Hapus entri iuran yang berasal dari transaksi Syahriyah/Kilatan saat dibatalkan (mode lokal). */
export function hapusIuranDariTransaksi(modul: 'syahriyah' | 'kilatan', refId: string): void {
  const list = readAll();
  const removed = list.filter(
    (r) => r.sumber?.modul === modul && r.sumber?.ref_id === refId
  );
  if (!removed.length) return;
  const next = list.filter(
    (r) => !(r.sumber?.modul === modul && r.sumber?.ref_id === refId)
  );
  writeAll(next);
  for (const r of removed) {
    activityLogService.catat({
      modul: 'Iuran',
      aksi: 'Pembatalan',
      deskripsi: `Membatalkan pembayaran iuran ${r.iuran_nama} — ${r.nama_pembayar}`,
      ref_id: r.id,
    });
  }
}
