/**
 * BUILT-IN ELEMENT-SIGN DETECTORS (no training, no cloud).
 *
 * Each detector scores the last ~1.3 s of tracked frames 0..1 by multiplying
 * soft conditions (smoothstep ramps), so every condition must be met but none
 * is a hard cliff. Coordinates are signing space (shoulder widths from the
 * chest, +x signer's right, +y up), so thresholds hold for any camera distance.
 *
 * The forms encoded here are common citation forms of the ASL signs:
 *
 *  FIRE   Both open "5" hands, low in front of the body, fingers fluttering
 *         as the hands rise (flames).
 *  WATER  "W" handshape (index, middle and ring fingers up, pinky held down by
 *         the thumb); the index finger taps at the mouth/chin.
 *  WIND   Both open hands raised, swaying side to side together.
 *  EARTH  One flat hand, palm down; the other hand holds its back (thumb and
 *         middle finger) and rocks side to side.
 *         GROUND variant: both flat hands low, spreading apart horizontally.
 *
 * Signing varies between people and regions. If your forms differ, record
 * your own in Teach mode (templates.ts), which takes priority over these rules.
 */

import type { ElementId } from './types';
import type { FrameSample, HandSample } from './samples';

/** Smooth 0→1 ramp between e0 and e1 (works for e0 > e1 too: a falling ramp). */
export function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const std = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/** Pearson correlation of two equal-length series. */
function corr(a: number[], b: number[]): number {
  const ma = mean(a);
  const mb = mean(b);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / (Math.sqrt(da * db) || 1);
}

/** Count sign changes of a velocity series, ignoring values below `minAbs`. */
function reversals(v: number[], minAbs: number): number {
  let last = 0;
  let n = 0;
  for (const x of v) {
    if (Math.abs(x) < minAbs) continue;
    const s = Math.sign(x);
    if (last && s !== last) n++;
    last = s;
  }
  return n;
}

type Both = { L: HandSample; R: HandSample; t: number }[];
const bothFrames = (w: FrameSample[]): Both => w.filter((s) => s.L && s.R) as unknown as Both;
const fracBoth = (w: FrameSample[]) => (w.length ? bothFrames(w).length / w.length : 0);

// ---------------------------------------------------------------------------

function fire(w: FrameSample[]): number {
  const b = bothFrames(w);
  if (b.length < 6) return 0;
  const both = smooth(0.45, 0.75, fracBoth(w));
  const open = smooth(0.55, 0.3, mean(b.map((s) => (s.L.tension + s.R.tension) / 2)));
  const wiggle = smooth(0.12, 0.4, mean(b.map((s) => (s.L.wiggle + s.R.wiggle) / 2)));
  const low = smooth(0.9, 0.3, mean(b.map((s) => (s.L.palm.y + s.R.palm.y) / 2)));
  const rising = 0.5 + 0.5 * smooth(-0.05, 0.35, mean(b.map((s) => (s.L.vel.y + s.R.vel.y) / 2)));
  return both * open * wiggle * low * rising;
}

function water(w: FrameSample[]): number {
  const recent = w.slice(-Math.ceil(w.length * 0.7));
  if (recent.length < 5) return 0;
  const frame = (s: FrameSample) => {
    let best = 0;
    for (const h of [s.L, s.R]) {
      if (!h) continue;
      const [thumb, index, middle, ring, pinky] = h.fingers;
      // "W": three middle fingers extended, pinky (and thumb) folded.
      const shape =
        smooth(0.45, 0.7, Math.min(index, middle, ring)) * smooth(0.6, 0.35, pinky) * smooth(0.85, 0.5, thumb);
      const d = Math.hypot(h.indexTip.x - s.mouth.x, h.indexTip.y - s.mouth.y);
      const atMouth = smooth(0.75, 0.35, d);
      best = Math.max(best, shape * atMouth);
    }
    return best;
  };
  return smooth(0.25, 0.65, mean(recent.map(frame)));
}

function wind(w: FrameSample[]): number {
  const b = bothFrames(w);
  if (b.length < 10) return 0;
  const both = smooth(0.5, 0.8, fracBoth(w));
  const open = smooth(0.55, 0.3, mean(b.map((s) => (s.L.tension + s.R.tension) / 2)));
  const high = smooth(-0.1, 0.5, mean(b.map((s) => (s.L.palm.y + s.R.palm.y) / 2)));
  const vxL = b.map((s) => s.L.vel.x);
  const vxR = b.map((s) => s.R.vel.x);
  const together = smooth(0.2, 0.65, corr(vxL, vxR));
  const avg = vxL.map((v, i) => (v + vxR[i]) / 2);
  const sway = smooth(0.5, 2, reversals(avg, 0.4)) * smooth(0.3, 0.9, std(avg));
  return both * open * high * together * sway;
}

function earth(w: FrameSample[]): number {
  const b = bothFrames(w);
  if (b.length < 10) return 0;
  const both = smooth(0.5, 0.8, fracBoth(w));

  // Variant 1: EARTH (one hand rocks on the back of the other).
  const dist = mean(b.map((s) => Math.hypot(s.L.palm.x - s.R.palm.x, s.L.palm.y - s.R.palm.y)));
  const close = smooth(0.85, 0.45, dist);
  const notHigh = smooth(1.0, 0.4, mean(b.map((s) => (s.L.palm.y + s.R.palm.y) / 2)));
  const speedL = mean(b.map((s) => Math.hypot(s.L.vel.x, s.L.vel.y)));
  const speedR = mean(b.map((s) => Math.hypot(s.R.vel.x, s.R.vel.y)));
  const rocker = speedR >= speedL ? 'R' : 'L';
  const base = rocker === 'R' ? speedL : speedR;
  const baseStill = smooth(0.9, 0.35, base);
  // Rocking: the moving hand's middle fingertip swings left-right repeatedly.
  const tipVx: number[] = [];
  for (let i = 1; i < b.length; i++) {
    const dt = Math.max((b[i].t - b[i - 1].t) / 1000, 1e-3);
    tipVx.push((b[i][rocker].middleTip.x - b[i - 1][rocker].middleTip.x) / dt);
  }
  const rocking = smooth(0.5, 2, reversals(tipVx, 0.25));
  const earthRock = both * close * notHigh * baseStill * rocking;

  // Variant 2: GROUND (both flat hands low, spreading apart horizontally).
  const low = smooth(0.0, -0.6, mean(b.map((s) => (s.L.palm.y + s.R.palm.y) / 2)));
  const flat = smooth(0.5, 0.3, mean(b.map((s) => (s.L.tension + s.R.tension) / 2)));
  // Spreading apart: signer's right hand moves +x while the left moves −x.
  const apart = smooth(0.4, 1.4, mean(b.map((s) => s.R.vel.x - s.L.vel.x)));
  const level = smooth(0.6, 0.2, mean(b.map((s) => (Math.abs(s.L.vel.y) + Math.abs(s.R.vel.y)) / 2)));
  const ground = both * low * flat * apart * level;

  return Math.max(earthRock, ground);
}

/** Score every element over a window of samples. */
export function scoreElements(window: FrameSample[]): Record<ElementId, number> {
  return { fire: fire(window), water: water(window), earth: earth(window), wind: wind(window) };
}
