/** The four elements the painting can summon. */
export type ElementId = 'fire' | 'water' | 'earth' | 'wind';

export const ELEMENT_IDS: ElementId[] = ['fire', 'water', 'earth', 'wind'];

/** Where a detection came from (for debugging / tuning only). */
export type DetectionSource = 'builtin' | 'taught' | 'cloud' | 'manual';

export interface ElementDetection {
  element: ElementId;
  /** 0..1 */
  confidence: number;
  source: DetectionSource;
  /** Signing-space point where the sign happened (null = unknown, e.g. cloud). */
  anchor: { x: number; y: number } | null;
}
