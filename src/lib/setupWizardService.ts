import { apiRequest, isApiMode } from './apiClient';
import { storage } from './storage';
import { SEED_DEMO_DATA } from './core';

/** Status wizard yang disimpan di pengaturan (API) atau storage (mode lokal). */
export interface SetupWizardState {
  selesai?: boolean;
  langkah?: number;
  selesai_pada?: string;
}

const KEY_API = 'setup_wizard';
const KEY_LOKAL = 'al_hidayah_setup_wizard';

// "Lewati" hanya berlaku untuk sesi ini; setelah refresh wizard muncul lagi.
let ditundaSession = false;

function parseNilai(nilai: unknown): SetupWizardState {
  if (!nilai) return {};
  if (typeof nilai === 'string') {
    try {
      return JSON.parse(nilai) as SetupWizardState;
    } catch {
      return {};
    }
  }
  return nilai as SetupWizardState;
}

export const setupWizardService = {
  async get(): Promise<SetupWizardState> {
    if (isApiMode()) {
      try {
        const res = await apiRequest<{ data?: { nilai?: unknown } | null }>(
          `/api/master/pengaturan?kunci=${KEY_API}`
        );
        return parseNilai(res.data?.nilai);
      } catch {
        return {};
      }
    }
    try {
      return parseNilai(storage.getItem(KEY_LOKAL));
    } catch {
      return {};
    }
  },

  async simpan(state: SetupWizardState): Promise<void> {
    if (isApiMode()) {
      await apiRequest(`/api/master/pengaturan/${KEY_API}`, {
        method: 'PUT',
        body: JSON.stringify({ nilai: state }),
      });
      return;
    }
    storage.setItem(KEY_LOKAL, JSON.stringify(state));
  },

  async perluWizard(): Promise<boolean> {
    // Mode dev memakai 3 akun demo dengan data contoh — wizard tidak perlu muncul.
    if (!isApiMode() && SEED_DEMO_DATA) return false;
    if (ditundaSession) return false;
    const state = await this.get();
    return state.selesai !== true;
  },

  tundaSession(): void {
    ditundaSession = true;
  },

  async tandaiSelesai(): Promise<void> {
    await this.simpan({ selesai: true, selesai_pada: new Date().toISOString() });
    ditundaSession = false;
  },
};
