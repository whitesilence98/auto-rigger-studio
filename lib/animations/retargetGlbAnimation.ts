/**
 * lib/animations/retargetGlbAnimation.ts
 *
 * Loads Blender-authored VRM 1.0 locomotion GLBs (`/assets/animations/{idle,walk,run}.glb`)
 * and retargets them via world-space delta-from-rest quaternions onto any
 * Auto-Rigger VRM 1.0 skeleton (`vrmSkeleton.ts`, T-pose or A-pose fitted).
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three-stdlib';

export type GlbLocomotionId =
  | 'idle' | 'walk' | 'run' | 'greeting' | 'jump' | 'wave' | 'clap'
  | 'crouch' | 'jab' | 'cross' | 'hook' | 'hitHead' | 'hitChest' | 'knockback' | 'getUp' | 'slash'
  | 'dance' | 'interact' | 'pickUp' | 'sitDown' | 'standUp' | 'blockSword' | 'deathFall' | 'dodgeRoll'
  | 'idleFolded' | 'idleRelaxed' | 'idleSitting' | 'idleTalking' | 'idleSword' | 'idleZombie'
  | 'jumpAir' | 'jumpLanding' | 'jumpTakeOff' | 'climb' | 'jogForward' | 'sprint' | 'zombieScratch'
  | 'walkCarrying' | 'walkCrouched' | 'walkFormal' | 'walkForward' | 'walkZombie';

// 'greeting' (`idle_loop.vrma`, pixiv/ChatVRM) and 'jump'/'wave'/'clap'
// (`Jump.vrma`/`Goodbye.vrma`/`Clapping.vrma`, tk256ailab/vrm-viewer) are real
// VRMA motion clips. A `.vrma` file is a GLB with a `VRMC_vrm_animation`
// extension, loaded via the same GLTFLoader + bakeSourceClip() path.
//
// 'crouch'..'slash' are UE4/5-Mannequin-skeleton clips from the KinemIQ Free
// Animation Pack (CC0, motion by Quaternius) — resolved via
// `collectNodesByUeMannequinAlias()` instead of exact VRM bone names.
export const GLB_ANIMATION_URLS: Record<GlbLocomotionId, string> = {
  idle: '/assets/animations/idle.glb',
  walk: '/assets/animations/walk.glb',
  run: '/assets/animations/run.glb',
  greeting: '/assets/animations/greeting.vrma',
  jump: '/assets/animations/jump.vrma',
  wave: '/assets/animations/wave.vrma',
  clap: '/assets/animations/clap.vrma',
  crouch: '/assets/animations/kinemiq/Idle_crouching.glb',
  jab: '/assets/animations/kinemiq/Punch_jab_left_2.glb',
  cross: '/assets/animations/kinemiq/Punch_cross_right_2.glb',
  hook: '/assets/animations/kinemiq/Punch_hook_right_2.glb',
  hitHead: '/assets/animations/kinemiq/Hit_to_the_head.glb',
  hitChest: '/assets/animations/kinemiq/Hit_to_the_chest.glb',
  knockback: '/assets/animations/kinemiq/Hit_knockback.glb',
  getUp: '/assets/animations/kinemiq/Move_get_up_from_the_ground.glb',
  slash: '/assets/animations/kinemiq/Sword_slash.glb',
  dance: '/assets/animations/kinemiq/Action_dance.glb',
  interact: '/assets/animations/kinemiq/Action_interact.glb',
  pickUp: '/assets/animations/kinemiq/Action_pick_up_from_a_table.glb',
  sitDown: '/assets/animations/kinemiq/Action_sit_down.glb',
  standUp: '/assets/animations/kinemiq/Action_stand_up_from_sitting.glb',
  blockSword: '/assets/animations/kinemiq/Block_with_the_sword.glb',
  deathFall: '/assets/animations/kinemiq/Death_fall_backwards.glb',
  dodgeRoll: '/assets/animations/kinemiq/Dodge_roll.glb',
  idleFolded: '/assets/animations/kinemiq/Idle_arms_folded_waiting.glb',
  idleRelaxed: '/assets/animations/kinemiq/Idle_relaxed.glb',
  idleSitting: '/assets/animations/kinemiq/Idle_sitting.glb',
  idleTalking: '/assets/animations/kinemiq/Idle_talking.glb',
  idleSword: '/assets/animations/kinemiq/Idle_with_a_sword.glb',
  idleZombie: '/assets/animations/kinemiq/Idle_zombie.glb',
  jumpAir: '/assets/animations/kinemiq/Jump_in_the_air.glb',
  jumpLanding: '/assets/animations/kinemiq/Jump_landing.glb',
  jumpTakeOff: '/assets/animations/kinemiq/Jump_take_off.glb',
  climb: '/assets/animations/kinemiq/Move_climb_up_1_m.glb',
  jogForward: '/assets/animations/kinemiq/Run_jog_forwards.glb',
  sprint: '/assets/animations/kinemiq/Run_sprint.glb',
  zombieScratch: '/assets/animations/kinemiq/Strike_zombie_scratch.glb',
  walkCarrying: '/assets/animations/kinemiq/Walk_carrying.glb',
  walkCrouched: '/assets/animations/kinemiq/Walk_crouched_forwards.glb',
  walkFormal: '/assets/animations/kinemiq/Walk_formal.glb',
  walkForward: '/assets/animations/kinemiq/Walk_forwards.glb',
  walkZombie: '/assets/animations/kinemiq/Walk_zombie_forwards.glb',
};

const SAMPLE_FPS = 30;

/** Ordered depth-first VRM 1.0 bone list matching the exported Blender rig. */
const VRM_ORDERED_BONES: readonly string[] = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
];

const VRM_PARENT_BY_BONE: Readonly<Record<string, string | null>> = {
  hips: null,
  spine: 'hips',
  chest: 'spine',
  upperChest: 'chest',
  neck: 'upperChest',
  head: 'neck',
  leftShoulder: 'upperChest',
  leftUpperArm: 'leftShoulder',
  leftLowerArm: 'leftUpperArm',
  leftHand: 'leftLowerArm',
  rightShoulder: 'upperChest',
  rightUpperArm: 'rightShoulder',
  rightLowerArm: 'rightUpperArm',
  rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips',
  leftLowerLeg: 'leftUpperLeg',
  leftFoot: 'leftLowerLeg',
  leftToes: 'leftFoot',
  rightUpperLeg: 'hips',
  rightLowerLeg: 'rightUpperLeg',
  rightFoot: 'rightLowerLeg',
  rightToes: 'rightFoot',
};

const VRM_SEGMENT_CHILD: Readonly<Record<string, string>> = {
  leftUpperArm: 'leftLowerArm',
  leftLowerArm: 'leftHand',
  rightUpperArm: 'rightLowerArm',
  rightLowerArm: 'rightHand',
};

/** UE4/5 Mannequin skeleton bone name -> VRM bone name (KinemIQ pack). */
const UE_MANNEQUIN_TO_VRM: Readonly<Record<string, string>> = {
  pelvis: 'hips',
  spine_01: 'spine',
  spine_02: 'chest',
  spine_03: 'upperChest',
  neck_01: 'neck',
  Head: 'head',
  clavicle_l: 'leftShoulder',
  upperarm_l: 'leftUpperArm',
  lowerarm_l: 'leftLowerArm',
  hand_l: 'leftHand',
  clavicle_r: 'rightShoulder',
  upperarm_r: 'rightUpperArm',
  lowerarm_r: 'rightLowerArm',
  hand_r: 'rightHand',
  thigh_l: 'leftUpperLeg',
  calf_l: 'leftLowerLeg',
  foot_l: 'leftFoot',
  ball_l: 'leftToes',
  thigh_r: 'rightUpperLeg',
  calf_r: 'rightLowerLeg',
  foot_r: 'rightFoot',
  ball_r: 'rightToes',
};

interface BakedGlbClip {
  id: GlbLocomotionId;
  name: string;
  duration: number;
  fps: number;
  frameCount: number;
  srcHipsRestY: number;
  srcSegmentDirs: Record<string, THREE.Vector3>;
  /** Length `frameCount * 3` (world-space delta translation from rest `hips`). */
  hipsPosDeltas: Float32Array;
  /** Per VRM bone name: length `frameCount * 4` (`Q_animWorld * inv(Q_restWorld)`). */
  boneWorldDeltas: Record<string, Float32Array>;
}

const bakedCache = new Map<GlbLocomotionId, BakedGlbClip>();
const loadPromises = new Map<GlbLocomotionId, Promise<BakedGlbClip | null>>();
let sharedLoader: GLTFLoader | null = null;

function getLoader(): GLTFLoader {
  if (!sharedLoader) sharedLoader = new GLTFLoader();
  return sharedLoader;
}

function collectNodesByName(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const map = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name && !map.has(obj.name)) {
      map.set(obj.name, obj);
    }
  });
  return map;
}

/** Resolves a UE4/5 Mannequin-named skeleton (e.g. KinemIQ pack) to VRM bone names. */
function collectNodesByUeMannequinAlias(root: THREE.Object3D): Map<string, THREE.Object3D> | null {
  const byName = collectNodesByName(root);
  const map = new Map<string, THREE.Object3D>();
  for (const [ueName, vrmName] of Object.entries(UE_MANNEQUIN_TO_VRM)) {
    const node = byName.get(ueName);
    if (node) map.set(vrmName, node);
  }
  return map.size > 0 ? map : null;
}

/**
 * VRMA files (`VRMC_vrm_animation` extension) often use mocap-style raw node
 * names (e.g. `l_up_arm`, `torso_3`) that don't match our VRM bone names.
 * The extension's `humanoid.humanBones` maps VRM bone name -> glTF node
 * index, so resolve nodes through that when present instead of by name.
 */
function collectNodesByVrmHumanBones(gltf: {
  parser?: { json?: unknown; associations?: Map<THREE.Object3D, { nodes?: number }> };
  scene: THREE.Object3D;
}): Map<string, THREE.Object3D> | null {
  const json = gltf.parser?.json as
    | { extensions?: { VRMC_vrm_animation?: { humanoid?: { humanBones?: Record<string, { node: number }> } } } }
    | undefined;
  const humanBones = json?.extensions?.VRMC_vrm_animation?.humanoid?.humanBones;
  const associations = gltf.parser?.associations;
  if (!humanBones || !associations) return null;

  const indexToObject = new Map<number, THREE.Object3D>();
  gltf.scene.traverse((obj) => {
    const nodeIndex = associations.get(obj)?.nodes;
    if (nodeIndex !== undefined && !indexToObject.has(nodeIndex)) {
      indexToObject.set(nodeIndex, obj);
    }
  });

  const map = new Map<string, THREE.Object3D>();
  for (const [boneName, info] of Object.entries(humanBones)) {
    const obj = indexToObject.get(info.node);
    if (obj) map.set(boneName, obj);
  }
  return map.size > 0 ? map : null;
}

function bakeSourceClip(
  id: GlbLocomotionId,
  gltf: { parser?: { json?: unknown; associations?: Map<THREE.Object3D, { nodes?: number }> }; scene: THREE.Object3D },
  clip: THREE.AnimationClip,
): BakedGlbClip {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const nodes = collectNodesByVrmHumanBones(gltf) ?? collectNodesByUeMannequinAlias(scene) ?? collectNodesByName(scene);

  const srcRestWorldQuat: Record<string, THREE.Quaternion> = {};
  const srcRestWorldPos: Record<string, THREE.Vector3> = {};

  for (const name of VRM_ORDERED_BONES) {
    const node = nodes.get(name);
    if (!node) continue;
    srcRestWorldQuat[name] = node.getWorldQuaternion(new THREE.Quaternion()).normalize();
    srcRestWorldPos[name] = node.getWorldPosition(new THREE.Vector3());
  }

  const srcHipsRestPos = srcRestWorldPos.hips ?? new THREE.Vector3(0, 0.952, 0);
  const srcHipsRestY = Math.max(0.2, srcHipsRestPos.y);

  const srcSegmentDirs: Record<string, THREE.Vector3> = {};
  for (const [parentName, childName] of Object.entries(VRM_SEGMENT_CHILD)) {
    const p = srcRestWorldPos[parentName];
    const c = srcRestWorldPos[childName];
    if (p && c) {
      const dir = c.clone().sub(p);
      if (dir.lengthSq() > 1e-8) {
        srcSegmentDirs[parentName] = dir.normalize();
      }
    }
  }

  const duration = Math.max(0.1, clip.duration);
  const frameCount = Math.max(2, Math.round(duration * SAMPLE_FPS) + 1);
  const hipsPosDeltas = new Float32Array(frameCount * 3);
  const boneWorldDeltas: Record<string, Float32Array> = {};
  for (const name of VRM_ORDERED_BONES) {
    if (srcRestWorldQuat[name]) {
      boneWorldDeltas[name] = new Float32Array(frameCount * 4);
    }
  }

  const mixer = new THREE.AnimationMixer(scene);
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopRepeat, Infinity);
  action.play();

  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const invRest = new THREE.Quaternion();
  const deltaQuat = new THREE.Quaternion();

  for (let f = 0; f < frameCount; f++) {
    const t = f === frameCount - 1 ? 0 : (f / (frameCount - 1)) * duration;
    mixer.setTime(t);
    scene.updateMatrixWorld(true);

    const hipsNode = nodes.get('hips');
    if (hipsNode) {
      hipsNode.getWorldPosition(tmpPos);
      const po = f * 3;
      hipsPosDeltas[po] = tmpPos.x - srcHipsRestPos.x;
      hipsPosDeltas[po + 1] = tmpPos.y - srcHipsRestPos.y;
      hipsPosDeltas[po + 2] = tmpPos.z - srcHipsRestPos.z;
    }

    for (const name of VRM_ORDERED_BONES) {
      const node = nodes.get(name);
      const restQ = srcRestWorldQuat[name];
      const out = boneWorldDeltas[name];
      if (!node || !restQ || !out) continue;

      node.getWorldQuaternion(tmpQuat).normalize();
      invRest.copy(restQ).invert();
      deltaQuat.copy(tmpQuat).multiply(invRest).normalize();

      const qo = f * 4;
      out[qo] = deltaQuat.x;
      out[qo + 1] = deltaQuat.y;
      out[qo + 2] = deltaQuat.z;
      out[qo + 3] = deltaQuat.w;
    }
  }

  mixer.stopAllAction();
  mixer.uncacheRoot(scene);

  return {
    id,
    name: clip.name || id.charAt(0).toUpperCase() + id.slice(1),
    duration,
    fps: SAMPLE_FPS,
    frameCount,
    srcHipsRestY,
    srcSegmentDirs,
    hipsPosDeltas,
    boneWorldDeltas,
  };
}

/** Fetches, bakes, and caches a Blender GLB locomotion animation clip. */
export async function loadGlbAnimation(id: GlbLocomotionId): Promise<BakedGlbClip | null> {
  const existing = bakedCache.get(id);
  if (existing) return existing;

  const inflight = loadPromises.get(id);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const gltf = await getLoader().loadAsync(GLB_ANIMATION_URLS[id]);
      const clip = gltf.animations[0];
      if (!clip || !gltf.scene) return null;
      const baked = bakeSourceClip(id, gltf, clip);
      bakedCache.set(id, baked);
      return baked;
    } catch (err) {
      console.warn(`[retargetGlbAnimation] Failed to load ${GLB_ANIMATION_URLS[id]}:`, err);
      return null;
    }
  })();

  loadPromises.set(id, promise);
  return promise;
}

/** Preloads all locomotion & VRMA clips. */
export function preloadGlbAnimations(): Promise<(BakedGlbClip | null)[]> {
  return Promise.all(
    (Object.keys(GLB_ANIMATION_URLS) as GlbLocomotionId[]).map((id) => loadGlbAnimation(id)),
  );
}

/** Returns the already-cached baked GLB clip synchronously, or null while loading. */
export function getCachedGlbAnimation(id: GlbLocomotionId): BakedGlbClip | null {
  return bakedCache.get(id) ?? null;
}

/** Returns exact loop duration (seconds) of the loaded GLB clip, or null if unloaded. */
export function getGlbAnimationDuration(id: GlbLocomotionId): number | null {
  return bakedCache.get(id)?.duration ?? null;
}

// ── Sampling & A-pose/T-pose alignment helpers ────────────────────────────────

const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();

function sampleFrameWindow(baked: BakedGlbClip, elapsedSeconds: number): { f0: number; f1: number; alpha: number } {
  const dur = baked.duration;
  const wrapped = ((elapsedSeconds % dur) + dur) % dur;
  const segments = baked.frameCount - 1;
  const fExact = (wrapped / dur) * segments;
  const f0 = Math.min(segments - 1, Math.floor(fExact));
  const f1 = f0 + 1;
  const alpha = fExact - f0;
  return { f0, f1, alpha };
}

function sampleDeltaQuat(arr: Float32Array, f0: number, f1: number, alpha: number, out: THREE.Quaternion): THREE.Quaternion {
  const o0 = f0 * 4;
  const o1 = f1 * 4;
  _q0.set(arr[o0]!, arr[o0 + 1]!, arr[o0 + 2]!, arr[o0 + 3]!);
  _q1.set(arr[o1]!, arr[o1 + 1]!, arr[o1 + 2]!, arr[o1 + 3]!);
  return out.copy(_q0).slerp(_q1, alpha).normalize();
}

function sampleHipsDelta(arr: Float32Array, f0: number, f1: number, alpha: number, out: THREE.Vector3): THREE.Vector3 {
  const o0 = f0 * 3;
  const o1 = f1 * 3;
  _v0.set(arr[o0]!, arr[o0 + 1]!, arr[o0 + 2]!);
  _v1.set(arr[o1]!, arr[o1 + 1]!, arr[o1 + 2]!);
  return out.lerpVectors(_v0, _v1, alpha);
}

/**
 * Computes per-arm-bone alignment quaternions so A-pose rest arms align to
 * horizontal T-pose before applying the Blender T-pose world animation delta.
 */
function buildArmAlignMap(
  baked: BakedGlbClip,
  getWorldPos: (vrmBone: string, out: THREE.Vector3) => boolean,
): Record<string, THREE.Quaternion> {
  const align: Record<string, THREE.Quaternion> = {};
  const pPos = new THREE.Vector3();
  const cPos = new THREE.Vector3();

  for (const [parentName, childName] of Object.entries(VRM_SEGMENT_CHILD)) {
    const srcDir = baked.srcSegmentDirs[parentName];
    if (!srcDir) continue;
    if (!getWorldPos(parentName, pPos) || !getWorldPos(childName, cPos)) continue;
    const tgtDir = cPos.sub(pPos);
    if (tgtDir.lengthSq() < 1e-8) continue;
    tgtDir.normalize();
    if (tgtDir.dot(srcDir) < 0.9994) {
      align[parentName] = new THREE.Quaternion().setFromUnitVectors(tgtDir, srcDir).normalize();
    }
  }

  // Hands inherit their forearm's A-pose alignment so wrists stay untwisted.
  if (align.leftLowerArm) align.leftHand = align.leftLowerArm.clone();
  if (align.rightLowerArm) align.rightHand = align.rightLowerArm.clone();
  return align;
}

// ── 1. Auto-Rigger live VRM skeleton driver ───────────────────────────────────

const _rtWorldQuat = new Map<string, THREE.Quaternion>();
const _rtHipsDelta = new THREE.Vector3();
const _rtDeltaQ = new THREE.Quaternion();
const _rtDesiredWorldQ = new THREE.Quaternion();
const _rtInvParentQ = new THREE.Quaternion();
const _rtRestPos = new Map<string, THREE.Vector3>();

interface VrmTargetCache {
  restWorldQuat: Record<string, THREE.Quaternion>;
  restHipsLocalPos: THREE.Vector3;
  hipsLegHeight: number;
  parentInvWorldQuat: THREE.Quaternion;
  worldPositions: Record<string, THREE.Vector3>;
}

const vrmTargetCache = new WeakMap<Map<string, THREE.Quaternion>, VrmTargetCache>();

function getOrBuildVrmTargetCache<TName extends string>(
  boneMap: Map<TName, THREE.Bone>,
  restQuats: Map<TName, THREE.Quaternion>,
): VrmTargetCache {
  const rawKey = restQuats as unknown as Map<string, THREE.Quaternion>;
  const hit = vrmTargetCache.get(rawKey);
  if (hit) return hit;

  // Snapshot live rotations, temporarily apply exact rest quats, read world rest, then restore.
  const saved = new Map<string, THREE.Quaternion>();
  for (const [name, bone] of boneMap) {
    saved.set(name, bone.quaternion.clone());
    const rq = restQuats.get(name);
    if (rq) bone.quaternion.copy(rq);
  }
  const hipsBone = boneMap.get('hips' as TName);
  const savedHipsPos = hipsBone ? hipsBone.position.clone() : new THREE.Vector3();
  const restHipsY = hipsBone ? ((hipsBone as unknown as { _restY?: number })._restY ?? savedHipsPos.y) : 0.952;
  if (hipsBone) hipsBone.position.y = restHipsY;

  const rootObj = hipsBone?.parent ?? hipsBone;
  rootObj?.updateMatrixWorld(true);

  const restWorldQuat: Record<string, THREE.Quaternion> = {};
  const worldPositions: Record<string, THREE.Vector3> = {};
  for (const name of VRM_ORDERED_BONES) {
    const b = boneMap.get(name as TName);
    if (!b) continue;
    restWorldQuat[name] = b.getWorldQuaternion(new THREE.Quaternion()).normalize();
    worldPositions[name] = b.getWorldPosition(new THREE.Vector3());
  }

  const parentInvWorldQuat = new THREE.Quaternion();
  if (hipsBone?.parent) {
    hipsBone.parent.getWorldQuaternion(parentInvWorldQuat).invert();
  }

  const hipsWorldY = worldPositions.hips?.y ?? 0.952;
  const footY = Math.min(
    worldPositions.leftToes?.y ?? worldPositions.leftFoot?.y ?? 0,
    worldPositions.rightToes?.y ?? worldPositions.rightFoot?.y ?? 0,
  );
  const hipsLegHeight = Math.max(0.25, hipsWorldY - footY);
  const restHipsLocalPos = new THREE.Vector3(savedHipsPos.x, restHipsY, savedHipsPos.z);

  // Restore pre-existing bone transforms
  for (const [name, bone] of boneMap) {
    const q = saved.get(name);
    if (q) bone.quaternion.copy(q);
  }
  if (hipsBone) hipsBone.position.copy(savedHipsPos);
  rootObj?.updateMatrixWorld(true);

  const built: VrmTargetCache = {
    restWorldQuat,
    restHipsLocalPos,
    hipsLegHeight,
    parentInvWorldQuat,
    worldPositions,
  };
  vrmTargetCache.set(rawKey, built);
  return built;
}

function resolveParentWorldQuat(
  name: string,
  worldQuatByName: Map<string, THREE.Quaternion>,
): THREE.Quaternion | undefined {
  let parentName = VRM_PARENT_BY_BONE[name] ?? null;
  while (parentName) {
    const q = worldQuatByName.get(parentName);
    if (q) return q;
    parentName = VRM_PARENT_BY_BONE[parentName] ?? null;
  }
  return undefined;
}

/**
 * Evaluates a loaded Blender GLB locomotion clip (`idle` | `walk` | `run`) onto
 * an Auto-Rigger VRM `boneMap`. Returns `false` if the GLB is still loading so
 * the caller can fall back to procedural animation.
 */
export function applyGlbTestAnimation<TName extends string>(
  boneMap: Map<TName, THREE.Bone>,
  restQuats: Map<TName, THREE.Quaternion>,
  mode: GlbLocomotionId,
  elapsedSeconds: number,
): boolean {
  const baked = bakedCache.get(mode);
  if (!baked) return false;

  const target = getOrBuildVrmTargetCache(boneMap, restQuats);
  const align = buildArmAlignMap(baked, (name, out) => {
    const p = target.worldPositions[name];
    if (!p) return false;
    out.copy(p);
    return true;
  });

  const { f0, f1, alpha } = sampleFrameWindow(baked, elapsedSeconds);
  const hipsScale = target.hipsLegHeight / baked.srcHipsRestY;

  _rtWorldQuat.clear();

  for (const name of VRM_ORDERED_BONES) {
    const bone = boneMap.get(name as TName);
    const restWorld = target.restWorldQuat[name];
    const deltaArr = baked.boneWorldDeltas[name];
    if (!bone || !restWorld || !deltaArr) continue;

    sampleDeltaQuat(deltaArr, f0, f1, alpha, _rtDeltaQ);
    _rtDesiredWorldQ.copy(_rtDeltaQ);
    const qAlign = align[name];
    if (qAlign) {
      _rtDesiredWorldQ.multiply(qAlign);
    }
    _rtDesiredWorldQ.multiply(restWorld).normalize();

    const parentWorldQ = resolveParentWorldQuat(name, _rtWorldQuat);
    if (parentWorldQ) {
      _rtInvParentQ.copy(parentWorldQ).invert();
      bone.quaternion.copy(_rtInvParentQ).multiply(_rtDesiredWorldQ).normalize();
    } else {
      bone.quaternion.copy(target.parentInvWorldQuat).multiply(_rtDesiredWorldQ).normalize();
    }

    _rtWorldQuat.set(name, _rtDesiredWorldQ.clone());

    if (name === 'hips') {
      sampleHipsDelta(baked.hipsPosDeltas, f0, f1, alpha, _rtHipsDelta);
      _rtHipsDelta.multiplyScalar(hipsScale).applyQuaternion(target.parentInvWorldQuat);
      bone.position.set(
        target.restHipsLocalPos.x + _rtHipsDelta.x,
        target.restHipsLocalPos.y + _rtHipsDelta.y,
        target.restHipsLocalPos.z + _rtHipsDelta.z,
      );
    }
  }

  // Keep any non-22 secondary/finger VRM bones cleanly at their rest quaternions
  for (const [name, bone] of boneMap) {
    if (!VRM_ORDERED_BONES.includes(name)) {
      const rq = restQuats.get(name);
      if (rq) bone.quaternion.copy(rq);
    }
  }
  _rtRestPos.clear();
  return true;
}
