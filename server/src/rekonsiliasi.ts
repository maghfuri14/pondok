import { query, type Rows } from './db';

/**
 * S2: rekonsiliasi transaksi, buku kas, dan matriks.
 * Memeriksa seluruh data (tidak per tahun) agar pembatalan lintas tahun tetap terhitung.
 * Hanya membaca; tidak mengubah data.
 */

export type MasalahRekonsiliasi = { modul: string; id: string; pesan: string };

export type HasilRekonsiliasi = {
  ok: boolean;
  ringkas: Record<string, number>;
  masalah: MasalahRekonsiliasi[];
};

function parseItems(value: unknown): Array<{ nominal: number }> {
  if (Array.isArray(value)) return value as Array<{ nominal: number }>;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const MODUL_TRANSAKSI = [
  { modul: 'syahriyah', tabel: 'transaksi_syahriyah', matriks: 'syahriyah_bulan' },
  { modul: 'kilatan', tabel: 'transaksi_kilatan', matriks: 'kilatan_bulan' },
] as const;

export async function jalankanRekonsiliasi(): Promise<HasilRekonsiliasi> {
  const masalah: MasalahRekonsiliasi[] = [];
  const ringkas: Record<string, number> = {};

  for (const { modul, tabel, matriks } of MODUL_TRANSAKSI) {
    const trx = await query<Rows>(
      `SELECT id, status, total_pembayaran, items FROM \`${tabel}\``
    );
    const kasRows = await query<Rows>(
      'SELECT id, sumber_ref_id, nominal FROM buku_kas WHERE sumber_modul = ?',
      [modul]
    );
    const pembalik = await query<Rows>(
      `SELECT r.pembalik_dari_id AS asal, COUNT(*) AS jumlah, COALESCE(SUM(r.nominal), 0) AS total
       FROM buku_kas r JOIN buku_kas o ON o.id = r.pembalik_dari_id
       WHERE o.sumber_modul = ? GROUP BY r.pembalik_dari_id`,
      [modul]
    );
    const kasByRef = new Map<string, { id: string; nominal: number }>();
    for (const k of kasRows) kasByRef.set(String(k.sumber_ref_id), { id: String(k.id), nominal: Number(k.nominal) });
    const balikByAsal = new Map<string, { jumlah: number; total: number }>();
    for (const b of pembalik) balikByAsal.set(String(b.asal), { jumlah: Number(b.jumlah), total: Number(b.total) });
    const idTransaksi = new Set(trx.map((t) => String(t.id)));

    let totalAktifItems = 0;
    let jumlahAktif = 0;
    let jumlahDibatalkan = 0;

    for (const t of trx) {
      const id = String(t.id);
      const total = Number(t.total_pembayaran);
      const kas = kasByRef.get(id);
      if (!kas) {
        masalah.push({ modul, id, pesan: 'Entri kas pembayaran tidak ditemukan' });
        continue;
      }
      if (kas.nominal !== total) {
        masalah.push({ modul, id, pesan: `Nominal kas Rp${kas.nominal} tidak sama dengan total transaksi Rp${total}` });
      }
      const balik = balikByAsal.get(kas.id);
      if (t.status === 'Dibatalkan') {
        jumlahDibatalkan += 1;
        if (!balik || balik.jumlah !== 1 || balik.total !== kas.nominal) {
          masalah.push({ modul, id, pesan: 'Transaksi dibatalkan tetapi pembalik kas tidak tepat (harus tepat satu, sebesar total)' });
        }
      } else {
        jumlahAktif += 1;
        if (balik) masalah.push({ modul, id, pesan: 'Transaksi aktif tetapi kasnya sudah dibalik' });
        totalAktifItems += parseItems(t.items).reduce((sum, it) => sum + Number(it.nominal), 0);
      }
    }

    for (const k of kasByRef.keys()) {
      if (!idTransaksi.has(k)) masalah.push({ modul, id: k, pesan: 'Entri kas tanpa transaksi (yatim)' });
    }

    const [matriksRow] = await query<Rows>(`SELECT COALESCE(SUM(total_dibayar), 0) AS total FROM \`${matriks}\``);
    const totalMatriks = Number(matriksRow.total);
    if (totalMatriks !== totalAktifItems) {
      masalah.push({
        modul,
        id: matriks,
        pesan: `Total matriks Rp${totalMatriks} tidak sama dengan total item transaksi aktif Rp${totalAktifItems}`,
      });
    }

    ringkas[`${modul}_transaksi_aktif`] = jumlahAktif;
    ringkas[`${modul}_transaksi_dibatalkan`] = jumlahDibatalkan;
    ringkas[`${modul}_total_matriks`] = totalMatriks;
  }

  // Iuran: pembayaran langsung harus punya kas tepat sebesar nominal; yang berasal
  // dari Syahriyah/Kilatan (sumber_modul terisi) kas-nya ikut transaksi induk.
  const iuran = await query<Rows>('SELECT id, status, nominal, sumber_modul FROM iuran_pembayaran');
  const kasIuran = await query<Rows>(
    `SELECT k.id, k.sumber_ref_id, k.nominal,
            (SELECT COUNT(*) FROM buku_kas r WHERE r.pembalik_dari_id = k.id) AS balik_jumlah,
            (SELECT COALESCE(SUM(r.nominal),0) FROM buku_kas r WHERE r.pembalik_dari_id = k.id) AS balik_total
     FROM buku_kas k WHERE k.sumber_modul = 'iuran'`
  );
  const kasIuranByRef = new Map<string, Rows[number]>();
  for (const k of kasIuran) kasIuranByRef.set(String(k.sumber_ref_id), k);
  const idIuran = new Set(iuran.map((r) => String(r.id)));
  for (const r of iuran) {
    if (r.sumber_modul) continue;
    const id = String(r.id);
    const kas = kasIuranByRef.get(id);
    if (!kas) {
      masalah.push({ modul: 'iuran', id, pesan: 'Entri kas pembayaran tidak ditemukan' });
      continue;
    }
    if (Number(kas.nominal) !== Number(r.nominal)) {
      masalah.push({ modul: 'iuran', id, pesan: 'Nominal kas tidak sama dengan nominal pembayaran' });
    }
    const balikJumlah = Number(kas.balik_jumlah);
    if (r.status === 'Dibatalkan') {
      if (balikJumlah !== 1 || Number(kas.balik_total) !== Number(kas.nominal)) {
        masalah.push({ modul: 'iuran', id, pesan: 'Pembayaran dibatalkan tetapi pembalik kas tidak tepat' });
      }
    } else if (balikJumlah > 0) {
      masalah.push({ modul: 'iuran', id, pesan: 'Pembayaran aktif tetapi kasnya sudah dibalik' });
    }
  }
  for (const k of kasIuranByRef.keys()) {
    if (!idIuran.has(k)) masalah.push({ modul: 'iuran', id: k, pesan: 'Entri kas tanpa pembayaran (yatim)' });
  }

  // Entri pembalik yang induknya tidak ada (pembalik yatim).
  const balikYatim = await query<Rows>(
    'SELECT COUNT(*) AS n FROM buku_kas r WHERE r.pembalik_dari_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM buku_kas o WHERE o.id = r.pembalik_dari_id)'
  );
  if (Number(balikYatim[0].n) > 0) {
    masalah.push({ modul: 'kas', id: 'pembalik', pesan: `${Number(balikYatim[0].n)} entri pembalik tanpa entri asli` });
  }

  return { ok: masalah.length === 0, ringkas, masalah };
}
