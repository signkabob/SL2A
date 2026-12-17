/**
 * "Bring Your Own Key" storage. The key NEVER leaves the visitor's browser
 * except in requests to api.sign-speak.com itself.
 *
 * Priority:
 *   1. A key the visitor pasted into the settings panel
 *      - sessionStorage by default (cleared when the tab closes)
 *      - localStorage only if they tick "remember on this device"
 *   2. VITE_SIGN_SPEAK_API_KEY from .env.local, for LOCAL DEVELOPMENT ONLY.
 *      Vite inlines VITE_* vars into the public bundle, so never set it in CI.
 *   3. Nothing -> Local-Only MediaPipe Mode.
 */

const STORAGE_KEY = 'sl2a.signSpeakPublicKey';

export type KeySource = 'session' | 'local' | 'env' | 'none';

export function loadApiKey(): { key: string; source: KeySource } {
  try {
    const s = sessionStorage.getItem(STORAGE_KEY);
    if (s) return { key: s, source: 'session' };
    const l = localStorage.getItem(STORAGE_KEY);
    if (l) return { key: l, source: 'local' };
  } catch {
    /* storage disabled (private mode etc.): fall through */
  }
  const env = (import.meta.env.VITE_SIGN_SPEAK_API_KEY as string | undefined)?.trim();
  if (env && env !== 'your_public_key_here') return { key: env, source: 'env' };
  return { key: '', source: 'none' };
}

export function saveApiKey(key: string, remember: boolean): void {
  clearApiKey();
  const k = key.trim();
  if (!k) return;
  try {
    (remember ? localStorage : sessionStorage).setItem(STORAGE_KEY, k);
  } catch {
    /* ignore */
  }
}

export function clearApiKey(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

const MODEL_KEY = 'sl2a.signSpeakModel';
export const loadModel = (fallback: string) => {
  try {
    return localStorage.getItem(MODEL_KEY) || fallback;
  } catch {
    return fallback;
  }
};
export const saveModel = (m: string) => {
  try {
    localStorage.setItem(MODEL_KEY, m);
  } catch {
    /* ignore */
  }
};
