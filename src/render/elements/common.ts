/** Shared types and helpers for the element effect layers. */
import type { HandSide, Vec2 } from '../../tracking/types';

/** A tracked hand converted to canvas pixels for this frame. */
export interface HandPx {
  side: HandSide;
  palm: Vec2;
  /** Palm on the previous frame (null when the hand just appeared). */
  prevPalm: Vec2 | null;
  tips: Vec2[];
  /** Palm velocity in px/s (screen space, y down). */
  vel: Vec2;
  /** 0..1 normalised speed. */
  speed: number;
  /** 0 = fist … 1 = open hand. */
  open: number;
}

export interface FxFrame {
  /** Animated, cleared-every-frame effects canvas (on top of the painting). */
  ctx: CanvasRenderingContext2D;
  /** The persistent painting: elements leave residue marks here. */
  paint: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Size scale: 1 at a 900 px short side. */
  s: number;
  t: number;
  dt: number;
  hands: HandPx[];
  /** 0..1 strength of this element right now. */
  presence: number;
  /** True when the paper is light (watercolor), to choose readable colours. */
  lightPaper: boolean;
}

export interface ElementLayer {
  /** Summon burst at `anchor` (px). */
  trigger(anchor: Vec2, strength: number, f: FxFrame): void;
  /** Animate + draw onto f.ctx, leave residue on f.paint. Called every frame. */
  update(f: FxFrame): void;
  /** Ambient tint drawn on the background canvas. */
  ambience(bg: CanvasRenderingContext2D, w: number, h: number, presence: number, t: number): void;
  resize(w: number, h: number, s: number): void;
  clear(): void;
}

export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Pre-render a soft radial "glow" sprite. Drawing a cached sprite with
 * drawImage is far cheaper than creating a gradient per particle.
 */
export function glowSprite(stops: [number, string][], size = 64): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** Cheap deterministic 1D value noise in [-1, 1]. */
export function noise1(x: number, seed = 0): number {
  const h = (n: number) => {
    const v = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  };
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}
