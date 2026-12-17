/**
 * TORSO-RELATIVE SIGNING SPACE
 *
 * MediaPipe returns landmarks in normalised IMAGE coordinates: x and y in 0..1
 * across the frame. That is a bad basis for ASL: if the signer steps back, leans,
 * or sits off-centre, the same sign lands in a different place. ASL location is
 * defined relative to the BODY (forehead, chin, chest, neutral space in front of
 * the torso, the sides), so we re-express every hand point in a coordinate frame
 * attached to the signer's shoulders.
 *
 * ---------------------------------------------------------------------------
 * THE MATH
 *
 * 0. Make image space isotropic. Normalised x and y have different pixel scales
 *    (x is a fraction of width, y a fraction of height), so multiply x by the
 *    aspect ratio a = videoWidth / videoHeight:
 *                p' = (a · x,  y)
 *
 * 1. Shoulders. Pose landmark 11 = signer's LEFT shoulder (Ls), 12 = RIGHT (Rs).
 *                S  = (Ls + Rs) / 2                 shoulder midpoint
 *                W  = |Ls − Rs|                     shoulder width (scale unit)
 *
 * 2. Torso axes (2D, in image space where y points DOWN):
 *                r̂  = (Rs − Ls) / W                 points to the signer's right
 *                û  = perpendicular of r̂ pointing up the body.
 *    In the unmirrored camera image the signer's right is image-left, so r̂ ≈ (−1, 0),
 *    and "up" is −y. We get û by rotating r̂ by 90° so that it points up:
 *                û  = (−r̂.y, r̂.x)   then flip sign if û.y > 0 (must point toward −y).
 *    Because r̂ follows the actual shoulder line, a leaning/tilted body rotates the
 *    whole frame with it: signs stay anchored to the body, not to the camera.
 *
 * 3. Origin. Neutral signing space is in front of the chest, a little below the
 *    shoulder line:
 *                O  = S − û · (k · W)               k = originDropShoulderWidths (≈0.5)
 *
 * 4. Project any point P (aspect-corrected) into the frame and divide by W:
 *                d  = P − O
 *                x  = (d · r̂) / W                  + = signer's right
 *                y  = (d · û) / W                  + = up
 *                z  = (P.z − S.z) / W'              depth relative to the shoulders
 *    where W' is the shoulder width in MediaPipe's z units (z shares x's scale,
 *    i.e. image width, so W' = W / a). Negative z = toward the camera.
 *
 *    Result: x, y, z are measured in SHOULDER WIDTHS from the chest. A sign at
 *    the forehead lands near y ≈ +1.5 for any signer, at any camera distance.
 *
 * 5. Zones (thresholds in config.ts):  |x| > sideX -> side, y > highY -> high,
 *    y < lowY -> low, otherwise neutral.
 * ---------------------------------------------------------------------------
 */

import { SIGNING_SPACE } from '../config';
import type { SigningZone, TorsoFrame, Vec2, Vec3 } from './types';

/** A believable default torso (signer centred, shoulders ~28% of frame width). */
export function defaultTorso(aspect: number): TorsoFrame {
  const shoulderWidth = 0.28 * aspect;
  return {
    // Shoulder line assumed at 72% of frame height; origin dropped below it.
    origin: { x: 0.5 * aspect, y: 0.72 + SIGNING_SPACE.originDropShoulderWidths * shoulderWidth },
    right: { x: -1, y: 0 },
    up: { x: 0, y: -1 },
    shoulderWidth,
    depth: 0,
    measured: false,
  };
}

/**
 * Build the torso frame from (already smoothed) shoulder landmarks.
 * @param leftShoulder  pose landmark 11, normalised image coords
 * @param rightShoulder pose landmark 12
 * @param aspect        video width / height
 */
export function torsoFromShoulders(leftShoulder: Vec3, rightShoulder: Vec3, aspect: number): TorsoFrame | null {
  // Step 0: aspect-correct.
  const Ls = { x: leftShoulder.x * aspect, y: leftShoulder.y };
  const Rs = { x: rightShoulder.x * aspect, y: rightShoulder.y };

  // Step 1: midpoint and width.
  const S = { x: (Ls.x + Rs.x) / 2, y: (Ls.y + Rs.y) / 2 };
  const W = Math.hypot(Rs.x - Ls.x, Rs.y - Ls.y);
  if (W < 0.02) return null; // degenerate (side-on or failed detection)

  // Step 2: axes.
  const right = { x: (Rs.x - Ls.x) / W, y: (Rs.y - Ls.y) / W };
  let up = { x: -right.y, y: right.x };
  if (up.y > 0) up = { x: -up.x, y: -up.y }; // must point toward −y (up in the image)

  // Step 3: origin at the chest.
  const k = SIGNING_SPACE.originDropShoulderWidths;
  const origin = { x: S.x - up.x * k * W, y: S.y - up.y * k * W };

  return {
    origin,
    right,
    up,
    shoulderWidth: W,
    depth: (leftShoulder.z + rightShoulder.z) / 2,
    measured: true,
  };
}

/** Step 4: normalised image point -> signing-space point (shoulder-width units). */
export function toSigningSpace(p: Vec3, torso: TorsoFrame, aspect: number): Vec3 {
  const dx = p.x * aspect - torso.origin.x;
  const dy = p.y - torso.origin.y;
  const W = torso.shoulderWidth;
  return {
    x: (dx * torso.right.x + dy * torso.right.y) / W,
    y: (dx * torso.up.x + dy * torso.up.y) / W,
    z: (p.z - torso.depth) / (W / aspect),
  };
}

/** Inverse of toSigningSpace (ignores z): used to draw zone boxes in debug mode. */
export function fromSigningSpace(s: Vec2, torso: TorsoFrame, aspect: number): Vec2 {
  const W = torso.shoulderWidth;
  const ax = torso.origin.x + (torso.right.x * s.x + torso.up.x * s.y) * W;
  const ay = torso.origin.y + (torso.right.y * s.x + torso.up.y * s.y) * W;
  return { x: ax / aspect, y: ay };
}

/** Step 5: classify a signing-space point into a coarse zone. */
export function classifyZone(p: Vec2): SigningZone {
  if (p.x > SIGNING_SPACE.sideX) return 'side-right';
  if (p.x < -SIGNING_SPACE.sideX) return 'side-left';
  if (p.y > SIGNING_SPACE.highY) return 'high';
  if (p.y < SIGNING_SPACE.lowY) return 'low';
  return 'neutral';
}

/**
 * Signing space -> canvas pixels. Linear, so a sign made near the forehead
 * paints near the top of the canvas, a sign at the side paints at the side.
 * @param mirror true = selfie view (signer's right appears on screen right)
 */
export function signingSpaceToCanvas(p: Vec2, width: number, height: number, mirror: boolean): Vec2 {
  const sx = mirror ? p.x : -p.x;
  return {
    x: width * (0.5 + sx / (2 * SIGNING_SPACE.canvasRangeX)),
    y: height * (SIGNING_SPACE.canvasOriginY - p.y / (2 * SIGNING_SPACE.canvasRangeY)),
  };
}
