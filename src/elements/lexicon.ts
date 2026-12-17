/**
 * Cloud path: recognised English words -> element. Used only to pick an element;
 * the words are discarded immediately and never displayed.
 */
import type { RecognitionResult } from '../semantic/signSpeakClient';
import type { ElementDetection, ElementId } from './types';

const LEXICON: Record<ElementId, string[]> = {
  fire: ['fire', 'fires', 'flame', 'flames', 'burn', 'burning', 'blaze', 'campfire', 'hot', 'heat', 'lava'],
  water: ['water', 'ocean', 'sea', 'river', 'lake', 'rain', 'wave', 'waves', 'wet', 'swim', 'drink', 'flood'],
  earth: ['earth', 'ground', 'dirt', 'soil', 'land', 'rock', 'rocks', 'stone', 'mountain', 'mud', 'sand', 'world'],
  wind: ['wind', 'windy', 'air', 'breeze', 'blow', 'blowing', 'storm', 'tornado', 'gust', 'breath'],
};

const WORD_TO_ELEMENT = new Map<string, ElementId>();
for (const [el, words] of Object.entries(LEXICON) as [ElementId, string[]][]) words.forEach((w) => WORD_TO_ELEMENT.set(w, el));

/** Returns element detections found in a recognition result (no text retained). */
export function elementsFromRecognition(result: RecognitionResult): ElementDetection[] {
  const out: ElementDetection[] = [];
  for (const p of result.prediction) {
    const conf = p.confidence ?? 0.5;
    // Interim results count only when confident; locked results always count.
    if (!p.finished && conf < 0.6) continue;
    for (const tok of p.prediction.toLowerCase().split(/[^a-z]+/)) {
      const el = WORD_TO_ELEMENT.get(tok);
      if (el) out.push({ element: el, confidence: conf, source: 'cloud', anchor: null });
    }
  }
  return out;
}
