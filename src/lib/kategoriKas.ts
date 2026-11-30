import { storage } from './storage';
import { KATEGORI_PEMASUKAN, KATEGORI_PENGELUARAN } from './constants';
import { readJsonStrict } from './core';
import { apiRequest, isApiMode } from './apiClient';
import { syncFromApi } from './apiCache';

/** Key storage yang dikelola dari menu Pengaturan > Kategori Kas. */
export const KATEGORI_KAS_STORAGE_KEY = 'al_hidayah_kategori_kas';

export interface KategoriKasConfig {
  pemasukan: string[];
  pengeluaran: string[];
}

/** Default tunggal agar form Kas dan halaman Pengaturan selalu sinkron. */
export const DEFAULT_KATEGORI_KAS: KategoriKasConfig = {
  pemasukan: [...KATEGORI_PEMASUKAN],
  pengeluaran: [...KATEGORI_PENGELUARAN],
};

function cloneDefaults(): KategoriKasConfig {
  return {
    pemasukan: [...DEFAULT_KATEGORI_KAS.pemasukan],
    pengeluaran: [...DEFAULT_KATEGORI_KAS.pengeluaran],
  };
}

function normalizeList(values: unknown, fallback: string[]): string[] {
  if (!Array.isArray(values)) return [...fallback];
  const cleaned = Array.from(
    new Set(
      values
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean)
    )
  );
  return cleaned.length > 0 ? cleaned : [...fallback];
}

/**
 * Baca konfigurasi kategori kas.
 * Konfigurasi ini bukan data transaksi keuangan, sehingga bila rusak cukup
 * kembali ke default tanpa menghentikan aplikasi.
 */
export function getKategoriKas(): KategoriKasConfig {
  try {
    const stored = readJsonStrict<Partial<KategoriKasConfig> | null>(
      KATEGORI_KAS_STORAGE_KEY,
      null
    );
    if (!stored || typeof stored !== 'object') return cloneDefaults();
    return {
      pemasukan: normalizeList(stored.pemasukan, DEFAULT_KATEGORI_KAS.pemasukan),
      pengeluaran: normalizeList(stored.pengeluaran, DEFAULT_KATEGORI_KAS.pengeluaran),
    };
  } catch {
    return cloneDefaults();
  }
}

export function saveKategoriKas(config: KategoriKasConfig): void {
  storage.setItem(
    KATEGORI_KAS_STORAGE_KEY,
    JSON.stringify({
      pemasukan: normalizeList(config.pemasukan, DEFAULT_KATEGORI_KAS.pemasukan),
      pengeluaran: normalizeList(config.pengeluaran, DEFAULT_KATEGORI_KAS.pengeluaran),
    })
  );
}

export type JenisKategoriKas = keyof KategoriKasConfig;

function tambahLokal(jenis: JenisKategoriKas, nama: string): void {
  const config = getKategoriKas();
  if (config[jenis].some((item) => item.toLowerCase() === nama.toLowerCase())) return;
  saveKategoriKas({ ...config, [jenis]: [...config[jenis], nama] });
}

function hapusLokal(jenis: JenisKategoriKas, nama: string): void {
  const config = getKategoriKas();
  saveKategoriKas({
    ...config,
    [jenis]: config[jenis].filter((item) => item !== nama),
  });
}

/**
 * Tambah kategori kas. Di mode API, tabel `kategori_kas` adalah sumber
 * kebenaran sehingga perubahan wajib dikirim ke server sebelum cache disinkronkan.
 */
export async function addKategoriKas(jenis: JenisKategoriKas, nama: string): Promise<void> {
  const bersih = nama.trim();
  if (!bersih) throw new Error('Nama kategori wajib diisi');

  if (isApiMode()) {
    await apiRequest('/api/master/kategori-kas', {
      method: 'POST',
      body: JSON.stringify({ jenis, nama: bersih }),
    });
    await syncFromApi();
    return;
  }
  tambahLokal(jenis, bersih);
}

/** Hapus kategori kas (mode API: server menolak bila masih dipakai transaksi). */
export async function deleteKategoriKas(jenis: JenisKategoriKas, nama: string): Promise<void> {
  if (isApiMode()) {
    await apiRequest(`/api/master/kategori-kas/${jenis}/${encodeURIComponent(nama)}`, {
      method: 'DELETE',
    });
    await syncFromApi();
    return;
  }
  hapusLokal(jenis, nama);
}
