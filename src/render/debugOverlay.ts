/**
 * DEBUG OVERLAY (toggle with the bug button or the "D" key). Draws, on top of
 * everything:
 *   - MediaPipe hand skeletons, upper-body pose and face points (image space,
 *     aligned with the ghost video, which uses object-fit: cover)
 *   - the torso frame axes and signing-space zone boxes (in image space)
 *   - crosshairs where each palm lands on the PAINTING (canvas space)
 *   - a panel of raw feature values, what Sign-Speak heard, and the art prompt
 */

import { HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import { MEDIAPIPE_VERSION, SIGNING_SPACE } from '../config';
import type { SemanticState } from '../semantic/semanticModulator';
import type { SemanticStatus } from '../semantic/signSpeakClient';
import { fromSigningSpace, signingSpaceToCanvas } from '../tracking/signingSpace';
import type { FrameFeatures, HandFeatures, Vec2 } from '../tracking/types';
import type { Mood } from './palette';
import type { SessionDescription } from '../tracking/sessionSummary';

export interface DebugInfo {
  fps: number;
  delegate: string;
  semanticStatus: SemanticStatus;
  semantic: SemanticState;
  mood: Mood;
  mirror: boolean;
  videoW: number;
  videoH: number;
  /** Recent Sign-Speak server events. */
  events?: string[];
  /** Locked words [+ interim words] from Sign-Speak. */
  heard?: string;
  /** The prompt the art engine currently receives. */
  prompt?: string;
  /** Facial mood + hand movement of the last recording. */
  session?: SessionDescription | null;
  /** The prompt used for the last final painting. */
  finalPrompt?: string;
  /** Sign placements of the last recording. */
  placements?: string[];

}

const UPPER_BODY = new Set([0, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
const SIDE_COLOR = { left: '#2fd4ff', right: '#ff5fa2' };

export function drawDebug(canvas: HTMLCanvasElement, f: FrameFeatures | null, info: DebugInfo) {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const dpr = W / canvas.clientWidth || 1;

  // object-fit: cover mapping from normalised video coords to screen pixels.
  const scale = Math.max(W / (info.videoW || 1), H / (info.videoH || 1));
  const dw = info.videoW * scale;
  const dh = info.videoH * scale;
  const ox = (W - dw) / 2;
  const oy = (H - dh) / 2;
  const S = (p: Vec2): Vec2 => ({ x: ox + (info.mirror ? 1 - p.x : p.x) * dw, y: oy + p.y * dh });

  if (f) {
    // Signing-space zones, drawn as quads in the (possibly rotated) torso frame.
    const zone = (x0: number, x1: number, y0: number, y1: number, color: string, label: string) => {
      const pts = [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ].map((p) => S(fromSigningSpace(p, f.torso, f.aspect)));
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([6 * dpr, 4 * dpr]);
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = `${11 * dpr}px ui-monospace, monospace`;
      ctx.fillText(label, Math.min(...pts.map((p) => p.x)) + 4 * dpr, Math.min(...pts.map((p) => p.y)) + 13 * dpr);
    };
    const { sideX, highY, lowY } = SIGNING_SPACE;
    zone(-sideX, sideX, lowY, highY, 'rgba(120,255,160,0.9)', 'neutral');
    zone(-sideX, sideX, highY, highY + 1.3, 'rgba(255,220,90,0.9)', 'high');
    zone(-sideX, sideX, lowY - 1.0, lowY, 'rgba(255,150,80,0.9)', 'low');
    zone(sideX, sideX + 1.2, lowY, highY + 1.3, 'rgba(180,140,255,0.9)', 'side');
    zone(-sideX - 1.2, -sideX, lowY, highY + 1.3, 'rgba(180,140,255,0.9)', 'side');

    // Torso axes.
    const o = S(fromSigningSpace({ x: 0, y: 0 }, f.torso, f.aspect));
    const ax = S(fromSigningSpace({ x: 0.6, y: 0 }, f.torso, f.aspect));
    const ay = S(fromSigningSpace({ x: 0, y: 0.6 }, f.torso, f.aspect));
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = '#ff4d4d';
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(ax.x, ax.y);
    ctx.stroke();
    ctx.strokeStyle = '#4dff7a';
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(ay.x, ay.y);
    ctx.stroke();

    // Pose (upper body only).
    if (f.pose.length) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 2 * dpr;
      for (const c of PoseLandmarker.POSE_CONNECTIONS) {
        if (!UPPER_BODY.has(c.start) || !UPPER_BODY.has(c.end)) continue;
        const a = S(f.pose[c.start]);
        const b = S(f.pose[c.end]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // Face points (sparse).
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    f.face.outline.forEach((p, i) => {
      if (i % 6) return;
      const q = S(p);
      ctx.fillRect(q.x - dpr, q.y - dpr, 2 * dpr, 2 * dpr);
    });

    // Hands.
    for (const hand of [f.left, f.right]) {
      if (!hand) continue;
      drawHand(ctx, hand, S, dpr);
      // Where this palm paints on the canvas.
      const c = signingSpaceToCanvas(hand.palm, W, H, info.mirror);
      ctx.strokeStyle = SIDE_COLOR[hand.side];
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 14 * dpr, 0, Math.PI * 2);
      ctx.moveTo(c.x - 22 * dpr, c.y);
      ctx.lineTo(c.x + 22 * dpr, c.y);
      ctx.moveTo(c.x, c.y - 22 * dpr);
      ctx.lineTo(c.x, c.y + 22 * dpr);
      ctx.stroke();
    }
  }

  drawPanel(ctx, f, info, dpr);
}

function drawHand(ctx: CanvasRenderingContext2D, hand: HandFeatures, S: (p: Vec2) => Vec2, dpr: number) {
  ctx.strokeStyle = SIDE_COLOR[hand.side];
  ctx.lineWidth = 2 * dpr;
  for (const c of HandLandmarker.HAND_CONNECTIONS) {
    const a = S(hand.image[c.start]);
    const b = S(hand.image[c.end]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  for (const p of hand.image) {
    const q = S(p);
    ctx.beginPath();
    ctx.arc(q.x, q.y, 2.5 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPanel(ctx: CanvasRenderingContext2D, f: FrameFeatures | null, info: DebugInfo, dpr: number) {
  const n = (v: number, d = 2) => (v >= 0 ? ' ' : '') + v.toFixed(d);
  const bar = (v: number) => '█'.repeat(Math.round(Math.min(1, Math.max(0, v)) * 10)).padEnd(10, '·');
  const lines: string[] = [
    `fps ${info.fps.toFixed(0)}  mediapipe ${MEDIAPIPE_VERSION} (${info.delegate})`,
    `torso ${f?.torso.measured ? 'measured' : 'assumed'}  W=${f ? f.torso.shoulderWidth.toFixed(3) : '-'}`,
  ];
  const hand = (h: HandFeatures | null, label: string) => {
    if (!h) return lines.push(`${label}: —`);
    lines.push(
      `${label}: ${h.zone.padEnd(10)} x${n(h.palm.x)} y${n(h.palm.y)} z${n(h.palm.z)}`,
      `   speed ${h.speed.toFixed(2)}  accel ${h.acceleration.toFixed(1)}`,
      `   tension ${bar(h.tension)} ${h.tension.toFixed(2)}  spread ${h.spread.toFixed(2)}`,
    );
  };
  hand(f?.left ?? null, 'L hand');
  hand(f?.right ?? null, 'R hand');
  if (f) {
    lines.push(
      `symmetry ${bar(f.symmetry)} ${f.symmetry.toFixed(2)}   energy ${bar(f.energy)}`,
      `face ${f.face.present ? 'yes' : 'no '}  brow↑ ${bar(f.face.browRaise)}  brow↓ ${bar(f.face.browFurrow)}`,
      `     mouth ${bar(f.face.mouthOpen)}  tilt ${n((f.face.headTilt * 180) / Math.PI, 1)}°`,
    );
  }
  lines.push(
    `mood temp ${n(info.mood.temperature)} contrast ${info.mood.contrast.toFixed(2)} texture ${info.mood.texture.toFixed(2)}`,
    `semantic ${info.semanticStatus.kind}${info.semanticStatus.kind === 'error' ? ' (' + info.semanticStatus.message + ')' : ''}`,
    `   hue ${info.semantic.hueShift.toFixed(0)}°  valence ${n(info.semantic.valence)}  arousal ${info.semantic.arousal.toFixed(2)}  wash ${info.semantic.wash.toFixed(2)}`,
  );
  for (const e of info.events ?? []) lines.push(...wrap(`ss      ${e}`, 84));
  lines.push(...wrap(`heard   ${info.heard || '-'}`, 84));
  if (info.prompt) lines.push(...wrap(`prompt  ${info.prompt}`, 84));
  if (info.session) {
    const s = info.session.stats;
    const f = (k: string) => (s[k] ?? 0).toFixed(2);
    lines.push(
      `session face ${s.faceFrames} frames: smile ${f('smile')} frown ${f('frown')} brow↑ ${f('browRaise')} brow↓ ${f('browFurrow')} mouth ${f('mouth')}`,
      `        hands ${s.handFrames} frames: energy ${f('energy')} (peak ${f('energyPeak')}) tension ${f('tension')} sym ${f('symmetry')}`,
      `        zones high ${f('high')} low ${f('low')} side ${f('side')}  flutter ${f('wiggle')}`,
    );
  }
  if (info.placements?.length) lines.push(...wrap(`placed  ${info.placements.join(' | ')}`, 84));
  if (info.finalPrompt) lines.push(...wrap(`final   ${info.finalPrompt}`, 84));


  const fs = 12 * dpr;
  ctx.font = `${fs}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const lh = fs * 1.35;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 20 * dpr;
  const h = lines.length * lh + 14 * dpr;
  const x = 12 * dpr;
  const y = 12 * dpr;
  ctx.fillStyle = 'rgba(8,8,14,0.78)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#d8f5e0';
  lines.forEach((l, i) => ctx.fillText(l, x + 10 * dpr, y + 7 * dpr + (i + 0.8) * lh));
}

/** Splits a long line into chunks of at most `width` characters, at spaces. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + word.length + 1 > width) {
      out.push(line);
      line = '        ' + word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}
