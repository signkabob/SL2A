/**
 * Gemini engine: one image per locked phrase (a few seconds each), from the prompt
 * plus a snapshot of the PAINTING (never the webcam) so your strokes guide the
 * composition. Tries each configured image model in turn until one works.
 * Also offers `enhance()`: a cheap text model that rewrites ASL gloss into a scene.
 */

import { ART } from '../config';
import { errorText, RateLimiter, type ArtCallbacks, type ArtEngine } from './types';

type GenAI = import('@google/genai').GoogleGenAI;
const clients = new Map<string, Promise<GenAI>>();
function client(key: string): Promise<GenAI> {
  let c = clients.get(key);
  if (!c) {
    c = import('@google/genai').then(({ GoogleGenAI }) => new GoogleGenAI({ apiKey: key }));
    clients.set(key, c);
  }
  return c;
}

const isModelMissing = (err: unknown) => {
  const s = errorText(err);
  return /\b404\b|not found|not supported|NOT_FOUND/i.test(s);
};

export class GeminiEngine implements ArtEngine {
  readonly realtime = false;
  private busy = false;
  private lastAt = -Infinity;
  private pending: { prompt: string; image: string } | null = null;
  private modelIdx = 0;
  private closed = false;
  private timer: number | null = null;

  constructor(
    private key: string,
    private limiter: RateLimiter,
    private cb: ArtCallbacks,
  ) {
    cb.onStatus({ kind: 'ready' });
  }

  streamFrame(): void {
    /* not a realtime engine */
  }

  phrase(prompt: string, image: string): void {
    this.pending = { prompt, image };
    this.pump();
  }

  /** Runs the newest pending request once the minimum interval has passed. */
  private pump() {
    if (this.busy || !this.pending || this.closed) return;
    const wait = this.lastAt + ART.gemini.minIntervalMs - performance.now();
    if (wait > 0) {
      if (this.timer === null) this.timer = window.setTimeout(() => ((this.timer = null), this.pump()), wait);
      return;
    }
    if (!this.limiter.take()) {
      this.cb.onStatus({ kind: 'limited', note: 'per-minute cap reached' });
      return;
    }
    const req = this.pending;
    this.pending = null;
    this.busy = true;
    this.lastAt = performance.now();
    this.cb.onStatus({ kind: 'working' });
    this.generate(req.prompt, req.image)
      .then((url) => {
        // Still shown if the session ended meanwhile: it has already been paid for.
        if (url) this.cb.onImage(url, false);
        this.cb.onStatus({ kind: 'ready', note: ART.gemini.imageModels[this.modelIdx] });
      })
      .catch((err) => this.cb.onStatus({ kind: 'error', message: errorText(err) }))
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }

  private async generate(prompt: string, image: string): Promise<string | null> {
    const ai = await client(this.key);
    const [, mimeType = 'image/jpeg', data = ''] = /^data:([^;]+);base64,(.*)$/.exec(image) ?? [];
    for (; this.modelIdx < ART.gemini.imageModels.length; this.modelIdx++) {
      const model = ART.gemini.imageModels[this.modelIdx];
      try {
        const res = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    'Create a finished painting. The attached image is only loose inspiration for colours and layout; ' +
                    `the subject must be clearly visible and recognizable. Paint: ${prompt}`,
                },
                { inlineData: { mimeType, data } },
              ],
            },
          ],
          config: { responseModalities: ['TEXT', 'IMAGE'] },
        });
        for (const part of res.candidates?.[0]?.content?.parts ?? []) {
          if (part.inlineData?.data) return `data:${part.inlineData.mimeType ?? 'image/png'};base64,${part.inlineData.data}`;
        }
        const why = res.candidates?.[0]?.finishReason ?? res.promptFeedback?.blockReason ?? 'no image returned';
        throw new Error(`${model}: ${why}`);
      } catch (err) {
        if (isModelMissing(err) && this.modelIdx < ART.gemini.imageModels.length - 1) continue;
        throw err;
      }
    }
    this.modelIdx = 0;
    return null;
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
  }
}

/** Gemini text model: ASL gloss -> one-line scene description. Returns null on any failure. */
export async function enhanceWithGemini(key: string, instruction: string): Promise<string | null> {
  try {
    const ai = await client(key);
    for (const model of ART.gemini.textModels) {
      try {
        const res = await ai.models.generateContent({ model, contents: instruction });
        const text = res.text?.trim().split('\n')[0];
        if (text) return text.slice(0, 300);
      } catch (err) {
        if (!isModelMissing(err)) throw err;
      }
    }
  } catch (err) {
    console.warn('[gemini enhancer]', errorText(err));
  }
  return null;
}
