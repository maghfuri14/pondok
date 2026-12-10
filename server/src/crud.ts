import { Router } from 'express';
import type { Role } from './auth';
import { requireAuth, requireRole } from './auth';
import { logActivity, type ActivityInput } from './audit';
import { execute, query, type Rows } from './db';
import { asyncHandler, badRequest, notFound } from './errors';
import { newId } from './id';
import { normalisasiTanggal } from './validation';

export interface CrudOptions {
  table: string;
  prefix: string;
  fields: string[];
  searchFields?: string[];
  filterFields?: string[];
  orderBy?: string;
  hasUpdatedAt?: boolean;
  auditModul?: ActivityInput['modul'];
  /** Role yang boleh menulis; default semua peran terautentikasi. */
  writeRoles?: Role[];
  /** Kolom untuk daftar (GET /). Default semua kolom. */
  listColumns?: string;
}

function pickFields(body: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(body, field)) picked[field] = body[field];
  }
  normalizeDateFields(picked);
  return picked;
}

/** Kolom DATE: terima `YYYY-MM-DD`, ISO mysql2, atau Date; kirim `YYYY-MM-DD`/NULL ke MariaDB. */
function normalizeDateFields(picked: Record<string, unknown>): void {
  const dateFields = ['tanggal_masuk', 'tanggal_keluar', 'tanggal_lahir'];
  for (const field of dateFields) {
    if (!Object.prototype.hasOwnProperty.call(picked, field)) continue;
    const value = picked[field];
    if (value === null) {
      picked[field] = null;
      continue;
    }
    if (value === '') {
      picked[field] = field === 'tanggal_masuk' ? '' : null;
      continue;
    }
    const normalized = normalizeCalendarDate(value);
    if (normalized) picked[field] = normalized;
  }
}

function normalizeCalendarDate(value: unknown): string | undefined {
  if (value instanceof Date) return normalisasiTanggal(value);
  if (typeof value !== 'string') return undefined;
  const teks = value.trim();
  const datetime = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(teks);
  if (datetime) return normalisasiTanggal(datetime[1]);
  return normalisasiTanggal(value);
}

/** CRUD generik dengan whitelist kolom agar tidak ada SQL injection lewat nama kolom. */
/** Audit detail: nilai panjang (mis. bukti base64) dipotong agar log tidak membengkak. */
const BATAS_NILAI_LOG = 200;
function ringkasNilai(v: unknown): string {
  const teks = v instanceof Date ? v.toISOString() : String(v ?? '∅');
  return teks.length > BATAS_NILAI_LOG ? `${teks.slice(0, BATAS_NILAI_LOG)}…(${teks.length} karakter)` : teks;
}
function deskripsiUbah(table: string, id: string, lama: Record<string, unknown> | undefined, baru: Record<string, unknown>): string {
  const perubahan = Object.keys(baru)
    .filter((k) => String(lama?.[k] ?? '') !== String(baru[k] ?? ''))
    .map((k) => `${k}: ${ringkasNilai(lama?.[k])} → ${ringkasNilai(baru[k])}`);
  return `Mengubah ${table} (${id})` + (perubahan.length ? `: ${perubahan.join('; ')}` : ' tanpa perubahan nilai');
}
function deskripsiHapus(table: string, id: string, lama: Record<string, unknown> | undefined): string {
  if (!lama) return `Menghapus data ${table} (${id})`;
  const isi = Object.keys(lama)
    .filter((k) => k !== 'password_hash')
    .map((k) => `${k}=${ringkasNilai(lama[k])}`)
    .join('; ');
  return `Menghapus data ${table} (${id}): ${isi}`;
}

export function crudRouter(options: CrudOptions): Router {
  const router = Router();
  const writableRoles = options.writeRoles;

  router.get(
    '/',
    requireAuth,
    asyncHandler(async (req, res) => {
      const conditions: string[] = ['1 = 1'];
      const params: unknown[] = [];
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      if (search && options.searchFields?.length) {
        conditions.push(
          `(${options.searchFields.map((field) => `\`${field}\` LIKE ?`).join(' OR ')})`
        );
        options.searchFields.forEach(() => params.push(`%${search}%`));
      }

      for (const field of options.filterFields || []) {
        const value = req.query[field];
        if (typeof value === 'string' && value !== '' && value !== 'Semua') {
          conditions.push(`\`${field}\` = ?`);
          params.push(value);
        }
      }

      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const order = options.orderBy || '`created_at` DESC';

      const rows = await query<Rows>(
        `SELECT ${options.listColumns ?? '*'} FROM \`${options.table}\` WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`,
        params
      );
      res.json({ data: rows });
    })
  );

  router.get(
    '/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rows = await query<Rows>(`SELECT * FROM \`${options.table}\` WHERE id = ?`, [req.params.id]);
      if (!rows[0]) throw notFound('Data tidak ditemukan');
      res.json({ data: rows[0] });
    })
  );

  router.post(
    '/',
    requireAuth,
    ...(writableRoles ? [requireRole(...writableRoles)] : []),
    asyncHandler(async (req, res) => {
      const body = pickFields(req.body as Record<string, unknown>, options.fields);
      if (!Object.keys(body).length) throw badRequest('Tidak ada field yang dikirim');
      const id = typeof body.id === 'string' && body.id ? body.id : newId(options.prefix);
      const columns = ['id', ...Object.keys(body).filter((key) => key !== 'id')];
      const values: unknown[] = [id, ...columns.slice(1).map((key) => body[key])];
      const placeholders = columns.map(() => '?');
      if (options.hasUpdatedAt) {
        // created_at/updated_at tidak punya DEFAULT di DDL; isi keduanya saat INSERT.
        columns.push('created_at', 'updated_at');
        placeholders.push('NOW()', 'NOW()');
      }

      await execute(
        `INSERT INTO \`${options.table}\` (${columns.map((c) => `\`${c}\``).join(', ')}) VALUES (${placeholders.join(', ')})`,
        values
      );

      if (options.auditModul) {
        await logActivity({
          modul: options.auditModul,
          aksi: 'Tambah',
          deskripsi: `Menambah data ${options.table} (${id}): ${Object.keys(body).map((k) => `${k}=${ringkasNilai(body[k])}`).join('; ')}`,
          ref_id: id,
          userId: req.user?.id,
        });
      }
      res.status(201).json({ data: { id, ...body } });
    })
  );

  router.put(
    '/:id',
    requireAuth,
    ...(writableRoles ? [requireRole(...writableRoles)] : []),
    asyncHandler(async (req, res) => {
      const body = pickFields(req.body as Record<string, unknown>, options.fields);
      if (!Object.keys(body).length) throw badRequest('Tidak ada field yang diubah');
      const assignments = Object.keys(body).map((key) => `\`${key}\` = ?`);
      const params: unknown[] = Object.values(body);
      if (options.hasUpdatedAt) {
        assignments.push('`updated_at` = NOW()');
      }
      const lama = (await query<Rows>(`SELECT * FROM \`${options.table}\` WHERE id = ?`, [req.params.id]))[0];
      params.push(req.params.id);

      const result = await execute(
        `UPDATE \`${options.table}\` SET ${assignments.join(', ')} WHERE id = ?`,
        params
      );
      if (!result.affectedRows) throw notFound('Data tidak ditemukan');

      if (options.auditModul) {
        await logActivity({
          modul: options.auditModul,
          aksi: 'Ubah',
          deskripsi: deskripsiUbah(options.table, req.params.id, lama, body),
          ref_id: req.params.id,
          userId: req.user?.id,
        });
      }
      res.json({ data: { id: req.params.id, ...body } });
    })
  );

  router.delete(
    '/:id',
    requireAuth,
    ...(writableRoles ? [requireRole(...writableRoles)] : []),
    asyncHandler(async (req, res) => {
      const lama = (await query<Rows>(`SELECT * FROM \`${options.table}\` WHERE id = ?`, [req.params.id]))[0];
      const result = await execute(`DELETE FROM \`${options.table}\` WHERE id = ?`, [req.params.id]);
      if (!result.affectedRows) throw notFound('Data tidak ditemukan');

      if (options.auditModul) {
        await logActivity({
          modul: options.auditModul,
          aksi: 'Hapus',
          deskripsi: deskripsiHapus(options.table, req.params.id, lama),
          ref_id: req.params.id,
          userId: req.user?.id,
        });
      }
      res.status(204).end();
    })
  );

  return router;
}
