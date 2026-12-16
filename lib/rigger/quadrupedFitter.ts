/**
 * lib/rigger/quadrupedFitter.ts
 *
 * Quadruped Skeleton Fitter — parallel to `templateFitter.ts`'s
 * `fitSkeletonToLandmarks`, but for the four-legged topology defined in
 * `quadrupedSkeleton.ts` / `quadrupedLandmarks.ts`.
 *
 * Returns the same generic `FitResult` shape used by the humanoid pipeline
 * (built skeleton + world positions + scale), so every downstream consumer
 * (weight transfer, heat diffusion, GLB/FBX export) works unchanged — they
 * only ever walk `FitResult.built.bones` generically, never by hardcoded
 * humanoid bone name.
 */

import * as THREE from 'three';
import {
  QUADRUPED_BONE_DEFS,
  buildQuadrupedTPoseSkeleton,
  type QuadrupedBoneName,
  type QuadrupedSkeletonBuildOptions,
} from '@/lib/rigger/quadrupedSkeleton';
import type { QuadrupedLandmarkMap } from '@/lib/rigger/quadrupedLandmarks';

// Reuse the same generic `FitResult`/`BuiltSkeleton` shape as the humanoid
// pipeline so downstream code (weightTransfer, heatDiffusion, export) needs
// no changes — it only cares about `built.bones`/`worldPositions`, never
// about which bone-name union produced them.
import type { FitResult } from '@/lib/rigger/templateFitter';
import type { RigBoneName } from '@/lib/rigger/vrmSkeleton';

export interface QuadrupedFitOptions {
  requiredOnly?: boolean;
  /** Clamp scale to a reasonable range [0.1 m, 3.0 m] body length. Default: true. */
  clampScale?: boolean;
}

function lerpVec3(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  return new THREE.Vector3().copy(a).lerp(b, t);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

interface QuadrupedGeometry {
  scale: number;
  bodyLength: number;
  hipCentre: THREE.Vector3;
  spineAxis: THREE.Vector3;    // unit vector from hips toward withers (forward along the back)
  upAxis: THREE.Vector3;       // unit vector pointing up
  leftAxis: THREE.Vector3;     // unit vector pointing to the animal's left
}

const REFERENCE_BODY_LENGTH_M = 0.9; // reference nose-to-tailBase length (medium-dog proportions)

function deriveQuadrupedGeometry(lm: QuadrupedLandmarkMap, clampScale: boolean): QuadrupedGeometry {
  const bodyLength = lm.nose.distanceTo(lm.tailBase);
  let scale = Math.max(1e-4, bodyLength) / REFERENCE_BODY_LENGTH_M;
  if (clampScale) scale = clamp(scale, 0.1 / REFERENCE_BODY_LENGTH_M, 3.0 / REFERENCE_BODY_LENGTH_M);

  const hipCentre = lm.tailBase.clone();

  // Spine axis: tailBase -> withers (forward along the back toward the head)
  const spineAxis = new THREE.Vector3().subVectors(lm.withers, lm.tailBase);
  if (spineAxis.lengthSq() > 1e-8) spineAxis.normalize();
  else spineAxis.set(0, 0, 1);

  // Up axis: average paw position -> withers, projected off the spine axis
  const avgFrontPaw = lerpVec3(lm.leftFrontPaw, lm.rightFrontPaw, 0.5);
  const rawUp = new THREE.Vector3().subVectors(lm.withers, avgFrontPaw);
  const upAxis = rawUp.sub(spineAxis.clone().multiplyScalar(rawUp.dot(spineAxis)));
  if (upAxis.lengthSq() > 1e-8) upAxis.normalize();
  else upAxis.set(0, 1, 0);

  // Left axis: perpendicular to spine+up, oriented so leftFrontPaw is on the +leftAxis side
  const forwardLike = spineAxis.clone().cross(upAxis);
  const leftAxis = forwardLike.lengthSq() > 1e-8 ? forwardLike.normalize() : new THREE.Vector3(1, 0, 0);
  const toLeftPaw = new THREE.Vector3().subVectors(lm.leftFrontPaw, avgFrontPaw);
  if (toLeftPaw.dot(leftAxis) < 0) leftAxis.multiplyScalar(-1);

  return { scale, bodyLength, hipCentre, spineAxis, upAxis, leftAxis };
}

function placeQuadrupedLegChain(
  upperAnchor: THREE.Vector3,
  elbowOrKneeLm: THREE.Vector3 | undefined,
  pawLm: THREE.Vector3,
  upperName: QuadrupedBoneName,
  lowerName: QuadrupedBoneName,
  pawName: QuadrupedBoneName,
  set: (name: QuadrupedBoneName, pos: THREE.Vector3) => void,
): void {
  const jointPos = elbowOrKneeLm ? elbowOrKneeLm.clone() : lerpVec3(upperAnchor, pawLm, 0.49);
  set(upperName, upperAnchor.clone());
  set(lowerName, jointPos);
  set(pawName, pawLm.clone());
}

function solveQuadrupedWorldPositions(
  lm: QuadrupedLandmarkMap,
  geo: QuadrupedGeometry,
  includedBones: Set<QuadrupedBoneName>,
): Map<QuadrupedBoneName, THREE.Vector3> {
  const wp = new Map<QuadrupedBoneName, THREE.Vector3>();
  const { hipCentre, spineAxis, scale } = geo;

  const set = (name: QuadrupedBoneName, pos: THREE.Vector3) => {
    if (includedBones.has(name)) wp.set(name, pos.clone());
  };

  // Spine chain: hips (tailBase) -> spine1 -> spine2 -> chest (withers) -> neck -> head
  set('hips', hipCentre);
  const hipToWithers = new THREE.Vector3().subVectors(lm.withers, hipCentre);
  set('spine1', hipCentre.clone().addScaledVector(hipToWithers, 0.33));
  set('spine2', hipCentre.clone().addScaledVector(hipToWithers, 0.66));
  set('chest', lm.withers.clone());

  const withersToNose = new THREE.Vector3().subVectors(lm.nose, lm.withers);
  set('neck', lm.withers.clone().addScaledVector(withersToNose, 0.45));
  set('head', lm.spineMid ? lerpVec3(lm.withers, lm.headTop, 0.85) : lm.headTop.clone());

  // Tail
  set('tailBase', lm.tailBase.clone());
  if (lm.tailTip) {
    set('tailMid', lerpVec3(lm.tailBase, lm.tailTip, 0.5));
    set('tailTip', lm.tailTip.clone());
  } else {
    const tailDir = spineAxis.clone().multiplyScalar(-1);
    set('tailMid', lm.tailBase.clone().addScaledVector(tailDir, 0.16 * scale));
  }

  // Front legs (shoulder anchor = withers offset to each side)
  placeQuadrupedLegChain(
    lm.withers, lm.leftFrontElbow, lm.leftFrontPaw,
    'leftFrontUpperLeg', 'leftFrontLowerLeg', 'leftFrontPaw', set,
  );
  placeQuadrupedLegChain(
    lm.withers, lm.rightFrontElbow, lm.rightFrontPaw,
    'rightFrontUpperLeg', 'rightFrontLowerLeg', 'rightFrontPaw', set,
  );

  // Back legs (hip anchor = hipCentre, i.e. tailBase)
  placeQuadrupedLegChain(
    hipCentre, lm.leftBackKnee, lm.leftBackPaw,
    'leftBackUpperLeg', 'leftBackLowerLeg', 'leftBackPaw', set,
  );
  placeQuadrupedLegChain(
    hipCentre, lm.rightBackKnee, lm.rightBackPaw,
    'rightBackUpperLeg', 'rightBackLowerLeg', 'rightBackPaw', set,
  );

  return wp;
}

function applyQuadrupedWorldPositionsToBones(
  built: ReturnType<typeof buildQuadrupedTPoseSkeleton>,
  worldPositions: Map<QuadrupedBoneName, THREE.Vector3>,
  scale: number,
): void {
  for (const def of QUADRUPED_BONE_DEFS) {
    const bone = built.boneMap.get(def.name);
    if (!bone) continue;

    const worldPos = worldPositions.get(def.name);
    if (!worldPos) {
      const [lx, ly, lz] = def.localPosition;
      bone.position.set(lx * scale, ly * scale, lz * scale);
      continue;
    }

    const actualParent = bone.parent && (bone.parent as THREE.Bone).isBone
      ? (bone.parent.name as QuadrupedBoneName)
      : null;

    if (actualParent === null) {
      bone.position.copy(worldPos);
    } else {
      const parentWorldPos = worldPositions.get(actualParent);
      if (parentWorldPos) {
        bone.position.subVectors(worldPos, parentWorldPos);
      } else {
        const [lx, ly, lz] = def.localPosition;
        bone.position.set(lx * scale, ly * scale, lz * scale);
      }
    }
  }
}

/**
 * Fits a quadruped skeleton to a set of anatomical landmarks (8 core required
 * + optional elbow/knee/tail-tip/spine-mid markers).
 *
 * Returns the same `FitResult` shape as `fitSkeletonToLandmarks` (humanoid) so
 * every downstream pipeline stage (weight transfer, heat diffusion, GLB/FBX
 * export) works with zero changes — `RigBoneName` there is a loose string
 * union and `worldPositions`/`built.bones` are walked generically, never by
 * a hardcoded humanoid bone name.
 */
export function fitQuadrupedSkeletonToLandmarks(
  landmarks: QuadrupedLandmarkMap,
  options: QuadrupedFitOptions = {},
): FitResult {
  const clampScale = options.clampScale ?? true;
  const requiredOnly = options.requiredOnly ?? false;

  const geo = deriveQuadrupedGeometry(landmarks, clampScale);

  const buildOpts: QuadrupedSkeletonBuildOptions = { scale: geo.scale, requiredOnly };
  const built = buildQuadrupedTPoseSkeleton(buildOpts);

  const includedBones = new Set<QuadrupedBoneName>(built.boneMap.keys());
  const worldPositions = solveQuadrupedWorldPositions(landmarks, geo, includedBones);

  applyQuadrupedWorldPositionsToBones(built, worldPositions, geo.scale);
  built.root.updateMatrixWorld(true);

  for (const [name, bone] of built.boneMap) {
    if (!worldPositions.has(name)) {
      worldPositions.set(name, bone.getWorldPosition(new THREE.Vector3()));
    }
  }

  // Shoulder/hip "width" equivalents for downstream bilateral-mask heuristics —
  // front-paw spread and back-paw spread respectively. Geodesic Voxel weight
  // transfer (the only method allowed for quadruped, per plan) doesn't use
  // these at all; they're populated only so `FitResult`'s shape stays intact
  // for any caller that reads them defensively.
  const shoulderWidth = landmarks.leftFrontPaw.distanceTo(landmarks.rightFrontPaw);
  const hipWidth = landmarks.leftBackPaw.distanceTo(landmarks.rightBackPaw);

  return {
    built: built as unknown as FitResult['built'],
    characterHeight: geo.bodyLength,
    scale: geo.scale,
    worldPositions: worldPositions as unknown as Map<RigBoneName, THREE.Vector3>,
    shoulderWidth,
    hipWidth,
  };
}
