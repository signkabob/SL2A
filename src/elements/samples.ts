/**
 * A compact per-frame snapshot of the features that matter for recognising
 * element signs, plus the fixed-length numeric vector used by teach-mode DTW.
 */
import type { FrameFeatures, HandFeatures, Vec2 } from '../tracking/types';

export interface HandSample {
  palm: Vec2;
  vel: Vec2;
  tension: number;
  spread: number;
  fingers: number[];
  wiggle: number;
  /** Index and middle fingertips (signing space). */
  indexTip: Vec2;
  middleTip: Vec2;
}

export interface FrameSample {
  t: number;
  L: HandSample | null;
  R: HandSample | null;
  /** Mouth position, or a typical estimate when the face is not visible. */
  mouth: Vec2;
}

/** Typical mouth location in signing space when the face isn't tracked. */
export const DEFAULT_MOUTH: Vec2 = { x: 0, y: 1.3 };

function hand(h: HandFeatures | null): HandSample | null {
  if (!h) return null;
  return {
    palm: { x: h.palm.x, y: h.palm.y },
    vel: { ...h.velocity },
    tension: h.tension,
    spread: h.spread,
    fingers: h.fingers,
    wiggle: h.wiggle,
    indexTip: { x: h.tips[1].x, y: h.tips[1].y },
    middleTip: { x: h.tips[2].x, y: h.tips[2].y },
  };
}

export function toSample(f: FrameFeatures): FrameSample {
  return {
    t: f.t,
    L: hand(f.left),
    R: hand(f.right),
    mouth: f.face.mouth ? { x: f.face.mouth.x, y: f.face.mouth.y } : DEFAULT_MOUTH,
  };
}

/**
 * Feature vector for template matching (28 numbers). Values are scaled to
 * roughly 0..1 so one distance threshold works for all of them.
 * Per hand (13): present, palm x/y, velocity x/y, tension, spread, 5 finger
 * extensions, wiggle. Plus (2): index-tip-to-mouth distance per hand.
 */
export const VECTOR_WEIGHTS = (() => {
  const handW = [1.5, 1.2, 1.2, 0.8, 0.8, 1, 0.6, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8];
  return [...handW, ...handW, 1.2, 1.2];
})();

function handVec(h: HandSample | null): number[] {
  if (!h) return [0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0];
  const c = (v: number) => Math.max(0, Math.min(1, v));
  return [
    1,
    c(0.5 + h.palm.x / 4),
    c(0.5 + h.palm.y / 4),
    c(0.5 + h.vel.x / 8),
    c(0.5 + h.vel.y / 8),
    h.tension,
    h.spread,
    ...h.fingers,
    h.wiggle,
  ];
}

export function toVector(s: FrameSample): number[] {
  const md = (h: HandSample | null) =>
    h ? Math.min(1, Math.hypot(h.indexTip.x - s.mouth.x, h.indexTip.y - s.mouth.y) / 2) : 1;
  return [...handVec(s.L), ...handVec(s.R), md(s.L), md(s.R)];
}
