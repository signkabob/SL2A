/**
 * App: owns the webcam, wires the three layers together, and runs the frame loop.
 *
 *   webcam ─► LandmarkTracker ─► FeatureExtractor ─┬─► Painter            (local, every frame)
 *        │                                         └─► ElementRecognizer ─► ElementDirector ─► ElementFx
 *        └──► SignSpeakClient ─► SemanticModulator (mood) + element words ─┘    (cloud, optional)
 *
 * Per-frame work happens in refs, outside React state, so React only re-renders
 * when UI controls change.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { PAINT, SIGN_SPEAK } from './config';
import { drawDebug } from './render/debugOverlay';
import { Painter } from './render/painter';
import type { StyleId } from './render/palette';
import { clearApiKey, loadApiKey, loadModel, saveApiKey, saveModel, type KeySource } from './semantic/apiKey';
import { SemanticModulator } from './semantic/semanticModulator';
import { SignSpeakClient, type SemanticStatus } from './semantic/signSpeakClient';
import { FeatureExtractor } from './tracking/features';
import { LandmarkTracker } from './tracking/landmarkTracker';
import type { FrameFeatures } from './tracking/types';
import { ElementDirector } from './elements/elementDirector';
import { ElementRecognizer } from './elements/elementRecognizer';
import { elementsFromRecognition } from './elements/lexicon';
import { ELEMENT_IDS, type ElementDetection, type ElementId } from './elements/types';
import { ElementFx } from './render/elements/elementFx';
import { ControlBar } from './ui/ControlBar';
import { SettingsPanel } from './ui/SettingsPanel';
import { RecordOverlay, SignsPanel, type RecordState } from './ui/SignsPanel';

type Phase = { kind: 'intro' } | { kind: 'loading'; message: string } | { kind: 'running' } | { kind: 'error'; message: string };

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef<HTMLCanvasElement>(null);
  const debugRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);

  const painter = useRef<Painter | null>(null);
  const tracker = useRef<LandmarkTracker | null>(null);
  const extractor = useRef(new FeatureExtractor());
  const modulator = useRef(new SemanticModulator());
  const stream = useRef<MediaStream | null>(null);
  const latest = useRef<FrameFeatures | null>(null);
  const recognizer = useRef(new ElementRecognizer());
  const director = useRef(new ElementDirector());
  const elementFx = useRef<ElementFx | null>(null);

  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const [preset, setPreset] = useState<StyleId>('watercolor');
  const [mirror, setMirror] = useState(true);
  const [ghost, setGhost] = useState(false);
  const [debug, setDebug] = useState(false);
  const [decay, setDecay] = useState<number>(PAINT.defaultDecaySeconds);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKey, setApiKey] = useState(() => loadApiKey());
  const [model, setModel] = useState(() => loadModel(SIGN_SPEAK.defaultModel));
  const [semStatus, setSemStatus] = useState<SemanticStatus>({ kind: 'off' });
  const [signsOpen, setSignsOpen] = useState(false);
  const [counts, setCounts] = useState(() => countTemplates(recognizer.current));
  const [recState, setRecState] = useState<RecordState | null>(null);
  const [flash, setFlash] = useState<ElementId | null>(null);
  const [builtin, setBuiltin] = useState(true);
  const [sensitivity, setSensitivity] = useState(1);

  // Mirror UI state into refs read by the frame loop.
  const debugOn = useRef(debug);
  const mirrorOn = useRef(mirror);
  const semStatusRef = useRef(semStatus);
  debugOn.current = debug;
  mirrorOn.current = mirror;
  semStatusRef.current = semStatus;

  /** Single entry point for element detections from every source. */
  const acceptDetection = useRef((d: ElementDetection) => {
    if (director.current.detect(d, performance.now())) {
      setFlash(d.element);
      window.setTimeout(() => setFlash((f) => (f === d.element ? null : f)), 1500);
    }
  });

  // ---- Painter lifetime + resize -----------------------------------------
  useEffect(() => {
    const p = new Painter(bgRef.current!, paintRef.current!);
    painter.current = p;
    const fx = new ElementFx(fxRef.current!);
    elementFx.current = fx;
    const onResize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, PAINT.maxDevicePixelRatio);
      p.resize(window.innerWidth, window.innerHeight, dpr);
      fx.resize(p.width, p.height);
      const d = debugRef.current!;
      d.width = Math.round(window.innerWidth * dpr);
      d.height = Math.round(window.innerHeight * dpr);
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => painter.current?.setPreset(preset), [preset]);
  useEffect(() => {
    if (painter.current) painter.current.mirror = mirror;
  }, [mirror]);
  useEffect(() => {
    if (painter.current) painter.current.decaySeconds = decay;
  }, [decay]);
  useEffect(() => {
    recognizer.current.builtinEnabled = builtin;
    recognizer.current.sensitivity = sensitivity;
  }, [builtin, sensitivity]);
  useEffect(() => {
    if (!debug) debugRef.current?.getContext('2d')?.clearRect(0, 0, debugRef.current.width, debugRef.current.height);
  }, [debug]);

  // ---- Frame loop ---------------------------------------------------------
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastVideoTime = -1;
    let fps = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const p = painter.current;
      if (!p) return;

      // 1. Local tracking (only on genuinely new video frames).
      let fresh: FrameFeatures | null = null;
      const v = videoRef.current;
      if (tracker.current && v && v.readyState >= 2 && v.currentTime !== lastVideoTime) {
        lastVideoTime = v.currentTime;
        const raw = tracker.current.detect(v, now);
        if (raw) {
          fresh = extractor.current.update(raw, v.videoWidth / v.videoHeight);
          latest.current = fresh;
          const det = recognizer.current.push(fresh);
          if (det) acceptDetection.current(det);
          fps = fps * 0.9 + (1 / Math.max(fresh.dt, 1e-3)) * 0.1;
        }
      }

      // 2. Semantic easing (no-op visually when inactive).
      modulator.current.update(dt, now);

      // 3. Elements: presence easing (moving your hands "bends" and sustains it).
      const dir = director.current;
      dir.update(dt, now, latest.current?.energy ?? 0);

      // 4. Paint (strokes tinted by the active element), then element effects.
      p.tint = dir.tint();
      p.frame(fresh, modulator.current.state, modulator.current.takeMotifs(), dt);
      const fx = elementFx.current;
      if (fx) {
        fx.ambience(p.bgContext, dir.presence);
        fx.frame(fresh, latest.current, dir.presence, dir.takeTriggers(), p.paintContext, mirrorOn.current, p.lightPaper, dt);
      }

      // 5. Debug overlay.
      if (debugOn.current && debugRef.current) {
        drawDebug(debugRef.current, latest.current, {
          fps,
          delegate: tracker.current?.delegate ?? '-',
          semanticStatus: semStatusRef.current,
          semantic: modulator.current.state,
          mood: p.mood,
          mirror: mirrorOn.current,
          videoW: v?.videoWidth ?? 1280,
          videoH: v?.videoHeight ?? 720,
          elements: {
            presence: dir.presence,
            heuristic: recognizer.current.heuristicScores,
            taught: recognizer.current.templateDistances,
            last: dir.lastDetection,
          },
        });
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ---- Start webcam + MediaPipe --------------------------------------------
  const start = useCallback(async () => {
    if (!window.isSecureContext) {
      setPhase({ kind: 'error', message: 'Webcam access needs HTTPS (or localhost).' });
      return;
    }
    try {
      setPhase({ kind: 'loading', message: 'Requesting camera…' });
      const s = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user', frameRate: { ideal: 60 } },
        audio: false,
      });
      stream.current = s;
      const v = videoRef.current!;
      v.srcObject = s;
      await v.play();

      const t = new LandmarkTracker();
      await t.init((message) => setPhase({ kind: 'loading', message }));
      tracker.current = t;
      setPhase({ kind: 'running' });
    } catch (err) {
      console.error(err);
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access and try again.'
          : `Could not start: ${err instanceof Error ? err.message : String(err)}`;
      setPhase({ kind: 'error', message });
    }
  }, []);

  useEffect(
    () => () => {
      tracker.current?.close();
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  // ---- Optional cloud semantic layer ---------------------------------------
  useEffect(() => {
    if (phase.kind !== 'running' || !apiKey.key || !stream.current) {
      modulator.current.setActive(false);
      setSemStatus({ kind: 'off' });
      return;
    }
    const client = new SignSpeakClient({
      apiKey: apiKey.key,
      model,
      stream: stream.current,
      onResult: (r) => {
        modulator.current.ingest(r, performance.now());
        elementsFromRecognition(r).forEach((d) => acceptDetection.current(d));
      },
      onStatus: (s) => {
        setSemStatus(s);
        modulator.current.setActive(s.kind === 'streaming' || s.kind === 'rest');
      },
    });
    client.start();
    return () => client.stop();
  }, [phase.kind, apiKey.key, model]);

  // ---- Actions --------------------------------------------------------------
  const clearAll = useCallback(() => {
    painter.current?.clear();
    elementFx.current?.clear();
    director.current.clear();
  }, []);

  const preview = useCallback((el: ElementId) => {
    const f = latest.current;
    const h = f?.right ?? f?.left;
    acceptDetection.current({ element: el, confidence: 1, source: 'manual', anchor: h ? { x: h.palm.x, y: h.palm.y } : null });
  }, []);

  /** Teach mode: 3-2-1 countdown, then capture one sample of the sign. */
  const recordSign = useCallback((el: ElementId) => {
    let n = 3;
    setRecState({ element: el, phase: 'countdown', count: n });
    const timer = window.setInterval(() => {
      n--;
      if (n > 0) {
        setRecState({ element: el, phase: 'countdown', count: n });
        return;
      }
      window.clearInterval(timer);
      setRecState({ element: el, phase: 'recording', count: 0 });
      recognizer.current.record(el, (ok) => {
        setRecState(null);
        setCounts(countTemplates(recognizer.current));
        if (!ok) alert('No hands were seen during the recording. Make sure both hands are in view and try again.');
      });
    }, 800);
  }, []);
  const save = useCallback(async () => {
    const blob = await painter.current?.exportPNG(fxRef.current ?? undefined);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sl2a-painting-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'd' || e.key === 'D') setDebug((d) => !d);
      if (e.key === 'c' || e.key === 'C') clearAll();
      // 1–4: preview fire / water / earth / wind without signing.
      const idx = ['1', '2', '3', '4'].indexOf(e.key);
      if (idx >= 0) preview(ELEMENT_IDS[idx]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <canvas ref={bgRef} className="layer" />
      <video
        ref={videoRef}
        className="layer ghost"
        style={{ opacity: ghost ? 0.22 : 0, transform: mirror ? 'scaleX(-1)' : 'none' }}
        playsInline
        muted
      />
      <canvas ref={paintRef} className="layer" />
      <canvas ref={fxRef} className="layer fx" />
      <canvas ref={debugRef} className="layer debug" style={{ display: debug ? 'block' : 'none' }} />

      {phase.kind !== 'running' && (
        <div className="intro">
          <h1>SL2A</h1>
          <p className="tagline">Sign, and watch it become paint.</p>
          <p className="muted">
            Your hands, body and face are tracked <strong>locally in your browser</strong>. Where you sign, how fast,
            how tense your hands are and your facial expression shape every brushstroke. No words, only paint.
          </p>
          {phase.kind === 'intro' && (
            <button className="primary" onClick={start}>Start camera</button>
          )}
          {phase.kind === 'loading' && <p className="loading">{phase.message}</p>}
          {phase.kind === 'error' && (
            <>
              <p className="error">{phase.message}</p>
              <button className="primary" onClick={start}>Try again</button>
            </>
          )}
        </div>
      )}

      {phase.kind === 'running' && (
        <ControlBar
          preset={preset}
          onPreset={setPreset}
          mirror={mirror}
          onMirror={setMirror}
          ghost={ghost}
          onGhost={setGhost}
          debug={debug}
          onDebug={setDebug}
          decay={decay}
          onDecay={setDecay}
          onClear={clearAll}
          onSave={save}
          settingsOpen={settingsOpen}
          onSettings={(v) => {
            setSettingsOpen(v);
            if (v) setSignsOpen(false);
          }}
          signsOpen={signsOpen}
          onSigns={(v) => {
            setSignsOpen(v);
            if (v) setSettingsOpen(false);
          }}
          semanticStatus={semStatus}
        />
      )}

      {signsOpen && (
        <SignsPanel
          counts={counts}
          recording={recState}
          flash={flash}
          builtin={builtin}
          sensitivity={sensitivity}
          onRecord={recordSign}
          onClear={(el) => {
            recognizer.current.templates.clear(el);
            setCounts(countTemplates(recognizer.current));
          }}
          onPreview={preview}
          onBuiltin={setBuiltin}
          onSensitivity={setSensitivity}
          onClose={() => setSignsOpen(false)}
        />
      )}
      {recState && <RecordOverlay state={recState} />}

      {settingsOpen && (
        <SettingsPanel
          keySource={apiKey.source as KeySource}
          hasKey={!!apiKey.key}
          model={model}
          status={semStatus}
          onSaveKey={(k, remember) => {
            saveApiKey(k, remember);
            setApiKey(loadApiKey());
          }}
          onForgetKey={() => {
            clearApiKey();
            setApiKey(loadApiKey());
          }}
          onModel={(m) => {
            saveModel(m);
            setModel(m);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

function countTemplates(r: ElementRecognizer): Record<ElementId, number> {
  return { fire: r.templates.count('fire'), water: r.templates.count('water'), earth: r.templates.count('earth'), wind: r.templates.count('wind') };
}
