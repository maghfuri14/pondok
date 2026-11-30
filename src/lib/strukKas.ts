import { Kas } from '../types/kas';
import type { StrukData, StrukItem } from '../components/ui/StrukPembayaranCard';
import { syahriyahService } from './syahriyahService';
import { kilatanService } from './kilatanService';
import { iuranPembayaranService } from './iuranPembayaranService';

const BULAN_SINGKAT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des',
];

function labelPeriodeIuran(periodeBulan?: string, periodeTahun?: number): string {
  if (periodeBulan) {
    const tahun = periodeBulan.slice(0, 4);
    const bulan = Number(periodeBulan.slice(5, 7));
    const nama = BULAN_SINGKAT[bulan - 1];
    if (nama && tahun) return `${nama} ${tahun}`;
    return periodeBulan;
  }
  return periodeTahun ? String(periodeTahun) : '';
}

/**
 * Susun data struk dari entri Kas yang berasal dari pembayaran.
 * Sumber relasi ada di `kas.sumber` (`modul` + `ref_id`), bukan di UI.
 */
export async function buildStrukFromKas(kas: Kas): Promise<StrukData> {
  const sumber = kas.sumber;
  if (!sumber) {
    throw new Error('Transaksi ini bukan berasal dari pembayaran');
  }

  if (sumber.modul === 'syahriyah') {
    const records = await syahriyahService.getTransaksiList();
    const r = records.find((item) => item.id === sumber.ref_id);
    if (!r) throw new Error('Data transaksi syahriyah tidak ditemukan (mungkin sudah dibatalkan)');

    const items: StrukItem[] = r.items.map((it) => ({
      deskripsi: `Syahriyah ${BULAN_SINGKAT[it.bulan - 1] || it.bulan} ${it.tahun} (${it.jenis})`,
      nominal: it.nominal,
    }));
    const iuranTambahan: StrukItem[] = (r.transaksi_data?.iuran_tambahan || []).map((it) => ({
      deskripsi: it.nama,
      nominal: it.nominal,
    }));

    return {
      idTransaksi: r.nomor_kuitansi || r.id,
      tipe: 'Syahriyah',
      namaPembayar: r.santri_nama,
      nisPembayar: r.santri_nis || '-',
      kategoriPembayar: 'Santri',
      tanggalBayar: r.transaksi_data?.tanggal_bayar || kas.tanggal,
      metode: r.transaksi_data?.metode || 'Tunai',
      items,
      iuranTambahan,
      totalPembayaran: r.total_pembayaran,
      keterangan: r.transaksi_data?.keterangan || kas.keterangan || '',
      rawRecord: r,
      santriObj: { nama: r.santri_nama, nis: r.santri_nis, kategori: 'Santri' },
    };
  }

  if (sumber.modul === 'kilatan') {
    const records = await kilatanService.getTransaksiList();
    const r = records.find((item) => item.id === sumber.ref_id);
    if (!r) throw new Error('Data transaksi kilatan tidak ditemukan (mungkin sudah dibatalkan)');

    const items: StrukItem[] = r.items.map((it) => ({
      deskripsi: `Iuran Kilatan ${it.event} ${it.tahun} (${it.jenis})`,
      nominal: it.nominal,
    }));
    const iuranTambahan: StrukItem[] = (r.transaksi_data?.iuran_tambahan || []).map((it) => ({
      deskripsi: it.nama,
      nominal: it.nominal,
    }));

    return {
      idTransaksi: r.nomor_kuitansi || r.id,
      tipe: 'Kilatan',
      namaPembayar: r.santri_nama,
      nisPembayar: r.santri_nis || '-',
      kategoriPembayar: 'Santri',
      tanggalBayar: r.transaksi_data?.tanggal_bayar || kas.tanggal,
      metode: r.transaksi_data?.metode || 'Tunai',
      items,
      iuranTambahan,
      totalPembayaran: r.total_pembayaran,
      keterangan: r.transaksi_data?.keterangan || kas.keterangan || '',
      rawRecord: r,
      santriObj: { nama: r.santri_nama, nis: r.santri_nis, kategori: 'Santri' },
    };
  }

  if (sumber.modul === 'iuran') {
    const r = iuranPembayaranService.getAll().find((item) => item.id === sumber.ref_id);
    if (!r) throw new Error('Data pembayaran iuran tidak ditemukan (mungkin sudah dibatalkan)');

    const periode = labelPeriodeIuran(r.periode_bulan, r.periode_tahun);

    return {
      idTransaksi: r.id,
      tipe: 'Iuran',
      namaPembayar: r.nama_pembayar,
      nisPembayar: r.santri_id ? 'Santri' : '-',
      kategoriPembayar: r.tipe_pembayar === 'santri' ? 'Santri' : 'Umum',
      tanggalBayar: r.tanggal_bayar || kas.tanggal,
      metode: r.metode || 'Tunai',
      items: [
        {
          deskripsi: `${r.iuran_nama}${periode ? ` (${periode})` : ''}`,
          nominal: r.nominal,
        },
      ],
      totalPembayaran: r.nominal,
      keterangan: r.keterangan || kas.keterangan || '',
    };
  }

  throw new Error('Jenis sumber pembayaran tidak dikenal');
}
