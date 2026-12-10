import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { MasterIuran } from '../../types/pengaturan';
import { IuranTambahanInput } from '../../types/syahriyah';
import { formatRupiah, formatThousand, parseThousand } from '../../lib/formatter';
import { showToast } from './Toast';

interface IuranTambahanFieldsProps {
  items: IuranTambahanInput[];
  options: MasterIuran[];
  onChange: React.Dispatch<React.SetStateAction<IuranTambahanInput[]>>;
}

/**
 * Validasi daftar iuran tambahan dari modal pembayaran sebelum dikirim ke service/API.
 * Mengubah `id` baris UI menjadi `master_id` (id dari master_iuran).
 */
export function siapkanPayloadIuranTambahan(
  items: IuranTambahanInput[]
): { ok: true; payload: IuranTambahanInput[] } | { ok: false; pesan: string } {
  for (const item of items) {
    if (!item.master_id || !item.nama.trim()) {
      return { ok: false, pesan: 'Pilih jenis iuran tambahan terlebih dahulu' };
    }
    if (!Number.isInteger(item.nominal) || item.nominal <= 0) {
      return { ok: false, pesan: `Nominal iuran "${item.nama}" harus lebih dari Rp 0` };
    }
  }
  return {
    ok: true,
    payload: items.map(({ master_id, ...rest }) => ({
      ...rest,
      id: master_id || rest.id,
    })),
  };
}

/**
 * Input daftar iuran tambahan opsional pada modal pembayaran Syahriyah & Kilatan.
 * Pilihan mengacu langsung pada Master Iuran aktif (sumber data menu Iuran).
 */
export const IuranTambahanFields: React.FC<IuranTambahanFieldsProps> = ({
  items,
  options,
  onChange,
}) => {
  const handleAdd = () => {
    if (options.length === 0) {
      showToast('Belum ada master iuran aktif. Tambahkan di Pengaturan → Master Iuran.', 'info');
      return;
    }
    const first = options[0];
    onChange((prev) => [
      ...prev,
      {
        id: 'i_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        master_id: first.id,
        nama: first.nama,
        nominal: first.nominal_default,
      },
    ]);
  };

  const handleSelect = (rowId: string, masterId: string) => {
    const found = options.find((o) => o.id === masterId);
    onChange((prev) =>
      prev.map((item) =>
        item.id === rowId
          ? {
              ...item,
              master_id: found?.id || undefined,
              nama: found?.nama || '',
              nominal: found ? found.nominal_default : 0,
            }
          : item
      )
    );
  };

  const handleNominalChange = (rowId: string, value: string) => {
    const nominal = parseThousand(value);
    onChange((prev) =>
      prev.map((item) => (item.id === rowId ? { ...item, nominal } : item))
    );
  };

  const handleRemove = (rowId: string) => {
    onChange((prev) => prev.filter((item) => item.id !== rowId));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="block text-xs font-bold text-slate-700">
          Iuran Tambahan / Lainnya (Opsional)
        </label>
        <button
          type="button"
          onClick={handleAdd}
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#059669] hover:underline cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Tambah Iuran Lain</span>
        </button>
      </div>

      {items.map((item) => (
        <div key={item.id} className="flex items-center gap-2">
          <select
            value={item.master_id || ''}
            onChange={(e) => handleSelect(item.id, e.target.value)}
            className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg outline-none focus:border-[#059669] bg-white text-slate-800"
          >
            <option value="" disabled>
              -- Pilih Iuran --
            </option>
            {options.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.nama} ({formatRupiah(opt.nominal_default)})
              </option>
            ))}
          </select>
          <div className="w-32 relative">
            <input
              type="text"
              placeholder="Nominal"
              value={formatThousand(item.nominal)}
              onChange={(e) => handleNominalChange(item.id, e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg outline-none font-semibold text-right focus:border-[#059669]"
            />
          </div>
          <button
            type="button"
            onClick={() => handleRemove(item.id)}
            aria-label="Hapus iuran tambahan"
            className="p-1.5 text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
};
