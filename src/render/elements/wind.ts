/**
 * WIND: air currents become visible as streaming lines. Each hand is the eye
 * of a vortex (spin direction follows how you circle it), the overall gust
 * follows your hand movement, and leaves tumble through the flow. The summon is
 * a gust that sweeps out from the hands with an expanding spiral. The painting
 * keeps faint airy streaks.
 */
import { clamp01, rand, type ElementLayer, type FxFrame } from './common';
import type { HandSide, Vec2 } from '../../tracking/types';

interface Stream {
  pts: Vec2[];
  life: number;
  max: number;
  boost: Vec2;
}
interface Leaf {
  x: number;
  y: number;
  rot: number;
  vr: number;
  size: number;
  hue: number;
}
interface Spiral {
  x: number;
  y: number;
  age: number;
}

const MAX_STREAMS = 450;

export class WindLayer implements ElementLayer {
  private streams: Stream[] = [];
  private leaves: Leaf[] = [];
  private spirals: Spiral[] = [];
  private gust: Vec2 = { x: 0, y: 0 };
  private spin: Record<HandSide, number> = { left: -1, right: 1 };
  private prevVel: Record<HandSide, Vec2 | null> = { left: null, right: null };
  private acc = 0;

  resize() {}
  clear() {
    this.streams = [];
    this.leaves = [];
    this.spirals = [];
  }

  /** Velocity field (px/s): gust + base drift + a vortex around each hand. */
  private field(x: number, y: number, f: FxFrame): Vec2 {
    const p = f.presence;
    let vx = this.gust.x * 0.8 + 70 * f.s * p;
    let vy = this.gust.y * 0.8 - 12 * f.s * p;
    for (const h of f.hands) {
      const dx = x - h.palm.x;
      const dy = y - h.palm.y;
      const r = Math.hypot(dx, dy) + 30 * f.s;
      const strength = p * (500 + 900 * h.speed) * f.s * Math.min(1, (90 * f.s) / r);
      vx += (-dy / r) * strength * this.spin[h.side];
      vy += (dx / r) * strength * this.spin[h.side];
    }
    return { x: vx, y: vy };
  }

  private spawnStream(x: number, y: number, boost: Vec2 = { x: 0, y: 0 }) {
    if (this.streams.length >= MAX_STREAMS) return;
    this.streams.push({ pts: [{ x, y }], life: 0, max: rand(0.6, 1.6), boost });
  }

  trigger(a: Vec2, strength: number, f: FxFrame) {
    for (let i = 0; i < 240 * strength; i++) {
      const ang = rand(0, Math.PI * 2);
      const sp = rand(250, 800) * f.s;
      this.spawnStream(a.x + Math.cos(ang) * 20 * f.s, a.y + Math.sin(ang) * 20 * f.s, { x: Math.cos(ang) * sp, y: Math.sin(ang) * sp });
    }
    this.spirals.push({ x: a.x, y: a.y, age: 0 });
  }

  update(f: FxFrame) {
    const { ctx, s, dt, presence: p } = f;
    if (p < 0.005 && !this.streams.length && !this.spirals.length) {
      this.leaves = [];
      return;
    }

    // Gust follows the mean hand velocity; spin follows each hand's turning.
    const target = { x: 0, y: 0 };
    for (const h of f.hands) {
      target.x += h.vel.x / f.hands.length;
      target.y += h.vel.y / f.hands.length;
      const pv = this.prevVel[h.side];
      if (pv && h.speed > 0.2) {
        const cross = pv.x * h.vel.y - pv.y * h.vel.x; // + = turning clockwise on screen
        if (Math.abs(cross) > 1000 * s * s) this.spin[h.side] += (Math.sign(cross) - this.spin[h.side]) * Math.min(1, dt * 3);
      }
      this.prevVel[h.side] = { ...h.vel };
    }
    this.gust.x += (target.x * 0.6 - this.gust.x) * Math.min(1, dt * 1.5);
    this.gust.y += (target.y * 0.6 - this.gust.y) * Math.min(1, dt * 1.5);

    // Spawn streamlines around the hands and from the upwind edge.
    const handSpeed = f.hands.reduce((a, h) => a + h.speed, 0);
    this.acc += p * (140 + 380 * handSpeed) * dt;
    while (this.acc >= 1) {
      this.acc--;
      if (f.hands.length && Math.random() < 0.6) {
        const h = f.hands[Math.floor(Math.random() * f.hands.length)];
        const r = rand(20, 170) * s;
        const a = rand(0, Math.PI * 2);
        this.spawnStream(h.palm.x + Math.cos(a) * r, h.palm.y + Math.sin(a) * r);
      } else {
        this.spawnStream(this.gust.x >= 0 ? rand(-40, f.w * 0.3) : rand(f.w * 0.7, f.w + 40), rand(0, f.h));
      }
    }

    // Leaves drift in while the wind blows.
    while (p > 0.15 && this.leaves.length < 26) {
      this.leaves.push({ x: rand(0, f.w), y: rand(0, f.h), rot: rand(0, 6), vr: rand(-5, 5), size: rand(5, 11) * s, hue: rand(70, 130) });
    }

    // Streamlines.
    const light = f.lightPaper;
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.7 * s;
    this.streams = this.streams.filter((st) => {
      st.life += dt;
      if (st.life > st.max) return false;
      const head = st.pts[st.pts.length - 1];
      const v = this.field(head.x, head.y, f);
      st.boost.x *= 1 - 2 * dt;
      st.boost.y *= 1 - 2 * dt;
      st.pts.push({ x: head.x + (v.x + st.boost.x) * dt, y: head.y + (v.y + st.boost.y) * dt });
      if (st.pts.length > 12) st.pts.shift();
      const k = st.life / st.max;
      const a = Math.sin(k * Math.PI) * 0.55 * clamp01(p * 1.5 + 0.2);
      ctx.strokeStyle = light ? `hsla(205, 35%, 42%, ${a})` : `hsla(190, 70%, 88%, ${a})`;
      ctx.beginPath();
      st.pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.stroke();
      // Occasional airy residue on the painting.
      if (Math.random() < 0.04 * p && st.pts.length > 3) {
        const pc = f.paint;
        pc.save();
        pc.globalCompositeOperation = 'source-over';
        pc.strokeStyle = light ? `hsla(205, 30%, 50%, 0.06)` : `hsla(190, 60%, 85%, 0.06)`;
        pc.lineWidth = 1.2 * s;
        pc.beginPath();
        st.pts.forEach((q, i) => (i ? pc.lineTo(q.x, q.y) : pc.moveTo(q.x, q.y)));
        pc.stroke();
        pc.restore();
      }
      return true;
    });

    // Leaves tumble through the field and wrap around the edges.
    this.leaves = this.leaves.filter((l) => {
      const v = this.field(l.x, l.y, f);
      l.x += v.x * 0.7 * dt + Math.sin(f.t * 3 + l.hue) * 20 * s * dt;
      l.y += v.y * 0.7 * dt + 25 * s * dt;
      l.rot += l.vr * dt;
      if (l.x < -30) l.x = f.w + 20;
      if (l.x > f.w + 30) l.x = -20;
      if (l.y > f.h + 30) l.y = -20;
      if (l.y < -30) l.y = f.h + 20;
      if (p < 0.08 && Math.random() < dt) return false;
      ctx.save();
      ctx.translate(l.x, l.y);
      ctx.rotate(l.rot);
      ctx.globalAlpha = clamp01(p * 2);
      ctx.fillStyle = `hsl(${l.hue}, 45%, ${light ? 40 : 55}%)`;
      ctx.beginPath();
      ctx.ellipse(0, 0, l.size, l.size * 0.45, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;
    });

    // Swirl arcs around each hand.
    for (const h of f.hands) {
      const a0 = f.t * 5 * this.spin[h.side];
      ctx.strokeStyle = light ? `hsla(205, 35%, 40%, ${0.35 * p})` : `hsla(190, 80%, 90%, ${0.4 * p})`;
      ctx.lineWidth = 2 * s;
      for (let i = 0; i < 3; i++) {
        const r = (32 + i * 26) * s * (1 + 0.6 * h.speed);
        ctx.beginPath();
        ctx.arc(h.palm.x, h.palm.y, r, a0 + i * 2.1, a0 + i * 2.1 + 1.5 + h.speed);
        ctx.stroke();
      }
    }

    // Summon spirals.
    this.spirals = this.spirals.filter((sp) => {
      sp.age += dt;
      if (sp.age > 1.6) return false;
      const k = sp.age / 1.6;
      ctx.strokeStyle = light ? `hsla(205, 40%, 40%, ${0.6 * (1 - k)})` : `hsla(190, 85%, 92%, ${0.7 * (1 - k)})`;
      ctx.lineWidth = 3 * s * (1 - k);
      ctx.beginPath();
      for (let a = 0; a < Math.PI * 6; a += 0.15) {
        const r = (a / (Math.PI * 6)) * 260 * s * (0.3 + k);
        const x = sp.x + Math.cos(a + sp.age * 6) * r;
        const y = sp.y + Math.sin(a + sp.age * 6) * r;
        if (a === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      return true;
    });
  }

  ambience(bg: CanvasRenderingContext2D, w: number, h: number, p: number) {
    if (p < 0.01) return;
    bg.fillStyle = `rgba(210,230,240,${0.1 * p})`;
    bg.fillRect(0, 0, w, h);
  }
}
