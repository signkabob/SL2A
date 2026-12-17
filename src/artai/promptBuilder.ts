/**
 * Prompt builder: signed phrase + active element + style preset + mood -> art prompt.
 * Always asks for imagery only (no lettering), so recognised words never appear as text.
 */

import type { ElementId } from '../elements/types';
import type { Mood, StyleId } from '../render/palette';

const STYLE: Record<StyleId, string> = {
  watercolor: 'loose expressive watercolor painting, soft bleeding washes, granulating pigment, textured paper',
  impasto: 'thick impasto oil painting, bold palette-knife strokes, rich layered paint',
  ink: 'sumi-e ink wash painting, dynamic sweeping brushwork, splattered ink, rice paper',
};

const ELEMENT: Record<ElementId, string> = {
  fire: 'roaring flames and glowing embers, heat shimmer',
  water: 'surging waves and flowing water, spray and ripples',
  earth: 'rising stone, cracked earth and rocky ground, dust',
  wind: 'swirling wind currents, gusting air and drifting leaves',
};

export interface PromptInput {
  phrase: string;
  element: ElementId | null;
  style: StyleId;
  mood: Mood;
  /** Optional richer scene description from the Gemini prompt enhancer. */
  scene?: string;
}

export function buildPrompt(p: PromptInput): string {
  const subject = p.scene?.trim() || (p.phrase.trim() ? `an evocative scene expressing "${p.phrase.trim().toLowerCase()}"` : 'an abstract gestural composition of flowing motion');
  const parts = [`${STYLE[p.style]} of ${subject}`];
  if (p.element) parts.push(ELEMENT[p.element]);
  if (p.mood.temperature > 0.3) parts.push('warm golden palette');
  else if (p.mood.temperature < -0.3) parts.push('cool blue and violet palette');
  if (p.mood.texture > 0.5) parts.push('energetic, turbulent');
  if (p.mood.contrast > 0.5) parts.push('dramatic lighting');
  parts.push('painterly, fine art, no text, no letters, no words, no watermark');
  return parts.join(', ');
}

/** Instruction for the optional Gemini text model that rewrites ASL gloss into a scene. */
export function enhancerInstruction(phrase: string, element: ElementId | null): string {
  return (
    'You turn short phrases recognised from American Sign Language (often in gloss form, e.g. "ME LOVE OCEAN") ' +
    'into a single vivid visual scene description for a painter. Reply with ONE line of at most 30 words: ' +
    'only concrete imagery, colours and motion; no quotes, no lettering, no explanations.' +
    (element ? ` The scene should feature ${ELEMENT[element]}.` : '') +
    `\nPhrase: ${phrase}`
  );
}
