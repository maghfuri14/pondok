import { Router } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { requireAuth, requireRole } from '../auth';
import { logActivity } from '../audit';
import { query, withTransaction, type Rows } from '../db';
import { asyncHandler, badRequest, conflict, notFound } from '../errors';
import { newId } from '../id';
import { pastikanBarisKilatan, sinkronTagihanSebelumBayar } from '../matriks';
import { nextNomorKuitansi, tahunDariTanggal } from '../kuitansi';
import {
  MATRIKS_KILATAN,
  MATRIKS_SYAHRIYAH,
  buatPembalikKas,
  tambahDibayar,
  kurangiDibayar,
  tanggalWibHariIni,
} from '../keuangan';
import { ADMIN_ROLES, WRITE_ROLES } from '../roles';
import { cekTahunTertutup, tahunDari, tanggalBayarServer } from '../tutupBuku';
import {
  isAfterKeluar,
  isBeforeEntryEvent,
  isBulanDapatDibayar,
  isBulanGapNonaktif,
  normalisasiTanggal,
  requireDate,
  requireOneOf,
  requirePositiveInteger,
  requireText,
  type PeriodeNonaktifInput,
} from '../validation';

type Row = Record<string, unknown>;

export const pembayaranRoutes = Router();

const KATEGORI_EVENT = ['Jumadil Ula', 'Maulid', 'Romadhon', 'Dzulhijjah'] as const;
const METODE = ['Tunai', 'Transfer', 'Lainnya'] as const;
const JENIS = ['Penuh', 'Sebagian'] as const;

async function rowsFrom(conn: PoolConnection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await conn.query(sql, params);
  return rows as Row[];
}

async function loadSantri(conn: PoolConnection, id: string): Promise<Row> {
  const rows = await rowsFrom(conn, 'SELECT * FROM santri WHERE id = ?', [id]);
  const santri = rows[0];
  if (!santri) throw notFound('Data santri tidak ditemukan');
  return santri;
}

async function loadPeriods(conn: PoolConnection, santriId: string): Promise<PeriodeNonaktifInput[]> {
  const kolom = await rowsFrom(conn, 'SHOW COLUMNS FROM santri_periode_nonaktif', []);
  const ada = (nama: string) => kolom.some((c) => String(c.Field) === nama);
  const fields = ['mulai', ...(ada('selesai') ? ['selesai'] : []), ...(ada('sampai') ? ['sampai'] : [])];
  const rows = await rowsFrom(
    conn,
    `SELECT ${fields.join(', ')} FROM santri_periode_nonaktif WHERE santri_id = ?`,
    [santriId]
  );
  return rows.map((row) => ({
    mulai: normalisasiTanggal(row.mulai),
    ...(ada('selesai') && row.selesai ? { selesai: normalisasiTanggal(row.selesai) } : {}),
    ...(ada('sampai') && row.sampai ? { sampai: normalisasiTanggal(row.sampai) } : {}),
  }));
}

function parseIuranTambahan(value: unknown): Array<{ id: string; nama: string; nominal: number }> {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) throw badRequest('Iuran tambahan tidak valid');
  return value.map((item) => {
    const raw = item as Record<string, unknown>;
    return {
      id: requireText(raw.id, 'Id iuran tambahan'),
      nama: requireText(raw.nama, 'Nama iuran tambahan'),
      nominal: requirePositiveInteger(raw.nominal, 'Nominal iuran tambahan'),
    };
  });
}

/**
 * T1: iuran tambahan pada pembayaran Syahriyah/Kilatan diverifikasi ke
 * master_iuran (sumber tunggal menu Iuran). Master harus berstatus Aktif;
 * nominal mengikuti input klien (karena nominal_default hanya acuan dan bisa
 * diubah di form bayar, termasuk ketika nominal_default = 0).
 */
export type IuranTambahanVerified = {
  id: string;
  nama: string;
  nominal: number;
  jenis_periode?: 'sekali' | 'bulanan' | 'tahunan';
};

export async function verifikasiIuranTambahan(
  conn: PoolConnection,
  tambahan: Array<{ id: string; nama: string; nominal: number }>,
  _modul?: 'Syahriyah' | 'Kilatan'
): Promise<IuranTambahanVerified[]> {
  const hasil: IuranTambahanVerified[] = [];
  for (const item of tambahan) {
    let rows = await rowsFrom(
      conn,
      'SELECT id, nama, nominal_default, jenis_periode, status FROM master_iuran WHERE id = ?',
      [item.id]
    );
    let master = rows[0];
    if (!master) {
      // Klien lama mengirim id baris UI ('i_<timestamp>') bukan id master.
      // Fallback berdasarkan nama agar transaksi tidak gagal setelah master
      // diperbarui dari tab/sesi lain.
      rows = await rowsFrom(
        conn,
        'SELECT id, nama, nominal_default, jenis_periode, status FROM master_iuran WHERE LOWER(TRIM(nama)) = LOWER(TRIM(?))',
        [item.nama]
      );
      if (rows.length > 1) throw badRequest(`Iuran tambahan ${item.nama} ambigu di master`);
      master = rows[0];
    }
    if (!master) throw badRequest(`Iuran tambahan ${item.nama} tidak ditemukan di master`);
    if (master.status !== 'Aktif') {
      throw badRequest(`Iuran tambahan ${String(master.nama)} tidak aktif`);
    }
    const nominal = requirePositiveInteger(item.nominal, `Nominal iuran ${String(master.nama)}`);
    const jenisPeriode =
      master.jenis_periode === 'bulanan' || master.jenis_periode === 'tahunan'
        ? master.jenis_periode
        : master.jenis_periode === 'sekali'
          ? 'sekali'
          : undefined;
    // Selalu kembalikan id master (kanonik), bukan id yang dikirim klien.
    hasil.push({
      id: String(master.id),
      nama: String(master.nama),
      nominal,
      ...(jenisPeriode ? { jenis_periode: jenisPeriode } : {}),
    });
  }
  return hasil;
}

/**
 * Catat item iuran tambahan yang dibayarkan bersama Syahriyah/Kilatan ke tabel
 * `iuran_pembayaran` agar langsung muncul di menu Iuran & Laporan Iuran.
 * `kas_id` dibiarkan NULL karena kas dicatat pada transaksi induknya.
 */
async function catatIuranTambahanKeMenuIuran(
  conn: PoolConnection,
  params: {
    modul: 'syahriyah' | 'kilatan';
    refId: string;
    nomorKuitansi: string;
    santriId: string;
    santriNama: string;
    tanggalBayar: string;
    metode: string;
    keterangan: string;
    userId: string | null;
    items: IuranTambahanVerified[];
  }
): Promise<void> {
  if (!params.items.length) return;
  const labelModul = params.modul === 'syahriyah' ? 'Syahriyah' : 'Kilatan';
  const ketPrefix = `Via ${labelModul} (${params.nomorKuitansi})`;
  const ketFinal = params.keterangan ? `${ketPrefix} — ${params.keterangan}` : ketPrefix;
  const tahunBayar = Number(params.tanggalBayar.slice(0, 4));

  for (const item of params.items) {
    const rowId = newId('iur');
    const periodeBulan = item.jenis_periode === 'bulanan' ? params.tanggalBayar.slice(0, 7) : null;
    const periodeTahun =
      item.jenis_periode === 'bulanan' || item.jenis_periode === 'tahunan'
        ? tahunBayar
        : null;
    await conn.execute(
      `INSERT INTO iuran_pembayaran
       (id, iuran_id, tipe_pembayar, santri_id, nama_pembayar, periode_bulan, periode_tahun, nominal, tanggal_bayar, metode, keterangan, kas_id, sumber_modul, sumber_ref_id, created_at, created_by)
       VALUES (?, ?, 'santri', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, @waktu_tx, ?)`,
      [
        rowId,
        item.id,
        params.santriId,
        params.santriNama,
        periodeBulan,
        periodeTahun,
        item.nominal,
        params.tanggalBayar,
        params.metode,
        ketFinal,
        params.modul,
        params.refId,
        params.userId,
      ]
    );
    await logActivity(
      {
        modul: 'Iuran',
        aksi: 'Pembayaran',
        deskripsi: `Pembayaran iuran ${item.nama} — ${params.santriNama} Rp${item.nominal.toLocaleString('id-ID')} (${ketPrefix})`,
        ref_id: rowId,
        userId: params.userId ?? undefined,
      },
      conn
    );
  }
}

function totalItems(items: Array<{ nominal: number }>): number {
  return items.reduce((sum, item) => sum + item.nominal, 0);
}

/* ──────────────────────────── SYAHRIYAH ──────────────────────────── */

pembayaranRoutes.post(
  '/syahriyah',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const santriId = requireText(req.body?.santri_id, 'Santri');
    const tanggalBayar = tanggalBayarServer(req.body?.tanggal_bayar);
    const metode = requireOneOf(req.body?.metode ?? 'Tunai', METODE, 'Metode');
    const keterangan = typeof req.body?.keterangan === 'string' ? req.body.keterangan.trim() : '';
    const tambahan = parseIuranTambahan(req.body?.iuran_tambahan);
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) throw badRequest('Pilih minimal satu bulan');

    const items = rawItems.map((raw) => {
      const item = raw as Record<string, unknown>;
      const tahun = Number(item.tahun);
      const bulan = Number(item.bulan);
      if (!Number.isInteger(tahun) || tahun < 2000) throw badRequest('Tahun tidak valid');
      if (!Number.isInteger(bulan) || bulan < 1 || bulan > 12) throw badRequest('Bulan tidak valid');
      return {
        tahun,
        bulan,
        nominal: requirePositiveInteger(item.nominal, 'Nominal pembayaran'),
        jenis: requireOneOf(item.jenis ?? 'Penuh', JENIS, 'Jenis pembayaran'),
      };
    });

    const seen = new Set<string>();
    for (const item of items) {
      const key = `${item.tahun}-${item.bulan}`;
      if (seen.has(key)) throw badRequest(`Bulan ${item.bulan}/${item.tahun} dipilih lebih dari sekali`);
      seen.add(key);
    }

    const result = await withTransaction(async (conn) => {
      await conn.execute('SET @waktu_tx = NOW()');
      const santri = await loadSantri(conn, santriId);
      if (santri.kategori === 'Kilatan') {
        throw badRequest('Santri kategori Kilatan tidak dikenakan syahriyah bulanan');
      }
      const periods = await loadPeriods(conn, santriId);

      // Bayar di muka diperbolehkan: pakai isBulanDapatDibayar, BUKAN
      // isBulanDitagihkan (yang hanya dipakai tunggakan/laporan).
      const tanggalMasuk = normalisasiTanggal(santri.tanggal_masuk);
      const tanggalKeluar = normalisasiTanggal(santri.tanggal_keluar);
      for (const item of items) {
        if (!isBulanDapatDibayar(tanggalMasuk, item.tahun, item.bulan, tanggalKeluar, periods)) {
          throw badRequest(`Bulan ${item.bulan}/${item.tahun} tidak dapat dibayar untuk santri ini`);
        }
      }

      const tambahanV = await verifikasiIuranTambahan(conn, tambahan, 'Syahriyah');
      await cekTahunTertutup(conn, tahunDari(tanggalBayar));
      const nomorKuitansi = await nextNomorKuitansi(conn, tahunDariTanggal(tanggalBayar));
      const id = newId('trx_s');
      const total = totalItems(items) + totalItems(tambahanV);

      const tambahanJson = tambahanV.map(({ id: mid, nama, nominal }) => ({ id: mid, nama, nominal }));
      await conn.execute(
        `INSERT INTO transaksi_syahriyah
         (id, nomor_kuitansi, kas_id, santri_id, santri_nama, santri_nis, tanggal_bayar, metode, keterangan, iuran_tambahan, items, total_pembayaran, created_at, created_by)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, @waktu_tx, ?)`,
        [
          id,
          nomorKuitansi,
          santriId,
          String(santri.nama),
          String(santri.nis),
          tanggalBayar,
          metode,
          keterangan || null,
          tambahanJson.length ? JSON.stringify(tambahanJson) : null,
          JSON.stringify(items),
          total,
          req.user?.id ?? null,
        ]
      );

      await catatIuranTambahanKeMenuIuran(conn, {
        modul: 'syahriyah',
        refId: id,
        nomorKuitansi,
        santriId,
        santriNama: String(santri.nama),
        tanggalBayar,
        metode,
        keterangan,
        userId: req.user?.id ?? null,
        items: tambahanV,
      });

      const kasId = newId('k');
      await conn.execute(
        `INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, keterangan, sumber_modul, sumber_ref_id, created_at, created_by)
         VALUES (?, ?, 'Pemasukan', 'Syahriyah', ?, ?, 'syahriyah', ?, @waktu_tx, ?)`,
        [kasId, tanggalBayar, total, keterangan || null, id, req.user?.id ?? null]
      );
      await conn.execute('UPDATE transaksi_syahriyah SET kas_id = ? WHERE id = ?', [kasId, id]);

      // Update matriks atomik: gagal bila melebihi sisa, lalu seluruh transaksi di-rollback.
      // Urutan kunci baris konsisten (anti-deadlock).
      for (const item of [...items].sort((a, b) => a.tahun - b.tahun || a.bulan - b.bulan)) {
        // INSERT IGNORE + FOR UPDATE + hitung ulang hanya untuk bulan Belum
        // dan belum dibayar. Bulan paid/Lunas memakai nominal_tagihan tersimpan.
        await sinkronTagihanSebelumBayar(conn, santriId, String(santri.kategori), item.tahun, item.bulan);
        await tambahDibayar(
          conn,
          MATRIKS_SYAHRIYAH,
          { santriId, tahun: item.tahun, nilai: item.bulan },
          item.nominal,
          `bulan ${item.bulan}/${item.tahun}`
        );
      }

      await logActivity(
        {
          modul: 'Syahriyah',
          aksi: 'Pembayaran',
          deskripsi: `Pembayaran syahriyah ${santri.nama} (${nomorKuitansi}) Rp${total.toLocaleString('id-ID')}`,
          ref_id: id,
          userId: req.user?.id,
          waktuTx: true,
        },
        conn
      );

      return { id, nomor_kuitansi: nomorKuitansi, total };
    });

    res.status(201).json({ data: result });
  })
);

/* ──────────────────────────── KILATAN ──────────────────────────── */

pembayaranRoutes.post(
  '/kilatan',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const santriId = requireText(req.body?.santri_id, 'Santri');
    const tanggalBayar = tanggalBayarServer(req.body?.tanggal_bayar);
    const metode = requireOneOf(req.body?.metode ?? 'Tunai', METODE, 'Metode');
    const keterangan = typeof req.body?.keterangan === 'string' ? req.body.keterangan.trim() : '';
    const tambahan = parseIuranTambahan(req.body?.iuran_tambahan);
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) throw badRequest('Pilih minimal satu event');

    const items = rawItems.map((raw) => {
      const item = raw as Record<string, unknown>;
      const tahun = Number(item.tahun);
      if (!Number.isInteger(tahun) || tahun < 2000) throw badRequest('Tahun tidak valid');
      return {
        tahun,
        event: requireOneOf(item.event, KATEGORI_EVENT, 'Event'),
        nominal: requirePositiveInteger(item.nominal, 'Nominal pembayaran'),
        jenis: requireOneOf(item.jenis ?? 'Penuh', JENIS, 'Jenis pembayaran'),
      };
    });

    const seen = new Set<string>();
    for (const item of items) {
      const key = `${item.tahun}-${item.event}`;
      if (seen.has(key)) throw badRequest(`Event ${item.event} ${item.tahun} dipilih lebih dari sekali`);
      seen.add(key);
    }

    const result = await withTransaction(async (conn) => {
      await conn.execute('SET @waktu_tx = NOW()');
      const santri = await loadSantri(conn, santriId);
      const periods = await loadPeriods(conn, santriId);

      const tanggalMasuk = normalisasiTanggal(santri.tanggal_masuk);
      const tanggalKeluar = normalisasiTanggal(santri.tanggal_keluar);
      for (const item of items) {
        if (isBeforeEntryEvent(tanggalMasuk || '', item.tahun, item.event)) {
          throw badRequest(`Event ${item.event} ${item.tahun} terjadi sebelum santri masuk`);
        }
        const bulan = { Romadhon: 3, Dzulhijjah: 6, Maulid: 9, 'Jumadil Ula': 11 }[item.event] || 1;
        if (
          (periods.length && isBulanGapNonaktif(periods, item.tahun, bulan)) ||
          isAfterKeluar(tanggalKeluar, item.tahun, bulan)
        ) {
          throw badRequest(`Event ${item.event} ${item.tahun} tidak ditagihkan untuk santri ini`);
        }
      }

      const tambahanV = await verifikasiIuranTambahan(conn, tambahan, 'Kilatan');
      await cekTahunTertutup(conn, tahunDari(tanggalBayar));
      const nomorKuitansi = await nextNomorKuitansi(conn, tahunDariTanggal(tanggalBayar));
      const id = newId('trx_k');
      const total = totalItems(items) + totalItems(tambahanV);

      const tambahanJson = tambahanV.map(({ id: mid, nama, nominal }) => ({ id: mid, nama, nominal }));
      await conn.execute(
        `INSERT INTO transaksi_kilatan
         (id, nomor_kuitansi, kas_id, santri_id, santri_nama, santri_nis, tanggal_bayar, metode, keterangan, iuran_tambahan, items, total_pembayaran, created_at, created_by)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, @waktu_tx, ?)`,
        [
          id,
          nomorKuitansi,
          santriId,
          String(santri.nama),
          String(santri.nis),
          tanggalBayar,
          metode,
          keterangan || null,
          tambahanJson.length ? JSON.stringify(tambahanJson) : null,
          JSON.stringify(items),
          total,
          req.user?.id ?? null,
        ]
      );

      await catatIuranTambahanKeMenuIuran(conn, {
        modul: 'kilatan',
        refId: id,
        nomorKuitansi,
        santriId,
        santriNama: String(santri.nama),
        tanggalBayar,
        metode,
        keterangan,
        userId: req.user?.id ?? null,
        items: tambahanV,
      });

      const kasId = newId('k');
      await conn.execute(
        `INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, keterangan, sumber_modul, sumber_ref_id, created_at, created_by)
         VALUES (?, ?, 'Pemasukan', 'Kilatan', ?, ?, 'kilatan', ?, @waktu_tx, ?)`,
        [kasId, tanggalBayar, total, keterangan || null, id, req.user?.id ?? null]
      );
      await conn.execute('UPDATE transaksi_kilatan SET kas_id = ? WHERE id = ?', [kasId, id]);

      for (const item of [...items].sort((a, b) => a.tahun - b.tahun || a.event.localeCompare(b.event))) {
        await pastikanBarisKilatan(conn, santriId, item.tahun, item.event);
        await tambahDibayar(
          conn,
          MATRIKS_KILATAN,
          { santriId, tahun: item.tahun, nilai: item.event },
          item.nominal,
          `event ${item.event} ${item.tahun}`
        );
      }

      await logActivity(
        {
          modul: 'Kilatan',
          aksi: 'Pembayaran',
          deskripsi: `Pembayaran kilatan ${santri.nama} (${nomorKuitansi}) Rp${total.toLocaleString('id-ID')}`,
          ref_id: id,
          userId: req.user?.id,
          waktuTx: true,
        },
        conn
      );

      return { id, nomor_kuitansi: nomorKuitansi, total };
    });

    res.status(201).json({ data: result });
  })
);

/* ──────────────────────────── IURAN ──────────────────────────── */

pembayaranRoutes.post(
  '/iuran',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const iuranId = requireText(req.body?.iuran_id, 'Program iuran');
    const namaPembayar = requireText(req.body?.nama_pembayar, 'Nama pembayar');
    const tanggalBayar = tanggalBayarServer(req.body?.tanggal_bayar);
    const nominal = requirePositiveInteger(req.body?.nominal, 'Nominal');
    const metode = requireOneOf(req.body?.metode ?? 'Tunai', METODE, 'Metode');
    const keterangan = typeof req.body?.keterangan === 'string' ? req.body.keterangan.trim() : '';
    const tipePembayar = requireOneOf(req.body?.tipe_pembayar ?? 'umum', ['santri', 'umum'] as const, 'Tipe pembayar');
    const santriId = tipePembayar === 'santri' ? requireText(req.body?.santri_id, 'Santri') : null;

    const result = await withTransaction(async (conn) => {
      await conn.execute('SET @waktu_tx = NOW()');
      // Kunci baris program: pembayaran iuran untuk program yang sama berjalan berurutan.
      const master = await rowsFrom(conn, 'SELECT * FROM master_iuran WHERE id = ? FOR UPDATE', [iuranId]);
      if (!master[0]) throw notFound('Program iuran tidak ditemukan');
      if (master[0].status !== 'Aktif') throw badRequest('Program iuran tidak aktif');

      let periodeBulan: string | null = null;
      let periodeTahun: number | null = null;
      if (master[0].jenis_periode === 'bulanan') {
        const raw = req.body?.periode_bulan;
        if (typeof raw !== 'string' || !/^\d{4}-\d{2}$/.test(raw)) throw badRequest('Periode bulan wajib diisi (YYYY-MM)');
        periodeBulan = raw;
        periodeTahun = Number(raw.slice(0, 4));
      } else if (master[0].jenis_periode === 'tahunan') {
        periodeTahun = Number(req.body?.periode_tahun);
        if (!Number.isInteger(periodeTahun) || periodeTahun < 2000) throw badRequest('Periode tahun wajib diisi');
      }

      // Santri: boleh mencicil sampai total periode mencapai nominal standar, tidak lebih.
      // Pembayar umum: tidak punya ID, hanya diberi peringatan bila nama sudah tercatat.
      let peringatan: string | null = null;
      const periodeCocok = `COALESCE(periode_bulan, '') = COALESCE(?, '') AND COALESCE(periode_tahun, 0) = COALESCE(?, 0)`;
      if (tipePembayar === 'santri') {
        const sudah = await rowsFrom(
          conn,
          `SELECT COALESCE(SUM(nominal), 0) AS total FROM iuran_pembayaran
           WHERE iuran_id = ? AND santri_id = ? AND status = 'Aktif' AND ${periodeCocok}`,
          [iuranId, santriId, periodeBulan, periodeTahun]
        );
        const total = Number(sudah[0].total);
        const standar = Number(master[0].nominal_default);
        if (standar > 0 && total + nominal > standar) {
          const sisa = Math.max(0, standar - total);
          throw conflict(
            sisa === 0
              ? 'Iuran untuk periode ini sudah lunas'
              : `Sisa iuran untuk periode ini Rp${sisa.toLocaleString('id-ID')}; pembayaran melebihi sisa`
          );
        }
      } else {
        const dobel = await rowsFrom(
          conn,
          `SELECT COUNT(*) AS jumlah FROM iuran_pembayaran
           WHERE iuran_id = ? AND nama_pembayar = ? AND status = 'Aktif' AND ${periodeCocok}`,
          [iuranId, namaPembayar, periodeBulan, periodeTahun]
        );
        const jumlah = Number(dobel[0].jumlah);
        if (jumlah > 0) {
          peringatan = `Pembayar "${namaPembayar}" sudah tercatat ${jumlah} kali untuk periode ini. Pastikan tidak ada pembayaran ganda.`;
        }
      }
      const id = newId('iur');
      await conn.execute(
        `INSERT INTO iuran_pembayaran
         (id, iuran_id, tipe_pembayar, santri_id, nama_pembayar, periode_bulan, periode_tahun, nominal, tanggal_bayar, metode, keterangan, kas_id, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, @waktu_tx, ?)`,
        [id, iuranId, tipePembayar, santriId, namaPembayar, periodeBulan, periodeTahun, nominal, tanggalBayar, metode, keterangan || null, req.user?.id ?? null]
      );

      const kasId = newId('k');
      await conn.execute(
        `INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, keterangan, sumber_modul, sumber_ref_id, created_at, created_by)
         VALUES (?, ?, 'Pemasukan', 'Iuran', ?, ?, 'iuran', ?, @waktu_tx, ?)`,
        [kasId, tanggalBayar, nominal, keterangan || null, id, req.user?.id ?? null]
      );
      await conn.execute('UPDATE iuran_pembayaran SET kas_id = ? WHERE id = ?', [kasId, id]);

      await logActivity(
        {
          modul: 'Iuran',
          aksi: 'Pembayaran',
          deskripsi: `Pembayaran iuran ${master[0].nama} — ${namaPembayar} Rp${nominal.toLocaleString('id-ID')}`,
          ref_id: id,
          userId: req.user?.id,
          waktuTx: true,
        },
        conn
      );

      return { id, total: nominal, peringatan };
    });

    res.status(201).json({ data: result });
  })
);

/* ──────────────────────────── BATALKAN (pembatalan lunak) ──────────────────────────── */

function parseItems(value: unknown): Row[] {
  if (Array.isArray(value)) return value as Row[];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as Row[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const PEMBAYARAN_MODUL = {
  syahriyah: {
    tabel: 'transaksi_syahriyah',
    matriks: MATRIKS_SYAHRIYAH,
    kategori: 'Syahriyah',
    modulAudit: 'Syahriyah' as const,
    label: (item: Row) => `bulan ${Number(item.bulan)}/${Number(item.tahun)}`,
    nilai: (item: Row) => Number(item.bulan),
    tahun: (item: Row) => Number(item.tahun),
  },
  kilatan: {
    tabel: 'transaksi_kilatan',
    matriks: MATRIKS_KILATAN,
    kategori: 'Kilatan',
    modulAudit: 'Kilatan' as const,
    label: (item: Row) => `event ${String(item.event)} ${Number(item.tahun)}`,
    nilai: (item: Row) => String(item.event),
    tahun: (item: Row) => Number(item.tahun),
  },
  iuran: {
    tabel: 'iuran_pembayaran',
    matriks: null,
    kategori: 'Iuran',
    modulAudit: 'Iuran' as const,
    label: () => '',
    nilai: () => '',
    tahun: () => 0,
  },
};

const batalkanHandler = asyncHandler(async (req: any, res: any) => {
    const modul = req.params.modul;
    const config = PEMBAYARAN_MODUL[modul as keyof typeof PEMBAYARAN_MODUL];
    if (!config) throw notFound('Modul pembayaran tidak ditemukan');
    const id = req.params.id;
    const alasan = requireText(req.body?.alasan, 'Alasan pembatalan');
    if (alasan.length < 5) throw badRequest('Alasan pembatalan minimal 5 karakter');
    if (alasan.length > 500) throw badRequest('Alasan pembatalan maksimal 500 karakter');
    const userId = req.user?.id ?? null;

    await withTransaction(async (conn) => {
      await conn.execute('SET @waktu_tx = NOW()');
      // Kunci baris transaksi: dua pembatalan bersamaan tidak bisa sama-sama lolos.
      const transaksi = await rowsFrom(conn, `SELECT * FROM \`${config.tabel}\` WHERE id = ? FOR UPDATE`, [id]);
      const record = transaksi[0];
      if (!record) throw notFound('Pembayaran tidak ditemukan');
      if (record.status === 'Dibatalkan') throw conflict('Pembayaran ini sudah dibatalkan');
      if (modul === 'iuran' && record.sumber_modul) {
        throw badRequest(
          `Pembayaran ini berasal dari ${String(record.sumber_modul)}; batalkan dari transaksi ${String(record.sumber_modul)} induknya`
        );
      }
      await cekTahunTertutup(conn, tahunDari(record.tanggal_bayar as Date | string));

      if (config.matriks) {
        const items = parseItems(record.items);
        // Urutan kunci baris konsisten (anti-deadlock), sama dengan jalur pembayaran.
        items.sort((a, b) => Number(a.tahun) - Number(b.tahun) || String(a.bulan ?? a.event).localeCompare(String(b.bulan ?? b.event), undefined, { numeric: true }));
        for (const item of items) {
          await kurangiDibayar(
            conn,
            config.matriks,
            { santriId: String(record.santri_id), tahun: config.tahun(item), nilai: config.nilai(item) },
            Number(item.nominal),
            config.label(item)
          );
        }
      }

      // Iuran tambahan yang dicatat ke menu Iuran ikut dibatalkan (kas-nya ada di transaksi induk).
      if (modul === 'syahriyah' || modul === 'kilatan') {
        const labelModul = modul === 'syahriyah' ? 'Syahriyah' : 'Kilatan';
        await conn.execute(
          `UPDATE iuran_pembayaran
           SET status = 'Dibatalkan', dibatalkan_at = @waktu_tx, dibatalkan_oleh = ?, alasan_batal = ?
           WHERE status = 'Aktif' AND kas_id IS NULL AND keterangan LIKE ?`,
          [userId, alasan, `Via ${labelModul} (${String(record.nomor_kuitansi)})%`]
        );
      }

      // Entri kas asli dibiarkan; pembalik dicatat sebagai entri baru.
      await buatPembalikKas(conn, modul, id, alasan, userId, tanggalWibHariIni());

      const [result] = await conn.execute(
        `UPDATE \`${config.tabel}\`
         SET status = 'Dibatalkan', dibatalkan_at = @waktu_tx, dibatalkan_oleh = ?, alasan_batal = ?
         WHERE id = ? AND status = 'Aktif'`,
        [userId, alasan, id]
      );
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        throw conflict('Pembayaran ini sudah dibatalkan');
      }

      if (modul === 'syahriyah' || modul === 'kilatan') {
        const iuranTerkait = await rowsFrom(
          conn,
          `SELECT p.id, p.nama_pembayar, m.nama AS iuran_nama
           FROM iuran_pembayaran p LEFT JOIN master_iuran m ON m.id = p.iuran_id
           WHERE p.sumber_modul = ? AND p.sumber_ref_id = ? AND p.status = 'Aktif'`,
          [modul, id]
        );
        if (iuranTerkait.length) {
          await conn.execute(
            `UPDATE iuran_pembayaran
             SET status = 'Dibatalkan', dibatalkan_at = @waktu_tx, dibatalkan_oleh = ?, alasan_batal = ?
             WHERE sumber_modul = ? AND sumber_ref_id = ? AND status = 'Aktif'`,
            [userId, alasan, modul, id]
          );
          for (const row of iuranTerkait) {
            await logActivity(
              {
                modul: 'Iuran',
                aksi: 'Pembatalan',
                deskripsi: `Membatalkan pembayaran iuran ${String(row.iuran_nama || '')} — ${String(row.nama_pembayar || '')}`,
                ref_id: String(row.id),
                userId: userId ?? undefined,
              },
              conn
            );
          }
        }
      }

      await logActivity(
        {
          modul: config.modulAudit,
          aksi: 'Pembatalan',
          deskripsi: `Membatalkan pembayaran ${config.kategori} ${String(record.nama_pembayar || record.santri_nama || '')} (${String(record.nomor_kuitansi || id)}): ${alasan}`,
          ref_id: id,
          userId,
          waktuTx: true,
        },
        conn
      );
    });

  // Counter kuitansi sengaja TIDAK dikembalikan.
  res.json({ data: { ok: true } });
});

pembayaranRoutes.post('/:modul/:id/batalkan', requireAuth, requireRole(...ADMIN_ROLES), batalkanHandler);

/** Alias sesuai dokumentasi aturan bisnis: POST /api/pembayaran/syahriyah/batal. */
pembayaranRoutes.post(
  '/syahriyah/batal',
  requireAuth,
  requireRole(...ADMIN_ROLES),
  (req, _res, next) => {
    req.params.modul = 'syahriyah';
    req.params.id = String(req.body?.id ?? '');
    next();
  },
  batalkanHandler
);

pembayaranRoutes.get(
  '/riwayat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const modul = String(req.query.modul || 'syahriyah');
    const config = PEMBAYARAN_MODUL[modul as keyof typeof PEMBAYARAN_MODUL];
    if (!config) throw notFound('Modul pembayaran tidak ditemukan');
    const tahun = Number(req.query.tahun) || new Date().getFullYear();
    const rows = await query<Rows>(
      `SELECT * FROM \`${config.tabel}\` WHERE YEAR(tanggal_bayar) = ? ORDER BY tanggal_bayar DESC LIMIT 500`,
      [tahun]
    );
    res.json({ data: rows });
  })
);
