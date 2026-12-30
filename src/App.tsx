/**
 * App: owns the webcam, wires the three layers together, and runs the frame loop.
 *
 *   webcam ─► LandmarkTracker ─► FeatureExtractor ─► Painter            (local, every frame)
 *        └──► SignSpeakClient ─► PhraseBuffer ─┬─► SemanticModulator (mood) ─► Painter
 *             (cloud, optional)                └─► promptBuilder ─► art engine (fal / Gemini) ─► AiLayer
 *
 * The art engines receive snapshots of the painting (never the camera).
 *
 * Per-frame work happens in refs, outside React state, so React only re-renders
 * when UI controls change.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ART, PAINT, SESSION, SIGN_SPEAK } from './config';
import { AiLayer } from './artai/aiLayer';
import { FalEngine } from './artai/falEngine';
import { enhanceWithGemini, GeminiEngine } from './artai/geminiEngine';
import { MockEngine } from './artai/mockEngine';
import { buildPrompt, enhancerInstruction } from './artai/promptBuilder';
import { RateLimiter, type ArtEngine, type ArtStatus, type EngineId } from './artai/types';
import { PhraseBuffer } from './semantic/phraseBuffer';
import { SessionSummary, type SessionDescription } from './tracking/sessionSummary';
import { PlacementTracker, describeLabel } from './tracking/placement';
import { SHARED_PROXY_URL, authId, fetchSharedAvailability, requestTicket, type Auth, type SharedAvailability } from './semantic/shared';
import { composeInstruction, plainLayout, type SignedPhrase } from './artai/sceneComposer';
import { computeMood } from './render/palette';
import { Caption } from './ui/Caption';
import { drawDebug } from './render/debugOverlay';
import { Painter } from './render/painter';
import type { StyleId } from './render/palette';
import { clearKey, loadKey, loadPref, saveKey, savePref, type Provider } from './semantic/apiKey';
import { SemanticModulator } from './semantic/semanticModulator';
import { SignSpeakClient, toRecognitionResult, type SemanticStatus } from './semantic/signSpeakClient';
import { FeatureExtractor } from './tracking/features';
import { LandmarkTracker } from './tracking/landmarkTracker';
import type { FrameFeatures } from './tracking/types';
import { ControlBar } from './ui/ControlBar';
import { SettingsPanel } from './ui/SettingsPanel';

const MOCK_ART = new URLSearchParams(window.location.search).has('mockart');
const ENGINES: EngineId[] = ['off', 'fal', 'gemini', ...(MOCK_ART ? (['mock'] as EngineId[]) : [])];
const loadKeys = (): Record<Provider, { key: string; source: ReturnType<typeof loadKey>['source'] }> => ({
  signspeak: loadKey('signspeak'),
  fal: loadKey('fal'),
  gemini: loadKey('gemini'),
});

type Phase = { kind: 'intro' } | { kind: 'loading'; message: string } | { kind: 'running' } | { kind: 'error'; message: string };

/** Art-request tag of the end-of-recording painting (its caption replays the recording's sentences). */
const FINAL_TAG = -1;

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef<HTMLCanvasElement>(null);
  const debugRef = useRef<HTMLCanvasElement>(null);
  const aiRef = useRef<HTMLCanvasElement>(null);

  const painter = useRef<Painter | null>(null);
  const tracker = useRef<LandmarkTracker | null>(null);
  const extractor = useRef(new FeatureExtractor());
  const modulator = useRef(new SemanticModulator());
  const stream = useRef<MediaStream | null>(null);
  const latest = useRef<FrameFeatures | null>(null);
  const aiLayer = useRef<AiLayer | null>(null);
  const engineRef = useRef<ArtEngine | null>(null);
  const limiter = useRef(new RateLimiter(ART.defaultMaxPerMinute));
  /** Face + hand readings of the current recording. */
  const summary = useRef(new SessionSummary());
  /** Every phrase locked during the current recording (the phrase buffer keeps only the last few). */
  const sessionText = useRef<SignedPhrase[]>([]);
  /** Where signs were placed in signing space during the current recording. */
  const placements = useRef(new PlacementTracker());
  const recStart = useRef(0);
  /** Current locked phrase and (optional) enhanced scene, read by the frame loop. */
  const phraseRef = useRef({ id: 0, text: '', scene: '' as string | undefined, changedAt: -Infinity });
  /** Each locked sentence by id: art requests carry the id, and its caption shows when its scene arrives. */
  const sentences = useRef(new Map<number, string>());
  const sentenceSeq = useRef(0);

  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const [preset, setPreset] = useState<StyleId>('watercolor');
  const [mirror, setMirror] = useState(true);
  const [ghost, setGhost] = useState(false);
  const [debug, setDebug] = useState(false);
  const [decay, setDecay] = useState<number>(PAINT.defaultDecaySeconds);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keys, setKeys] = useState(loadKeys);
  const [model, setModel] = useState(() => {
    const m = loadPref('ssModel', SIGN_SPEAK.defaultModel);
    return (SIGN_SPEAK.models as readonly string[]).includes(m) ? m : SIGN_SPEAK.defaultModel;
  });
  // Off by default: Sign Activity Detection (preview) can miss signing, and then nothing is recognised.
  const [handsFree, setHandsFree] = useState(() => loadPref<string>('handsFreeV2', '0') === '1');
  const [caption, setCaption] = useState(() => loadPref<string>('caption', '1') === '1');
  /** Recent Sign-Speak server events, for diagnosing recognition. */
  const [ssLog, setSsLog] = useState<string[]>([]);
  const ssLogRef = useRef(ssLog);
  ssLogRef.current = ssLog;
  const [captionText, setCaptionText] = useState({ text: '', fresh: false });
  const [engine, setEngine] = useState<EngineId>(() => {
    const e = loadPref<EngineId>('engine', 'off');
    return ENGINES.includes(e) ? e : 'off';
  });
  const [artStatus, setArtStatus] = useState<ArtStatus>({ kind: 'off' });
  const [aiOpacity, setAiOpacity] = useState(() => Number(loadPref('aiOpacity', '0.85')));
  const [maxPerMin, setMaxPerMin] = useState(() => Number(loadPref('maxPerMin', String(ART.defaultMaxPerMinute))));
  const [enhance, setEnhance] = useState(() => loadPref<string>('enhance', '0') === '1');
  /** Video session: cloud services run only while this is set (auto-stops after SESSION.maxSeconds). */
  const [liveUntil, setLiveUntil] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(0);
  /** After a recording: waiting for the last words, then painting the final image. */
  const [finalizing, setFinalizing] = useState(false);
  /** Facial mood + hand movement of the last recording, in words (shown in Debug). */
  const [lastSummary, setLastSummary] = useState<SessionDescription | null>(null);
  const lastSummaryRef = useRef(lastSummary);
  lastSummaryRef.current = lastSummary;
  const [finalPrompt, setFinalPrompt] = useState('');
  /** Placements of the last recording, for the debug overlay. */
  const [lastPlacements, setLastPlacements] = useState<string[]>([]);
  const lastPlacementsRef = useRef(lastPlacements);
  lastPlacementsRef.current = lastPlacements;
  const finalPromptRef = useRef(finalPrompt);
  finalPromptRef.current = finalPrompt;
  /** The art engine stays open during a recording and while its final painting is made. */
  const engineOn = phase.kind === 'running' && (liveUntil !== null || finalizing);
  const live = phase.kind === 'running' && liveUntil !== null;
  const [semStatus, setSemStatus] = useState<SemanticStatus>({ kind: 'off' });

  // ---- Shared access (keys on the SL2A proxy; a visitor's own key wins) ----
  const [sharedAvail, setSharedAvail] = useState<SharedAvailability | null>(null);
  /** Ticket of the current/last recording (shared access only). */
  const [ticket, setTicket] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState('');
  const usesShared = (p: 'signspeak' | 'fal' | 'gemini') => !keys[p].key && !!sharedAvail?.[p];
  const authFor = (p: 'signspeak' | 'fal' | 'gemini'): Auth | null =>
    keys[p].key ? { kind: 'own', key: keys[p].key } : usesShared(p) && ticket ? { kind: 'shared', proxy: SHARED_PROXY_URL, ticket } : null;
  const ssAuth = authFor('signspeak');
  const falAuth = authFor('fal');
  const gemAuth = authFor('gemini');
  const ssAuthRef = useRef(ssAuth);
  ssAuthRef.current = ssAuth;
  /** Does starting a recording now need a shared-access ticket? */
  const needsTicket = useRef<() => boolean>(() => false);
  needsTicket.current = () =>
    usesShared('signspeak') ||
    (engine === 'fal' && usesShared('fal')) ||
    (engine === 'gemini' && usesShared('gemini')) ||
    (enhance && engine !== 'off' && usesShared('gemini'));

  // Mirror UI state into refs read by the frame loop.
  const debugOn = useRef(debug);
  const mirrorOn = useRef(mirror);
  const semStatusRef = useRef(semStatus);
  debugOn.current = debug;
  mirrorOn.current = mirror;
  semStatusRef.current = semStatus;
  const liveRef = useRef(live);
  liveRef.current = live;
  const settingsRef = useRef({ preset, enhance, gemAuth, maxPerMin });
  settingsRef.current = { preset, enhance, gemAuth, maxPerMin };

  /** Prompt for the current phrase, style and facial mood. */
  const currentPrompt = useRef(() =>
    buildPrompt({
      phrase: phraseRef.current.text,
      scene: phraseRef.current.scene,
      style: settingsRef.current.preset,
      mood: latest.current ? computeMood(latest.current.face, modulator.current.state) : { temperature: 0, contrast: 0, texture: 0 },
    }),
  );

  /** One image for the current phrase (locked phrase or "Generate now"). */
  const generate = useRef(() => {
    const e = engineRef.current;
    const p = painter.current;
    if (!e || !p) return;
    e.phrase(currentPrompt.current(), p.snapshot(ART.snapshotSize), phraseRef.current.id || undefined);
  });

  // ---- Captions: one sentence at a time, shown when the art changes scene ----
  const captionTimers = useRef<number[]>([]);
  const captionShown = useRef(0);
  /** Show these sentences one after another (3.5 s each), then dim the last one. */
  const showCaption = useRef((lines: string[]) => {
    captionTimers.current.forEach((t) => window.clearTimeout(t));
    captionTimers.current = [];
    lines.forEach((text, i) => {
      captionTimers.current.push(window.setTimeout(() => setCaptionText({ text, fresh: true }), i * 3500));
    });
    captionTimers.current.push(window.setTimeout(() => setCaptionText((c) => ({ ...c, fresh: false })), (lines.length - 1) * 3500 + 6000));
  });
  /** An art image arrived for sentence `tag`: caption it if it is a new scene (not every realtime frame). */
  const captionForImage = useRef((tag?: number) => {
    if (tag === undefined || tag === captionShown.current) return;
    captionShown.current = tag;
    if (tag === FINAL_TAG) {
      const lines = sessionText.current.map((s) => s.text);
      if (lines.length) showCaption.current(lines);
      return;
    }
    const text = sentences.current.get(tag);
    if (text) showCaption.current([text]);
  });

  const phrases = useRef<PhraseBuffer>(null!);
  if (!phrases.current) {
    phrases.current = new PhraseBuffer((phrase, _newText, result, span) => {
      modulator.current.ingest(result, performance.now());
      sessionText.current.push({ text: _newText, span, lockedAt: performance.now() });
      if (!liveRef.current) return; // words arriving after the recording go into the final painting only
      const id = ++sentenceSeq.current;
      sentences.current.set(id, _newText);
      // No art engine: no scene changes to wait for, so caption right away.
      if (!engineRef.current) captionForImage.current(id);
      const ph = { id, text: phrase, scene: undefined as string | undefined, changedAt: performance.now() };
      phraseRef.current = ph;
      const { enhance: enh, gemAuth: ga } = settingsRef.current;
      if (enh && ga && engineRef.current) {
        enhanceWithGemini(ga, enhancerInstruction(phrase)).then((scene) => {
          if (phraseRef.current !== ph) return; // a newer phrase arrived meanwhile
          ph.scene = scene ?? undefined;
          generate.current();
        });
      } else {
        generate.current();
      }
    });
  }

  // ---- Shared access: what the SL2A proxy offers ----------------------------
  useEffect(() => {
    fetchSharedAvailability().then((h) => {
      if (!h) return;
      setSharedAvail(h);
      // First visit (nothing chosen yet): use the shared art engine and scene composer.
      if (h.fal && !loadPref<string>('engine', '')) setEngine('fal');
      else if (h.gemini && !loadPref<string>('engine', '')) setEngine('gemini');
      if (h.gemini && !loadPref<string>('enhance', '')) setEnhance(true);
    });
  }, []);

  // ---- Painter lifetime + resize -----------------------------------------
  useEffect(() => {
    const p = new Painter(bgRef.current!, paintRef.current!);
    painter.current = p;
    const ai = new AiLayer(aiRef.current!);
    aiLayer.current = ai;
    const onResize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, PAINT.maxDevicePixelRatio);
      p.resize(window.innerWidth, window.innerHeight, dpr);
      ai.resize(p.width, p.height);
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
    let lastStream = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const p = painter.current;
      if (!p) return;

      // 1. Local tracking (MediaPipe face + hands) on genuinely new video frames, only
      //    during a recording (or with the debug overlay on): suspended otherwise.
      let fresh: FrameFeatures | null = null;
      const v = videoRef.current;
      const tracking = liveRef.current || debugOn.current;
      if (!tracking) latest.current = null;
      if (tracking && tracker.current && v && v.readyState >= 2 && v.currentTime !== lastVideoTime) {
        lastVideoTime = v.currentTime;
        const raw = tracker.current.detect(v, now);
        if (raw) {
          fresh = extractor.current.update(raw, v.videoWidth / v.videoHeight);
          latest.current = fresh;
          if (liveRef.current) {
            summary.current.add(fresh);
            placements.current.add(fresh);
          }
          fps = fps * 0.9 + (1 / Math.max(fresh.dt, 1e-3)) * 0.1;
        }
      }

      // 2. Semantic easing (no-op visually when inactive).
      modulator.current.update(dt, now);

      // 3. Paper + semantic wash (no brushstrokes: MediaPipe feeds the final prompt instead).
      if (liveRef.current) p.frame(null, modulator.current.state, modulator.current.takeMotifs(), dt);
      else p.hold(modulator.current.state);

      // 4. Art AI: crossfade, and stream the painting to a realtime engine.
      aiLayer.current?.update(dt);
      const eng = engineRef.current;
      if (eng?.realtime && liveRef.current) {
        const interval = Math.max(ART.fal.intervalMs, 60_000 / settingsRef.current.maxPerMin);
        const moving = (latest.current?.energy ?? 0) > 0.05 || now - phraseRef.current.changedAt < 3000 || !aiLayer.current?.hasImage;
        if (moving && now - lastStream > interval) {
          lastStream = now;
          // Feed the last AI frame back in, so a subject that appears persists and
          // sharpens over the next frames instead of being re-drawn from blank paper.
          const ai = aiLayer.current?.hasImage && aiRef.current ? { canvas: aiRef.current, alpha: ART.feedbackAlpha } : undefined;
          const spec = eng.streamSnapshot;
          eng.streamFrame(
            currentPrompt.current(),
            spec ? p.snapshot(spec.size, { ...spec, ai }) : p.snapshot(ART.snapshotSize, { ai }),
            phraseRef.current.id || undefined,
          );
        }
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
          events: ssLogRef.current.slice(-6),
          heard: [phrases.current.text, phrases.current.interim && `[${phrases.current.interim}]`].filter(Boolean).join(' '),
          prompt: engineRef.current ? currentPrompt.current() : undefined,
          session: lastSummaryRef.current,
          finalPrompt: finalPromptRef.current,
          placements: lastPlacementsRef.current,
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

  // ---- Video session timer (cost guard) ------------------------------------
  useEffect(() => {
    if (liveUntil === null) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((liveUntil - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0) {
        setLiveUntil(null);
        setFinalizing(true); // same render: the art engine stays open for the final painting
      }
    };
    tick();
    const t = window.setInterval(tick, 250);
    return () => window.clearInterval(t);
  }, [liveUntil]);

  const startingRef = useRef(false);
  const noticeTimer = useRef(0);
  const showNotice = useRef((msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 10_000);
  });
  const toggleLive = useCallback(async () => {
    if (liveRef.current) {
      setLiveUntil(null);
      setFinalizing(true);
      return;
    }
    if (startingRef.current) return;
    // Shared access: one ticket per recording (bot check + per-visitor and daily limits).
    let t: string | null = null;
    if (needsTicket.current()) {
      startingRef.current = true;
      setStarting(true);
      const r = await requestTicket();
      startingRef.current = false;
      setStarting(false);
      if ('error' in r) {
        showNotice.current(r.error);
        return;
      }
      t = r.ticket;
    }
    setTicket(t);
    summary.current.reset();
    placements.current.reset();
    recStart.current = performance.now();
    sessionText.current = [];
    phrases.current.clear();
    phraseRef.current = { id: 0, text: '', scene: undefined, changedAt: -Infinity };
    sentences.current.clear();
    captionShown.current = 0;
    captionTimers.current.forEach((t) => window.clearTimeout(t));
    setCaptionText({ text: '', fresh: false });
    setLiveUntil(Date.now() + SESSION.maxSeconds * 1000);
  }, []);

  // ---- Final painting at the end of a recording -----------------------------
  // Waits for Sign-Speak's last words, then paints once from the whole transcript
  // plus the recording's facial mood and hand movement (MediaPipe), in words.
  useEffect(() => {
    if (!finalizing) return;
    let cancelled = false;
    const desc = summary.current.describe();
    setLastSummary(desc);
    placements.current.finish();
    const placed = placements.current.meaningful();
    setLastPlacements(placed.map(({ p, l }) => `${((p.t - recStart.current) / 1000).toFixed(1)}s ${p.hand}: ${describeLabel(l)}`));
    const wait = ssAuthRef.current ? 4500 : 300; // SignSpeakClient.stop() waits up to 4 s for slr.transcript.done
    const run = async () => {
      await new Promise((r) => setTimeout(r, wait));
      const e = engineRef.current;
      const p = painter.current;
      if (cancelled || !e || !p) return;
      const said = sessionText.current;
      const phrase = said.map((s) => s.text).join(' ').trim();
      const { enhance: enh, gemAuth: ga, preset: style } = settingsRef.current;
      // Gemini composes one scene from the words, where they were placed, and the mood.
      const scene =
        enh && ga && phrase
          ? ((await enhanceWithGemini(ga, composeInstruction(said, placed, desc, recStart.current), 600)) ?? undefined)
          : undefined;
      if (cancelled) return;
      const layout = scene ? undefined : plainLayout(said, placed) || undefined;
      const prompt = buildPrompt({ phrase, scene, style, mood: { temperature: 0, contrast: 0, texture: 0 }, session: desc, layout });
      setFinalPrompt(prompt);
      const ai = aiLayer.current?.hasImage && aiRef.current ? { canvas: aiRef.current, alpha: 1 } : undefined;
      await Promise.race([e.final(prompt, p.snapshot(ART.snapshotSize, { ai }), FINAL_TAG), new Promise((r) => setTimeout(r, 60_000))]);
    };
    run().finally(() => !cancelled && setFinalizing(false));
    return () => {
      cancelled = true;
    };
  }, [finalizing]);

  // ---- Optional cloud semantic layer ---------------------------------------
  useEffect(() => {
    if (!live || !ssAuth || !stream.current) {
      modulator.current.setActive(false);
      setSemStatus({ kind: 'off' });
      return;
    }
    const client = new SignSpeakClient({
      auth: ssAuth,
      model,
      handsFree,
      stream: stream.current,
      onTranscript: (u) => {
        // Interim words nudge the mood; locked words go through the phrase buffer.
        if (!u.done) modulator.current.ingest({ prediction: toRecognitionResult(u).prediction.filter((p) => !p.finished) }, performance.now());
        phrases.current.ingest(u);
      },
      onStatus: (s) => {
        setSemStatus(s);
        modulator.current.setActive(s.kind === 'streaming');
      },
      onLog: (line) => {
        const t = new Date().toLocaleTimeString([], { minute: '2-digit', second: '2-digit' });
        setSsLog((l) => [...l.slice(-19), `${t}  ${line}`]);
      },
    });
    setSsLog([]);
    client.start();
    return () => client.stop();
  }, [live, authId(ssAuth), model, handsFree]);

  // ---- Art engine ----------------------------------------------------------
  useEffect(() => {
    limiter.current.maxPerMinute = maxPerMin;
  }, [maxPerMin]);

  useEffect(() => {
    if (!engineOn || engine === 'off') {
      setArtStatus({ kind: 'off' });
      return;
    }
    const auth = engine === 'fal' ? falAuth : engine === 'gemini' ? gemAuth : null;
    if (engine !== 'mock' && !auth) {
      setArtStatus({ kind: 'error', message: `add a ${engine === 'fal' ? 'fal.ai' : 'Gemini'} key below` });
      return;
    }
    const cb = {
      onImage: (url: string, realtime: boolean, tag?: number) => {
        aiLayer.current?.show(url, realtime ? ART.crossfadeMs.realtime : ART.crossfadeMs.single);
        captionForImage.current(tag);
      },
      onStatus: setArtStatus,
    };
    const e: ArtEngine =
      engine === 'fal' ? new FalEngine(auth!, limiter.current, cb) : engine === 'gemini' ? new GeminiEngine(auth!, limiter.current, cb) : new MockEngine(cb);
    engineRef.current = e;
    return () => {
      e.close();
      if (engineRef.current === e) engineRef.current = null;
    };
  }, [engineOn, engine, authId(engine === 'fal' ? falAuth : engine === 'gemini' ? gemAuth : null)]);

  // ---- Actions --------------------------------------------------------------
  const clearAll = useCallback(() => {
    painter.current?.clear();
    aiLayer.current?.clear();
    phrases.current.clear();
    phraseRef.current = { id: 0, text: '', scene: undefined, changedAt: -Infinity };
    captionTimers.current.forEach((t) => window.clearTimeout(t));
    setCaptionText({ text: '', fresh: false });
  }, []);

  const save = useCallback(async () => {
    let blob: Blob | null | undefined;
    try {
      blob = await painter.current?.exportPNG(aiRef.current ? { canvas: aiRef.current, alpha: aiOpacity } : undefined);
    } catch {
      // A cross-origin AI image without CORS headers taints the canvas: save without it.
      blob = await painter.current?.exportPNG();
    }
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sl2a-painting-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [aiOpacity]);

  const [injectDraft, setInjectDraft] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'd' || e.key === 'D') setDebug((d) => !d);
      if (e.key === 'c' || e.key === 'C') clearAll();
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
      <canvas ref={aiRef} className="layer ai" style={{ opacity: aiOpacity }} />
      <canvas ref={paintRef} className="layer" />
      <canvas ref={debugRef} className="layer debug" style={{ display: debug ? 'block' : 'none' }} />

      {phase.kind !== 'running' && (
        <div className="intro">
          <h1>SL2A</h1>
          <p className="tagline">Sign, and watch it become paint.</p>
          <p className="muted">
            Press <strong>● Start video</strong> and sign for up to {SESSION.maxSeconds} seconds. Sign-Speak recognises
            what you sign and an art AI (fal.ai or Gemini) paints it. Your face and hands are also read{' '}
            <strong>locally in your browser</strong>: when the recording ends, your facial mood and the energy of your
            signing are added to the prompt for one final painting. Add keys under <em>AI &amp; keys</em>.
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
          onSettings={setSettingsOpen}
          semanticStatus={semStatus}
          caption={caption}
          finalizing={finalizing}
          onCaption={(v) => {
            savePref('caption', v ? '1' : '0');
            setCaption(v);
          }}
          artLabel={artChip(engine, artStatus)}
          live={live}
          remaining={remaining}
          onLive={toggleLive}
          starting={starting}
          cloudReady={!!keys.signspeak.key || !!sharedAvail?.signspeak || engine !== 'off'}
        />
      )}

      {phase.kind === 'running' && caption && <Caption {...captionText} />}
      {notice && (
        <div className="notice" role="alert" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}
      {phase.kind === 'running' && debug && (
        <form
          className="inject"
          onSubmit={(e) => {
            e.preventDefault();
            if (injectDraft.trim()) phrases.current.inject(injectDraft.trim());
            setInjectDraft('');
          }}
        >
          <input value={injectDraft} onChange={(e) => setInjectDraft(e.target.value)} placeholder="Inject a phrase as if signed" aria-label="Inject phrase" />
          <button type="submit">Inject</button>
        </form>
      )}

      {settingsOpen && (
        <SettingsPanel
          keys={keys}
          shared={sharedAvail}
          onSaveKey={(prov, k, remember) => {
            saveKey(prov, k, remember);
            setKeys(loadKeys());
          }}
          onForgetKey={(prov) => {
            clearKey(prov);
            setKeys(loadKeys());
          }}
          model={model}
          onModel={(m) => {
            savePref('ssModel', m);
            setModel(m);
          }}
          handsFree={handsFree}
          onHandsFree={(v) => {
            savePref('handsFreeV2', v ? '1' : '0');
            setHandsFree(v);
          }}
          status={semStatus}
          events={ssLog}
          engine={engine}
          engines={ENGINES}
          onEngine={(e) => {
            savePref('engine', e);
            setEngine(e);
          }}
          artStatus={artStatus}
          aiOpacity={aiOpacity}
          onAiOpacity={(v) => {
            savePref('aiOpacity', String(v));
            setAiOpacity(v);
          }}
          maxPerMin={maxPerMin}
          onMaxPerMin={(v) => {
            savePref('maxPerMin', String(v));
            setMaxPerMin(v);
          }}
          enhance={enhance}
          onEnhance={(v) => {
            savePref('enhance', v ? '1' : '0');
            setEnhance(v);
          }}
          live={live}
          onGenerate={() => generate.current()}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

function artChip(engine: EngineId, s: ArtStatus): { text: string; cls: string } | null {
  if (engine === 'off') return null;
  const name = engine === 'fal' ? 'fal' : engine === 'gemini' ? 'Gemini' : 'Mock';
  switch (s.kind) {
    case 'error':
      return { text: `Art: ${name} error`, cls: 'chip chip-err' };
    case 'working':
      return { text: `Art: ${name}…`, cls: 'chip chip-wait' };
    case 'off':
      return null;
    default:
      return { text: `Art: ${name}`, cls: 'chip chip-live' };
  }
}
