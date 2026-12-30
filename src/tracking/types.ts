/** Shared data shapes that flow from the tracker -> features -> painter. */

export interface Vec2 {
  x: number;
  y: number;
}
export interface Vec3 extends Vec2 {
  z: number;
}

/** Coarse region of the signer's signing space. */
export type SigningZone = 'neutral' | 'high' | 'low' | 'side-left' | 'side-right';

export type HandSide = 'left' | 'right';

/** Orthonormal torso frame expressed in aspect-corrected image space. */
export interface TorsoFrame {
  /** Chest-point origin (aspect-corrected image units). */
  origin: Vec2;
  /** Unit vector pointing toward the SIGNER'S right (in image space). */
  right: Vec2;
  /** Unit vector pointing UP the torso (in image space; image y grows downward). */
  up: Vec2;
  /** Shoulder width in aspect-corrected image units: the scale of signing space. */
  shoulderWidth: number;
  /** Mean depth of the shoulders (MediaPipe pose z). */
  depth: number;
  /** True when built from real pose landmarks, false when a default was assumed. */
  measured: boolean;
}

export interface HandFeatures {
  side: HandSide;
  /** 21 smoothed landmarks in normalised image coordinates (0..1, unmirrored). */
  image: Vec3[];
  /** Palm centre in signing space (shoulder-width units, +x signer-right, +y up). */
  palm: Vec3;
  /** The five fingertips (thumb..pinky) in signing space. */
  tips: Vec3[];
  zone: SigningZone;
  /** Palm velocity in signing space, shoulder-widths per second. */
  velocity: Vec2;
  speed: number;
  /** Magnitude of palm acceleration, shoulder-widths per second². */
  acceleration: number;
  /** 0 = open/relaxed hand, 1 = closed/tense fist. */
  tension: number;
  /** 0 = fingers together, 1 = fingers splayed. */
  spread: number;
  /** Per-finger extension, thumb..pinky: 0 = curled, 1 = straight. */
  fingers: number[];
  /** 0..1 finger flutter (fingertips moving relative to the wrist), e.g. FIRE. */
  wiggle: number;
}

export interface FaceFeatures {
  present: boolean;
  /** 0..1, eyebrow raise (question / surprise marker). */
  browRaise: number;
  /** 0..1, eyebrow furrow (wh-question / intensity marker). */
  browFurrow: number;
  /** 0..1, jaw/mouth openness. */
  mouthOpen: number;
  /** 0..1, smile (mean of mouthSmileLeft/Right). */
  smile: number;
  /** 0..1, frown (mean of mouthFrownLeft/Right). */
  frown: number;
  /** Head roll in radians (+ = tilted toward signer's right shoulder). */
  headTilt: number;
  /** Smoothed face landmarks for the debug overlay (subset, image coords). */
  outline: Vec2[];
  /** Mouth centre in signing space (for chin/mouth-located signs like WATER). */
  mouth: Vec3 | null;
}

export interface FrameFeatures {
  /** Timestamp in ms (performance.now()). */
  t: number;
  /** Seconds since the previous processed frame. */
  dt: number;
  torso: TorsoFrame;
  /** Raw pose landmarks (image coords) for debug drawing; may be empty. */
  pose: Vec3[];
  left: HandFeatures | null;
  right: HandFeatures | null;
  /** 0 = asymmetric (or one hand), 1 = perfectly mirrored two-hand signing. */
  symmetry: number;
  /** 0..1 overall movement energy of both hands. */
  energy: number;
  face: FaceFeatures;
  /** Video aspect ratio (width / height) used to make image space isotropic. */
  aspect: number;
}
