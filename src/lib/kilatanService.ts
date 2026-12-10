import { lokalDilarang } from './apiClient';
import { storage } from './storage';
import { hanyaSuperAdmin } from './authz';
import {
  KilatanEvent,
  EventKilatan,
  StatusKilatan,
  KilatanItemInput,
  KilatanTransaksiData,
  KilatanTransaksiRecord,
} from '../types/kilatan';
import { Santri } from '../types/santri';
import { KILATAN_EVENTS, KILATAN_EVENT_MONTH } from './constants/kilatan';

// Re-export agar import lama dari kilatanService tetap berfungsi.
export { KILATAN_EVENTS };
import { santriService } from './santriService';
import { kasService, KAS_STORAGE_KEY } from './kasService';
import {
  IURAN_PEMBAYARAN_KEY,
  catatIuranDariTransaksi,
  hapusIuranDariTransaksi,
} from './iuranPembayaranService';
import { activityLogService } from './activityLogService';
import { getTarifForPeriod, pengaturanService } from './pengaturanService';
import {
  generateId,
  isBulanGapNonaktif,
  isNominalValid,
  nextNomorKuitansi,
  readJsonStrict,
  snapshotKeys,
  KEY_NOMOR_KUITANSI,
  isValidCalendarDate,
} from './core';

const STORAGE_KEY = 'al_hidayah_kilatan';
const TRANSAKSI_KEY = 'al_hidayah_kilatan_transaksi';

export async function getTarifKilatan(): Promise<number> {
  const tarif = await pengaturanService.getTarif();
  return tarif.event_kilatan;
}

/** Tarif event kilatan untuk tahun tertentu (menghormati riwayat tarif). */
export async function getTarifKilatanForEvent(tahun: number, event: EventKilatan): Promise<number> {
  const bulan = KILATAN_EVENT_MONTH[event] || 1;
  const tarif = await getTarifForPeriod(`${tahun}-${String(bulan).padStart(2, '0')}`);
  return tarif.event_kilatan;
}

function delay(ms = 200): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Apakah event terjadi sebelum santri masuk. */
export function isKilatanBeforeEntry(tanggalMasuk: string, tahun: number, event: EventKilatan): boolean {
  const m = /^(\d{4})-(\d{2})/.exec(tanggalMasuk || '');
  if (!m) return false;
  const entryYear = parseInt(m[1], 10);
  const entryMonth = parseInt(m[2], 10);
  if (tahun < entryYear) return true;
  if (tahun > entryYear) return false;
  return KILATAN_EVENT_MONTH[event] < entryMonth;
}

/** Apakah event jatuh di masa tidak aktif santri (tidak ditagih & tidak bisa dibayar). */
export function isKilatanSetelahKeluar(
  santri: Pick<Santri, 'tanggal_keluar' | 'periode_nonaktif'>,
  tahun: number,
  event: EventKilatan
): boolean {
  const bulan = KILATAN_EVENT_MONTH[event] || 1;
  if (santri.periode_nonaktif && santri.periode_nonaktif.length) {
    return isBulanGapNonaktif(santri.periode_nonaktif, tahun, bulan);
  }
  // Data lama tanpa riwayat periode: tanggal keluar sederhana
  if (!santri.tanggal_keluar) return false;
  const m = /^(\d{4})-(\d{2})/.exec(santri.tanggal_keluar || '');
  if (!m) return false;
  const keluarYm = `${m[1]}-${m[2]}`;
  return `${tahun}-${String(bulan).padStart(2, '0')}` > keluarYm;
}

export async function createEmptyKilatanYear(tahun: number): Promise<KilatanEvent[]> {
  return Promise.all(KILATAN_EVENTS.map(async (event) => ({
    tahun,
    event,
    nominal_tagihan: await getTarifKilatanForEvent(tahun, event),
    total_dibayar: 0,
    status: 'Belum' as StatusKilatan,
  })));
}

type MatrixStore = Record<string, Record<number, KilatanEvent[]>>;

function getStoredMatrixData(): MatrixStore {
  return readJsonStrict<MatrixStore>(STORAGE_KEY, {});
}

function saveMatrixData(data: MatrixStore): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function getStoredTransaksiData(): KilatanTransaksiRecord[] {
  return readJsonStrict<KilatanTransaksiRecord[]>(TRANSAKSI_KEY, []);
}

function saveTransaksiData(list: KilatanTransaksiRecord[]): void {
  storage.setItem(TRANSAKSI_KEY, JSON.stringify(list));
}

/** Daftar bulan (YYYY-MM) yang sudah ada pembayaran kilatan (event dipetakan ke bulan representatif). */
export function getKilatanMonthsWithPayments(): string[] {
  const stored = readJsonStrict<MatrixStore>(STORAGE_KEY, {});
  const months = new Set<string>();
  for (const santriId of Object.keys(stored)) {
    for (const tahunStr of Object.keys(stored[santriId])) {
      for (const r of stored[santriId][parseInt(tahunStr, 10)] || []) {
        if (r.total_dibayar > 0) {
          const bulan = KILATAN_EVENT_MONTH[r.event] || 1;
          months.add(`${r.tahun}-${String(bulan).padStart(2, '0')}`);
        }
      }
    }
  }
  return Array.from(months).sort();
}

/** Perbarui nominal event kilatan yang belum dibayar untuk periode >= periodeMulai. */
export async function applyNewKilatanTarifToUnpaid(
  periodeMulai: string,
  getNominal: (tahun: number, event: EventKilatan) => Promise<number>
): Promise<number> {
  const stored = readJsonStrict<MatrixStore>(STORAGE_KEY, {});
  let updatedCount = 0;
  for (const santriId of Object.keys(stored)) {
    for (const tahunStr of Object.keys(stored[santriId])) {
      const tahun = parseInt(tahunStr, 10);
      const yearRecords = stored[santriId][tahun] || [];
      const newRecords: KilatanEvent[] = [];
      for (const r of yearRecords) {
        const bulan = KILATAN_EVENT_MONTH[r.event] || 1;
        const ym = `${r.tahun}-${String(bulan).padStart(2, '0')}`;
        if (ym >= periodeMulai && r.total_dibayar === 0) {
          const newNominal = await getNominal(r.tahun, r.event);
          if (newNominal !== r.nominal_tagihan) {
            updatedCount++;
            newRecords.push({ ...r, nominal_tagihan: newNominal, status: 'Belum' as StatusKilatan });
            continue;
          }
        }
        newRecords.push(r);
      }
      stored[santriId][tahun] = newRecords;
    }
  }
  saveMatrixData(stored);
  return updatedCount;
}

export const kilatanService = {
  async getTransaksiList(): Promise<KilatanTransaksiRecord[]> {
    return getStoredTransaksiData();
  },

  /**
   * Matrix kilatan: hanya santri yang pernah ikut/bayar event pada tahun tersebut.
   * Berlaku untuk semua kategori santri (kilatan bersifat sukarela).
   */
  async getKilatanMatrix(tahun: number): Promise<{ santri: Santri; records: KilatanEvent[] }[]> {
    await delay(200);
    const santriList = await santriService.getSantriList();
    const stored = getStoredMatrixData();

    const matrix: { santri: Santri; records: KilatanEvent[] }[] = [];
    for (const s of santriList) {
      const yearRecords = stored[s.id]?.[tahun];
      if (!yearRecords || !yearRecords.some((r) => r.total_dibayar > 0)) continue;

      const records = yearRecords.map((r) => {
        let status: StatusKilatan = 'Belum';
        if (r.nominal_tagihan > 0 && r.total_dibayar >= r.nominal_tagihan) status = 'Lunas';
        else if (r.total_dibayar > 0) status = 'Sebagian';
        return { ...r, status };
      });
      matrix.push({ santri: s, records });
    }
    return matrix;
  },

  /**
   * Catat pembayaran kilatan. Validasi lengkap dulu; jika pencatatan kas
   * gagal, seluruh perubahan dikembalikan.
   */
  async simpanPembayaranKilatan(
    santriId: string,
    items: KilatanItemInput[],
    transaksiData: KilatanTransaksiData
  ): Promise<KilatanTransaksiRecord> {
    throw lokalDilarang('simpanPembayaranKilatan');
  },

  /**
   * Batalkan transaksi pembayaran kilatan (dari modul asal, bukan menu Kas):
   * - total_dibayar di matriks dikurangi sesuai item transaksi (tidak pernah negatif)
   * - status event dihitung ulang
   * - record transaksi dihapus, entri kas terkait dihapus
   * - nomor kuitansi TIDAK dipakai ulang
   * Jika salah satu langkah gagal, seluruh perubahan dikembalikan.
   */
  async batalkanPembayaran(recordId: string, _alasan?: string): Promise<void> {
    throw lokalDilarang('batalkanPembayaran');
  },
};

