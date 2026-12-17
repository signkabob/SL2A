/**
 * Thin wrapper around three MediaPipe Tasks (hands, pose, face). It only loads
 * models and runs inference; it does NOT interpret anything. Interpretation
 * lives in features.ts so the two can be tuned/swapped independently.
 *
 * Why three tasks instead of HolisticLandmarker? Separate tasks let us run the
 * expensive face model at a lower rate (TRACKING.faceEveryNFrames) and pick a
 * lighter pose model, which keeps the paint loop near 30–60 FPS on laptops.
 */

import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
  type Category,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import { MODEL_URLS, TRACKING, WASM_BASE } from '../config';

/** Raw (unsmoothed) per-frame output in normalised image coordinates. */
export interface RawFrame {
  t: number;
  hands: { landmarks: NormalizedLandmark[]; worldLandmarks: { x: number; y: number; z: number }[]; label: string }[];
  pose: NormalizedLandmark[] | null;
  /** null when the face model did not run this frame (rate-limited). */
  face: { landmarks: NormalizedLandmark[]; blendshapes: Map<string, number> } | null | undefined;
}

export type Delegate = 'GPU' | 'CPU';

export class LandmarkTracker {
  private hand!: HandLandmarker;
  private pose!: PoseLandmarker;
  private face!: FaceLandmarker;
  private frameCount = 0;
  private lastTs = -1;
  public delegate: Delegate = 'GPU';

  /** Load the WASM runtime + the three models. Tries GPU first, then CPU. */
  async init(onProgress?: (msg: string) => void): Promise<void> {
    onProgress?.('Loading vision runtime…');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);

    for (const delegate of ['GPU', 'CPU'] as const) {
      try {
        onProgress?.(`Loading hand, pose & face models (${delegate})…`);
        [this.hand, this.pose, this.face] = await Promise.all([
          HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URLS.hand, delegate },
            runningMode: 'VIDEO',
            numHands: TRACKING.numHands,
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          }),
          PoseLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URLS.pose, delegate },
            runningMode: 'VIDEO',
            numPoses: 1,
          }),
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URLS.face, delegate },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
          }),
        ]);
        this.delegate = delegate;
        return;
      } catch (err) {
        console.warn(`[tracker] ${delegate} delegate failed`, err);
        if (delegate === 'CPU') throw err;
      }
    }
  }

  /** Run inference on the current video frame. Returns null if the frame is not new. */
  detect(video: HTMLVideoElement, nowMs: number): RawFrame | null {
    if (video.readyState < 2) return null;
    // MediaPipe VIDEO mode requires strictly increasing timestamps.
    const ts = Math.max(Math.round(nowMs), this.lastTs + 1);
    this.lastTs = ts;
    this.frameCount++;

    const h = this.hand.detectForVideo(video, ts);
    const p = this.pose.detectForVideo(video, ts);

    let face: RawFrame['face'];
    if (this.frameCount % TRACKING.faceEveryNFrames === 0) {
      const f = this.face.detectForVideo(video, ts);
      if (f.faceLandmarks.length > 0) {
        const blend = new Map<string, number>();
        f.faceBlendshapes[0]?.categories.forEach((c: Category) => blend.set(c.categoryName, c.score));
        face = { landmarks: f.faceLandmarks[0], blendshapes: blend };
      } else {
        face = null;
      }
    }

    return {
      t: nowMs,
      hands: h.landmarks.map((lm, i) => ({
        landmarks: lm,
        worldLandmarks: h.worldLandmarks[i] ?? [],
        label: h.handednesses[i]?.[0]?.categoryName ?? '',
      })),
      pose: p.landmarks[0] ?? null,
      face,
    };
  }

  close(): void {
    this.hand?.close();
    this.pose?.close();
    this.face?.close();
  }
}
