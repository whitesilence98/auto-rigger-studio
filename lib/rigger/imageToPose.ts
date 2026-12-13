import * as THREE from 'three';

export interface Landmark2D {
  x: number;
  y: number;
  visibility?: number;
}

export interface Landmark3D {
  x: number;
  y: number;
  z: number;
}

export interface PoseSolveOptions {
  /** Flip left/right (useful for mirror selfies or back views). */
  mirrorX: boolean;
  /** true = use MediaPipe 3D worldLandmarks Z; false = flat 2D front plane (Z = 0). */
  useDepth: boolean;
  /** Photo/video shows the subject's back (facing away from camera): flips depth sense + turns hips 180°. */
  backView?: boolean;
  /** Temporal quaternion smoothing for video mode. */
  smooth?: boolean;
}

export interface VideoPoseFrame {
  landmarks2d: Landmark2D[];
  worldLandmarks: Landmark3D[];
}

export interface ExtractedVrmPose {
  /** Normalized 2D image landmarks [0..1] for OpenPose-style overlay rendering. */
  landmarks2d: Landmark2D[];
  /** Raw MediaPipe 3D world landmarks (meters, hip-centered) for instant re-solving. */
  worldLandmarks: Landmark3D[];
  /** Object URL for the uploaded photo preview (revoke when replaced/cleared). */
  previewUrl: string;
  /** Natural image aspect ratio (width / height). */
  aspectRatio: number;
  /** Source file name for display. */
  sourceName: string;
}

// MediaPipe Pose 33-landmark indices
export const MP = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

const WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let visionFilesetPromise: Promise<any> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let imageLandmarkerPromise: Promise<any> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let videoLandmarkerPromise: Promise<any> | null = null;
let lastVideoTimestampMs = -1;

/** Shared MediaPipe Tasks Vision WASM resolver reused by Pose & Face landmarkers. */
export async function getVisionFileset() {
  if (visionFilesetPromise) return visionFilesetPromise;
  visionFilesetPromise = (async () => {
    const { FilesetResolver } = await import('@mediapipe/tasks-vision');
    return FilesetResolver.forVisionTasks(WASM_CDN);
  })().catch((err) => {
    visionFilesetPromise = null;
    throw err;
  });
  return visionFilesetPromise;
}

async function getImagePoseLandmarker() {
  if (imageLandmarkerPromise) return imageLandmarkerPromise;

  imageLandmarkerPromise = (async () => {
    const [{ PoseLandmarker }, vision] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      getVisionFileset(),
    ]);
    return PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: 'GPU',
      },
      runningMode: 'IMAGE',
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
    });
  })().catch((err) => {
    imageLandmarkerPromise = null;
    throw err;
  });

  return imageLandmarkerPromise;
}

export async function getVideoPoseLandmarker() {
  if (videoLandmarkerPromise) return videoLandmarkerPromise;

  videoLandmarkerPromise = (async () => {
    const [{ PoseLandmarker }, vision] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      getVisionFileset(),
    ]);
    return PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  })().catch((err) => {
    videoLandmarkerPromise = null;
    throw err;
  });

  return videoLandmarkerPromise;
}

/**
 * Run MediaPipe Pose Landmarker (VIDEO mode) on the current frame of an HTMLVideoElement.
 * Enforces strictly increasing timestamps as required by MediaPipe.
 */
export async function detectPoseForVideoFrame(
  video: HTMLVideoElement,
  timestampMs: number
): Promise<VideoPoseFrame | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const landmarker = await getVideoPoseLandmarker();
  const safeTs =
    timestampMs > lastVideoTimestampMs ? timestampMs : lastVideoTimestampMs + 1;
  lastVideoTimestampMs = safeTs;

  const result = landmarker.detectForVideo(video, safeTs);
  const world = result?.worldLandmarks?.[0] as Landmark3D[] | undefined;
  const norm2d = result?.landmarks?.[0] as Landmark2D[] | undefined;
  if (!world || world.length < 29 || !norm2d || norm2d.length < 29) {
    return null;
  }

  return {
    landmarks2d: norm2d.map((p) => ({
      x: p.x,
      y: p.y,
      visibility: p.visibility,
    })),
    worldLandmarks: world.map((p) => ({ x: p.x, y: p.y, z: p.z })),
  };
}

export function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image file'));
    img.src = url;
  });
}

/**
 * Run MediaPipe Pose Landmarker on a user-uploaded image and extract
 * 2D overlay landmarks + 3D world landmarks for VRM posing.
 */
export async function extractPoseFromImage(
  file: File
): Promise<ExtractedVrmPose> {
  const previewUrl = URL.createObjectURL(file);
  try {
    const [landmarker, img] = await Promise.all([
      getImagePoseLandmarker(),
      loadImageFromUrl(previewUrl),
    ]);

    const result = landmarker.detect(img);
    const world = result?.worldLandmarks?.[0] as Landmark3D[] | undefined;
    const norm2d = result?.landmarks?.[0] as Landmark2D[] | undefined;

    if (!world || world.length < 29 || !norm2d || norm2d.length < 29) {
      URL.revokeObjectURL(previewUrl);
      throw new Error('No human pose detected in this image.');
    }

    const aspectRatio =
      img.naturalWidth > 0 && img.naturalHeight > 0
        ? img.naturalWidth / img.naturalHeight
        : 1;

    return {
      landmarks2d: norm2d.map((p) => ({
        x: p.x,
        y: p.y,
        visibility: p.visibility,
      })),
      worldLandmarks: world.map((p) => ({ x: p.x, y: p.y, z: p.z })),
      previewUrl,
      aspectRatio,
      sourceName: file.name,
    };
  } catch (err) {
    URL.revokeObjectURL(previewUrl);
    throw err;
  }
}

function dirBetween(a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 | null {
  const d = new THREE.Vector3().subVectors(b, a);
  if (d.lengthSq() < 1e-6) return null;
  return d.normalize();
}

function computeBoneDirs(
  worldLandmarks: Landmark3D[],
  options: PoseSolveOptions
): Partial<Record<string, THREE.Vector3>> {
  const xSign = options.mirrorX ? -1 : 1;
  // Front-view camera: character's forward reach = -Z. Back view flips that relationship.
  const zScale = options.useDepth ? (options.backView ? 1 : -1) : 0;

  const pts = worldLandmarks.map(
    (lm) => new THREE.Vector3(lm.x * xSign, -lm.y, lm.z * zScale)
  );

  // When mirroring X, swap left/right anatomical indices so the character mirrors cleanly
  const L_SH = options.mirrorX ? MP.RIGHT_SHOULDER : MP.LEFT_SHOULDER;
  const R_SH = options.mirrorX ? MP.LEFT_SHOULDER : MP.RIGHT_SHOULDER;
  const L_EL = options.mirrorX ? MP.RIGHT_ELBOW : MP.LEFT_ELBOW;
  const R_EL = options.mirrorX ? MP.LEFT_ELBOW : MP.RIGHT_ELBOW;
  const L_WR = options.mirrorX ? MP.RIGHT_WRIST : MP.LEFT_WRIST;
  const R_WR = options.mirrorX ? MP.LEFT_WRIST : MP.RIGHT_WRIST;
  const L_IX = options.mirrorX ? MP.RIGHT_INDEX : MP.LEFT_INDEX;
  const R_IX = options.mirrorX ? MP.LEFT_INDEX : MP.RIGHT_INDEX;
  const L_HP = options.mirrorX ? MP.RIGHT_HIP : MP.LEFT_HIP;
  const R_HP = options.mirrorX ? MP.LEFT_HIP : MP.RIGHT_HIP;
  const L_KN = options.mirrorX ? MP.RIGHT_KNEE : MP.LEFT_KNEE;
  const R_KN = options.mirrorX ? MP.LEFT_KNEE : MP.RIGHT_KNEE;
  const L_AN = options.mirrorX ? MP.RIGHT_ANKLE : MP.LEFT_ANKLE;
  const R_AN = options.mirrorX ? MP.LEFT_ANKLE : MP.RIGHT_ANKLE;
  const L_FT = options.mirrorX ? MP.RIGHT_FOOT_INDEX : MP.LEFT_FOOT_INDEX;
  const R_FT = options.mirrorX ? MP.LEFT_FOOT_INDEX : MP.RIGHT_FOOT_INDEX;

  const midHip = new THREE.Vector3()
    .addVectors(pts[L_HP], pts[R_HP])
    .multiplyScalar(0.5);
  const midShoulder = new THREE.Vector3()
    .addVectors(pts[L_SH], pts[R_SH])
    .multiplyScalar(0.5);
  const midEar = new THREE.Vector3()
    .addVectors(pts[MP.LEFT_EAR], pts[MP.RIGHT_EAR])
    .multiplyScalar(0.5);

  const boneDirs: Partial<Record<string, THREE.Vector3>> = {};
  const setDir = (bone: string, a: THREE.Vector3, b: THREE.Vector3) => {
    const d = dirBetween(a, b);
    if (d) boneDirs[bone] = d;
  };

  // Torso & head
  setDir('spine', midHip, midShoulder);
  setDir('neck', midShoulder, midEar);
  setDir('head', midEar, pts[MP.NOSE]);

  // Arms
  setDir('leftUpperArm', pts[L_SH], pts[L_EL]);
  setDir('leftLowerArm', pts[L_EL], pts[L_WR]);
  setDir('leftHand', pts[L_WR], pts[L_IX]);

  setDir('rightUpperArm', pts[R_SH], pts[R_EL]);
  setDir('rightLowerArm', pts[R_EL], pts[R_WR]);
  setDir('rightHand', pts[R_WR], pts[R_IX]);

  // Legs
  setDir('leftUpperLeg', pts[L_HP], pts[L_KN]);
  setDir('leftLowerLeg', pts[L_KN], pts[L_AN]);
  setDir('leftFoot', pts[L_AN], pts[L_FT]);

  setDir('rightUpperLeg', pts[R_HP], pts[R_KN]);
  setDir('rightLowerLeg', pts[R_KN], pts[R_AN]);
  setDir('rightFoot', pts[R_AN], pts[R_FT]);

  return boneDirs;
}

/** Parent-before-child solve order and each bone's representative child bone. */
const SOLVE_CHAINS: ReadonlyArray<[bone: string, child: string]> = [
  ['spine', 'neck'],
  ['neck', 'head'],
  ['leftUpperArm', 'leftLowerArm'],
  ['leftLowerArm', 'leftHand'],
  ['rightUpperArm', 'rightLowerArm'],
  ['rightLowerArm', 'rightHand'],
  ['leftUpperLeg', 'leftLowerLeg'],
  ['leftLowerLeg', 'leftFoot'],
  ['rightUpperLeg', 'rightLowerLeg'],
  ['rightLowerLeg', 'rightFoot'],
];

const _bonePos = new THREE.Vector3();
const _childPos = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _deltaWorld = new THREE.Quaternion();
const _curWorldQ = new THREE.Quaternion();
const _parentWorldQ = new THREE.Quaternion();
const _newWorldQ = new THREE.Quaternion();
const _targetLocalQ = new THREE.Quaternion();
const _prevQuats = new Map<string, THREE.Quaternion>();
const _backYawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const _footL = new THREE.Vector3();
const _footR = new THREE.Vector3();

/** Translate the root (hips) so the lowest foot/toe touches y = 0, undoing MediaPipe depth-driven lean/float. */
function groundToFloor(boneMap: Map<string, THREE.Bone>): void {
  const hips = boneMap.get('hips');
  const leftFoot = boneMap.get('leftToes') ?? boneMap.get('leftFoot');
  const rightFoot = boneMap.get('rightToes') ?? boneMap.get('rightFoot');
  if (!hips || !leftFoot || !rightFoot) return;
  const restY = (hips as unknown as { _restY?: number })._restY ?? hips.position.y;
  hips.position.y = restY;
  hips.updateMatrixWorld(true);
  leftFoot.getWorldPosition(_footL);
  rightFoot.getWorldPosition(_footR);
  hips.position.y -= Math.min(_footL.y, _footR.y);
  hips.updateMatrixWorld(true);
}

/**
 * Apply 3D world landmarks onto a rigged Three.js VRM skeleton.
 * When smoothAlpha < 1 (video mode), slerps each bone from its previous frame
 * quaternion toward the newly solved quaternion to reduce jitter.
 */
export function applyPoseFrame(
  boneMap: Map<string, THREE.Bone>,
  restQuats: Map<string, THREE.Quaternion>,
  worldLandmarks: Landmark3D[],
  options: PoseSolveOptions = { mirrorX: false, useDepth: true },
  smoothAlpha = 1
): void {
  const boneDirs = computeBoneDirs(worldLandmarks, options);

  // Snapshot previous frame quaternions before resetting to rest pose for solving
  if (smoothAlpha < 1) {
    for (const [name, bone] of boneMap) {
      let q = _prevQuats.get(name);
      if (!q) {
        q = new THREE.Quaternion();
        _prevQuats.set(name, q);
      }
      q.copy(bone.quaternion);
    }
  }

  // 1. Reset all bones to rest pose
  for (const [name, bone] of boneMap) {
    const rq = restQuats.get(name);
    if (rq) bone.quaternion.copy(rq);
  }

  const hips = boneMap.get('hips');
  if (hips) {
    if (options.backView) {
      hips.quaternion.premultiply(_backYawQ);
    }
    hips.updateMatrixWorld(true);
  }

  // 2. Solve each bone in parent -> child order
  for (const [boneName, childName] of SOLVE_CHAINS) {
    const targetDir = boneDirs[boneName];
    if (!targetDir) continue;

    const bone = boneMap.get(boneName);
    const child = boneMap.get(childName);
    if (!bone || !child) continue;

    bone.updateMatrixWorld(true);
    bone.getWorldPosition(_bonePos);
    child.getWorldPosition(_childPos);
    _curDir.subVectors(_childPos, _bonePos);
    if (_curDir.lengthSq() < 1e-6) continue;
    _curDir.normalize();

    _deltaWorld.setFromUnitVectors(_curDir, targetDir);
    bone.getWorldQuaternion(_curWorldQ);
    _newWorldQ.copy(_deltaWorld).multiply(_curWorldQ);

    if (bone.parent) {
      bone.parent.getWorldQuaternion(_parentWorldQ);
      _targetLocalQ.copy(_parentWorldQ.invert().multiply(_newWorldQ));
    } else {
      _targetLocalQ.copy(_newWorldQ);
    }

    if (smoothAlpha < 1) {
      const prevQ = _prevQuats.get(boneName);
      if (prevQ) {
        bone.quaternion.copy(prevQ).slerp(_targetLocalQ, smoothAlpha);
      } else {
        bone.quaternion.copy(_targetLocalQ);
      }
    } else {
      bone.quaternion.copy(_targetLocalQ);
    }

    bone.updateMatrixWorld(true);
  }

  groundToFloor(boneMap);
}

/**
 * Apply a static ExtractedVrmPose onto a rigged Three.js VRM skeleton.
 */
export function applyExtractedPose(
  boneMap: Map<string, THREE.Bone>,
  restQuats: Map<string, THREE.Quaternion>,
  pose: ExtractedVrmPose,
  options: PoseSolveOptions = { mirrorX: false, useDepth: true }
): void {
  applyPoseFrame(boneMap, restQuats, pose.worldLandmarks, options, 1);
}
