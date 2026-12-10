import { lokalDilarang } from './apiClient';
import { storage } from './storage';
import { hanyaSuperAdmin } from './authz';
import {
  SyahriyahBulan,
  StatusSyahriyah,
  SyahriyahItemInput,
  SyahriyahTransaksiData,
  SyahriyahTransaksiRecord,
} from '../types/syahriyah';
import type { SyahriyahWaiver } from './waiverService';
import { hitungTagihan } from './tagihanKeringanan';
import { Santri } from '../types/santri';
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
  isBulanDapatDibayar as coreIsBulanDapatDibayar,
  isAfterKeluar as coreIsAfterKeluar,
  isNominalValid,
  nextNomorKuitansi,
  readJsonStrict,
  snapshotKeys,
  KEY_NOMOR_KUITANSI,
  isValidCalendarDate,
  normalisasiTanggal,
} from './core';

const STORAGE_KEY = 'al_hidayah_syahriyah';
const TRANSAKSI_KEY = 'al_hidayah_syahriyah_transaksi';
const SANTRI_KEY = 'al_hidayah_santri';
const WAIVER_KEY = 'al_hidayah_syahriyah_waivers';

const BULAN_SINGKAT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];

/**
 * Tarif syahriyah untuk kategori pada periode tertentu.
 * Tagihan yang sudah ada tetap memakai tarif periode tersebut.
 */
export async function getTarifSyahriyah(kategori: string, tahun?: number, bulan?: number): Promise<number> {
  const tarif =
    tahun != null && bulan != null
      ? await getTarifForPeriod(`${tahun}-${String(bulan).padStart(2, '0')}`)
      : await pengaturanService.getTarif();

  switch (kategori) {
    case 'Mukim':
      return tarif.syahriyah_mukim;
    case 'Nduduk':
      return tarif.syahriyah_nduduk;
    case 'Kilatan':
      // Santri Kilatan tidak dikenakan syahriyah bulanan
      return 0;
    default:
      return tarif.syahriyah_mukim;
  }
}

function delay(ms = 200): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Apakah bulan (tahun, bulan) berada sebelum bulan masuk santri. */
export function isBeforeEntry(tanggalMasuk: string, tahun: number, bulan: number): boolean {
  const m = /^(\d{4})-(\d{2})/.exec(normalisasiTanggal(tanggalMasuk) || '');
  if (!m) return false;
  const entry = `${m[1]}-${m[2]}`;
  const target = `${tahun}-${String(bulan).padStart(2, '0')}`;
  return target < entry;
}

/**
 * Apakah bulan jatuh di masa tidak aktif santri (tidak ditagih & tidak bisa dibayar)?
 * Riwayat periode mengalahkan tanggal_keluar, tetapi tanggal_keluar TETAP
 * diperiksa bila ada periode aktif kembali setelahnya.
 */
export function isSyahriyahSetelahKeluar(
  santri: Pick<Santri, 'tanggal_keluar' | 'periode_nonaktif'>,
  tahun: number,
  bulan: number
): boolean {
  if (santri.periode_nonaktif && santri.periode_nonaktif.length) {
    return isBulanGapNonaktif(santri.periode_nonaktif, tahun, bulan);
  }
  return coreIsAfterKeluar(santri.tanggal_keluar, tahun, bulan);
}

/**
 * Satu-satunya gerbang kelayakan transaksi syahriyah (mode lokal & UI):
 * sebelum masuk / setelah keluar / periode nonaktif ditolak, bulan mendatang
 * DIIZINKAN (bayar di muka).
 */
export function isBulanDapatDibayarUntukSantri(
  santri: Pick<Santri, 'tanggal_masuk' | 'tanggal_keluar' | 'periode_nonaktif'>,
  tahun: number,
  bulan: number
): boolean {
  return coreIsBulanDapatDibayar(
    normalisasiTanggal(santri.tanggal_masuk),
    tahun,
    bulan,
    normalisasiTanggal(santri.tanggal_keluar),
    santri.periode_nonaktif
  );
}

/** Buat 12 bulan kosong (Belum) dengan tarif periode dikurangi keringanan. */
export async function createEmptySyahriyahYear(
  kategori: string,
  tahun: number,
  santriId?: string
): Promise<SyahriyahBulan[]> {
  const waivers = santriId ? readJsonStrict<SyahriyahWaiver[]>(WAIVER_KEY, []) : [];
  const result: SyahriyahBulan[] = [];
  for (let bulan = 1; bulan <= 12; bulan++) {
    const tarifDasar = await getTarifSyahriyah(kategori, tahun, bulan);
    const tagihan = santriId
      ? hitungTagihan({ tarifDasar, waivers, santriId, tahun, bulan, sudahDibayar: 0 }).tagihanBersih
      : tarifDasar;
    result.push({
      tahun,
      bulan,
      nominal_tagihan: tagihan,
      total_dibayar: 0,
      status: tagihan === 0 ? 'Lunas' : 'Belum',
    });
  }
  return result;
}

type MatrixStore = Record<string, Record<number, SyahriyahBulan[]>>;

function getStoredMatrixData(): MatrixStore {
  return readJsonStrict<MatrixStore>(STORAGE_KEY, {});
}

function saveMatrixData(data: MatrixStore): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function getStoredTransaksiData(): SyahriyahTransaksiRecord[] {
  return readJsonStrict<SyahriyahTransaksiRecord[]>(TRANSAKSI_KEY, []);
}

function saveTransaksiData(list: SyahriyahTransaksiRecord[]): void {
  storage.setItem(TRANSAKSI_KEY, JSON.stringify(list));
}

/** Daftar bulan (YYYY-MM) yang sudah ada pembayaran syahriyah. */
export function getSyahriyahMonthsWithPayments(): string[] {
  const stored = readJsonStrict<MatrixStore>(STORAGE_KEY, {});
  const months = new Set<string>();
  for (const santriId of Object.keys(stored)) {
    for (const tahunStr of Object.keys(stored[santriId])) {
      const tahun = parseInt(tahunStr, 10);
      for (const r of stored[santriId][tahun] || []) {
        if (r.total_dibayar > 0) {
          months.add(`${tahun}-${String(r.bulan).padStart(2, '0')}`);
        }
      }
    }
  }
  return Array.from(months).sort();
}

/**
 * Perbarui nominal tagihan yang BELUM dibayar untuk bulan >= periodeMulai.
 * Tagihan yang sudah ada pembayaran tidak pernah diubah.
 */
/**
 * Hitung ulang tagihan bulan `>= periodeMulai` memakai tarif baru, lalu kurangi
 * keringanan yang aktif. Bulan yang sudah dibayar juga ikut disesuaikan;
 * kelebihan bayar dicatat sebagai info, riwayat pembayaran tidak diubah.
 */
export async function applyNewTarifToMonths(
  periodeMulai: string,
  getNominal: (kategori: string, tahun: number, bulan: number) => Promise<number>,
  getPotongan: (santriId: string, tahun: number, bulan: number, kategori: string) => Promise<number>
): Promise<{ diubah: number; kelebihanBayar: number }> {
  const stored = readJsonStrict<MatrixStore>(STORAGE_KEY, {});
  const santriList = await santriService.getSantriList();
  const kategoriById: Record<string, string> = {};
  santriList.forEach((s) => (kategoriById[s.id] = s.kategori));

  let diubah = 0;
  let kelebihanBayar = 0;
  for (const santriId of Object.keys(stored)) {
    const kategori = kategoriById[santriId];
    if (!kategori || kategori === 'Kilatan') continue;
    for (const tahunStr of Object.keys(stored[santriId])) {
      const tahun = parseInt(tahunStr, 10);
      const yearRecords = stored[santriId][tahun] || [];
      const newRecords: SyahriyahBulan[] = [];
      for (const r of yearRecords) {
        const ym = `${r.tahun}-${String(r.bulan).padStart(2, '0')}`;
        if (ym < periodeMulai) {
          newRecords.push(r);
          continue;
        }
        const tarif = await getNominal(kategori, r.tahun, r.bulan);
        const potongan = await getPotongan(santriId, r.tahun, r.bulan, kategori);
        const tagihanBaru = Math.max(0, tarif - potongan);
        const dibayar = Math.max(0, r.total_dibayar || 0);
        if (dibayar > tagihanBaru) kelebihanBayar += 1;
        if (tarif !== r.nominal_tagihan || potongan > 0 || r.total_dibayar !== dibayar) {
          diubah += 1;
        }
        newRecords.push({
          ...r,
          nominal_tagihan: tagihanBaru,
          total_dibayar: dibayar,
          keringanan: potongan > 0,
          status: tagihanBaru === 0 || dibayar >= tagihanBaru ? 'Lunas' : dibayar > 0 ? 'Sebagian' : 'Belum',
        });
      }
      stored[santriId][tahun] = newRecords;
    }
  }
  saveMatrixData(stored);
  return { diubah, kelebihanBayar };
}

export const syahriyahService = {
  async getTransaksiList(): Promise<SyahriyahTransaksiRecord[]> {
    return getStoredTransaksiData();
  },

  /**
   * Matrix syahriyah. Nominal tagihan yang sudah dibayar dikunci (tarif historis).
   */
  async getSyahriyahMatrix(
    tahun: number
  ): Promise<{ santri: Santri; records: SyahriyahBulan[] }[]> {
    await delay(200);
    const santriList = (await santriService.getSantriList()).filter((s) => s.kategori !== 'Kilatan');
    const stored = getStoredMatrixData();
    const waivers = readJsonStrict<SyahriyahWaiver[]>(WAIVER_KEY, []);

    const matrix = await Promise.all(santriList.map(async (s) => {
      let records: SyahriyahBulan[];

      const storedYear = stored[s.id]?.[tahun] ?? [];
      const byBulan = new Map(storedYear.map((r) => [r.bulan, r]));
      records = await Promise.all(Array.from({ length: 12 }, (_, i) => i + 1).map(async (bulan) => {
        const r = byBulan.get(bulan);
        if (r) {
          // Histori adalah harga mati: sudah ada pembayaran (atau status
          // Lunas) → jangan kalkulasi ulang, angka dan status kuncian tetap.
          // (Ini melindungi bulan lunas sebelum keringanan dicabut.)
          if ((r.total_dibayar || 0) > 0 || r.status === 'Lunas') return r;

          const tarifBerlaku = await getTarifSyahriyah(s.kategori, r.tahun, r.bulan);
          const hasil = hitungTagihan({
            tarifDasar: tarifBerlaku,
            waivers,
            santriId: s.id,
            tahun: r.tahun,
            bulan: r.bulan,
            sudahDibayar: r.total_dibayar || 0,
          });
          const nominal = hasil.tagihanBersih;

          let status: StatusSyahriyah = 'Belum';
          if (nominal === 0) status = 'Lunas';

          return { ...r, nominal_tagihan: nominal, total_dibayar: 0, status };
        }

        // Bulan belum ada di storage/API: buat default. Bulan sebelum masuk
        // tetap ada agar grid 12 bulan sejajar; UI menandainya "Belum Masuk".
        const tarifDasar = await getTarifSyahriyah(s.kategori, tahun, bulan);
        const hasil = hitungTagihan({
          tarifDasar,
          waivers,
          santriId: s.id,
          tahun,
          bulan,
          sudahDibayar: 0,
        });
        const nominal = hasil.tagihanBersih;
        return {
          tahun,
          bulan,
          nominal_tagihan: nominal,
          total_dibayar: 0,
          status: nominal === 0 ? ('Lunas' as StatusSyahriyah) : ('Belum' as StatusSyahriyah),
        };
      }));

      return { santri: s, records };
    }));

    // Simpan nominal yang sudah disinkron hanya jika ada perubahan
    let changed = false;
    for (const row of matrix) {
      if (!stored[row.santri.id]) stored[row.santri.id] = {};
      if (JSON.stringify(stored[row.santri.id][tahun]) !== JSON.stringify(row.records)) {
        stored[row.santri.id][tahun] = row.records;
        changed = true;
      }
    }
    if (changed) saveMatrixData(stored);
    return matrix;
  },

  /**
   * Catat pembayaran syahriyah.
   * Semua validasi dijalankan dulu. Bila pencatatan kas gagal, seluruh
   * perubahan (matriks, transaksi, nomor kuitansi) dikembalikan.
   */
  /** Ubah nominal tagihan satu bulan (dipakai fitur keringanan Super Admin, mode lokal). */
  async setNominalTagihan(
    santriId: string,
    tahun: number,
    bulan: number,
    nominal: number,
    keringanan = true
  ): Promise<void> {
    throw lokalDilarang('setNominalTagihan');
  },

  async simpanPembayaranSyahriyah(
    santriId: string,
    itemsInput: SyahriyahItemInput[],
    transaksiData: SyahriyahTransaksiData
  ): Promise<SyahriyahTransaksiRecord> {
    throw lokalDilarang('simpanPembayaranSyahriyah');
  },

  /**
   * Batalkan transaksi pembayaran syahriyah (dari modul asal, bukan menu Kas):
   * - total_dibayar di matriks dikurangi sesuai item transaksi (tidak pernah negatif)
   * - status bulan dihitung ulang (Lunas/Sebagian/Belum)
   * - record transaksi dihapus
   * - entri kas terkait dihapus (kasService.deleteKasSumber)
   * - nomor kuitansi TIDAK dipakai ulang (counter tetap maju agar tidak duplikat)
   * Jika salah satu langkah gagal, seluruh perubahan dikembalikan.
   */
  async batalkanPembayaran(recordId: string, _alasan?: string): Promise<void> {
    throw lokalDilarang('batalkanPembayaran');
  },
};

