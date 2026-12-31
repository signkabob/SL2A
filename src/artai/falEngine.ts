/**
 * fal.ai engine.
 *
 *  realtime  fal.realtime.connect('fal-ai/flux-2/klein/realtime'): a WebSocket that takes
 *            a snapshot of the PAINTING (never the webcam) plus an edit instruction a few
 *            times a second and returns a re-imagined frame as raw JPEG bytes. Your
 *            strokes steer composition and colour; your signed words steer content.
 *  fallback  if realtime fails, each locked phrase is sent once through the queue API
 *            ('fal-ai/flux/dev/image-to-image', which returns an image URL).
 *
 * The key is used directly from the browser, as the user chose (BYOK). fal advises a
 * server proxy for production; this app has no server, so keep a spending limit on the key.
 */

import { ART } from '../config';
import type { Auth } from '../semantic/shared';
import { errorText, RateLimiter, type ArtCallbacks, type ArtEngine, type SnapshotSpec } from './types';

type FalClient = Awaited<ReturnType<typeof loadFal>>;
async function loadFal(auth: Auth) {
  const { createFalClient } = await import('@fal-ai/client');
  if (auth.kind === 'own') return createFalClient({ credentials: auth.key, suppressLocalCredentialsWarning: true });
  // Shared access: queue requests go through the SL2A proxy (fal's proxy protocol), with the ticket.
  return createFalClient({
    proxyUrl: `${auth.proxy}/fal/proxy`,
    requestMiddleware: async (req) => ({ ...req, headers: { ...(req.headers ?? {}), 'X-SL2A-Ticket': auth.ticket } }),
  });
}

/** Shared access: a short-lived realtime token for the one image app, from the SL2A proxy. */
async function sharedToken(auth: Extract<Auth, { kind: 'shared' }>): Promise<string> {
  const r = await fetch(`${auth.proxy}/fal/token`, { method: 'POST', headers: { 'X-SL2A-Ticket': auth.ticket } });
  const body = await r.json().catch(() => null);
  if (!r.ok || typeof body !== 'string') throw new Error(`shared fal token: ${body?.error ?? `HTTP ${r.status}`}`);
  return body;
}

/** Queue API output: hosted image URLs. */
interface FalImageOutput {
  images?: { url: string }[];
}
/** Realtime output: raw image bytes (decoded from msgpack as Uint8Array). */
interface FalRealtimeOutput {
  images?: { content?: Uint8Array; content_type?: string }[];
}

export class FalEngine implements ArtEngine {
  realtime = true;
  readonly streamSnapshot: SnapshotSpec = ART.fal.realtimeSnapshot;
  private client: FalClient | null = null;
  private ready: Promise<FalClient>;
  private conn: { send(input: unknown): void; close(): void } | null = null;
  private closed = false;
  private inFlight = false;
  /** Tags of realtime frames in flight, oldest first (results arrive in order). */
  private sentTags: (number | undefined)[] = [];
  private sentAt = 0;
  private seed = Math.floor(Math.random() * 1e9);

  constructor(
    private auth: Auth,
    private limiter: RateLimiter,
    private cb: ArtCallbacks,
  ) {
    cb.onStatus({ kind: 'working' });
    this.ready = loadFal(auth);
    this.ready
      .then((client) => {
        if (this.closed) return;
        this.client = client;
        this.connect();
        cb.onStatus({ kind: 'ready', note: 'realtime' });
      })
      .catch((err) => cb.onStatus({ kind: 'error', message: errorText(err) }));
  }

  private connect() {
    if (!this.client) return;
    const auth = this.auth;
    this.conn = this.client.realtime.connect(ART.fal.realtimeEndpoint, {
      throttleInterval: 0,
      // Shared access: a short-lived token from the SL2A proxy (own key: the client mints one itself).
      ...(auth.kind === 'shared' ? { tokenProvider: () => sharedToken(auth), tokenExpirationSeconds: 120 } : {}),
      onResult: (r: FalRealtimeOutput) => {
        this.inFlight = false;
        const img = r.images?.[r.images.length - 1];
        if (!img?.content || this.closed) {
          this.sentTags.shift();
          return;
        }
        const bytes = new Uint8Array(img.content); // copy into a plain ArrayBuffer for Blob
        const url = URL.createObjectURL(new Blob([bytes], { type: img.content_type ?? 'image/jpeg' }));
        this.cb.onImage(url, true, this.sentTags.shift());
      },
      onError: (err) => {
        this.inFlight = false;
        this.sentTags = [];
        console.warn('[fal realtime]', err);
        this.conn?.close();
        this.conn = null;
        this.realtime = false;
        this.cb.onStatus({ kind: 'limited', note: `realtime unavailable (${errorText(err)}); generating once per phrase instead` });
      },
    });
  }

  /** Realtime klein is an edit model: it takes an instruction, not a description. */
  private realtimeInput(prompt: string, image: string) {
    return {
      prompt: `Turn this into ${prompt}`, // prompt starts with "a <style> clearly depicting …"
      image_url: image,
      num_inference_steps: ART.fal.realtimeSteps,
      image_size: 'square',
      seed: this.seed,
    };
  }

  private restInput(prompt: string, image: string) {
    return {
      prompt,
      image_url: image,
      strength: ART.fal.strength,
      num_inference_steps: ART.fal.steps,
      seed: this.seed,
      enable_safety_checker: true,
    };
  }

  streamFrame(prompt: string, image: string, tag?: number): void {
    if (!this.conn || !this.realtime) return;
    const now = performance.now();
    // One frame in flight at a time (with a timeout in case a reply is lost).
    if (this.inFlight && now - this.sentAt < 3000) return;
    if (!this.limiter.take(now)) return;
    this.inFlight = true;
    this.sentAt = now;
    this.sentTags.push(tag);
    if (this.sentTags.length > 8) this.sentTags.shift();
    this.conn.send(this.realtimeInput(prompt, image));
  }

  phrase(prompt: string, image: string, tag?: number): void {
    if (this.realtime) {
      // Realtime: the next streamed frame already carries the new prompt; nudge one now.
      this.inFlight = false;
      this.streamFrame(prompt, image, tag);
      return;
    }
    if (!this.client || !this.limiter.take()) return;
    this.cb.onStatus({ kind: 'working' });
    this.client
      .subscribe(ART.fal.restEndpoint, { input: this.restInput(prompt, image) })
      .then((res) => {
        const url = (res.data as FalImageOutput).images?.[0]?.url;
        if (url && !this.closed) this.cb.onImage(url, false, tag);
        this.cb.onStatus({ kind: 'limited', note: 'one image per phrase' });
      })
      .catch((err) => this.cb.onStatus({ kind: 'error', message: errorText(err) }));
  }

  /** Final painting: one queue request (higher quality than a realtime frame). */
  async final(prompt: string, image: string, tag?: number): Promise<void> {
    this.conn?.close(); // stop realtime frames first
    this.conn = null;
    if (!this.limiter.take()) {
      this.cb.onStatus({ kind: 'limited', note: 'per-minute cap reached; no final painting' });
      return;
    }
    this.cb.onStatus({ kind: 'working' });
    try {
      const client = await this.ready;
      const res = await client.subscribe(ART.fal.restEndpoint, { input: this.restInput(prompt, image) });
      const url = (res.data as FalImageOutput).images?.[0]?.url;
      if (url) this.cb.onImage(url, false, tag);
      this.cb.onStatus({ kind: 'ready', note: 'final painting' });
    } catch (err) {
      this.cb.onStatus({ kind: 'error', message: errorText(err) });
    }
  }

  close(): void {
    this.closed = true;
    this.conn?.close();
    this.conn = null;
  }
}
