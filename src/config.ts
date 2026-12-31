/**
 * Central tuning knobs. Everything that controls "how signing feels as paint"
 * lives here so you can tune without hunting through the engine.
 */

/** Must match the exact version pinned in package.json (shown in the debug overlay). */
export const MEDIAPIPE_VERSION = '1.4.0';

/** MediaPipe model assets (served by Google's public model bucket). */
export const MODEL_URLS = {
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  pose: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
} as const;

/** WASM runtime, copied from node_modules into public/ by scripts/copy-mediapipe-wasm.mjs. */
export const WASM_BASE = `${import.meta.env.BASE_URL}mediapipe-wasm`;

export const TRACKING = {
  /** Run the (heavier) face model every N video frames. 1 = every frame. */
  faceEveryNFrames: 2,
  /** Forget a hand (and reset its filters) after it has been missing this long. */
  handLostResetMs: 300,
  numHands: 2,
};

/**
 * One-Euro filter parameters (see tracking/oneEuroFilter.ts for the math).
 *  minCutoff: lower = smoother when still (but laggier).
 *  beta:      higher = less lag during fast motion (but more jitter).
 */
export const FILTERS = {
  landmark: { minCutoff: 1.2, beta: 8.0, dCutoff: 1.0 },
  torso: { minCutoff: 0.6, beta: 1.0, dCutoff: 1.0 },
  velocity: { minCutoff: 2.0, beta: 0.05, dCutoff: 1.0 },
  face: { minCutoff: 0.8, beta: 0.5, dCutoff: 1.0 },
};

/**
 * Signing-space geometry, in SHOULDER-WIDTH units (see tracking/signingSpace.ts).
 * Origin is the chest point below the shoulder midpoint.
 */
export const SIGNING_SPACE = {
  /** How far below the shoulder line the origin (neutral chest point) sits. */
  originDropShoulderWidths: 0.5,
  /** |x| beyond this is "side" peripheral space. */
  sideX: 0.95,
  /** y above this is "high" space (face / head level). */
  highY: 0.75,
  /** y below this is "low" space (waist level). */
  lowY: -1.1,
  /** The signing-space window mapped onto the full canvas. */
  canvasRangeX: 2.3, // x in [-2.3, +2.3] maps to canvas width
  canvasRangeY: 2.1, // y in [-2.1, +2.1] maps to canvas height
  /** Vertical placement of the origin on canvas (0 = top, 1 = bottom). */
  canvasOriginY: 0.56,
};

/** Speed / acceleration normalisation (shoulder-widths per second). */
export const KINEMATICS = {
  speedForFullEnergy: 4.0,
  accelForSplatter: 25.0,
};

export const PAINT = {
  maxDevicePixelRatio: 2,
};

/**
 * Sign-Speak /v1 real-time API (https://docs.sign-speak.com/guides/realtime).
 * Browser flow: publishable key -> one-session client secret -> WebRTC call.
 */
export const SIGN_SPEAK = {
  apiBase: 'https://api.sign-speak.com/v1',
  /** Final-text models. Continuous mode and hands-free need glance or higher. */
  models: ['iris.5.glance', 'iris.5.view', 'iris.5.gaze'] as const,
  /**
   * view keeps its accuracy when words lock during signing (-0.1% against -4.1% for glance).
   * It locks about 2 s later, but the picture follows the faster interim words meanwhile.
   */
  defaultModel: 'iris.5.view',
  /** Fast model for interim (not-yet-locked) words. */
  interimModel: 'iris.5.glimpse',
  interimRateHz: 3,
  fps: 30 as 15 | 30,
  /** eager | balanced | patient: how soon continuous mode locks words. */
  /** Default word timing: 'eager' locks sooner and corrects less, 'patient' waits and corrects more. */
  eagerness: 'balanced',
  eagernessOptions: ['eager', 'balanced', 'patient'],
  /** Camera size sent to Sign-Speak: about this many pixels, in the camera's own shape (the docs recommend ~640x480 for speed). */
  sendWidth: 640,
  sendHeight: 480,
  /** Without hands-free mode, restart the utterance this often to keep it bounded. */
  manualUtteranceMs: 45_000,
  /** After Stop, wait at most this long for the last words (usually about 2 s). */
  lastWordsMs: 6000,
};

/** Art AI (fal.ai / Gemini) settings. Model ids are editable in the settings panel. */
export const ART = {
  fal: {
    /**
     * Realtime image edit over WebSocket (FLUX.2 [klein] realtime). Takes a base64
     * JPEG data URI (fal recommends 704x704 at 50% quality) and returns raw JPEG bytes.
     * https://fal.ai/models/fal-ai/flux-2/klein/realtime
     */
    realtimeEndpoint: 'fal-ai/flux-2/klein/realtime',
    realtimeSnapshot: { size: 704, square: true, quality: 0.5 },
    realtimeSteps: 3,
    /**
     * Queue API, text to image: the final painting, and one picture per sentence when realtime
     * is unavailable. It paints from the words alone. (Repainting the picture on screen kept
     * its mistakes, or came out nearly blank when there was none.)
     * https://fal.ai/models/fal-ai/flux-2
     */
    restEndpoint: 'fal-ai/flux-2',
    restSteps: 28,
    /** Size of those pictures, in the shape of the canvas (fal bills per megapixel). */
    restPixels: 980_000,
    /**
     * Realtime frames are sent when the scene changes, not continuously: two per sentence.
     * The first goes out as the sentence settles, then this many follow-up frames, each fed
     * back the image just received.
     */
    refineFrames: 1,
    /**
     * Instant drawing: also redraw from the words still being signed, at most once per minGapMs.
     */
    live: { minGapMs: 1200 },
    /**
     * Pacing, so that the per-minute cap lasts until the recording ends: this many pictures
     * may come as fast as they like; after that, the extra ones (words still being signed, a
     * sentence's second picture) wait their turn. A sentence's first picture always goes out.
     */
    quickPictures: 8,
  },
  gemini: {
    /** Tried in order; the first one the key can use is kept. */
    imageModels: ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'],
    textModels: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'],
    minIntervalMs: 6000,
    /** The final painting waits at most this long for Gemini's scene, then uses the plain words. */
    sceneTimeoutMs: 8000,
  },
  /** Earlier sentences named in a live prompt: about this many words, newest first (the final painting uses all). */
  earlierWords: 30,
  /** Snapshot of the painting sent as the init image (longest side, px). */
  snapshotSize: 512,
  /** Hard cap on image requests per minute, as a cost guard (UI-adjustable). */
  defaultMaxPerMinute: 30,
  /** How strongly the previous realtime AI frame is blended into the next input (0..1). */
  feedbackAlpha: 0.8,
  /** A saved video ends by holding the final painting this long, ms (after its crossfade). */
  videoHoldMs: 3500,
  /** Crossfade time between AI images, ms. */
  crossfadeMs: { realtime: 250, single: 1500 },
};

/**
 * Paid cloud services (Sign-Speak video recognition and the art AI) run only during a
 * video session started with the toolbar's Start button, and each session stops by
 * itself after this many seconds, as a cost guard. Local painting is never limited.
 */
export const SESSION = {
  maxSeconds: 60,
};
