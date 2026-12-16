'use client';

import * as THREE from 'three';
import { memo, useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { Html, Line } from '@react-three/drei';
import { useThree, useFrame, type ThreeEvent } from '@react-three/fiber';
import { useRiggerStore, MIRROR_PAIR, type AnyLandmarkId, type RigTemplate } from '@/lib/rigger/store';
import { fitSkeletonToLandmarks } from '@/lib/rigger/templateFitter';
import { fitQuadrupedSkeletonToLandmarks } from '@/lib/rigger/quadrupedFitter';
import { SkeletonOverlay } from '@/components/rigger/SkeletonOverlay';
import type { LandmarkId, LandmarkMap } from '@/lib/rigger/vrmSkeleton';
import { getActiveLandmarkIds } from '@/lib/rigger/vrmSkeleton';
import {
  QUADRUPED_LANDMARK_IDS,
  QUADRUPED_LANDMARK_META,
  areAllRequiredQuadrupedLandmarksSet,
  type QuadrupedLandmarkId,
  type QuadrupedLandmarkMap,
} from '@/lib/rigger/quadrupedLandmarks';
import type { LoupeState } from '@/components/rigger/MagnifierLoupe';
import { raycastVolumeCenter } from '@/lib/rigger/raycastVolume';

const LOUPE_HOLD_MS = 200;
const PRECISION_SENSITIVITY = 0.35;

export interface OrbitControlsLike {
  enabled: boolean;
  target: THREE.Vector3;
  update: () => void;
}

// ── Landmark metadata ────────────────────────────────────────────────────────

export const LANDMARK_META: Record<LandmarkId, { label: string; emoji: string; color: string }> = {
  headTop:       { label: 'Crown',       emoji: '👑', color: '#E838F5' },
  chin:          { label: 'Chin',        emoji: '🔵', color: '#F0ABFC' },
  neckBase:      { label: 'Neck Base',   emoji: '🔵', color: '#D946EF' },
  leftShoulder:  { label: 'L. Shoulder', emoji: '🔵', color: '#F97316' },
  rightShoulder: { label: 'R. Shoulder', emoji: '🔵', color: '#F97316' },
  leftElbow:     { label: 'L. Elbow',    emoji: '🔵', color: '#FACC15' },
  rightElbow:    { label: 'R. Elbow',    emoji: '🔵', color: '#FACC15' },
  leftWrist:     { label: 'L. Wrist',    emoji: '🔵', color: '#22C55E' },
  rightWrist:    { label: 'R. Wrist',    emoji: '🔵', color: '#22C55E' },
  leftHip:       { label: 'L. Hip',      emoji: '🔵', color: '#14B8A6' },
  rightHip:      { label: 'R. Hip',      emoji: '🔵', color: '#14B8A6' },
  groin:         { label: 'Groin',       emoji: '🔵', color: '#38BDF8' },
  leftKnee:      { label: 'L. Knee',     emoji: '🔵', color: '#3B82F6' },
  rightKnee:     { label: 'R. Knee',     emoji: '🔵', color: '#3B82F6' },
  leftAnkle:     { label: 'L. Ankle',    emoji: '🔵', color: '#8B5CF6' },
  rightAnkle:    { label: 'R. Ankle',    emoji: '🔵', color: '#8B5CF6' },
};

export { MIRROR_PAIR };

/** Picks the right metadata table for whichever template is active (ID sets never collide except `headTop`, which differs per template — hence a real branch, not a merged map). */
export function getLandmarkMeta(rigTemplate: RigTemplate, id: AnyLandmarkId): { label: string; emoji: string; color: string } {
  return rigTemplate === 'quadruped'
    ? QUADRUPED_LANDMARK_META[id as QuadrupedLandmarkId]
    : LANDMARK_META[id as LandmarkId];
}

const REGION_COLORS: Record<string, string> = {
  spine: '#38bdf8', head: '#e838f5',
  leftArm: '#22c55e', rightArm: '#f97316',
  leftLeg: '#6366f1', rightLeg: '#14b8a6',
  leftFinger: '#2563eb', rightFinger: '#2563eb',
  secondary: '#e879f9',
};

function regionColor(boneName: string): string {
  const def = RIG_BONE_BY_NAME[boneName as RigBoneName];
  return REGION_COLORS[def?.region ?? ''] ?? '#ffffff';
}

// ── Live skeleton preview (computed from current landmarks) ──────────────────

function LiveSkeletonPreview({
  rigTemplate,
  landmarks,
  includeSecondaryBones,
  requiredBonesOnly,
}: {
  rigTemplate: RigTemplate;
  landmarks: Partial<Record<AnyLandmarkId, THREE.Vector3>>;
  includeSecondaryBones: boolean;
  requiredBonesOnly: boolean;
}) {
  const count = Object.keys(landmarks).length;

  const preview = useMemo(() => {
    if (count < 2) return null;
    try {
      if (rigTemplate === 'quadruped') {
        // Quadruped has no auto-fill-missing-landmark preview (8 required markers
        // are structurally simple enough that a partial preview isn't worth the
        // guesswork the humanoid branch below does for its 16-point preset).
        if (!areAllRequiredQuadrupedLandmarksSet(landmarks)) return null;
        return fitQuadrupedSkeletonToLandmarks(landmarks as QuadrupedLandmarkMap, { requiredOnly: true });
      }
      const full = { ...landmarks } as LandmarkMap;
      const refY = landmarks.leftAnkle?.y ?? landmarks.rightAnkle?.y ?? 0;
      let refH =
        landmarks.headTop?.y ??
        (landmarks.neckBase ? landmarks.neckBase.y + 0.24 : refY + 1.7);
      if (!landmarks.headTop && refH <= refY + 0.3) {
        refH = refY + 1.7;
      }
      const height = Math.max(0.4, refH - refY);
      const midX =
        landmarks.headTop?.x ??
        landmarks.neckBase?.x ??
        landmarks.chin?.x ??
        landmarks.groin?.x ??
        0;
      const midZ =
        landmarks.neckBase?.z ??
        landmarks.headTop?.z ??
        landmarks.groin?.z ??
        0;

      const shoulderDx = landmarks.leftShoulder
        ? Math.max(0.08, Math.abs(landmarks.leftShoulder.x - midX))
        : landmarks.rightShoulder
        ? Math.max(0.08, Math.abs(landmarks.rightShoulder.x - midX))
        : height * 0.118;
      const hipDx = landmarks.leftHip
        ? Math.max(0.04, Math.abs(landmarks.leftHip.x - midX))
        : landmarks.rightHip
        ? Math.max(0.04, Math.abs(landmarks.rightHip.x - midX))
        : height * 0.068;
      const ankleDx = landmarks.leftAnkle
        ? Math.max(0.03, Math.abs(landmarks.leftAnkle.x - midX))
        : landmarks.rightAnkle
        ? Math.max(0.03, Math.abs(landmarks.rightAnkle.x - midX))
        : height * 0.062;

      if (!full.headTop)       full.headTop       = new THREE.Vector3(midX, refH, midZ);
      if (!full.neckBase)      full.neckBase      = new THREE.Vector3(midX, refY + height * 0.85, midZ);
      if (!full.leftShoulder)  full.leftShoulder  = new THREE.Vector3(midX + shoulderDx, refY + height * 0.81, midZ);
      if (!full.rightShoulder) full.rightShoulder = new THREE.Vector3(midX - shoulderDx, refY + height * 0.81, midZ);
      if (!full.leftHip)       full.leftHip       = new THREE.Vector3(midX + hipDx, refY + height * 0.52, midZ);
      if (!full.rightHip)      full.rightHip      = new THREE.Vector3(midX - hipDx, refY + height * 0.52, midZ);
      if (!full.leftAnkle)     full.leftAnkle     = new THREE.Vector3(midX + ankleDx, refY, midZ);
      if (!full.rightAnkle)    full.rightAnkle    = new THREE.Vector3(midX - ankleDx, refY, midZ);

      return fitSkeletonToLandmarks(full, {
        requiredOnly: requiredBonesOnly || !includeSecondaryBones,
        includeSecondaryBones: includeSecondaryBones && !requiredBonesOnly,
      });
    } catch {
      return null;
    }
  }, [landmarks, count, includeSecondaryBones, requiredBonesOnly, rigTemplate]);

  if (!preview) return null;

  return <SkeletonOverlay fitResult={preview} visible />;
}

// ── Single draggable Mixamo-style bullseye handle ────────────────────────────

interface CalloutLayout {
  side: 'left' | 'right';
  labelPos: THREE.Vector3;
  linePoints: THREE.Vector3[];
}

interface PeekState {
  isGhosted: boolean;
  /** Normalized 2D screen-space nudge direction (in camera right/up plane). */
  peekDirX: number;
  peekDirY: number;
}

const _projA = new THREE.Vector3();
const _projB = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();

interface HandleProps {
  id: AnyLandmarkId;
  rigTemplate: RigTemplate;
  position: THREE.Vector3;
  callout: CalloutLayout;
  targetMeshRef: React.RefObject<THREE.Mesh | null>;
  orbitControlsRef: React.RefObject<OrbitControlsLike | null>;
  peekMapRef: React.RefObject<Map<AnyLandmarkId, PeekState>>;
  isActive: boolean;
  isDraggingThis: boolean;
  onDragStateChange: (id: AnyLandmarkId | null, shiftHeld?: boolean) => void;
  onLoupeChange?: (state: LoupeState) => void;
}

const LandmarkHandle = memo(function LandmarkHandle({
  id,
  rigTemplate,
  position,
  callout,
  targetMeshRef,
  orbitControlsRef,
  peekMapRef,
  isActive,
  isDraggingThis,
  onDragStateChange,
  onLoupeChange,
}: HandleProps) {
  const setLandmark           = useRiggerStore((s) => s.setLandmark);
  const setActiveLandmark     = useRiggerStore((s) => s.setActiveLandmark);
  const setIsDraggingLandmark = useRiggerStore((s) => s.setIsDraggingLandmark);
  const { camera, gl, raycaster } = useThree();

  const billboardRef    = useRef<THREE.Group>(null);
  const discMatRef      = useRef<THREE.MeshBasicMaterial>(null);
  const ringMatRef      = useRef<THREE.MeshBasicMaterial>(null);
  const dotMatRef       = useRef<THREE.MeshBasicMaterial>(null);
  const draggingRef     = useRef(false);
  const hoveredRef      = useRef(false);
  const latestPosRef    = useRef(position.clone());
  const cleanupDragRef  = useRef<(() => void) | null>(null);

  const [hovered, setHovered] = useState(false);

  // Keep latest position ref current so window drag listener reads fresh anchor
  latestPosRef.current.copy(position);

  const { color, label } = getLandmarkMeta(rigTemplate, id);
  const emphasized = isActive || hovered || isDraggingThis;

  // Screen-consistent billboard orientation, size scaling, and far-side peek offset
  useFrame(() => {
    const group = billboardRef.current;
    if (!group) return;

    // Billboard ring toward camera so it never goes edge-on
    group.quaternion.copy(camera.quaternion);

    // Keep handle consistent ~28px on screen regardless of zoom level
    const dist = camera.position.distanceTo(latestPosRef.current);
    const baseScale = THREE.MathUtils.clamp(dist * 0.017, 0.012, 0.068);
    const boost = isDraggingThis ? 1.25 : hovered ? 1.16 : isActive ? 1.14 : 1.0;

    const peek = !emphasized ? peekMapRef.current?.get(id) : undefined;
    const isGhosted = Boolean(peek?.isGhosted);

    group.visible = !isGhosted;
    group.position.set(0, 0, 0);
    group.scale.setScalar(baseScale * boost);

    const alphaMult = isGhosted ? 0.4 : 1.0;
    if (discMatRef.current) {
      discMatRef.current.opacity = (isDraggingThis ? 0.35 : emphasized ? 0.24 : 0.55) * alphaMult;
    }
    if (ringMatRef.current) {
      ringMatRef.current.opacity = (emphasized ? 1.0 : 0.72) * alphaMult;
    }
    if (dotMatRef.current) {
      dotMatRef.current.opacity = 1.0 * alphaMult;
    }
  });

  // Ensure any active window drag listeners detach cleanly if unmounted mid-drag
  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      document.body.style.cursor = '';
    };
  }, []);

  const startDrag = useCallback(
    (clientX: number, clientY: number) => {
      // Tear down any previous drag defensively
      cleanupDragRef.current?.();

      draggingRef.current = true;
      setIsDraggingLandmark(true);
      setActiveLandmark(null);
      onDragStateChange(id, false);
      if (orbitControlsRef.current) orbitControlsRef.current.enabled = false;
      document.body.style.cursor = 'grabbing';

      // Axis-locked drag plane anchored at the marker's initial 3D position based on active camera view:
      // Front/Back -> X/Y (locks Z), Side -> Y/Z (locks X), Top -> X/Z (locks Y), Free -> camera-facing
      const activeView = useRiggerStore.getState().activeCameraView;
      const planeNormal = new THREE.Vector3();
      if (activeView === 'front' || activeView === 'back') {
        planeNormal.set(0, 0, 1);
      } else if (activeView === 'side') {
        planeNormal.set(1, 0, 0);
      } else if (activeView === 'top') {
        planeNormal.set(0, 1, 0);
      } else {
        camera.getWorldDirection(planeNormal);
      }

      const startPos = latestPosRef.current.clone();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, startPos);
      const hitTarget = new THREE.Vector3();
      const prevRawHit = startPos.clone();
      const currentWorldPos = startPos.clone();
      const constrainedPos = startPos.clone();
      const deltaVec = new THREE.Vector3();
      const ndc = new THREE.Vector2();
      let lastReportedShift = false;
      let hasPrevRawHit = false;
      let precisionActive = false;
      let lastClientX = clientX;
      let lastClientY = clientY;

      const emitLoupe = (active: boolean) => {
        const storedPos = useRiggerStore.getState().landmarks[id] ?? currentWorldPos;
        onLoupeChange?.({
          active,
          label,
          color,
          worldPos: storedPos.clone(),
          clientX: lastClientX,
          clientY: lastClientY,
        });
      };

      // Activate precision magnifier loupe + 0.35× micro-adjustment after >200ms hold/drag
      const loupeTimer = window.setTimeout(() => {
        if (!draggingRef.current || !useRiggerStore.getState().enableMagnifier) return;
        precisionActive = true;
        emitLoupe(true);
      }, LOUPE_HOLD_MS);

      const updateAtClientPos = (cx: number, cy: number, shiftKey: boolean) => {
        lastClientX = cx;
        lastClientY = cy;
        const rect = gl.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        ndc.set(
          ((cx - rect.left) / rect.width) * 2 - 1,
          -((cy - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(ndc, camera);

        if (shiftKey !== lastReportedShift) {
          lastReportedShift = shiftKey;
          onDragStateChange(id, shiftKey);
        }

        // Pure O(1) plane intersection (zero mesh raycasting)
        if (raycaster.ray.intersectPlane(plane, hitTarget)) {
          if (precisionActive && hasPrevRawHit) {
            deltaVec.subVectors(hitTarget, prevRawHit).multiplyScalar(PRECISION_SENSITIVITY);
            currentWorldPos.add(deltaVec);
          } else {
            currentWorldPos.copy(hitTarget);
          }
          prevRawHit.copy(hitTarget);
          hasPrevRawHit = true;

          // Strictly lock the orthogonal axis for orthographic/cardinal views
          if (activeView === 'front' || activeView === 'back') {
            currentWorldPos.z = startPos.z;
          } else if (activeView === 'side') {
            currentWorldPos.x = startPos.x;
          } else if (activeView === 'top') {
            currentWorldPos.y = startPos.y;
          }

          // Shift-drag: constrain movement to the dominant single axis
          constrainedPos.copy(currentWorldPos);
          if (shiftKey) {
            const dx = Math.abs(constrainedPos.x - startPos.x);
            const dy = Math.abs(constrainedPos.y - startPos.y);
            const dz = Math.abs(constrainedPos.z - startPos.z);
            if (activeView === 'front' || activeView === 'back') {
              if (dx >= dy) constrainedPos.y = startPos.y;
              else constrainedPos.x = startPos.x;
            } else if (activeView === 'side') {
              if (dy >= dz) constrainedPos.z = startPos.z;
              else constrainedPos.y = startPos.y;
            } else if (activeView === 'top') {
              if (dx >= dz) constrainedPos.z = startPos.z;
              else constrainedPos.x = startPos.x;
            } else {
              if (dx >= dy && dx >= dz) {
                constrainedPos.y = startPos.y;
                constrainedPos.z = startPos.z;
              } else if (dy >= dx && dy >= dz) {
                constrainedPos.x = startPos.x;
                constrainedPos.z = startPos.z;
              } else {
                constrainedPos.x = startPos.x;
                constrainedPos.y = startPos.y;
              }
            }
          }

          setLandmark(id, constrainedPos.clone());
          if (precisionActive) emitLoupe(true);
        }
      };

      // Do an initial sample in case pointer already moved slightly on click
      updateAtClientPos(clientX, clientY, false);

      // Coalesce high-frequency pointermove events to at most 1 update per animation frame
      let pendingRaf: number | null = null;
      let queuedMove: { x: number; y: number; shiftKey: boolean } | null = null;

      const handleWindowMove = (ev: PointerEvent) => {
        if (!draggingRef.current) return;
        ev.preventDefault();
        queuedMove = { x: ev.clientX, y: ev.clientY, shiftKey: ev.shiftKey };
        if (pendingRaf === null) {
          pendingRaf = window.requestAnimationFrame(() => {
            pendingRaf = null;
            if (!draggingRef.current || !queuedMove) return;
            const m = queuedMove;
            queuedMove = null;
            updateAtClientPos(m.x, m.y, m.shiftKey);
          });
        }
      };

      const finishDrag = () => {
        window.clearTimeout(loupeTimer);
        if (pendingRaf !== null) {
          window.cancelAnimationFrame(pendingRaf);
          pendingRaf = null;
        }
        queuedMove = null;
        window.removeEventListener('pointermove', handleWindowMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        cleanupDragRef.current = null;

        draggingRef.current = false;
        if (precisionActive) {
          precisionActive = false;
          emitLoupe(false);
        }
        setIsDraggingLandmark(false);
        onDragStateChange(null, false);
        const st = useRiggerStore.getState();
        const camAllowed = !(st.uiPhase === 'rig' && st.lockCamera);
        if (orbitControlsRef.current) {
          orbitControlsRef.current.enabled = camAllowed && !hoveredRef.current;
        }
        document.body.style.cursor = hoveredRef.current ? 'grab' : '';
      };

      cleanupDragRef.current = finishDrag;
      window.addEventListener('pointermove', handleWindowMove, { passive: false });
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    },
    [camera, color, gl.domElement, id, label, onDragStateChange, onLoupeChange, orbitControlsRef, raycaster, setActiveLandmark, setIsDraggingLandmark, setLandmark, targetMeshRef],
  );

  const onMeshPointerDown = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (billboardRef.current && !billboardRef.current.visible) return;
      e.stopPropagation();
      startDrag(e.clientX, e.clientY);
    },
    [startDrag],
  );

  const onHoverStart = useCallback(() => {
    if (billboardRef.current && !billboardRef.current.visible) return;
    hoveredRef.current = true;
    setHovered(true);
    if (!draggingRef.current) {
      if (orbitControlsRef.current) orbitControlsRef.current.enabled = false;
      document.body.style.cursor = 'grab';
    }
  }, [orbitControlsRef]);

  const onHoverEnd = useCallback(() => {
    hoveredRef.current = false;
    setHovered(false);
    if (!draggingRef.current) {
      const st = useRiggerStore.getState();
      const camAllowed = !(st.uiPhase === 'rig' && st.lockCamera);
      if (orbitControlsRef.current) orbitControlsRef.current.enabled = camAllowed;
      document.body.style.cursor = '';
    }
  }, [orbitControlsRef]);

  // Align label pill flush against the outer end of its horizontal leader line
  const pillTransform =
    callout.side === 'right'
      ? 'translate(0%, -50%)'
      : 'translate(-100%, -50%)';

  return (
    <group>
      {/* Camera-facing reticle at the joint position */}
      <group position={position}>
        <group ref={billboardRef}>
          {/* Generous invisible hit sphere — larger than visual ring so grabbing never misses */}
          <mesh
            renderOrder={1000}
            userData={{ landmarkHandleId: id }}
            onPointerDown={onMeshPointerDown}
            onPointerEnter={(e) => { e.stopPropagation(); onHoverStart(); }}
            onPointerLeave={() => onHoverEnd()}
          >
            <sphereGeometry args={[1.75, 12, 12]} />
            <meshBasicMaterial transparent opacity={0} depthTest={false} depthWrite={false} />
          </mesh>

          {/* Dark translucent reticle disc */}
          <mesh renderOrder={998}>
            <circleGeometry args={[0.92, 24]} />
            <meshBasicMaterial
              ref={discMatRef}
              color={emphasized ? color : '#09090b'}
              transparent
              opacity={isDraggingThis ? 0.35 : emphasized ? 0.24 : 0.55}
              depthTest={false}
              depthWrite={false}
            />
          </mesh>

          {/* Crisp outer ring (colored when active/hovered, subtle light gray at rest) */}
          <mesh renderOrder={999}>
            <ringGeometry args={[0.82, 1.0, 32]} />
            <meshBasicMaterial
              ref={ringMatRef}
              color={emphasized ? color : '#cbd5e1'}
              transparent
              opacity={emphasized ? 1.0 : 0.72}
              depthTest={false}
              depthWrite={false}
            />
          </mesh>

          {/* Precision colored center dot */}
          <mesh renderOrder={1000}>
            <circleGeometry args={[0.3, 16]} />
            <meshBasicMaterial ref={dotMatRef} color={color} transparent opacity={1} depthTest={false} depthWrite={false} />
          </mesh>
        </group>
      </group>

      {/* Invisible hit pill \u2014 preserves drag target without showing the label text */}
      <Html
        position={callout.labelPos}
        zIndexRange={isDraggingThis ? [100, 100] : hovered ? [80, 80] : [10, 40]}
        style={{
          pointerEvents: 'none',
          transform: pillTransform,
        }}
      >
        <div
          onPointerDown={(ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            setActiveLandmark(id);
            startDrag(ev.clientX, ev.clientY);
          }}
          onPointerEnter={() => onHoverStart()}
          onPointerLeave={() => onHoverEnd()}
          title={`Drag ${label} (hold Shift to snap to surface)`}
          style={{
            pointerEvents: 'auto',
            cursor: isDraggingThis ? 'grabbing' : 'grab',
            userSelect: 'none',
            touchAction: 'none',
            width: 22,
            height: 22,
          }}
        />
      </Html>
    </group>
  );
});

// ── Main component ───────────────────────────────────────────────────────────

interface LandmarkEditorProps {
  targetMeshRef: React.RefObject<THREE.Mesh | null>;
  orbitControlsRef: React.RefObject<OrbitControlsLike | null>;
  showLivePreview: boolean;
  onDraggingChange?: (draggingId: AnyLandmarkId | null, shiftHeld: boolean) => void;
  onLoupeChange?: (state: LoupeState) => void;
}

export function LandmarkEditor({
  targetMeshRef,
  orbitControlsRef,
  showLivePreview,
  onDraggingChange,
  onLoupeChange,
}: LandmarkEditorProps) {
  const rigTemplate           = useRiggerStore((s) => s.rigTemplate);
  const landmarks             = useRiggerStore((s) => s.landmarks);
  const enabledOptionalGroups = useRiggerStore((s) => s.enabledOptionalGroups);
  const activeLandmark        = useRiggerStore((s) => s.activeLandmark);
  const useSymmetry           = useRiggerStore((s) => s.useSymmetry);
  const meshBbox              = useRiggerStore((s) => s.meshBbox);
  const includeSecondaryBones = useRiggerStore((s) => s.includeSecondaryBones);
  const requiredBonesOnly     = useRiggerStore((s) => s.requiredBonesOnly);

  const [draggingId, setDraggingId] = useState<AnyLandmarkId | null>(null);
  const peekMapRef = useRef<Map<AnyLandmarkId, PeekState>>(new Map());
  const { camera, size } = useThree();

  const handleDragStateChange = useCallback(
    (id: AnyLandmarkId | null, shiftHeld = false) => {
      setDraggingId(id);
      onDraggingChange?.(id, shiftHeld);
    },
    [onDraggingChange],
  );

  const visibleLandmarkIds: readonly AnyLandmarkId[] = useMemo(
    () => (rigTemplate === 'quadruped' ? QUADRUPED_LANDMARK_IDS : getActiveLandmarkIds(enabledOptionalGroups)),
    [rigTemplate, enabledOptionalGroups],
  );

  const visibleLandmarks = useMemo(() => {
    const subset: Partial<Record<AnyLandmarkId, THREE.Vector3>> = {};
    for (const id of visibleLandmarkIds) {
      const pos = landmarks[id];
      if (pos) subset[id] = pos;
    }
    return subset;
  }, [landmarks, visibleLandmarkIds]);

  // Midline X used to fan left/right pill badges cleanly outward
  const midlineX = useMemo(() => {
    if (meshBbox) return (meshBbox.min.x + meshBbox.max.x) * 0.5;
    if (landmarks.headTop) return landmarks.headTop.x;
    return 0;
  }, [meshBbox, landmarks.headTop]);

  // Compute clean left/right callout columns with anti-overlap Y spacing & elbow leader lines
  const calloutMap = useMemo(() => {
    const map = new Map<AnyLandmarkId, CalloutLayout>();
    const halfWidth = meshBbox
      ? Math.max(0.32, (meshBbox.max.x - meshBbox.min.x) * 0.5)
      : 0.42;
    const height = meshBbox
      ? Math.max(0.5, meshBbox.max.y - meshBbox.min.y)
      : 1.7;
    const columnOffset = Math.max(halfWidth + 0.22, 0.58);
    const minGap = height * 0.062;

    const leftIds: Array<{ id: AnyLandmarkId; pos: THREE.Vector3 }> = [];
    const rightIds: Array<{ id: AnyLandmarkId; pos: THREE.Vector3 }> = [];

    for (const id of visibleLandmarkIds) {
      const pos = visibleLandmarks[id];
      if (!pos) continue;
      // Character's right-side joints (negative X) & chin go to viewer-left;
      // character's left-side joints (positive X) & center (Crown, Neck Base, Groin) go to viewer-right.
      const isViewerLeft =
        id.startsWith('right') || id === 'chin';
      if (isViewerLeft) {
        leftIds.push({ id, pos });
      } else {
        rightIds.push({ id, pos });
      }
    }

    const layoutColumn = (
      items: Array<{ id: AnyLandmarkId; pos: THREE.Vector3 }>,
      side: 'left' | 'right',
    ) => {
      // Sort top-to-bottom by Y
      const sorted = [...items].sort((a, b) => b.pos.y - a.pos.y);
      const labelYs = sorted.map((it) => it.pos.y);

      // Push overlapping labels downward so pills never collide
      for (let i = 1; i < labelYs.length; i++) {
        if (labelYs[i - 1] - labelYs[i] < minGap) {
          labelYs[i] = labelYs[i - 1] - minGap;
        }
      }

      const sideSign = side === 'right' ? 1 : -1;
      const labelX = midlineX + sideSign * columnOffset;

      sorted.forEach(({ id, pos }, idx) => {
        const labelY = labelYs[idx];
        const labelPos = new THREE.Vector3(labelX, labelY, pos.z);
        const needsElbow = Math.abs(labelY - pos.y) > 0.008;
        const linePoints: THREE.Vector3[] = needsElbow
          ? [
              pos.clone(),
              new THREE.Vector3(
                pos.x + sideSign * Math.min(0.1, Math.abs(labelX - pos.x) * 0.35),
                labelY,
                pos.z,
              ),
              labelPos,
            ]
          : [pos.clone(), labelPos];

        map.set(id, { side, labelPos, linePoints });
      });
    };

    layoutColumn(leftIds, 'left');
    layoutColumn(rightIds, 'right');
    return map;
  }, [meshBbox, midlineX, visibleLandmarkIds, visibleLandmarks]);

  // Detect overlapping L/R mirror pairs in screen space (e.g. Side view) and
  // mark the farther marker for a subtle peek offset + ghosting.
  useFrame(() => {
    const map = peekMapRef.current;
    map.clear();
    if (size.width <= 0 || size.height <= 0) return;

    const OVERLAP_PX = 36;
    for (const id of visibleLandmarkIds) {
      if (!id.startsWith('left')) continue;
      const partnerId = MIRROR_PAIR[id];
      if (!partnerId) continue;
      const posA = visibleLandmarks[id];
      const posB = visibleLandmarks[partnerId];
      if (!posA || !posB) continue;

      _projA.copy(posA).project(camera);
      _projB.copy(posB).project(camera);

      const dx = (_projA.x - _projB.x) * 0.5 * size.width;
      const dy = (_projA.y - _projB.y) * 0.5 * size.height;
      const screenDist = Math.hypot(dx, dy);
      if (screenDist >= OVERLAP_PX) continue;

      const distA = camera.position.distanceToSquared(posA);
      const distB = camera.position.distanceToSquared(posB);
      const farId = distA >= distB ? id : partnerId;

      // Nudge along the existing screen separation if non-zero, else upper-right diagonal
      let peekDirX = 0.85;
      let peekDirY = 0.52;
      if (screenDist > 2) {
        const sign = farId === id ? 1 : -1;
        peekDirX = (sign * dx) / screenDist;
        peekDirY = (sign * dy) / screenDist;
      }

      map.set(farId, { isGhosted: true, peekDirX, peekDirY });
    }
  });

  // Dashed horizontal link between active dragged handle and its mirrored partner
  const symmetryLine = useMemo(() => {
    if (!useSymmetry || !draggingId) return null;
    const partnerId = MIRROR_PAIR[draggingId];
    if (!partnerId) return null;
    const a = visibleLandmarks[draggingId];
    const b = visibleLandmarks[partnerId];
    if (!a || !b) return null;
    return { a, b, color: getLandmarkMeta(rigTemplate, draggingId).color };
  }, [draggingId, visibleLandmarks, useSymmetry]);

  return (
    <group>
      {/* Live skeleton preview — updates as landmarks are placed/dragged */}
      {showLivePreview && Object.keys(visibleLandmarks).length >= 2 && (
        <LiveSkeletonPreview
          rigTemplate={rigTemplate}
          landmarks={visibleLandmarks}
          includeSecondaryBones={includeSecondaryBones}
          requiredBonesOnly={requiredBonesOnly}
        />
      )}

      {/* Placed callout landmark handles */}
      {visibleLandmarkIds.map((id) => {
        if (draggingId && id !== draggingId && !(useSymmetry && MIRROR_PAIR[draggingId] === id)) {
          return null;
        }
        const pos = visibleLandmarks[id];
        const callout = calloutMap.get(id);
        if (!pos || !callout) return null;
        return (
          <LandmarkHandle
            key={id}
            id={id}
            rigTemplate={rigTemplate}
            position={pos}
            callout={callout}
            targetMeshRef={targetMeshRef}
            orbitControlsRef={orbitControlsRef}
            peekMapRef={peekMapRef}
            isActive={activeLandmark === id}
            isDraggingThis={draggingId === id}
            onDragStateChange={handleDragStateChange}
            onLoupeChange={onLoupeChange}
          />
        );
      })}
    </group>
  );
}
