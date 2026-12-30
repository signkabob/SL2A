/**
 * FEATURE EXTRACTION: raw MediaPipe landmarks -> smoothed, body-relative,
 * artistically meaningful signals. Stateless math helpers at the top, the
 * stateful FeatureExtractor (filters + history) at the bottom.
 */

import { FILTERS, KINEMATICS, TRACKING } from '../config';
import type { RawFrame } from './landmarkTracker';
import { OneEuroFilter, OneEuroVectorFilter } from './oneEuroFilter';
import { classifyZone, defaultTorso, toSigningSpace, torsoFromShoulders } from './signingSpace';
import type { FaceFeatures, FrameFeatures, HandFeatures, HandSide, TorsoFrame, Vec2, Vec3 } from './types';

// --- MediaPipe landmark indices -------------------------------------------
/** Hand: wrist + finger MCP (knuckle) joints, averaged to get a stable palm centre. */
const PALM_IDS = [0, 5, 9, 13, 17];
/** Hand: fingertips thumb, index, middle, ring, pinky. */
const TIP_IDS = [4, 8, 12, 16, 20];
/** Hand: [tip, mcp] per non-thumb finger. */
const FINGERS: [number, number][] = [
  [8, 5],
  [12, 9],
  [16, 13],
  [20, 17],
];
/** Pose: shoulders and wrists. */
const POSE = { lShoulder: 11, rShoulder: 12, lWrist: 15, rWrist: 16 };
/** Face mesh: outer eye corners (subject's right eye = 33, left eye = 263). */
const FACE_EYE_R = 33;
const FACE_EYE_L = 263;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mean3 = (pts: Vec3[]): Vec3 => {
  const s = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y, z: acc.z + p.z }), { x: 0, y: 0, z: 0 });
  return { x: s.x / pts.length, y: s.y / pts.length, z: s.z / pts.length };
};
function angleBetween(a: Vec3, b: Vec3): number {
  const d = (a.x * b.x + a.y * b.y + a.z * b.z) / (Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z) || 1);
  return Math.acos(Math.min(1, Math.max(-1, d)));
}

/**
 * HANDSHAPE TENSION from 3D world landmarks (metres, hand-centred, so this is
 * invariant to distance from camera and to where the hand is in the frame).
 *
 *   finger curl: ratio_f = |tip − wrist| / |mcp − wrist|
 *     straight finger ≈ 2.0 (tip is ~twice as far from the wrist as the knuckle)
 *     fully curled    ≈ 1.0
 *     curl_f = clamp((2.0 − ratio_f) / 1.0, 0, 1)
 *
 *   thumb curl: r = |thumbTip − pinkyMCP| / |indexMCP − pinkyMCP|
 *     abducted thumb ≈ 1.6, tucked across the palm ≈ 0.7
 *     curl_thumb = clamp((1.6 − r) / 0.9, 0, 1)
 *
 *   tension = 0.8 · mean(curl_f) + 0.2 · curl_thumb      (0 open … 1 fist)
 *
 *   spread = mean angle between adjacent finger directions (mcp→tip) / 0.4 rad
 *   fingers[i] = 1 − curl_i   (per-finger extension, used for handshapes like "W")
 */
export function handShape(world: Vec3[]): { tension: number; spread: number; fingers: number[] } {
  if (world.length < 21) return { tension: 0, spread: 0, fingers: [0.5, 0.5, 0.5, 0.5, 0.5] };
  const wrist = world[0];
  const curls = FINGERS.map(([tip, mcp]) => {
    const ratio = dist3(world[tip], wrist) / (dist3(world[mcp], wrist) || 1e-6);
    return clamp01((2.0 - ratio) / 1.0);
  });
  const thumbRatio = dist3(world[4], world[17]) / (dist3(world[5], world[17]) || 1e-6);
  const thumbCurl = clamp01((1.6 - thumbRatio) / 0.9);
  const tension = 0.8 * (curls.reduce((a, b) => a + b, 0) / curls.length) + 0.2 * thumbCurl;

  const dirs = FINGERS.map(([tip, mcp]) => sub3(world[tip], world[mcp]));
  let ang = 0;
  for (let i = 0; i < dirs.length - 1; i++) ang += angleBetween(dirs[i], dirs[i + 1]);
  const spread = clamp01(ang / (dirs.length - 1) / 0.4);
  // Extension = 1 − curl, ordered thumb, index, middle, ring, pinky.
  const fingers = [1 - thumbCurl, ...curls.map((c) => 1 - c)];
  return { tension: clamp01(tension), spread, fingers };
}

/**
 * TWO-HAND SYMMETRY. ASL has many symmetric two-handed signs (both hands move
 * as mirror images across the body midline). Mirror the right hand across x=0
 * and compare to the left hand:
 *   posSym = exp(−|L − mirror(R)| / 0.6)                     (position match)
 *   velSym = (1 + cos∠(vL, mirror(vR))) / 2                  (direction match)
 *            weighted by min(|vL|,|vR|)/max(|vL|,|vR|)        (speed match)
 * While hands are nearly still, direction is noise, so we lean on position.
 */
export function symmetry(L: HandFeatures | null, R: HandFeatures | null): number {
  if (!L || !R) return 0;
  const dx = L.palm.x + R.palm.x; // L.x − (−R.x)
  const dy = L.palm.y - R.palm.y;
  const posSym = Math.exp(-Math.hypot(dx, dy) / 0.6);

  const vR = { x: -R.velocity.x, y: R.velocity.y };
  const sL = Math.hypot(L.velocity.x, L.velocity.y);
  const sR = Math.hypot(vR.x, vR.y);
  const moving = clamp01(Math.min(sL, sR) / 0.6); // 0 when still
  if (moving < 0.05) return posSym;
  const cos = (L.velocity.x * vR.x + L.velocity.y * vR.y) / (sL * sR || 1);
  const velSym = ((1 + cos) / 2) * (Math.min(sL, sR) / (Math.max(sL, sR) || 1));
  return (1 - moving) * posSym + moving * (0.4 * posSym + 0.6 * velSym);
}

// --- Stateful extractor ------------------------------------------------------

interface HandState {
  landmarkFilter: OneEuroVectorFilter; // 21 × xyz in image space
  velFilter: OneEuroVectorFilter;
  accFilter: OneEuroFilter;
  shapeFilter: OneEuroVectorFilter;
  fingerFilter: OneEuroVectorFilter;
  prevTipRel: Vec3[] | null;
  wiggle: number;
  lastSeen: number;
  prevPalm: Vec3 | null;
  prevVel: Vec2 | null;
  prevT: number;
}

const newHandState = (): HandState => ({
  landmarkFilter: new OneEuroVectorFilter(63, FILTERS.landmark),
  velFilter: new OneEuroVectorFilter(2, FILTERS.velocity),
  accFilter: new OneEuroFilter(FILTERS.velocity),
  shapeFilter: new OneEuroVectorFilter(2, FILTERS.face),
  fingerFilter: new OneEuroVectorFilter(5, FILTERS.face),
  prevTipRel: null,
  wiggle: 0,
  lastSeen: -Infinity,
  prevPalm: null,
  prevVel: null,
  prevT: 0,
});

export class FeatureExtractor {
  private hands: Record<HandSide, HandState> = { left: newHandState(), right: newHandState() };
  private shoulderFilter = new OneEuroVectorFilter(6, FILTERS.torso);
  private faceFilter = new OneEuroVectorFilter(6, FILTERS.face);
  private torso: TorsoFrame | null = null;
  private torsoSeen = -Infinity;
  private face: FaceFeatures = { present: false, browRaise: 0, browFurrow: 0, mouthOpen: 0, smile: 0, frown: 0, headTilt: 0, outline: [], mouth: null };
  private prevT = 0;

  update(raw: RawFrame, aspect: number): FrameFeatures {
    const t = raw.t;
    const dt = this.prevT ? Math.min((t - this.prevT) / 1000, 0.1) : 1 / 30;
    this.prevT = t;

    // 1. Torso frame from smoothed shoulders (hold the last one for 1 s if lost).
    if (raw.pose && raw.pose[POSE.lShoulder].visibility > 0.4 && raw.pose[POSE.rShoulder].visibility > 0.4) {
      const l = raw.pose[POSE.lShoulder];
      const r = raw.pose[POSE.rShoulder];
      const f = this.shoulderFilter.filter([l.x, l.y, l.z, r.x, r.y, r.z], t);
      const frame = torsoFromShoulders({ x: f[0], y: f[1], z: f[2] }, { x: f[3], y: f[4], z: f[5] }, aspect);
      if (frame) {
        this.torso = frame;
        this.torsoSeen = t;
      }
    } else if (t - this.torsoSeen > 1000) {
      this.torso = null;
      this.shoulderFilter.reset();
    }
    const torso = this.torso ?? defaultTorso(aspect);

    // 2. Decide which detected hand is the signer's left / right.
    const assigned = this.assignHands(raw);

    // 3. Per-hand features.
    const out: Record<HandSide, HandFeatures | null> = { left: null, right: null };
    for (const side of ['left', 'right'] as const) {
      const st = this.hands[side];
      const det = assigned[side];
      if (!det) {
        if (t - st.lastSeen > TRACKING.handLostResetMs) this.resetHand(side);
        continue;
      }
      out[side] = this.handFeatures(side, det, torso, aspect, t);
    }

    // 4. Face / non-manual markers.
    this.updateFace(raw, aspect, t, torso);

    const speed = (out.left?.speed ?? 0) + (out.right?.speed ?? 0);
    return {
      t,
      dt,
      torso,
      pose: raw.pose ?? [],
      left: out.left,
      right: out.right,
      symmetry: symmetry(out.left, out.right),
      energy: clamp01(speed / KINEMATICS.speedForFullEnergy),
      face: this.face,
      aspect,
    };
  }

  /**
   * Hand identity: prefer the nearest POSE wrist (body-based, robust). Fallback:
   * MediaPipe's handedness label, which assumes a MIRRORED image; we feed the raw
   * unmirrored camera frame, so its "Left" is the signer's right hand.
   */
  private assignHands(raw: RawFrame): Record<HandSide, RawFrame['hands'][number] | null> {
    const res: Record<HandSide, RawFrame['hands'][number] | null> = { left: null, right: null };
    const hands = raw.hands;
    if (hands.length === 0) return res;
    const pose = raw.pose;
    const wristsOk = pose && pose[POSE.lWrist].visibility > 0.3 && pose[POSE.rWrist].visibility > 0.3;

    if (wristsOk && pose) {
      const lw = pose[POSE.lWrist];
      const rw = pose[POSE.rWrist];
      const d = (h: RawFrame['hands'][number], w: Vec3) => Math.hypot(h.landmarks[0].x - w.x, h.landmarks[0].y - w.y);
      if (hands.length === 1) {
        res[d(hands[0], lw) < d(hands[0], rw) ? 'left' : 'right'] = hands[0];
      } else {
        const straight = d(hands[0], lw) + d(hands[1], rw);
        const swapped = d(hands[0], rw) + d(hands[1], lw);
        res.left = straight <= swapped ? hands[0] : hands[1];
        res.right = straight <= swapped ? hands[1] : hands[0];
      }
      return res;
    }
    for (const h of hands) {
      const side: HandSide = h.label === 'Left' ? 'right' : 'left';
      if (!res[side]) res[side] = h;
      else res[side === 'left' ? 'right' : 'left'] ??= h;
    }
    return res;
  }

  private resetHand(side: HandSide) {
    const st = this.hands[side];
    st.landmarkFilter.reset();
    st.velFilter.reset();
    st.accFilter.reset();
    st.shapeFilter.reset();
    st.fingerFilter.reset();
    st.prevTipRel = null;
    st.wiggle = 0;
    st.prevPalm = null;
    st.prevVel = null;
  }

  private handFeatures(
    side: HandSide,
    det: RawFrame['hands'][number],
    torso: TorsoFrame,
    aspect: number,
    t: number,
  ): HandFeatures {
    const st = this.hands[side];
    st.lastSeen = t;

    // Smooth all 21 landmarks in image space.
    const flat = det.landmarks.flatMap((p) => [p.x, p.y, p.z]);
    const f = st.landmarkFilter.filter(flat, t);
    const image: Vec3[] = [];
    for (let i = 0; i < 21; i++) image.push({ x: f[i * 3], y: f[i * 3 + 1], z: f[i * 3 + 2] });

    // Note: hand-landmark z is relative to the wrist (not the body), so palm.z is a
    // relative depth cue only; x and y carry the reliable location information.
    const palmImg = mean3(PALM_IDS.map((i) => image[i]));
    const palm = toSigningSpace(palmImg, torso, aspect);
    const tips = TIP_IDS.map((i) => toSigningSpace(image[i], torso, aspect));

    // Velocity: finite difference of palm position, then One-Euro smoothed.
    let velocity: Vec2 = { x: 0, y: 0 };
    let acceleration = 0;
    if (st.prevPalm) {
      const dt = Math.max((t - st.prevT) / 1000, 1e-3);
      const v = st.velFilter.filter([(palm.x - st.prevPalm.x) / dt, (palm.y - st.prevPalm.y) / dt], t);
      velocity = { x: v[0], y: v[1] };
      if (st.prevVel) {
        const a = Math.hypot(velocity.x - st.prevVel.x, velocity.y - st.prevVel.y) / dt;
        acceleration = st.accFilter.filter(a, t);
      }
    }
    // Handshape from world landmarks (metres). Fallback: aspect-corrected image space.
    const world: Vec3[] = det.worldLandmarks.length === 21 ? det.worldLandmarks : image.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z }));
    const shape = handShape(world);
    const [tension, spread] = st.shapeFilter.filter([shape.tension, shape.spread], t);
    const fingers = st.fingerFilter.filter(shape.fingers, t).map(clamp01);

    // WIGGLE: mean speed (m/s) of the four fingertips relative to the wrist,
    // exponentially smoothed (τ = 0.25 s), then mapped 0.06..0.36 m/s -> 0..1.
    const tipRel = [8, 12, 16, 20].map((i) => sub3(world[i], world[0]));
    if (st.prevTipRel) {
      const dt = Math.max((t - st.prevT) / 1000, 1e-3);
      const raw = tipRel.reduce((acc, p, i) => acc + dist3(p, st.prevTipRel![i]), 0) / tipRel.length / dt;
      st.wiggle += (Math.min(raw, 2) - st.wiggle) * (1 - Math.exp(-dt / 0.25));
    }
    st.prevTipRel = tipRel;

    st.prevPalm = palm;
    st.prevVel = velocity;
    st.prevT = t;

    return {
      side,
      image,
      palm,
      tips,
      zone: classifyZone(palm),
      velocity,
      speed: Math.hypot(velocity.x, velocity.y),
      acceleration,
      tension: clamp01(tension),
      spread: clamp01(spread),
      fingers,
      wiggle: clamp01((st.wiggle - 0.06) / 0.3),
    };
  }

  /**
   * NON-MANUAL MARKERS from face blendshapes (each 0..1):
   *   browRaise  = max(browInnerUp, mean(browOuterUpLeft, browOuterUpRight))
   *   browFurrow = mean(browDownLeft, browDownRight)
   *   mouthOpen  = jawOpen
   *   smile      = mean(mouthSmileLeft, mouthSmileRight)
   *   frown      = mean(mouthFrownLeft, mouthFrownRight)
   *   headTilt   = −atan2(Δy, Δx) of the outer-eye-corner line (aspect-corrected),
   *                so + means tilted toward the signer's right shoulder.
   */
  private updateFace(raw: RawFrame, aspect: number, t: number, torso: TorsoFrame) {
    if (raw.face === undefined) return; // face model skipped this frame: hold values
    if (raw.face === null) {
      // No face: relax toward neutral.
      const f = this.faceFilter.filter([0, 0, 0, 0, 0, 0], t);
      this.face = { present: false, browRaise: f[0], browFurrow: f[1], mouthOpen: f[2], headTilt: f[3], smile: f[4], frown: f[5], outline: [], mouth: null };
      return;
    }
    const b = raw.face.blendshapes;
    const g = (k: string) => b.get(k) ?? 0;
    const raise = Math.max(g('browInnerUp'), (g('browOuterUpLeft') + g('browOuterUpRight')) / 2);
    const furrow = (g('browDownLeft') + g('browDownRight')) / 2;
    const mouth = g('jawOpen');
    const smile = (g('mouthSmileLeft') + g('mouthSmileRight')) / 2;
    const frown = (g('mouthFrownLeft') + g('mouthFrownRight')) / 2;
    const lm = raw.face.landmarks;
    const er = lm[FACE_EYE_R];
    const el = lm[FACE_EYE_L];
    const tilt = -Math.atan2(el.y - er.y, (el.x - er.x) * aspect);

    const f = this.faceFilter.filter([raise, furrow, mouth, tilt, smile, frown], t);
    this.face = {
      present: true,
      browRaise: clamp01(f[0]),
      browFurrow: clamp01(f[1]),
      mouthOpen: clamp01(f[2]),
      smile: clamp01(f[4]),
      frown: clamp01(f[5]),
      headTilt: f[3],
      outline: lm.map((p) => ({ x: p.x, y: p.y })),
      // Mouth centre = midpoint of inner lips (mesh 13 upper, 14 lower), in signing space.
      mouth: toSigningSpace(
        { x: (lm[13].x + lm[14].x) / 2, y: (lm[13].y + lm[14].y) / 2, z: (lm[13].z + lm[14].z) / 2 },
        torso,
        aspect,
      ),
    };
  }
}
