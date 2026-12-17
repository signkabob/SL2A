/**
 * ELEMENT FX: owns the four element layers and the animated effects canvas.
 * Converts tracked hands to pixels (same mapping as the painter), forwards
 * summon triggers, and draws each layer weighted by its presence.
 */
import { KINEMATICS, SIGNING_SPACE } from '../../config';
import type { ElementTrigger } from '../../elements/elementDirector';
import { ELEMENT_IDS, type ElementId } from '../../elements/types';
import { signingSpaceToCanvas } from '../../tracking/signingSpace';
import type { FrameFeatures, HandSide, Vec2 } from '../../tracking/types';
import type { ElementLayer, FxFrame, HandPx } from './common';
import { EarthLayer } from './earth';
import { FireLayer } from './fire';
import { WaterLayer } from './water';
import { WindLayer } from './wind';

export class ElementFx {
  private ctx: CanvasRenderingContext2D;
  private layers: Record<ElementId, ElementLayer> = {
    earth: new EarthLayer(),
    water: new WaterLayer(),
    fire: new FireLayer(),
    wind: new WindLayer(),
  };
  private prev: Record<HandSide, Vec2 | null> = { left: null, right: null };
  private t = 0;
  private s = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  resize(w: number, h: number) {
    if (w === this.canvas.width && h === this.canvas.height) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.s = Math.min(w, h) / 900;
    for (const e of ELEMENT_IDS) this.layers[e].resize(w, h, this.s);
  }

  clear() {
    for (const e of ELEMENT_IDS) this.layers[e].clear();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** Hands in canvas pixels, with px/s velocities. */
  private handsPx(f: FrameFeatures | null, mirror: boolean): HandPx[] {
    const { width: w, height: h } = this.canvas;
    const out: HandPx[] = [];
    for (const side of ['left', 'right'] as const) {
      const hand = f?.[side];
      if (!hand) {
        if (f) this.prev[side] = null;
        continue;
      }
      const palm = signingSpaceToCanvas(hand.palm, w, h, mirror);
      const kx = (w / (2 * SIGNING_SPACE.canvasRangeX)) * (mirror ? 1 : -1);
      const ky = -h / (2 * SIGNING_SPACE.canvasRangeY);
      out.push({
        side,
        palm,
        prevPalm: this.prev[side],
        tips: hand.tips.map((t) => signingSpaceToCanvas(t, w, h, mirror)),
        vel: { x: hand.velocity.x * kx, y: hand.velocity.y * ky },
        speed: Math.min(1, hand.speed / KINEMATICS.speedForFullEnergy),
        open: 1 - hand.tension,
      });
      if (f) this.prev[side] = palm;
    }
    return out;
  }

  /**
   * @param f        fresh features this frame, or null (no new video frame)
   * @param last     latest features (used for hand positions when f is null)
   */
  frame(
    f: FrameFeatures | null,
    last: FrameFeatures | null,
    presence: Record<ElementId, number>,
    triggers: ElementTrigger[],
    paint: CanvasRenderingContext2D,
    mirror: boolean,
    lightPaper: boolean,
    dt: number,
  ) {
    this.t += dt;
    const { width: w, height: h } = this.canvas;
    this.ctx.clearRect(0, 0, w, h);
    // Residue is only laid down on fresh frames (prevPalm != null), so stale
    // frames don't double-paint; animation still runs every display frame.
    const hands = this.handsPx(f ?? last, mirror).map((hp) => (f ? hp : { ...hp, prevPalm: null }));
    const base = { ctx: this.ctx, paint, w, h, s: this.s, t: this.t, dt, hands, lightPaper };

    for (const tr of triggers) {
      const anchor = tr.anchor ? signingSpaceToCanvas(tr.anchor, w, h, mirror) : { x: w / 2, y: h * 0.6 };
      this.layers[tr.element].trigger(anchor, tr.strength, { ...base, presence: 1 } as FxFrame);
    }
    for (const e of ELEMENT_IDS) {
      this.ctx.save();
      this.layers[e].update({ ...base, presence: presence[e] } as FxFrame);
      this.ctx.restore();
    }
  }

  ambience(bg: CanvasRenderingContext2D, presence: Record<ElementId, number>) {
    for (const e of ELEMENT_IDS) {
      bg.save();
      this.layers[e].ambience(bg, bg.canvas.width, bg.canvas.height, presence[e], this.t);
      bg.restore();
    }
  }

  /** The effects canvas, for PNG export. */
  get element(): HTMLCanvasElement {
    return this.canvas;
  }
}
