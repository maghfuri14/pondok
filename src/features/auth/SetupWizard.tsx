import React, { useEffect, useState } from 'react';
import {
  Building2,
  Wallet,
  ClipboardCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import { InputField } from '../../components/ui/InputField';
import { Button } from '../../components/ui/Button';
import { ErrorAlert } from '../../components/ui/ErrorAlert';
import { showToast } from '../../components/ui/Toast';
import { pengaturanService } from '../../lib/pengaturanService';
import { setupWizardService } from '../../lib/setupWizardService';
import { ProfilPondok, TarifDefault } from '../../types/pengaturan';

interface SetupWizardProps {
  isOpen: boolean;
  onSelesai: () => void;
}

const LANGKAH = [
  { label: 'Profil Pondok', icon: Building2 },
  { label: 'Tarif Awal', icon: Wallet },
  { label: 'Selesai', icon: ClipboardCheck },
];

export const SetupWizard: React.FC<SetupWizardProps> = ({ isOpen, onSelesai }) => {
  const [langkah, setLangkah] = useState(1);
  const [profil, setProfil] = useState<ProfilPondok | null>(null);
  const [tarif, setTarif] = useState<TarifDefault | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoading(true);
    Promise.all([
      pengaturanService.getProfil(),
      pengaturanService.getTarif(),
      setupWizardService.get(),
    ])
      .then(([p, t, status]) => {
        if (!active) return;
        setProfil(p);
        setTarif(t);
        setLangkah(Math.min(3, Math.max(1, status.langkah || 1)));
      })
      .catch(() => {
        if (!active) return;
        setProfil({
          nama_pondok: '', alamat: '', pengasuh: '', ketua: '', sekretaris: '',
          bendahara: '', kontak: '', email: '', logo: '',
        });
        setTarif({
          syahriyah_mukim: 0, syahriyah_nduduk: 0, syahriyah_kilatan: 0,
          event_kilatan: 0, periode_mulai: `${new Date().getFullYear()}-01`,
        });
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isOpen]);

  if (!isOpen) return null;

  const updateProfil = (field: keyof ProfilPondok, value: string) =>
    setProfil((prev) => (prev ? { ...prev, [field]: value } : prev));

  const updateTarif = (field: keyof TarifDefault, value: string | number) =>
    setTarif((prev) => (prev ? { ...prev, [field]: value } : prev));

  const validasi = (): string => {
    if (langkah === 1) {
      if (!profil?.nama_pondok?.trim()) return 'Nama pondok wajib diisi';
      if (!profil?.alamat?.trim()) return 'Alamat pondok wajib diisi';
      return '';
    }
    if (langkah === 2) {
      if (!(Number(tarif?.syahriyah_mukim) > 0)) return 'Tarif syahriyah Mukim harus lebih dari 0';
      if (!(Number(tarif?.syahriyah_nduduk) > 0)) return 'Tarif syahriyah Nduduk harus lebih dari 0';
      if (!(Number(tarif?.event_kilatan) > 0)) return 'Tarif event kilatan harus lebih dari 0';
      if (!/^\d{4}-\d{2}$/.test(tarif?.periode_mulai || '')) return 'Periode mulai harus berformat YYYY-MM';
      return '';
    }
    return '';
  };

  const lanjut = async () => {
    const pesan = validasi();
    if (pesan) { setError(pesan); return; }
    setError('');
    setSaving(true);
    try {
      if (langkah === 1 && profil) {
        await pengaturanService.saveProfil(profil);
        await setupWizardService.simpan({ langkah: 2 });
        setLangkah(2);
      } else if (langkah === 2 && tarif) {
        await pengaturanService.saveTarif({
          ...tarif,
          syahriyah_mukim: Number(tarif.syahriyah_mukim),
          syahriyah_nduduk: Number(tarif.syahriyah_nduduk),
          syahriyah_kilatan: 0,
          event_kilatan: Number(tarif.event_kilatan),
        });
        await setupWizardService.simpan({ langkah: 3 });
        setLangkah(3);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan');
    } finally {
      setSaving(false);
    }
  };

  const selesaikan = async () => {
    setSaving(true);
    try {
      await setupWizardService.tandaiSelesai();
      showToast('Setup awal selesai. Selamat menggunakan aplikasi!', 'success');
      onSelesai();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyelesaikan setup');
    } finally {
      setSaving(false);
    }
  };

  const lewati = () => {
    setupWizardService.tundaSession();
    onSelesai();
  };

  return (
    <div
      className="fixed inset-0 z-[9997] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Panduan setup awal"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white shadow-2xl border border-slate-200">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5 bg-slate-50">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-700">
              Setup Awal
            </p>
            <h2 className="text-xl font-bold text-[#0F172A] mt-0.5">
              Siapkan aplikasi untuk pertama kali
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Hanya perlu beberapa menit. Anda bisa mengubahnya nanti di menu Pengaturan.
            </p>
          </div>
          <button
            type="button"
            onClick={lewati}
            aria-label="Lewati setup"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step indicator */}
        <div className="flex items-center gap-2 px-6 pt-5">
          {LANGKAH.map((item, idx) => {
            const nomor = idx + 1;
            const aktif = nomor === langkah;
            const selesai = nomor < langkah;
            const Icon = item.icon;
            return (
              <React.Fragment key={item.label}>
                <div className="flex flex-1 items-center gap-2">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                      selesai
                        ? 'border-emerald-500 bg-emerald-500 text-white'
                        : aktif
                          ? 'border-emerald-600 bg-white text-emerald-700 ring-2 ring-emerald-100'
                          : 'border-slate-200 bg-white text-slate-400'
                    }`}
                  >
                    {selesai ? <Check className="w-4 h-4" /> : <Icon className="w-4 h-4" />}
                  </div>
                  <span className={`hidden text-xs font-semibold sm:block ${aktif ? 'text-slate-800' : 'text-slate-400'}`}>
                    {item.label}
                  </span>
                  {idx < LANGKAH.length - 1 && <div className="h-px flex-1 bg-slate-200" />}
                </div>
              </React.Fragment>
            );
          })}
        </div>

        {/* Konten */}
        <div className="px-6 py-6">
          {loading || !profil || !tarif ? (
            <div className="py-10 text-center text-sm text-slate-500">Memuat pengaturan...</div>
          ) : langkah === 1 ? (
            <div className="space-y-4">
              <InputField id="wizard-nama" label="Nama Pondok" value={profil.nama_pondok || ''} onChange={(e) => updateProfil('nama_pondok', e.target.value)} icon="user" required />
              <InputField id="wizard-alamat" label="Alamat" value={profil.alamat || ''} onChange={(e) => updateProfil('alamat', e.target.value)} required />
              <div className="grid gap-4 sm:grid-cols-2">
                <InputField id="wizard-pengasuh" label="Pengasuh" value={profil.pengasuh || ''} onChange={(e) => updateProfil('pengasuh', e.target.value)} />
                <InputField id="wizard-kontak" label="Kontak" value={profil.kontak || ''} onChange={(e) => updateProfil('kontak', e.target.value)} />
              </div>
              <InputField id="wizard-email" label="Email" type="email" value={profil.email || ''} onChange={(e) => updateProfil('email', e.target.value)} />
            </div>
          ) : langkah === 2 ? (
            <div className="space-y-4">
              <p className="text-xs text-slate-500">
                Tarif ini dipakai untuk tagihan bulan dan event. Bila ada perubahan tarif di kemudian hari,
                gunakan menu Arsip Tarif agar riwayat tetap terjaga.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <InputField id="wizard-tarif-mukim" label="Syahriyah Mukim (Rp)" type="number" value={String(tarif.syahriyah_mukim ?? '')} onChange={(e) => updateTarif('syahriyah_mukim', e.target.value)} required />
                <InputField id="wizard-tarif-nduduk" label="Syahriyah Nduduk (Rp)" type="number" value={String(tarif.syahriyah_nduduk ?? '')} onChange={(e) => updateTarif('syahriyah_nduduk', e.target.value)} required />
                <InputField id="wizard-tarif-event" label="Event Kilatan (Rp)" type="number" value={String(tarif.event_kilatan ?? '')} onChange={(e) => updateTarif('event_kilatan', e.target.value)} required />
                <InputField id="wizard-periode" label="Mulai Berlaku (YYYY-MM)" value={tarif.periode_mulai || ''} onChange={(e) => updateTarif('periode_mulai', e.target.value)} required />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <p className="text-sm font-semibold text-emerald-800">Aplikasi siap digunakan 🎉</p>
                <p className="mt-1 text-xs text-emerald-700">
                  Akun Super Admin, profil pondok, dan tarif awal sudah tersimpan.
                </p>
              </div>
              <ul className="space-y-2 text-sm text-slate-600">
                {[
                  'Akun Super Admin sudah dibuat',
                  'Profil & kop pondok bisa dilengkapi di Pengaturan',
                  'Tarif awal sudah aktif; perubahan berikutnya masuk Arsip Tarif',
                  'Tambahkan santri melalui menu Data Santri atau Import Excel',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="mt-0.5 w-4 h-4 shrink-0 text-emerald-600" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <ErrorAlert message={error} visible={Boolean(error)} />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={lewati}
            className="text-xs font-medium text-slate-500 hover:text-slate-700"
          >
            Lewati untuk sekarang
          </button>
          <div className="flex items-center gap-2">
            {langkah > 1 && (
              <Button variant="secondary" onClick={() => { setError(''); setLangkah(langkah - 1); }} disabled={saving}>
                <ChevronLeft className="w-4 h-4" /> Kembali
              </Button>
            )}
            {langkah < 3 ? (
              <Button onClick={lanjut} isLoading={saving}>
                Lanjut <ChevronRight className="w-4 h-4" />
              </Button>
            ) : (
              <Button onClick={selesaikan} isLoading={saving}>
                Selesaikan <Check className="w-4 h-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SetupWizard;
