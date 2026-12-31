/**
 * fal.ai engine.
 *
 *  realtime  fal.realtime.connect('fal-ai/flux-2/klein/realtime'): a WebSocket that takes
 *            a snapshot of the PAINTING (never the webcam) plus an edit instruction a few
 *            times a second and returns a re-imagined frame as raw JPEG bytes. Your
 *            strokes steer composition and colour; your signed words steer content.
 *            The connection opens when a recording starts, with one small warm-up request,
 *            so the first signed words don't wait for it. One frame is on its way at a
 *            time; meanwhile only the newest waiting request is kept.
 *  final     the end-of-recording painting is made from the words alone through the queue
 *            API ('fal-ai/flux-2', text to image, returns an image URL). If realtime fails,
 *            each locked phrase gets one picture the same way.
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

/** Requests of the per-minute cap left alone by everything but the final painting. */
const KEEP_FOR_FINAL = 1;

/** White paper in the realtime input format, for the warm-up request. */
function blankImage(): string {
  const c = document.createElement('canvas');
  c.width = c.height = ART.fal.realtimeSnapshot.size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.5);
}

export class FalEngine implements ArtEngine {
  realtime = true;
  readonly paintsFromText = true;
  readonly streamSnapshot: SnapshotSpec = ART.fal.realtimeSnapshot;
  private client: FalClient | null = null;
  private ready: Promise<FalClient>;
  private conn: { send(input: unknown): void; close(): void } | null = null;
  private closed = false;
  /** The realtime frame on its way ('warm-up' for the first one, which is never shown). */
  private inFlight: { tag?: number; warmUp?: boolean } | null = null;
  /** Newest request waiting for the frame on its way, or for the connection. */
  private pending: { prompt: string; image: string; tag?: number } | null = null;
  private lostTimer = 0;
  /** Canvas width / height, for pictures made without realtime. */
  private aspect = 1;
  private seed = Math.floor(Math.random() * 1e9);

  constructor(
    private auth: Auth,
    private limiter: RateLimiter,
    private cb: ArtCallbacks,
    /** "Paint again": only a final painting is wanted, so no realtime connection is opened. */
    finalOnly = false,
  ) {
    cb.onStatus({ kind: 'working' });
    this.ready = loadFal(auth);
    this.ready
      .then((client) => {
        if (this.closed) return;
        this.client = client;
        if (finalOnly) return;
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
        const sent = this.inFlight;
        this.settle();
        const img = r.images?.[r.images.length - 1];
        if (!img?.content || this.closed || sent?.warmUp) return;
        const bytes = new Uint8Array(img.content); // copy into a plain ArrayBuffer for Blob
        const url = URL.createObjectURL(new Blob([bytes], { type: img.content_type ?? 'image/jpeg' }));
        this.cb.onImage(url, true, sent?.tag);
      },
      onError: (err) => {
        if (this.closed || !this.conn) return; // hung up already (recording over)
        console.warn('[fal realtime]', err);
        this.conn?.close();
        this.conn = null;
        this.realtime = false;
        this.cb.onStatus({ kind: 'limited', note: `realtime unavailable (${errorText(err)}); generating once per phrase instead` });
        const next = this.pending;
        this.settle(false);
        if (next) this.phrase(next.prompt, next.image, next.tag);
      },
    });
    // (Not with a very low per-minute cap: a picture nobody sees would use up too much of it.)
    if (this.limiter.maxPerMinute >= 10) this.transmit({ prompt: 'a blank sheet of paper (warm-up)', image: blankImage() }, true);
  }

  /** The frame on its way has arrived (or is lost): send the newest waiting request. */
  private settle(sendNext = true) {
    window.clearTimeout(this.lostTimer);
    this.inFlight = null;
    const next = this.pending;
    this.pending = null;
    if (sendNext && next && !this.closed) this.streamFrame(next.prompt, next.image, next.tag);
  }

  private transmit(req: { prompt: string; image: string; tag?: number }, warmUp = false) {
    if (!this.conn || !this.limiter.take(KEEP_FOR_FINAL)) return;
    this.inFlight = { tag: req.tag, warmUp };
    // In case a reply is lost. The first one also covers connecting and the model's start.
    this.lostTimer = window.setTimeout(() => this.settle(), warmUp ? 10_000 : 3000);
    this.conn.send(this.realtimeInput(req.prompt, req.image));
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

  /** Text to image, about one megapixel in the shape of the canvas (each side 512 to 2048 px, as fal asks). */
  private restInput(prompt: string, aspect: number) {
    const a = Math.min(3, Math.max(1 / 3, aspect));
    const side = (px: number) => 16 * Math.round(px / 16);
    return {
      prompt,
      image_size: { width: side(Math.sqrt(ART.fal.restPixels * a)), height: side(Math.sqrt(ART.fal.restPixels / a)) },
      num_inference_steps: ART.fal.restSteps,
      seed: this.seed,
      enable_safety_checker: true,
      output_format: 'jpeg' as const,
    };
  }

  streamFrame(prompt: string, image: string, tag?: number): void {
    if (!this.realtime || this.closed) return;
    // Still connecting, or a frame is on its way: this one goes next, unless a newer one replaces it.
    if (!this.conn || this.inFlight) this.pending = { prompt, image, tag };
    else this.transmit({ prompt, image, tag });
  }

  phrase(prompt: string, image: string, tag?: number, aspect = this.aspect): void {
    this.aspect = aspect;
    if (this.realtime) {
      this.streamFrame(prompt, image, tag);
      return;
    }
    if (!this.client || !this.limiter.take(KEEP_FOR_FINAL)) return;
    this.cb.onStatus({ kind: 'working' });
    this.client
      .subscribe(ART.fal.restEndpoint, { input: this.restInput(prompt, aspect) })
      .then((res) => {
        const url = (res.data as FalImageOutput).images?.[0]?.url;
        if (url && !this.closed) this.cb.onImage(url, false, tag);
        this.cb.onStatus({ kind: 'limited', note: 'one image per phrase' });
      })
      .catch((err) => this.cb.onStatus({ kind: 'error', message: errorText(err) }));
  }

  /** Final painting: one queue request (higher quality than a realtime frame). */
  async final(prompt: string, _image: string, tag?: number, aspect = 1): Promise<void> {
    this.disconnect(); // stop realtime frames first
    if (!this.limiter.take()) {
      this.cb.onStatus({ kind: 'limited', note: 'per-minute cap reached; no final painting' });
      return;
    }
    this.cb.onStatus({ kind: 'working' });
    try {
      const client = await this.ready;
      const res = await client.subscribe(ART.fal.restEndpoint, { input: this.restInput(prompt, aspect) });
      const url = (res.data as FalImageOutput).images?.[0]?.url;
      if (url) this.cb.onImage(url, false, tag);
      this.cb.onStatus({ kind: 'ready', note: 'final painting' });
    } catch (err) {
      this.cb.onStatus({ kind: 'error', message: errorText(err) });
    }
  }

  close(): void {
    this.closed = true;
    this.disconnect();
  }

  private disconnect() {
    window.clearTimeout(this.lostTimer);
    this.pending = null;
    this.inFlight = null;
    this.conn?.close();
    this.conn = null;
  }
}
