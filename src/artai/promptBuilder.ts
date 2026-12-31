/**
 * Prompt builder: signed phrase + style preset + mood -> art prompt.
 * Always asks for imagery only (no lettering), so recognised words never appear as text.
 */

import type { Mood, StyleId } from '../render/palette';

const STYLE: Record<StyleId, string> = {
  watercolor: 'loose expressive watercolor painting, soft bleeding washes, granulating pigment, textured paper',
  impasto: 'thick impasto oil painting, bold palette-knife strokes, rich layered paint',
  ink: 'sumi-e ink wash painting, dynamic sweeping brushwork, splattered ink, rice paper',
};

export interface PromptInput {
  phrase: string;
  style: StyleId;
  mood: Mood;
  /** Optional richer scene description from the Gemini prompt enhancer. */
  scene?: string;
  /** End of a recording: the signer's facial mood and hand movement, in words. */
  session?: { mood: string; motion: string } | null;
  /** Layout from where signs were placed, in plain words (used when Gemini did not compose the scene). */
  layout?: string;
  /** Context the signer gave before recording (topic, setting, names), like an interpreter's briefing. */
  context?: string;
}

/**
 * Subject first, then style: image models weight the start of a prompt most, and a
 * long style clause in front of the phrase made them restyle the brushstrokes instead
 * of painting what was signed. The live strokes are described as a loose guide only.
 */
export function buildPrompt(p: PromptInput): string {
  const phrase = p.phrase.trim().replace(/[.!?]+$/, '');
  const mood: string[] = [];
  if (p.mood.temperature > 0.3) mood.push('warm golden palette');
  else if (p.mood.temperature < -0.3) mood.push('cool blue and violet palette');
  if (p.mood.texture > 0.5) mood.push('energetic, turbulent');
  if (p.mood.contrast > 0.5) mood.push('dramatic lighting');
  const session: string[] = [];
  if (p.layout) session.push(`layout, as placed by the signer: ${p.layout}`);
  if (p.session?.mood) session.push(`emotional tone from the signer's face: ${p.session.mood}`);
  if (p.session?.motion) session.push(`energy and form from the signer's hands: ${p.session.motion}`);
  const tail = [...session, ...mood, 'painterly fine art', 'no text, no letters, no words, no watermark'].join(', ');

  if (!p.scene?.trim() && !phrase) {
    // Nothing signed yet: let the strokes lead.
    return `a ${STYLE[p.style]} of an abstract gestural composition of flowing motion, ${tail}`;
  }
  const subject = p.scene?.trim() || `the scene this describes, shown literally: ${phrase}`;
  // Gemini's scene already took the context into account; otherwise name it as the setting.
  const context = !p.scene?.trim() && p.context?.trim() ? ` Setting and context: ${p.context.trim().replace(/[.!?]+$/, '')}.` : '';
  return (
    `a ${STYLE[p.style]} clearly depicting ${subject}.${context} ` +
    'Concrete, recognizable figurative subjects in a complete scene; the existing marks are only a loose guide for colour and layout. ' +
    tail
  );
}

/** Instruction for the optional Gemini text model that rewrites a signed phrase into a scene. */
export function enhancerInstruction(phrase: string): string {
  return (
    'You turn short phrases recognised from American Sign Language (English sentences, sometimes in gloss form ' +
    'such as "ME LOVE OCEAN") into a single vivid visual scene for a painter. Name the concrete people, animals, ' +
    'objects and places to paint. Reply with ONE line of at most 30 words: only imagery, colours and motion; ' +
    'no quotes, no lettering, no explanations.' +
    `\nPhrase: ${phrase}`
  );
}
