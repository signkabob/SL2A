/**
 * Brush implementations. Each brush draws ONE segment (from -> to) of a hand's
 * trail onto the persistent paint layer. Inputs are already in device pixels.
 *
 * Shared behaviours:
 *   organic (0..1)  1 = relaxed open hand -> soft, round, curved, jittery marks
 *                   0 = tense closed hand -> hard edges, straight facets, polygons
 *   speed (0..1)    width and stroke energy
 *   accel (0..1)    splatter amount
 *   texture (0..1)  grain / bristle noise (from mouth openness)
 */

import { hsla, type HSL } from './palette';
import type { Vec2 } from '../tracking/types';

export interface StrokeInput {
  ctx: CanvasRenderingContext2D;
  from: Vec2;
  to: Vec2;
  /** Fingertip positions (px) at `from` and `to`, thumb..pinky. */
  tipsFrom: Vec2[];
  tipsTo: Vec2[];
  width: number;
  color: HSL;
  organic: number;
  speed: number;
  accel: number;
  texture: number;
  spread: number;
  /** Device pixel ratio, to keep fine details crisp. */
  dpr: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Quantise a segment's direction to multiples of `step` radians (geometric look). */
function snapDirection(from: Vec2, to: Vec2, step: number): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: from.x + Math.cos(ang) * len, y: from.y + Math.sin(ang) * len };
}

/** Ink/paint droplets flung off fast, accelerating strokes. */
export function splatter(s: StrokeInput, alpha: number) {
  const n = Math.floor(s.accel * 10 * (0.5 + s.texture));
  if (n === 0) return;
  const { ctx } = s;
  const dx = s.to.x - s.from.x;
  const dy = s.to.y - s.from.y;
  const len = Math.hypot(dx, dy) || 1;
  for (let i = 0; i < n; i++) {
    // Thrown forward along the motion, scattered sideways.
    const fwd = rand(0.5, 3) * s.width;
    const side = rand(-1.5, 1.5) * s.width;
    const x = s.to.x + (dx / len) * fwd + (-dy / len) * side;
    const y = s.to.y + (dy / len) * fwd + (dx / len) * side;
    const r = rand(0.5, 2.2) * s.dpr * (0.5 + s.accel);
    ctx.fillStyle = hsla({ ...s.color, l: s.color.l + rand(-8, 8) }, alpha * rand(0.4, 1));
    ctx.beginPath();
    if (s.organic > 0.5) ctx.arc(x, y, r, 0, Math.PI * 2);
    else {
      // Tense hands fling angular shards instead of round drops.
      const a = rand(0, Math.PI * 2);
      ctx.moveTo(x + Math.cos(a) * r * 1.6, y + Math.sin(a) * r * 1.6);
      ctx.lineTo(x + Math.cos(a + 2.4) * r, y + Math.sin(a + 2.4) * r);
      ctx.lineTo(x + Math.cos(a - 2.4) * r, y + Math.sin(a - 2.4) * r);
      ctx.closePath();
    }
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// WATERCOLOR WASH: translucent stamped pigment blobs that pool when you hold
// still, with darker "dried edge" rings and soft blooms.
// ---------------------------------------------------------------------------
export function watercolor(s: StrokeInput) {
  const { ctx, from, to, width } = s;
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.min(18, Math.max(1, Math.ceil(len / (width * 0.35))));
  for (let i = 0; i < steps; i++) {
    const t = (i + 1) / steps;
    const x = from.x + (to.x - from.x) * t + rand(-0.15, 0.15) * width * s.organic;
    const y = from.y + (to.y - from.y) * t + rand(-0.15, 0.15) * width * s.organic;
    const r = width * rand(0.7, 1.25);
    const a = 0.05 + 0.04 * s.texture;

    if (s.organic > 0.45) {
      // Soft round wash: radial falloff + faint darker rim (pigment migrates to edges).
      const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
      g.addColorStop(0, hsla(s.color, a * 0.8));
      g.addColorStop(0.8, hsla(s.color, a));
      g.addColorStop(1, hsla({ ...s.color, l: s.color.l - 12 }, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Tense hand: hard-edged angular wash shards.
      ctx.fillStyle = hsla(s.color, a * 1.2);
      ctx.beginPath();
      const sides = 4 + Math.floor(rand(0, 3));
      const rot = rand(0, Math.PI);
      for (let k = 0; k < sides; k++) {
        const ang = rot + (k / sides) * Math.PI * 2;
        const rr = r * rand(0.7, 1);
        ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
      }
      ctx.closePath();
      ctx.fill();
    }
  }
  // Occasional dried edge ring.
  if (Math.random() < 0.12 + 0.2 * s.texture) {
    ctx.strokeStyle = hsla({ ...s.color, l: s.color.l - 18 }, 0.08);
    ctx.lineWidth = 1.2 * s.dpr;
    ctx.beginPath();
    ctx.arc(to.x, to.y, width * rand(0.8, 1.3), 0, Math.PI * 2);
    ctx.stroke();
  }
  splatter(s, 0.25);
}

// ---------------------------------------------------------------------------
// IMPASTO OIL: thick opaque bristle strokes with fake relief (a highlight line
// on one side, shadow on the other). Each fingertip also drags its own small
// bristle group, so the HANDSHAPE is legible in the texture.
// ---------------------------------------------------------------------------
function bristleStroke(s: StrokeInput, from: Vec2, to: Vec2, width: number, bristles: number) {
  const { ctx } = s;
  if (s.organic < 0.4) to = snapDirection(from, to, Math.PI / 8);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const nx = -dy / len;
  const ny = dx / len;
  ctx.lineCap = s.organic > 0.4 ? 'round' : 'butt';
  ctx.lineJoin = s.organic > 0.4 ? 'round' : 'miter';

  // Shadow and highlight give the paint "body".
  ctx.lineWidth = width * 1.05;
  ctx.strokeStyle = hsla({ ...s.color, l: s.color.l - 22 }, 0.5);
  ctx.beginPath();
  ctx.moveTo(from.x + nx * width * 0.12, from.y + ny * width * 0.12);
  ctx.lineTo(to.x + nx * width * 0.12, to.y + ny * width * 0.12);
  ctx.stroke();

  for (let b = 0; b < bristles; b++) {
    const off = ((b + 0.5) / bristles - 0.5) * width;
    const jitter = rand(-1, 1) * s.texture * width * 0.08;
    ctx.lineWidth = (width / bristles) * rand(1.2, 2.0);
    ctx.strokeStyle = hsla({ h: s.color.h + rand(-6, 6), s: s.color.s + rand(-8, 8), l: s.color.l + rand(-10, 10) }, 0.9);
    ctx.beginPath();
    ctx.moveTo(from.x + nx * (off + jitter), from.y + ny * (off + jitter));
    ctx.lineTo(to.x + nx * (off - jitter), to.y + ny * (off - jitter));
    ctx.stroke();
  }

  ctx.lineWidth = Math.max(1, width * 0.12);
  ctx.strokeStyle = hsla({ ...s.color, l: Math.min(96, s.color.l + 28) }, 0.55);
  ctx.beginPath();
  ctx.moveTo(from.x - nx * width * 0.35, from.y - ny * width * 0.35);
  ctx.lineTo(to.x - nx * width * 0.35, to.y - ny * width * 0.35);
  ctx.stroke();
}

export function impasto(s: StrokeInput) {
  const bristles = Math.round(6 + 8 * s.texture);
  bristleStroke(s, s.from, s.to, s.width, bristles);
  // Fingertips: splayed open hand = five distinct trails; fist = they collapse into the palm.
  const tipWidth = s.width * (0.25 + 0.25 * s.spread);
  for (let i = 0; i < s.tipsTo.length; i++) {
    bristleStroke(s, s.tipsFrom[i], s.tipsTo[i], tipWidth, 3);
  }
  splatter(s, 0.85);
}

// ---------------------------------------------------------------------------
// INK RIBBON: luminous calligraphic ribbon. A virtual flat nib at 45° makes
// strokes thick when moving across the nib and thin when moving along it.
// Additive blending ("lighter") makes overlapping ribbons glow.
// ---------------------------------------------------------------------------
const NIB_ANGLE = Math.PI / 4;

export function inkRibbon(s: StrokeInput) {
  const { ctx } = s;
  let { from, to } = s;
  if (s.organic < 0.4) to = snapDirection(from, to, Math.PI / 6);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;

  // Calligraphic width: |sin(direction − nib angle)|, blended with a round nib when relaxed.
  const dir = Math.atan2(dy, dx);
  const nib = Math.abs(Math.sin(dir - NIB_ANGLE));
  const w = s.width * (0.25 + 0.75 * (s.organic * 0.5 + (1 - s.organic * 0.5) * nib));
  const nx = (-dy / len) * w * 0.5;
  const ny = (dx / len) * w * 0.5;

  ctx.fillStyle = hsla(s.color, 0.22 + 0.1 * s.speed);
  ctx.beginPath();
  ctx.moveTo(from.x + nx, from.y + ny);
  ctx.lineTo(to.x + nx, to.y + ny);
  ctx.lineTo(to.x - nx, to.y - ny);
  ctx.lineTo(from.x - nx, from.y - ny);
  ctx.closePath();
  ctx.fill();

  // Bright core thread.
  ctx.strokeStyle = hsla({ ...s.color, l: Math.min(92, s.color.l + 30) }, 0.35);
  ctx.lineWidth = Math.max(1, w * 0.12);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();

  // Fine fingertip filaments.
  ctx.lineWidth = 0.8 * s.dpr;
  ctx.strokeStyle = hsla({ ...s.color, h: s.color.h + 20 }, 0.18 + 0.15 * s.texture);
  for (let i = 0; i < s.tipsTo.length; i++) {
    ctx.beginPath();
    ctx.moveTo(s.tipsFrom[i].x, s.tipsFrom[i].y);
    ctx.lineTo(s.tipsTo[i].x, s.tipsTo[i].y);
    ctx.stroke();
  }

  // Tense hands throw off angular shards.
  if (s.organic < 0.4 && Math.random() < 0.3 + s.accel) {
    ctx.fillStyle = hsla(s.color, 0.25);
    ctx.beginPath();
    const r = w * rand(0.6, 1.6);
    const a = rand(0, Math.PI * 2);
    ctx.moveTo(to.x + Math.cos(a) * r, to.y + Math.sin(a) * r);
    ctx.lineTo(to.x + Math.cos(a + 2.2) * r * 0.5, to.y + Math.sin(a + 2.2) * r * 0.5);
    ctx.lineTo(to.x + Math.cos(a - 2.2) * r * 0.5, to.y + Math.sin(a - 2.2) * r * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  splatter(s, 0.45);
}

export const BRUSHES = { watercolor, impasto, ink: inkRibbon } as const;
