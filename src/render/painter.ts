/**
 * PAINTER: the real-time painterly canvas.
 *
 * Two stacked canvases:
 *   bg    - paper colour + grain + the SEMANTIC ambient wash (redrawn every frame)
 *   paint - the persistent painting (strokes accumulate; optional slow fade)
 *
 * Driven every frame directly by local MediaPipe features (low latency). The
 * cloud semantic stream only tints the wash/palette and spawns motifs.
 *
 * FADE MATH: we want paint to fall to ~1% opacity after D seconds. Erasing a
 * fraction a of the remaining alpha each frame gives (1 − a)^(D/dt) = 0.01, so
 *     a = 1 − 0.01^(dt / D)
 * Tiny per-frame erases get swallowed by 8-bit alpha rounding, so we accumulate
 * the erase and only apply it once it reaches ~2%, and periodically sweep away
 * near-transparent residue that rounding would otherwise leave forever.
 */

import { KINEMATICS, PAINT } from '../config';
import type { MotifEvent, SemanticState } from '../semantic/semanticModulator';
import { signingSpaceToCanvas } from '../tracking/signingSpace';
import type { FrameFeatures, HandFeatures, HandSide, Vec2 } from '../tracking/types';
import { BRUSHES, type StrokeInput } from './brushes';
import { computeMood, hsla, mixHue, STYLE_PRESETS, strokeColor, type Mood, type StyleId, type StylePreset } from './palette';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  hue: number;
  size: number;
}

interface Bloom {
  x: number;
  y: number;
  r: number;
  maxR: number;
  hue: number;
  strength: number;
}

interface TrailState {
  palm: Vec2;
  tips: Vec2[];
}

export class Painter {
  private bgCtx: CanvasRenderingContext2D;
  private paintCtx: CanvasRenderingContext2D;
  private preset: StylePreset = STYLE_PRESETS.watercolor;
  private grain: CanvasPattern | null = null;
  private trails: Record<HandSide, TrailState | null> = { left: null, right: null };
  private particles: Particle[] = [];
  private blooms: Bloom[] = [];
  private pendingFade = 0;
  private sinceSweep = 0;
  private time = 0;
  public mirror = true;
  public decaySeconds = PAINT.defaultDecaySeconds; // Infinity = never fade
  public dpr = 1;
  /** Last mood, exposed for the debug overlay. */
  public mood: Mood = { temperature: 0, contrast: 0, texture: 0 };

  constructor(
    private bg: HTMLCanvasElement,
    private paint: HTMLCanvasElement,
  ) {
    this.bgCtx = bg.getContext('2d')!;
    this.paintCtx = paint.getContext('2d', { willReadFrequently: false })!;
  }

  /** Background context. */
  get bgContext() {
    return this.bgCtx;
  }
  get paintContext() {
    return this.paintCtx;
  }
  get lightPaper() {
    return this.preset.paperLightness > 50;
  }

  get width() {
    return this.paint.width;
  }
  get height() {
    return this.paint.height;
  }

  /** Resize both layers, preserving the existing painting (scaled). */
  resize(cssW: number, cssH: number, dpr: number) {
    this.dpr = dpr;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (w === this.paint.width && h === this.paint.height) return;
    const old = document.createElement('canvas');
    old.width = this.paint.width;
    old.height = this.paint.height;
    if (old.width && old.height) old.getContext('2d')!.drawImage(this.paint, 0, 0);
    for (const c of [this.bg, this.paint]) {
      c.width = w;
      c.height = h;
    }
    if (old.width && old.height) this.paintCtx.drawImage(old, 0, 0, w, h);
    this.trails = { left: null, right: null };
  }

  setPreset(id: StyleId) {
    this.preset = STYLE_PRESETS[id];
    this.grain = this.makeGrain(this.preset);
    this.trails = { left: null, right: null };
  }

  /** Ends every stroke in progress and drops loose particles, for a clean new take. */
  breakStrokes() {
    this.trails = { left: null, right: null };
    this.particles = [];
    this.blooms = [];
  }

  /** Between sessions: redraw only the paper; the painting is held (no strokes, no fading). */
  hold(sem: SemanticState) {
    this.drawBackground(sem);
  }

  clear() {
    this.paintCtx.clearRect(0, 0, this.width, this.height);
    this.particles = [];
    this.blooms = [];
    this.trails = { left: null, right: null };
  }

  /** Flatten bg + paint (+ optional live effects layer) into a PNG Blob. */
  exportPNG(ai?: { canvas: HTMLCanvasElement; alpha: number }): Promise<Blob | null> {
    const out = this.composite(this.width, this.height, ai);
    return new Promise((res) => out.toBlob(res, 'image/png'));
  }

  /**
   * Small JPEG of the painting (paper + paint, NEVER the webcam), sent to the art AI.
   * Keeps the canvas aspect ratio (longest side `maxSide`, sides rounded to multiples
   * of 8), or with `square` squeezes the whole canvas into a square for models that
   * only output squares; the AI layer stretches the result back, so it stays aligned.
   */
  snapshot(maxSide: number, opts: { square?: boolean; quality?: number; ai?: { canvas: HTMLCanvasElement; alpha: number } } = {}): string {
    const s = maxSide / Math.max(this.width, this.height, 1);
    const w = opts.square ? maxSide : Math.max(64, Math.round((this.width * s) / 8) * 8);
    const h = opts.square ? maxSide : Math.max(64, Math.round((this.height * s) / 8) * 8);
    return this.composite(w, h, opts.ai).toDataURL('image/jpeg', opts.quality ?? 0.85);
  }

  private composite(w: number, h: number, ai?: { canvas: HTMLCanvasElement; alpha: number }) {
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(this.bg, 0, 0, w, h);
    if (ai && ai.alpha > 0) {
      ctx.globalAlpha = ai.alpha;
      ctx.drawImage(ai.canvas, 0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(this.paint, 0, 0, w, h);
    return out;
  }

  /** One animation frame. `f` is null while tracking is not running. */
  frame(f: FrameFeatures | null, sem: SemanticState, motifs: MotifEvent[], dt: number) {
    this.time += dt;
    const face = f?.face ?? { present: false, browRaise: 0, browFurrow: 0, mouthOpen: 0, smile: 0, frown: 0, headTilt: 0, outline: [], mouth: null };
    this.mood = computeMood(face, sem);

    this.drawBackground(sem);
    this.applyFade(dt);

    const ctx = this.paintCtx;
    ctx.save();
    ctx.globalCompositeOperation = this.preset.composite;

    if (f) {
      for (const side of ['left', 'right'] as const) {
        const hand = f[side];
        if (hand) this.paintHand(hand, f, sem);
        else this.trails[side] = null;
      }
    }
    this.updateParticles(dt);
    this.spawnBlooms(motifs, f);
    this.updateBlooms(dt);
    ctx.restore();
  }

  // ---- background -----------------------------------------------------------

  private drawBackground(sem: SemanticState) {
    const ctx = this.bgCtx;
    const { width: w, height: h } = this.bg;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.preset.paper;
    ctx.fillRect(0, 0, w, h);

    if (this.grain) {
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

    // Lighting contrast (head tilt): vignette deepens.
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
    return this.bgCtx.createPattern(c, 'repeat');
  }

  // ---- fade -----------------------------------------------------------------

  private applyFade(dt: number) {
    if (!Number.isFinite(this.decaySeconds)) return;
    const ctx = this.paintCtx;
    // Accumulate the erase fraction: 1 − (1−p)(1−a).
    const a = 1 - Math.pow(0.01, dt / this.decaySeconds);
    this.pendingFade = 1 - (1 - this.pendingFade) * (1 - a);
    if (this.pendingFade >= 0.02) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0,0,0,${this.pendingFade})`;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
      this.pendingFade = 0;
    }
    // Residue sweep: every ~D/6 seconds clear pixels below a small alpha threshold.
    this.sinceSweep += dt;
    if (this.sinceSweep > Math.max(2, this.decaySeconds / 6)) {
      this.sinceSweep = 0;
      const { width: w, height: h } = this;
      if (w * h === 0) return;
      const img = ctx.getImageData(0, 0, w, h);
      const d = img.data;
      for (let i = 3; i < d.length; i += 4) if (d[i] < 14) d[i] = 0;
      ctx.putImageData(img, 0, 0);
    }
  }

  // ---- strokes --------------------------------------------------------------

  private toCanvas(p: Vec2): Vec2 {
    return signingSpaceToCanvas(p, this.width, this.height, this.mirror);
  }

  private paintHand(hand: HandFeatures, f: FrameFeatures, sem: SemanticState) {
    const palm = this.toCanvas(hand.palm);
    const tips = hand.tips.map((t) => this.toCanvas(t));
    const prev = this.trails[hand.side];
    this.trails[hand.side] = { palm, tips };
    if (!prev) return; // first frame of a new trail: nothing to connect yet
    // Tracking glitch guard: a jump of >30% of the canvas in one frame (e.g. a
    // left/right identity swap) starts a new trail instead of a long streak.
    if (Math.hypot(palm.x - prev.palm.x, palm.y - prev.palm.y) > 0.3 * Math.min(this.width, this.height)) return;

    const speedN = Math.min(1, hand.speed / KINEMATICS.speedForFullEnergy);
    const accelN = Math.min(1, hand.acceleration / KINEMATICS.accelForSplatter);
    const minDim = Math.min(this.width, this.height);
    // Width: faster signing = broader, more energetic strokes.
    const width = this.preset.baseWidth * minDim * (0.45 + 1.4 * Math.pow(speedN, 0.7));
    const color = strokeColor(hand, this.preset, this.mood, sem, f.energy);
    const organic = 1 - hand.tension;

    const input: StrokeInput = {
      ctx: this.paintCtx,
      from: prev.palm,
      to: palm,
      tipsFrom: prev.tips,
      tipsTo: tips,
      width,
      color,
      organic,
      speed: speedN,
      accel: accelN,
      texture: this.mood.texture,
      spread: hand.spread,
      dpr: this.dpr,
    };
    const brush = BRUSHES[this.preset.id];
    brush(input);

    // VISUAL BALANCE: symmetric two-handed signing paints a mirrored echo
    // across the canvas midline; asymmetric signing stays off-balance.
    const echo = (f.symmetry - 0.55) / 0.45;
    if (echo > 0 && f.left && f.right) {
      const m = (p: Vec2): Vec2 => ({ x: this.width - p.x, y: p.y });
      this.paintCtx.globalAlpha = Math.min(1, echo) * 0.5;
      brush({ ...input, from: m(input.from), to: m(input.to), tipsFrom: input.tipsFrom.map(m), tipsTo: input.tipsTo.map(m) });
      this.paintCtx.globalAlpha = 1;
    }

    // Particle turbulence: faster movement spawns more, wilder particles.
    const n = Math.floor(speedN * 2 + accelN * 2 + Math.random());
    for (let i = 0; i < n && this.particles.length < PAINT.maxParticles; i++) {
      const vx = palm.x - prev.palm.x;
      const vy = palm.y - prev.palm.y;
      this.particles.push({
        x: palm.x,
        y: palm.y,
        vx: vx * 0.25 + (Math.random() - 0.5) * 3 * this.dpr,
        vy: vy * 0.25 + (Math.random() - 0.5) * 3 * this.dpr,
        life: 0,
        maxLife: 0.4 + Math.random() * 0.9,
        hue: color.h + (Math.random() - 0.5) * 30,
        size: (0.6 + Math.random() * 1.6) * this.dpr,
      });
    }
  }

  /** Particles drift through a cheap analytic flow field and leave fine trails. */
  private updateParticles(dt: number) {
    const ctx = this.paintCtx;
    const t = this.time;
    const s = this.preset;
    const turbulence = 0.6 + this.mood.texture;
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.life += dt;
      if (p.life > p.maxLife) continue;
      // Flow-field angle from layered sines (smooth, deterministic, cheap).
      const ang = (Math.sin(p.x * 0.0035 + t * 0.6) + Math.cos(p.y * 0.003 - t * 0.4)) * Math.PI * turbulence;
      // Damped velocity + flow push: terminal speed ≈ 0.3/(1−0.9) = 3 px/frame.
      p.vx = p.vx * 0.9 + Math.cos(ang) * 0.3 * this.dpr;
      p.vy = p.vy * 0.9 + Math.sin(ang) * 0.3 * this.dpr;
      const nx = p.x + p.vx;
      const ny = p.y + p.vy;
      const fade = 1 - p.life / p.maxLife;
      ctx.strokeStyle = hsla({ h: p.hue, s: s.saturation, l: s.lightness + 10 }, 0.3 * fade);
      ctx.lineWidth = p.size * fade;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      p.x = nx;
      p.y = ny;
      alive.push(p);
    }
    this.particles = alive;
  }

  // ---- semantic motifs ------------------------------------------------------

  /** A locked/final phrase blooms as an expanding ring near the active hand. */
  private spawnBlooms(motifs: MotifEvent[], f: FrameFeatures | null) {
    for (const m of motifs) {
      const hand = f?.right ?? f?.left;
      const c = hand ? this.toCanvas(hand.palm) : { x: this.width / 2, y: this.height / 2 };
      this.blooms.push({
        x: c.x,
        y: c.y,
        r: 0,
        maxR: Math.min(this.width, this.height) * (0.12 + 0.2 * m.strength),
        hue: m.hue,
        strength: m.strength,
      });
    }
  }

  private updateBlooms(dt: number) {
    const ctx = this.paintCtx;
    this.blooms = this.blooms.filter((b) => {
      const prevR = b.r;
      b.r += (b.maxR - b.r) * Math.min(1, dt * 2.5) + dt * 10;
      const life = b.r / b.maxR;
      if (life >= 0.98) return false;
      ctx.strokeStyle = hsla({ h: b.hue, s: 55, l: this.preset.lightness + 10 }, 0.12 * b.strength * (1 - life));
      ctx.lineWidth = Math.max(1, (b.r - prevR) * 1.5);
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.stroke();
      return true;
    });
  }
}
