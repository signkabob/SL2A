/**
 * SCENE COMPOSER: the end-of-recording step that combines everything into one scene.
 *
 *   what was signed      Sign-Speak phrases, with when each was signed
 *   where it was placed  hand holds in signing space (PlacementTracker)
 *   how it was signed    facial mood + hand movement (SessionSummary)
 *
 * With a Gemini key, Gemini writes one scene description from all of it,
 * including the layout ("two towers, one in the left foreground, the other far
 * in the right background"). Without one, the layout is added in plain words.
 */

import { describeLabel, sceneLabel, type Placement, type PlacementLabel } from '../tracking/placement';

export interface SignedPhrase {
  text: string;
  /** When it was signed (performance.now() ms), from Sign-Speak's segment times; null if unknown. */
  span: { t0: number; t1: number } | null;
  /** When the phrase became final. */
  lockedAt: number;
}

export interface PlacedSign {
  p: Placement;
  l: PlacementLabel;
}

/** Which phrase each placement belongs to (index into phrases, or -1). */
export function assignPlacements(phrases: SignedPhrase[], placed: PlacedSign[]): number[] {
  const slack = 500;
  return placed.map(({ p }) => {
    const byTime = phrases.findIndex((ph) => ph.span && p.t >= ph.span.t0 - slack && p.t <= ph.span.t1 + slack);
    if (byTime >= 0) return byTime;
    // No timing: a sign belongs to the first phrase that became final after it.
    return phrases.findIndex((ph) => !ph.span && ph.lockedAt >= p.t);
  });
}

const sec = (t: number, t0: number) => `${Math.max(0, (t - t0) / 1000).toFixed(1)} s`;

/** Gemini instruction: write one scene from the words, the placements and the mood. */
export function composeInstruction(
  phrases: SignedPhrase[],
  placed: PlacedSign[],
  mood: { mood: string; motion: string } | null,
  recStart: number,
  context = '',
): string {
  const lines = [
    'A Deaf signer just signed in American Sign Language. Sign-Speak recognised the English below. ASL places ' +
      'people and things in the space around the signer; the hand placements below were measured from their body, ' +
      "from the signer's own viewpoint: their left is the scene's left, a hand held close to the body is the " +
      'foreground, an outstretched arm places a thing further back, and high placements are high up.',
    ...(context.trim()
      ? [
          '',
          `Context the signer gave beforehand (topic, setting, names): ${context.trim()}`,
          'Like an interpreter, use it to understand what was signed: recognition can mistake one sign for a ' +
            'similar-looking one, so where a word makes little sense in this context, read it as the likely intended ' +
            'word. Set the scene in this context.',
        ]
      : ['Automatic recognition can mistake one sign for another: where a word clearly makes no sense, read it as the likely intended word.']),
    '',
    'What was signed (seconds from the start):',
    ...phrases.map((ph) => `- ${ph.span ? `${sec(ph.span.t0, recStart)} to ${sec(ph.span.t1, recStart)}` : `final at ${sec(ph.lockedAt, recStart)}`}: "${ph.text}"`),
  ];
  if (placed.length) {
    lines.push('', 'Where the hands placed things:', ...placed.map(({ p, l }) => `- ${sec(p.t, recStart)}, ${p.hand} hand: ${describeLabel(l)}`));
  } else {
    lines.push('', 'No clear placements in space were detected.');
  }
  if (mood?.mood) lines.push('', `Facial expression over the recording: ${mood.mood}.`);
  if (mood?.motion) lines.push(`Hand movement over the recording: ${mood.motion}.`);
  lines.push(
    '',
    'Match each placement to the thing being signed at that moment (repeated placements of one sign mean several ' +
      'of that thing, e.g. two towers in two places). Then describe ONE picture of the scene for an image model: ' +
      'name the concrete subjects, say where each one is in the picture (left/right, foreground/background, high/low), ' +
      'and let the expression and movement set the mood, light and colour. Ignore placements that clearly do not ' +
      'locate anything. ' +
      'Keep to what was signed: include every person, animal, thing and action, with its number and colour, and ' +
      'invent no others. If the signer corrected something, show the correction only. ' +
      'Do not name an art style or medium: that is chosen separately. ' +
      'The image model draws any word it takes for writing, so never put anything in quotation marks, never give ' +
      'people\'s names (describe the person instead), and never mention text, letters or writing, not even to say ' +
      'there is none. Describe things that usually carry writing (signs, books, screens, shops, clothes) as plain ' +
      'and unmarked. Show sign language as people talking with their hands. ' +
      'At most 110 words, one paragraph, without explanations.',
  );
  return lines.join('\n');
}

/** Plain-words layout for a prompt without Gemini (never quoted): 'two towers at the left foreground and right background, high up'. */
export function plainLayout(phrases: SignedPhrase[], placed: PlacedSign[]): string {
  if (!placed.length) return '';
  const owner = assignPlacements(phrases, placed);
  const groups = new Map<number, string[]>();
  placed.forEach(({ l }, i) => {
    const g = groups.get(owner[i]) ?? [];
    const s = sceneLabel(l);
    if (!g.includes(s)) g.push(s);
    groups.set(owner[i], g);
  });
  return [...groups.entries()]
    .map(([i, where]) => (i >= 0 ? `${phrases[i].text.trim().replace(/[.!?]+$/, '')} at the ${where.join(' and ')}` : `things placed at the ${where.join(' and ')}`))
    .join('; ');
}
