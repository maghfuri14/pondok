import React, { useState } from 'react';
import { ChevronDown, History, Clock } from 'lucide-react';
import { ActivityLogEntry, ActivityAksi } from '../../lib/activityLogService';
import { formatTanggalTable } from '../../lib/formatter';
import { StatusPill, StatusTone } from './StatusPill';

const toneAksi: Record<ActivityAksi, StatusTone> = {
  Tambah: 'success',
  Ubah: 'info',
  Hapus: 'danger',
  Impor: 'info',
  Pembayaran: 'success',
  Pembatalan: 'danger',
  Restore: 'warning',
  Login: 'neutral',
};

export interface ActivityHistoryProps {
  title: string;
  entries: ActivityLogEntry[];
  loading?: boolean;
  emptyText?: string;
  defaultOpen?: boolean;
}

/** Panel riwayat aktivitas yang bisa dibuka-tutup, dipakai lintas modul. */
export const ActivityHistory: React.FC<ActivityHistoryProps> = ({
  title,
  entries,
  loading = false,
  emptyText = 'Belum ada riwayat.',
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-xl shadow-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
          <History className="w-4 h-4 text-[#059669]" />
          {title}
          <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-[10px] font-bold text-slate-600">
            {entries.length}
          </span>
        </span>
        <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="border-t border-slate-100">
          {loading ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">Memuat riwayat...</div>
          ) : entries.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400">{emptyText}</div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {entries.map((entry) => (
                <li key={entry.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-500 font-mono">
                    <Clock className="w-3 h-3 text-slate-400" />
                    {formatTanggalTable(entry.waktu)}{' '}
                    {new Date(entry.waktu).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-slate-700 break-words">{entry.deskripsi}</p>
                    {entry.user && (
                      <p className="text-[10px] text-slate-400 mt-0.5">Oleh: {entry.user}</p>
                    )}
                  </div>
                  <StatusPill tone={toneAksi[entry.aksi] || 'neutral'} size="xs">
                    {entry.aksi}
                  </StatusPill>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};

export default ActivityHistory;
