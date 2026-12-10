import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolConnection } from 'mysql2/promise';
import { verifikasiIuranTambahan } from '../src/routes/pembayaranRoutes';

type Baris = Record<string, unknown>;

function buatConn(barisById: Baris[], barisByNama: Baris[] = []): PoolConnection {
  return {
    async query(sql: string) {
      if (sql.includes('WHERE id = ?')) return [barisById, []];
      if (sql.includes('LOWER(TRIM(nama))')) return [barisByNama, []];
      return [[], []];
    },
  } as unknown as PoolConnection;
}

const master = { id: 'mst-1796031782072', nama: 'Pendaftaran', nominal_default: 130000, jenis_periode: 'sekali', status: 'Aktif' };

test('iuran tambahan diverifikasi dari id master_iuran', async () => {
  const hasil = await verifikasiIuranTambahan(
    buatConn([master]),
    [{ id: master.id, nama: 'Pendaftaran', nominal: 130000 }],
    'Syahriyah'
  );
  assert.deepEqual(hasil, [{ id: master.id, nama: 'Pendaftaran', nominal: 130000, jenis_periode: 'sekali' }]);
});

test('nominal iuran tambahan dapat disesuaikan dari nominal_default master_iuran', async () => {
  const hasil = await verifikasiIuranTambahan(
    buatConn([master]),
    [{ id: master.id, nama: 'Pendaftaran', nominal: 50000 }],
    'Kilatan'
  );
  assert.deepEqual(hasil, [{ id: master.id, nama: 'Pendaftaran', nominal: 50000, jenis_periode: 'sekali' }]);
});

test('id UI lama tetap diterima lewat fallback nama', async () => {
  const hasil = await verifikasiIuranTambahan(
    buatConn([], [master]),
    [{ id: 'i_1796031800000', nama: 'pendaftaran', nominal: 130000 }],
    'Syahriyah'
  );
  assert.deepEqual(hasil, [{ id: master.id, nama: 'Pendaftaran', nominal: 130000, jenis_periode: 'sekali' }]);
});

test('master iuran nonaktif ditolak', async () => {
  await assert.rejects(
    verifikasiIuranTambahan(
      buatConn([{ ...master, status: 'Nonaktif' }]),
      [{ id: master.id, nama: 'Pendaftaran', nominal: 130000 }],
      'Syahriyah'
    ),
    /tidak aktif/
  );
});

test('nama tidak ditemukan di master ditolak', async () => {
  await assert.rejects(
    verifikasiIuranTambahan(
      buatConn([], []),
      [{ id: 'i_1', nama: 'Pendaftaran', nominal: 130000 }],
      'Syahriyah'
    ),
    /tidak ditemukan di master/
  );
});

test('nama master ambigu ditolak', async () => {
  await assert.rejects(
    verifikasiIuranTambahan(
      buatConn([], [master, { ...master, id: 'iur-lain' }]),
      [{ id: 'i_1', nama: 'Pendaftaran', nominal: 130000 }],
      'Syahriyah'
    ),
    /ambigu di master/
  );
});
