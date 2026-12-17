/**
 * ELEMENT RECOGNIZER: combines teach-mode templates (priority) and built-in
 * detectors into debounced ElementDetections. Fed one FrameFeatures per new
 * video frame. Also handles Teach-mode recording.
 */

import { ELEMENTS } from '../config';
import type { FrameFeatures } from '../tracking/types';
import { scoreElements } from './heuristics';
import { toSample, type FrameSample } from './samples';
import { TemplateStore } from './templates';
import { ELEMENT_IDS, type ElementDetection, type ElementId } from './types';

const BUFFER_MS = 3500;

interface Recording {
  element: ElementId;
  until: number;
  samples: FrameSample[];
  done: (ok: boolean) => void;
}

export class ElementRecognizer {
  readonly templates = new TemplateStore();
  builtinEnabled = true;
  /** 0.5 (strict) … 1.5 (loose); scales both thresholds. */
  sensitivity = 1;

  /** Latest scores, exposed for the debug overlay. */
  heuristicScores: Record<ElementId, number> = { fire: 0, water: 0, earth: 0, wind: 0 };
  templateDistances: Record<ElementId, number> = { fire: Infinity, water: Infinity, earth: Infinity, wind: Infinity };

  private buffer: FrameSample[] = [];
  private streak: Record<ElementId, number> = { fire: 0, water: 0, earth: 0, wind: 0 };
  private frameNo = 0;
  private recording: Recording | null = null;

  get isRecording() {
    return this.recording !== null;
  }

  /** Start capturing a Teach-mode sample right now for ELEMENTS.recordMs. */
  record(element: ElementId, done: (ok: boolean) => void) {
    this.recording = { element, until: performance.now() + ELEMENTS.recordMs, samples: [], done };
  }

  push(f: FrameFeatures): ElementDetection | null {
    const s = toSample(f);
    this.buffer.push(s);
    while (this.buffer.length && s.t - this.buffer[0].t > BUFFER_MS) this.buffer.shift();
    this.frameNo++;

    if (this.recording) {
      const r = this.recording;
      r.samples.push(s);
      if (s.t >= r.until) {
        this.recording = null;
        const ok = this.templates.add(r.element, r.samples);
        this.buffer = []; // don't immediately re-detect the sign just taught
        r.done(ok);
      }
      return null; // no detections while teaching
    }

    const anchorOf = () => {
      const h = s.R && s.L ? (Math.hypot(s.R.vel.x, s.R.vel.y) > Math.hypot(s.L.vel.x, s.L.vel.y) ? s.R : s.L) : (s.R ?? s.L);
      return h ? { ...h.palm } : null;
    };

    // 1. Taught templates (checked every 4th frame; DTW is cheap but not free).
    if (this.templates.templates.length && this.frameNo % 4 === 0) {
      const d = this.templates.match(this.buffer);
      this.templateDistances = d;
      const ranked = ELEMENT_IDS.filter((e) => Number.isFinite(d[e])).sort((a, b) => d[a] - d[b]);
      const best = ranked[0];
      if (best) {
        const thr = this.templates.threshold(best) * this.sensitivity;
        const second = ranked[1] ? d[ranked[1]] : Infinity;
        if (d[best] < thr && d[best] < 0.8 * second) {
          this.buffer = [];
          return { element: best, confidence: Math.max(0, 1 - d[best] / thr), source: 'taught', anchor: anchorOf() };
        }
      }
    }

    // 2. Built-in detectors, skipped for elements the user has taught.
    if (!this.builtinEnabled) return null;
    const win = this.buffer.filter((x) => x.t >= s.t - ELEMENTS.windowMs);
    this.heuristicScores = scoreElements(win);
    const thr = Math.min(0.9, ELEMENTS.heuristicThreshold / this.sensitivity);
    let fired: ElementId | null = null;
    for (const e of ELEMENT_IDS) {
      const taught = this.templates.count(e) > 0;
      this.streak[e] = !taught && this.heuristicScores[e] > thr ? this.streak[e] + 1 : 0;
      if (this.streak[e] >= ELEMENTS.heuristicFrames && (!fired || this.heuristicScores[e] > this.heuristicScores[fired])) fired = e;
    }
    if (fired) {
      ELEMENT_IDS.forEach((e) => (this.streak[e] = 0));
      this.buffer = [];
      return { element: fired, confidence: this.heuristicScores[fired], source: 'builtin', anchor: anchorOf() };
    }
    return null;
  }
}
