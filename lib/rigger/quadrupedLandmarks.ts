/**
 * lib/rigger/quadrupedLandmarks.ts
 *
 * Anatomical landmark set for the quadruped rig template — parallel to the
 * humanoid `RequiredLandmarkId`/`LandmarkMap` pattern in `vrmSkeleton.ts`,
 * but for a four-legged topology (nose/withers/tail/4 paws instead of
 * head/shoulders/hips/ankles).
 */

import * as THREE from 'three';

/** The 8 required landmarks needed to place the full quadruped skeleton. */
export type QuadrupedRequiredLandmarkId =
  | 'nose'            // Tip of snout — head direction reference
  | 'headTop'         // Top of skull
  | 'withers'         // Shoulder ridge — the main scale/spine-start reference (like neckBase for bipeds)
  | 'tailBase'        // Base of tail / top of hips
  | 'leftFrontPaw'
  | 'rightFrontPaw'
  | 'leftBackPaw'
  | 'rightBackPaw';

export const QUADRUPED_LIMB_LANDMARK_IDS = [
  'leftFrontElbow',
  'rightFrontElbow',
  'leftBackKnee',
  'rightBackKnee',
] as const;

export const QUADRUPED_DETAIL_LANDMARK_IDS = [
  'tailTip',
  'spineMid',
] as const;

export type QuadrupedLimbLandmarkId = (typeof QUADRUPED_LIMB_LANDMARK_IDS)[number];
export type QuadrupedDetailLandmarkId = (typeof QUADRUPED_DETAIL_LANDMARK_IDS)[number];
export type QuadrupedOptionalLandmarkId = QuadrupedLimbLandmarkId | QuadrupedDetailLandmarkId;

export type QuadrupedLandmarkId = QuadrupedRequiredLandmarkId | QuadrupedOptionalLandmarkId;

export type QuadrupedLandmarkMap = Record<QuadrupedRequiredLandmarkId, THREE.Vector3> &
  Partial<Record<QuadrupedOptionalLandmarkId, THREE.Vector3>>;

/** The canonical 8-marker required set and its placement order. */
export const QUADRUPED_LANDMARK_IDS: readonly QuadrupedRequiredLandmarkId[] = [
  'nose',
  'headTop',
  'withers',
  'tailBase',
  'leftFrontPaw',
  'rightFrontPaw',
  'leftBackPaw',
  'rightBackPaw',
];

/** Active landmark IDs for a placement preset: '8' (required only) or '14' (+ optional detail/limb markers). */
export function getActiveQuadrupedLandmarkIds(preset: '8' | '14'): readonly QuadrupedLandmarkId[] {
  if (preset === '8') return QUADRUPED_LANDMARK_IDS;
  return [...QUADRUPED_LANDMARK_IDS, ...QUADRUPED_LIMB_LANDMARK_IDS, ...QUADRUPED_DETAIL_LANDMARK_IDS];
}

/** Returns the next unplaced landmark ID in canonical order, or null if all are placed. */
export function nextUnplacedQuadrupedLandmark(
  activeIds: readonly QuadrupedLandmarkId[],
  landmarks: Partial<Record<QuadrupedLandmarkId, THREE.Vector3>>,
): QuadrupedLandmarkId | null {
  for (const id of activeIds) {
    if (!landmarks[id]) return id;
  }
  return null;
}

export function areAllRequiredQuadrupedLandmarksSet(
  landmarks: Partial<Record<QuadrupedLandmarkId, THREE.Vector3>>,
): boolean {
  return QUADRUPED_LANDMARK_IDS.every((id) => Boolean(landmarks[id]));
}

/** Per-landmark display metadata — parallel to `LANDMARK_META` in `LandmarkEditor.tsx`. */
export const QUADRUPED_LANDMARK_META: Record<QuadrupedLandmarkId, { label: string; emoji: string; color: string }> = {
  nose:            { label: 'Nose',          emoji: '🔵', color: '#E838F5' },
  headTop:         { label: 'Head Top',      emoji: '🔵', color: '#F0ABFC' },
  withers:         { label: 'Withers',       emoji: '🔵', color: '#D946EF' },
  tailBase:        { label: 'Tail Base',     emoji: '🔵', color: '#A855F7' },
  leftFrontPaw:    { label: 'L. Front Paw',  emoji: '🔵', color: '#F97316' },
  rightFrontPaw:   { label: 'R. Front Paw',  emoji: '🔵', color: '#3B82F6' },
  leftBackPaw:     { label: 'L. Back Paw',   emoji: '🔵', color: '#FB923C' },
  rightBackPaw:    { label: 'R. Back Paw',   emoji: '🔵', color: '#60A5FA' },
  leftFrontElbow:  { label: 'L. Front Elbow', emoji: '🔵', color: '#FBBF24' },
  rightFrontElbow: { label: 'R. Front Elbow', emoji: '🔵', color: '#38BDF8' },
  leftBackKnee:    { label: 'L. Back Knee',  emoji: '🔵', color: '#FACC15' },
  rightBackKnee:   { label: 'R. Back Knee',  emoji: '🔵', color: '#22D3EE' },
  tailTip:         { label: 'Tail Tip',      emoji: '🔵', color: '#C084FC' },
  spineMid:        { label: 'Spine Mid',     emoji: '🔵', color: '#E879F9' },
};
