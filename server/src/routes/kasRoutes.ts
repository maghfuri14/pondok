import { Router } from 'express';
import { requireAuth, requireRole } from '../auth';
import { logActivity } from '../audit';
import { crudRouter } from '../crud';
import { execute, query, type Rows } from '../db';
import { asyncHandler, badRequest, conflict, forbidden, notFound } from '../errors';
import { newId } from '../id';
import { WRITE_ROLES } from '../roles';
import { isValidCalendarDate } from '../validation';
import { cekTahunTertutup, tahunDari } from '../tutupBuku';
import { pastikanTanggalHariIni } from '../keuangan';

/**
 * Buku kas manual. Entri dari pembayaran (sumber_modul) dan entri pembalik
 * (pembalik_dari_id) tidak bisa diubah atau dihapus dari sini.
 */

const JENIS = ['Pemasukan', 'Pengeluaran'] as const;
/** Kategori yang hanya dipakai sistem; tidak boleh dipilih untuk entri manual. */
const KATEGORI_SISTEM = ['Syahriyah', 'Kilatan', 'Iuran', 'Pembalikan'];

type KasInput = {
  tanggal: string;
  jenis: string;
  kategori_nama: string;
  nominal: number;
  keterangan: string | null;
  bukti: string | null;
};

function nominalDari(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw badRequest('Nominal harus bilangan bulat lebih dari 0');
  }
  return n;
}

/** Validasi lengkap satu entri kas (nilai gabungan: data lama + perubahan). */
async function validasiKas(input: Record<string, unknown>): Promise<KasInput> {
  if (!isValidCalendarDate(input.tanggal)) throw badRequest('Tanggal tidak valid (gunakan YYYY-MM-DD)');
  if (typeof input.jenis !== 'string' || !(JENIS as readonly string[]).includes(input.jenis)) {
    throw badRequest('Jenis kas tidak valid');
  }
  const kategori = typeof input.kategori_nama === 'string' ? input.kategori_nama.trim() : '';
  if (!kategori) throw badRequest('Kategori wajib diisi');
  if (KATEGORI_SISTEM.includes(kategori)) throw badRequest(`Kategori "${kategori}" hanya untuk entri otomatis`);
  const daftar = await query<Rows>(
    'SELECT 1 AS ada FROM kategori_kas WHERE jenis = ? AND nama = ?',
    [input.jenis.toLowerCase(), kategori]
  );
  if (!daftar[0]) throw badRequest(`Kategori "${kategori}" tidak terdaftar untuk jenis ${input.jenis}`);
  const keterangan = typeof input.keterangan === 'string' && input.keterangan.trim() ? input.keterangan.trim() : null;
  const buktiMentah = typeof input.bukti === 'string' ? input.bukti.trim() : '';
  if (buktiMentah && !/^data:image\/(png|jpe?g|webp);base64,/i.test(buktiMentah)) {
    throw badRequest('Bukti harus berupa gambar');
  }
  if (buktiMentah.length > 120000) throw badRequest('Ukuran bukti terlalu besar');
  return {
    tanggal: input.tanggal,
    jenis: input.jenis,
    kategori_nama: kategori,
    nominal: nominalDari(input.nominal),
    keterangan,
    bukti: buktiMentah || null,
  };
}

export const kasRoutes = Router();

/** Apakah id ini baru saja dihapus (≤ 24 jam), sehingga boleh dipulihkan dari undo. */
async function adalahPemulihanTerbaru(id: string): Promise<boolean> {
  const rows = await query<Rows>(
    "SELECT 1 AS ada FROM activity_log WHERE ref_id = ? AND modul = 'Kas' AND aksi = 'Hapus' AND waktu >= NOW() - INTERVAL 1 DAY LIMIT 1",
    [id]
  );
  return Boolean(rows[0]);
}

kasRoutes.post(
  '/',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const input = await validasiKas(req.body ?? {});
    // Undo penghapusan mengirim id asli dan tanggal asli; itu boleh dipulihkan
    // hanya jika entri tersebut dihapus dalam 24 jam terakhir.
    const idKiriman = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (idKiriman.length > 36) throw badRequest('Id kas terlalu panjang');
    const pemulihan = idKiriman ? await adalahPemulihanTerbaru(idKiriman) : false;
    if (!pemulihan) pastikanTanggalHariIni(input.tanggal, 'Tanggal kas');
    await cekTahunTertutup(null, tahunDari(input.tanggal));
    const waktu = new Date();
    const id = idKiriman || newId('k');
    const sudahAda = await query<Rows>('SELECT 1 AS ada FROM buku_kas WHERE id = ?', [id]);
    if (sudahAda[0]) throw conflict('Id kas sudah digunakan');
    await execute(
      `INSERT INTO buku_kas (id, tanggal, jenis, kategori_nama, nominal, keterangan, bukti, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.tanggal, input.jenis, input.kategori_nama, input.nominal, input.keterangan, input.bukti, waktu, req.user?.id ?? null]
    );
    await logActivity({
      modul: 'Kas',
      aksi: 'Tambah',
      waktu,
      deskripsi: `Kas ${input.jenis} ${input.kategori_nama} Rp${input.nominal.toLocaleString('id-ID')} (${input.tanggal})`,
      ref_id: id,
      userId: req.user?.id,
    });
    res.status(201).json({ data: { id, ...input } });
  })
);

kasRoutes.put(
  '/:id',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const rows = await query<Rows>('SELECT * FROM buku_kas WHERE id = ?', [req.params.id]);
    const lama = rows[0];
    if (!lama) throw notFound('Transaksi kas tidak ditemukan');
    if (lama.sumber_modul) throw forbidden('Transaksi dari pembayaran harus dibatalkan dari menu asalnya');
    if (lama.pembalik_dari_id) throw forbidden('Entri pembalikan tidak dapat diubah');

    const body = (req.body ?? {}) as Record<string, unknown>;
    const FIELD = ['tanggal', 'jenis', 'kategori_nama', 'nominal', 'keterangan', 'bukti'] as const;
    if (!FIELD.some((f) => Object.prototype.hasOwnProperty.call(body, f))) {
      throw badRequest('Tidak ada field yang diubah');
    }
    const gabungan: Record<string, unknown> = {
      tanggal: lama.tanggal instanceof Date ? lama.tanggal.toLocaleDateString('sv-SE') : String(lama.tanggal),
      jenis: lama.jenis,
      kategori_nama: lama.kategori_nama,
      nominal: Number(lama.nominal),
      keterangan: lama.keterangan,
      bukti: lama.bukti,
    };
    const tanggalAwal = String(gabungan.tanggal);
    for (const f of FIELD) if (Object.prototype.hasOwnProperty.call(body, f)) gabungan[f] = body[f];
    const valid = await validasiKas(gabungan);
    if (valid.tanggal !== tanggalAwal) throw badRequest('Tanggal kas tidak dapat diubah');
    await cekTahunTertutup(null, tahunDari(lama.tanggal as Date | string));
    await cekTahunTertutup(null, tahunDari(valid.tanggal));

    await execute(
      `UPDATE buku_kas SET tanggal = ?, jenis = ?, kategori_nama = ?, nominal = ?, keterangan = ?, bukti = ? WHERE id = ?`,
      [valid.tanggal, valid.jenis, valid.kategori_nama, valid.nominal, valid.keterangan, valid.bukti, req.params.id]
    );
    await logActivity({
      modul: 'Kas',
      aksi: 'Ubah',
      deskripsi: `Ubah kas ${req.params.id}: Rp${Number(lama.nominal).toLocaleString('id-ID')} → Rp${valid.nominal.toLocaleString('id-ID')}, ${String(lama.kategori_nama)} → ${valid.kategori_nama}`,
      ref_id: req.params.id,
      userId: req.user?.id,
    });
    res.json({ data: { id: req.params.id, ...valid } });
  })
);

kasRoutes.delete(
  '/:id',
  requireAuth,
  requireRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const rows = await query<Rows>('SELECT * FROM buku_kas WHERE id = ?', [req.params.id]);
    if (!rows[0]) throw notFound('Transaksi kas tidak ditemukan');
    if (rows[0].sumber_modul) throw forbidden('Transaksi dari pembayaran harus dibatalkan dari menu asalnya');
    if (rows[0].pembalik_dari_id) throw forbidden('Entri pembalikan tidak dapat dihapus');
    await cekTahunTertutup(null, tahunDari(rows[0].tanggal as Date | string));
    const dibalik = await query<Rows>('SELECT 1 AS ada FROM buku_kas WHERE pembalik_dari_id = ?', [req.params.id]);
    if (dibalik[0]) throw conflict('Entri ini sudah memiliki pembalikan dan tidak dapat dihapus');
    const entri = rows[0];
    await execute('DELETE FROM buku_kas WHERE id = ?', [req.params.id]);
    // Log menyimpan isi entri agar jejak tetap ada setelah dihapus (tanpa base64 bukti).
    const tanggal = entri.tanggal instanceof Date ? entri.tanggal.toLocaleDateString('sv-SE') : String(entri.tanggal);
    const ketBukti = entri.bukti ? ' (ada bukti)' : '';
    const ketKeterangan = entri.keterangan ? ` — ${String(entri.keterangan)}` : '';
    await logActivity({
      modul: 'Kas',
      aksi: 'Hapus',
      deskripsi: `Menghapus kas ${tanggal} ${String(entri.jenis)} ${String(entri.kategori_nama)} Rp${Number(entri.nominal).toLocaleString('id-ID')}${ketKeterangan}${ketBukti}`,
      ref_id: req.params.id,
      userId: req.user?.id,
    });
    res.status(204).end();
  })
);

// Baca (GET) tetap lewat CRUD generik. Tulis dinonaktifkan di sana; penulisan
// hanya lewat rute khusus di atas.
kasRoutes.use(
  '/',
  crudRouter({
    table: 'buku_kas',
    prefix: 'k',
    fields: [],
    searchFields: ['keterangan', 'kategori_nama'],
    filterFields: ['jenis', 'kategori_nama'],
    orderBy: '`tanggal` DESC',
    // Daftar tidak membawa base64 bukti (berat); bukti diambil per entri lewat GET /:id.
    listColumns: 'id, tanggal, jenis, kategori_nama, nominal, keterangan, sumber_modul, sumber_ref_id, pembalik_dari_id, created_at, created_by, (bukti IS NOT NULL) AS punya_bukti',
    auditModul: 'Kas',
    writeRoles: [],
  })
);
