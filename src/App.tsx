/**
 * App: owns the webcam, wires the layers together, and runs the frame loop.
 *
 *   webcam ─► SignSpeakClient ─► PhraseBuffer ─► promptBuilder ─► art engine (fal / Gemini) ─► AiLayer
 *        └──► LandmarkTracker ─► face mood, hand movement, sign placement ─► the prompts (local)
 *
 * The art engines receive snapshots of the picture (never the camera), and the
 * ArtRecorder films that same picture for "Save video" (also never the camera).
 *
 * Per-frame work happens in refs, outside React state, so React only re-renders
 * when UI controls change.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ART, PAINT, SESSION, SIGN_SPEAK } from './config';
import { AiLayer } from './artai/aiLayer';
import { FalEngine } from './artai/falEngine';
import { enhanceWithGemini, GeminiEngine, warmGemini } from './artai/geminiEngine';
import { MockEngine } from './artai/mockEngine';
import { buildPrompt, recentSentences } from './artai/promptBuilder';
import { RateLimiter, type ArtEngine, type ArtStatus, type EngineId } from './artai/types';
import { lastSentence, PhraseBuffer } from './semantic/phraseBuffer';
import { drawable, stillSaid } from './semantic/words';
import { SessionSummary, type SessionDescription } from './tracking/sessionSummary';
import { PlacementTracker, describeLabel } from './tracking/placement';
import { SHARED_PROXY_URL, authId, fetchSharedAvailability, prepareTicket, requestTicket, type Auth, type SharedAvailability } from './semantic/shared';
import { composeInstruction, plainLayout, type PlacedSign, type SignedPhrase } from './artai/sceneComposer';
import { computeMood } from './render/palette';
import { Caption } from './ui/Caption';
import { ArtRecorder, drawCaption, videoType } from './render/artRecorder';
import { drawDebug } from './render/debugOverlay';
import { Painter } from './render/painter';
import type { StyleId } from './render/palette';
import { clearKey, loadKey, loadPref, saveKey, savePref, type Provider } from './semantic/apiKey';
import { SemanticModulator } from './semantic/semanticModulator';
import { SignSpeakClient, toRecognitionResult, type SemanticStatus } from './semantic/signSpeakClient';
import { FeatureExtractor } from './tracking/features';
import { LandmarkTracker } from './tracking/landmarkTracker';
import type { FaceFeatures, FrameFeatures } from './tracking/types';
import { ControlBar, type Sheet } from './ui/ControlBar';
import { fileName, saveFile } from './ui/saveFile';
import { SaveMenu, type VideoState } from './ui/SaveMenu';
import { SettingsPanel } from './ui/SettingsPanel';
import { StylePicker } from './ui/StylePicker';

const PARAMS = new URLSearchParams(window.location.search);
const MOCK_ART = PARAMS.has('mockart');
/** Troubleshooting overlay: open the page with ?debug (then D toggles it). */
const DEBUG = PARAMS.has('debug');
/** Video format this browser can record (null: none). */
const VIDEO_TYPE = videoType();
const ENGINES: EngineId[] = ['off', 'fal', 'gemini', ...(MOCK_ART ? (['mock'] as EngineId[]) : [])];
const loadKeys = (): Record<Provider, { key: string; source: ReturnType<typeof loadKey>['source'] }> => ({
  signspeak: loadKey('signspeak'),
  fal: loadKey('fal'),
  gemini: loadKey('gemini'),
});

type Phase = { kind: 'intro' } | { kind: 'loading'; message: string } | { kind: 'running' } | { kind: 'error'; message: string };

/** Art-request tag of the end-of-recording painting (its caption is the last sentence). */
const FINAL_TAG = -1;
const NO_FACE: FaceFeatures = { present: false, browRaise: 0, browFurrow: 0, mouthOpen: 0, smile: 0, frown: 0, headTilt: 0, outline: [], mouth: null };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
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
  /** Everything signed during the current recording, one entry per sentence. */
  const phrases = useRef<PhraseBuffer>(null!);
  /** Where signs were placed in signing space during the current recording. */
  const placements = useRef(new PlacementTracker());
  const recStart = useRef(0);
  /** Resolves when Sign-Speak has sent the last words of the stopped recording. */
  const lastWords = useRef<Promise<void>>(Promise.resolve());
  /** The words of the current live scene: the newest sentence and the ones before it. */
  const phraseRef = useRef({ id: 0, text: '', earlier: '', changedAt: -Infinity });
  /** The newest sentence of each scene by id: art requests carry the id, and its caption shows when its scene arrives. */
  const sentences = useRef(new Map<number, string>());
  const sentenceSeq = useRef(0);

  const [phase, setPhase] = useState<Phase>({ kind: 'intro' });
  const [preset, setPreset] = useState<StyleId>('watercolor');
  const [mirror, setMirror] = useState(true);
  const [ghost, setGhost] = useState(() => loadPref<string>('ghost', '1') === '1');
  const [debug, setDebug] = useState(DEBUG);
  /** Pop-up open above the bar. */
  const [sheet, setSheet] = useState<Sheet>(null);
  const [video, setVideo] = useState<VideoState>(VIDEO_TYPE ? 'none' : 'unsupported');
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
  const [enhance, setEnhance] = useState(() => loadPref<string>('enhance', '1') === '1');
  /** Video session: cloud services run only while this is set (auto-stops after SESSION.maxSeconds). */
  const [liveUntil, setLiveUntil] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(0);
  /** After a recording: waiting for the last words, then painting the final image. */
  const [finalizing, setFinalizing] = useState(false);
  /** The final painting being made is another version ("Paint again"), not the end of a recording. */
  const [again, setAgain] = useState(false);
  /** What was signed in the last recording, how and where: all that "Paint again" needs. */
  const [story, setStory] = useState<{ said: SignedPhrase[]; placed: PlacedSign[]; desc: SessionDescription | null; recStart: number } | null>(null);
  /** Shared access: when the current ticket was issued, and how many final paintings it paid for. */
  const ticketUse = useRef({ at: 0, paintings: 0 });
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
  /** Can a recording not run without a shared-access ticket? */
  const ticketRequired = useRef<() => boolean>(() => false);
  ticketRequired.current = () =>
    usesShared('signspeak') || (engine === 'fal' && usesShared('fal')) || (engine === 'gemini' && usesShared('gemini'));
  /** Would a recording now use shared access? (With one's own keys, perhaps only for Gemini's final scene.) */
  const needsTicket = useRef<() => boolean>(() => false);
  needsTicket.current = () =>
    ticketRequired.current() || (enhance && engine !== 'off' && usesShared('gemini'));

  /** Can a recording do anything? (Sign recognition, or at least an art engine, is reachable.) */
  const canRecord =
    !!keys.signspeak.key || !!sharedAvail?.signspeak || engine === 'mock' || ((engine === 'fal' || engine === 'gemini') && (!!keys[engine].key || !!sharedAvail?.[engine]));
  const canRecordRef = useRef(canRecord);
  canRecordRef.current = canRecord;

  // Load Gemini's client during the recording, so the final painting doesn't wait for it.
  useEffect(() => {
    if (live && enhance && gemAuth) warmGemini(gemAuth);
  }, [live, enhance, authId(gemAuth)]);

  // Bot check for the next recording, ahead of time.
  useEffect(() => {
    if (phase.kind === 'running' && !live && !finalizing && needsTicket.current()) prepareTicket();
  }, [phase.kind, live, finalizing, sharedAvail]);

  // Mirror UI state into refs read by the frame loop.
  const debugOn = useRef(debug);
  const mirrorOn = useRef(mirror);
  const semStatusRef = useRef(semStatus);
  debugOn.current = debug;
  mirrorOn.current = mirror;
  semStatusRef.current = semStatus;
  const liveRef = useRef(live);
  liveRef.current = live;
  const settingsRef = useRef({ preset, enhance, gemAuth, maxPerMin, instant, context, aiOpacity, caption });
  settingsRef.current = { preset, enhance, gemAuth, maxPerMin, instant, context, aiOpacity, caption };
  const captionRef = useRef(captionText);
  captionRef.current = captionText;

  /**
   * The live scene of the current recording: every sentence so far, in order, as soon
   * as it settles (and updated if its final text differs), plus the words still being
   * signed. It adds up until the recording stops; the next recording starts fresh.
   */
  const scene = useRef<{ settled: string[]; live: string }>({ settled: [], live: '' });
  /** What was signed so far, with timing where known, for the layout words. */
  const saidSoFar = (): SignedPhrase[] => {
    const { live: words } = scene.current;
    return [...phrases.current.settled(), ...(words ? [{ text: words, span: null, lockedAt: performance.now() }] : [])];
  };

  /**
   * Prompt for the live scene: the newest sentence
   * with the ones just before it, plus what MediaPipe has seen so far (facial mood
   * and hand movement over the recording, and where things were placed).
   */
  const currentPrompt = useRef(() => {
    const ph = phraseRef.current;
    const placed = placements.current.meaningful();
    return buildPrompt({
      phrase: ph.text,
      earlier: ph.earlier,
      fromText: !!engineRef.current?.paintsFromText && !engineRef.current.realtime,
      style: settingsRef.current.preset,
      mood: latest.current ? computeMood(latest.current.face, modulator.current.state) : { temperature: 0, contrast: 0, texture: 0 },
      session: summary.current.describe(),
      layout: plainLayout(saidSoFar(), placed) || undefined,
      context: settingsRef.current.context,
    });
  });
  /** The last prompt sent to the art engine (Debug overlay). */
  const lastPrompt = useRef('');
  /** Follow-up frames still to send for the current scene (realtime only). */
  const refineLeft = useRef(0);

  /** The words each scene of this recording was drawn from, by art-request tag. */
  const drawnFrom = useRef(new Map<number, string>());
  /**
   * The AI picture on screen, to feed back in so that the scene evolves instead of restarting
   * from blank paper. Not if it shows something else: the previous recording, or a guess
   * Sign-Speak has corrected since (its wrong subject would stay in every later picture).
   */
  const pictureSoFar = useRef(() => {
    const shows = drawnFrom.current.get(captionShown.current);
    if (shows === undefined || !aiLayer.current?.hasImage || !aiRef.current) return undefined;
    if (!stillSaid(shows, [...phrases.current.settled().map((s) => s.text), phrases.current.interim].join(' '))) return undefined;
    return { canvas: aiRef.current, alpha: ART.feedbackAlpha };
  });

  /** Send one image request for the current scene, now (also "Generate now"). */
  const generate = useRef(() => {
    const e = engineRef.current;
    const p = painter.current;
    if (!e || !p) return;
    const prompt = currentPrompt.current();
    lastPrompt.current = prompt;
    const spec = e.realtime ? e.streamSnapshot : undefined;
    const ai = pictureSoFar.current();
    e.phrase(prompt, spec ? p.snapshot(spec.size, { ...spec, ai }) : p.snapshot(ART.snapshotSize, { ai }), phraseRef.current.id || undefined, p.width / p.height);
  });

  /** May an extra picture go out now, or would the per-minute cap run out before the recording ends? */
  const onPace = useRef(() => {
    const cap = limiter.current.maxPerMinute - 1; // one is kept for the final painting
    const quick = Math.min(ART.fal.quickPictures, cap);
    const elapsed = Math.min(1, (performance.now() - recStart.current) / (SESSION.maxSeconds * 1000));
    return limiter.current.since(recStart.current) < quick + (cap - quick) * elapsed;
  });

  /** A sentence settled or changed (or, with instant drawing, the words being signed did): the scene changes now. */
  const changeScene = useRef((opts: { live?: boolean } = {}) => {
    const id = ++sentenceSeq.current;
    const { settled, live: words } = scene.current;
    sentences.current.set(id, opts.live ? `${lastSentence(words)}…` : lastSentence(settled[settled.length - 1] ?? ''));
    if (!engineRef.current) {
      captionForImage.current(id); // no art engine: no scene to wait for
      return;
    }
    const said = [...settled, words].filter(Boolean);
    const ph = {
      id,
      text: said[said.length - 1] ?? '',
      earlier: recentSentences(said.slice(0, -1), ART.earlierWords),
      changedAt: performance.now(),
    };
    phraseRef.current = ph;
    drawnFrom.current.set(id, ph.text);
    const realtime = engineRef.current.realtime;
    // Two frames per sentence: this one, then a follow-up frame that sharpens it (only this one
    // while the per-minute cap is short). Words still being signed get one quick frame only
    // (they will change). Live pictures use the signed words as they are: Gemini composes
    // the final painting only.
    refineLeft.current = realtime && !opts.live && onPace.current() ? ART.fal.refineFrames : 0;
    generate.current();
  });
  // ---- Captions: one sentence at a time, shown when the art changes scene ----
  const captionTimer = useRef(0);
  const captionShown = useRef(0);
  const setCaptionNow = useRef((c: { text: string; fresh: boolean }) => {
    captionRef.current = c; // the video recorder reads it before React re-renders
    setCaptionText(c);
  });
  const clearCaption = useRef(() => {
    window.clearTimeout(captionTimer.current);
    setCaptionNow.current({ text: '', fresh: false });
  });
  /** An art image arrived for scene `tag`: caption it if it is a new scene (not every realtime frame). */
  const captionForImage = useRef((tag?: number) => {
    if (tag === undefined || tag === captionShown.current) return;
    if (tag !== FINAL_TAG && !liveRef.current) return; // an image still on its way when the recording stopped
    captionShown.current = tag;
    const said = phrases.current.settled();
    const text = tag === FINAL_TAG ? lastSentence(said[said.length - 1]?.text ?? '') : sentences.current.get(tag);
    if (!text) return;
    window.clearTimeout(captionTimer.current);
    setCaptionNow.current({ text, fresh: true });
    captionTimer.current = window.setTimeout(() => setCaptionNow.current({ text, fresh: false }), 6000);
  });

  // ---- Instant drawing: redraw from the words still being signed ----------
  const liveTimer = useRef(0);
  const lastLiveDrawn = useRef('');
  const lastLiveAt = useRef(-Infinity);
  /** The newest words, for the redraw that is already scheduled. */
  const liveWords = useRef('');
  const onLiveWords = useRef((words: string) => {
    liveWords.current = words;
    // Updates arrive about three times a second. They must not restart the wait: while
    // someone keeps signing it would never end, and nothing would be drawn.
    if (liveTimer.current || !settingsRef.current.instant || !drawable(words) || words === lastLiveDrawn.current) return;
    liveTimer.current = window.setTimeout(() => {
      liveTimer.current = 0;
      const w = liveWords.current;
      if (!liveRef.current || !engineRef.current?.realtime || !drawable(w) || w === lastLiveDrawn.current) return;
      if (!onPace.current()) return;
      lastLiveDrawn.current = w;
      lastLiveAt.current = performance.now();
      scene.current.live = w;
      changeScene.current({ live: true });
    }, Math.max(0, lastLiveAt.current + ART.fal.live.minGapMs - performance.now()));
  });
  const cancelLiveWords = useRef(() => {
    window.clearTimeout(liveTimer.current);
    liveTimer.current = 0;
  });

  if (!phrases.current) {
    phrases.current = new PhraseBuffer(
      (result) => modulator.current.ingest(result, performance.now()), // a sentence locked: mood
      () => {
        // A sentence settled, or was corrected: the live scene changes now.
        if (!liveRef.current) return; // words arriving after the recording go into the final painting only
        const settled = phrases.current.settled().map((s) => s.text);
        const isNew = settled.length > scene.current.settled.length;
        scene.current = { settled, live: '' }; // the settled sentence replaces the words it grew from
        cancelLiveWords.current();
        lastLiveDrawn.current = '';
        // One-image engines (Gemini, fal fallback) change once per sentence, on its first version.
        const oneShot = engineRef.current && !engineRef.current.realtime;
        if (!settled.length || (oneShot && !isNew)) return;
        changeScene.current();
      },
      (words) => onLiveWords.current(words),
    );
  }

  // ---- Video of the art, for "Save video" ------------------------------------
  const recorder = useRef<ArtRecorder | null>(null);
  const videoBlob = useRef<Blob | null>(null);
  /** Resolves when the final painting has loaded and starts to appear. */
  const finalShown = useRef<Promise<void> | null>(null);
  const startVideo = useRef(() => {
    recorder.current?.cancel();
    recorder.current = null;
    videoBlob.current = null;
    finalShown.current = null;
    if (!VIDEO_TYPE) return;
    try {
      recorder.current = new ArtRecorder(
        VIDEO_TYPE,
        (ctx, w, h) => {
          const { aiOpacity: alpha, caption: on } = settingsRef.current;
          painter.current?.drawTo(ctx, w, h, aiRef.current ? { canvas: aiRef.current, alpha } : undefined);
          const c = captionRef.current;
          if (on && c.text) drawCaption(ctx, w, h, c.text, c.fresh ? 1 : 0.35);
        },
        () => ({ width: painter.current?.width ?? 1, height: painter.current?.height ?? 1 }),
      );
      setVideo('making');
    } catch (err) {
      console.warn('[video]', err);
      setVideo('unsupported');
    }
  });
  /** The final painting is done (or failed): film it appearing, hold it, and finish the video. */
  const finishVideo = useRef(async () => {
    const rec = recorder.current;
    if (!rec) return;
    if (finalShown.current) await Promise.race([finalShown.current, sleep(8000)]);
    if (recorder.current !== rec) return; // a new recording started
    if (!rec.started && !finalShown.current) {
      // No picture was made: nothing to film.
      recorder.current = null;
      rec.cancel();
      setVideo('none');
      return;
    }
    rec.roll();
    await sleep(ART.crossfadeMs.single + ART.videoHoldMs);
    if (recorder.current !== rec) return;
    const blob = await rec.stop();
    if (recorder.current !== rec) return;
    recorder.current = null;
    videoBlob.current = blob;
    setVideo(blob ? 'ready' : 'none');
  });

  // ---- Shared access: what the SL2A proxy offers ----------------------------
  useEffect(() => {
    fetchSharedAvailability().then((h) => {
      if (!h) return;
      setSharedAvail(h);
      // First visit (nothing chosen yet): use the shared art engine.
      if (h.fal && !loadPref<string>('engine', '')) setEngine('fal');
      else if (h.gemini && !loadPref<string>('engine', '')) setEngine('gemini');
    });
  }, []);

  // ---- Painter lifetime + resize -----------------------------------------
  useEffect(() => {
    const p = new Painter(bgRef.current!);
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

      // 3. Paper + semantic wash.
      p.frame(modulator.current.state, computeMood(NO_FACE, modulator.current.state), dt);

      // 4. Art AI crossfade (frames are sent on scene changes, not continuously), then film it.
      aiLayer.current?.update(dt);
      recorder.current?.frame(now);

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
      recorder.current?.cancel();
      tracker.current?.close();
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  // ---- Video session timer (cost guard) ------------------------------------
  useEffect(() => {
    if (liveUntil === null) return;
    const tick = () => {
      const left = Math.min(SESSION.maxSeconds, Math.max(0, Math.ceil((liveUntil - Date.now()) / 1000)));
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
    if (!canRecordRef.current) {
      showNotice.current("Sign recognition can't be reached right now. Reload the page to try again, or add your own keys in Settings, under Advanced.");
      setSheet('settings');
      return;
    }
    setSheet(null);
    // Shared access: one ticket per recording (bot check + per-visitor and daily limits).
    let t: string | null = null;
    if (needsTicket.current()) {
      startingRef.current = true;
      setStarting(true);
      const r = await requestTicket();
      startingRef.current = false;
      setStarting(false);
      if ('ticket' in r) {
        t = r.ticket;
        ticketUse.current = { at: Date.now(), paintings: 0 };
      }
      else if (ticketRequired.current()) {
        showNotice.current(r.error);
        return;
      }
    }
    setTicket(t);
    setAgain(false);
    setStory(null);
    summary.current.reset();
    placements.current.reset();
    recStart.current = performance.now();
    phrases.current.clear();
    phraseRef.current = { id: 0, text: '', earlier: '', changedAt: -Infinity };
    sentences.current.clear();
    drawnFrom.current.clear();
    captionShown.current = 0;
    scene.current = { settled: [], live: '' };
    lastPrompt.current = '';
    cancelLiveWords.current();
    lastLiveDrawn.current = '';
    lastLiveAt.current = -Infinity;
    clearCaption.current();
    startVideo.current();
    clockOn.current = false;
    heard.current = false;
    setLiveUntil(Infinity); // the clock starts once Sign-Speak is ready (beginClock)
  }, []);

  /** The last final painting arrived; and the art AI's last error, if it did not. */
  const finalArrived = useRef(false);
  const artError = useRef('');
  /** Another final painting from the same words (in the style and context chosen now), without signing again. */
  const paintAgain = useCallback(async () => {
    if (liveRef.current || startingRef.current) return;
    setSheet(null);
    // Shared access: the recording's ticket pays for a few more paintings while it is valid (5 minutes).
    const u = ticketUse.current;
    if (needsTicket.current() && (Date.now() - u.at > 230_000 || u.paintings >= 4)) {
      startingRef.current = true;
      setStarting(true);
      const r = await requestTicket();
      startingRef.current = false;
      setStarting(false);
      if ('ticket' in r) {
        ticketUse.current = { at: Date.now(), paintings: 0 };
        setTicket(r.ticket);
      } else if (ticketRequired.current()) {
        showNotice.current(r.error);
        return;
      }
    }
    setAgain(true);
    setFinalizing(true);
  }, []);

  /** The recording's clock is running: Sign-Speak is ready (or there is no sign recognition to wait for). */
  const clockOn = useRef(false);
  /** Sign-Speak was ready during this recording. */
  const heard = useRef(false);
  const [cue, setCue] = useState(false);
  /** Connecting can take several seconds: they don't count towards the recording, and nor does what was seen meanwhile. */
  const beginClock = useRef(() => {
    if (!liveRef.current || clockOn.current) return;
    clockOn.current = true;
    recStart.current = performance.now();
    summary.current.reset();
    placements.current.reset();
    setLiveUntil(Date.now() + SESSION.maxSeconds * 1000);
  });
  useEffect(() => {
    if (!cue) return;
    const t = window.setTimeout(() => setCue(false), 5000);
    return () => window.clearTimeout(t);
  }, [cue]);

  // ---- Final painting at the end of a recording -----------------------------
  // Waits for Sign-Speak's last words, then paints once from the whole transcript
  // plus the recording's facial mood and hand movement (MediaPipe), in words.
  useEffect(() => {
    if (!finalizing) return;
    let cancelled = false;
    const old = again ? story : null;
    if (!old) {
      recorder.current?.pause(); // the wait for the final painting isn't filmed
      cancelLiveWords.current();
      placements.current.finish();
    }
    const desc = old ? old.desc : summary.current.describe();
    setLastSummary(desc);
    const placed = old ? old.placed : placements.current.meaningful();
    const start = old ? old.recStart : recStart.current;
    finalArrived.current = false;
    artError.current = '';
    setLastPlacements(placed.map(({ p, l }) => `${((p.t - start) / 1000).toFixed(1)}s ${p.hand}: ${describeLabel(l)}`));
    const run = async () => {
      // Resolves as soon as the last words are in (this pause lets the client's stop() run first).
      await sleep(50);
      if (!old) await lastWords.current;
      const e = engineRef.current;
      const p = painter.current;
      if (cancelled || !e || !p) return;
      const said = old ? old.said : phrases.current.settled();
      const phrase = said.map((s) => s.text).join(' ').trim();
      if (phrase && !old) setStory({ said, placed, desc, recStart: start });
      if (!phrase && ssAuthRef.current) {
        // Nothing to paint: keep the picture as it is instead of making an abstract one.
        if (heard.current) showNotice.current('No signs were recognized this time. Wait for "Start signing now", and keep your hands and face in view.');
        return;
      }
      const { enhance: enh, gemAuth: ga, preset: style } = settingsRef.current;
      // Gemini composes one scene from the words, where they were placed, and the mood.
      const scene =
        enh && ga && phrase
          ? ((await enhanceWithGemini(ga, composeInstruction(said, placed, desc, start, settingsRef.current.context), 1000)) ?? undefined)
          : undefined;
      if (cancelled) return;
      const layout = scene ? undefined : plainLayout(said, placed) || undefined;
      const prompt = buildPrompt({ phrase, scene, fromText: !!e.paintsFromText, style, mood: { temperature: 0, contrast: 0, texture: 0 }, session: desc, layout, context: settingsRef.current.context });
      setFinalPrompt(prompt);
      const last = pictureSoFar.current();
      const ai = last && { ...last, alpha: 1 };
      if (old) limiter.current.makeRoom();
      ticketUse.current.paintings++;
      await Promise.race([e.final(prompt, p.snapshot(ART.snapshotSize, { ai }), FINAL_TAG, p.width / p.height), new Promise((r) => setTimeout(r, 60_000))]);
      if (!cancelled && !finalArrived.current) {
        ticketUse.current.at = 0; // its ticket may be used up: the next try gets a new one
        showNotice.current(`The final painting couldn't be made${artError.current ? ` (${artError.current})` : ''}. Try "Paint again".`);
      }
    };
    run()
      .catch((err) => console.warn('[final painting]', err))
      .finally(() => {
        if (cancelled) return;
        captionForImage.current(FINAL_TAG); // in case no final painting arrived
        setFinalizing(false);
        void finishVideo.current();
      });
    return () => {
      cancelled = true;
    };
  }, [finalizing]);

  // ---- Optional cloud semantic layer ---------------------------------------
  useEffect(() => {
    if (!live || !ssAuth || !stream.current) {
      beginClock.current(); // (does nothing unless recording)
      setCue(false);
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
        if (s.kind === 'streaming' && !clockOn.current) {
          heard.current = true;
          beginClock.current();
          setCue(true);
        } else if (s.kind === 'error') beginClock.current();
        modulator.current.setActive(s.kind === 'streaming');
      },
      onLog: (line) => {
        const t = new Date().toLocaleTimeString([], { minute: '2-digit', second: '2-digit' });
        // Updates of the words arrive about three times a second: keep only the newest in a row.
        setSsLog((l) => [...(line.startsWith('delta ') && / {2}delta /.test(l[l.length - 1] ?? '') ? l.slice(0, -1) : l.slice(-19)), `${t}  ${line}`]);
      },
    });
    setSsLog([]);
    client.start();
    return () => {
      lastWords.current = client.stop();
    };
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
      setArtStatus({ kind: 'error', message: `add a ${engine === 'fal' ? 'fal.ai' : 'Gemini'} key in Settings, under Advanced` });
      return;
    }
    const cb = {
      onImage: (url: string, realtime: boolean, tag?: number) => {
        const shown = aiLayer.current?.show(url, realtime ? ART.crossfadeMs.realtime : ART.crossfadeMs.single);
        if (tag === FINAL_TAG && shown) {
          finalShown.current = shown;
          finalArrived.current = true;
        }
        else void shown?.then(() => liveRef.current && recorder.current?.roll()); // film from the first picture on
        captionForImage.current(tag);
        // Realtime: a follow-up frame (fed back the image just received) sharpens the new scene.
        if (realtime && tag !== undefined && tag === phraseRef.current.id && refineLeft.current > 0 && liveRef.current) {
          refineLeft.current--;
          // Unless the next sentence took over meanwhile: it sends its own pictures.
          window.setTimeout(() => tag === phraseRef.current.id && liveRef.current && generate.current(), 30);
        }
      },
      onStatus: (s: ArtStatus) => {
        if (s.kind === 'error') artError.current = s.message;
        setArtStatus(s);
      },
    };
    const e: ArtEngine =
      engine === 'fal' ? new FalEngine(auth!, limiter.current, cb, again) : engine === 'gemini' ? new GeminiEngine(auth!, limiter.current, cb) : new MockEngine(cb);
    engineRef.current = e;
    return () => {
      e.close();
      if (engineRef.current === e) engineRef.current = null;
    };
  }, [engineOn, engine, authId(engine === 'fal' ? falAuth : engine === 'gemini' ? gemAuth : null)]);

  // ---- Actions --------------------------------------------------------------
  /** Clears the picture only: during a recording, what was signed so far still counts. */
  const clearAll = useCallback(() => {
    aiLayer.current?.clear();
    clearCaption.current();
  }, []);

  const savePicture = useCallback(async () => {
    let blob: Blob | null | undefined;
    try {
      blob = await painter.current?.exportPNG(aiRef.current ? { canvas: aiRef.current, alpha: aiOpacity } : undefined);
    } catch {
      // A cross-origin AI image without CORS headers taints the canvas: save without it.
      blob = await painter.current?.exportPNG();
    }
    if (blob) await saveFile(blob, fileName('painting', 'png'));
  }, [aiOpacity]);
  const saveVideo = useCallback(async () => {
    const blob = videoBlob.current;
    if (blob) await saveFile(blob, fileName('video', blob.type.includes('mp4') ? 'mp4' : 'webm'));
  }, []);

  const [injectDraft, setInjectDraft] = useState('');
  // The first seconds in Sign-Speak's waiting room are normal, even when nobody else is waiting.
  const [longWait, setLongWait] = useState(false);
  useEffect(() => {
    setLongWait(false);
    if (semStatus.kind !== 'waiting') return;
    const t = window.setTimeout(() => setLongWait(true), 8000);
    return () => window.clearTimeout(t);
  }, [semStatus.kind]);
  // (Not while the video is still filming the final painting: the next one would be in it.)
  const canPaintAgain = phase.kind === 'running' && !!story && !live && !finalizing && !starting && video !== 'making' && engine !== 'off';
  const status = statusText(semStatus, artStatus, longWait) ?? (cue && live ? { text: 'Start signing now' } : null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheet(null);
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return; // e.g. Ctrl+C must not clear
      if (DEBUG && (e.key === 'd' || e.key === 'D')) setDebug((d) => !d);
      if (e.key === 'c' || e.key === 'C') clearAll();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <canvas ref={bgRef} className="layer" />
      <canvas ref={aiRef} className="layer ai" style={{ opacity: aiOpacity }} />
      <video
        ref={videoRef}
        className="layer ghost"
        style={{ opacity: ghost && phase.kind === 'running' ? 0.22 : 0, transform: mirror ? 'scaleX(-1)' : 'none' }}
        playsInline
        muted
      />
      <canvas ref={debugRef} className="layer debug" style={{ display: debug ? 'block' : 'none' }} />

      {phase.kind !== 'running' && (
        <div className="intro">
          <h1>SL2A</h1>
          <p className="tagline">Sign, and watch it become paint.</p>
          <p className="muted">
            Press <strong>Start video</strong> and sign for up to {SESSION.maxSeconds} seconds. The picture follows your
            signs as you go, and ends as one final painting of everything you signed, your facial expression and your
            movement. While you record, your camera video goes to Sign-Speak to read your signs. The pictures are made by
            an AI art service, which never sees your video.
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

      {phase.kind === 'running' && caption && <Caption {...captionText} raised={canPaintAgain} />}
      {canPaintAgain && (
        <button className="paint-again" onClick={paintAgain} title="A new picture from the same words. Pick another art style first if you like.">
          Paint again
        </button>
      )}
      {phase.kind === 'running' && status && (
        <div className={`status-pill ${status.error ? 'err' : ''}`} role="status">
          {status.text}
        </div>
      )}
      {sheet && <div className="backdrop" onClick={() => setSheet(null)} />}
      {phase.kind === 'running' && (
        <ControlBar
          preset={preset}
          sheet={sheet}
          onSheet={setSheet}
          finalizing={finalizing}
          again={again}
          starting={starting}
          live={live}
          remaining={remaining}
          onLive={toggleLive}
        />
      )}
      {sheet === 'style' && (
        <StylePicker
          value={preset}
          onPick={(id) => {
            setPreset(id);
            setSheet(null);
          }}
        />
      )}
      {sheet === 'save' && <SaveMenu video={video} onPicture={savePicture} onVideo={saveVideo} />}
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

      {sheet === 'settings' && (
        <SettingsPanel
          mirror={mirror}
          onMirror={setMirror}
          ghost={ghost}
          onGhost={(v) => {
            savePref('ghost', v ? '1' : '0');
            setGhost(v);
          }}
          caption={caption}
          onCaption={(v) => {
            savePref('caption', v ? '1' : '0');
            setCaption(v);
          }}
          onClear={clearAll}
          openAdvanced={!canRecord}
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
        />
      )}
    </div>
  );
}

/** What to tell the signer, only while something needs their attention. */
function statusText(sem: SemanticStatus, art: ArtStatus, longWait: boolean): { text: string; error?: boolean } | null {
  if (sem.kind === 'error') return { text: `Sign recognition stopped: ${sem.message}`, error: true };
  if (art.kind === 'error') return { text: `The art AI has a problem: ${art.message}`, error: true };
  if (art.kind === 'limited' && art.note.startsWith('realtime unavailable')) return { text: "Quick drawing isn't available right now: one picture per sentence" };
  if (sem.kind === 'connecting') return { text: 'Getting ready to read your signs…' };
  if (sem.kind === 'waiting') {
    if ((sem.position ?? 0) > 1) return { text: `Waiting for a free spot (number ${sem.position} in line)…` };
    return { text: longWait ? 'Still waiting for a free spot…' : 'Almost ready…' };
  }
  return null;
}
