/**
 * SHARED ACCESS: lets visitors use SL2A without their own API keys, through the
 * SL2A proxy (a Cloudflare Worker, see proxy/). The keys stay on the proxy;
 * this page only ever holds a one-recording TICKET.
 *
 *   build-time config   VITE_SHARED_PROXY_URL      the proxy's URL (public, not a secret)
 *                       VITE_TURNSTILE_SITE_KEY    Cloudflare Turnstile site key (public)
 *   per recording       POST /session -> ticket    after an invisible bot check
 *
 * A visitor's own key (Settings, Advanced) always takes priority over shared access.
 */

import type { Provider } from './apiKey';

export const SHARED_PROXY_URL = ((import.meta.env.VITE_SHARED_PROXY_URL as string | undefined) ?? '').trim().replace(/\/+$/, '');
const TURNSTILE_SITE_KEY = ((import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? '').trim();

/** How a provider is reached for one recording. */
export type Auth = { kind: 'own'; key: string } | { kind: 'shared'; proxy: string; ticket: string };

/** Stable identity of an Auth, for effect dependencies and client caches. */
export const authId = (a: Auth | null): string => (!a ? '' : a.kind === 'own' ? `own:${a.key}` : `shared:${a.ticket}`);

export type SharedAvailability = Record<Provider, boolean> & { perHour: number };

/** Which providers the proxy offers (null if there is no proxy or it can't be reached). */
export async function fetchSharedAvailability(): Promise<SharedAvailability | null> {
  if (!SHARED_PROXY_URL) return null;
  try {
    const r = await fetch(`${SHARED_PROXY_URL}/health`);
    if (!r.ok) return null;
    const h = await r.json();
    return { signspeak: !!h.signspeak, fal: !!h.fal, gemini: !!h.gemini, perHour: Number(h.perHour) || 0 };
  } catch {
    return null;
  }
}

/** A bot-check token fetched before it is needed (each works once, for 5 minutes). */
let early: { token: Promise<string>; at: number } | null = null;
const EARLY_MAX_AGE_MS = 240_000;

/** Runs the bot check ahead of time, so that pressing Start doesn't wait for it. */
export function prepareTicket(): void {
  if (!SHARED_PROXY_URL || !TURNSTILE_SITE_KEY || (early && Date.now() - early.at < EARLY_MAX_AGE_MS)) return;
  const mine = { token: turnstileToken(), at: Date.now() };
  mine.token.catch(() => {
    if (early === mine) early = null; // checked again, and any error shown, at Start
  });
  early = mine;
}

async function botCheck(): Promise<string> {
  if (!TURNSTILE_SITE_KEY) return '';
  const e = early;
  early = null;
  if (e && Date.now() - e.at < EARLY_MAX_AGE_MS) {
    try {
      return await e.token;
    } catch {
      /* try again now */
    }
  }
  return turnstileToken();
}

/** A ticket for one recording, or an error message to show. */
export async function requestTicket(): Promise<{ ticket: string } | { error: string }> {
  try {
    const turnstile = await botCheck();
    const r = await fetch(`${SHARED_PROXY_URL}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnstile }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.ticket) return { error: `Shared access: ${body.error ?? `HTTP ${r.status}`}` };
    return { ticket: String(body.ticket) };
  } catch (err) {
    return { error: `Shared access unavailable (${err instanceof Error ? err.message : String(err)})` };
  }
}

// ---- Cloudflare Turnstile (invisible bot check), loaded only when configured ----

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  execute(id: string): void;
  reset(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileReady: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  turnstileReady ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')));
    s.onerror = () => {
      turnstileReady = null;
      reject(new Error('could not load the bot check (challenges.cloudflare.com); an ad-blocker may block it'));
    };
    document.head.appendChild(s);
  });
  return turnstileReady;
}

let widget: { id: string; el: HTMLElement } | null = null;
async function turnstileToken(): Promise<string> {
  const ts = await loadTurnstile();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('bot check timed out')), 30_000);
    const done = (fn: () => void) => {
      window.clearTimeout(timer);
      fn();
    };
    widget?.el.remove();
    const el = document.createElement('div');
    el.className = 'turnstile';
    document.body.appendChild(el);
    // Invisible unless Cloudflare needs the visitor to click a checkbox.
    const id = ts.render(el, {
      sitekey: TURNSTILE_SITE_KEY,
      appearance: 'interaction-only',
      execution: 'render',
      callback: (token: string) => done(() => resolve(token)),
      'error-callback': () => done(() => reject(new Error('bot check failed'))),
    });
    widget = { id, el };
  });
}
