/**
 * SIGN PLACEMENT: where in signing space the signer put things during a recording.
 *
 * ASL places referents in space ("one tower here, the other over there"). A
 * placement shows up as a HOLD: a hand moves, then briefly stops. Each hold
 * is recorded with its time and position, measured from the signer's body:
 *
 *   left / centre / right   palm x relative to the chest (shoulder-width units)
 *   high / middle / low     palm y relative to the chest
 *   near / far              apparent hand size relative to the shoulders, compared
 *                           with the session's typical size: an outstretched arm
 *                           brings the hand toward the camera, so it looks bigger.
 *                           One camera can't measure depth, so this is an estimate.
 *
 * Positions are from the SIGNER'S OWN viewpoint (their left is "left").
 * Only these few numbers are kept: no landmarks or video.
 */

import type { FrameFeatures, HandFeatures, HandSide, Vec3 } from './types';

/** Tunables (signing-space units are shoulder widths; speeds per second). */
const P = {
  holdSpeed: 0.45, // below this the hand counts as holding still
  moveSpeed: 1.0, // the hand must move at least this fast between two holds
  holdMs: 140, // a hold must last this long
  restY: -1.35, // palm below this = hands resting at the waist/lap, not a placement
  sideX: 0.45, // |x| beyond this = left/right
  farSideX: 1.05, // |x| beyond this = far left/right
  highY: 0.45,
  lowY: -0.85,
  farRatio: 1.17, // hand size vs typical: bigger = arm extended = far
  nearRatio: 0.88,
  mergeDist: 0.3, // consecutive holds closer than this are one placement
  maxPlacements: 24,
};

export interface Placement {
  /** performance.now() ms at the middle of the hold. */
  t: number;
  hand: HandSide;
  /** Mean palm position in signing space (x signer-right, y up). */
  pos: { x: number; y: number };
  /** Apparent hand size / shoulder width (depth cue). */
  size: number;
}

export interface PlacementLabel {
  horizontal: 'far left' | 'left' | 'centre' | 'right' | 'far right';
  vertical: 'high' | 'middle' | 'low';
  depth: 'near' | 'middle' | 'far';
}

interface HandState {
  armed: boolean; // moved fast enough since the last hold
  holdStart: number | null;
  sum: { x: number; y: number; size: number; n: number };
}

const dist2 = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Apparent hand size, robust to hand orientation: the larger of palm length and (scaled) palm width. */
function handSize(h: HandFeatures, aspect: number, shoulderWidth: number): number {
  const d = (a: Vec3, b: Vec3) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const img = h.image;
  return Math.max(d(img[0], img[9]), 1.25 * d(img[5], img[17])) / shoulderWidth;
}

export class PlacementTracker {
  private hands: Record<HandSide, HandState> = { left: this.fresh(), right: this.fresh() };
  private sizes: number[] = [];
  readonly placements: Placement[] = [];

  private fresh(): HandState {
    return { armed: true, holdStart: null, sum: { x: 0, y: 0, size: 0, n: 0 } };
  }

  reset(): void {
    this.hands = { left: this.fresh(), right: this.fresh() };
    this.sizes = [];
    this.placements.length = 0;
  }

  add(f: FrameFeatures): void {
    for (const side of ['left', 'right'] as const) {
      const h = f[side];
      const st = this.hands[side];
      if (!h || !f.torso.measured) {
        this.endHold(side, st, f.t);
        st.armed = true; // a hand coming back into view counts as movement
        continue;
      }
      const size = handSize(h, f.aspect, f.torso.shoulderWidth);
      if (this.sizes.length < 4000) this.sizes.push(size);
      if (h.speed > P.moveSpeed) st.armed = true;
      const still = h.speed < P.holdSpeed && h.palm.y > P.restY;
      if (still && st.armed) {
        if (st.holdStart === null) st.holdStart = f.t;
        st.sum.x += h.palm.x;
        st.sum.y += h.palm.y;
        st.sum.size += size;
        st.sum.n++;
      } else {
        this.endHold(side, st, f.t);
      }
    }
  }

  private endHold(side: HandSide, st: HandState, t: number) {
    const start = st.holdStart;
    const s = st.sum;
    st.holdStart = null;
    st.sum = { x: 0, y: 0, size: 0, n: 0 };
    if (start === null || !s.n || t - start < P.holdMs) return;
    st.armed = false;
    const p: Placement = { t: (start + t) / 2, hand: side, pos: { x: s.x / s.n, y: s.y / s.n }, size: s.size / s.n };
    const prev = [...this.placements].reverse().find((q) => q.hand === side);
    if (prev && t - prev.t < 1500 && dist2(prev.pos, p.pos) < P.mergeDist) return; // same spot again (a repeated movement)
    if (this.placements.length < P.maxPlacements) this.placements.push(p);
  }

  /** Close any hold still open (call when the recording ends). */
  finish(t = performance.now()): void {
    for (const side of ['left', 'right'] as const) this.endHold(side, this.hands[side], t);
  }

  /** The session's typical apparent hand size (median), the reference for near/far. */
  private typicalSize(): number {
    if (!this.sizes.length) return 0;
    const s = [...this.sizes].sort((a, b) => a - b);
    return s[s.length >> 1];
  }

  label(p: Placement): PlacementLabel {
    const x = p.pos.x;
    const horizontal =
      x < -P.farSideX ? 'far left' : x < -P.sideX ? 'left' : x > P.farSideX ? 'far right' : x > P.sideX ? 'right' : 'centre';
    const vertical = p.pos.y > P.highY ? 'high' : p.pos.y < P.lowY ? 'low' : 'middle';
    const ref = this.typicalSize();
    const r = ref ? p.size / ref : 1;
    const depth = r > P.farRatio ? 'far' : r < P.nearRatio ? 'near' : 'middle';
    return { horizontal, vertical, depth };
  }

  /** Placements that say something about the layout (not plain centre/middle/middle). */
  meaningful(): { p: Placement; l: PlacementLabel }[] {
    return this.placements
      .map((p) => ({ p, l: this.label(p) }))
      .filter(({ l }) => l.horizontal !== 'centre' || l.depth !== 'middle' || l.vertical !== 'middle');
  }
}

/** "left, far (arm extended), high" */
export function describeLabel(l: PlacementLabel): string {
  const depth = l.depth === 'far' ? 'far (arm extended)' : l.depth === 'near' ? 'near (close to the body)' : 'middle depth';
  const height = l.vertical === 'high' ? 'high up' : l.vertical === 'low' ? 'low down' : 'middle height';
  return `${l.horizontal}, ${depth}, ${height}`;
}

/** Scene terms for a prompt without Gemini: "left foreground, high up". */
export function sceneLabel(l: PlacementLabel): string {
  const where = l.horizontal === 'centre' ? 'centre' : l.horizontal;
  const plane = l.depth === 'far' ? 'background' : l.depth === 'near' ? 'foreground' : 'middle ground';
  const height = l.vertical === 'high' ? ', high up' : l.vertical === 'low' ? ', low down' : '';
  return `${where} ${plane}${height}`;
}
