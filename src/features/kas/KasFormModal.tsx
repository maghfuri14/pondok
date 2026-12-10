import { todayLocal } from '../../lib/core';
import React, { useState, useEffect, useMemo } from 'react';
import { X, ArrowDownCircle, ArrowUpCircle, ImagePlus } from 'lucide-react';
import { JenisKas } from '../../types/kas';
import { kasService } from '../../lib/kasService';
import { showToast } from '../../components/ui/Toast';
import { formatThousand, parseThousand } from '../../lib/formatter';
import { getKategoriKas } from '../../lib/kategoriKas';
import { kompresBuktiKas } from '../../lib/buktiKas';

interface KasFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  kasId?: string | null;
  onSuccess: () => void;
}

/** Peta key error → id elemen input untuk auto-fokus field bermasalah. */
const FOCUS_ID: Record<string, string> = {
  tanggal: 'tanggalKas',
  kategoriNama: 'kategoriKas',
  nominal: 'nominalKas',
};

export const KasFormModal: React.FC<KasFormModalProps> = ({
  isOpen,
  onClose,
  kasId,
  onSuccess,
}) => {
  const isEdit = Boolean(kasId);

  const [jenis, setJenis] = useState<JenisKas>('Pemasukan');
  const [tanggal, setTanggal] = useState(
    todayLocal()
  );
  const [kategoriNama, setKategoriNama] = useState('');
  const [displayNominal, setDisplayNominal] = useState('');
  const [rawNominal, setRawNominal] = useState<number>(0);
  const [keterangan, setKeterangan] = useState('');
  const [bukti, setBukti] = useState<string | undefined>();
  const [isProcessingBukti, setIsProcessingBukti] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const kategoriOptions = useMemo(() => {
    const config = getKategoriKas();
    const list = jenis === 'Pemasukan' ? config.pemasukan : config.pengeluaran;
    // Kategori lama tetap tampil saat edit meski sudah dihapus dari Pengaturan.
    if (kategoriNama && !list.includes(kategoriNama)) {
      return [...list, kategoriNama];
    }
    return list;
  }, [jenis, kategoriNama]);

  useEffect(() => {
    if (isOpen) {
      setErrors({});
      if (kasId) {
        kasService
          .getKasById(kasId)
          .then((data) => {
            if (data) {
              setJenis(data.jenis);
              setTanggal(data.tanggal);
              setKategoriNama(data.kategori_nama);
              setRawNominal(data.nominal);
              setDisplayNominal(formatThousand(data.nominal));
              setKeterangan(data.keterangan || '');
              setBukti(data.bukti || undefined);
            }
          })
          .catch(() => {
            showToast('Gagal memuat data kas', 'error');
          });
      } else {
        setJenis('Pemasukan');
        setTanggal(todayLocal());
        setKategoriNama('');
        setRawNominal(0);
        setDisplayNominal('');
        setKeterangan('');
        setBukti(undefined);
      }
    }
  }, [isOpen, kasId]);

  const handleNominalChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputVal = e.target.value;
    const num = parseThousand(inputVal);
    setRawNominal(num);
    setDisplayNominal(formatThousand(num));
    if (errors.nominal) {
      setErrors((prev) => ({ ...prev, nominal: '' }));
    }
  };

  const handleBuktiChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      setBukti(undefined);
      return;
    }
    setIsProcessingBukti(true);
    try {
      setBukti(await kompresBuktiKas(file));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memproses bukti', 'error');
    } finally {
      setIsProcessingBukti(false);
    }
  };

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!tanggal) newErrors.tanggal = 'Tanggal transaksi wajib diisi';
    if (!kategoriNama) newErrors.kategoriNama = 'Kategori wajib dipilih';
    if (!rawNominal || rawNominal <= 0) {
      newErrors.nominal = 'Nominal harus lebih dari Rp 0';
    }

    setErrors(newErrors);
    if (Object.keys(newErrors).length > 0) {
      // Fokuskan field pertama yang bermasalah agar pengguna langsung tahu.
      setTimeout(() => {
        const firstKey = Object.keys(newErrors)[0];
        const element = document.getElementById(FOCUS_ID[firstKey] || firstKey);
        if (element) element.focus();
      }, 50);
      return false;
    }
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      if (isEdit && kasId) {
        await kasService.updateKas(kasId, {
          jenis,
          tanggal,
          kategori_nama: kategoriNama,
          nominal: rawNominal,
          keterangan: keterangan.trim() || undefined,
          bukti: bukti || undefined,
        });
        showToast('Transaksi kas berhasil diperbarui', 'success');
      } else {
        await kasService.createKas({
          jenis,
          tanggal,
          kategori_nama: kategoriNama,
          nominal: rawNominal,
          keterangan: keterangan.trim() || undefined,
          bukti: bukti || undefined,
        });
        showToast('Transaksi kas baru berhasil ditambahkan', 'success');
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan transaksi kas', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4">
      {/* Backdrop */}
      <div className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity" onClick={onClose} />

      {/* Modal Dialog */}
      <div className="relative w-full max-w-lg bg-white h-full sm:h-auto sm:max-h-[90vh] rounded-none sm:rounded-2xl shadow-2xl flex flex-col z-10 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E2E8F0] bg-slate-50 shrink-0">
          <h2 className="text-lg font-semibold text-[#0F172A]">
            {isEdit ? 'Edit Transaksi Kas' : 'Tambah Transaksi Kas'}
          </h2>
          <button
            onClick={onClose}
            aria-label="Tutup modal"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form id="kasForm" onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Jenis Custom Radio Cards */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">
              Jenis Transaksi <span className="text-red-500">*</span>
            </label>
            <div role="radiogroup" className="grid grid-cols-2 gap-3">
              <button
                type="button"
                role="radio"
                aria-checked={jenis === 'Pemasukan'}
                onClick={() => {
                  if (jenis !== 'Pemasukan') {
                    setJenis('Pemasukan');
                    setKategoriNama('');
                  }
                }}
                className={`p-3.5 rounded-xl border flex items-center justify-center gap-2 transition-all ${
                  jenis === 'Pemasukan'
                    ? 'bg-emerald-50 border-2 border-[#059669] text-[#059669] font-bold'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                <ArrowDownCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <span className="text-xs">Pemasukan (+)</span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={jenis === 'Pengeluaran'}
                onClick={() => {
                  if (jenis !== 'Pengeluaran') {
                    setJenis('Pengeluaran');
                    setKategoriNama('');
                  }
                }}
                className={`p-3.5 rounded-xl border flex items-center justify-center gap-2 transition-all ${
                  jenis === 'Pengeluaran'
                    ? 'bg-red-50 border-2 border-red-600 text-red-600 font-bold'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                <ArrowUpCircle className="w-5 h-5 text-red-600 shrink-0" />
                <span className="text-xs">Pengeluaran (-)</span>
              </button>
            </div>
          </div>

          {/* Row: Tanggal & Kategori */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="tanggalKas" className="block text-xs font-semibold text-slate-700 mb-1">
                Tanggal <span className="text-red-500">*</span>
              </label>
              <input
                id="tanggalKas"
                type="date"
                        disabled
                        title="Tanggal kas otomatis hari ini dan tidak dapat diubah"
                value={tanggal}
                onChange={(e) => setTanggal(e.target.value)}
                className={`w-full px-3 py-2.5 text-sm border rounded-lg outline-none transition-colors ${
                  errors.tanggal
                    ? 'border-red-500 ring-1 ring-red-500'
                    : 'border-slate-300 focus:border-[#059669] focus:ring-1 focus:ring-[#059669]'
                }`}
              />
              {errors.tanggal && <p className="text-xs text-red-500 mt-1">{errors.tanggal}</p>}
            </div>

            <div>
              <label htmlFor="kategoriKas" className="block text-xs font-semibold text-slate-700 mb-1">
                Kategori <span className="text-red-500">*</span>
              </label>
              <select
                id="kategoriKas"
                value={kategoriNama}
                onChange={(e) => {
                  setKategoriNama(e.target.value);
                  if (errors.kategoriNama) {
                    setErrors((prev) => ({ ...prev, kategoriNama: '' }));
                  }
                }}
                className={`w-full px-3 py-2.5 text-sm border rounded-lg outline-none transition-colors bg-white text-slate-700 ${
                  errors.kategoriNama
                    ? 'border-red-500 ring-1 ring-red-500'
                    : 'border-slate-300 focus:border-[#059669] focus:ring-1 focus:ring-[#059669]'
                }`}
              >
                <option value="">-- Pilih Kategori --</option>
                {kategoriOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              {errors.kategoriNama && <p className="text-xs text-red-500 mt-1">{errors.kategoriNama}</p>}
            </div>
          </div>

          {/* Nominal Input */}
          <div>
            <label htmlFor="nominalKas" className="block text-xs font-semibold text-slate-700 mb-1">
              Nominal (Rp) <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                Rp
              </span>
              <input
                id="nominalKas"
                type="text"
                value={displayNominal}
                onChange={handleNominalChange}
                placeholder="0"
                className={`w-full pl-9 pr-3 py-2.5 text-sm border rounded-lg outline-none font-semibold transition-colors ${
                  errors.nominal
                    ? 'border-red-500 ring-1 ring-red-500'
                    : 'border-slate-300 focus:border-[#059669] focus:ring-1 focus:ring-[#059669]'
                }`}
              />
            </div>
            {errors.nominal && <p className="text-xs text-red-500 mt-1">{errors.nominal}</p>}
          </div>

          {/* Bukti transaksi (opsional) */}
          <div>
            <label htmlFor="buktiKas" className="block text-xs font-semibold text-slate-700 mb-1">
              Bukti Transaksi (opsional)
            </label>
            <label
              htmlFor="buktiKas"
              className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-xs font-medium text-slate-600 hover:border-[#059669] hover:text-[#059669]"
            >
              <ImagePlus className="h-4 w-4" />
              {isProcessingBukti ? 'Memproses gambar...' : 'Pilih gambar bukti (JPG/PNG/WebP, maks 5 MB)'}
            </label>
            <input
              id="buktiKas"
              type="file"
              accept="image/*"
              onChange={handleBuktiChange}
              disabled={isSubmitting || isProcessingBukti}
              className="sr-only"
            />
            {bukti && (
              <div className="mt-2 flex items-center gap-3 rounded-lg border border-slate-200 p-2">
                <img
                  src={bukti}
                  alt="Pratinjau bukti transaksi"
                  className="h-12 w-12 rounded-md object-cover"
                />
                <span className="flex-1 text-[11px] text-slate-500">Bukti siap disimpan</span>
                <button
                  type="button"
                  onClick={() => setBukti(undefined)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 hover:underline"
                >
                  <X className="h-3 w-3" /> Hapus
                </button>
              </div>
            )}
          </div>

          {/* Keterangan Textarea */}
          <div>
            <label htmlFor="keteranganKas" className="block text-xs font-semibold text-slate-700 mb-1">
              Keterangan (opsional, maks 200 karakter)
            </label>
            <textarea
              id="keteranganKas"
              rows={3}
              maxLength={200}
              value={keterangan}
              onChange={(e) => setKeterangan(e.target.value)}
              placeholder="Rincian atau catatan transaksi kas"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-[#059669] focus:ring-1 focus:ring-[#059669]"
            />
            <p className="text-[11px] text-slate-400 text-right mt-1">
              {keterangan.length}/200
            </p>
          </div>
        </form>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-[#E2E8F0] bg-slate-50 shrink-0">
          <span className="text-xs text-slate-500">* Wajib diisi</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 text-sm font-semibold transition-colors"
            >
              Batal
            </button>
            <button
              type="submit"
              form="kasForm"
              disabled={isSubmitting || isProcessingBukti}
              className={`px-5 py-2 rounded-lg text-white text-sm font-semibold transition-colors shadow-xs inline-flex items-center gap-2 disabled:opacity-50 ${
                jenis === 'Pengeluaran'
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-[#059669] hover:bg-[#047857]'
              }`}
            >
              {isSubmitting ? 'Menyimpan...' : 'Simpan Transaksi'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default KasFormModal;
