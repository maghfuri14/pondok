import { Router } from 'express';
import { hashPassword, requireAuth, requireRole } from '../auth';
import { logActivity } from '../audit';
import { crudRouter } from '../crud';
import { execute, query, type Rows } from '../db';
import { asyncHandler, badRequest, conflict, forbidden, notFound } from '../errors';
import { newId } from '../id';
import { potonganKeringanan, tarifUntukPeriode } from '../matriks';
import { ADMIN_ROLES, WRITE_ROLES } from '../roles';
import { requireDate, requireOneOf, requireText, isValidCalendarDate } from '../validation';
import { kasRoutes } from './kasRoutes';
import { tanggalWibHariIni } from '../keuangan';

export const masterRoutes = Router();

// Rute spesifik harus sebelum CRUD generik (/arsip-tarif/:id, /iuran-tambahan/:id).
masterRoutes.put(
  '/arsip-tarif/replace',
  requireAuth,
  requireRole(...ADMIN_ROLES),
  asyncHandler(async (req, res) => {
    const list = req.body?.list;
    if (!Array.isArray(list)) throw badRequest('Daftar arsip tarif tidak valid');
    const { withTransaction } = await import('../db');
    await withTransaction(async (conn) => {
      await conn.execute('DELETE FROM arsip_tarif');
      for (const row of list as Record<string, unknown>[]) {
        const keys = Object.keys(row).filter((key) => key !== 'id');
        if (!keys.length) continue;
        await conn.execute(
          `INSERT INTO arsip_tarif (${['id', ...keys].map((k) => `\`${k}\``).join(', ')})
           VALUES (${['id', ...keys].map(() => '?').join(', ')})`,
          [row.id || newId('ars'), ...keys.map((key) => row[key])] as any[]
        );
      }
    });
    res.json({ data: { jumlah: list.length } });
  })
);

masterRoutes.put(
  '/iuran-tambahan/replace',
  requireAuth,
  requireRole(...ADMIN_ROLES),
  asyncHandler(async (req, res) => {
    const list = req.body?.list;
    if (!Array.isArray(list)) throw badRequest('Daftar iuran tambahan tidak valid');
    const { withTransaction } = await import('../db');
    await withTransaction(async (conn) => {
      await conn.execute('DELETE FROM iuran_tambahan');
      for (const row of list as Record<string, unknown>[]) {
        await conn.execute(
          'INSERT INTO iuran_tambahan (id, nama, tipe, nominal) VALUES (?, ?, ?, ?)',
          [row.id || newId('iur'), String(row.nama), String(row.tipe), Number(row.nominal)] as any[]
        );
      }
    });
    res.json({ data: { jumlah: list.length } });
  })
);

/* ── Master iuran & iuran tambahan (CRUD generik) ── */
// Hapus program iuran hanya jika belum pernah ada pembayaran; selain itu nonaktifkan.
masterRoutes.delete('/master-iuran/:id', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const id = req.params.id;
  const bayar = await query<Rows>('SELECT 1 AS ada FROM iuran_pembayaran WHERE iuran_id = ? LIMIT 1', [id]);
  if (bayar[0]) throw conflict('Program iuran sudah memiliki pembayaran. Ubah statusnya menjadi Nonaktif.');
  const hasil = await execute('DELETE FROM master_iuran WHERE id = ?', [id]);
  if (!hasil.affectedRows) throw notFound('Program iuran tidak ditemukan');
  await logActivity({ modul: 'Pengaturan', aksi: 'Hapus', deskripsi: `Menghapus program iuran ${id}`, ref_id: id, userId: req.user?.id });
  res.status(204).end();
}));

masterRoutes.use(
  '/master-iuran',
  crudRouter({
    table: 'master_iuran',
    prefix: 'mst',
    fields: ['nama', 'nominal_default', 'jenis_periode', 'status', 'keterangan'],
    searchFields: ['nama'],
    orderBy: '`created_at` DESC',
    hasUpdatedAt: true,
    auditModul: 'Pengaturan',
    writeRoles: ADMIN_ROLES,
  })
);

masterRoutes.use(
  '/iuran-tambahan',
  crudRouter({
    table: 'iuran_tambahan',
    prefix: 'iur',
    fields: ['nama', 'tipe', 'nominal'],
    searchFields: ['nama'],
    auditModul: 'Pengaturan',
    writeRoles: ADMIN_ROLES,
  })
);

masterRoutes.use(
  '/arsip-tarif',
  crudRouter({
    table: 'arsip_tarif',
    prefix: 'ars',
    fields: [
      'periode_mulai', 'periode_selesai', 'syahriyah_mukim', 'syahriyah_nduduk',
      'syahriyah_kilatan', 'event_kilatan', 'status', 'diarsipkan_pada',
    ],
    orderBy: '`periode_mulai` DESC',
    auditModul: 'Pengaturan',
    writeRoles: ADMIN_ROLES,
  })
);

/* ── Santri: hapus hanya bila tidak punya riwayat pembayaran ── */
const santri = Router();
santri.delete('/:id', requireAuth, requireRole(...WRITE_ROLES), asyncHandler(async (req, res) => {
  const id = req.params.id;
  const [transaksi, matriks] = await Promise.all([
    query<Rows>(
      `SELECT 'syahriyah' AS modul FROM transaksi_syahriyah WHERE santri_id = ?
       UNION ALL SELECT 'kilatan' FROM transaksi_kilatan WHERE santri_id = ?
       UNION ALL SELECT 'iuran' FROM iuran_pembayaran WHERE santri_id = ? LIMIT 1`,
      [id, id, id]
    ),
    query<Rows>(
      `SELECT 'matriks' AS modul FROM syahriyah_bulan WHERE santri_id = ? AND total_dibayar > 0
       UNION ALL SELECT 'matriks' FROM kilatan_bulan WHERE santri_id = ? AND total_dibayar > 0
       UNION ALL SELECT 'keringanan' FROM keringanan_syahriyah WHERE santri_id = ? LIMIT 1`,
      [id, id, id]
    ),
  ]);
  if (transaksi.length || matriks.length) {
    throw conflict('Santri memiliki riwayat pembayaran atau keringanan sehingga tidak dapat dihapus. Ubah statusnya menjadi Tidak Aktif.');
  }
  await execute('DELETE FROM santri WHERE id = ?', [id]);
  await logActivity({ modul: 'Santri', aksi: 'Hapus', deskripsi: `Menghapus santri ${id}`, ref_id: id, userId: req.user?.id });
  res.status(204).end();
}));

santri.use(
  '/',
  crudRouter({
    table: 'santri',
    prefix: 's',
    fields: [
      'nis', 'nama', 'nama_wali', 'no_hp_santri', 'no_hp_wali', 'alamat', 'tanggal_lahir',
      'kategori', 'status', 'tanggal_masuk', 'tanggal_keluar', 'foto', 'catatan',
    ],
    searchFields: ['nis', 'nama', 'nama_wali', 'no_hp_wali', 'alamat'],
    filterFields: ['kategori', 'status'],
    orderBy: '`nama` ASC',
    hasUpdatedAt: true,
    auditModul: 'Santri',
    writeRoles: WRITE_ROLES,
  })
);
masterRoutes.post('/santri/import', requireAuth, requireRole(...WRITE_ROLES), asyncHandler(async (req, res) => {
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || !rows.length) throw badRequest('Tidak ada baris yang dikirim');
  const { withTransaction } = await import('../db');
  const jumlah = await withTransaction(async (conn) => {
    for (const raw of rows as Record<string, unknown>[]) {
      const nama = requireText(raw.nama, 'Nama santri');
      let nis = typeof raw.nis === 'string' ? raw.nis.trim() : '';
      if (!nis) {
        const year = new Date().getFullYear().toString();
        const [maxRow] = await conn.query(
          'SELECT nis FROM santri WHERE nis LIKE ? ORDER BY nis DESC LIMIT 1',
          [`${year}%`]
        ) as [Array<{ nis: string }>, unknown];
        const seq = maxRow[0] ? Number(maxRow[0].nis.slice(year.length)) + 1 : 1;
        nis = `${year}${String(seq).padStart(3, '0')}`;
      }
      const tanggalMasuk = raw.tanggal_masuk && isValidCalendarDate(raw.tanggal_masuk)
        ? raw.tanggal_masuk
        : new Date().toLocaleDateString('sv-SE');
      const tanggalLahir = raw.tanggal_lahir && isValidCalendarDate(raw.tanggal_lahir)
        ? raw.tanggal_lahir
        : null;
      await conn.execute(
        `INSERT INTO santri (id, nis, nama, nama_wali, no_hp_santri, no_hp_wali, alamat, tanggal_lahir, kategori, status, tanggal_masuk, catatan, created_at, updated_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), ?)`,
        [
          newId('s'), nis, nama,
          typeof raw.nama_wali === 'string' ? raw.nama_wali : '',
          typeof raw.no_hp_santri === 'string' ? raw.no_hp_santri : '',
          typeof raw.no_hp_wali === 'string' ? raw.no_hp_wali : '',
          typeof raw.alamat === 'string' ? raw.alamat.trim() || null : null,
          tanggalLahir,
          requireOneOf(raw.kategori || 'Mukim', ['Mukim', 'Nduduk', 'Kilatan'] as const, 'Kategori'),
          requireOneOf(raw.status || 'Aktif', ['Aktif', 'Tidak Aktif'] as const, 'Status'),
          tanggalMasuk,
          typeof raw.catatan === 'string' ? raw.catatan : null,
          req.user?.id ?? null,
        ]
      );
    }
    return rows.length;
  });
  res.status(201).json({ data: { jumlah: jumlah } });
}));

masterRoutes.use('/santri', santri);

/* ── Kas: entri dari pembayaran tidak bisa diubah/dihapus langsung ── */
masterRoutes.use('/kas', kasRoutes);

/* ── Pendaftaran + konversi ── */
const pendaftaran = Router();
pendaftaran.use(
  '/',
  crudRouter({
    table: 'pendaftaran',
    prefix: 'p',
    fields: [
      'nama_calon', 'nama_wali', 'no_hp_santri', 'no_hp_wali', 'kategori',
      'tanggal_pendaftaran', 'status', 'nis_generated', 'santri_id', 'catatan',
    ],
    searchFields: ['nama_calon', 'nama_wali', 'no_hp_santri', 'no_hp_wali'],
    filterFields: ['status', 'kategori'],
    orderBy: '`created_at` DESC',
    auditModul: 'Pendaftaran',
    writeRoles: WRITE_ROLES,
  })
);

pendaftaran.post('/:id/konversi', requireAuth, requireRole(...WRITE_ROLES), asyncHandler(async (req, res) => {
  const nis = requireText(req.body?.nis, 'NIS');
  const tanggalMasuk = requireDate(req.body?.tanggal_masuk, 'Tanggal masuk');
  const rows = await query<Rows>('SELECT * FROM pendaftaran WHERE id = ?', [req.params.id]);
  const calon = rows[0];
  if (!calon) throw notFound('Pendaftaran tidak ditemukan');
  if (calon.status === 'Menjadi Santri' || calon.santri_id) throw conflict('Pendaftar ini sudah dikonversi');
  if (calon.status !== 'Diterima') throw badRequest('Hanya pendaftar berstatus Diterima yang bisa dikonversi');

  const santriId = newId('s');
  const { withTransaction } = await import('../db');
  const result = await withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO santri (id, nis, nama, nama_wali, no_hp_santri, no_hp_wali, kategori, status, tanggal_masuk, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Aktif', ?, NOW(), NOW(), ?)`,
      [santriId, nis, calon.nama_calon, calon.nama_wali, calon.no_hp_santri, calon.no_hp_wali, calon.kategori, tanggalMasuk, req.user?.id ?? null]
    );
    // Data pendaftaran dihapus setelah menjadi santri; jejaknya tinggal di log.
    await conn.execute('DELETE FROM pendaftaran WHERE id = ?', [req.params.id]);
    await logActivity(
      { modul: 'Pendaftaran', aksi: 'Ubah', deskripsi: `Konversi ${calon.nama_calon} menjadi santri (${nis}); data pendaftaran dihapus`, ref_id: santriId, userId: req.user?.id },
      conn
    );
    return { santri_id: santriId, nis };
  });
  res.status(201).json({ data: result });
}));
masterRoutes.use('/pendaftaran', pendaftaran);

/* ── Tutup buku per tahun ── */
masterRoutes.get('/tutup-buku', requireAuth, asyncHandler(async (_req, res) => {
  res.json({ data: await query<Rows>('SELECT * FROM tutup_buku ORDER BY tahun DESC') });
}));

masterRoutes.post('/tutup-buku/:tahun/tutup', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const tahun = Number(req.params.tahun);
  if (!Number.isInteger(tahun) || tahun < 2000) throw badRequest('Tahun tidak valid');
  const tahunIni = Number(tanggalWibHariIni().slice(0, 4));
  if (tahun >= tahunIni) throw badRequest('Hanya tahun yang sudah lewat yang dapat ditutup');
  const rows = await query<Rows>('SELECT status FROM tutup_buku WHERE tahun = ?', [tahun]);
  if (rows[0]?.status === 'Tutup') throw conflict(`Buku tahun ${tahun} sudah ditutup`);
  await execute(
    `INSERT INTO tutup_buku (tahun, status, ditutup_at, ditutup_oleh) VALUES (?, 'Tutup', NOW(), ?)
     ON DUPLICATE KEY UPDATE status = 'Tutup', ditutup_at = NOW(), ditutup_oleh = VALUES(ditutup_oleh)`,
    [tahun, req.user?.id ?? null]
  );
  await logActivity({ modul: 'Pengaturan', aksi: 'Ubah', deskripsi: `Menutup buku tahun ${tahun}`, ref_id: String(tahun), userId: req.user?.id });
  res.json({ data: { tahun, status: 'Tutup' } });
}));

// Membuka kembali tahun yang sudah ditutup: hanya super admin, wajib alasan, tercatat di log.
masterRoutes.post('/tutup-buku/:tahun/buka', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const tahun = Number(req.params.tahun);
  if (!Number.isInteger(tahun) || tahun < 2000) throw badRequest('Tahun tidak valid');
  const alasan = requireText(req.body?.alasan, 'Alasan membuka kembali');
  if (alasan.length < 5) throw badRequest('Alasan minimal 5 karakter');
  const rows = await query<Rows>('SELECT status FROM tutup_buku WHERE tahun = ?', [tahun]);
  if (!rows[0] || rows[0].status !== 'Tutup') throw conflict(`Buku tahun ${tahun} tidak sedang ditutup`);
  await execute(
    `UPDATE tutup_buku SET status = 'Buka', dibuka_at = NOW(), dibuka_oleh = ?, alasan_buka = ? WHERE tahun = ?`,
    [req.user?.id ?? null, alasan, tahun]
  );
  await logActivity({ modul: 'Pengaturan', aksi: 'Ubah', deskripsi: `Membuka kembali buku tahun ${tahun}: ${alasan}`, ref_id: String(tahun), userId: req.user?.id });
  res.json({ data: { tahun, status: 'Buka' } });
}));

/* ── Kategori kas (PK komposit) ── */
masterRoutes.get('/kategori-kas', requireAuth, asyncHandler(async (_req, res) => {
  const rows = await query<Rows>('SELECT jenis, nama FROM kategori_kas ORDER BY jenis, nama');
  res.json({ data: rows });
}));

/** Kategori yang dipakai sistem untuk entri otomatis. Tidak boleh diganti namanya. */
const KATEGORI_SISTEM_KAS = ['Syahriyah', 'Kilatan', 'Iuran', 'Pembalikan'];

masterRoutes.put('/kategori-kas/:jenis/:namaLama', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const namaBaru = requireText(req.body?.nama, 'Nama kategori');
  if (KATEGORI_SISTEM_KAS.includes(req.params.namaLama)) {
    throw badRequest(`Kategori "${req.params.namaLama}" dipakai sistem dan tidak dapat diganti namanya`);
  }
  const { withTransaction } = await import('../db');
  await withTransaction(async (conn) => {
    const [hasil] = await conn.execute(
      'UPDATE kategori_kas SET nama = ? WHERE jenis = ? AND nama = ?',
      [namaBaru, req.params.jenis, req.params.namaLama]
    );
    if (!(hasil as { affectedRows: number }).affectedRows) throw notFound('Kategori tidak ditemukan');
    // Hanya entri manual. Entri pembayaran dan pembalik tetap terkunci.
    await conn.execute(
      'UPDATE buku_kas SET kategori_nama = ? WHERE jenis = ? AND kategori_nama = ? AND sumber_modul IS NULL AND pembalik_dari_id IS NULL',
      [namaBaru, req.params.jenis === 'pemasukan' ? 'Pemasukan' : 'Pengeluaran', req.params.namaLama]
    );
  });
  res.json({ data: { nama: namaBaru } });
}));

masterRoutes.post('/kategori-kas', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const jenis = requireOneOf(req.body?.jenis, ['pemasukan', 'pengeluaran'] as const, 'Jenis');
  const nama = requireText(req.body?.nama, 'Nama kategori');
  const sudahAda = await query<Rows>(
    'SELECT 1 AS ada FROM kategori_kas WHERE jenis = ? AND LOWER(nama) = LOWER(?)',
    [jenis, nama]
  );
  if (sudahAda[0]) throw conflict('Kategori sudah ada');
  await execute('INSERT INTO kategori_kas (jenis, nama) VALUES (?, ?)', [jenis, nama]);
  res.status(201).json({ data: { jenis, nama } });
}));

masterRoutes.delete('/kategori-kas/:jenis/:nama', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const jumlah = await query<Rows>('SELECT COUNT(*) AS n FROM buku_kas WHERE kategori_nama = ?', [req.params.nama]);
  if (Number(jumlah[0]?.n) > 0) throw conflict('Kategori masih digunakan transaksi kas');
  await execute('DELETE FROM kategori_kas WHERE jenis = ? AND nama = ?', [req.params.jenis, req.params.nama]);
  res.status(204).end();
}));

/* ── Pengaturan (key-value) ── */
masterRoutes.get('/pengaturan', requireAuth, asyncHandler(async (req, res) => {
  const kunci = typeof req.query.kunci === 'string' ? req.query.kunci : undefined;
  const rows = kunci
    ? await query<Rows>('SELECT * FROM pengaturan WHERE kunci = ?', [kunci])
    : await query<Rows>('SELECT * FROM pengaturan ORDER BY kunci');
  res.json({ data: kunci ? rows[0] || null : rows });
}));

/**
 * Samakan matriks dengan tarif baru. Hanya bulan `Belum` dengan total_dibayar=0
 * yang boleh dihitung ulang; bulan paid/Lunas memakai nominal tersimpan
 * ("harga mati"). Tarif periode memakai aturan yang sama dengan frontend.
 */
async function sesuaikanTarifDiServer(nilai: Record<string, any>): Promise<void> {
  const { withTransaction } = await import('../db');
  await withTransaction(async (conn) => {
    const [arsipRows] = await conn.query('SELECT * FROM arsip_tarif');
    const arsip = arsipRows as Array<Record<string, any>>;
    const [santriRows] = await conn.query('SELECT id, kategori FROM santri');
    const kategoriById = new Map<string, string>();
    (santriRows as Rows).forEach((s) => kategoriById.set(String(s.id), String(s.kategori)));

    const [waiverRows] = await conn.query('SELECT * FROM keringanan_syahriyah');
    const waivers = waiverRows as Rows;
    const [matrixRows] = await conn.query(
      'SELECT id, santri_id, tahun, bulan, total_dibayar, status FROM syahriyah_bulan'
    );

    for (const row of matrixRows as Rows) {
      const dibayar = Number(row.total_dibayar) || 0;
      if (dibayar > 0 || row.status === 'Lunas') continue; // harga mati
      const ym = `${String(row.tahun)}-${String(row.bulan).padStart(2, '0')}`;
      const kategori = kategoriById.get(String(row.santri_id)) || 'Mukim';
      if (kategori === 'Kilatan') continue;

      const berlaku = tarifUntukPeriode(nilai, arsip, ym);
      const tarif = Number(kategori === 'Nduduk' ? berlaku.syahriyah_nduduk : berlaku.syahriyah_mukim) || 0;
      const waiver = waivers.find(
        (w) =>
          String(w.santri_id) === String(row.santri_id) &&
          Number(w.tahun) === Number(row.tahun) &&
          Number(w.bulan_mulai) <= Number(row.bulan) &&
          Number(w.bulan_selesai) >= Number(row.bulan)
      );
      const potongan = waiver
        ? potonganKeringanan(
            String(waiver.jenis || 'kustom'),
            Number(waiver.nominal_per_bulan) || 0,
            tarif
          )
        : 0;
      const tagihan = Math.max(0, tarif - potongan);
      const status = tagihan === 0 ? 'Lunas' : 'Belum';
      await conn.execute(
        'UPDATE syahriyah_bulan SET nominal_tagihan = ?, status = ?, keringanan = ? WHERE id = ?',
        [tagihan, status, potongan > 0 ? 1 : 0, row.id]
      );
    }
  });
}

masterRoutes.put('/pengaturan/:kunci', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const kunci = requireText(req.params.kunci, 'Kunci');
  if (!('nilai' in (req.body || {}))) throw badRequest('Field nilai wajib diisi');
  await execute(
    `INSERT INTO pengaturan (kunci, nilai, updated_at, updated_by) VALUES (?, ?, NOW(), ?)
     ON DUPLICATE KEY UPDATE nilai = VALUES(nilai), updated_at = NOW(), updated_by = VALUES(updated_by)`,
    [kunci, JSON.stringify(req.body.nilai), req.user?.id ?? null]
  );
  if (kunci === 'tarif') await sesuaikanTarifDiServer(req.body.nilai as Record<string, any>);
  res.json({ data: { kunci } });
}));

/* ── Users (tanpa mengembalikan password_hash) ── */
masterRoutes.get('/users', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (_req, res) => {
  const rows = await query<Rows>('SELECT id, nama, username, role, status, created_at, updated_at FROM users ORDER BY nama');
  res.json({ data: rows });
}));

masterRoutes.post('/users', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const nama = requireText(req.body?.nama, 'Nama');
  const username = requireText(req.body?.username, 'Username').toLowerCase();
  const password = requireText(req.body?.password, 'Password');
  if (password.length < 8) throw badRequest('Password minimal 8 karakter');
  const role = requireOneOf(req.body?.role, ['super_admin', 'admin', 'pemilik'] as const, 'Role');
  const id = newId('u');
  await execute(
    `INSERT INTO users (id, nama, username, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'Aktif', NOW(), NOW())`,
    [id, nama, username, await hashPassword(password), role]
  );
  res.status(201).json({ data: { id, nama, username, role } });
}));

masterRoutes.put('/users/:id', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  const id = req.params.id;
  const rows = await query<Rows>('SELECT id FROM users WHERE id = ?', [id]);
  if (!rows[0]) throw notFound('User tidak ditemukan');
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const field of ['nama', 'role', 'status'] as const) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, field)) {
      sets.push(`\`${field}\` = ?`);
      params.push((req.body as Record<string, unknown>)[field]);
    }
  }
  if (typeof req.body?.password === 'string' && req.body.password.length >= 8) {
    sets.push('`password_hash` = ?');
    params.push(await hashPassword(req.body.password));
  }
  if (sets.length) {
    sets.push('`updated_at` = NOW()');
    params.push(id);
    await execute(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
  }
  res.json({ data: { id } });
}));

masterRoutes.delete('/users/:id', requireAuth, requireRole(...ADMIN_ROLES), asyncHandler(async (req, res) => {
  if (req.user?.id === req.params.id) throw badRequest('Tidak dapat menonaktifkan akun sendiri');
  const hasil = await execute("UPDATE users SET status = 'Nonaktif' WHERE id = ?", [req.params.id]);
  if (!hasil.affectedRows) throw notFound('User tidak ditemukan');
  await execute('DELETE FROM sessions WHERE user_id = ?', [req.params.id]);
  await logActivity({ modul: 'Pengaturan', aksi: 'Ubah', deskripsi: `Menonaktifkan user ${req.params.id}`, ref_id: req.params.id, userId: req.user?.id });
  res.status(204).end();
}));
