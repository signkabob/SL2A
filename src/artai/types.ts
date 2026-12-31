/** Shared types for the art-AI layer. */

export interface SnapshotSpec {
  size: number;
  square: boolean;
  quality: number;
}

export type EngineId = 'off' | 'fal' | 'gemini' | 'mock';

export type ArtStatus =
  | { kind: 'off' }
  | { kind: 'ready'; note?: string }
  | { kind: 'working' }
  | { kind: 'limited'; note: string }
  | { kind: 'error'; message: string };

export interface ArtCallbacks {
  /** A generated image (https URL or data URI). `realtime` images crossfade fast. */
  /** `tag` is the value passed with the request that produced this image (the app's sentence id). */
  onImage: (url: string, realtime: boolean, tag?: number) => void;
  onStatus: (s: ArtStatus) => void;
}

export interface ArtEngine {
  /** Can take a continuous stream of frames (fal realtime). */
  readonly realtime: boolean;
  /** One-off pictures (not realtime) are painted from the prompt alone, without the painting. */
  readonly paintsFromText?: boolean;
  /** Snapshot format for streamFrame (defaults to ART.snapshotSize at the canvas aspect). */
  readonly streamSnapshot?: SnapshotSpec;
  /** Continuous mode: latest prompt + painting snapshot. Ignored by non-realtime engines. */
  streamFrame(prompt: string, image: string, tag?: number): void;
  /** One image for a newly locked phrase (or "Generate now"). `aspect`: canvas width / height. */
  phrase(prompt: string, image: string, tag?: number, aspect?: number): void;
  /** The final painting at the end of a recording; resolves when it is shown or failed. */
  final(prompt: string, image: string, tag?: number, aspect?: number): Promise<void>;
  close(): void;
}

/** Sliding-window request cap, the cost guard shared by every engine. */
export class RateLimiter {
  private times: number[] = [];
  constructor(public maxPerMinute: number) {}
  /** Records and returns true if one more request is allowed now, leaving `keep` for later. */
  take(keep = 0): boolean {
    const now = performance.now();
    if (this.remaining(now) <= keep) return false;
    this.times.push(now);
    return true;
  }
  /** Room for one request someone asked for by hand: the cap is there for the automatic ones. */
  makeRoom(): void {
    if (this.remaining() <= 0) this.times.shift();
  }
  /** Requests made since `t` (performance.now() ms, at most a minute ago). */
  since(t: number): number {
    return this.times.filter((x) => x >= t).length;
  }
  /** Requests still allowed in the current minute. */
  remaining(now = performance.now()): number {
    this.times = this.times.filter((t) => now - t < 60_000);
    return this.maxPerMinute - this.times.length;
  }
}

export function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { status?: number; message?: string; body?: { detail?: unknown } };
    const detail = e.body?.detail ? ` ${typeof e.body.detail === 'string' ? e.body.detail : JSON.stringify(e.body.detail)}` : '';
    return `${e.status ? `HTTP ${e.status}: ` : ''}${e.message ?? String(err)}${detail}`.slice(0, 300);
  }
  return String(err);
}
