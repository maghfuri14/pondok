import { expect, test, type Page } from '@playwright/test';

const TAHUN = new Date().getFullYear();

const pembayaran = (i: number) => ({
  id: `ir-${i}`,
  iuran_id: 'master-1',
  iuran_nama: 'Iuran Haul',
  tipe_pembayar: 'umum',
  nama_pembayar: `Pembayar ${String(i).padStart(2, '0')}`,
  nominal: 100000,
  tanggal_bayar: `${i <= 8 ? TAHUN : TAHUN - 1}-05-10`,
  metode: i <= 8 ? 'Tunai' : 'Transfer',
  created_at: `${TAHUN}-05-10T00:00:00.000Z`,
});

async function login(page: Page) {
  await page.addInitScript(({ bayar }) => {
    localStorage.setItem('al_hidayah_storage_version', '2');
    localStorage.setItem('al_hidayah_mode', 'local');
    localStorage.setItem('al_hidayah_iuran_pembayaran', JSON.stringify(bayar));
  }, { bayar: Array.from({ length: 12 }, (_, idx) => pembayaran(idx + 1)) });

  await page.goto('/login');
  await page.locator('#username').fill('admin1');
  await page.locator('#password').fill('admin123');
  await page.getByRole('button', { name: /^masuk$/i }).click();
  await expect(page, 'login gagal').toHaveURL(/\/dashboard/, { timeout: 15000 });
  await page.goto('/iuran');
}

test('iuran memiliki pagination dan filter tahun/metode', async ({ page }) => {
  await login(page);

  const baris = page.locator('table tbody tr');
  await expect(baris).toHaveCount(10);
  await expect(page.getByText(/menampilkan 1-10 dari 12 transaksi/i)).toBeVisible();

  await page.getByRole('button', { name: /transaksi iuran berikutnya/i }).click();
  await expect(baris).toHaveCount(2);

  const pilihFilter = async (label: string, nilai: string) => {
    await page.getByRole('button', { name: /^filter/i }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(`Pilih ${label}`).click();
    await page.getByRole('option', { name: nilai, exact: true }).click();
    await dialog.getByRole('button', { name: 'Terapkan' }).click();
  };

  await pilihFilter('Tahun', String(TAHUN - 1));
  await expect(baris).toHaveCount(4);
  await expect(page.getByText(/dari 4 transaksi/i)).toBeVisible();

  await page.getByRole('button', { name: /hapus filter tahun/i }).click();
  await pilihFilter('Metode', 'Transfer');
  await expect(baris).toHaveCount(4);
});
