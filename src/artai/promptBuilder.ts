/**
 * Prompt builder: signed phrase + style preset + mood -> art prompt.
 *
 * The picture must never contain writing. FLUX.2 has no negative prompts: naming what to
 * leave out ("no text, no letters") can put it in, and words in quotation marks are drawn
 * as lettering. So prompts never mention text and never quote; they ask for clean surfaces.
 * https://docs.bfl.ai/guides/prompting_guide_t2i_negative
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

/** Words as an image model may see them: nothing it would take for lettering to draw. */
export function forPicture(text?: string): string {
  return (text ?? '')
    .replace(/["“”„«»]/g, '')
    .replace(/(^|[\s(])['‘]([^'’]+)['’](?=$|[\s.,;:!?)])/g, '$1$2')
    // Names would become labels: a list of them (context), and introductions.
    .replace(/\bnames?\s*:[^;.\n]*[;.]?/gi, ' ')
    .replace(/\bmy name(?:['’]s| is)\s+[\w'’-]+/gi, 'I introduce myself')
    .replace(/\b(?:his|her|their) name(?:['’]s| is)\s+[\w'’-]+/gi, 'a person')
    .replace(/['’]s name(?:['’]s| is)\s+[\w'’-]+/gi, ' is here')
    .replace(/\b(?:American )?sign language\b|\bASL\b/gi, 'talking with the hands')
    .replace(/\s+/g, ' ')
    .trim();
}

const WRITING = '(?:text|letters?|lettering|words?|writing|captions?|labels?|watermarks?)';
/** "…, with no text or letters" in Gemini's scene: mentioning it is enough to get some. */
const NO_WRITING = new RegExp(
  `[,;]?\\s*(?:\\b(?:with|and|has|have|there (?:is|are))\\s+)?\\b(?:no|without|free of|devoid of)\\s+(?:any\\s+)?(?:visible\\s+)?${WRITING}(?:\\s*(?:,|\\bor\\b|\\band\\b|\\bnor\\b)+\\s*(?:no\\s+)?${WRITING})*`,
  'gi',
);

/**
 * Subject first, then style: image models weight the start of a prompt most, and a
 * long style clause in front of the phrase made them restyle the brushstrokes instead
 * of painting what was signed. The previous picture is described as a loose guide only.
 */
export function buildPrompt(p: PromptInput): string {
  const clean = (s?: string) => forPicture(s).replace(/[\s.!?;,]+$/, '');
  const phrase = clean(p.phrase);
  const scene = clean(p.scene?.replace(NO_WRITING, ''));
  const style = STYLE_PRESETS[p.style];
  const tone: string[] = [];
  if (!scene) {
    if (p.layout) tone.push(`arranged with ${clean(p.layout)}`);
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
  const tail = [...tone, style.finish, 'clean, unmarked surfaces everywhere'].join(', ');

  if (!scene && !phrase) {
    // Nothing signed yet.
    return `${style.prompt} of an abstract gestural composition of flowing motion, ${tail}`;
  }
  const all = p.fromText && /[.!?]\s+\S/.test(phrase) ? 'one scene in which all of this happens together' : 'a scene in which this happens';
  const subject = scene || `${all}: ${phrase}`;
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
