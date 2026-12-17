/**
 * FIRE: flames pour off the hands (palms and fingertips), a wall of flickering
 * flame tongues rises along the bottom of the canvas and reaches up toward your
 * hands (fire-bending), embers drift up. Faster movement = fiercer
 * flames; open hands throw fire from every fingertip. The painting is left
 * with scorched ember strokes.
 */
import { clamp01, glowSprite, noise1, rand, type ElementLayer, type FxFrame } from './common';
import type { Vec2 } from '../../tracking/types';

interface Flame {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  seed: number;
}

const MAX = 1800;

export class FireLayer implements ElementLayer {
  private flames: Flame[] = [];
  private embers: Flame[] = [];
  private acc = 0;
  private baseAcc = 0;
  private flash = 0;
  // Colour ramp over a flame's life: white-hot core -> yellow -> orange -> deep red.
  private sprites = [
    glowSprite([[0, 'rgba(255,255,235,1)'], [0.4, 'rgba(255,230,140,0.8)'], [1, 'rgba(255,180,60,0)']]),
    glowSprite([[0, 'rgba(255,220,90,0.95)'], [0.5, 'rgba(255,150,30,0.6)'], [1, 'rgba(255,90,0,0)']]),
    glowSprite([[0, 'rgba(255,130,30,0.9)'], [0.5, 'rgba(230,60,10,0.5)'], [1, 'rgba(160,20,0,0)']]),
    glowSprite([[0, 'rgba(200,40,10,0.7)'], [0.6, 'rgba(110,15,5,0.3)'], [1, 'rgba(40,0,0,0)']]),
  ];
  /** Quarter-resolution buffer for the flame wall: upscaling softens its edges for free. */
  private wallBuf = document.createElement('canvas');
  private ember = glowSprite([[0, 'rgba(255,240,180,1)'], [0.3, 'rgba(255,150,40,0.7)'], [1, 'rgba(255,80,0,0)']], 16);

  resize() {}
  clear() {
    this.flames = [];
    this.embers = [];
  }

  private spawn(x: number, y: number, vx: number, vy: number, size: number, max: number) {
    if (this.flames.length >= MAX) return;
    this.flames.push({ x, y, vx, vy, life: 0, max, size, seed: Math.random() * 100 });
  }

  trigger(a: Vec2, strength: number, f: FxFrame) {
    // Summon burst: a fireball blooming upward from the hands.
    for (let i = 0; i < 260 * strength; i++) {
      const ang = -Math.PI / 2 + rand(-1.3, 1.3);
      const sp = rand(120, 560) * f.s;
      this.spawn(a.x, a.y, Math.cos(ang) * sp, Math.sin(ang) * sp, rand(16, 40) * f.s, rand(0.5, 1.3));
    }
    this.flash = 1;
  }

  update(f: FxFrame) {
    const { ctx, s, dt, presence: p } = f;
    if (p < 0.005 && this.flames.length === 0 && this.embers.length === 0) return;

    // 1. Flames from the hands.
    for (const h of f.hands) {
      this.acc += p * (160 + 380 * h.speed + 120 * h.open) * dt;
      while (this.acc >= 1) {
        this.acc--;
        const fromTip = Math.random() < 0.45 * h.open;
        const src = fromTip ? h.tips[1 + Math.floor(Math.random() * 4)] : h.palm;
        this.spawn(
          src.x + rand(-6, 6) * s,
          src.y + rand(-6, 6) * s,
          h.vel.x * 0.25 + rand(-35, 35) * s,
          h.vel.y * 0.2 - rand(160, 330) * s,
          rand(16, 34) * s * (fromTip ? 0.6 : 1) * (0.85 + 0.6 * h.speed),
          rand(0.5, 1.0),
        );
      }
      // Scorched residue on the painting.
      if (h.prevPalm) {
        const pc = f.paint;
        pc.save();
        pc.globalCompositeOperation = 'source-over';
        pc.lineCap = 'round';
        pc.strokeStyle = `hsla(14, 85%, ${f.lightPaper ? 38 : 45}%, ${0.16 * p})`;
        pc.lineWidth = (8 + 20 * h.speed) * s;
        pc.beginPath();
        pc.moveTo(h.prevPalm.x, h.prevPalm.y);
        pc.lineTo(h.palm.x, h.palm.y);
        pc.stroke();
        pc.strokeStyle = `hsla(40, 100%, 62%, ${0.12 * p})`;
        pc.lineWidth = (2 + 5 * h.speed) * s;
        pc.stroke();
        pc.restore();
      }
    }

    // 2. A wall of flame tongues along the bottom edge (drawn below).
    if (p > 0.1) {
      this.baseAcc += p * 30 * dt; // a few sparks leaping off the flame wall
      while (this.baseAcc >= 1) {
        this.baseAcc--;
        this.spawn(rand(0, f.w), f.h - rand(0.05, 0.2) * f.h * p, rand(-20, 20) * s, -rand(160, 320) * s, rand(8, 16) * s, rand(0.5, 1));
      }
    }
    if (Math.random() < p * 0.5) {
      const src = f.hands.length ? f.hands[Math.floor(Math.random() * f.hands.length)].palm : { x: rand(0, f.w), y: f.h };
      this.embers.push({ x: src.x, y: src.y, vx: rand(-40, 40) * s, vy: -rand(60, 160) * s, life: 0, max: rand(1.5, 3), size: rand(3, 7) * s, seed: Math.random() * 100 });
    }

    // 3. Simulate + draw (additive blending makes overlapping flames glow).
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (p > 0.01) this.drawFlameWall(f);
    const alive: Flame[] = [];
    for (const q of this.flames) {
      q.life += dt;
      const k = q.life / q.max;
      if (k >= 1) continue;
      // Buoyancy pulls flames up; a flickering sideways sway gives the lick.
      q.vy -= 160 * s * dt;
      q.vx += Math.sin(f.t * 9 + q.seed) * 90 * s * dt;
      q.vx *= 1 - 1.5 * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      const size = q.size * (1 - 0.55 * k) * (0.9 + 0.2 * Math.sin(f.t * 20 + q.seed));
      const spr = this.sprites[Math.min(3, Math.floor(k * 4))];
      ctx.globalAlpha = clamp01((1 - k) * 1.1) * clamp01(p * 1.5 + 0.2);
      // Stretched vertically so each particle reads as a licking tongue, not a ball.
      ctx.drawImage(spr, q.x - size * 0.7, q.y - size * 1.5, size * 1.4, size * 2.8);
      alive.push(q);
    }
    this.flames = alive;
    this.embers = this.embers.filter((e) => {
      e.life += dt;
      if (e.life > e.max) return false;
      e.vx += Math.sin(f.t * 3 + e.seed) * 40 * s * dt;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      ctx.globalAlpha = (1 - e.life / e.max) * (0.6 + 0.4 * Math.sin(f.t * 25 + e.seed));
      ctx.drawImage(this.ember, e.x - e.size, e.y - e.size, e.size * 2, e.size * 2);
      return true;
    });
    if (this.flash > 0.01) {
      ctx.globalAlpha = this.flash * 0.35;
      ctx.fillStyle = 'rgb(255,140,40)';
      ctx.fillRect(0, 0, f.w, f.h);
      this.flash *= Math.exp(-dt / 0.15);
    }
    ctx.restore();
  }

  /**
   * Procedural flame wall: three nested silhouettes (red → orange → yellow).
   * Tongue height along x = product of two scrolling value-noise octaves,
   * sharpened with a power curve; raised hands pull the flames up beneath them.
   */
  private drawFlameWall(f: FxFrame) {
    const { t, presence: p } = f;
    const Q = 4; // downscale factor
    const buf = this.wallBuf;
    if (buf.width !== Math.ceil(f.w / Q) || buf.height !== Math.ceil(f.h / Q)) {
      buf.width = Math.ceil(f.w / Q);
      buf.height = Math.ceil(f.h / Q);
    }
    const ctx = buf.getContext('2d')!;
    ctx.clearRect(0, 0, buf.width, buf.height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.filter = 'blur(2px)'; // cheap at quarter resolution
    const w = buf.width;
    const h = buf.height;
    const s = f.s / Q;
    const hands = f.hands.map((hd) => ({ x: hd.palm.x / Q, y: hd.palm.y / Q }));
    const baseH = h * 0.3 * p;
    const step = 3 * s * Q;
    const layers: [number, string, string, number][] = [
      [1.0, 'rgba(210,40,0,0.85)', 'rgba(120,10,0,0)', 0],
      [0.72, 'rgba(255,120,10,0.85)', 'rgba(255,60,0,0)', 3.1],
      [0.42, 'rgba(255,225,130,0.9)', 'rgba(255,170,40,0)', 7.7],
    ];
    for (const [scale, inner, outer, seed] of layers) {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + step; x += step) {
        const n1 = 0.5 + 0.5 * noise1(x / (34 * s) + t * 2.6, seed);
        const n2 = 0.5 + 0.5 * noise1(x / (90 * s) - t * 1.1, seed + 11);
        let hgt = baseH * scale * (0.25 + 0.95 * Math.pow(n1 * n2, 1.4) * 1.6);
        // Fire-bending: flames reach toward hands, more strongly the lower the hand.
        for (const hd of hands) {
          const reach = clamp01((hd.y - h * 0.15) / (h * 0.85)) * (h - hd.y) * 0.9 * p;
          hgt = Math.max(hgt, reach * scale * Math.exp(-((x - hd.x) ** 2) / (2 * (55 * s) ** 2)));
        }
        ctx.lineTo(x, h - hgt);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      // Opaque at the base, fading to transparent toward the tongue tips.
      const g = ctx.createLinearGradient(0, h, 0, h - baseH * scale * 1.5);
      g.addColorStop(0, inner);
      g.addColorStop(0.35, inner);
      g.addColorStop(1, outer);
      ctx.globalAlpha = clamp01(p * 1.4);
      ctx.fillStyle = g;
      ctx.fill();
    }
    ctx.filter = 'none';
    // Upscale onto the effects canvas (smoothing blurs the silhouette edges).
    f.ctx.imageSmoothingEnabled = true;
    f.ctx.imageSmoothingQuality = 'high';
    f.ctx.drawImage(buf, 0, 0, f.w, f.h);
  }

  ambience(bg: CanvasRenderingContext2D, w: number, h: number, p: number, t: number) {
    if (p < 0.01) return;
    const flicker = 0.85 + 0.15 * Math.sin(t * 11) * Math.sin(t * 7.3);
    const g = bg.createLinearGradient(0, h, 0, h * 0.25);
    g.addColorStop(0, `rgba(255,110,20,${0.45 * p * flicker})`);
    g.addColorStop(1, 'rgba(255,60,0,0)');
    bg.fillStyle = g;
    bg.fillRect(0, 0, w, h);
  }
}
