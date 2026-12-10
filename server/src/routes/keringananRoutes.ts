import { Router } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { requireAuth, requireRole } from '../auth';
import { logActivity } from '../audit';
import { query, withTransaction, type Rows } from '../db';
import { asyncHandler, badRequest, conflict, notFound } from '../errors';
import { newId } from '../id';
import { pastikanBarisSyahriyah, tarifUntukPeriode } from '../matriks';
import { ADMIN_ROLES } from '../roles';
import { cekTahunTertutup } from '../tutupBuku';
import { bulanTahunWibHariIni, statusDari } from '../keuangan';
import {
  isBulanDapatDibayar,
  normalisasiTanggal,
  requireOneOf,
  requireText,
  type PeriodeNonaktifInput,
} from '../validation';

type Row = Record<string, any>;

async function tarifSyahriyah(kategori: string, tahun: number, bulan: number): Promise<number> {
  const ym = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const settings = await query<Rows>("SELECT nilai FROM pengaturan WHERE kunci = 'tarif'");
  const nilai = settings[0]
    ? typeof settings[0].nilai === 'string'
      ? JSON.parse(settings[0].nilai)
      : settings[0].nilai
    : {};
  const arsip = await query<Rows>('SELECT * FROM arsip_tarif', []);
  const berlaku = tarifUntukPeriode(nilai as Record<string, any>, arsip as Record<string, any>[], ym);
  return Number(kategori === 'Nduduk' ? berlaku.syahriyah_nduduk : berlaku.syahriyah_mukim) || 0;
}

function potonganKeringanan(jenis: string, nominalKustom: number, tarif: number): number {
  if (jenis === 'penuh') return tarif;
  if (jenis === 'setengah') return Math.round(tarif / 2);
  return Math.max(0, Math.min(nominalKustom, tarif));
}

async function rowsOf(conn: PoolConnection, sqlText: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await conn.query(sqlText, params);
  return rows as Row[];
}

function parseSnapshot(value: unknown): Record<string, number> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Record<string, number>;
    } catch {
      return {};
    }
  }
  return value as Record<string, number>;
}

/** Riwayat periode nonaktif santri (kolom `selesai` baru & `sampai` legacy). */
async function loadPeriods(conn: PoolConnection, santriId: string): Promise<PeriodeNonaktifInput[]> {
  const rows = await rowsOf(conn, 'SELECT * FROM santri_periode_nonaktif WHERE santri_id = ?', [santriId]);
  return rows.map((row) => ({
    mulai: normalisasiTanggal(row.mulai),
    ...(row.selesai ? { selesai: normalisasiTanggal(row.selesai) } : {}),
    ...(row.sampai ? { sampai: normalisasiTanggal(row.sampai) } : {}),
  }));
}

export const keringananRoutes = Router();

keringananRoutes.use(requireAuth);

keringananRoutes.get(
  '/',
  asyncHandler(async (req, res) => {
    const conditions: string[] = ['1 = 1'];
    const params: unknown[] = [];
    if (typeof req.query.santri_id === 'string') {
      conditions.push('santri_id = ?');
      params.push(req.query.santri_id);
    }
    if (typeof req.query.tahun === 'string' && req.query.tahun) {
      conditions.push('tahun = ?');
      params.push(Number(req.query.tahun));
    }
    const rows = await query<Rows>(
      `SELECT * FROM keringanan_syahriyah WHERE ${conditions.join(' AND ')}
       ORDER BY tahun DESC, bulan_mulai DESC LIMIT 500`,
      params
    );
    res.json({ data: rows });
  })
);

/**
 * Super Admin memberi potongan tagihan untuk rentang bulan syahriyah.
 * Ditolak bila tagihan baru lebih kecil dari yang sudah dibayar (kelebihan bayar).
 */
keringananRoutes.post(
  '/syahriyah',
  requireRole(...ADMIN_ROLES),
  asyncHandler(async (req, res) => {
    const santriId = requireText(req.body?.santri_id, 'Santri');
    const tahun = Number(req.body?.tahun);
    const bulanMulai = Number(req.body?.bulan_mulai);
    const bulanSelesai = Number(req.body?.bulan_selesai);
    const jenis = requireOneOf(req.body?.jenis, ['kustom', 'setengah', 'penuh'] as const, 'Jenis keringanan');
    const nominalPerBulan = Number(req.body?.nominal_per_bulan) || 0;
    if (jenis === 'kustom' && (!Number.isInteger(nominalPerBulan) || nominalPerBulan <= 0)) {
      throw badRequest('Nominal keringanan kustom harus lebih dari 0');
    }
    const keterangan = typeof req.body?.keterangan === 'string' ? req.body.keterangan.trim() : '';
    if (!Number.isInteger(tahun) || tahun < 2000) throw badRequest('Tahun tidak valid');
    await cekTahunTertutup(null, tahun);
    if (
      !Number.isInteger(bulanMulai) || !Number.isInteger(bulanSelesai) ||
      bulanMulai < 1 || bulanSelesai > 12 || bulanMulai > bulanSelesai
    ) {
      throw badRequest('Rentang bulan tidak valid');
    }

    const result = await withTransaction(async (conn) => {
      // Kunci baris santri PERTAMA: serialisasi keringanan per santri, sehingga
      // dua pemberian bersamaan tidak lolos cek tumpang-tindih secara bersamaan.
      const santriList = await rowsOf(
        conn,
        'SELECT id, nama, kategori, tanggal_masuk, tanggal_keluar FROM santri WHERE id = ? FOR UPDATE',
        [santriId]
      );
      const santri = santriList[0];
      if (!santri) throw notFound('Data santri tidak ditemukan');

      // Validasi periode aktif SEBELUM membuat baris matriks. Bulan sebelum
      // santri masuk / setelah keluar / saat nonaktif tidak boleh diberi
      // keringanan karena bukan tagihan yang sah.
      const periods = await loadPeriods(conn, santriId);
      const tanggalMasuk = normalisasiTanggal(santri.tanggal_masuk);
      const tanggalKeluar = normalisasiTanggal(santri.tanggal_keluar);
      for (let bulan = bulanMulai; bulan <= bulanSelesai; bulan += 1) {
        if (!isBulanDapatDibayar(tanggalMasuk, tahun, bulan, tanggalKeluar, periods)) {
          throw badRequest(
            `Bulan ${bulan}/${tahun} bukan periode aktif santri; keringanan tidak dapat diberikan`
          );
        }
      }

      const tarifList: number[] = [];
      for (let bulan = bulanMulai; bulan <= bulanSelesai; bulan += 1) {
        tarifList.push(await tarifSyahriyah(String(santri.kategori), tahun, bulan));
      }
      if (jenis === 'kustom' && nominalPerBulan > Math.min(...tarifList)) {
        throw badRequest(
          `Nominal keringanan tidak boleh melebihi tarif yang berlaku (Rp ${Math.min(...tarifList).toLocaleString('id-ID')})`
        );
      }

      const snapshot: Record<string, number> = {};
      for (let bulan = bulanMulai; bulan <= bulanSelesai; bulan += 1) {
        // Santri baru (dibuat lewat API) belum punya baris matriks. Buat baris
        // untuk bulan aktif yang sah, sama seperti alur pembayaran.
        await pastikanBarisSyahriyah(conn, santriId, String(santri.kategori), tahun, bulan);
        const matrixList = await rowsOf(
          conn,
          `SELECT id, nominal_tagihan, total_dibayar, keringanan FROM syahriyah_bulan
           WHERE santri_id = ? AND tahun = ? AND bulan = ? FOR UPDATE`,
          [santriId, tahun, bulan]
        );
        const matrix = matrixList[0];
        if (!matrix) throw badRequest(`Tagihan bulan ${bulan}/${tahun} tidak ditemukan`);

        const bentrok = await rowsOf(
          conn,
          `SELECT id FROM keringanan_syahriyah
           WHERE santri_id = ? AND tahun = ? AND bulan_mulai <= ? AND bulan_selesai >= ? LIMIT 1`,
          [santriId, tahun, bulan, bulan]
        );
        if (bentrok[0] || Number(matrix.keringanan) === 1) {
          throw conflict(`Bulan ${bulan}/${tahun} sudah memiliki keringanan`);
        }

        // Dasar potongan adalah tagihan saat ini (sebelum keringanan).
        const asli = Number(matrix.nominal_tagihan);
        const dibayar = Number(matrix.total_dibayar);
        const tagihanBaru = Math.max(0, asli - potonganKeringanan(jenis, nominalPerBulan, asli));
        if (dibayar > tagihanBaru) {
          throw conflict(
            `Keringanan ditolak: bulan ${bulan}/${tahun} sudah dibayar Rp ${dibayar.toLocaleString('id-ID')}, ` +
              `melebihi tagihan baru Rp ${tagihanBaru.toLocaleString('id-ID')}. Selisih harus diselesaikan secara manual.`
          );
        }

        snapshot[String(bulan)] = asli;
        await conn.execute(
          'UPDATE syahriyah_bulan SET nominal_tagihan = ?, status = ?, keringanan = 1 WHERE id = ?',
          [tagihanBaru, statusDari(tagihanBaru, dibayar), matrix.id]
        );
      }

      const id = newId('kr');
      await conn.execute(
        `INSERT INTO keringanan_syahriyah
         (id, santri_id, tahun, bulan_mulai, bulan_selesai, jenis, nominal_per_bulan, keterangan, snapshot, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          id, santriId, tahun, bulanMulai, bulanSelesai, jenis, nominalPerBulan,
          keterangan || null,
          JSON.stringify(snapshot),
          req.user?.id ?? null,
        ]
      );
      await logActivity(
        {
          modul: 'Syahriyah',
          aksi: 'Ubah',
          deskripsi: `Keringanan ${santri.nama} bulan ${bulanMulai}–${bulanSelesai}/${tahun} (${jenis}${jenis === 'kustom' ? ` Rp${nominalPerBulan.toLocaleString('id-ID')}/bulan` : ''})`,
          ref_id: id,
          userId: req.user?.id,
        },
        conn
      );
      return { id };
    });
    res.status(201).json({ data: result });
  })
);

/**
 * Tentukan bulan pencabutan. Jika klien tidak mengirim `dariBulan`, server
 * memakai bulan WIB saat ini (bukan jam browser).
 */
function bulanPencabutan(dariBulanInput: unknown, tahunKeringanan: number): number {
  if (dariBulanInput !== undefined && dariBulanInput !== null && dariBulanInput !== '') {
    const cut = Number(dariBulanInput);
    if (!Number.isInteger(cut) || cut < 1 || cut > 13) throw badRequest('Bulan pencabutan tidak valid');
    return cut;
  }
  const wib = bulanTahunWibHariIni();
  if (tahunKeringanan < wib.tahun) return 13; // sudah berakhir
  if (tahunKeringanan > wib.tahun) return 1; // belum mulai: cabut seluruhnya
  return wib.bulan;
}

/**
 * Cabut keringanan mulai `dariBulan`. Bulan sebelumnya tetap terikat keringanan
 * (harga mati); bulan dari `dariBulan` sampai akhir periode dikembalikan ke
 * tagihan asli dari snapshot, termasuk bulan yang belum mulai.
 */
keringananRoutes.delete(
  '/:id',
  requireRole(...ADMIN_ROLES),
  asyncHandler(async (req, res) => {
    await withTransaction(async (conn) => {
      const waiverList = await rowsOf(
        conn,
        'SELECT k.* FROM keringanan_syahriyah k WHERE k.id = ? FOR UPDATE',
        [req.params.id]
      );
      const waiver = waiverList[0];
      if (!waiver) throw notFound('Data keringanan tidak ditemukan');

      // Kunci santri juga, agar pencabutan dan pemberian tidak berjalan bersamaan.
      await rowsOf(conn, 'SELECT id FROM santri WHERE id = ? FOR UPDATE', [waiver.santri_id]);

      const mulai = Number(waiver.bulan_mulai);
      const selesai = Number(waiver.bulan_selesai);
      const tahun = Number(waiver.tahun);
      await cekTahunTertutup(null, tahun);
      const cut = bulanPencabutan(req.body?.dariBulan, tahun);
      if (cut > selesai) {
        throw conflict('Keringanan sudah berakhir sebelum bulan pencabutan; tidak ada bulan yang bisa dicabut');
      }

      const awal = Math.max(cut, mulai);
      const snapshot = parseSnapshot(waiver.snapshot);
      const santriRows = await rowsOf(conn, 'SELECT kategori FROM santri WHERE id = ?', [waiver.santri_id]);
      const kategori = String(santriRows[0]?.kategori || 'Mukim');

      for (let bulan = awal; bulan <= selesai; bulan += 1) {
        const matrixList = await rowsOf(
          conn,
          'SELECT id, total_dibayar FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = ? FOR UPDATE',
          [waiver.santri_id, tahun, bulan]
        );
        const matrix = matrixList[0];
        if (!matrix) continue;
        const asli = snapshot[String(bulan)] ?? (await tarifSyahriyah(kategori, tahun, bulan));
        const dibayar = Number(matrix.total_dibayar);
        await conn.execute(
          'UPDATE syahriyah_bulan SET nominal_tagihan = ?, status = ?, keringanan = 0 WHERE id = ?',
          [asli, statusDari(asli, dibayar), matrix.id]
        );
      }

      if (awal <= mulai) {
        await conn.execute('DELETE FROM keringanan_syahriyah WHERE id = ?', [waiver.id]);
      } else {
        await conn.execute('UPDATE keringanan_syahriyah SET bulan_selesai = ? WHERE id = ?', [awal - 1, waiver.id]);
      }

      await logActivity(
        {
          modul: 'Syahriyah',
          aksi: 'Hapus',
          deskripsi: `Mencabut keringanan syahriyah ${waiver.id} mulai bulan ${awal}/${tahun}`,
          ref_id: waiver.id,
          userId: req.user?.id,
        },
        conn
      );
    });
    res.status(204).end();
  })
);
