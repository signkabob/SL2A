/**
 * Prompt builder: signed phrase + style preset + mood -> art prompt.
 * Always asks for imagery only (no lettering), so recognised words never appear as text.
 */

import { STYLE_PRESETS, type Mood, type StyleId } from '../render/palette';

export interface PromptInput {
  /** What to paint: the newest sentence during a recording, the whole transcript at the end. */
  phrase: string;
  /** During a recording: the sentences before it, which stay in the picture around it. */
  earlier?: string;
  style: StyleId;
  mood: Mood;
  /** Scene composed by Gemini. It already covers the mood, movement, layout and context, so those are not repeated. */
  scene?: string;
  /** End of a recording: the signer's facial mood and hand movement, in words. */
  session?: { mood: string; motion: string } | null;
  /** Layout from where signs were placed, in plain words (used when Gemini did not compose the scene). */
  layout?: string;
  /** Painted from this text alone, with no picture to start from. */
  fromText?: boolean;
  /** Context the signer gave before recording (topic, setting, names), like an interpreter's briefing. */
  context?: string;
}

/**
 * Subject first, then style: image models weight the start of a prompt most, and a
 * long style clause in front of the phrase made them restyle the brushstrokes instead
 * of painting what was signed. The previous picture is described as a loose guide only.
 */
export function buildPrompt(p: PromptInput): string {
  const clean = (s?: string) => (s ?? '').trim().replace(/[.!?]+$/, '');
  const phrase = clean(p.phrase);
  const scene = p.scene?.trim();
  const style = STYLE_PRESETS[p.style];
  const tone: string[] = [];
  if (!scene) {
    if (p.layout) tone.push(`layout, as placed by the signer: ${p.layout}`);
    if (p.session?.mood || p.session?.motion) {
      if (p.session.mood) tone.push(`mood: ${p.session.mood}`);
      if (p.session.motion) tone.push(`energy and form: ${p.session.motion}`);
    } else {
      // Nothing measured over the recording yet: the current expression.
      if (p.mood.temperature > 0.3) tone.push('warm golden palette');
      else if (p.mood.temperature < -0.3) tone.push('cool blue and violet palette');
      if (p.mood.texture > 0.5) tone.push('energetic, turbulent');
      if (p.mood.contrast > 0.5) tone.push('dramatic lighting');
    }
  }
  const tail = [...tone, style.finish, 'no text, no letters, no words, no watermark'].join(', ');

  if (!scene && !phrase) {
    // Nothing signed yet.
    return `${style.prompt} of an abstract gestural composition of flowing motion, ${tail}`;
  }
  const all = p.fromText && /[.!?]\s+\S/.test(phrase) ? 'one scene that shows all of this' : 'the scene this describes';
  const subject = clean(scene) || `${all}, shown literally: ${phrase}`;
  const earlier = !scene && clean(p.earlier) ? ` Around it, still in the scene: ${clean(p.earlier)}.` : '';
  const context = !scene && clean(p.context) ? ` Setting and context: ${clean(p.context)}.` : '';
  return (
    `${style.prompt} clearly depicting ${subject}.${earlier}${context} ` +
    (p.fromText
      ? 'Concrete, recognizable subjects that fill the picture. '
      : 'Concrete, recognizable subjects; the existing picture is only a loose guide for colour and layout. ') +
    tail
  );
}

/**
 * The newest sentences that fit in about `maxWords` words, in signing order (at least
 * one). Naming everything ever signed in each live prompt blurs the picture.
 */
export function recentSentences(sentences: string[], maxWords: number): string {
  const out: string[] = [];
  let words = 0;
  for (let i = sentences.length - 1; i >= 0; i--) {
    words += sentences[i].split(/\s+/).filter(Boolean).length;
    if (out.length && words > maxWords) break;
    out.unshift(sentences[i]);
  }
  return out.join(' ');
}
