/**
 * ART RECORDER: films the art while you sign, for "Save video".
 *
 * Draws the picture (paper + AI art + caption, never the webcam) onto its own canvas
 * and records that canvas with the browser's MediaRecorder. Everything stays on this
 * device: nothing is uploaded. No sound.
 */

export const VIDEO = {
  /** Longest side of the video, px. */
  maxSide: 1280,
  fps: 30,
  bitsPerSecond: 6_000_000,
};

/** MP4 first (plays everywhere, iPhone Photos included), WebM where MP4 can't be recorded. */
const TYPES = ['video/mp4;codecs=avc1.4D0028', 'video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/** The video format this browser can record, or null if it can't record at all. */
export function videoType(): string | null {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return null;
  return TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

export class ArtRecorder {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private recorder: MediaRecorder;
  private chunks: Blob[] = [];
  private lastFrame = -Infinity;

  /**
   * @param draw draws the picture into a w × h area
   * @param size current size of the picture on screen (it can change if a phone is turned)
   */
  constructor(
    type: string,
    private draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    private size: () => { width: number; height: number },
  ) {
    const { width, height } = size();
    const s = Math.min(1, VIDEO.maxSide / Math.max(width, height, 1));
    // H.264 needs even sides.
    this.canvas.width = Math.max(2, Math.round((width * s) / 2) * 2);
    this.canvas.height = Math.max(2, Math.round((height * s) / 2) * 2);
    this.ctx = this.canvas.getContext('2d')!;
    this.recorder = new MediaRecorder(this.canvas.captureStream(VIDEO.fps), { mimeType: type, videoBitsPerSecond: VIDEO.bitsPerSecond });
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
  }

  /** Filming has begun (it waits for the first picture, so the video doesn't open on blank paper). */
  get started() {
    return this.recorder.state !== 'inactive';
  }

  /** Call once per animation frame. */
  frame(now: number) {
    if (this.recorder.state !== 'recording' || now - this.lastFrame < 1000 / VIDEO.fps - 4) return;
    this.lastFrame = now;
    this.render();
  }

  /** Start filming, or carry on after pause(). */
  roll() {
    if (this.recorder.state === 'paused') this.recorder.resume();
    else if (this.recorder.state === 'inactive') {
      this.render();
      this.recorder.start(1000);
    }
  }
  /** Leave out a wait. */
  pause() {
    if (this.recorder.state === 'recording') this.recorder.pause();
  }

  /** Finish the video. */
  stop(): Promise<Blob | null> {
    return new Promise((resolve) => {
      const done = () => {
        this.release();
        resolve(this.chunks.length ? new Blob(this.chunks, { type: this.recorder.mimeType.split(';')[0] || 'video/mp4' }) : null);
      };
      if (this.recorder.state === 'inactive') return done();
      this.recorder.onstop = done;
      this.recorder.stop();
    });
  }

  /** Throw the video away. */
  cancel() {
    this.recorder.onstop = null;
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    this.release();
  }

  private release() {
    this.recorder.stream.getTracks().forEach((t) => t.stop());
  }

  private render() {
    const { width: W, height: H } = this.canvas;
    const { width, height } = this.size();
    // Fit the picture; it only leaves bars if the phone was turned while recording.
    const s = Math.min(W / width, H / height);
    let w = width * s;
    let h = height * s;
    if (W - w < 4 && H - h < 4) [w, h] = [W, H];
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(1, 0, 0, 1, (W - w) / 2, (H - h) / 2);
    this.draw(ctx, w, h);
  }
}

/** Draw a caption like the one on screen: centred, near the bottom, wrapped. */
export function drawCaption(ctx: CanvasRenderingContext2D, w: number, h: number, text: string, alpha: number) {
  const size = Math.round(Math.max(18, Math.min(w, h) * 0.045));
  ctx.save();
  ctx.font = `${size}px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const max = w * 0.86;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max - size * 1.6) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  lines.push(line);
  const lh = size * 1.35;
  const bw = Math.min(max, Math.max(...lines.map((l) => ctx.measureText(l).width)) + size * 1.6);
  const bh = lines.length * lh + size * 0.8;
  const y = h - h * 0.05 - bh;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(10, 10, 14, 0.6)';
  ctx.beginPath();
  const x = (w - bw) / 2;
  const r = size * 0.5;
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + bw, y, x + bw, y + bh, r);
  ctx.arcTo(x + bw, y + bh, x, y + bh, r);
  ctx.arcTo(x, y + bh, x, y, r);
  ctx.arcTo(x, y, x + bw, y, r);
  ctx.fill();
  ctx.fillStyle = '#fff';
  lines.forEach((l, i) => ctx.fillText(l, w / 2, y + size * 0.4 + lh * (i + 0.5)));
  ctx.restore();
}
