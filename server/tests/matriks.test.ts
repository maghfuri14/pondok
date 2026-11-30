import test from 'node:test';
import assert from 'node:assert/strict';
import type { PoolConnection } from 'mysql2/promise';
import {
  parseNilaiPengaturan,
  potonganKeringanan,
  pastikanBarisKilatan,
  pastikanBarisSyahriyah,
} from '../src/matriks';

interface OpsiConn {
  nilaiTarif?: unknown;
  barisSyahriyah?: unknown[];
  barisKilatan?: unknown[];
  waiver?: unknown[];
  arsip?: unknown[];
}

function buatConn(opsi: OpsiConn = {}) {
  const eksekusi: Array<{ sql: string; params: unknown[] }> = [];
  const nilaiTarif = opsi.nilaiTarif ?? JSON.stringify({
    periode_mulai: '2026-01',
    syahriyah_mukim: 150000,
    syahriyah_nduduk: 100000,
    event_kilatan: 50000,
  });
  const conn = {
    async query(sql: string) {
      if (sql.includes('FROM pengaturan')) return [[{ nilai: nilaiTarif }], []];
      if (sql.includes('FROM keringanan_syahriyah')) return [opsi.waiver ?? [], []];
      if (sql.includes('FROM syahriyah_bulan')) return [opsi.barisSyahriyah ?? [], []];
      if (sql.includes('FROM kilatan_bulan')) return [opsi.barisKilatan ?? [], []];
      if (sql.includes('FROM arsip_tarif')) return [opsi.arsip ?? [], []];
      throw new Error(`SQL tidak terduga: ${sql}`);
    },
    async execute(sql: string, params: unknown[] = []) {
      eksekusi.push({ sql, params });
      return [{ affectedRows: 1 }, []];
    },
  } as unknown as PoolConnection;
  return { conn, eksekusi };
}

test('parseNilaiPengaturan menerima JSON string dan objek', () => {
  assert.equal(parseNilaiPengaturan('{"syahriyah_mukim":150000}').syahriyah_mukim, 150000);
  assert.equal(parseNilaiPengaturan({ syahriyah_mukim: 120000 }).syahriyah_mukim, 120000);
  assert.deepEqual(parseNilaiPengaturan('{rusak'), {});
  assert.deepEqual(parseNilaiPengaturan(undefined), {});
});

test('potonganKeringanan mengikuti jenis keringanan', () => {
  assert.equal(potonganKeringanan('penuh', 0, 150000), 150000);
  assert.equal(potonganKeringanan('setengah', 0, 150001), 75001);
  assert.equal(potonganKeringanan('kustom', 200000, 150000), 150000);
  assert.equal(potonganKeringanan('kustom', 50000, 150000), 50000);
});

test('pastikanBarisSyahriyah membuat baris dengan tarif aktif', async () => {
  const { conn, eksekusi } = buatConn();
  await pastikanBarisSyahriyah(conn, 's_1', 'Mukim', 2026, 11);
  assert.equal(eksekusi.length, 1);
  assert.match(eksekusi[0].sql, /INSERT IGNORE INTO syahriyah_bulan/);
  assert.deepEqual(eksekusi[0].params.slice(1, 5), ['s_1', 2026, 11, 150000]);
  assert.equal(eksekusi[0].params[5], 'Belum');
  assert.equal(eksekusi[0].params[6], 0);
});

test('pastikanBarisSyahriyah memakai tarif Nduduk dan keringanan', async () => {
  const { conn, eksekusi } = buatConn({
    waiver: [{ jenis: 'setengah', nominal_per_bulan: 0 }],
  });
  await pastikanBarisSyahriyah(conn, 's_2', 'Nduduk', 2026, 11);
  assert.equal(eksekusi[0].params[4], 50000);
  assert.equal(eksekusi[0].params[6], 1);
});

test('pastikanBarisSyahriyah tidak menimpa baris yang sudah ada', async () => {
  const { conn, eksekusi } = buatConn({ barisSyahriyah: [{ id: 'sb_1' }] });
  await pastikanBarisSyahriyah(conn, 's_3', 'Mukim', 2026, 11);
  assert.equal(eksekusi.length, 0);
});

test('pastikanBarisSyahriyah mengabaikan santri Kilatan', async () => {
  const { conn, eksekusi } = buatConn();
  await pastikanBarisSyahriyah(conn, 's_4', 'Kilatan', 2026, 11);
  assert.equal(eksekusi.length, 0);
});

test('pastikanBarisKilatan membuat baris event dengan tarif kilatan', async () => {
  const { conn, eksekusi } = buatConn();
  await pastikanBarisKilatan(conn, 's_5', 2026, 'Jumadil Ula');
  assert.equal(eksekusi.length, 1);
  assert.match(eksekusi[0].sql, /INSERT IGNORE INTO kilatan_bulan/);
  assert.deepEqual(eksekusi[0].params.slice(1, 5), ['s_5', 2026, 'Jumadil Ula', 50000]);
  assert.equal(eksekusi[0].params[5], 'Belum');
});
