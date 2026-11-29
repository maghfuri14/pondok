import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage } from './helpers/localStorage';
import { setupWizardService } from '../src/lib/setupWizardService';

beforeEach(() => {
  installLocalStorage();
});

test('setup wizard belum selesai sampai ditandai selesai', async () => {
  assert.equal(await setupWizardService.perluWizard(), true);

  await setupWizardService.simpan({ langkah: 2 });
  assert.deepEqual(await setupWizardService.get(), { langkah: 2 });
  assert.equal(await setupWizardService.perluWizard(), true);

  await setupWizardService.tandaiSelesai();
  const state = await setupWizardService.get();
  assert.equal(state.selesai, true);
  assert.ok(state.selesai_pada);
  assert.equal(await setupWizardService.perluWizard(), false);
});
