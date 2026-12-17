/**
 * Art-style presets and the colour model that maps features -> paint colour.
 *
 *   hand side        -> base hue family (left/right hands get related hues)
 *   signing zone     -> high = lighter/airier, low = deeper/earthier, side = accent hue
 *   brow raise/furrow-> colour TEMPERATURE (raise = warm, furrow = cool)
 *   head tilt        -> lighting CONTRAST (lightness pushed away from the paper)
 *   mouth openness   -> TEXTURE intensity (returned separately, used by brushes)
 *   energy           -> saturation
 *   semantic stream  -> slow global hue drift + valence warmth (never text)
 */

import type { SemanticState } from '../semantic/semanticModulator';
import type { FaceFeatures, HandFeatures } from '../tracking/types';

export type StyleId = 'watercolor' | 'impasto' | 'ink';

export interface StylePreset {
  id: StyleId;
  name: string;
  /** Paper / canvas ground colour. */
  paper: string;
  /** Lightness of the paper (0..100), used for contrast direction. */
  paperLightness: number;
  /** Strength of the paper grain texture, 0..1. */
  grain: number;
  /** Compositing used when laying paint down. */
  composite: GlobalCompositeOperation;
  hues: { left: number; right: number };
  saturation: number;
  lightness: number;
  /** Base brush width as a fraction of the canvas' smaller dimension. */
  baseWidth: number;
}

export const STYLE_PRESETS: Record<StyleId, StylePreset> = {
  watercolor: {
    id: 'watercolor',
    name: 'Watercolor Wash',
    paper: '#f4efe4',
    paperLightness: 94,
    grain: 0.5,
    composite: 'multiply',
    hues: { left: 200, right: 335 },
    saturation: 62,
    lightness: 58,
    baseWidth: 0.05,
  },
  impasto: {
    id: 'impasto',
    name: 'Impasto Oil',
    paper: '#2a2420',
    paperLightness: 14,
    grain: 0.35,
    composite: 'source-over',
    hues: { left: 28, right: 48 },
    saturation: 70,
    lightness: 55,
    baseWidth: 0.03,
  },
  ink: {
    id: 'ink',
    name: 'Ink Ribbon',
    paper: '#0e0d17',
    paperLightness: 6,
    grain: 0.2,
    composite: 'lighter',
    hues: { left: 185, right: 290 },
    saturation: 85,
    lightness: 52,
    baseWidth: 0.022,
  },
};

export interface HSL {
  h: number;
  s: number;
  l: number;
}

export const hsla = (c: HSL, a: number) =>
  `hsla(${((c.h % 360) + 360) % 360},${Math.max(0, Math.min(100, c.s))}%,${Math.max(0, Math.min(100, c.l))}%,${a})`;

/** Rotate hue a toward hue b by fraction t along the shortest arc. */
export function mixHue(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return a + d * t;
}

const WARM_HUE = 28;
const COOL_HUE = 215;

/** The global "mood" shared by all strokes this frame. */
export interface Mood {
  /** −1 cool … +1 warm. */
  temperature: number;
  /** 0..1 lighting contrast. */
  contrast: number;
  /** 0..1 texture intensity. */
  texture: number;
}

export function computeMood(face: FaceFeatures, sem: SemanticState): Mood {
  const temperature = Math.max(-1, Math.min(1, (face.browRaise - face.browFurrow) * 1.6 + sem.valence * 0.5));
  const contrast = Math.min(1, Math.abs(face.headTilt) / 0.35);
  const texture = Math.min(1, face.mouthOpen * 1.4 + sem.arousal * 0.3);
  return { temperature, contrast, texture };
}

/** Optional element colour pulled into every stroke while an element is active. */
export type ElementTint = { h: number; s: number; l: number; w: number } | null;

export function strokeColor(
  hand: HandFeatures,
  preset: StylePreset,
  mood: Mood,
  sem: SemanticState,
  energy: number,
  tint: ElementTint = null,
): HSL {
  let h = preset.hues[hand.side];
  let s = preset.saturation;
  let l = preset.lightness;

  // Signing zone.
  switch (hand.zone) {
    case 'high':
      l += 12;
      h = mixHue(h, 50, 0.2);
      break;
    case 'low':
      l -= 12;
      s -= 10;
      h = mixHue(h, 15, 0.2);
      break;
    case 'side-left':
    case 'side-right':
      h += 40;
      break;
  }

  // Semantic drift (only when the cloud layer is active).
  if (sem.active) h = mixHue(h, sem.hueShift, 0.35 * sem.wash);

  // Temperature from brows (+ semantic valence).
  h = mixHue(h, mood.temperature >= 0 ? WARM_HUE : COOL_HUE, Math.abs(mood.temperature) * 0.5);

  // Contrast pushes lightness away from the paper.
  const away = preset.paperLightness > 50 ? -1 : 1;
  l += away * mood.contrast * 15;

  s += energy * 20;

  // Active element (fire/water/earth/wind) pulls the whole palette toward it.
  if (tint) {
    const k = Math.min(0.85, tint.w);
    h = mixHue(h, tint.h, k);
    s += (tint.s - s) * k;
    l += (tint.l - l) * k * 0.7;
  }
  return { h, s, l };
}
