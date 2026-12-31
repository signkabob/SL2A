/**
 * Mock engine (enable with ?mockart=1): draws a placeholder "AI image" from the
 * prompt locally, so the whole sign -> prompt -> art pipeline can be tested
 * without keys or network.
 */

import type { ArtCallbacks, ArtEngine } from './types';

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export class MockEngine implements ArtEngine {
  /** ?mockart=rt behaves like a realtime engine (frames in, images out), for testing. */
  readonly realtime = new URLSearchParams(window.location.search).get('mockart') === 'rt';
  constructor(private cb: ArtCallbacks) {
    cb.onStatus({ kind: 'ready', note: this.realtime ? 'mock realtime' : 'mock' });
  }
  streamFrame(prompt: string, image: string, tag?: number): void {
    if (!this.realtime) return;
    // Test hook: record what a realtime engine would receive.
    ((window as unknown as { __sl2aFrames?: unknown[] }).__sl2aFrames ??= []).push({ t: performance.now(), prompt, tag });
    this.render(prompt, image, true, tag, 250);
  }
  final(prompt: string, image: string, tag?: number): Promise<void> {
    return new Promise((resolve) => {
      const done = this.cb.onImage;
      this.cb = { ...this.cb, onImage: (url, rt, tg) => (done(url, rt, tg), (this.cb = { ...this.cb, onImage: done }), resolve()) };
      this.phrase(prompt, image, tag);
    });
  }
  phrase(prompt: string, image: string, tag?: number): void {
    if (this.realtime) return this.streamFrame(prompt, image, tag);
    this.render(prompt, image, false, tag, 300);
  }
  private render(prompt: string, image: string, realtime: boolean, tag: number | undefined, delay: number): void {
    this.cb.onStatus({ kind: 'working' });
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width || 512;
      c.height = img.height || 512;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      let h = hash(prompt);
      const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0) / 2 ** 32);
      const hue = h % 360;
      const g = ctx.createLinearGradient(0, 0, c.width, c.height);
      g.addColorStop(0, `hsla(${hue},70%,55%,0.75)`);
      g.addColorStop(1, `hsla(${(hue + 120) % 360},70%,35%,0.75)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, c.width, c.height);
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = `hsla(${(hue + rnd() * 90) % 360},80%,${40 + rnd() * 40}%,0.5)`;
        ctx.beginPath();
        ctx.arc(rnd() * c.width, rnd() * c.height, 10 + rnd() * c.width * 0.15, 0, Math.PI * 2);
        ctx.fill();
      }
      window.setTimeout(() => {
        this.cb.onImage(c.toDataURL('image/png'), realtime, tag);
        this.cb.onStatus({ kind: 'ready', note: 'mock' });
      }, delay);
    };
    img.src = image;
  }
  close(): void {}
}
