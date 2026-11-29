import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage } from './helpers/localStorage';
import { storage } from '../src/lib/storage';
import { hanyaSuperAdmin } from '../src/lib/authz';
import { syahriyahService } from '../src/lib/syahriyahService';

const sesi = (role: string) =>
  storage.setItem('al_hidayah_auth_user', JSON.stringify({ username: 'u', nama: 'U', role }));

beforeEach(() => {
  installLocalStorage();
});

test('hanya Super Admin yang boleh membatalkan pembayaran di mode lokal', () => {
  sesi('admin');
  assert.throws(() => hanyaSuperAdmin('membatalkan'), /Hanya Super Admin/);

  sesi('pemilik');
  assert.throws(() => hanyaSuperAdmin('membatalkan'), /Hanya Super Admin/);

  sesi('super_admin');
  assert.doesNotThrow(() => hanyaSuperAdmin('membatalkan'));

  storage.removeItem('al_hidayah_auth_user');
  assert.doesNotThrow(() => hanyaSuperAdmin('membatalkan'));
});

test('service pembayaran menolak pembatalan oleh admin', async () => {
  sesi('admin');
  await assert.rejects(
    () => syahriyahService.batalkanPembayaran('tidak-ada'),
    /Hanya Super Admin/
  );
});
