/**
 * WATER: the sea rises along the bottom of the canvas; raising your hands pulls
 * the water up beneath them into a swelling column; each hand drags a flowing
 * water tendril; fast moves shed droplets that fall and splash into ripples.
 * The painting keeps soft blue wash marks.
 */
import { clamp01, rand, type ElementLayer, type FxFrame, type HandPx } from './common';
import type { HandSide, Vec2 } from '../../tracking/types';

interface Drop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}
interface Ripple {
  x: number;
  y: number;
  r: number;
  max: number;
}

export class WaterLayer implements ElementLayer {
  private trails: Record<HandSide, Vec2[]> = { left: [], right: [] };
  private drops: Drop[] = [];
  private ripples: Ripple[] = [];
  private surge = 0;
  private level = 0; // eased 0..1 sea height

  resize() {}
  clear() {
    this.trails = { left: [], right: [] };
    this.drops = [];
    this.ripples = [];
  }

  trigger(a: Vec2, strength: number, f: FxFrame) {
    this.surge = 1;
    for (let i = 0; i < 70 * strength; i++) {
      const ang = -Math.PI / 2 + rand(-1.1, 1.1);
      const sp = rand(200, 650) * f.s;
      this.drops.push({ x: a.x, y: a.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, r: rand(2, 6) * f.s });
    }
    this.ripples.push({ x: a.x, y: a.y, r: 0, max: 160 * f.s });
  }

  /** Height of the water surface at x (pixels from top). */
  private surface(x: number, f: FxFrame, layer: number): number {
    const { h, s, t } = f;
    const base = h + 30 * s - this.level * h * 0.24 + layer * 16 * s;
    const amp = (8 + 30 * this.surge) * s * (0.5 + 0.5 * this.level);
    let y = base + amp * Math.sin(x * 0.006 + t * 1.6 + layer * 1.3) + amp * 0.5 * Math.sin(x * 0.017 - t * 2.3 + layer);
    // Water-bending: raised hands pull a gaussian swell up beneath them.
    for (const hd of f.hands) {
      const lift = clamp01((h - hd.palm.y) / (h * 0.85)) * h * 0.3 * f.presence * (0.6 + 0.4 * hd.open);
      const sigma = (60 + 50 * hd.open) * s;
      y -= lift * Math.exp(-((x - hd.palm.x) ** 2) / (2 * sigma * sigma)) * (layer === 0 ? 1 : 0.7);
    }
    return y;
  }

  update(f: FxFrame) {
    const { ctx, s, dt, presence: p } = f;
    this.level += (p - this.level) * (1 - Math.exp(-dt / 0.8));
    this.surge *= Math.exp(-dt / 2.5);
    if (this.level < 0.003 && this.drops.length === 0 && this.ripples.length === 0) {
      this.trails = { left: [], right: [] };
      return;
    }

    // Tendril trails follow each hand for ~1.2 s.
    const seen = new Set<HandSide>();
    for (const hd of f.hands) {
      seen.add(hd.side);
      const tr = this.trails[hd.side];
      tr.push({ ...hd.palm });
      if (tr.length > 36) tr.shift();
      if (hd.speed > 0.3 && Math.random() < hd.speed * p) this.shed(hd, f);
      if (hd.prevPalm && p > 0.05) this.residue(hd, f);
    }
    for (const side of ['left', 'right'] as const) if (!seen.has(side)) this.trails[side].shift();

    // 1. Sea: three layered wave bands, back to front.
    const step = 10 * s;
    for (let layer = 2; layer >= 0; layer--) {
      ctx.beginPath();
      ctx.moveTo(0, f.h);
      let crest = Infinity;
      for (let x = 0; x <= f.w + step; x += step) {
        const y = this.surface(x, f, layer);
        crest = Math.min(crest, y);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(f.w, f.h);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, crest, 0, f.h);
      const a = (0.42 + 0.14 * (2 - layer)) * Math.min(1, this.level * 1.6);
      g.addColorStop(0, `hsla(${192 + layer * 6}, 85%, ${58 - layer * 8}%, ${a})`);
      g.addColorStop(1, `hsla(${212 + layer * 4}, 85%, ${20 - layer * 3}%, ${Math.min(1, a + 0.25)})`);
      ctx.fillStyle = g;
      ctx.fill();
    }
    // Foam on the front crest.
    ctx.beginPath();
    for (let x = 0; x <= f.w + step; x += step) {
      const y = this.surface(x, f, 0);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = `rgba(235,250,255,${0.55 * Math.min(1, this.level * 1.6)})`;
    ctx.lineWidth = 2.5 * s;
    ctx.stroke();

    // 2. Tendrils: thick translucent tube, bright core, specular highlight.
    for (const side of ['left', 'right'] as const) {
      const tr = this.trails[side];
      if (tr.length < 3 || p < 0.02) continue;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const [width, color] of [
        [26, `hsla(200, 85%, 55%, ${0.28 * p})`],
        [12, `hsla(190, 95%, 75%, ${0.4 * p})`],
        [3, `rgba(255,255,255,${0.6 * p})`],
      ] as [number, string][]) {
        ctx.strokeStyle = color;
        for (let i = 1; i < tr.length; i++) {
          const k = i / tr.length; // 0 = tail, 1 = head (at the hand)
          ctx.lineWidth = width * s * (0.2 + 0.8 * k) * (1 + 0.15 * Math.sin(f.t * 8 + i * 0.6));
          ctx.beginPath();
          ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
          ctx.lineTo(tr[i].x, tr[i].y);
          ctx.stroke();
        }
      }
    }

    // 3. Droplets with gravity; they splash into ripples at the surface.
    ctx.fillStyle = `hsla(195, 90%, 75%, 0.85)`;
    this.drops = this.drops.filter((d) => {
      d.vy += 1100 * s * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      const surf = this.surface(d.x, f, 0);
      if (d.vy > 0 && d.y > surf) {
        if (this.level > 0.05) this.ripples.push({ x: d.x, y: surf, r: 0, max: rand(20, 50) * s });
        return false;
      }
      if (d.y > f.h + 50 || d.x < -50 || d.x > f.w + 50) return false;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, d.r * 0.8, d.r * 1.2, Math.atan2(d.vy, d.vx) - Math.PI / 2, 0, Math.PI * 2);
      ctx.fill();
      return true;
    });

    // 4. Ripples: flattened expanding ellipses.
    this.ripples = this.ripples.filter((r) => {
      r.r += (r.max - r.r) * Math.min(1, dt * 3) + 15 * s * dt;
      const k = r.r / r.max;
      if (k > 0.97) return false;
      ctx.strokeStyle = `rgba(220,245,255,${0.6 * (1 - k)})`;
      ctx.lineWidth = 1.5 * s;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, r.r, r.r * 0.3, 0, 0, Math.PI * 2);
      ctx.stroke();
      return true;
    });
  }

  private shed(hd: HandPx, f: FxFrame) {
    for (let i = 0; i < 3; i++) {
      this.drops.push({
        x: hd.palm.x + rand(-10, 10) * f.s,
        y: hd.palm.y + rand(-10, 10) * f.s,
        vx: hd.vel.x * rand(0.3, 0.7) + rand(-60, 60) * f.s,
        vy: hd.vel.y * rand(0.3, 0.7) - rand(0, 120) * f.s,
        r: rand(2, 5) * f.s,
      });
    }
  }

  private residue(hd: HandPx, f: FxFrame) {
    const pc = f.paint;
    const r = (16 + 22 * hd.speed) * f.s;
    const g = pc.createRadialGradient(hd.palm.x, hd.palm.y, 0, hd.palm.x, hd.palm.y, r);
    g.addColorStop(0, `hsla(203, 75%, ${f.lightPaper ? 45 : 55}%, ${0.06 * f.presence})`);
    g.addColorStop(1, 'hsla(203, 75%, 50%, 0)');
    pc.save();
    pc.globalCompositeOperation = 'source-over';
    pc.fillStyle = g;
    pc.fillRect(hd.palm.x - r, hd.palm.y - r, r * 2, r * 2);
    pc.restore();
  }

  ambience(bg: CanvasRenderingContext2D, w: number, h: number, p: number) {
    if (p < 0.01) return;
    const g = bg.createLinearGradient(0, h, 0, 0);
    g.addColorStop(0, `rgba(30,110,190,${0.25 * p})`);
    g.addColorStop(1, `rgba(60,150,220,${0.08 * p})`);
    bg.fillStyle = g;
    bg.fillRect(0, 0, w, h);
  }
}
