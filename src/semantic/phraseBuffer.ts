/**
 * PHRASE BUFFER: turns Sign-Speak transcript updates into a rolling phrase.
 *
 * Continuous-mode deltas *replace* earlier segments of the same utterance, so we
 * key segments by id, keep only the latest version, and remember which final
 * segments we have already handled. Output:
 *   - `text`/`interim`   the current phrase for captions and prompts
 *                        (last ~12 words or ~20 s of finals, then any live interim words)
 *   - `onLocked(phrase, newText)` once per newly-final segment (mood motifs, the
 *                        final painting's transcript)
 *   - `onScene(key, text)` as soon as a phrase is SETTLING (Sign-Speak status
 *                        "finalizing", before it locks) and again if its final text
 *                        differs: drives the live scene changes, a little sooner
 *   - `onLive(text)`     after every update: the words still being signed (status
 *                        "tentative"), for instant drawing before a sentence settles
 */

import type { RecognitionResult, TranscriptSegment, TranscriptUpdate } from './signSpeakClient';

const MAX_WORDS = 12;
const MAX_AGE_MS = 20_000;

interface Final {
  text: string;
  at: number;
}

export class PhraseBuffer {
  private finals: Final[] = [];
  private seenFinal = new Set<string>();
  private live = new Map<string, TranscriptSegment>();
  private injected = 0;

  /**
   * @param onLocked called for each newly final phrase. `span` is when it was signed
   *   (performance.now() ms), from the utterance start + segment times, if known.
   */
  /** Last text announced to onScene per segment key. */
  private announced = new Map<string, string>();

  constructor(
    private onLocked: (phrase: string, newText: string, result: RecognitionResult, span: { t0: number; t1: number } | null) => void,
    private onScene: (key: string, text: string) => void = () => {},
    private onLive: (text: string) => void = () => {},
  ) {}

  private announce(key: string, text: string) {
    if (this.announced.get(key) === text) return;
    this.announced.set(key, text);
    this.onScene(key, text);
  }

  ingest(u: TranscriptUpdate, now = performance.now()): void {
    for (const s of u.segments) {
      const text = s.text.trim();
      const key = `${u.itemId}|${s.id}`;
      if (s.status !== 'final') {
        if (text) this.live.set(key, s);
        else this.live.delete(key);
        if (s.status === 'finalizing' && text) this.announce(key, text);
        continue;
      }
      this.live.delete(key);
      const dedupe = `${key}|${text.toLowerCase()}`;
      if (!text || this.seenFinal.has(dedupe)) continue;
      this.seenFinal.add(dedupe);
      if (this.seenFinal.size > 1000) this.seenFinal.clear();
      this.announce(key, text);
      this.finals.push({ text, at: now });
      this.trim(now);
      this.onLocked(this.text, text, {
        prediction: [{ prediction: text, finished: true, confidence: u.confidence ?? 0.7, timestamp_start_sec: s.start, timestamp_end_sec: s.end }],
      }, u.utteranceStart != null && s.end > 0 ? { t0: u.utteranceStart + s.start * 1000, t1: u.utteranceStart + s.end * 1000 } : null);
    }
    if (u.done) {
      // Everything left for this utterance is superseded by the finals above.
      for (const k of [...this.live.keys()]) if (k.startsWith(`${u.itemId}|`)) this.live.delete(k);
    }
    this.onLive([...this.live.values()].filter((s) => s.status === 'tentative').map((s) => s.text.trim()).join(' '));
  }

  /** Debug / test: pretend this phrase was just signed and finalised. */
  inject(text: string): void {
    const id = `inject-${++this.injected}`;
    this.ingest({ itemId: id, done: true, confidence: 0.9, segments: [{ id, text, start: 0, end: 0, status: 'final' }] });
  }

  private trim(now: number) {
    this.finals = this.finals.filter((f) => now - f.at < MAX_AGE_MS);
    let words = 0;
    for (let i = this.finals.length - 1; i >= 0; i--) {
      words += this.finals[i].text.split(/\s+/).length;
      if (words > MAX_WORDS && i < this.finals.length - 1) {
        this.finals = this.finals.slice(i + 1);
        break;
      }
    }
  }

  /** Locked words of the current phrase. */
  get text(): string {
    return this.finals.map((f) => f.text).join(' ');
  }

  /** Words still being recognised (may change). */
  get interim(): string {
    return [...this.live.values()].map((s) => s.text).join(' ');
  }

  /** Age of the newest locked words, for fading captions. */
  lastLockedAt(): number {
    return this.finals.length ? this.finals[this.finals.length - 1].at : -Infinity;
  }

  clear(): void {
    this.finals = [];
    this.live.clear();
    this.announced.clear();
  }
}
