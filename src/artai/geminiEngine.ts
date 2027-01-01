/**
 * Gemini engine: one image per locked phrase (a few seconds each), from the prompt
 * plus a snapshot of the PAINTING (never the webcam) so your strokes guide the
 * composition. Tries each configured image model in turn until one works.
 * Also offers `enhanceWithGemini()`: a cheap text model that composes the scene of the
 * final painting from what was signed.
 */

import { authId, type Auth } from '../semantic/shared';
import { ART } from '../config';
import { errorText, RateLimiter, type ArtCallbacks, type ArtEngine } from './types';

type GenAI = import('@google/genai').GoogleGenAI;
const clients = new Map<string, Promise<GenAI>>();
function client(auth: Auth): Promise<GenAI> {
  const id = authId(auth);
  let c = clients.get(id);
  if (!c) {
    c = import('@google/genai').then(({ GoogleGenAI }) =>
      auth.kind === 'own'
        ? new GoogleGenAI({ apiKey: auth.key })
        : // Shared access: through the SL2A proxy, which adds the real key; the ticket pays for the call.
          new GoogleGenAI({ apiKey: 'shared', httpOptions: { baseUrl: `${auth.proxy}/gemini/`, headers: { 'X-SL2A-Ticket': auth.ticket } } }),
    );
    clients.set(id, c);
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
  private pending: { prompt: string; image: string; tag?: number } | null = null;
  private modelIdx = 0;
  private closed = false;
  private timer: number | null = null;

  constructor(
    private auth: Auth,
    private limiter: RateLimiter,
    private cb: ArtCallbacks,
  ) {
    cb.onStatus({ kind: 'ready' });
  }

  streamFrame(): void {
    /* not a realtime engine */
  }

  phrase(prompt: string, image: string, tag?: number): void {
    this.pending = { prompt, image, tag };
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
    if (!this.limiter.take(1)) { // one is kept for the final painting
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
        if (url) this.cb.onImage(url, false, req.tag);
        this.cb.onStatus({ kind: 'ready', note: ART.gemini.imageModels[this.modelIdx] });
      })
      .catch((err) => this.cb.onStatus({ kind: 'error', message: errorText(err) }))
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }

  private async generate(prompt: string, image: string): Promise<string | null> {
    const ai = await client(this.auth);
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
                    `the subject must be clearly visible and recognizable. Paint pictures only, with no writing, letters, numbers or captions anywhere. Paint: ${prompt}`,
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

  /** Final painting: replaces anything queued, waits for a running request, skips the min interval. */
  async final(prompt: string, image: string, tag?: number): Promise<void> {
    this.pending = null;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    for (let i = 0; this.busy && i < 150; i++) await new Promise((r) => setTimeout(r, 200));
    if (!this.limiter.take()) {
      this.cb.onStatus({ kind: 'limited', note: 'per-minute cap reached; no final painting' });
      return;
    }
    this.busy = true;
    this.cb.onStatus({ kind: 'working' });
    try {
      const url = await this.generate(prompt, image);
      if (url) this.cb.onImage(url, false, tag);
      this.cb.onStatus({ kind: 'ready', note: 'final painting' });
    } catch (err) {
      this.cb.onStatus({ kind: 'error', message: errorText(err) });
    } finally {
      this.busy = false;
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
  }
}

/** Loads the client library ahead of the first request. */
export function warmGemini(auth: Auth): void {
  client(auth).catch(() => {}); // any error shows when it is used
}

/** Gemini text model: what was signed -> one scene description. Returns null on any failure, or if it takes too long. */
export async function enhanceWithGemini(auth: Auth, instruction: string, maxChars = 300): Promise<string | null> {
  const deadline = performance.now() + ART.gemini.sceneTimeoutMs;
  try {
    const ai = await client(auth);
    for (const model of ART.gemini.textModels) {
      try {
        const late = new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('no answer in time')), Math.max(0, deadline - performance.now())));
        const res = await Promise.race([ai.models.generateContent({ model, contents: instruction }), late]);
        const text = res.text?.trim().replace(/\s*\n+\s*/g, ' ');
        if (text && text.length <= maxChars) return text;
        // Too long: up to the last whole sentence that fits.
        if (text) return text.slice(0, maxChars).replace(/([.!?])[^.!?]*$/, '$1');
      } catch (err) {
        if (!isModelMissing(err)) throw err;
      }
    }
  } catch (err) {
    console.warn('[gemini enhancer]', errorText(err));
  }
  return null;
}
