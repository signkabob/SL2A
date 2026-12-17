/**
 * TEACH MODE: user-recorded sign templates matched with Dynamic Time Warping.
 *
 * Recording: ~2.5 s of FrameSamples -> trimmed to frames with hands -> each frame
 * turned into a 28-number vector (samples.ts) -> linearly resampled to
 * N = 24 frames. Stored in localStorage (numbers only).
 *
 * Matching: for each template of duration D, take the last D seconds of live
 * frames, resample to N, and compute the DTW distance:
 *
 *   d(a, b)   = Σ_k w_k |a_k − b_k| / Σ_k w_k            (weighted mean abs. diff)
 *   D(i, j)   = d(A_i, B_j) + min(D(i−1, j), D(i, j−1), D(i−1, j−1))
 *   distance  = D(N, N) / N        with a Sakoe-Chiba band |i − j| ≤ 5
 *
 * DTW lets the same sign match when signed faster/slower or with a pause.
 * An element is accepted when its best distance is below its threshold and
 * clearly better (< 0.8×) than the best other element. Per-element thresholds
 * are calibrated from the spread between that element's own recordings.
 */

import { ELEMENTS } from '../config';
import { toVector, VECTOR_WEIGHTS, type FrameSample } from './samples';
import { ELEMENT_IDS, type ElementId } from './types';

export interface SignTemplate {
  element: ElementId;
  durationMs: number;
  frames: number[][];
}

const STORAGE_KEY = 'sl2a.signTemplates.v1';
const BAND = 5;
const W_SUM = VECTOR_WEIGHTS.reduce((a, b) => a + b, 0);

function frameDist(a: number[], b: number[]): number {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += VECTOR_WEIGHTS[k] * Math.abs(a[k] - b[k]);
  return s / W_SUM;
}

export function dtw(a: number[][], b: number[][]): number {
  const n = a.length;
  const m = b.length;
  const D = new Float64Array((n + 1) * (m + 1)).fill(Infinity);
  const idx = (i: number, j: number) => i * (m + 1) + j;
  D[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(1, i - BAND); j <= Math.min(m, i + BAND); j++) {
      D[idx(i, j)] = frameDist(a[i - 1], b[j - 1]) + Math.min(D[idx(i - 1, j)], D[idx(i, j - 1)], D[idx(i - 1, j - 1)]);
    }
  }
  return D[idx(n, m)] / n;
}

/** Linear resampling of a vector sequence to exactly `n` frames. */
export function resample(seq: number[][], n: number): number[][] {
  if (seq.length === 0) return [];
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const pos = (i / (n - 1)) * (seq.length - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(seq.length - 1, i0 + 1);
    const f = pos - i0;
    out.push(seq[i0].map((v, k) => v * (1 - f) + seq[i1][k] * f));
  }
  return out;
}

export class TemplateStore {
  templates: SignTemplate[] = [];
  private thresholds: Partial<Record<ElementId, number>> = {};

  constructor() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) this.templates = JSON.parse(raw) as SignTemplate[];
    } catch {
      this.templates = [];
    }
    this.calibrate();
  }

  count(el: ElementId): number {
    return this.templates.filter((t) => t.element === el).length;
  }

  /** Build a template from recorded samples. Returns false if too little was captured. */
  add(element: ElementId, samples: FrameSample[]): boolean {
    const withHands = samples.map((s, i) => ({ s, i })).filter(({ s }) => s.L || s.R);
    if (withHands.length < 8) return false;
    const trimmed = samples.slice(withHands[0].i, withHands[withHands.length - 1].i + 1);
    const durationMs = trimmed[trimmed.length - 1].t - trimmed[0].t;
    if (durationMs < 300) return false;
    this.templates.push({ element, durationMs, frames: resample(trimmed.map(toVector), ELEMENTS.templateFrames) });
    this.save();
    return true;
  }

  clear(element: ElementId) {
    this.templates = this.templates.filter((t) => t.element !== element);
    this.save();
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.templates));
    } catch {
      /* ignore quota / private mode */
    }
    this.calibrate();
  }

  /** threshold_e = clamp(1.7 × mean pairwise DTW among e's own templates, 0.10, 0.28). */
  private calibrate() {
    this.thresholds = {};
    for (const el of ELEMENT_IDS) {
      const ts = this.templates.filter((t) => t.element === el);
      if (ts.length < 2) continue;
      const ds: number[] = [];
      for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) ds.push(dtw(ts[i].frames, ts[j].frames));
      const intra = ds.reduce((a, b) => a + b, 0) / ds.length;
      this.thresholds[el] = Math.min(0.28, Math.max(0.1, intra * 1.7));
    }
  }

  threshold(el: ElementId): number {
    return this.thresholds[el] ?? ELEMENTS.templateThreshold;
  }

  /**
   * Best DTW distance per element against the live buffer.
   * @param buffer recent samples, oldest first
   */
  match(buffer: FrameSample[]): Record<ElementId, number> {
    const best: Record<ElementId, number> = { fire: Infinity, water: Infinity, earth: Infinity, wind: Infinity };
    if (!buffer.length || !this.templates.length) return best;
    const now = buffer[buffer.length - 1].t;
    const cache = new Map<number, number[][]>();
    for (const tpl of this.templates) {
      const dur = Math.round(tpl.durationMs / 100) * 100; // bucket for caching
      let live = cache.get(dur);
      if (!live) {
        const win = buffer.filter((s) => s.t >= now - dur);
        const handFrac = win.filter((s) => s.L || s.R).length / Math.max(1, win.length);
        live = win.length >= 8 && handFrac >= 0.6 ? resample(win.map(toVector), ELEMENTS.templateFrames) : [];
        cache.set(dur, live);
      }
      if (!live.length) continue;
      best[tpl.element] = Math.min(best[tpl.element], dtw(live, tpl.frames));
    }
    return best;
  }
}
