/**
 * lib/rigger/faceTracking.ts
 *
 * MediaPipe FaceLandmarker (VIDEO mode) integration:
 *   - Reuses the shared `getVisionFileset()` WASM resolver from `imageToPose.ts`.
 *   - Outputs 478 2D face landmarks, 4x4 facial transformation matrix, and
 *     EMA-smoothed 52 ARKit blendshapes.
 *   - Drives VRM `head` rotation immediately from the facial transformation matrix.
 *   - Safely no-ops on morph targets and optional eye/jaw bones until rigged.
 */

import * as THREE from 'three';
import {
  getVisionFileset,
  type Landmark2D,
  type PoseSolveOptions,
} from '@/lib/rigger/imageToPose';

export interface VideoFaceFrame {
  landmarks2d: Landmark2D[];
  /** 4x4 column-major facial transformation matrix from MediaPipe, if present. */
  transformMatrix: Float32Array | null;
  /** EMA-smoothed 52 ARKit blendshape scores in [0..1]. */
  blendshapes: Record<string, number>;
}

/** Standard MediaPipe 468-point contour loops for lightweight SVG video overlay. */
export const FACE_CONTOUR_LOOPS: ReadonlyArray<{
  id: string;
  closed: boolean;
  color: string;
  indices: readonly number[];
}> = [
  {
    id: 'oval',
    closed: true,
    color: '#38bdf8',
    indices: [
      10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
      378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
      162, 21, 54, 103, 67, 109,
    ],
  },
  {
    id: 'leftEye',
    closed: true,
    color: '#22d3ee',
    indices: [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
  },
  {
    id: 'rightEye',
    closed: true,
    color: '#22d3ee',
    indices: [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382],
  },
  {
    id: 'leftBrow',
    closed: false,
    color: '#a78bfa',
    indices: [70, 63, 105, 66, 107],
  },
  {
    id: 'rightBrow',
    closed: false,
    color: '#a78bfa',
    indices: [300, 293, 334, 296, 336],
  },
  {
    id: 'lipsOuter',
    closed: true,
    color: '#f472b6',
    indices: [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146],
  },
  {
    id: 'lipsInner',
    closed: true,
    color: '#fb7185',
    indices: [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
  },
];

const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let videoFaceLandmarkerPromise: Promise<any> | null = null;
let lastFaceTimestampMs = -1;
const smoothedBlendshapes: Record<string, number> = {};

export function resetFaceSmoothing(): void {
  for (const key of Object.keys(smoothedBlendshapes)) {
    delete smoothedBlendshapes[key];
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let imageFaceLandmarkerPromise: Promise<any> | null = null;

async function getImageFaceLandmarker() {
  if (imageFaceLandmarkerPromise) return imageFaceLandmarkerPromise;

  imageFaceLandmarkerPromise = (async () => {
    const [{ FaceLandmarker }, vision] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      getVisionFileset(),
    ]);
    return FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: FACE_MODEL_URL,
        delegate: 'GPU',
      },
      runningMode: 'IMAGE',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.4,
      minFacePresenceConfidence: 0.4,
    });
  })().catch((err) => {
    imageFaceLandmarkerPromise = null;
    throw err;
  });

  return imageFaceLandmarkerPromise;
}

/**
 * Run MediaPipe FaceLandmarker (IMAGE mode) on a single uploaded photo.
 * Single-shot — no EMA smoothing (nothing to smooth against).
 */
export async function detectFaceForImage(img: HTMLImageElement): Promise<VideoFaceFrame | null> {
  const landmarker = await getImageFaceLandmarker();
  const result = landmarker.detect(img);
  const norm2d = result?.faceLandmarks?.[0] as Landmark2D[] | undefined;
  if (!norm2d || norm2d.length < 468) return null;

  const rawMatrix = result?.facialTransformationMatrixes?.[0]?.data as
    | Float32Array
    | number[]
    | undefined;
  const transformMatrix =
    rawMatrix && rawMatrix.length === 16 ? new Float32Array(rawMatrix) : null;

  const categories = result?.faceBlendshapes?.[0]?.categories as
    | Array<{ categoryName: string; score: number }>
    | undefined;
  const blendshapes: Record<string, number> = {};
  if (categories) {
    for (const c of categories) blendshapes[c.categoryName] = c.score;
  }

  return {
    landmarks2d: norm2d.map((p) => ({ x: p.x, y: p.y })),
    transformMatrix,
    blendshapes,
  };
}

export async function getVideoFaceLandmarker() {
  if (videoFaceLandmarkerPromise) return videoFaceLandmarkerPromise;

  videoFaceLandmarkerPromise = (async () => {
    const [{ FaceLandmarker }, vision] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      getVisionFileset(),
    ]);
    return FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: FACE_MODEL_URL,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.4,
      minFacePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  })().catch((err) => {
    videoFaceLandmarkerPromise = null;
    throw err;
  });

  return videoFaceLandmarkerPromise;
}

/**
 * Run MediaPipe FaceLandmarker (VIDEO mode) on the current HTMLVideoElement frame.
 * Returns normalized 2D landmarks, 4x4 facial transform matrix, and EMA-smoothed
 * 52 ARKit blendshapes.
 */
export async function detectFaceForVideoFrame(
  video: HTMLVideoElement,
  timestampMs: number,
  emaAlpha = 0.35,
): Promise<VideoFaceFrame | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const landmarker = await getVideoFaceLandmarker();
  const safeTs =
    timestampMs > lastFaceTimestampMs ? timestampMs : lastFaceTimestampMs + 1;
  lastFaceTimestampMs = safeTs;

  const result = landmarker.detectForVideo(video, safeTs);
  const norm2d = result?.faceLandmarks?.[0] as Landmark2D[] | undefined;
  if (!norm2d || norm2d.length < 468) {
    return null;
  }

  const rawMatrix = result?.facialTransformationMatrixes?.[0]?.data as
    | Float32Array
    | number[]
    | undefined;
  const transformMatrix =
    rawMatrix && rawMatrix.length === 16 ? new Float32Array(rawMatrix) : null;

  const categories = result?.faceBlendshapes?.[0]?.categories as
    | Array<{ categoryName: string; score: number }>
    | undefined;

  const alpha = Math.max(0.05, Math.min(1, emaAlpha));
  if (categories) {
    for (const c of categories) {
      const prev = smoothedBlendshapes[c.categoryName];
      smoothedBlendshapes[c.categoryName] =
        prev === undefined ? c.score : prev + (c.score - prev) * alpha;
    }
  }

  return {
    landmarks2d: norm2d.map((p) => ({ x: p.x, y: p.y })),
    transformMatrix,
    blendshapes: { ...smoothedBlendshapes },
  };
}

// ── Reusable scratch math objects (zero per-frame GC) ────────────────────────
const _faceMat4 = new THREE.Matrix4();
const _faceRotQ = new THREE.Quaternion();
const _faceEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _headTargetWorldQ = new THREE.Quaternion();
const _parentWorldQ = new THREE.Quaternion();
const _targetLocalQ = new THREE.Quaternion();
const _prevHeadQ = new THREE.Quaternion();
let _hasPrevHeadQ = false;

const MAX_PITCH = THREE.MathUtils.degToRad(45);
const MAX_YAW   = THREE.MathUtils.degToRad(65);
const MAX_ROLL  = THREE.MathUtils.degToRad(35);

/**
 * Applies facial tracking to the VRM skeleton/mesh:
 *   1. Drives `head` bone rotation from the MediaPipe facial transformation matrix.
 *   2. Applies EMA-smoothed 52 ARKit blendshapes to matching morph targets if
 *      present (safely no-ops when unrigged / no morph targets).
 *   3. Safely no-ops on optional `jaw`, `leftEye`, `rightEye` bones until rigged.
 */
export function applyFaceFrame(
  boneMap: Map<string, THREE.Bone>,
  restQuats: Map<string, THREE.Quaternion>,
  skinnedMesh: THREE.SkinnedMesh | null,
  faceFrame: VideoFaceFrame,
  options: PoseSolveOptions = { mirrorX: false, useDepth: true },
  smoothAlpha = 0.35,
  blendshapeMapping?: Map<string, string>,
): void {
  // 1. VRM head rotation from facial transformation matrix
  const head = boneMap.get('head');
  if (head && faceFrame.transformMatrix && !options.backView) {
    _faceMat4.fromArray(faceFrame.transformMatrix);
    _faceRotQ.setFromRotationMatrix(_faceMat4);
    _faceEuler.setFromQuaternion(_faceRotQ, 'YXZ');

    // Convert MediaPipe camera-facing head angles to VRM +Z-forward / +Y-up.
    // Mirror flip negates yaw & roll to match mirrored body pose.
    const sign = options.mirrorX ? -1 : 1;
    const pitch = THREE.MathUtils.clamp(-_faceEuler.x, -MAX_PITCH, MAX_PITCH);
    const yaw   = THREE.MathUtils.clamp(_faceEuler.y * sign, -MAX_YAW, MAX_YAW);
    const roll  = THREE.MathUtils.clamp(-_faceEuler.z * sign, -MAX_ROLL, MAX_ROLL);

    _faceEuler.set(pitch, yaw, roll, 'YXZ');
    _headTargetWorldQ.setFromEuler(_faceEuler);

    const restHeadQ = restQuats.get('head');
    if (head.parent) {
      head.parent.updateMatrixWorld(true);
      head.parent.getWorldQuaternion(_parentWorldQ);
      _targetLocalQ.copy(_parentWorldQ).invert().multiply(_headTargetWorldQ);
    } else {
      _targetLocalQ.copy(_headTargetWorldQ);
    }
    if (restHeadQ) {
      _targetLocalQ.multiply(restHeadQ);
    }

    if (smoothAlpha < 1 && _hasPrevHeadQ) {
      head.quaternion.copy(_prevHeadQ).slerp(_targetLocalQ, smoothAlpha);
    } else {
      head.quaternion.copy(_targetLocalQ);
    }
    _prevHeadQ.copy(head.quaternion);
    _hasPrevHeadQ = true;
    head.updateMatrixWorld(true);
  }

  // 2. Apply EMA-smoothed 52 ARKit blendshapes to morph targets if present (safe no-op otherwise)
  if (
    skinnedMesh &&
    skinnedMesh.morphTargetDictionary &&
    skinnedMesh.morphTargetInfluences
  ) {
    const dict = skinnedMesh.morphTargetDictionary;
    const influences = skinnedMesh.morphTargetInfluences;
    for (const [name, score] of Object.entries(faceFrame.blendshapes)) {
      const modelKey = blendshapeMapping?.get(name) ?? name;
      const idx = dict[modelKey];
      if (idx !== undefined) {
        influences[idx] = score;
      }
    }
  }

  // 3. Optional eye/jaw bones: intentionally no-op until facial bones are rigged.
  // (boneMap.get('jaw'), boneMap.get('leftEye'), boneMap.get('rightEye'))
}
