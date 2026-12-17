/**
 * App: owns the webcam, wires the three layers together, and runs the frame loop.
 *
 *   webcam ─► LandmarkTracker ─► FeatureExtractor ─► Painter      (local, every frame)
 *        └──► SignSpeakClient ─► SemanticModulator ─┘ (mood only)  (cloud, async, optional)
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
import { ControlBar } from './ui/ControlBar';
import { SettingsPanel } from './ui/SettingsPanel';

type Phase = { kind: 'intro' } | { kind: 'loading'; message: string } | { kind: 'running' } | { kind: 'error'; message: string };

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef<HTMLCanvasElement>(null);
  const debugRef = useRef<HTMLCanvasElement>(null);

  const painter = useRef<Painter | null>(null);
  const tracker = useRef<LandmarkTracker | null>(null);
  const extractor = useRef(new FeatureExtractor());
  const modulator = useRef(new SemanticModulator());
  const stream = useRef<MediaStream | null>(null);
  const latest = useRef<FrameFeatures | null>(null);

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

  // Mirror UI state into refs read by the frame loop.
  const debugOn = useRef(debug);
  const mirrorOn = useRef(mirror);
  const semStatusRef = useRef(semStatus);
  debugOn.current = debug;
  mirrorOn.current = mirror;
  semStatusRef.current = semStatus;

  // ---- Painter lifetime + resize -----------------------------------------
  useEffect(() => {
    const p = new Painter(bgRef.current!, paintRef.current!);
    painter.current = p;
    const onResize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, PAINT.maxDevicePixelRatio);
      p.resize(window.innerWidth, window.innerHeight, dpr);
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
          fps = fps * 0.9 + (1 / Math.max(fresh.dt, 1e-3)) * 0.1;
        }
      }

      // 2. Semantic easing (no-op visually when inactive).
      modulator.current.update(dt, now);

      // 3. Paint.
      p.frame(fresh, modulator.current.state, modulator.current.takeMotifs(), dt);

      // 4. Debug overlay.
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
      onResult: (r) => modulator.current.ingest(r, performance.now()),
      onStatus: (s) => {
        setSemStatus(s);
        modulator.current.setActive(s.kind === 'streaming' || s.kind === 'rest');
      },
    });
    client.start();
    return () => client.stop();
  }, [phase.kind, apiKey.key, model]);

  // ---- Actions --------------------------------------------------------------
  const save = useCallback(async () => {
    const blob = await painter.current?.exportPNG();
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
      if (e.key === 'c' || e.key === 'C') painter.current?.clear();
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
          onClear={() => painter.current?.clear()}
          onSave={save}
          settingsOpen={settingsOpen}
          onSettings={setSettingsOpen}
          semanticStatus={semStatus}
        />
      )}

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
