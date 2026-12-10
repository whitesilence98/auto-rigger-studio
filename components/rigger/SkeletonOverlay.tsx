'use client';

import * as THREE from 'three';
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { FitResult } from '@/lib/rigger/templateFitter';
import { RIG_BONE_BY_NAME, type RigBoneName } from '@/lib/rigger/vrmSkeleton';
import { useRiggerStore } from '@/lib/rigger/store';

// ── OpenPose per-limb color palette ──────────────────────────────────────────

const BONE_COLOR_OVERRIDES: Partial<Record<string, string>> = {
  // Head & neck — magenta
  neck:           '#d946ef',
  head:           '#e838f5',
  leftEye:        '#f0abfc',
  rightEye:       '#f0abfc',
  jaw:            '#c026d3',

  // Spine — sky/royal blue
  hips:           '#2563eb',
  spine:          '#3b82f6',
  chest:          '#38bdf8',
  upperChest:     '#0ea5e9',

  // Right arm — orange → yellow
  rightShoulder:  '#ea580c',
  rightUpperArm:  '#f97316',
  rightLowerArm:  '#facc15',
  rightHand:      '#fde047',

  // Left arm — green → lime
  leftShoulder:   '#84cc16',
  leftUpperArm:   '#4ade80',
  leftLowerArm:   '#22c55e',
  leftHand:       '#16a34a',

  // Right leg — teal / cyan
  rightUpperLeg:  '#14b8a6',
  rightLowerLeg:  '#06b6d4',
  rightFoot:      '#22d3ee',
  rightToes:      '#2dd4bf',

  // Left leg — blue → purple
  leftUpperLeg:   '#3b82f6',
  leftLowerLeg:   '#6366f1',
  leftFoot:       '#8b5cf6',
  leftToes:       '#a855f7',
};

const REGION_FALLBACK_COLORS: Record<string, string> = {
  spine:       '#38bdf8',
  head:        '#e838f5',
  rightArm:    '#f97316',
  leftArm:     '#22c55e',
  rightLeg:    '#14b8a6',
  leftLeg:     '#6366f1',
  leftFinger:  '#2563eb',
  rightFinger: '#2563eb',
  secondary:   '#e879f9',
};

function openPoseColor(boneName: string): string {
  const override = BONE_COLOR_OVERRIDES[boneName];
  if (override) return override;
  const def = RIG_BONE_BY_NAME[boneName as RigBoneName];
  return REGION_FALLBACK_COLORS[def?.region ?? ''] ?? '#38bdf8';
}

function isFineBone(boneName: string): boolean {
  const region = RIG_BONE_BY_NAME[boneName as RigBoneName]?.region;
  return region === 'leftFinger' || region === 'rightFinger' || region === 'secondary';
}

// Reusable scratch math objects (zero per-frame allocations)
const _up     = new THREE.Vector3(0, 1, 0);
const _posA   = new THREE.Vector3();
const _posB   = new THREE.Vector3();
const _neckP  = new THREE.Vector3();
const _mid    = new THREE.Vector3();
const _dir    = new THREE.Vector3();
const _quat   = new THREE.Quaternion();
const _scale  = new THREE.Vector3();
const _mat    = new THREE.Matrix4();
const _color  = new THREE.Color();

// ── Props ────────────────────────────────────────────────────────────────────

interface SkeletonOverlayProps {
  fitResult: FitResult;
  visible: boolean;
  /** When true, reads live animated bone world positions every frame. */
  live?: boolean;
}

// ── Component ────────────────────────────────────────────────────────────────

export function SkeletonOverlay({ fitResult, visible, live = false }: SkeletonOverlayProps) {
  const { bones, root } = fitResult.built;
  const worldPositions = fitResult.worldPositions;

  const jointMeshRef = useRef<THREE.InstancedMesh>(null);
  const limbMeshRef  = useRef<THREE.InstancedMesh>(null);

  const headTopLandmark = useRiggerStore((s) => s.landmarks.headTop);

  // Precompute parent-child limb edges and per-instance colors
  const { edges, neckBone, headBone, crownLocalOffset, jointColors, limbColors, jointRadii, limbRadii } = useMemo(() => {
    const boneIndex = new Map<THREE.Bone, number>();
    const byName = new Map<string, THREE.Bone>();
    bones.forEach((b, idx) => {
      boneIndex.set(b, idx);
      byName.set(b.name, b);
    });

    const nBone = byName.get('neck') ?? null;
    const hBone = byName.get('head') ?? null;

    type EdgeDef = {
      kind: 'bone' | 'clavicle' | 'crown';
      child: THREE.Bone;
      parent: THREE.Bone;
      childName: string;
      parentName: string;
    };

    const edgeList: EdgeDef[] = [];
    for (const bone of bones) {
      const parent = bone.parent;
      if (!parent || !(parent instanceof THREE.Bone)) continue;
      if (!boneIndex.has(parent)) continue;
      const isClavicleBranch =
        nBone !== null &&
        (bone.name === 'leftShoulder' ||
          bone.name === 'rightShoulder' ||
          ((bone.name === 'leftUpperArm' || bone.name === 'rightUpperArm') &&
            parent.name !== 'leftShoulder' &&
            parent.name !== 'rightShoulder'));
      edgeList.push({
        kind: isClavicleBranch ? 'clavicle' : 'bone',
        child: bone,
        parent,
        childName: bone.name,
        parentName: parent.name,
      });
    }

    // Add visual head -> crown extension so the magenta head line connects to Crown
    let crownOffset: THREE.Vector3 | null = null;
    if (hBone) {
      const headW = worldPositions.get('head');
      const crownTarget = headTopLandmark ?? (headW ? new THREE.Vector3(headW.x, headW.y + 0.14, headW.z) : null);
      if (headW && crownTarget && crownTarget.y > headW.y + 0.005) {
        crownOffset = crownTarget.clone().sub(headW);
        edgeList.push({
          kind: 'crown',
          child: hBone,
          parent: hBone,
          childName: 'head',
          parentName: 'head',
        });
      }
    }

    const jColors = bones.map((b) => openPoseColor(b.name));
    const lColors = edgeList.map((e) => openPoseColor(e.childName));
    const jRadii  = bones.map((b) => (isFineBone(b.name) ? 0.0055 : 0.0135));
    const lRadii  = edgeList.map((e) => (isFineBone(e.childName) ? 0.003 : 0.0075));

    return {
      edges: edgeList,
      neckBone: nBone,
      headBone: hBone,
      crownLocalOffset: crownOffset,
      jointColors: jColors,
      limbColors: lColors,
      jointRadii: jRadii,
      limbRadii: lRadii,
    };
  }, [bones, worldPositions, headTopLandmark]);

  // Shared geometries & unlit always-on-top materials
  const resources = useMemo(() => {
    const sphereGeo   = new THREE.SphereGeometry(1, 10, 10);
    const cylinderGeo = new THREE.CylinderGeometry(1, 1, 1, 8);
    const jointMat    = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
      toneMapped: false,
    });
    const limbMat     = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.9,
      toneMapped: false,
    });
    return { sphereGeo, cylinderGeo, jointMat, limbMat };
  }, []);

  useEffect(() => {
    return () => {
      resources.sphereGeo.dispose();
      resources.cylinderGeo.dispose();
      resources.jointMat.dispose();
      resources.limbMat.dispose();
    };
  }, [resources]);

  // Apply instance colors whenever topology changes
  useEffect(() => {
    const jMesh = jointMeshRef.current;
    const lMesh = limbMeshRef.current;
    if (jMesh) {
      for (let i = 0; i < jointColors.length; i++) {
        _color.set(jointColors[i]);
        jMesh.setColorAt(i, _color);
      }
      if (jMesh.instanceColor) jMesh.instanceColor.needsUpdate = true;
    }
    if (lMesh) {
      for (let i = 0; i < limbColors.length; i++) {
        _color.set(limbColors[i]);
        lMesh.setColorAt(i, _color);
      }
      if (lMesh.instanceColor) lMesh.instanceColor.needsUpdate = true;
    }
  }, [jointColors, limbColors, visible]);

  // Helper to write all joint & limb matrices
  const syncMatrices = (useLiveWorld: boolean) => {
    const jMesh = jointMeshRef.current;
    const lMesh = limbMeshRef.current;
    if (!jMesh || !lMesh) return;

    if (useLiveWorld) {
      root.updateMatrixWorld(true);
    }

    // Update joint spheres
    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      if (useLiveWorld) {
        bone.getWorldPosition(_posA);
      } else {
        const p = worldPositions.get(bone.name as RigBoneName);
        if (!p) {
          _mat.makeScale(0, 0, 0);
          jMesh.setMatrixAt(i, _mat);
          continue;
        }
        _posA.copy(p);
      }
      const r = jointRadii[i];
      _quat.identity();
      _scale.set(r, r, r);
      _mat.compose(_posA, _quat, _scale);
      jMesh.setMatrixAt(i, _mat);
    }
    jMesh.instanceMatrix.needsUpdate = true;

    // Update limb cylinders
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      if (edge.kind === 'crown') {
        if (!headBone || !crownLocalOffset) {
          _mat.makeScale(0, 0, 0);
          lMesh.setMatrixAt(i, _mat);
          continue;
        }
        if (useLiveWorld) {
          headBone.getWorldPosition(_posA);
          headBone.getWorldQuaternion(_quat);
          _posB.copy(crownLocalOffset).applyQuaternion(_quat).add(_posA);
        } else {
          const pH = worldPositions.get('head');
          if (!pH) {
            _mat.makeScale(0, 0, 0);
            lMesh.setMatrixAt(i, _mat);
            continue;
          }
          _posA.copy(pH);
          _posB.copy(pH).add(crownLocalOffset);
        }
      } else if (useLiveWorld) {
        edge.parent.getWorldPosition(_posA);
        edge.child.getWorldPosition(_posB);
        if (edge.kind === 'clavicle' && neckBone) {
          neckBone.getWorldPosition(_neckP);
          _posA.copy(_neckP);
        }
      } else {
        const pA = worldPositions.get(edge.parentName as RigBoneName);
        const pB = worldPositions.get(edge.childName as RigBoneName);
        if (!pA || !pB) {
          _mat.makeScale(0, 0, 0);
          lMesh.setMatrixAt(i, _mat);
          continue;
        }
        _posA.copy(pA);
        _posB.copy(pB);
        if (edge.kind === 'clavicle') {
          const pN = worldPositions.get('neck');
          if (pN) _posA.copy(pN);
        }
      }

      _dir.subVectors(_posB, _posA);
      const len = _dir.length();
      if (len < 1e-5) {
        _mat.makeScale(0, 0, 0);
        lMesh.setMatrixAt(i, _mat);
        continue;
      }

      _mid.addVectors(_posA, _posB).multiplyScalar(0.5);
      _dir.divideScalar(len);
      _quat.setFromUnitVectors(_up, _dir);
      const r = limbRadii[i];
      _scale.set(r, len, r);
      _mat.compose(_mid, _quat, _scale);
      lMesh.setMatrixAt(i, _mat);
    }
    lMesh.instanceMatrix.needsUpdate = true;
  };

  // Sync once on mount / static update
  useEffect(() => {
    if (!visible) return;
    syncMatrices(live);
  });

  // Track animated bones every frame when live
  useFrame(() => {
    if (!visible || !live) return;
    syncMatrices(true);
  });

  if (!visible || bones.length === 0) return null;

  return (
    <group>
      <instancedMesh
        key={`limbs-${edges.length}`}
        ref={limbMeshRef}
        args={[resources.cylinderGeo, resources.limbMat, Math.max(1, edges.length)]}
        renderOrder={990}
        frustumCulled={false}
      />
      <instancedMesh
        key={`joints-${bones.length}`}
        ref={jointMeshRef}
        args={[resources.sphereGeo, resources.jointMat, bones.length]}
        renderOrder={991}
        frustumCulled={false}
      />
    </group>
  );
}
