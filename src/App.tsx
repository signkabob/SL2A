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
import { buildPrompt } from './artai/promptBuilder';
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
/** Scene entry for words still being signed (instant drawing). */
const LIVE_KEY = '__live';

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
  /** Instant drawing: redraw from words still being signed, before a sentence settles. */
  const [instant, setInstant] = useState(() => loadPref<string>('instant', '1') === '1');
  /** Optional context for interpretation and the scene (topic, setting, names). */
  const [context, setContext] = useState(() => loadPref<string>('context', ''));
  const [eagerness, setEagerness] = useState(() => {
    const e = loadPref<string>('eagerness', SIGN_SPEAK.eagerness);
    return (SIGN_SPEAK.eagernessOptions as readonly string[]).includes(e) ? e : SIGN_SPEAK.eagerness;
  });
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
  const settingsRef = useRef({ preset, enhance, gemAuth, maxPerMin, instant, context });
  settingsRef.current = { preset, enhance, gemAuth, maxPerMin, instant, context };

  /**
   * The live scene of the current recording: every sentence so far, in order, as soon
   * as it settles (and updated if its final text differs). It adds up until the
   * recording stops; the next recording starts fresh.
   */
  const scene = useRef<{ key: string; text: string }[]>([]);
  /** What was signed so far, with timing where known (finals), for the layout words. */
  const saidSoFar = (): SignedPhrase[] => {
    const finals = sessionText.current;
    const known = new Set(finals.map((f) => f.text));
    const now = performance.now();
    return [...finals, ...scene.current.filter((s) => !known.has(s.text)).map((s) => ({ text: s.text, span: null, lockedAt: now }))];
  };

  /**
   * Prompt for the live scene: all sentences so far (or Gemini's composed scene),
   * plus what MediaPipe has seen so far: facial mood and hand movement over the
   * recording, where things were placed, and the current expression.
   */
  const currentPrompt = useRef(() => {
    const ph = phraseRef.current;
    const placed = placements.current.meaningful();
    return buildPrompt({
      phrase: ph.text,
      scene: ph.scene,
      style: settingsRef.current.preset,
      mood: latest.current ? computeMood(latest.current.face, modulator.current.state) : { temperature: 0, contrast: 0, texture: 0 },
      session: summary.current.describe(),
      layout: ph.scene ? undefined : plainLayout(saidSoFar(), placed) || undefined,
      context: settingsRef.current.context,
    });
  });
  /** The last prompt sent to the art engine (Debug overlay). */
  const lastPrompt = useRef('');
  /** Follow-up frames still to send for the current scene (realtime only). */
  const refineLeft = useRef(0);

  /** Send one image request for the current scene, now (also "Generate now"). */
  const generate = useRef(() => {
    const e = engineRef.current;
    const p = painter.current;
    if (!e || !p) return;
    const prompt = currentPrompt.current();
    lastPrompt.current = prompt;
    const spec = e.realtime ? e.streamSnapshot : undefined;
    // Feed the last AI image back in, so the scene evolves instead of restarting from blank paper.
    const ai = aiLayer.current?.hasImage && aiRef.current ? { canvas: aiRef.current, alpha: ART.feedbackAlpha } : undefined;
    e.phrase(prompt, spec ? p.snapshot(spec.size, { ...spec, ai }) : p.snapshot(ART.snapshotSize, { ai }), phraseRef.current.id || undefined);
  });

  /** A sentence settled or changed (or, with instant drawing, the words being signed did): the scene changes now. */
  const changeScene = useRef((opts: { live?: boolean } = {}) => {
    const id = ++sentenceSeq.current;
    const latestSentence = scene.current[scene.current.length - 1]?.text ?? '';
    sentences.current.set(id, opts.live ? `${latestSentence}…` : latestSentence);
    if (!engineRef.current) {
      captionForImage.current(id); // no art engine: no scene to wait for
      return;
    }
    const ph = { id, text: scene.current.map((s) => s.text).join(' '), scene: undefined as string | undefined, changedAt: performance.now() };
    phraseRef.current = ph;
    // Words still being signed: one quick frame, no follow-up and no Gemini (they will change).
    refineLeft.current = engineRef.current.realtime && !opts.live ? ART.fal.refineFrames : 0;
    generate.current(); // immediately, with the plain sentences
    if (opts.live) return;
    // Gemini's richer scene (words + placements + mood) arrives a moment later as a refinement.
    const { enhance: enh, gemAuth: ga } = settingsRef.current;
    if (enh && ga) {
      const ctx = settingsRef.current.context;
      enhanceWithGemini(ga, composeInstruction(saidSoFar(), placements.current.meaningful(), summary.current.describe(), recStart.current, ctx), 600).then((s) => {
        if (phraseRef.current !== ph || !s || !liveRef.current) return; // a newer sentence arrived meanwhile
        ph.scene = s;
        refineLeft.current = engineRef.current?.realtime ? ART.fal.refineFrames : 0;
        generate.current();
      });
    }
  });
  /** Upsert a sentence of the live scene; true if it is new or its text changed. */
  const upsertScene = (key: string, text: string): boolean => {
    // A settled sentence supersedes the words-being-signed entry it grew from.
    if (key !== LIVE_KEY) scene.current = scene.current.filter((s) => s.key !== LIVE_KEY);
    const i = scene.current.findIndex((s) => s.key === key);
    if (i >= 0 && scene.current[i].text === text) return false;
    if (i >= 0) scene.current[i] = { key, text };
    else scene.current.push({ key, text });
    return true;
  };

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

  // ---- Instant drawing: redraw from the words still being signed ----------
  const liveTimer = useRef(0);
  const lastLiveDrawn = useRef('');
  const lastLiveAt = useRef(-Infinity);
  const onLiveWords = useRef((words: string) => {
    window.clearTimeout(liveTimer.current);
    const e = engineRef.current;
    if (!liveRef.current || !settingsRef.current.instant || !e?.realtime) return;
    const L = ART.fal.live;
    if (words.split(/\s+/).filter(Boolean).length < L.minWords || words === lastLiveDrawn.current) return;
    const wait = Math.max(L.stableMs, L.minGapMs - (performance.now() - lastLiveAt.current));
    liveTimer.current = window.setTimeout(() => {
      // Keep requests in reserve for whole sentences (the per-minute cap applies to both).
      if (!liveRef.current || limiter.current.remaining() <= L.reserve) return;
      lastLiveDrawn.current = words;
      lastLiveAt.current = performance.now();
      upsertScene(LIVE_KEY, words);
      changeScene.current({ live: true });
    }, wait);
  });

  const phrases = useRef<PhraseBuffer>(null!);
  if (!phrases.current) {
    phrases.current = new PhraseBuffer(
      (_phrase, newText, result, span) => {
        // Locked: mood motifs, and the transcript of the final painting.
        modulator.current.ingest(result, performance.now());
        sessionText.current.push({ text: newText, span, lockedAt: performance.now() });
      },
      (key, text) => {
        // Settling (or its final text differs): the live scene changes now.
        if (!liveRef.current) return; // words arriving after the recording go into the final painting only
        // One-image engines (Gemini, fal fallback) change once per sentence, on its first version.
        const oneShot = engineRef.current && !engineRef.current.realtime;
        const known = scene.current.some((s) => s.key === key);
        window.clearTimeout(liveTimer.current);
        lastLiveDrawn.current = '';
        if (!upsertScene(key, text) || (oneShot && known)) return;
        changeScene.current();
      },
      (words) => onLiveWords.current(words),
    );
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

      // 4. Art AI crossfade. (Frames are sent on scene changes, not continuously.)
      aiLayer.current?.update(dt);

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
          prompt: lastPrompt.current || undefined,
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
    scene.current = [];
    lastPrompt.current = '';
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
          ? ((await enhanceWithGemini(ga, composeInstruction(said, placed, desc, recStart.current, settingsRef.current.context), 600)) ?? undefined)
          : undefined;
      if (cancelled) return;
      const layout = scene ? undefined : plainLayout(said, placed) || undefined;
      const prompt = buildPrompt({ phrase, scene, style, mood: { temperature: 0, contrast: 0, texture: 0 }, session: desc, layout, context: settingsRef.current.context });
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
      eagerness,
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
  }, [live, authId(ssAuth), model, handsFree, eagerness]);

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
        // Realtime: a follow-up frame (fed back the image just received) sharpens the new scene.
        if (realtime && tag !== undefined && tag === phraseRef.current.id && refineLeft.current > 0 && liveRef.current) {
          refineLeft.current--;
          window.setTimeout(() => generate.current(), 30);
        }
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
          instant={instant}
          onInstant={(v) => {
            savePref('instant', v ? '1' : '0');
            setInstant(v);
          }}
          context={context}
          onContext={(c) => {
            savePref('context', c);
            setContext(c);
          }}
          eagerness={eagerness}
          onEagerness={(e) => {
            savePref('eagerness', e);
            setEagerness(e);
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
