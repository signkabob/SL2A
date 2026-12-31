/**
 * PAINTER: the paper under the AI art, and everything that flattens the two together
 * (saved pictures, saved videos, and the snapshots sent to the art AI).
 *
 * The paper is a colour + grain (per style) with a slow wash tinted by the meaning of
 * what was signed. The webcam is never part of any of these images.
 */

import type { SemanticState } from '../semantic/semanticModulator';
import { hsla, mixHue, STYLE_PRESETS, type Mood, type StyleId, type StylePreset } from './palette';

/** The AI art layer, and how opaque it is over the paper. */
export interface ArtLayer {
  canvas: HTMLCanvasElement;
  alpha: number;
}

export class Painter {
  private ctx: CanvasRenderingContext2D;
  private preset: StylePreset = STYLE_PRESETS.watercolor;
  private grain: CanvasPattern | null = null;
  private time = 0;
  /** Current paper mood, exposed for the debug overlay. */
  public mood: Mood = { temperature: 0, contrast: 0, texture: 0 };

  constructor(private paper: HTMLCanvasElement) {
    this.ctx = paper.getContext('2d')!;
  }

  get width() {
    return this.paper.width;
  }
  get height() {
    return this.paper.height;
  }

  resize(cssW: number, cssH: number, dpr: number) {
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (w === this.width && h === this.height) return;
    this.paper.width = w;
    this.paper.height = h;
  }

  setPreset(id: StyleId) {
    this.preset = STYLE_PRESETS[id];
    this.grain = this.makeGrain(this.preset);
  }

  /** One animation frame: redraw the paper. */
  frame(sem: SemanticState, mood: Mood, dt: number) {
    this.time += dt;
    this.mood = mood;
    this.drawPaper(sem);
  }

  /** Flatten paper + art into a PNG Blob. */
  exportPNG(art?: ArtLayer): Promise<Blob | null> {
    const out = this.composite(this.width, this.height, art);
    return new Promise((res) => out.toBlob(res, 'image/png'));
  }

  /**
   * Small JPEG of the picture (paper + art, NEVER the webcam), sent to the art AI.
   * Keeps the canvas aspect ratio (longest side `maxSide`, sides rounded to multiples
   * of 8), or with `square` squeezes the whole canvas into a square for models that
   * only output squares; the AI layer stretches the result back, so it stays aligned.
   */
  snapshot(maxSide: number, opts: { square?: boolean; quality?: number; ai?: ArtLayer } = {}): string {
    const s = maxSide / Math.max(this.width, this.height, 1);
    const w = opts.square ? maxSide : Math.max(64, Math.round((this.width * s) / 8) * 8);
    const h = opts.square ? maxSide : Math.max(64, Math.round((this.height * s) / 8) * 8);
    return this.composite(w, h, opts.ai).toDataURL('image/jpeg', opts.quality ?? 0.85);
  }

  /** Draw paper + art into a w × h area of another canvas (at its current transform). */
  drawTo(ctx: CanvasRenderingContext2D, w: number, h: number, art?: ArtLayer) {
    ctx.drawImage(this.paper, 0, 0, w, h);
    if (art && art.alpha > 0) {
      ctx.globalAlpha = art.alpha;
      ctx.drawImage(art.canvas, 0, 0, w, h);
      ctx.globalAlpha = 1;
    }
  }

  private composite(w: number, h: number, art?: ArtLayer) {
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    this.drawTo(out.getContext('2d')!, w, h, art);
    return out;
  }

  private drawPaper(sem: SemanticState) {
    const ctx = this.ctx;
    const { width: w, height: h } = this;
    ctx.fillStyle = this.preset.paper;
    ctx.fillRect(0, 0, w, h);

    if (this.grain && this.preset.grain > 0) {
      ctx.globalAlpha = this.preset.grain * (0.6 + 0.6 * this.mood.texture);
      ctx.fillStyle = this.grain;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }

    // Semantic ambient wash: two slow-drifting radial glows tinted by meaning.
    if (sem.active && sem.wash > 0.01) {
      const light = this.preset.paperLightness > 50;
      const pulse = 1 + 0.15 * sem.arousal * Math.sin(this.time * 2.2);
      const hue = mixHue(sem.hueShift, sem.valence >= 0 ? 30 : 220, Math.abs(sem.valence) * 0.4);
      const blobs = [
        { x: 0.3 + 0.08 * Math.sin(this.time * 0.07), y: 0.35 + 0.06 * Math.cos(this.time * 0.05), h: hue },
        { x: 0.72 + 0.07 * Math.cos(this.time * 0.06), y: 0.68 + 0.05 * Math.sin(this.time * 0.08), h: hue + 35 },
      ];
      for (const b of blobs) {
        const r = Math.max(w, h) * 0.6 * pulse;
        const g = ctx.createRadialGradient(b.x * w, b.y * h, 0, b.x * w, b.y * h, r);
        const a = sem.wash * (light ? 0.28 : 0.22);
        g.addColorStop(0, hsla({ h: b.h, s: 60, l: light ? 70 : 35 }, a));
        g.addColorStop(1, hsla({ h: b.h, s: 60, l: light ? 70 : 35 }, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    }

    // Soft vignette; lighting contrast deepens it.
    const v = 0.12 + 0.35 * this.mood.contrast;
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${v})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  /** Pre-render a small tileable noise texture for the paper grain. */
  private makeGrain(preset: StylePreset): CanvasPattern | null {
    const size = 192;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const light = preset.paperLightness > 50;
    for (let i = 0; i < img.data.length; i += 4) {
      const n = Math.random();
      const v = light ? 120 + n * 60 : 200 + n * 55;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = n > 0.55 ? Math.floor((n - 0.55) * 90) : 0;
    }
    ctx.putImageData(img, 0, 0);
    return this.ctx.createPattern(c, 'repeat');
  }
}
