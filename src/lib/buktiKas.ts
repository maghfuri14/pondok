/** Kompresi bukti transaksi kas menjadi data URL JPEG yang hemat penyimpanan. */

const UKURAN_MAKS_FILE = 5 * 1024 * 1024; // 5 MB file mentah
const KARAKTER_MAKS = 90_000; // aman untuk kolom MEDIUMTEXT
const DIMENSI_MAKS = 1024;

const bacaDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file bukti'));
    reader.readAsDataURL(file);
  });

export async function kompresBuktiKas(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Bukti harus berupa gambar (JPG, PNG, atau WebP)');
  }
  if (file.size > UKURAN_MAKS_FILE) {
    throw new Error('Ukuran file bukti maksimal 5 MB');
  }

  const src = await bacaDataUrl(file);
  if (!src.startsWith('data:image/')) throw new Error('File bukti bukan gambar yang valid');

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const skala = Math.min(1, DIMENSI_MAKS / Math.max(img.width, img.height));
      const lebar = Math.max(1, Math.round(img.width * skala));
      const tinggi = Math.max(1, Math.round(img.height * skala));
      const canvas = document.createElement('canvas');
      canvas.width = lebar;
      canvas.height = tinggi;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Browser tidak mendukung pengolahan gambar'));
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, lebar, tinggi);
      ctx.drawImage(img, 0, 0, lebar, tinggi);

      let hasil = canvas.toDataURL('image/jpeg', 0.75);
      for (const kualitas of [0.65, 0.55, 0.45, 0.35]) {
        if (hasil.length <= KARAKTER_MAKS) break;
        hasil = canvas.toDataURL('image/jpeg', kualitas);
      }
      resolve(hasil);
    };
    img.onerror = () => reject(new Error('Gambar bukti tidak dapat dibuka'));
    img.src = src;
  });

  if (dataUrl.length > KARAKTER_MAKS) {
    throw new Error('Bukti masih terlalu besar setelah dikompresi');
  }
  return dataUrl;
}
