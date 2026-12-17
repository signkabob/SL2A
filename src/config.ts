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
  /** Default fade window: strokes fade to ~1% after this many seconds. */
  defaultDecaySeconds: 45,
  maxDecaySeconds: 180, // slider max; the slider's top step means "never fade"
  maxParticles: 700,
  maxDevicePixelRatio: 2,
};

export const SIGN_SPEAK = {
  wsUrl: 'wss://api.sign-speak.com/stream-recognize-sign',
  restBase: 'https://api.sign-speak.com',
  models: ['iris.5.glimpse', 'iris.5.glance'] as const,
  defaultModel: 'iris.5.glimpse',
  /** MediaRecorder slice length for streaming, ms. */
  sliceLengthMs: 500,
  /** Clip length for the REST fallback, ms. */
  restClipMs: 3000,
};

/** Element-sign recognition & element effects (see src/elements/). */
export const ELEMENTS = {
  /** Built-in detector score (0..1) needed to fire. Lower = more sensitive. */
  heuristicThreshold: 0.5,
  /** Consecutive frames above threshold before firing (debounce). */
  heuristicFrames: 4,
  /** Sliding window the built-in detectors look at, ms. */
  windowMs: 1300,
  /** Teach mode: recording length and resampled template length. */
  recordMs: 2500,
  templateFrames: 24,
  /** Default DTW acceptance distance (mean weighted |Δ| per feature). */
  templateThreshold: 0.16,
  /** Ignore a repeat of the same element within this time, ms. */
  sameElementCooldownMs: 2000,
  /** Ignore any new element within this time of the last detection, ms. */
  anyElementCooldownMs: 900,
  /** Element stays at full strength this long after its sign, s. */
  holdSeconds: 5,
  /** …then fades with this time constant, s (keeps going while you "bend" it). */
  fadeSeconds: 8,
  /** Bending can keep an element alive at most this long after the sign, s. */
  maxSustainSeconds: 30,
};
