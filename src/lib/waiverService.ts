import { storage } from './storage';
import { hanyaSuperAdmin } from './authz';
import { readJsonStrict } from './core';
import { apiRequest, isApiMode, lokalDilarang } from './apiClient';
import { syncFromApi } from './apiCache';
import { syahriyahService, getTarifSyahriyah } from './syahriyahService';
import { santriService } from './santriService';
import { activityLogService } from './activityLogService';

export type JenisKeringanan = 'kustom' | 'setengah' | 'penuh';

export interface SyahriyahWaiver {
  id: string;
  santri_id: string;
  tahun: number;
  bulan_mulai: number;
  bulan_selesai: number;
  jenis: JenisKeringanan;
  /** Nominal potongan untuk jenis 'kustom'; diabaikan untuk 50%/penuh. */
  nominal_per_bulan: number;
  keterangan?: string;
  /** Nominal tagihan sebelum keringanan (untuk data lama / restore). */
  snapshot: Record<string, number>;
  created_at: string;
}

export interface KeringananInput {
  santri_id: string;
  tahun: number;
  bulan_mulai: number;
  bulan_selesai: number;
  jenis: JenisKeringanan;
  nominal_per_bulan?: number;
  keterangan?: string;
}

const STORAGE_KEY = 'al_hidayah_syahriyah_waivers';

const bacaLokal = (): SyahriyahWaiver[] =>
  readJsonStrict<SyahriyahWaiver[]>(STORAGE_KEY, []).map((w) => ({
    ...w,
    jenis: w.jenis || 'kustom',
    nominal_per_bulan: w.nominal_per_bulan || 0,
  }));

const tulisLokal = (list: SyahriyahWaiver[]): void => {
  storage.setItem(STORAGE_KEY, JSON.stringify(list));
};

/** Potongan rupiah berdasarkan jenis keringanan & tarif yang berlaku. */
export function hitungPotongan(
  jenis: JenisKeringanan,
  nominalKustom: number,
  tarif: number
): number {
  if (jenis === 'penuh') return tarif;
  if (jenis === 'setengah') return Math.round(tarif / 2);
  return Math.max(0, Math.min(nominalKustom || 0, tarif));
}

/** Label singkat untuk badge/tampilan. */
export function labelKeringanan(w: Pick<SyahriyahWaiver, 'jenis' | 'nominal_per_bulan'>): string {
  if (w.jenis === 'penuh') return 'Keringanan Penuh';
  if (w.jenis === 'setengah') return 'Keringanan 50%';
  return `Keringanan Rp ${(w.nominal_per_bulan || 0).toLocaleString('id-ID')}`;
}

const tumpangTindih = (
  waivers: SyahriyahWaiver[],
  santriId: string,
  tahun: number,
  mulai: number,
  selesai: number
): boolean =>
  waivers.some(
    (w) =>
      w.santri_id === santriId &&
      w.tahun === tahun &&
      w.bulan_mulai <= selesai &&
      w.bulan_selesai >= mulai
  );

/**
 * Keringanan tagihan syahriyah khusus Super Admin.
 * Tarif yang berlaku menjadi dasar, lalu dikurangi potongan keringanan.
 */
export const waiverService = {
  async getAll(santriId?: string, tahun?: number): Promise<SyahriyahWaiver[]> {
    if (isApiMode()) {
      const params = new URLSearchParams();
      if (santriId) params.set('santri_id', santriId);
      if (tahun) params.set('tahun', String(tahun));
      const response = await apiRequest<{ data: SyahriyahWaiver[] }>(
        `/api/keringanan?${params.toString()}`
      );
      return response.data.map((w) => ({ ...w, jenis: w.jenis || 'kustom' }));
    }
    return bacaLokal().filter(
      (w) => (!santriId || w.santri_id === santriId) && (!tahun || w.tahun === tahun)
    );
  },

  async create(input: KeringananInput): Promise<SyahriyahWaiver> {
    if (
      !Number.isInteger(input.tahun) || input.tahun < 2000 ||
      !Number.isInteger(input.bulan_mulai) || !Number.isInteger(input.bulan_selesai) ||
      input.bulan_mulai < 1 || input.bulan_selesai > 12 || input.bulan_mulai > input.bulan_selesai ||
      !['kustom', 'setengah', 'penuh'].includes(input.jenis)
    ) {
      throw new Error('Data keringanan tidak valid');
    }
    const nominalKustom = Number(input.nominal_per_bulan) || 0;
    if (input.jenis === 'kustom' && (!Number.isInteger(nominalKustom) || nominalKustom <= 0)) {
      throw new Error('Nominal keringanan kustom harus lebih dari 0');
    }

    if (!isApiMode()) throw lokalDilarang('Membuat keringanan');
    await apiRequest('/api/keringanan/syahriyah', {
      method: 'POST',
      body: JSON.stringify({ ...input, nominal_per_bulan: nominalKustom }),
    });
    await syncFromApi();
    return { ...input, nominal_per_bulan: nominalKustom, id: '', snapshot: {}, created_at: '' };
  },

  /**
   * Cabut keringanan. Histori bulan lunas adalah harga mati:
   * pencabutan hanya memotong periode (`bulan_selesai = dariBulan - 1`),
   * kecuali periode sudah berakhir/belum mulai — maka record dihapus
   * tanpa menyentuh nominal/status bulan sebelumnya.
   */
  async hapus(id: string, dariBulan?: number): Promise<void> {
    if (!isApiMode()) throw lokalDilarang('Mencabut keringanan');
    await apiRequest(`/api/keringanan/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ dariBulan }),
    });
    await syncFromApi();
    return;
  },
};
