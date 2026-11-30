import type { PoolConnection } from 'mysql2/promise';
import { newId } from './id';

type Row = Record<string, any>;

async function rowsOf(conn: PoolConnection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await conn.query(sql, params);
  return rows as Row[];
}

export function parseNilaiPengaturan(value: unknown): Row {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? (parsed as Row) : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' ? (value as Row) : {};
}

export function potonganKeringanan(jenis: string, nominalKustom: number, tarif: number): number {
  if (jenis === 'penuh') return tarif;
  if (jenis === 'setengah') return Math.round(tarif / 2);
  return Math.max(0, Math.min(nominalKustom, tarif));
}

/** Tarif (aktif/arsip) yang berlaku pada YYYY-MM. */
async function tarifBerlaku(conn: PoolConnection, ym: string): Promise<Row> {
  const settings = await rowsOf(conn, "SELECT nilai FROM pengaturan WHERE kunci = 'tarif'");
  let nilai = parseNilaiPengaturan(settings[0]?.nilai);
  if (ym < String(nilai.periode_mulai || `${ym.slice(0, 4)}-01`)) {
    const arsip = await rowsOf(
      conn,
      "SELECT * FROM arsip_tarif WHERE status = 'Diarsipkan' ORDER BY periode_mulai DESC"
    );
    const cocok = arsip.find(
      (a) => ym >= String(a.periode_mulai) && (!a.periode_selesai || ym <= String(a.periode_selesai))
    );
    if (cocok) nilai = cocok;
  }
  return nilai;
}

export async function tarifSyahriyahUntuk(
  conn: PoolConnection,
  kategori: string,
  tahun: number,
  bulan: number
): Promise<number> {
  const ym = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const nilai = await tarifBerlaku(conn, ym);
  return Number(kategori === 'Nduduk' ? nilai.syahriyah_nduduk : nilai.syahriyah_mukim) || 0;
}

export async function tarifKilatanUntuk(
  conn: PoolConnection,
  tahun: number,
  event: string
): Promise<number> {
  const bulanEvent: Record<string, number> = {
    Romadhon: 3,
    Dzulhijjah: 6,
    Maulid: 9,
    'Jumadil Ula': 11,
  };
  const bulan = bulanEvent[event] || 1;
  const ym = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const nilai = await tarifBerlaku(conn, ym);
  return Number(nilai.event_kilatan) || 0;
}

/**
 * Pastikan baris matriks syahriyah ada sebelum pembayaran.
 * Santri yang dibuat lewat API belum punya baris matriks di database,
 * sementara UI membuat baris kosong secara lokal — tanpa ini tambahDibayar()
 * menolak pembayaran dengan "Data tagihan ... tidak ditemukan".
 */
export async function pastikanBarisSyahriyah(
  conn: PoolConnection,
  santriId: string,
  kategori: string,
  tahun: number,
  bulan: number
): Promise<void> {
  if (kategori === 'Kilatan') return;
  const ada = await rowsOf(
    conn,
    'SELECT id FROM syahriyah_bulan WHERE santri_id = ? AND tahun = ? AND bulan = ?',
    [santriId, tahun, bulan]
  );
  if (ada.length) return;

  const tarif = await tarifSyahriyahUntuk(conn, kategori, tahun, bulan);
  const waivers = await rowsOf(
    conn,
    `SELECT jenis, nominal_per_bulan FROM keringanan_syahriyah
     WHERE santri_id = ? AND tahun = ? AND bulan_mulai <= ? AND bulan_selesai >= ? LIMIT 1`,
    [santriId, tahun, bulan, bulan]
  );
  const waiver = waivers[0];
  const potongan = waiver
    ? potonganKeringanan(String(waiver.jenis), Number(waiver.nominal_per_bulan) || 0, tarif)
    : 0;
  const tagihan = Math.max(0, tarif - potongan);

  await conn.execute(
    `INSERT IGNORE INTO syahriyah_bulan
       (id, santri_id, tahun, bulan, nominal_tagihan, total_dibayar, status, keringanan)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    [newId('sb'), santriId, tahun, bulan, tagihan, tagihan === 0 ? 'Lunas' : 'Belum', potongan > 0 ? 1 : 0]
  );
}

/** Pastikan baris matriks kilatan ada sebelum pembayaran (sama seperti syahriyah). */
export async function pastikanBarisKilatan(
  conn: PoolConnection,
  santriId: string,
  tahun: number,
  event: string
): Promise<void> {
  const ada = await rowsOf(
    conn,
    'SELECT id FROM kilatan_bulan WHERE santri_id = ? AND tahun = ? AND event = ?',
    [santriId, tahun, event]
  );
  if (ada.length) return;

  const tarif = await tarifKilatanUntuk(conn, tahun, event);
  await conn.execute(
    `INSERT IGNORE INTO kilatan_bulan
       (id, santri_id, tahun, event, nominal_tagihan, total_dibayar, status)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [newId('kb'), santriId, tahun, event, tarif, tarif === 0 ? 'Lunas' : 'Belum']
  );
}
