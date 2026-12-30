/**
 * SESSION SUMMARY: accumulates MediaPipe readings over one recording and turns
 * them into words for the final art prompt.
 *
 *   facial mood     averages of smile, frown, brow raise/furrow, mouth openness
 *                   and head tilt over the frames where a face was seen
 *   hand movement   average and peak movement energy, hand tension, two-hand
 *                   symmetry, where in signing space the hands spent their time
 *                   (high / low / to the side) and finger flutter
 *
 * Only these averages are kept: no landmarks or video are stored.
 */

import type { FrameFeatures, HandFeatures } from './types';

/** Thresholds on the session averages (all features are 0..1). Tune here. */
const T = {
  smile: 0.3,
  frown: 0.2,
  furrow: 0.3,
  raise: 0.35,
  mouth: 0.3,
  tilt: 0.15, // radians
  energyHigh: 0.35,
  energyLow: 0.12,
  tenseHigh: 0.6,
  tenseLow: 0.3,
  symmetry: 0.55,
  zoneShare: 0.4,
  sideShare: 0.3,
  wiggle: 0.35,
};

export interface SessionDescription {
  /** e.g. "joyful, warm" */
  mood: string;
  /** e.g. "fast, energetic sweeping movement; relaxed, flowing organic forms" */
  motion: string;
  /** Numbers behind the words, for the debug overlay. */
  stats: Record<string, number>;
}

export class SessionSummary {
  private faceN = 0;
  private face = { smile: 0, frown: 0, raise: 0, furrow: 0, mouth: 0, tilt: 0 };
  private frames = 0;
  private handFrames = 0;
  private energy = 0;
  private energyPeak = 0;
  private handN = 0;
  private tension = 0;
  private wiggle = 0;
  private twoHandN = 0;
  private symmetry = 0;
  private zones = { high: 0, low: 0, side: 0, neutral: 0 };

  reset(): void {
    Object.assign(this, new SessionSummary());
  }

  add(f: FrameFeatures): void {
    this.frames++;
    if (f.face.present) {
      this.faceN++;
      this.face.smile += f.face.smile;
      this.face.frown += f.face.frown;
      this.face.raise += f.face.browRaise;
      this.face.furrow += f.face.browFurrow;
      this.face.mouth += f.face.mouthOpen;
      this.face.tilt += Math.abs(f.face.headTilt);
    }
    const hands = [f.left, f.right].filter((h): h is HandFeatures => !!h);
    if (!hands.length) return;
    this.handFrames++;
    this.energy += f.energy;
    this.energyPeak = Math.max(this.energyPeak, f.energy);
    for (const h of hands) {
      this.handN++;
      this.tension += h.tension;
      this.wiggle += h.wiggle;
      if (h.zone === 'high') this.zones.high++;
      else if (h.zone === 'low') this.zones.low++;
      else if (h.zone === 'side-left' || h.zone === 'side-right') this.zones.side++;
      else this.zones.neutral++;
    }
    if (hands.length === 2) {
      this.twoHandN++;
      this.symmetry += f.symmetry;
    }
  }

  /** Words for the prompt, or null if MediaPipe saw neither a face nor hands. */
  describe(): SessionDescription | null {
    if (!this.faceN && !this.handFrames) return null;
    const avg = (v: number, n: number) => (n ? v / n : 0);
    const fa = {
      smile: avg(this.face.smile, this.faceN),
      frown: avg(this.face.frown, this.faceN),
      raise: avg(this.face.raise, this.faceN),
      furrow: avg(this.face.furrow, this.faceN),
      mouth: avg(this.face.mouth, this.faceN),
      tilt: avg(this.face.tilt, this.faceN),
    };
    const energy = avg(this.energy, this.handFrames);
    const tension = avg(this.tension, this.handN);
    const wiggle = avg(this.wiggle, this.handN);
    const symmetry = avg(this.symmetry, this.twoHandN);
    const share = (k: keyof typeof this.zones) => avg(this.zones[k], this.handN);

    const mood: string[] = [];
    if (this.faceN) {
      if (fa.smile > T.smile) mood.push('joyful, warm and bright');
      if (fa.frown > T.frown) mood.push('sorrowful, muted and melancholic');
      if (fa.furrow > T.furrow) mood.push('intense and serious, deep shadows');
      if (fa.raise > T.raise) mood.push('full of wonder and surprise, luminous');
      if (fa.mouth > T.mouth) mood.push('expressive and exclamatory');
      if (fa.tilt > T.tilt) mood.push('dramatic, dynamic angles');
      if (!mood.length) mood.push('calm and composed');
    }

    const motion: string[] = [];
    if (this.handFrames) {
      if (energy > T.energyHigh || this.energyPeak > 0.85) motion.push('fast, energetic, sweeping movement');
      else if (energy < T.energyLow) motion.push('slow, gentle, deliberate movement');
      else motion.push('steady, flowing movement');
      if (tension > T.tenseHigh) motion.push('tense, angular, sharp-edged forms');
      else if (tension < T.tenseLow) motion.push('relaxed, open, organic forms');
      if (this.twoHandN > 10 && symmetry > T.symmetry) motion.push('balanced, symmetrical composition');
      if (share('high') > T.zoneShare) motion.push('rising, uplifted, skyward composition');
      else if (share('low') > T.zoneShare) motion.push('grounded, earthy, low composition');
      if (share('side') > T.sideShare) motion.push('wide, expansive composition');
      if (wiggle > T.wiggle) motion.push('flickering, shimmering detail');
    }

    return {
      mood: mood.join('; '),
      motion: motion.join('; '),
      stats: {
        faceFrames: this.faceN,
        handFrames: this.handFrames,
        smile: fa.smile,
        frown: fa.frown,
        browRaise: fa.raise,
        browFurrow: fa.furrow,
        mouth: fa.mouth,
        tilt: fa.tilt,
        energy,
        energyPeak: this.energyPeak,
        tension,
        symmetry,
        high: share('high'),
        low: share('low'),
        side: share('side'),
        wiggle,
      },
    };
  }
}
