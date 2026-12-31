/**
 * Sign-Speak /v1 real-time sign recognition, straight from the browser.
 * Follows https://docs.sign-speak.com/guides/realtime exactly:
 *
 *   1. POST /v1/realtime/client_secrets      Authorization: Bearer <publishable key s8k_pk_…>
 *        body { session: { modalities: ["slr"], slr: { model, interim, fps, continuous,
 *               eagerness, sign_activity_detection } } }
 *        Preview fields need the header  Sign-Speak-Beta: slr-continuous, sign-activity-detection
 *        -> { client_secret: { value: "s8k_cs_…" }, ice_servers: [...] }
 *   2. RTCPeerConnection with a data channel "sign-speak-events", an AUDIO section first
 *      (a send-only transceiver; we never use the microphone), then the camera VIDEO track.
 *   3. POST /v1/realtime/calls   Authorization: Bearer <client secret>, Content-Type: application/sdp
 *        body = SDP offer, sent once a relay candidate is in it; later ones follow with PATCH
 *        -> 201, SDP answer, Location: call URL
 *   4. Events on the data channel: session.waiting -> session.admitted -> slr.transcript.delta
 *      (continuous mode: segments with status tentative | finalizing | final) -> slr.transcript.done.
 *      With Sign Activity Detection autotrigger, recognition starts/stops on its own (hands-free).
 *   5. Hang up: DELETE <call URL>, close the peer connection.
 *
 * Errors are surfaced verbatim (HTTP status + Sign-Speak error code) so a bad key,
 * missing credits or a disabled feature is visible instead of silently "off".
 */

import { SIGN_SPEAK } from '../config';
import { signSpeakKeyKind } from './apiKey';
import type { Auth } from './shared';

/** One recognised phrase. `status` follows Sign-Speak's continuous-mode segments. */
export interface TranscriptSegment {
  id: string;
  text: string;
  start: number;
  end: number;
  status: 'tentative' | 'finalizing' | 'final';
}

/** A full update for one utterance. Replace (don't append) the previous segments of the same item. */
export interface TranscriptUpdate {
  itemId: string;
  segments: TranscriptSegment[];
  /** true for slr.transcript.done: every segment is final. */
  done: boolean;
  confidence: number | null;
  /** performance.now() ms when this utterance started (segment start/end are seconds from it), if known. */
  utteranceStart?: number | null;
}

/** Legacy-shaped result, consumed by SemanticModulator. */
export interface RecognitionPrediction {
  timestamp_start_sec: number | null;
  timestamp_end_sec: number | null;
  finished: boolean;
  prediction: string;
  confidence: number;
}
export interface RecognitionResult {
  prediction: RecognitionPrediction[];
}

export function toRecognitionResult(u: TranscriptUpdate): RecognitionResult {
  return {
    prediction: u.segments.map((s) => ({
      timestamp_start_sec: s.start,
      timestamp_end_sec: s.end,
      finished: s.status === 'final',
      prediction: s.text,
      confidence: u.confidence ?? (s.status === 'final' ? 0.7 : 0.5),
    })),
  };
}

export type SemanticStatus =
  | { kind: 'off' }
  | { kind: 'connecting' }
  | { kind: 'waiting'; position: number | null }
  | { kind: 'streaming'; signing?: boolean }
  | { kind: 'error'; message: string };

export interface SignSpeakOptions {
  /** Own publishable key, or shared access through the SL2A proxy (which mints the client secret). */
  auth: Auth;
  model: string;
  /** Hands-free: Sign Activity Detection starts/stops recognition automatically. */
  handsFree: boolean;
  /** How soon words lock: eager | balanced | patient (Sign-Speak continuous mode). */
  eagerness?: string;
  stream: MediaStream;
  onTranscript: (u: TranscriptUpdate) => void;
  onStatus: (s: SemanticStatus) => void;
  /** Diagnostics: one short line per server event (what arrived, never video). */
  onLog?: (line: string) => void;
}

interface ApiErrorBody {
  error?: { code?: string; message?: string; param?: string };
}

async function describeHttpError(res: Response): Promise<string> {
  let body: ApiErrorBody = {};
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    /* not JSON */
  }
  // The SL2A proxy answers with { error: "message" } (rate limits, expired ticket…).
  const plain = (body as { error?: unknown }).error;
  if (typeof plain === 'string') return `HTTP ${res.status}: ${plain}`;
  const code = body.error?.code ?? '';
  const msg = body.error?.message ?? res.statusText;
  const hints: Record<string, string> = {
    invalid_api_key: 'key unknown, revoked, or a legacy key; create a publishable key (s8k_pk_…) in the Sign-Speak dashboard',
    missing_api_key: 'no key was sent',
    wrong_key_type: 'this key type cannot open real-time sessions',
    insufficient_credits: 'the account has no credits left',
    account_suspended: 'the account is suspended',
    realtime_disabled: "this key's real-time sessions are set to 0",
    beta_required: 'hands-free/continuous preview not enabled for this account; try turning hands-free off',
    quota_exceeded: "the key's quota or credit budget is used up",
    too_many_waiting: 'too many sessions waiting; close other tabs',
    overloaded: 'Sign-Speak has no capacity right now; try again shortly',
  };
  return `HTTP ${res.status}${code ? ` ${code}` : ''}: ${hints[code] ?? msg}`;
}

export class SignSpeakClient {
  private pc: RTCPeerConnection | null = null;
  private events: RTCDataChannel | null = null;
  private callUrl: string | null = null;
  private clientSecret: string | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private stopped = false;
  /** An utterance is open on the server (between slr.started and slr.stopped). */
  private utteranceOpen = false;
  /** performance.now() at slr.started, per item_id (and the latest one). */
  private utteranceStarts = new Map<string, number>();
  private lastUtteranceStart: number | null = null;
  /** stop() was called and we are waiting for the last slr.transcript.done. */
  private closing: number | null = null;
  private manualTimer: number | null = null;
  /** item_id of the newest utterance: its slr.transcript.done carries the last words. */
  private lastItem: string | null = null;
  private resolveClosed!: () => void;
  /** Resolves once this session is over (last words received, timed out, or failed). */
  private readonly closed = new Promise<void>((r) => (this.resolveClosed = r));

  constructor(private opts: SignSpeakOptions) {}

  async start(): Promise<void> {
    const a = this.opts.auth;
    const kind = a.kind === 'shared' ? 'shared' : signSpeakKeyKind(a.key);
    if (kind === 'legacy') {
      this.fail('this looks like a legacy key. The /v1 API needs a publishable key (s8k_pk_…) from the Sign-Speak dashboard');
      return;
    }
    if (kind === 'admin') {
      this.fail('admin keys only work on /admin endpoints; use a publishable key (s8k_pk_…)');
      return;
    }
    if (typeof RTCPeerConnection === 'undefined') {
      this.fail('WebRTC is not available in this browser');
      return;
    }
    this.opts.onStatus({ kind: 'connecting' });
    const log = (l: string) => this.opts.onLog?.(l);
    log(`${kind === 'shared' ? 'shared access' : `${kind} key`}; requesting a session (${this.opts.model}${this.opts.handsFree ? ', hands-free' : ''})…`);
    try {
      await this.mintSecret();
      if (this.stopped) return;
      log(`session secret OK (${this.iceServers.length} ICE servers); opening video connection…`);
      await this.openCall();
    } catch (err) {
      if (this.stopped) return;
      const msg = err instanceof Error ? err.message : String(err);
      // fetch() rejects with a TypeError only when the request never got an answer.
      this.fail(err instanceof TypeError ? `could not reach api.sign-speak.com (${msg}); check your connection or ad-blocker` : msg);
    }
  }

  /** Step 1: one-session client secret, minted with the publishable key. */
  private async mintSecret(): Promise<RTCIceServer[]> {
    const slr: Record<string, unknown> = {
      model: this.opts.model,
      interim: { model: SIGN_SPEAK.interimModel, rate_hz: SIGN_SPEAK.interimRateHz },
      fps: SIGN_SPEAK.fps,
      continuous: true,
      eagerness: this.opts.eagerness ?? SIGN_SPEAK.eagerness,
    };
    const betas = ['slr-continuous'];
    if (this.opts.handsFree) {
      slr.sign_activity_detection = { enabled: true, autotrigger: true };
      betas.push('sign-activity-detection');
    }
    const a = this.opts.auth;
    // Shared access: the SL2A proxy mints the secret with its own key (never sent here).
    const url = a.kind === 'shared' ? `${a.proxy}/signspeak/client_secrets` : `${SIGN_SPEAK.apiBase}/realtime/client_secrets`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...(a.kind === 'shared' ? { 'X-SL2A-Ticket': a.ticket } : { Authorization: `Bearer ${a.key}` }),
        'Content-Type': 'application/json',
        'Sign-Speak-Beta': betas.join(', '),
      },
      body: JSON.stringify({ expires_after_seconds: 120, session: { modalities: ['slr'], slr } }),
    });
    if (!res.ok) throw new Error(await describeHttpError(res));
    const data = (await res.json()) as { client_secret: { value: string }; ice_servers?: RTCIceServer[] };
    this.clientSecret = data.client_secret.value;
    this.iceServers = data.ice_servers ?? [];
    return this.iceServers;
  }
  private iceServers: RTCIceServer[] = [];

  /** Steps 2–3: peer connection + SDP offer/answer. */
  private async openCall(): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    const events = pc.createDataChannel('sign-speak-events');
    this.events = events;
    events.onmessage = (e) => this.onEvent(e.data);
    const log = (l: string) => this.opts.onLog?.(l);
    events.onopen = () => {
      this.channelOpen = true;
      log('event channel open');
    };
    events.onclose = () => !this.stopped && log('event channel closed');

    // Audio section first (required by the server), but send no microphone.
    pc.addTransceiver('audio'); // exactly as in the docs; no microphone track is attached
    // A clone of the camera track, downscaled for Sign-Speak without affecting MediaPipe.
    const cam = this.opts.stream.getVideoTracks()[0];
    if (!cam) throw new Error('no camera track');
    const track = cam.clone();
    this.videoTrack = track;
    try {
      // Same shape as the camera picture: asking for 640x480 made browsers cut the sides off
      // a widescreen picture, and hands signing out there with them.
      const { width: w, height: h } = track.getSettings();
      const k = w && h ? Math.min(1, Math.sqrt((SIGN_SPEAK.sendWidth * SIGN_SPEAK.sendHeight) / (w * h))) : 0;
      const even = (n: number) => 2 * Math.round(n / 2);
      if (k) await track.applyConstraints({ width: { ideal: even(w! * k) }, height: { ideal: even(h! * k) }, frameRate: { ideal: SIGN_SPEAK.fps } });
      const sent = track.getSettings();
      log(`video: camera ${w}x${h}, sent as ${sent.width}x${sent.height}`);
    } catch {
      /* keep the native size */
    }
    pc.addTrack(track, new MediaStream([track]));

    pc.onconnectionstatechange = () => {
      if (this.stopped) return;
      log(`connection: ${pc.connectionState}`);
      if (pc.connectionState === 'failed') this.fail('WebRTC connection failed (a firewall or VPN may be blocking it)');
    };

    // ICE candidates found after the offer is sent are trickled to the call URL
    // (PATCH application/trickle-ice-sdpfrag), as in the docs; slow TURN relay
    // candidates would otherwise never reach Sign-Speak.
    let offerSent = false;
    const pending: (RTCIceCandidate | null)[] = [];
    pc.onicecandidate = (e) => {
      if (!offerSent) return; // already part of the offer SDP
      pending.push(e.candidate);
      this.trickle(pending);
    };

    await pc.setLocalDescription(await pc.createOffer());
    await this.relayFound(pc, 1000);
    if (this.stopped) return;
    offerSent = true;
    const sdp = pc.localDescription!.sdp;
    const types = [...sdp.matchAll(/ typ (\w+)/g)].map((m) => m[1]);
    log(`offer: ${types.length} ICE candidates (${[...new Set(types)].join(', ') || 'none'})${pc.iceGatheringState === 'complete' ? '' : ', more will trickle'}`);

    const res = await fetch(`${SIGN_SPEAK.apiBase}/realtime/calls`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.clientSecret}`, 'Content-Type': 'application/sdp' },
      body: sdp,
    });
    if (res.status !== 201) throw new Error(await describeHttpError(res));
    log('call created; waiting for Sign-Speak…');
    const loc = res.headers.get('Location');
    this.callUrl = loc ? new URL(loc, 'https://api.sign-speak.com').toString() : null;
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    this.opts.onStatus({ kind: 'waiting', position: null });
    this.trickle(pending);
    // Watchdog: no event channel after 15 s means the media connection never came up.
    window.setTimeout(() => {
      if (!this.stopped && !this.channelOpen) {
        this.fail(
          `no connection to Sign-Speak after 15 s (ICE ${pc.iceConnectionState}). A firewall, VPN or browser privacy setting may be blocking WebRTC; try another network or browser`,
        );
      }
    }, 15_000);
  }

  private channelOpen = false;

  /** Sends queued ICE candidates as an SDP fragment (RFC 8840), exactly as the docs show. */
  private trickle(pending: (RTCIceCandidate | null)[]) {
    if (!this.callUrl || !this.clientSecret || !this.pc || !pending.length) return;
    const byMid = new Map<string, string[]>();
    let done = false;
    for (const c of pending.splice(0)) {
      if (!c || !c.candidate) {
        done = true;
        continue;
      }
      const mid = c.sdpMid ?? '0';
      if (!byMid.has(mid)) byMid.set(mid, []);
      byMid.get(mid)!.push(`a=${c.candidate}`);
    }
    const lines: string[] = [];
    for (const [mid, cands] of byMid) {
      const kind = this.pc.getTransceivers().find((t) => t.mid === mid)?.receiver.track.kind ?? 'audio';
      lines.push(`m=${kind} 9 UDP/TLS/RTP/SAVPF 0`, `a=mid:${mid}`, ...cands);
    }
    if (done) lines.push('a=end-of-candidates');
    if (!lines.length) return;
    fetch(this.callUrl, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${this.clientSecret}`, 'Content-Type': 'application/trickle-ice-sdpfrag' },
      body: lines.join('\r\n') + '\r\n',
    }).catch(() => {});
  }

  /**
   * Waits until a relay candidate (one that works on almost any network) is in the offer.
   * Gathering all of them can take many seconds; the rest are trickled.
   */
  private relayFound(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        window.clearTimeout(t);
        pc.removeEventListener('icecandidate', check);
        resolve();
      };
      const check = (e: RTCPeerConnectionIceEvent) => {
        if (!e.candidate || / typ relay/.test(e.candidate.candidate)) done();
      };
      const t = window.setTimeout(done, timeoutMs);
      pc.addEventListener('icecandidate', check);
    });
  }

  private send(event: Record<string, unknown>) {
    if (this.events?.readyState === 'open') {
      this.opts.onLog?.(`→ ${String(event.type)}`);
      this.events.send(JSON.stringify({ event_id: crypto.randomUUID(), ...event }));
    }
  }

  /** Step 4: server events. */
  private onEvent(raw: unknown) {
    if (typeof raw !== 'string') return;
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    this.opts.onLog?.(describeEvent(ev));
    switch (ev.type) {
      case 'slr.started':
        this.utteranceOpen = true;
        this.lastUtteranceStart = performance.now();
        this.lastItem = ev.item_id ? String(ev.item_id) : null;
        if (this.lastItem) this.utteranceStarts.set(this.lastItem, this.lastUtteranceStart);
        break;
      case 'slr.stopped':
        this.utteranceOpen = false;
        break;
      case 'session.waiting':
        this.opts.onStatus({ kind: 'waiting', position: ev.queue_position ?? null });
        break;
      case 'session.admitted':
        this.opts.onStatus({ kind: 'streaming' });
        if (!this.opts.handsFree) this.startManualUtterances();
        break;
      case 'sign_activity_detection.activity':
      case 'hotsign.activity':
        this.opts.onStatus({ kind: 'streaming', signing: ev.state === 'signing' });
        break;
      case 'slr.transcript.delta':
      case 'slr.transcript.done': {
        const done = ev.type === 'slr.transcript.done';
        const segments: TranscriptSegment[] = (ev.segments ?? []).map((s: any, i: number) => ({
          id: String(s.id ?? `${ev.item_id}-${i}`),
          text: String(s.text ?? ''),
          start: Number(s.start ?? 0),
          end: Number(s.end ?? 0),
          status: done ? 'final' : (s.status ?? 'tentative'),
        }));
        // Non-continuous deltas may only carry `text`.
        if (!segments.length && ev.text) {
          segments.push({ id: `${ev.item_id}-all`, text: ev.text, start: 0, end: 0, status: done ? 'final' : 'tentative' });
        }
        const itemId = String(ev.item_id ?? '');
        const utteranceStart = this.utteranceStarts.get(itemId) ?? this.lastUtteranceStart;
        this.opts.onTranscript({ itemId, segments, done, confidence: ev.confidence ?? null, utteranceStart });
        // The last words are in: hang up. (An earlier utterance's result can still be on its way.)
        if (done && this.closing !== null && (!this.lastItem || itemId === this.lastItem)) this.finishStop();
        break;
      }
      case 'error': {
        const e = ev.error ?? {};
        const msg = `${e.code ?? 'error'}: ${e.message ?? 'unknown error'}`;
        if (ev.fatal) this.fail(msg);
        else console.warn('[sign-speak]', msg);
        break;
      }
      case 'session.ended':
        if (!this.stopped && ev.reason !== 'hung_up') this.fail(`session ended (${ev.reason})`);
        break;
    }
  }

  /** Without hands-free mode: one long utterance, restarted periodically. */
  private startManualUtterances() {
    this.send({ type: 'slr.start' });
    this.manualTimer = window.setInterval(() => {
      this.send({ type: 'slr.stop' });
      this.send({ type: 'slr.start' });
    }, SIGN_SPEAK.manualUtteranceMs);
  }

  private fail(message: string) {
    this.opts.onLog?.(`error: ${message}`);
    this.teardown();
    this.opts.onStatus({ kind: 'error', message });
  }

  /**
   * Step 5: hang up. If an utterance is open, first send slr.stop and wait (up to
   * SIGN_SPEAK.lastWordsMs) for its slr.transcript.done, so the words signed just
   * before the session ends are not lost. Resolves as soon as they are in.
   */
  stop(): Promise<void> {
    if (this.stopped || this.closing !== null) return this.closed;
    if (this.utteranceOpen && this.events?.readyState === 'open') {
      this.send({ type: 'slr.stop' });
      this.closing = window.setTimeout(() => this.finishStop(), SIGN_SPEAK.lastWordsMs);
      return this.closed;
    }
    this.finishStop();
    return this.closed;
  }

  private finishStop() {
    if (this.closing !== null) window.clearTimeout(this.closing);
    this.closing = null;
    if (this.stopped) return;
    this.teardown();
    this.opts.onStatus({ kind: 'off' });
  }

  private teardown() {
    this.stopped = true;
    this.resolveClosed();
    if (this.manualTimer !== null) window.clearInterval(this.manualTimer);
    if (this.callUrl && this.clientSecret) {
      fetch(this.callUrl, { method: 'DELETE', headers: { Authorization: `Bearer ${this.clientSecret}` } }).catch(() => {});
    }
    this.callUrl = null;
    try {
      this.events?.close();
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.videoTrack?.stop();
    this.pc = null;
    this.events = null;
  }
}

/** One readable diagnostics line for a server event. */
function describeEvent(ev: Record<string, any>): string {
  switch (ev.type) {
    case 'slr.transcript.delta':
    case 'slr.transcript.done': {
      const segs: any[] = ev.segments ?? [];
      const counts = ['final', 'finalizing', 'tentative'].map((k) => segs.filter((x) => (x.status ?? 'final') === k).length);
      // Every update repeats everything signed so far: show the newest part.
      const all = String(ev.text ?? segs.map((x) => x.text).join(' '));
      const text = all.length > 80 ? `…${all.slice(-80)}` : all;
      return `${ev.type === 'slr.transcript.done' ? 'done' : 'delta'} "${text}"${ev.type === 'slr.transcript.delta' ? ` (final ${counts[0]}, settling ${counts[1]}, live ${counts[2]})` : ''}`;
    }
    case 'sign_activity_detection.activity':
    case 'hotsign.activity':
      return `activity: ${ev.state}`;
    case 'session.waiting':
      return `waiting (queue ${ev.queue_position ?? '?'})`;
    case 'usage.update':
      return `usage: ${Number(ev.usage?.input_seconds ?? 0).toFixed(1)} s recognised`;
    case 'error':
      return `${ev.fatal ? 'FATAL ' : ''}error ${ev.error?.code ?? ''}: ${ev.error?.message ?? ''}`;
    case 'session.ended':
      return `session ended (${ev.reason})`;
    default:
      return String(ev.type);
  }
}
