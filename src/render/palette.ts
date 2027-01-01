/**
 * ART STYLES: everything about a style in one place (its picture is in ui/styleThumbs.ts),
 * plus the MOOD that tints the empty paper and the prompt:
 *
 *   brow raise/furrow -> colour TEMPERATURE (raise = warm, furrow = cool)
 *   head tilt         -> lighting CONTRAST
 *   mouth openness    -> TEXTURE intensity
 */

import type { SemanticState } from '../semantic/semanticModulator';
import type { FaceFeatures } from '../tracking/types';

export type StyleId =
  | 'watercolor'
  | 'impasto'
  | 'ink'
  | 'render3d'
  | 'clay'
  | 'lowpoly'
  | 'papercut'
  | 'anime'
  | 'comic'
  | 'pixel'
  | 'glass'
  | 'pencil';

export interface StylePreset {
  id: StyleId;
  name: string;
  /** What the art AI is asked for, with its article: "a …". */
  prompt: string;
  /** Closing quality words of the prompt. */
  finish: string;
  /** Empty-canvas colour (also the first image the art AI starts from). */
  paper: string;
  /** Lightness of the paper (0..100). */
  paperLightness: number;
  /** Strength of the paper grain texture, 0..1. */
  grain: number;
}

const PAINTERLY = 'painterly fine art';

const PRESETS: StylePreset[] = [
  {
    id: 'watercolor',
    name: 'Watercolor',
    prompt: 'a loose expressive watercolor painting, soft bleeding washes, granulating pigment, textured paper',
    finish: PAINTERLY,
    paper: '#f4efe4',
    paperLightness: 94,
    grain: 0.5,
  },
  {
    id: 'impasto',
    name: 'Oil',
    prompt: 'a thick impasto oil painting, bold palette-knife strokes, rich layered paint',
    finish: PAINTERLY,
    paper: '#2a2420',
    paperLightness: 14,
    grain: 0.35,
  },
  {
    id: 'ink',
    name: 'Ink',
    prompt: 'an expressive black ink wash painting, dynamic sweeping brushwork, splattered ink, soft grey tones, textured paper',
    finish: PAINTERLY,
    paper: '#f3efe6',
    paperLightness: 94,
    grain: 0.4,
  },
  {
    id: 'render3d',
    name: '3D Render',
    prompt: 'a cinematic 3D render, realistic detailed materials, soft global illumination, real depth',
    finish: 'high-end film-quality 3D render, natural lighting',
    paper: '#dce8f4',
    paperLightness: 92,
    grain: 0,
  },
  {
    id: 'clay',
    name: 'Clay',
    prompt: 'a handmade claymation scene, soft modelling-clay figures with visible fingerprints, miniature stop-motion set',
    finish: 'tactile clay texture, warm studio lighting',
    paper: '#efdcc8',
    paperLightness: 88,
    grain: 0.2,
  },
  {
    id: 'lowpoly',
    name: 'Low-Poly',
    prompt: 'a low-poly 3D render, faceted triangular geometry, flat-shaded clean colours',
    finish: 'crisp geometric 3D render, soft lighting',
    paper: '#d7e6ea',
    paperLightness: 90,
    grain: 0,
  },
  {
    id: 'papercut',
    name: 'Paper Cut-Out',
    prompt: 'a layered paper cut-out diorama, crisp cut edges, coloured card stock, soft shadows between the layers',
    finish: 'handcrafted paper art, gentle side lighting',
    paper: '#f3ead9',
    paperLightness: 92,
    grain: 0.4,
  },
  {
    id: 'anime',
    name: 'Anime',
    prompt: 'an anime-style illustration, clean line art, cel shading, luminous sky, vivid colour',
    finish: 'detailed hand-drawn animation background',
    paper: '#d9ecfb',
    paperLightness: 92,
    grain: 0,
  },
  {
    id: 'comic',
    name: 'Comic Book',
    prompt: 'a bold ink illustration, thick black outlines, halftone dots, flat vivid colours, dramatic angle',
    finish: 'one full-bleed picture, strong shapes',
    paper: '#fff6dc',
    paperLightness: 95,
    grain: 0.2,
  },
  {
    id: 'pixel',
    name: 'Pixel Art',
    prompt: 'a 16-bit pixel art scene, crisp square pixels, limited colour palette',
    finish: 'retro pixel-art look',
    paper: '#1d2140',
    paperLightness: 18,
    grain: 0,
  },
  {
    id: 'glass',
    name: 'Stained Glass',
    prompt: 'a stained glass window, jewel-coloured glass pieces, thick black lead lines, light glowing through',
    finish: 'ornate cathedral craftsmanship',
    paper: '#14131f',
    paperLightness: 8,
    grain: 0.1,
  },
  {
    id: 'pencil',
    name: 'Pencil Sketch',
    prompt: 'a detailed graphite pencil sketch, fine cross-hatching, soft shading, white drawing paper',
    finish: 'hand-drawn monochrome sketch',
    paper: '#f7f5f0',
    paperLightness: 96,
    grain: 0.5,
  },
];

export const STYLE_PRESETS = Object.fromEntries(PRESETS.map((s) => [s.id, s])) as Record<StyleId, StylePreset>;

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
