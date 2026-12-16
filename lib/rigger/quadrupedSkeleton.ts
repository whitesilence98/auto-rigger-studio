/**
 * lib/rigger/quadrupedSkeleton.ts
 *
 * Generic quadruped (dog/cat/horse-shape) skeleton definition — parallel to
 * `vrmSkeleton.ts` but for a four-legged topology. Reuses the same
 * `RigBoneDef`-shaped build/lookup pattern so downstream consumers
 * (weight transfer, heat diffusion, GLB/FBX export) need zero changes —
 * they only ever walk `BuiltSkeleton.bones` generically.
 */

import * as THREE from 'three';

// ── Bone name union ─────────────────────────────────────────────

export type QuadrupedBoneName =
  // Spine chain
  | 'hips'
  | 'spine1'
  | 'spine2'
  | 'chest'
  | 'neck'
  | 'head'
  // Tail
  | 'tailBase'
  | 'tailMid'
  | 'tailTip'
  // Front-left leg
  | 'leftFrontShoulder'
  | 'leftFrontUpperLeg'
  | 'leftFrontLowerLeg'
  | 'leftFrontPaw'
  // Front-right leg
  | 'rightFrontShoulder'
  | 'rightFrontUpperLeg'
  | 'rightFrontLowerLeg'
  | 'rightFrontPaw'
  // Back-left leg
  | 'leftBackUpperLeg'
  | 'leftBackLowerLeg'
  | 'leftBackPaw'
  // Back-right leg
  | 'rightBackUpperLeg'
  | 'rightBackLowerLeg'
  | 'rightBackPaw';

export type QuadrupedBoneRegion =
  | 'spine'
  | 'head'
  | 'tail'
  | 'leftFrontLeg'
  | 'rightFrontLeg'
  | 'leftBackLeg'
  | 'rightBackLeg';

export interface QuadrupedBoneDef {
  name: QuadrupedBoneName;
  required: boolean;
  parent: QuadrupedBoneName | null;
  /** T-pose-equivalent (standing, legs straight) local position in metres, normalised for a ~0.9 m body-length reference. */
  localPosition: readonly [x: number, y: number, z: number];
  region: QuadrupedBoneRegion;
}

// ── Bone definition table ───────────────────────────────────────
// Reference: ~0.9 m nose-to-tail-base body length, ~0.5 m shoulder height
// (roughly medium-dog proportions) — `templateFitter`-equivalent scales
// this to the actual placed landmarks, same as the humanoid 1.70 m reference.

const REF_LEG_LEN = 0.25; // upper+lower leg combined reference length
const REF_BODY_HALF = 0.45;

export const QUADRUPED_BONE_DEFS: readonly QuadrupedBoneDef[] = [
  { name: 'hips', required: true, parent: null, localPosition: [0, 0.5, -REF_BODY_HALF * 0.5], region: 'spine' },
  { name: 'spine1', required: true, parent: 'hips', localPosition: [0, 0, REF_BODY_HALF * 0.33], region: 'spine' },
  { name: 'spine2', required: true, parent: 'spine1', localPosition: [0, 0, REF_BODY_HALF * 0.33], region: 'spine' },
  { name: 'chest', required: true, parent: 'spine2', localPosition: [0, 0, REF_BODY_HALF * 0.34], region: 'spine' },
  { name: 'neck', required: true, parent: 'chest', localPosition: [0, 0.05, 0.18], region: 'spine' },
  { name: 'head', required: true, parent: 'neck', localPosition: [0, 0.02, 0.18], region: 'head' },

  { name: 'tailBase', required: true, parent: 'hips', localPosition: [0, 0.02, -0.08], region: 'tail' },
  { name: 'tailMid', required: false, parent: 'tailBase', localPosition: [0, -0.02, -0.16], region: 'tail' },
  { name: 'tailTip', required: false, parent: 'tailMid', localPosition: [0, -0.04, -0.16], region: 'tail' },

  { name: 'leftFrontShoulder', required: false, parent: 'chest', localPosition: [0.12, -0.02, 0.05], region: 'leftFrontLeg' },
  { name: 'leftFrontUpperLeg', required: true, parent: 'leftFrontShoulder', localPosition: [0.02, -REF_LEG_LEN * 0.5, 0], region: 'leftFrontLeg' },
  { name: 'leftFrontLowerLeg', required: true, parent: 'leftFrontUpperLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0], region: 'leftFrontLeg' },
  { name: 'leftFrontPaw', required: true, parent: 'leftFrontLowerLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0.03], region: 'leftFrontLeg' },

  { name: 'rightFrontShoulder', required: false, parent: 'chest', localPosition: [-0.12, -0.02, 0.05], region: 'rightFrontLeg' },
  { name: 'rightFrontUpperLeg', required: true, parent: 'rightFrontShoulder', localPosition: [-0.02, -REF_LEG_LEN * 0.5, 0], region: 'rightFrontLeg' },
  { name: 'rightFrontLowerLeg', required: true, parent: 'rightFrontUpperLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0], region: 'rightFrontLeg' },
  { name: 'rightFrontPaw', required: true, parent: 'rightFrontLowerLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0.03], region: 'rightFrontLeg' },

  { name: 'leftBackUpperLeg', required: true, parent: 'hips', localPosition: [0.12, -REF_LEG_LEN * 0.5, -0.05], region: 'leftBackLeg' },
  { name: 'leftBackLowerLeg', required: true, parent: 'leftBackUpperLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0], region: 'leftBackLeg' },
  { name: 'leftBackPaw', required: true, parent: 'leftBackLowerLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0.03], region: 'leftBackLeg' },

  { name: 'rightBackUpperLeg', required: true, parent: 'hips', localPosition: [-0.12, -REF_LEG_LEN * 0.5, -0.05], region: 'rightBackLeg' },
  { name: 'rightBackLowerLeg', required: true, parent: 'rightBackUpperLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0], region: 'rightBackLeg' },
  { name: 'rightBackPaw', required: true, parent: 'rightBackLowerLeg', localPosition: [0, -REF_LEG_LEN * 0.49, 0.03], region: 'rightBackLeg' },
];

export const QUADRUPED_BONE_BY_NAME: Readonly<Record<QuadrupedBoneName, QuadrupedBoneDef>> =
  Object.fromEntries(QUADRUPED_BONE_DEFS.map((d) => [d.name, d])) as Record<QuadrupedBoneName, QuadrupedBoneDef>;

export function isQuadrupedBoneName(name: string): name is QuadrupedBoneName {
  return Object.prototype.hasOwnProperty.call(QUADRUPED_BONE_BY_NAME, name);
}

// ── Skeleton builder — mirrors vrmSkeleton.ts's buildTPoseSkeleton ──

export interface QuadrupedBuiltSkeleton {
  root: THREE.Bone;
  bones: THREE.Bone[];
  boneMap: Map<QuadrupedBoneName, THREE.Bone>;
  skeleton: THREE.Skeleton;
}

export interface QuadrupedSkeletonBuildOptions {
  scale?: number;
  /** When true, only required bones are created (no tail tip/mid, no shoulder blades). */
  requiredOnly?: boolean;
}

export function buildQuadrupedTPoseSkeleton(
  options: QuadrupedSkeletonBuildOptions = {},
): QuadrupedBuiltSkeleton {
  const scale = options.scale ?? 1.0;
  const defs = options.requiredOnly
    ? QUADRUPED_BONE_DEFS.filter((d) => d.required)
    : QUADRUPED_BONE_DEFS;

  const boneMap = new Map<QuadrupedBoneName, THREE.Bone>();
  const bones: THREE.Bone[] = [];

  for (const def of defs) {
    const bone = new THREE.Bone();
    bone.name = def.name;
    const [lx, ly, lz] = def.localPosition;
    bone.position.set(lx * scale, ly * scale, lz * scale);
    boneMap.set(def.name, bone);
    bones.push(bone);

    let parentName = def.parent;
    while (parentName !== null && !boneMap.has(parentName)) {
      parentName = QUADRUPED_BONE_BY_NAME[parentName]?.parent ?? null;
    }
    if (parentName !== null) {
      boneMap.get(parentName)!.add(bone);
    }
  }

  const root = boneMap.get('hips');
  if (!root) {
    throw new Error('[quadrupedSkeleton] buildQuadrupedTPoseSkeleton: hips bone not found.');
  }

  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  return { root, bones, boneMap, skeleton };
}
