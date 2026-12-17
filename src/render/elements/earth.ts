/**
 * EARTH: layered ground rises from the bottom of the canvas. Lifting a hand
 * sharply raises a rock pillar beneath it; punching with a closed fist hurls a
 * boulder that shatters into debris and dust when it lands. The summon shakes
 * the ground. The painting keeps earthy stipple marks.
 */
import { clamp01, glowSprite, noise1, rand, type ElementLayer, type FxFrame } from './common';
import type { HandSide, Vec2 } from '../../tracking/types';

interface Pillar {
  x: number;
  w: number;
  target: number;
  hgt: number;
  age: number;
  life: number;
  jag: number[];
}
interface Rock {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vr: number;
  shape: number[];
  life: number;
}

const GROUND_FRAC = 0.3;

export class EarthLayer implements ElementLayer {
  private groundImg: HTMLCanvasElement | null = null;
  private ridge: number[] = []; // top-edge offset per 8px column
  private rise = 0;
  private shake = 0;
  private pillars: Pillar[] = [];
  private boulders: Rock[] = [];
  private debris: Rock[] = [];
  private dust: { x: number; y: number; vx: number; vy: number; life: number; size: number }[] = [];
  private cooldown: Record<HandSide, number> = { left: 0, right: 0 };
  private throwCooldown: Record<HandSide, number> = { left: 0, right: 0 };
  private dustSprite = glowSprite([[0, 'rgba(150,120,85,0.6)'], [1, 'rgba(150,120,85,0)']], 32);
  private h = 0;
  private s = 1;

  /** Build the ground strata texture once per canvas size. */
  resize(w: number, h: number, s: number) {
    this.h = h;
    this.s = s;
    const gh = Math.round(h * GROUND_FRAC);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = gh;
    const g = c.getContext('2d')!;
    const seed = Math.random() * 1000;
    this.ridge = [];
    for (let x = 0; x <= w + 8; x += 8) {
      this.ridge.push((0.18 + 0.1 * noise1(x / (180 * s), seed) + 0.04 * noise1(x / (40 * s), seed + 7)) * gh);
    }
    const top = (x: number) => this.ridge[Math.min(this.ridge.length - 1, Math.max(0, Math.round(x / 8)))];
    // Strata bands, from the surface down.
    const bands: [number, string][] = [
      [0, 'hsl(85, 22%, 30%)'], // mossy topsoil
      [0.08, 'hsl(28, 35%, 30%)'],
      [0.3, 'hsl(32, 30%, 40%)'],
      [0.55, 'hsl(25, 22%, 28%)'],
      [0.78, 'hsl(20, 15%, 18%)'],
    ];
    for (let b = 0; b < bands.length; b++) {
      const [d, col] = bands[b];
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(0, gh);
      for (let x = 0; x <= w + 8; x += 8) g.lineTo(x, top(x) + d * gh + (b ? 6 * s * noise1(x / (90 * s), seed + b) : 0));
      g.lineTo(w, gh);
      g.closePath();
      g.fill();
    }
    // Speckled grain and pebbles.
    for (let i = 0; i < (w * gh) / 900; i++) {
      const x = Math.random() * w;
      const y = top(x) + Math.random() * (gh - top(x));
      g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.25)' : 'rgba(255,235,200,0.15)';
      const r = rand(0.5, 2.2) * s;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    // Dark surface edge.
    g.strokeStyle = 'rgba(20,15,10,0.6)';
    g.lineWidth = 2 * s;
    g.beginPath();
    for (let x = 0; x <= w + 8; x += 8) (x ? g.lineTo : g.moveTo).call(g, x, top(x));
    g.stroke();
    this.groundImg = c;
  }

  clear() {
    this.pillars = [];
    this.boulders = [];
    this.debris = [];
    this.dust = [];
  }

  /** y of the ground surface at x (pixels). */
  private groundTop(x: number): number {
    const gh = this.h * GROUND_FRAC;
    const r = this.ridge[Math.min(this.ridge.length - 1, Math.max(0, Math.round(x / 8)))] ?? 0;
    return this.h - gh * this.rise + r * this.rise;
  }

  private raisePillar(x: number, hgt: number) {
    if (this.pillars.length > 12) this.pillars.shift();
    const jag = Array.from({ length: 5 }, () => rand(0, 1));
    this.pillars.push({ x, w: rand(46, 86) * this.s, target: hgt, hgt: 0, age: 0, life: rand(6, 9), jag });
    this.puff(x, this.groundTop(x), 14);
  }

  private puff(x: number, y: number, n: number) {
    for (let i = 0; i < n; i++) {
      this.dust.push({ x: x + rand(-30, 30) * this.s, y, vx: rand(-60, 60) * this.s, vy: -rand(20, 90) * this.s, life: 0, size: rand(14, 34) * this.s });
    }
  }

  trigger(a: Vec2, _strength: number, f: FxFrame) {
    this.shake = 1;
    this.rise = Math.max(this.rise, 0.6);
    for (const dx of [-110, 0, 110]) {
      const x = a.x + dx * f.s;
      this.raisePillar(x, rand(0.25, 0.5) * f.h);
    }
  }

  update(f: FxFrame) {
    const { ctx, s, dt, presence: p } = f;
    this.rise += (p - this.rise) * (1 - Math.exp(-dt / 0.6));
    this.shake *= Math.exp(-dt / 0.35);
    if (this.rise < 0.003 && !this.pillars.length && !this.boulders.length && !this.debris.length && !this.dust.length) return;

    // Earth-bending: a sharp upward lift raises a pillar; a fast fist hurls a boulder.
    for (const hd of f.hands) {
      this.cooldown[hd.side] -= dt;
      this.throwCooldown[hd.side] -= dt;
      if (p > 0.3 && hd.vel.y < -650 * s && this.cooldown[hd.side] <= 0) {
        this.cooldown[hd.side] = 0.4;
        this.raisePillar(hd.palm.x, clamp01((this.groundTop(hd.palm.x) - hd.palm.y) / f.h) * f.h + 60 * s);
      }
      if (p > 0.3 && hd.open < 0.4 && hd.speed > 0.55 && this.throwCooldown[hd.side] <= 0) {
        this.throwCooldown[hd.side] = 0.6;
        const r = rand(18, 34) * s;
        this.boulders.push({ x: hd.palm.x, y: hd.palm.y, vx: hd.vel.x * 0.9, vy: hd.vel.y * 0.9 - 200 * s, r, rot: 0, vr: rand(-4, 4), shape: Array.from({ length: 8 }, () => rand(0.75, 1.1)), life: 0 });
      }
      if (hd.prevPalm && p > 0.05) {
        const pc = f.paint;
        pc.save();
        pc.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 5; i++) {
          const k = Math.random();
          pc.fillStyle = `hsla(${rand(22, 40)}, 40%, ${rand(22, 40)}%, ${0.28 * p})`;
          pc.beginPath();
          pc.arc(hd.prevPalm.x + (hd.palm.x - hd.prevPalm.x) * k + rand(-12, 12) * s, hd.prevPalm.y + (hd.palm.y - hd.prevPalm.y) * k + rand(-12, 12) * s, rand(1, 3.2) * s, 0, Math.PI * 2);
          pc.fill();
        }
        pc.restore();
      }
    }

    ctx.save();
    if (this.shake > 0.01) ctx.translate(rand(-1, 1) * 9 * s * this.shake, rand(-1, 1) * 6 * s * this.shake);

    // Pillars (behind the ground edge, rising out of it).
    this.pillars = this.pillars.filter((pl) => {
      pl.age += dt;
      const sinking = pl.age > pl.life || p < 0.05;
      pl.hgt += ((sinking ? 0 : pl.target) - pl.hgt) * Math.min(1, dt * (sinking ? 2.5 : 9));
      if (sinking && pl.hgt < 3) return false;
      this.drawPillar(ctx, pl);
      return true;
    });

    // Ground strata.
    if (this.groundImg && this.rise > 0.003) {
      const gh = this.groundImg.height;
      ctx.drawImage(this.groundImg, 0, f.h - gh * this.rise);
    }

    // Boulders: gravity + spin, shatter on the ground or screen edge.
    this.boulders = this.boulders.filter((b) => {
      b.life += dt;
      b.vy += 1300 * s * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += b.vr * dt;
      const hit = (b.vy > 0 && b.y + b.r > this.groundTop(b.x) && this.rise > 0.05) || b.x < -b.r || b.x > f.w + b.r || b.y > f.h + b.r || b.life > 4;
      if (hit) {
        this.shatter(b);
        return false;
      }
      this.drawRock(ctx, b, 'hsl(30, 22%, 42%)', 'hsl(28, 25%, 26%)');
      return true;
    });
    this.debris = this.debris.filter((d) => {
      d.life += dt;
      d.vy += 1300 * s * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.rot += d.vr * dt;
      if (d.life > 1.4) return false;
      ctx.globalAlpha = 1 - d.life / 1.4;
      this.drawRock(ctx, d, 'hsl(30, 20%, 45%)', 'hsl(28, 25%, 28%)');
      ctx.globalAlpha = 1;
      return true;
    });

    // Dust.
    this.dust = this.dust.filter((d) => {
      d.life += dt;
      if (d.life > 1.6) return false;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.vx *= 1 - dt;
      const sz = d.size * (1 + d.life);
      ctx.globalAlpha = 0.6 * (1 - d.life / 1.6);
      ctx.drawImage(this.dustSprite, d.x - sz, d.y - sz, sz * 2, sz * 2);
      ctx.globalAlpha = 1;
      return true;
    });
    ctx.restore();
  }

  private shatter(b: Rock) {
    for (let i = 0; i < 9; i++) {
      this.debris.push({ x: b.x, y: b.y, vx: rand(-260, 260) * this.s, vy: -rand(150, 480) * this.s, r: b.r * rand(0.2, 0.4), rot: rand(0, 6), vr: rand(-8, 8), shape: Array.from({ length: 5 }, () => rand(0.6, 1.1)), life: 0 });
    }
    this.puff(b.x, b.y, 10);
    this.shake = Math.max(this.shake, 0.4);
  }

  private drawRock(ctx: CanvasRenderingContext2D, r: Rock, light: string, dark: string) {
    ctx.save();
    ctx.translate(r.x, r.y);
    ctx.rotate(r.rot);
    ctx.beginPath();
    r.shape.forEach((k, i) => {
      const a = (i / r.shape.length) * Math.PI * 2;
      (i ? ctx.lineTo : ctx.moveTo).call(ctx, Math.cos(a) * r.r * k, Math.sin(a) * r.r * k);
    });
    ctx.closePath();
    const g = ctx.createLinearGradient(-r.r, -r.r, r.r, r.r);
    g.addColorStop(0, light);
    g.addColorStop(1, dark);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15,10,5,0.5)';
    ctx.lineWidth = 1.2 * this.s;
    ctx.stroke();
    ctx.restore();
  }

  private drawPillar(ctx: CanvasRenderingContext2D, pl: Pillar) {
    const base = this.groundTop(pl.x) + 20 * this.s;
    const top = base - pl.hgt;
    const x0 = pl.x - pl.w / 2;
    const x1 = pl.x + pl.w / 2;
    const xm = pl.x + pl.w * 0.12;
    const jag = (i: number) => top + (pl.jag[i] - 0.5) * 18 * this.s;
    // Lit left face.
    ctx.fillStyle = 'hsl(32, 24%, 46%)';
    ctx.beginPath();
    ctx.moveTo(x0, base);
    ctx.lineTo(x0 + 3 * this.s, jag(0));
    ctx.lineTo(pl.x - pl.w * 0.2, jag(1) - 8 * this.s);
    ctx.lineTo(xm, jag(2) - 12 * this.s);
    ctx.lineTo(xm, base);
    ctx.closePath();
    ctx.fill();
    // Shadowed right face.
    ctx.fillStyle = 'hsl(26, 25%, 29%)';
    ctx.beginPath();
    ctx.moveTo(xm, base);
    ctx.lineTo(xm, jag(2) - 12 * this.s);
    ctx.lineTo(pl.x + pl.w * 0.3, jag(3));
    ctx.lineTo(x1 - 2 * this.s, jag(4) + 4 * this.s);
    ctx.lineTo(x1, base);
    ctx.closePath();
    ctx.fill();
    // Cracks and strata lines.
    ctx.strokeStyle = 'rgba(20,12,6,0.45)';
    ctx.lineWidth = 1.3 * this.s;
    for (let k = 1; k < 4; k++) {
      const y = base - (pl.hgt * k) / 4;
      if (y < top + 10 * this.s) continue;
      ctx.beginPath();
      ctx.moveTo(x0 + 2 * this.s, y + (pl.jag[k] - 0.5) * 6 * this.s);
      ctx.lineTo(x1 - 2 * this.s, y - (pl.jag[k] - 0.5) * 6 * this.s);
      ctx.stroke();
    }
  }

  ambience(bg: CanvasRenderingContext2D, w: number, h: number, p: number) {
    if (p < 0.01) return;
    const g = bg.createLinearGradient(0, h, 0, 0);
    g.addColorStop(0, `rgba(120,80,40,${0.3 * p})`);
    g.addColorStop(1, `rgba(90,70,40,${0.06 * p})`);
    bg.fillStyle = g;
    bg.fillRect(0, 0, w, h);
  }
}
