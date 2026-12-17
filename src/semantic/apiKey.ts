/**
 * "Bring Your Own Key" storage, one slot per provider. Keys NEVER leave the
 * visitor's browser except in requests to that provider's own API.
 *
 * Priority per provider:
 *   1. A key pasted into the settings panel
 *      - sessionStorage by default (cleared when the tab closes)
 *      - localStorage only if "remember on this device" is ticked
 *   2. A VITE_* env var from .env.local, for LOCAL DEVELOPMENT ONLY
 *      (Vite inlines VITE_* into the public bundle; never set these in CI).
 *   3. Nothing -> that feature stays off.
 */

export type Provider = 'signspeak' | 'fal' | 'gemini';
export type KeySource = 'session' | 'local' | 'env' | 'none';

const STORAGE: Record<Provider, string> = {
  signspeak: 'sl2a.signSpeakPublicKey',
  fal: 'sl2a.falKey',
  gemini: 'sl2a.geminiKey',
};

const ENV: Record<Provider, string | undefined> = {
  signspeak: import.meta.env.VITE_SIGN_SPEAK_API_KEY as string | undefined,
  fal: import.meta.env.VITE_FAL_KEY as string | undefined,
  gemini: import.meta.env.VITE_GEMINI_API_KEY as string | undefined,
};

export function loadKey(p: Provider): { key: string; source: KeySource } {
  try {
    const s = sessionStorage.getItem(STORAGE[p]);
    if (s) return { key: s, source: 'session' };
    const l = localStorage.getItem(STORAGE[p]);
    if (l) return { key: l, source: 'local' };
  } catch {
    /* storage disabled: fall through */
  }
  const env = ENV[p]?.trim();
  if (env && !env.startsWith('your_')) return { key: env, source: 'env' };
  return { key: '', source: 'none' };
}

export function saveKey(p: Provider, key: string, remember: boolean): void {
  clearKey(p);
  const k = key.trim();
  if (!k) return;
  try {
    (remember ? localStorage : sessionStorage).setItem(STORAGE[p], k);
  } catch {
    /* ignore */
  }
}

export function clearKey(p: Provider): void {
  try {
    sessionStorage.removeItem(STORAGE[p]);
    localStorage.removeItem(STORAGE[p]);
  } catch {
    /* ignore */
  }
}

/** Small persisted preferences (model ids, engine choice…). */
export function loadPref<T extends string>(name: string, fallback: T): T {
  try {
    return (localStorage.getItem(`sl2a.pref.${name}`) as T) || fallback;
  } catch {
    return fallback;
  }
}
export function savePref(name: string, value: string): void {
  try {
    localStorage.setItem(`sl2a.pref.${name}`, value);
  } catch {
    /* ignore */
  }
}

/** Describes a Sign-Speak key by its documented prefix. */
export function signSpeakKeyKind(key: string): 'publishable' | 'secret' | 'admin' | 'legacy' {
  if (key.startsWith('s8k_pk_')) return 'publishable';
  if (key.startsWith('s8k_sk_')) return 'secret';
  if (key.startsWith('s8k_admin_')) return 'admin';
  return 'legacy';
}
