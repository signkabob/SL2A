/**
 * fal.ai engine.
 *
 *  realtime  fal.realtime.connect(<LCM image-to-image app>): a WebSocket that takes a
 *            snapshot of the PAINTING (never the webcam) plus the prompt a few times a
 *            second and returns a re-imagined frame within a few hundred ms. Your
 *            strokes steer composition and colour; your signed words steer content.
 *  fallback  if realtime fails (blocked socket, unsupported app), each locked phrase
 *            is sent once through the queue API instead.
 *
 * The key is used directly from the browser, as the user chose (BYOK). fal advises a
 * server proxy for production; this app has no server, so keep a spending limit on the key.
 */

import { ART } from '../config';
import { errorText, RateLimiter, type ArtCallbacks, type ArtEngine } from './types';

type FalClient = Awaited<ReturnType<typeof loadFal>>;
async function loadFal(key: string) {
  const { createFalClient } = await import('@fal-ai/client');
  return createFalClient({ credentials: key, suppressLocalCredentialsWarning: true });
}

interface FalImageOutput {
  images?: { url: string }[];
}

export class FalEngine implements ArtEngine {
  realtime = true;
  private client: FalClient | null = null;
  private conn: { send(input: unknown): void; close(): void } | null = null;
  private closed = false;
  private inFlight = false;
  private sentAt = 0;
  private seed = Math.floor(Math.random() * 1e9);

  constructor(
    key: string,
    private limiter: RateLimiter,
    private cb: ArtCallbacks,
  ) {
    cb.onStatus({ kind: 'working' });
    loadFal(key)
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
    this.conn = this.client.realtime.connect(ART.fal.realtimeEndpoint, {
      throttleInterval: 0,
      onResult: (r: FalImageOutput) => {
        this.inFlight = false;
        const url = r.images?.[0]?.url;
        if (url) this.cb.onImage(url, true);
      },
      onError: (err) => {
        this.inFlight = false;
        console.warn('[fal realtime]', err);
        this.conn?.close();
        this.conn = null;
        this.realtime = false;
        this.cb.onStatus({ kind: 'limited', note: `realtime unavailable (${errorText(err)}); generating once per phrase instead` });
      },
    });
  }

  private input(prompt: string, image: string) {
    return {
      prompt,
      image_url: image,
      strength: ART.fal.strength,
      num_inference_steps: ART.fal.steps,
      seed: this.seed,
      sync_mode: true,
      enable_safety_checks: true,
    };
  }

  streamFrame(prompt: string, image: string): void {
    if (!this.conn || !this.realtime) return;
    const now = performance.now();
    // One frame in flight at a time (with a timeout in case a reply is lost).
    if (this.inFlight && now - this.sentAt < 3000) return;
    if (!this.limiter.take(now)) return;
    this.inFlight = true;
    this.sentAt = now;
    this.conn.send(this.input(prompt, image));
  }

  phrase(prompt: string, image: string): void {
    if (this.realtime) {
      // Realtime: the next streamed frame already carries the new prompt; nudge one now.
      this.inFlight = false;
      this.streamFrame(prompt, image);
      return;
    }
    if (!this.client || !this.limiter.take()) return;
    this.cb.onStatus({ kind: 'working' });
    this.client
      .subscribe(ART.fal.restEndpoint, { input: this.input(prompt, image) })
      .then((res) => {
        const url = (res.data as FalImageOutput).images?.[0]?.url;
        if (url && !this.closed) this.cb.onImage(url, false);
        this.cb.onStatus({ kind: 'limited', note: 'one image per phrase' });
      })
      .catch((err) => this.cb.onStatus({ kind: 'error', message: errorText(err) }));
  }

  close(): void {
    this.closed = true;
    this.conn?.close();
    this.conn = null;
  }
}
