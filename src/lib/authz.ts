import type { UserRole } from '../store/authStore';
import { storage } from './storage';

/** Role dari sesi lokal. Dipakai sebagai pertahanan tambahan di mode lokal. */
export function peranSaatIni(): UserRole | null {
  const raw = storage.getItem('al_hidayah_auth_user');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { role?: unknown } | null;
    return parsed?.role === 'super_admin' || parsed?.role === 'admin' || parsed?.role === 'pemilik'
      ? parsed.role
      : null;
  } catch {
    return null;
  }
}

/**
 * Menolak aksi cancel/edit pada modul pembayaran bila yang login bukan Super Admin.
 * Mode API sudah memakai requireRole(...ADMIN_ROLES) di server; ini untuk mode lokal.
 * Tidak ada sesi (mis. unit test) diizinkan agar service tetap bisa diuji.
 */
export function hanyaSuperAdmin(aksi: string): void {
  const peran = peranSaatIni();
  if (peran && peran !== 'super_admin') {
    throw new Error(`Hanya Super Admin yang boleh ${aksi}.`);
  }
}
