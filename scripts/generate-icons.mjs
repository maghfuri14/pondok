import { copyFileSync, mkdirSync } from 'node:fs';

/**
 * Salin aset ikon resmi Pondok Al Hidayah ke folder public.
 * File sumber ada di scripts/assets/ (dibuat dari logo pondok).
 */
const pasangan = [
  ['scripts/assets/icon-192.png', 'public/icons/icon-192.png'],
  ['scripts/assets/icon-512.png', 'public/icons/icon-512.png'],
  ['scripts/assets/favicon.png', 'public/favicon.png'],
  ['scripts/assets/logo-pondok.png', 'public/logo-pondok.png'],
];

mkdirSync('public/icons', { recursive: true });
for (const [sumber, tujuan] of pasangan) {
  copyFileSync(sumber, tujuan);
  console.log(`${tujuan} <- ${sumber}`);
}
