/**
 * PHRASE BUFFER: keeps the transcript of a recording, one entry per sentence.
 *
 * Sign-Speak sends the WHOLE utterance with every update, and gives a sentence a new
 * segment id whenever its text or times change. So each update REPLACES what we had
 * for that utterance (appending would count every corrected sentence twice). Output:
 *   - `settled()`        the sentences so far, in order: locked ("final") or about to
 *                        lock ("finalizing"), each with when it was signed
 *   - `onSettled()`      the settled sentences changed: drives the live scene changes
 *   - `onLocked(result)` once per newly locked sentence: mood motifs
 *   - `onLive(text)`     after every update: the words still being signed (status
 *                        "tentative") that two updates in a row agree on, for instant
 *                        drawing before a sentence settles
 * A sentence, or a run of words, recognised again right after itself counts once.
 */

import type { SignedPhrase } from '../artai/sceneComposer';
import type { RecognitionResult, TranscriptSegment, TranscriptUpdate } from './signSpeakClient';
import { agreedStart, collapseRepeats, normal, startsSame, trimOverlap } from './words';

interface Utterance {
  segments: TranscriptSegment[];
  /** performance.now() ms at which the utterance started, if known. */
  start: number | null;
}

export class PhraseBuffer {
  /** Latest version of every utterance, in signing order. */
  private utterances = new Map<string, Utterance>();
  private locked = new Set<string>();
  /** When each segment settled, for sentences without segment times. */
  private settledAt = new Map<string, number>();
  private lastSettled = '';
  private lastInterim = '';
  private injected = 0;

  constructor(
    private onLocked: (result: RecognitionResult) => void,
    private onSettled: () => void = () => {},
    private onLive: (text: string) => void = () => {},
  ) {}

  ingest(u: TranscriptUpdate, now = performance.now()): void {
    let segments = u.segments.filter((s) => s.text.trim());
    if (!segments.length) {
      // An empty update never erases sentences that had already settled.
      segments = (this.utterances.get(u.itemId)?.segments ?? []).filter((s) => s.status !== 'tentative');
    }
    this.utterances.set(u.itemId, { segments, start: u.utteranceStart ?? null });

    for (const s of segments) {
      if (s.status === 'tentative') continue;
      const key = `${u.itemId}|${s.id}`;
      if (!this.settledAt.has(key)) this.settledAt.set(key, now);
      const words = `${u.itemId}|${normal(s.text)}`;
      if (s.status !== 'final' || this.locked.has(words)) continue;
      this.locked.add(words);
      this.onLocked({
        prediction: [{ prediction: s.text.trim(), finished: true, confidence: u.confidence ?? 0.7, timestamp_start_sec: s.start, timestamp_end_sec: s.end }],
      });
    }

    const settled = normal(this.text);
    if (settled !== this.lastSettled) {
      this.lastSettled = settled;
      this.onSettled();
    }
    const interim = this.interim;
    this.onLive(agreedStart(this.lastInterim, interim));
    this.lastInterim = interim;
  }

  /** Every settled sentence of the recording, in order, with when it was signed. */
  settled(): SignedPhrase[] {
    const out: SignedPhrase[] = [];
    for (const [itemId, { segments, start }] of this.utterances) {
      for (const s of segments) {
        if (s.status === 'tentative') continue;
        const text = collapseRepeats(s.text);
        const span = start != null && s.end > 0 ? { t0: start + s.start * 1000, t1: start + s.end * 1000 } : null;
        const before = out[out.length - 1];
        if (before && normal(before.text) === normal(text)) {
          if (before.span && span) before.span.t1 = span.t1;
          continue;
        }
        out.push({
          text,
          span,
          lockedAt: this.settledAt.get(`${itemId}|${s.id}`) ?? performance.now(),
        });
      }
    }
    return out;
  }

  /** The settled sentences as one text. */
  get text(): string {
    return this.settled().map((s) => s.text).join(' ');
  }

  /** Words still being recognised (may change), without any that only repeat the settled ones. */
  get interim(): string {
    const words = [...this.utterances.values()]
      .flatMap((u) => u.segments)
      .filter((s) => s.status === 'tentative')
      .map((s) => s.text.trim())
      .join(' ');
    const said = this.settled();
    const now = trimOverlap(this.text, collapseRepeats(words));
    return said.length && startsSame(said[said.length - 1].text, now) ? '' : now;
  }

  /** Debug / test: pretend this phrase was just signed and finalised. */
  inject(text: string): void {
    const id = `inject-${++this.injected}`;
    this.ingest({ itemId: id, done: true, confidence: 0.9, segments: [{ id, text, start: 0, end: 0, status: 'final' }] });
  }

  clear(): void {
    this.utterances.clear();
    this.locked.clear();
    this.settledAt.clear();
    this.lastSettled = '';
    this.lastInterim = '';
  }
}

/** The last sentence of a text ("I see two towers. A bird flies." -> "A bird flies."), for one-sentence captions. */
export function lastSentence(text: string): string {
  const t = text.trim();
  const end = /[.!?]+["')\]]*\s+/g;
  let from = 0;
  for (let m = end.exec(t); m; m = end.exec(t)) {
    // Not a sentence end: "Dr. Lee", "St. Louis", "J. Smith", "U.S. flag".
    if (/(?:^|[\s.])(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|[A-Z])\.\s+$/.test(t.slice(0, end.lastIndex))) continue;
    from = end.lastIndex;
  }
  return t.slice(from);
}
