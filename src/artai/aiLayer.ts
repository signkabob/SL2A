/**
 * AI layer: a canvas over the paper. Generated images
 * crossfade in (fast for realtime frames, slow for one-off images) and are
 * stretched to the canvas (snapshots are taken at the canvas aspect ratio).
 */

export class AiLayer {
  private ctx: CanvasRenderingContext2D;
  private prev: HTMLImageElement | null = null;
  private cur: HTMLImageElement | null = null;
  private t = 1;
  private fadeMs = 1000;
  private dirty = false;
  private token = 0;

  constructor(public canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  resize(w: number, h: number) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.dirty = true;
  }

  get hasImage() {
    return !!this.cur;
  }

  /** Crossfade to this image. Resolves once it has loaded and starts showing (or failed). */
  show(url: string, fadeMs: number): Promise<void> {
    const img = new Image();
    const settled = new Promise<void>((resolve) => {
      img.addEventListener('load', () => resolve());
      img.addEventListener('error', () => resolve());
    });
    img.crossOrigin = 'anonymous'; // keeps the canvas exportable (fal CDN sends CORS headers)
    img.decoding = 'async';
    const my = ++this.token;
    img.onload = () => {
      if (my !== this.token && fadeMs > 400) return; // a newer slow image superseded this one
      this.prev = this.t >= 1 ? this.cur : this.prev ?? this.cur;
      this.cur = img;
      this.t = 0;
      this.fadeMs = Math.max(1, fadeMs);
      this.dirty = true;
    };
    img.onerror = () => console.warn('[ai layer] could not load image');
    // Blob URLs (raw bytes from realtime engines) are freed once loaded or failed.
    if (url.startsWith('blob:')) {
      const free = () => URL.revokeObjectURL(url);
      img.addEventListener('load', free);
      img.addEventListener('error', free);
    }
    img.src = url;
    return settled;
  }

  clear(): void {
    this.prev = this.cur = null;
    this.t = 1;
    this.token++;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  update(dt: number): void {
    if (!this.cur) return;
    if (this.t < 1) {
      this.t = Math.min(1, this.t + (dt * 1000) / this.fadeMs);
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const { width: w, height: h } = this.canvas;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    if (this.prev && this.t < 1) ctx.drawImage(this.prev, 0, 0, w, h);
    ctx.globalAlpha = this.t; // over the previous image, or fading in from paper
    ctx.drawImage(this.cur, 0, 0, w, h);
    ctx.globalAlpha = 1;
    if (this.t >= 1) this.prev = null;
  }
}
