/**
 * lib/rigger/store.ts
 *
 * Zustand state store for the CC-Kit Auto-Rigger page UI.
 *
 * No 'use client' — this is a pure lib file.
 * No persistence — pipeline results contain non-serialisable Three.js objects.
 */

import * as THREE from 'three';
import { create } from 'zustand';

import {
  LANDMARK_IDS,
  OPTIONAL_LANDMARK_GROUPS,
  getActiveLandmarkIds,
  nextUnplacedLandmark,
  type LandmarkId,
  type LandmarkMap,
  type OptionalLandmarkGroup,
  type RequiredLandmarkId,
} from '@/lib/rigger/vrmSkeleton';
import { areAllRequiredQuadrupedLandmarksSet, type QuadrupedLandmarkId } from '@/lib/rigger/quadrupedLandmarks';
import type { FitResult } from '@/lib/rigger/templateFitter';
import type { WeightTransferResult } from '@/lib/rigger/weightTransfer';
import type { DiffusionResult } from '@/lib/rigger/heatDiffusion';
import type { TestAnimationMode } from '@/lib/rigger/testAnimations';
import type { ViewportShadingMode } from '@/lib/rigger/viewportShading';
import type { ExportTarget } from '@/lib/rigger/engineProfiles';
import type { BrushMode as PaintBrushMode, WeightSnapshot } from '@/lib/rigger/weightPaint';
export type { PaintBrushMode };

// ─────────────────────────────────────────────────────────────────────────────
// Domain types
// ─────────────────────────────────────────────────────────────────────────────

export type RigStage = 'idle' | 'mesh-loaded' | 'landmarks-ready' | 'rigging' | 'done' | 'error';
export type UiPhase = 'rig' | 'preview' | 'export';
/** Which bone layout/landmark set is active. Chosen once at mesh-load time. 'object' skips rigging entirely (props/furniture/vehicles \u2014 no skeleton needed). */
export type RigTemplate = 'humanoid' | 'quadruped' | 'object';
/** Landmark ID from either template — the `landmarks` map is shared and keyed loosely so switching templates needs no tagged-union refactor (ponytail: if a 3rd template ever lands, revisit as a real discriminated union). */
export type AnyLandmarkId = LandmarkId | QuadrupedLandmarkId;
export type LandmarkMode = 'auto' | 'manual';
export type ActiveCameraView = 'front' | 'side' | 'back' | 'top' | 'free';
export type { ExportTarget };

/**
 * The 8 anatomical landmarks required before rigging can proceed. The list
 * itself lives in `vrmSkeleton.ts` so the store, the 3D editor and the sidebar
 * cannot drift apart.
 */
const REQUIRED_LANDMARK_IDS: readonly RequiredLandmarkId[] = LANDMARK_IDS;

/** Bilateral landmark pairs mirrored when `useSymmetry` is enabled (both templates share this map — ID sets don't collide). */
export const MIRROR_PAIR: Partial<Record<AnyLandmarkId, AnyLandmarkId>> = {
  leftShoulder:  'rightShoulder',
  rightShoulder: 'leftShoulder',
  leftElbow:     'rightElbow',
  rightElbow:    'leftElbow',
  leftWrist:     'rightWrist',
  rightWrist:    'leftWrist',
  leftHip:       'rightHip',
  rightHip:      'leftHip',
  leftKnee:      'rightKnee',
  rightKnee:     'leftKnee',
  leftAnkle:     'rightAnkle',
  rightAnkle:    'leftAnkle',
  leftFrontPaw:    'rightFrontPaw',
  rightFrontPaw:   'leftFrontPaw',
  leftBackPaw:     'rightBackPaw',
  rightBackPaw:    'leftBackPaw',
  leftFrontElbow:  'rightFrontElbow',
  rightFrontElbow: 'leftFrontElbow',
  leftBackKnee:    'rightBackKnee',
  rightBackKnee:   'leftBackKnee',
};

const CENTER_LANDMARKS: ReadonlySet<AnyLandmarkId> = new Set([
  'headTop',
  'chin',
  'neckBase',
  'groin',
  'nose',
  'withers',
  'tailBase',
  'tailTip',
  'spineMid',
]);

/** Humanoid check for `landmarks[id]`, or the quadruped one, picked by `rigTemplate`. 'object' needs no landmarks \u2014 always ready. */
export function isRigTemplateReady(rigTemplate: RigTemplate, landmarks: Partial<Record<AnyLandmarkId, THREE.Vector3>>): boolean {
  if (rigTemplate === 'object') return true;
  return rigTemplate === 'quadruped'
    ? areAllRequiredQuadrupedLandmarksSet(landmarks)
    : areAllLandmarksSet(landmarks);
}

/**
 * Cheap bounding-box heuristic to pre-select a rig template on mesh load:
 * standing humans are taller than they are wide/long, quadrupeds are longer
 * than they are tall, and anything outside plausible creature size/proportions
 * (buildings, furniture, vehicles, tiny props) is flagged as a non-creature
 * 'object' instead of forcing a guess between the other two. No ML, no new
 * dependency -- just a starting guess the user can override with one click
 * (crouching humans / birds / unusually-shaped creatures can still fool it).
 */
export function suggestRigTemplate(bbox: THREE.Box3): RigTemplate {
  const size = bbox.getSize(new THREE.Vector3());
  const horizontal = Math.max(size.x, size.z);
  const maxDim = Math.max(size.x, size.y, size.z);
  const minDim = Math.min(size.x, size.y, size.z);
  if (horizontal < 1e-5 || minDim < 1e-5) return 'object';

  // Outside plausible creature size range (e.g. a house, a building, a tiny prop).
  if (maxDim > 5 || maxDim < 0.05) return 'object';

  // Roughly cube/blob-shaped (no elongated body axis in any direction) --
  // creatures are always noticeably longer in one axis than the others.
  if (maxDim / minDim < 1.25) return 'object';

  return size.y / horizontal > 1.15 ? 'humanoid' : 'quadruped';
}

// Re-export nextUnplacedLandmark for convenience while keeping check_rigger_landmarks.cjs intact.
export { nextUnplacedLandmark };

// ─────────────────────────────────────────────────────────────────────────────
// Helper
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns `true` when all 8 required `LandmarkId`s are present and assigned a
 * `THREE.Vector3` in the given partial map.
 */
export function areAllLandmarksSet(landmarks: Partial<Record<LandmarkId, THREE.Vector3>>): boolean {
  return REQUIRED_LANDMARK_IDS.every(
    (id) => landmarks[id] instanceof THREE.Vector3,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Store shape
// ─────────────────────────────────────────────────────────────────────────────

export interface SceneTreeNode {
  id: string;
  name: string;
  kind: 'group' | 'mesh';
  triangles: number;
  visible: boolean;
  children: SceneTreeNode[];
  /** Mesh nodes only: first material's name, if any. */
  materialName?: string;
  /** Mesh nodes only: count of populated texture map slots on the first material. */
  textureCount?: number;
}

function setSubtreeVisible(node: SceneTreeNode, visible: boolean): SceneTreeNode {
  return {
    ...node,
    visible,
    children: node.children.map((c) => setSubtreeVisible(c, visible)),
  };
}

function toggleNodeInTree(nodes: SceneTreeNode[], id: string): SceneTreeNode[] {
  return nodes.map((n) => {
    if (n.id === id) {
      return setSubtreeVisible(n, !n.visible);
    }
    if (n.children.length > 0) {
      const nextChildren = toggleNodeInTree(n.children, id);
      const anyChildVisible = nextChildren.some((c) => c.visible);
      return { ...n, visible: anyChildVisible, children: nextChildren };
    }
    return n;
  });
}

function collectMeshVisibilities(nodes: SceneTreeNode[], out: Array<{ id: string; visible: boolean }>) {
  for (const n of nodes) {
    if (n.kind === 'mesh') out.push({ id: n.id, visible: n.visible });
    if (n.children.length > 0) collectMeshVisibilities(n.children, out);
  }
}

function subtreeContains(node: SceneTreeNode, id: string): boolean {
  if (node.id === id) return true;
  return node.children.some((c) => subtreeContains(c, id));
}

function renameNodeInTree(nodes: SceneTreeNode[], id: string, name: string): SceneTreeNode[] {
  return nodes.map((n) => {
    if (n.id === id) return { ...n, name };
    if (n.children.length > 0) return { ...n, children: renameNodeInTree(n.children, id, name) };
    return n;
  });
}

function soloNodeInTree(nodes: SceneTreeNode[], id: string): SceneTreeNode[] {
  const allMeshes: Array<{ id: string; visible: boolean }> = [];
  collectMeshVisibilities(nodes, allMeshes);

  // Check if any mesh outside the target subtree is currently visible
  const targetIds = new Set<string>();
  const gatherTarget = (list: SceneTreeNode[]) => {
    for (const n of list) {
      if (n.id === id) {
        const addAll = (x: SceneTreeNode) => {
          targetIds.add(x.id);
          x.children.forEach(addAll);
        };
        addAll(n);
      } else {
        gatherTarget(n.children);
      }
    }
  };
  gatherTarget(nodes);

  const othersVisible = allMeshes.some((m) => !targetIds.has(m.id) && m.visible);
  if (!othersVisible) {
    return nodes.map((n) => setSubtreeVisible(n, true));
  }

  const applySolo = (list: SceneTreeNode[]): SceneTreeNode[] =>
    list.map((n) => {
      if (n.id === id) return setSubtreeVisible(n, true);
      if (subtreeContains(n, id)) {
        return { ...n, visible: true, children: applySolo(n.children) };
      }
      return setSubtreeVisible(n, false);
    });

  return applySolo(nodes);
}

export interface RiggerState {
  // ── Mesh ────────────────────────────────────────────────────────────────
  meshFile: File | null;
  meshUrl: string | null;
  /** Blob URLs for side files uploaded alongside an .obj (e.g. .mtl + texture images), keyed by lowercased filename. */
  meshSideFileUrls: Map<string, string>;
  meshGeometry: THREE.BufferGeometry | null;
  meshMaterial: THREE.Material | THREE.Material[] | null;
  meshBbox: THREE.Box3 | null;
  sceneTree: SceneTreeNode[];
  selectedSceneNodeId: string | null;
  /** Which bone layout/landmark set is active. Set once at mesh-load time. */
  rigTemplate: RigTemplate;

  // ── Landmarks ───────────────────────────────────────────────────────────
  landmarks: Partial<Record<AnyLandmarkId, THREE.Vector3>>;
  enabledOptionalGroups: OptionalLandmarkGroup[];
  landmarkMode: LandmarkMode;
  activeLandmark: AnyLandmarkId | null;
  isDraggingLandmark: boolean;
  useSymmetry: boolean;
  landmarksConfirmed: boolean;
  /** Brief flash when a placement click misses the mesh. */
  landmarkMissFlash: boolean;

  // ── Pipeline results (non-serialisable Three.js objects — no persist) ──
  fitResult: FitResult | null;
  rawWeights: WeightTransferResult | null;
  smoothWeights: DiffusionResult | null;

  // ── UI ──────────────────────────────────────────────────────────────────
  stage: RigStage;
  uiPhase: UiPhase;
  lockCamera: boolean;
  activeCameraView: ActiveCameraView;
  enableMagnifier: boolean;
  progress: { label: string; value: number } | null;
  error: string | null;

  // ── Preview toggles ─────────────────────────────────────────────────────
  showSkeleton: boolean;
  showWeightMap: boolean;
  selectedWeightBone: number | null;
  testAnimation: TestAnimationMode;
  viewportShading: ViewportShadingMode;
  shadingUserOverridden: boolean;

  // ── Weight Painting ────────────────────────────────────────────────
  weightPaintMode: boolean;
  paintBrushMode: PaintBrushMode;
  paintBrushRadius: number;
  paintBrushStrength: number;
  paintMirror: boolean;
  /** Bumped whenever paint strokes mutate weight typed arrays in place. */
  weightsVersion: number;
  paintUndoStack: WeightSnapshot[];

  // ── Facial Blendshape Mapping (manual overrides for dynamic uploaded models) ──
  blendshapeOverrides: Record<string, string>;

  // ── Options ─────────────────────────────────────────────────────────────
  characterName: string;
  exportTarget: ExportTarget;
  includeVrm: boolean;
  diffuseIterations: number;
  bilateralStrength: number;
  requiredBonesOnly: boolean;
  includeSecondaryBones: boolean;
  visibilityGating: boolean;
  weightMethod: 'geodesic-voxel' | 'euclidean';
  voxelResolution: 64 | 96;

  // ── Actions ─────────────────────────────────────────────────────────────
  setMeshFile: (file: File, sideFiles?: File[]) => void;
  setMeshGeometry: (geometry: THREE.BufferGeometry | null) => void;
  setMeshMaterial: (material: THREE.Material | THREE.Material[] | null) => void;
  setMeshBbox: (bbox: THREE.Box3 | null) => void;
  setSceneTree: (nodes: SceneTreeNode[]) => void;
  toggleSceneNode: (id: string) => void;
  soloSceneNode: (id: string) => void;
  renameSceneNode: (id: string, name: string) => void;
  setSelectedSceneNode: (id: string | null) => void;
  setAllSceneNodesVisible: (visible: boolean) => void;
  clearMesh: () => void;
  setRigTemplate: (t: RigTemplate) => void;
  setLandmark: (id: AnyLandmarkId, pos: THREE.Vector3) => void;
  toggleOptionalGroup: (group: OptionalLandmarkGroup) => void;
  clearLandmarks: () => void;
  /** Remove exactly one marker (and its mirrored partner if symmetry is enabled). */
  deleteLandmark: (id: AnyLandmarkId) => void;
  setActiveLandmark: (id: AnyLandmarkId | null) => void;
  setLandmarkMissFlash: (v: boolean) => void;
  setIsDraggingLandmark: (dragging: boolean) => void;
  setUseSymmetry: (use: boolean) => void;
  setLandmarkMode: (mode: LandmarkMode) => void;
  confirmLandmarks: () => void;
  setFitResult: (r: FitResult) => void;
  setRawWeights: (r: WeightTransferResult) => void;
  setSmoothWeights: (r: DiffusionResult) => void;
  setStage: (s: RigStage) => void;
  setUiPhase: (phase: UiPhase) => void;
  setLockCamera: (locked: boolean) => void;
  setActiveCameraView: (view: ActiveCameraView) => void;
  setEnableMagnifier: (enabled: boolean) => void;
  backToRig: () => void;
  setProgress: (p: { label: string; value: number } | null) => void;
  setError: (e: string | null) => void;
  toggleSkeleton: () => void;
  toggleWeightMap: () => void;
  setSelectedWeightBone: (boneIndex: number | null) => void;
  setTestAnimation: (mode: TestAnimationMode) => void;
  setViewportShading: (mode: ViewportShadingMode) => void;
  setCharacterName: (n: string) => void;
  setExportTarget: (target: ExportTarget) => void;
  setWeightPaintMode: (enabled: boolean) => void;
  setPaintBrushMode: (mode: PaintBrushMode) => void;
  setPaintBrushRadius: (r: number) => void;
  setPaintBrushStrength: (s: number) => void;
  setPaintMirror: (enabled: boolean) => void;
  /** Call after mutating skinIndex/skinWeight typed arrays in place to force dependent re-renders. */
  touchWeights: () => void;
  pushPaintUndo: (snapshot: WeightSnapshot) => void;
  undoPaintStroke: () => WeightSnapshot | null;
  setBlendshapeOverride: (arkitName: string, modelKey: string) => void;
  clearBlendshapeOverrides: () => void;
  setOption: <
    K extends keyof Pick<
      RiggerState,
      | 'includeVrm'
      | 'diffuseIterations'
      | 'bilateralStrength'
      | 'requiredBonesOnly'
      | 'includeSecondaryBones'
      | 'visibilityGating'
      | 'weightMethod'
      | 'voxelResolution'
    >,
  >(
    key: K,
    val: RiggerState[K],
  ) => void;
  reset: () => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// Default state slice (state only, no actions)
// ─────────────────────────────────────────────────────────────────────────────

type RiggerStateData = Omit<
  RiggerState,
  | 'setMeshFile'
  | 'setMeshGeometry'
  | 'setMeshMaterial'
  | 'setMeshBbox'
  | 'setSceneTree'
  | 'toggleSceneNode'
  | 'soloSceneNode'
  | 'renameSceneNode'
  | 'setSelectedSceneNode'
  | 'setAllSceneNodesVisible'
  | 'clearMesh'
  | 'setRigTemplate'
  | 'setLandmark'
  | 'toggleOptionalGroup'
  | 'clearLandmarks'
  | 'deleteLandmark'
  | 'setActiveLandmark'
  | 'setLandmarkMissFlash'
  | 'setIsDraggingLandmark'
  | 'setUseSymmetry'
  | 'setLandmarkMode'
  | 'confirmLandmarks'
  | 'setFitResult'
  | 'setRawWeights'
  | 'setSmoothWeights'
  | 'setStage'
  | 'setUiPhase'
  | 'setLockCamera'
  | 'setActiveCameraView'
  | 'setEnableMagnifier'
  | 'backToRig'
  | 'setProgress'
  | 'setError'
  | 'toggleSkeleton'
  | 'toggleWeightMap'
  | 'setSelectedWeightBone'
  | 'setTestAnimation'
  | 'setViewportShading'
  | 'setCharacterName'
  | 'setExportTarget'
  | 'setWeightPaintMode'
  | 'setPaintBrushMode'
  | 'setPaintBrushRadius'
  | 'setPaintBrushStrength'
  | 'setPaintMirror'
  | 'touchWeights'
  | 'pushPaintUndo'
  | 'undoPaintStroke'
  | 'setBlendshapeOverride'
  | 'clearBlendshapeOverrides'
  | 'setOption'
  | 'reset'
>;

const DEFAULT_STATE: RiggerStateData = {
  // Mesh
  meshFile: null,
  meshUrl: null,
  meshSideFileUrls: new Map(),
  meshGeometry: null,
  meshMaterial: null,
  meshBbox: null,
  sceneTree: [],
  selectedSceneNodeId: null,
  rigTemplate: 'humanoid',
  // Landmarks
  landmarks: {},
  enabledOptionalGroups: [],
  landmarkMode: 'auto',
  activeLandmark: null,
  isDraggingLandmark: false,
  useSymmetry: true,
  landmarksConfirmed: false,
  landmarkMissFlash: false,
  // Pipeline results
  fitResult: null,
  rawWeights: null,
  smoothWeights: null,
  // UI
  stage: 'idle',
  uiPhase: 'rig',
  lockCamera: false,
  activeCameraView: 'front',
  enableMagnifier: true,
  progress: null,
  error: null,
  // Preview toggles
  showSkeleton: true,
  showWeightMap: false,
  selectedWeightBone: null,
  testAnimation: 'tpose' as TestAnimationMode,
  viewportShading: 'solid',
  shadingUserOverridden: false,
  // Options
  characterName: '',
  exportTarget: 'vrm',
  includeVrm: true,
  diffuseIterations: 1,
  bilateralStrength: 1.0,
  requiredBonesOnly: false,
  includeSecondaryBones: false,
  visibilityGating: true,
  weightMethod: 'geodesic-voxel',
  voxelResolution: 96,
  weightPaintMode: false,
  paintBrushMode: 'add',
  paintBrushRadius: 0.025,
  paintBrushStrength: 0.5,
  paintMirror: true,
  weightsVersion: 0,
  paintUndoStack: [],
  blendshapeOverrides: {},
};

// ─────────────────────────────────────────────────────────────────────────────
// Store
// ─────────────────────────────────────────────────────────────────────────────

export const useRiggerStore = create<RiggerState>()((set) => ({
  ...DEFAULT_STATE,

  // ── Mesh ──────────────────────────────────────────────────────────────────

  setMeshFile: (file, sideFiles = []) => {
    set((s) => {
      if (s.meshUrl) URL.revokeObjectURL(s.meshUrl);
      for (const url of s.meshSideFileUrls.values()) URL.revokeObjectURL(url);
      const meshSideFileUrls = new Map<string, string>();
      for (const sf of sideFiles) {
        meshSideFileUrls.set(sf.name.toLowerCase(), URL.createObjectURL(sf));
      }
      return {
        meshFile: file,
        meshUrl: URL.createObjectURL(file),
        meshSideFileUrls,
        meshGeometry: null,
        meshMaterial: null,
        meshBbox: null,
        sceneTree: [],
        stage: 'mesh-loaded',
        uiPhase: 'rig',
        lockCamera: false,
        landmarks: {},
        landmarksConfirmed: false,
        fitResult: null,
        rawWeights: null,
        smoothWeights: null,
        progress: null,
        error: null,
        testAnimation: 'tpose' as TestAnimationMode,
      };
    });
  },

  setMeshGeometry: (geometry) => set({ meshGeometry: geometry }),

  setMeshMaterial: (material) => set({ meshMaterial: material }),

  setMeshBbox: (bbox) => set({ meshBbox: bbox }),

  setSceneTree: (sceneTree) => set({ sceneTree }),

  toggleSceneNode: (id) =>
    set((s) => ({
      sceneTree: toggleNodeInTree(s.sceneTree, id),
    })),

  soloSceneNode: (id) =>
    set((s) => ({
      sceneTree: soloNodeInTree(s.sceneTree, id),
    })),

  renameSceneNode: (id, name) =>
    set((s) => ({
      sceneTree: renameNodeInTree(s.sceneTree, id, name),
    })),

  setSelectedSceneNode: (id) => set({ selectedSceneNodeId: id }),

  setAllSceneNodesVisible: (visible) =>
    set((s) => ({
      sceneTree: s.sceneTree.map((n) => setSubtreeVisible(n, visible)),
    })),

  clearMesh: () => {
    set((s) => {
      if (s.meshUrl) URL.revokeObjectURL(s.meshUrl);
      for (const url of s.meshSideFileUrls.values()) URL.revokeObjectURL(url);
      return { ...DEFAULT_STATE };
    });
  },

  setRigTemplate: (t) => set({ rigTemplate: t }),

  // ── Landmarks ─────────────────────────────────────────────────────────────

  setLandmark: (id, pos) => {
    set((s) => {
      const nextLandmarks: Partial<Record<AnyLandmarkId, THREE.Vector3>> = { ...s.landmarks, [id]: pos };
      if (s.useSymmetry) {
        if (CENTER_LANDMARKS.has(id)) {
          nextLandmarks[id] = new THREE.Vector3(0, pos.y, pos.z);
        } else {
          const pairId = MIRROR_PAIR[id];
          if (pairId) {
            const existingPartner = s.landmarks[pairId];
            const partnerX =
              s.activeCameraView === 'side' && existingPartner
                ? existingPartner.x
                : -pos.x;
            nextLandmarks[pairId] = new THREE.Vector3(partnerX, pos.y, pos.z);
          }
        }
      }
      return {
        landmarks: nextLandmarks,
        landmarksConfirmed: false,
      };
    });
  },

  toggleOptionalGroup: (group) => {
    set((s) => {
      const exists = s.enabledOptionalGroups.includes(group);
      const groupDef = OPTIONAL_LANDMARK_GROUPS.find((g) => g.id === group);
      if (!groupDef) return s;

      if (exists) {
        const nextGroups = s.enabledOptionalGroups.filter((g) => g !== group);
        const nextLandmarks = { ...s.landmarks };
        for (const id of groupDef.landmarks) {
          delete nextLandmarks[id];
        }
        const activeCleared =
          s.activeLandmark && (groupDef.landmarks as readonly string[]).includes(s.activeLandmark)
            ? null
            : s.activeLandmark;
        return {
          enabledOptionalGroups: nextGroups,
          landmarks: nextLandmarks,
          activeLandmark: activeCleared,
        };
      }

      // Enabling: auto-seed initial positions from neighboring core landmarks if placed
      const nextGroups = [...s.enabledOptionalGroups, group];
      const nextLandmarks: Partial<Record<AnyLandmarkId, THREE.Vector3>> = { ...s.landmarks };
      const lm = s.landmarks;

      if (group === 'elbows') {
        if (!nextLandmarks.leftElbow && lm.leftShoulder && lm.leftWrist) {
          nextLandmarks.leftElbow = lm.leftShoulder.clone().lerp(lm.leftWrist, 0.5);
        }
        if (!nextLandmarks.rightElbow && lm.rightShoulder && lm.rightWrist) {
          nextLandmarks.rightElbow = lm.rightShoulder.clone().lerp(lm.rightWrist, 0.5);
        }
      } else if (group === 'knees') {
        if (!nextLandmarks.leftKnee && lm.leftHip && lm.leftAnkle) {
          nextLandmarks.leftKnee = lm.leftHip.clone().lerp(lm.leftAnkle, 0.5);
        }
        if (!nextLandmarks.rightKnee && lm.rightHip && lm.rightAnkle) {
          nextLandmarks.rightKnee = lm.rightHip.clone().lerp(lm.rightAnkle, 0.5);
        }
      } else if (group === 'chin') {
        if (!nextLandmarks.chin && lm.neckBase && lm.headTop) {
          nextLandmarks.chin = lm.neckBase.clone().lerp(lm.headTop, 0.32);
        }
      } else if (group === 'groin') {
        if (!nextLandmarks.groin && lm.leftHip && lm.rightHip) {
          const mid = lm.leftHip.clone().lerp(lm.rightHip, 0.5);
          const height = lm.headTop && lm.leftAnkle ? Math.abs(lm.headTop.y - lm.leftAnkle.y) : 1.7;
          mid.y -= height * 0.03;
          nextLandmarks.groin = mid;
        }
      }

      const activeIds = getActiveLandmarkIds(nextGroups);
      const nextActive = nextUnplacedLandmark(null, nextLandmarks, activeIds);
      return {
        enabledOptionalGroups: nextGroups,
        landmarks: nextLandmarks,
        activeLandmark: s.activeLandmark ?? nextActive,
      };
    });
  },

  clearLandmarks: () => {
    set({ landmarks: {}, landmarksConfirmed: false, activeLandmark: null, isDraggingLandmark: false });
  },

  deleteLandmark: (id) => {
    set((s) => {
      const nextLandmarks = { ...s.landmarks };
      delete nextLandmarks[id];
      if (s.useSymmetry) {
        const partner = MIRROR_PAIR[id];
        if (partner) delete nextLandmarks[partner];
      }
      return {
        landmarks: nextLandmarks,
        landmarksConfirmed: false,
        activeLandmark: id,
        isDraggingLandmark: false,
      };
    });
  },

  setActiveLandmark: (id) => {
    set({ activeLandmark: id });
  },

  setLandmarkMissFlash: (v) => set({ landmarkMissFlash: v }),

  setIsDraggingLandmark: (dragging) => {
    set({ isDraggingLandmark: dragging });
  },

  setUseSymmetry: (use) => {
    set({ useSymmetry: use });
  },

  setLandmarkMode: (mode) => {
    set({ landmarkMode: mode });
  },

  confirmLandmarks: () => {
    set((s) => ({
      landmarksConfirmed: isRigTemplateReady(s.rigTemplate, s.landmarks),
      stage: isRigTemplateReady(s.rigTemplate, s.landmarks) ? 'landmarks-ready' : s.stage,
    }));
  },

  // ── Pipeline results ──────────────────────────────────────────────────────

  setFitResult: (r) => set({ fitResult: r }),

  setRawWeights: (r) => set({ rawWeights: r }),

  setSmoothWeights: (r) => set({ smoothWeights: r }),

  // ── UI ────────────────────────────────────────────────────────────────────

  setStage: (s) => set({ stage: s }),

  setUiPhase: (phase) => set((s) => ({
    uiPhase: phase,
    ...(phase !== 'rig' ? { activeLandmark: null, isDraggingLandmark: false } : {}),
    ...(phase === 'preview' && !s.fitResult ? {} : {}),
    viewportShading: s.shadingUserOverridden
      ? s.viewportShading
      : phase === 'rig'
      ? 'solid'
      : phase === 'preview'
      ? 'material'
      : s.viewportShading,
  })),

  setLockCamera: (locked) => set({ lockCamera: locked }),

  setActiveCameraView: (activeCameraView) => set({ activeCameraView }),

  setEnableMagnifier: (enableMagnifier) => set({ enableMagnifier }),

  backToRig: () => set((s) => ({
    uiPhase: 'rig',
    stage: isRigTemplateReady(s.rigTemplate, s.landmarks) ? 'landmarks-ready' : s.meshUrl ? 'mesh-loaded' : 'idle',
    testAnimation: 'tpose' as TestAnimationMode,
    fitResult: null,
    rawWeights: null,
    smoothWeights: null,
    showWeightMap: false,
    progress: null,
    error: null,
    activeLandmark: null,
    isDraggingLandmark: false,
  })),

  setProgress: (p) => set({ progress: p }),

  setError: (e) => set((s) => {
    if (e === null) {
      if (s.stage !== 'error') return { error: null };
      return {
        error: null,
        stage: s.fitResult ? 'done' : s.meshUrl ? (isRigTemplateReady(s.rigTemplate, s.landmarks) ? 'landmarks-ready' : 'mesh-loaded') : 'idle',
      };
    }
    return { error: e, stage: 'error' };
  }),

  // ── Preview toggles ───────────────────────────────────────────────────────

  toggleSkeleton: () => set((s) => ({ showSkeleton: !s.showSkeleton })),

  toggleWeightMap: () => set((s) => ({ showWeightMap: !s.showWeightMap })),

  setSelectedWeightBone: (selectedWeightBone) => set({ selectedWeightBone }),

  setTestAnimation: (mode) => set({ testAnimation: mode }),

  setViewportShading: (viewportShading) =>
    set({ viewportShading, shadingUserOverridden: true }),

  // ── Options ───────────────────────────────────────────────────────────────

  setCharacterName: (n) => set({ characterName: n }),

  setExportTarget: (target) => set({ exportTarget: target }),

  // ── Weight Painting ──────────────────────────────────────────────
  setWeightPaintMode: (enabled) => set((s) => ({
    weightPaintMode: enabled,
    showWeightMap: enabled ? true : s.showWeightMap,
  })),

  setPaintBrushMode: (mode) => set({ paintBrushMode: mode }),

  setPaintBrushRadius: (r) => set({ paintBrushRadius: Math.max(0.005, r) }),

  setPaintBrushStrength: (s) => set({ paintBrushStrength: Math.max(0, Math.min(1, s)) }),

  setPaintMirror: (enabled) => set({ paintMirror: enabled }),

  touchWeights: () => set((s) => ({ weightsVersion: s.weightsVersion + 1 })),

  pushPaintUndo: (snapshot) => set((s) => ({
    paintUndoStack: [...s.paintUndoStack.slice(-19), snapshot],
  })),

  undoPaintStroke: () => {
    let popped: WeightSnapshot | null = null;
    set((s) => {
      if (s.paintUndoStack.length === 0) return s;
      popped = s.paintUndoStack[s.paintUndoStack.length - 1]!;
      return { paintUndoStack: s.paintUndoStack.slice(0, -1) };
    });
    return popped;
  },

  setBlendshapeOverride: (arkitName, modelKey) => set((s) => ({
    blendshapeOverrides: { ...s.blendshapeOverrides, [arkitName]: modelKey },
  })),

  clearBlendshapeOverrides: () => set({ blendshapeOverrides: {} }),

  setOption: (key, val) => set({ [key]: val } as Pick<RiggerState, typeof key>),

  // ── Reset ─────────────────────────────────────────────────────────────────

  reset: () => {
    set((s) => {
      if (s.meshUrl) URL.revokeObjectURL(s.meshUrl);
      for (const url of s.meshSideFileUrls.values()) URL.revokeObjectURL(url);
      return { ...DEFAULT_STATE };
    });
  },
}));
