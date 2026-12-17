/**
 * SEMANTIC MODULATOR: turns recognised ASL into *mood*, never into words.
 *
 * The recognised English is read once, reduced to a handful of numbers, and
 * immediately discarded. Nothing textual is stored, logged, or rendered.
 *
 *   token hue      each recognised word hashes to a stable hue (FNV-1a), so the
 *                  same sign always nudges the palette the same way
 *   valence        a tiny lexicon of emotional words -> warm (+) / cool (−) tint
 *   confidence     how strongly the ambient wash shows
 *   arousal        rate of locked phrases -> wash pulse & turbulence
 *   lock motif     when a segment becomes `finished` (final/locked) we queue a
 *                  visual motif (a bloom ring) in the painter
 *
 * Interim (unfinished) results only nudge things gently; locked results commit.
 */

import type { RecognitionResult } from './signSpeakClient';

export interface MotifEvent {
  /** Hue of the motif, degrees. */
  hue: number;
  /** 0..1 strength (from confidence). */
  strength: number;
}

export interface SemanticState {
  /** True when a cloud stream is feeding us. */
  active: boolean;
  /** Current palette hue offset in degrees (smoothed). */
  hueShift: number;
  /** −1 (cool/sombre) … +1 (warm/joyful), smoothed. */
  valence: number;
  /** 0..1 activity level, smoothed. */
  arousal: number;
  /** 0..1 ambient wash opacity, smoothed. */
  wash: number;
}

const POSITIVE = new Set([
  'happy', 'love', 'good', 'great', 'fun', 'beautiful', 'thank', 'thanks', 'yes', 'like', 'excited',
  'smile', 'friend', 'nice', 'wonderful', 'awesome', 'laugh', 'celebrate', 'hope', 'peace', 'welcome', 'proud',
]);
const NEGATIVE = new Set([
  'sad', 'bad', 'angry', 'hate', 'no', 'not', 'sorry', 'tired', 'sick', 'hurt', 'scared', 'worry', 'pain',
  'mad', 'lonely', 'afraid', 'cry', 'lost', 'upset', 'frustrated',
]);

/** FNV-1a 32-bit hash -> hue in [0, 360). */
function hashHue(token: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % 360 + 360) % 360;
}

/** Shortest signed angular difference b − a in degrees. */
const angleDelta = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export class SemanticModulator {
  public state: SemanticState = { active: false, hueShift: 0, valence: 0, arousal: 0, wash: 0 };
  private target = { hueShift: 0, valence: 0, wash: 0 };
  private lockTimes: number[] = [];
  private motifs: MotifEvent[] = [];
  /** Hashes (not text!) of segments already committed, to de-duplicate repeats. */
  private committed = new Set<number>();

  setActive(active: boolean) {
    this.state.active = active;
    if (!active) this.target.wash = 0;
  }

  /** Feed one recognition result. Text is reduced to numbers right here. */
  ingest(result: RecognitionResult, nowMs: number): void {
    for (const p of result.prediction) {
      const tokens = p.prediction.toLowerCase().split(/[^a-z']+/).filter(Boolean);
      if (tokens.length === 0) continue;
      const conf = Math.min(1, Math.max(0, p.confidence ?? 0.5));

      // Circular mean of the token hues.
      let sx = 0;
      let sy = 0;
      let val = 0;
      for (const tok of tokens) {
        const h = (hashHue(tok) * Math.PI) / 180;
        sx += Math.cos(h);
        sy += Math.sin(h);
        if (POSITIVE.has(tok)) val += 1;
        if (NEGATIVE.has(tok)) val -= 1;
      }
      const hue = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360;
      const valence = Math.max(-1, Math.min(1, val / Math.max(1, tokens.length / 2)));

      if (!p.finished) {
        // Interim: gentle nudge only.
        this.target.hueShift += angleDelta(this.target.hueShift, hue) * 0.15 * conf;
        this.target.wash = Math.max(this.target.wash, 0.25 * conf);
        continue;
      }

      // Final / locked segment: commit once.
      const id = hashHue(`${p.timestamp_start_sec}|${tokens.join(' ')}`) * 1000 + tokens.length;
      if (this.committed.has(id)) continue;
      this.committed.add(id);
      if (this.committed.size > 500) this.committed.clear();

      this.target.hueShift += angleDelta(this.target.hueShift, hue) * (0.4 + 0.5 * conf);
      this.target.valence = 0.6 * this.target.valence + 0.4 * valence;
      this.target.wash = 0.35 + 0.5 * conf;
      this.lockTimes.push(nowMs);
      this.motifs.push({ hue, strength: conf });
    }
  }

  /** Per-frame easing toward targets. */
  update(dt: number, nowMs: number): void {
    const k = 1 - Math.exp(-dt / 1.5); // ~1.5 s time constant: ambient, not twitchy
    const s = this.state;
    s.hueShift += angleDelta(s.hueShift, this.target.hueShift) * k;
    s.valence += (this.target.valence - s.valence) * k;
    s.wash += (this.target.wash - s.wash) * k;
    // Wash and valence slowly relax back to neutral between phrases.
    this.target.wash *= Math.exp(-dt / 20);
    this.target.valence *= Math.exp(-dt / 40);
    // Arousal = locked phrases in the last 10 s, saturating at 4.
    this.lockTimes = this.lockTimes.filter((t) => nowMs - t < 10_000);
    s.arousal += (Math.min(1, this.lockTimes.length / 4) - s.arousal) * k;
  }

  /** Painter pulls queued motifs each frame. */
  takeMotifs(): MotifEvent[] {
    const m = this.motifs;
    this.motifs = [];
    return m;
  }
}
