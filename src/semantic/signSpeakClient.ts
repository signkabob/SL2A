/**
 * Minimal Sign-Speak sign-recognition client (no SDK dependency, so every byte
 * on the wire is visible here). Protocol mirrors the official
 * @sign-speak/react-sdk (see README for references):
 *
 *  STREAMING (preferred, low latency)
 *    1. open  wss://api.sign-speak.com/stream-recognize-sign
 *    2. send  one JSON text frame of config:
 *               { api_key, model, single_recognition_mode: false,
 *                 slr_continuous: true, slice_length }
 *    3. send  binary WebM slices from a MediaRecorder every `slice_length` ms
 *    4. recv  JSON RecognitionResult frames (or the string "OUT_OF_QUOTA")
 *    5. send  "DONE" to finish
 *
 *  REST FALLBACK (if the socket cannot be used)
 *    POST https://api.sign-speak.com/recognize-sign
 *         headers: Content-Type: application/json, X-api-key: <key>
 *         body:    { payload: <base64 video>, model, request_class: "BLOCKING",
 *                    single_recognition_mode: false }
 *    A 202 response returns { batch_id }; poll GET /recognize-sign/<batch_id>.
 *
 * The client emits results to a callback and NOTHING ELSE. It never renders text.
 */

import { SIGN_SPEAK } from '../config';

export interface RecognitionPrediction {
  feedback_id?: string;
  timestamp_start_sec: number | null;
  timestamp_end_sec: number | null;
  /** true once the recogniser has locked this segment ("final"). */
  finished: boolean;
  prediction: string;
  confidence: number;
}
export interface RecognitionResult {
  feedback_id?: string;
  prediction: RecognitionPrediction[];
}

export type SemanticStatus =
  | { kind: 'off' }
  | { kind: 'connecting' }
  | { kind: 'streaming' }
  | { kind: 'rest' }
  | { kind: 'error'; message: string };

export interface SignSpeakOptions {
  apiKey: string;
  model: string;
  stream: MediaStream;
  onResult: (r: RecognitionResult) => void;
  onStatus: (s: SemanticStatus) => void;
}

function pickMimeType(): string | undefined {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  return candidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

export class SignSpeakClient {
  private socket: WebSocket | null = null;
  private recorder: MediaRecorder | null = null;
  private stopped = false;
  private gotMessage = false;
  private restTimer: number | null = null;
  private restBusy = false;
  private videoOnly: MediaStream;

  constructor(private opts: SignSpeakOptions) {
    // Send video only; never upload microphone audio.
    this.videoOnly = new MediaStream(opts.stream.getVideoTracks());
  }

  start(): void {
    if (typeof MediaRecorder === 'undefined') {
      this.opts.onStatus({ kind: 'error', message: 'MediaRecorder unsupported in this browser' });
      return;
    }
    this.startStreaming();
  }

  stop(): void {
    this.stopped = true;
    if (this.restTimer !== null) window.clearTimeout(this.restTimer);
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      /* ignore */
    }
    this.recorder = null;
    if (this.socket) {
      try {
        if (this.socket.readyState === WebSocket.OPEN) this.socket.send('DONE');
        this.socket.close();
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
    this.opts.onStatus({ kind: 'off' });
  }

  // ---- WebSocket streaming --------------------------------------------------

  private startStreaming(): void {
    this.opts.onStatus({ kind: 'connecting' });
    let opened = false;
    const ws = new WebSocket(SIGN_SPEAK.wsUrl);
    ws.binaryType = 'arraybuffer';
    this.socket = ws;

    ws.onopen = () => {
      opened = true;
      ws.send(
        JSON.stringify({
          api_key: this.opts.apiKey,
          model: this.opts.model,
          single_recognition_mode: false,
          slr_continuous: true,
          slice_length: SIGN_SPEAK.sliceLengthMs,
        }),
      );
      this.opts.onStatus({ kind: 'streaming' });
      const mimeType = pickMimeType();
      const rec = new MediaRecorder(this.videoOnly, { mimeType, videoBitsPerSecond: 1_000_000 });
      rec.ondataavailable = async (e) => {
        if (e.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(await e.data.arrayBuffer());
      };
      rec.start(SIGN_SPEAK.sliceLengthMs);
      this.recorder = rec;
    };

    ws.onmessage = (ev) => {
      this.gotMessage = true;
      if (typeof ev.data !== 'string') return;
      let data: unknown;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return; // non-JSON control text
      }
      if (data === 'OUT_OF_QUOTA') {
        this.opts.onStatus({ kind: 'error', message: 'Sign-Speak quota exceeded' });
        this.stop();
        return;
      }
      if (data && typeof data === 'object' && Array.isArray((data as RecognitionResult).prediction)) {
        this.opts.onResult(data as RecognitionResult);
      }
    };

    ws.onclose = (ev) => {
      if (this.stopped) return;
      try {
        if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
      } catch {
        /* ignore */
      }
      this.recorder = null;
      this.socket = null;
      // Auth failures typically close early with a policy code (1008) or 4xxx.
      if (ev.code === 1008 || (ev.code >= 4000 && ev.code < 4100)) {
        this.opts.onStatus({ kind: 'error', message: `Key rejected (code ${ev.code})` });
        return;
      }
      // Could not stream (blocked, network, protocol): fall back to REST clips.
      if (!opened || !this.gotMessage) {
        console.info('[sign-speak] websocket unavailable, using REST fallback', ev.code, ev.reason);
        this.startRest();
      } else {
        // We were streaming fine: reconnect after a pause.
        window.setTimeout(() => !this.stopped && this.startStreaming(), 2000);
      }
    };
    ws.onerror = () => {
      /* onclose follows and decides what to do */
    };
  }

  // ---- REST fallback -------------------------------------------------------

  private startRest(): void {
    if (this.stopped) return;
    this.opts.onStatus({ kind: 'rest' });
    this.recordClipLoop();
  }

  /** Record a self-contained clip, send it, repeat. At most one request in flight. */
  private recordClipLoop(): void {
    if (this.stopped) return;
    const chunks: Blob[] = [];
    const mimeType = pickMimeType();
    const rec = new MediaRecorder(this.videoOnly, { mimeType, videoBitsPerSecond: 800_000 });
    this.recorder = rec;
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      if (this.stopped) return;
      const blob = new Blob(chunks, { type: mimeType ?? 'video/webm' });
      if (!this.restBusy) void this.sendClip(blob);
      this.recordClipLoop();
    };
    rec.start();
    this.restTimer = window.setTimeout(() => rec.state !== 'inactive' && rec.stop(), SIGN_SPEAK.restClipMs);
  }

  private async sendClip(blob: Blob): Promise<void> {
    this.restBusy = true;
    try {
      const headers = { 'Content-Type': 'application/json', 'X-api-key': this.opts.apiKey };
      const body = JSON.stringify({
        payload: await blobToBase64(blob),
        model: this.opts.model,
        request_class: 'BLOCKING',
        single_recognition_mode: false,
      });
      let res = await fetch(`${SIGN_SPEAK.restBase}/recognize-sign`, { method: 'POST', headers, body });
      if (res.status === 401 || res.status === 403) {
        this.opts.onStatus({ kind: 'error', message: `Key rejected (HTTP ${res.status})` });
        this.stop();
        return;
      }
      if (res.status === 202) {
        const { batch_id } = (await res.json()) as { batch_id: string };
        for (let i = 0; i < 15 && !this.stopped; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          res = await fetch(`${SIGN_SPEAK.restBase}/recognize-sign/${batch_id}`, { headers });
          if (res.ok && res.status !== 202) break;
        }
      }
      if (!res.ok || res.status === 202) return;
      const data = (await res.json()) as RecognitionResult;
      // A REST clip is a closed segment, so every prediction is effectively final.
      if (Array.isArray(data.prediction)) {
        this.opts.onResult({ ...data, prediction: data.prediction.map((p) => ({ ...p, finished: true })) });
      }
    } catch (err) {
      console.warn('[sign-speak] REST request failed', err);
    } finally {
      this.restBusy = false;
    }
  }
}
