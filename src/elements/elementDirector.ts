/**
 * ELEMENT DIRECTOR: turns discrete detections into smooth per-element
 * "presence" (0..1) that the renderer uses, plus one-shot summon triggers.
 *
 *   sign detected        -> presence rises to 1 in ~0.3 s, a summon burst fires
 *   hold                 -> stays at full strength for holdSeconds
 *   bending              -> while you keep moving, the current element is kept
 *                           alive (up to maxSustainSeconds after the sign)
 *   fade                 -> then decays with fadeSeconds
 *   new element signed   -> the previous one fades out quickly (crossfade)
 */

import { ELEMENTS } from '../config';
import type { ElementDetection, ElementId } from './types';
import { ELEMENT_IDS } from './types';

export interface ElementTrigger {
  element: ElementId;
  anchor: { x: number; y: number } | null;
  strength: number;
}

export class ElementDirector {
  presence: Record<ElementId, number> = { fire: 0, water: 0, earth: 0, wind: 0 };
  current: ElementId | null = null;
  lastDetection: ElementDetection | null = null;

  private target: Record<ElementId, number> = { fire: 0, water: 0, earth: 0, wind: 0 };
  private signedAt: Record<ElementId, number> = { fire: -1e9, water: -1e9, earth: -1e9, wind: -1e9 };
  private aliveAt: Record<ElementId, number> = { fire: -1e9, water: -1e9, earth: -1e9, wind: -1e9 };
  private lastAny = -1e9;
  private triggers: ElementTrigger[] = [];

  /** Returns true if the detection was accepted (not in cooldown). */
  detect(d: ElementDetection, now: number): boolean {
    const sameRecent = d.element === this.current && now - this.signedAt[d.element] < ELEMENTS.sameElementCooldownMs;
    const anyRecent = d.element !== this.current && now - this.lastAny < ELEMENTS.anyElementCooldownMs;
    if (d.source !== 'manual' && (sameRecent || anyRecent)) return false;
    this.current = d.element;
    this.signedAt[d.element] = now;
    this.aliveAt[d.element] = now;
    this.lastAny = now;
    this.lastDetection = d;
    this.triggers.push({ element: d.element, anchor: d.anchor, strength: Math.max(0.5, d.confidence) });
    return true;
  }

  /** @param energy 0..1 hand movement energy this frame (bending sustains the element). */
  update(dt: number, now: number, energy: number) {
    for (const e of ELEMENT_IDS) {
      const isCurrent = e === this.current;
      if (isCurrent && energy > 0.12 && now - this.signedAt[e] < ELEMENTS.maxSustainSeconds * 1000) this.aliveAt[e] = now;
      const idle = (now - this.aliveAt[e]) / 1000;
      const hold = isCurrent ? ELEMENTS.holdSeconds : 0.5;
      const tau = isCurrent ? ELEMENTS.fadeSeconds : 1.2;
      this.target[e] = idle < hold ? 1 : Math.exp(-(idle - hold) / tau);
      if (this.target[e] < 0.01) this.target[e] = 0;
      const rate = this.target[e] > this.presence[e] ? 0.3 : 0.5;
      this.presence[e] += (this.target[e] - this.presence[e]) * (1 - Math.exp(-dt / rate));
    }
    if (this.current && this.presence[this.current] < 0.01 && this.target[this.current] === 0) this.current = null;
  }

  takeTriggers(): ElementTrigger[] {
    const t = this.triggers;
    this.triggers = [];
    return t;
  }

  clear() {
    for (const e of ELEMENT_IDS) {
      this.presence[e] = this.target[e] = 0;
      this.aliveAt[e] = this.signedAt[e] = -1e9;
    }
    this.current = null;
  }

  /** Brush tint: presence-weighted element colour, for the regular strokes. */
  tint(): { h: number; s: number; l: number; w: number } | null {
    const COLORS: Record<ElementId, { h: number; s: number; l: number }> = {
      fire: { h: 18, s: 95, l: 52 },
      water: { h: 200, s: 80, l: 50 },
      earth: { h: 30, s: 45, l: 36 },
      wind: { h: 185, s: 30, l: 78 },
    };
    let best: ElementId | null = null;
    for (const e of ELEMENT_IDS) if (!best || this.presence[e] > this.presence[best]) best = e;
    if (!best || this.presence[best] < 0.02) return null;
    return { ...COLORS[best], w: this.presence[best] };
  }
}
