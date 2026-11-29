import { expect, test } from '@playwright/test';

test('filter kas memuat rentang tanggal di dalam Sheet', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#username').fill('admin1');
  await page.locator('#password').fill('admin123');
  await page.getByRole('button', { name: /^masuk$/i }).click();
  await expect(page, 'login gagal').toHaveURL(/\/dashboard/, { timeout: 15000 });

  await page.goto('/kas');
  await page.getByRole('button', { name: /^filter$/i }).first().click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/rentang tanggal/i)).toBeVisible();
  await expect(dialog.getByLabel('Dari tanggal')).toBeVisible();
  await expect(dialog.getByLabel('Sampai tanggal')).toBeVisible();

  await dialog.getByLabel('Dari tanggal').fill('2026-01-01');
  await dialog.getByLabel('Sampai tanggal').fill('2026-01-31');
  await dialog.getByRole('button', { name: 'Terapkan' }).click();

  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: /tambah transaksi/i }).first().click();
  await expect(page.getByLabel(/pilih gambar bukti/i)).toBeVisible();
});
