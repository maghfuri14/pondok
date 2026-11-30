import { badRequest } from './errors';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Tanggal kalender benar-benar valid (bukan sekadar lolos regex seperti 2026-99-99). */
export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

export function isValidMonth(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return false;
  const [year, month] = value.split('-').map(Number);
  return year >= 2000 && month >= 1 && month <= 12;
}

export function requireDate(value: unknown, label = 'Tanggal'): string {
  if (!isValidCalendarDate(value)) throw badRequest(`${label} tidak valid (gunakan YYYY-MM-DD)`);
  return value;
}

export function requireMonth(value: unknown, label = 'Periode bulan'): string {
  if (!isValidMonth(value)) throw badRequest(`${label} tidak valid (gunakan YYYY-MM)`);
  return value;
}

export function requirePositiveInteger(value: unknown, label = 'Nominal'): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw badRequest(`${label} harus bilangan bulat lebih dari 0`);
  }
  return value;
}

export function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${label} wajib diisi`);
  return value.trim();
}

export function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw badRequest(`${label} tidak valid`);
  }
  return value as T;
}

export function yearMonthFrom(date: string): string {
  return date.slice(0, 7);
}

export interface PeriodeNonaktifInput {
  mulai?: unknown;
  selesai?: unknown; // format baru: bulan terakhir tidak aktif (inklusif)
  sampai?: unknown;  // legacy: bulan aktif kembali (eksklusif)
}

/** Normalisasi Date/ISO mysql2 menjadi YYYY-MM-DD lokal (WIB). */
export function normalisasiTanggal(value: unknown): string | undefined {
  if (value instanceof Date) {
    const ymd = `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
    return isValidCalendarDate(ymd) ? ymd : undefined;
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const teks = value.trim();
  const polos = /^(\d{4}-\d{2}-\d{2})$/.exec(teks);
  if (polos) return isValidCalendarDate(polos[1]) ? polos[1] : undefined;
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(teks)) {
    const d = new Date(teks);
    if (!Number.isNaN(d.getTime())) {
      const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      return isValidCalendarDate(ymd) ? ymd : undefined;
    }
  }
  return undefined;
}

/** Nomor urut bulan lintas tahun — aman untuk perbandingan Desember → Januari. */
export function urutanBulan(tahun: number, bulan: number): number {
  return tahun * 12 + bulan;
}

function urutanDariTanggal(value: unknown): number | null {
  const bersih = normalisasiTanggal(value);
  if (!bersih) return null;
  return urutanBulan(Number(bersih.slice(0, 4)), Number(bersih.slice(5, 7)));
}

function memenuhiKelayakanSantri(
  tanggalMasuk: unknown,
  tahun: number,
  bulan: number,
  tanggalKeluar?: unknown,
  periods: PeriodeNonaktifInput[] = []
): boolean {
  const target = urutanBulan(tahun, bulan);
  const masuk = urutanDariTanggal(tanggalMasuk);
  if (masuk !== null && target < masuk) return false;
  // Riwayat periode mengalahkan tanggal_keluar yang masih tersimpan sebagai
  // catatan terakhir setelah santri diaktifkan kembali.
  if (periods.length) return !isBulanGapNonaktif(periods, tahun, bulan);
  return !isAfterKeluar(tanggalKeluar, tahun, bulan);
}

/** Port dari src/lib/core.ts — `selesai` inklusif, `sampai` legacy eksklusif. */
export function isBulanGapNonaktif(
  periods: PeriodeNonaktifInput[],
  tahun: number,
  bulan: number
): boolean {
  const target = urutanBulan(tahun, bulan);
  return periods.some((period) => {
    const mulai = urutanDariTanggal(period?.mulai);
    if (mulai === null) return false;
    if (target < mulai) return false;
    const selesai = urutanDariTanggal(period?.selesai);
    if (selesai !== null) return target <= selesai;
    const sampai = urutanDariTanggal(period?.sampai);
    if (sampai !== null) return target > mulai && target < sampai;
    return target > mulai;
  });
}

export function isAfterKeluar(tanggalKeluar: unknown, tahun: number, bulan: number): boolean {
  const keluar = urutanDariTanggal(tanggalKeluar);
  if (keluar === null) return false;
  return urutanBulan(tahun, bulan) > keluar;
}

export const EVENT_MONTH_MAP: Record<string, number> = {
  Romadhon: 3,
  Dzulhijjah: 6,
  Maulid: 9,
  'Jumadil Ula': 11,
};

export function isBeforeEntryEvent(tanggalMasuk: string, tahun: number, event: string): boolean {
  const matched = /^(\d{4})-(\d{2})/.exec(tanggalMasuk || '');
  if (!matched) return false;
  const entryYear = Number(matched[1]);
  const entryMonth = Number(matched[2]);
  if (tahun < entryYear) return true;
  if (tahun > entryYear) return false;
  return (EVENT_MONTH_MAP[event] || 1) < entryMonth;
}

/** Tunggakan/laporan: tidak memasukkan bulan mendatang. */
export function isBulanDitagihkan(
  tanggalMasuk: unknown,
  tahun: number,
  bulan: number,
  tanggalKeluar?: unknown,
  periods: PeriodeNonaktifInput[] = []
): boolean {
  const sekarang = urutanDariTanggal(new Date().toLocaleDateString('sv-SE').slice(0, 7) + '-01');
  if (sekarang !== null && urutanBulan(tahun, bulan) > sekarang) return false; // WIB lokal
  return memenuhiKelayakanSantri(tanggalMasuk, tahun, bulan, tanggalKeluar, periods);
}

/** Transaksi: bulan mendatang diizinkan (bayar di muka). */
export function isBulanDapatDibayar(
  tanggalMasuk: unknown,
  tahun: number,
  bulan: number,
  tanggalKeluar?: unknown,
  periods: PeriodeNonaktifInput[] = []
): boolean {
  return memenuhiKelayakanSantri(tanggalMasuk, tahun, bulan, tanggalKeluar, periods);
}
