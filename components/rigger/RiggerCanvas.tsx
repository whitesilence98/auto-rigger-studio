'use client';

import * as THREE from 'three';
import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, GizmoHelper, GizmoViewport, Environment, Lightformer } from '@react-three/drei';
import { GLTFLoader, OBJLoader, FBXLoader, MTLLoader, type MaterialCreator } from 'three-stdlib';
import { useRiggerStore, type SceneTreeNode, type AnyLandmarkId, suggestRigTemplate } from '@/lib/rigger/store';
import { SceneOutliner } from '@/components/rigger/SceneOutliner';
import { PhotoPosePanel, type VideoMediaState } from '@/components/rigger/PhotoPosePanel';
import { getActiveLandmarkIds, nextUnplacedLandmark, type LandmarkId, type VrmBoneName } from '@/lib/rigger/vrmSkeleton';
import { QUADRUPED_LANDMARK_IDS, nextUnplacedQuadrupedLandmark } from '@/lib/rigger/quadrupedLandmarks';
import { SkeletonOverlay } from '@/components/rigger/SkeletonOverlay';
import { LandmarkEditor, getLandmarkMeta, type OrbitControlsLike } from '@/components/rigger/LandmarkEditor';
import {
  MagnifierCapture,
  MagnifierLoupeHud,
  updateLoupeHudDom,
  type LoupeState,
  type LoupeDomHandles,
} from '@/components/rigger/MagnifierLoupe';
import { buildWeightHeatmapColors, buildBoneWeightHeatmapColors } from '@/lib/rigger/weightTransfer';
import { WeightInspectorPanel } from '@/components/rigger/WeightInspectorPanel';
import { BlendshapeMappingPanel } from '@/components/rigger/BlendshapeMappingPanel';
import { createRiggedSkinnedMesh } from '@/lib/rigger/exportRiggedGlb';
import {
  driveTestAnimation,
  captureRestPose,
  preloadGlbAnimations,
  ANIMATION_CATEGORIES,
  type TestAnimationMode,
} from '@/lib/rigger/testAnimations';
import {
  extractPoseFromImage,
  applyExtractedPose,
  applyPoseFrame,
  loadImageFromUrl,
  type ExtractedVrmPose,
  type PoseSolveOptions,
  type VideoPoseFrame,
} from '@/lib/rigger/imageToPose';
import { applyFaceFrame, detectFaceForImage, resetFaceSmoothing, type VideoFaceFrame } from '@/lib/rigger/faceTracking';
import { buildBlendshapeMapping } from '@/lib/rigger/blendshapeMap';
import { bakeAndMergeSceneMeshes, transformMeshGeometry } from '@/lib/rigger/normalizeMesh';
import { raycastVolumeCenter } from '@/lib/rigger/raycastVolume';
import {
  VIEWPORT_SHADING_MODES,
  applyViewportShadingToMesh,
  registerOriginalMeshMaterial,
  type ViewportShadingMode,
} from '@/lib/rigger/viewportShading';
import { buildVertexGrid } from '@/lib/rigger/meshBvh';
import { buildAdjacency } from '@/lib/rigger/heatDiffusion';
import {
  applyPaintAtPoint,
  captureWeightSnapshot,
  restoreWeightSnapshot,
  type PaintStroke,
} from '@/lib/rigger/weightPaint';

type CameraViewPreset = 'front' | 'side' | 'back' | 'top' | 'fit';

// ─────────────────────────────────────────────────────────────────────────────
// Subtle radial-fading dot-matrix floor plane
// ─────────────────────────────────────────────────────────────────────────────

function DotMatrixFloor() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uDotColor: { value: new THREE.Color('#94A3B8') },
          uSpacing: { value: 0.16 },
          uDotRadius: { value: 0.011 },
          uDotFadeRadius: { value: 3.8 },
          uDotMaxOpacity: { value: 0.42 },
        },
        vertexShader: /* glsl */ `
          varying vec3 vWorldPos;
          void main() {
            vec4 worldPos = modelMatrix * vec4(position, 1.0);
            vWorldPos = worldPos.xyz;
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uDotColor;
          uniform float uSpacing;
          uniform float uDotRadius;
          uniform float uDotFadeRadius;
          uniform float uDotMaxOpacity;
          varying vec3 vWorldPos;

          void main() {
            vec2 coord = vWorldPos.xz;
            float radialDist = length(coord);

            vec2 cell = fract(coord / uSpacing + 0.5) - 0.5;
            float distToDot = length(cell * uSpacing);
            float aa = max(fwidth(distToDot), 0.0018);
            float dotMask = 1.0 - smoothstep(uDotRadius - aa, uDotRadius + aa, distToDot);
            float dotFade = 1.0 - smoothstep(0.25, uDotFadeRadius, radialDist);
            float alpha = dotMask * dotFade * dotFade * uDotMaxOpacity;

            if (alpha < 0.003) discard;
            gl_FragColor = vec4(uDotColor, alpha);
          }
        `,
      }),
    [],
  );

  useEffect(() => {
    return () => material.dispose();
  }, [material]);

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.002, 0]} renderOrder={-1}>
      <planeGeometry args={[12, 12]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Inner 3D Scene
// ─────────────────────────────────────────────────────────────────────────────

/** Cyan wireframe outline drawn over the Scene Outliner's selected mesh,
 * matching its world transform. Rig phase only — raw scene meshes don't
 * move once loaded, so reading the transform on select is enough. */
function SceneOutlinerHighlight({
  rawMeshesById,
  nodeId,
}: {
  rawMeshesById: React.MutableRefObject<Map<string, THREE.Mesh>>;
  nodeId: string;
}) {
  const mesh = rawMeshesById.current.get(nodeId);
  if (!mesh) return null;
  return (
    <mesh
      geometry={mesh.geometry}
      position={mesh.getWorldPosition(new THREE.Vector3())}
      quaternion={mesh.getWorldQuaternion(new THREE.Quaternion())}
      scale={mesh.getWorldScale(new THREE.Vector3())}
      renderOrder={999}
    >
      <meshBasicMaterial color="#38bdf8" wireframe depthTest={false} transparent opacity={0.9} />
    </mesh>
  );
}

interface SceneContentProps {
  cameraSnapRef: React.MutableRefObject<((preset: CameraViewPreset) => void) | null>;
  zoomToNodeRef: React.MutableRefObject<((nodeId: string) => void) | null>;
  meshTransformRef: React.MutableRefObject<((axis: 'x' | 'y' | 'z', deg: number) => void) | null>;
  undoPaintRef: React.MutableRefObject<(() => void) | null>;
  onDraggingChange: (id: AnyLandmarkId | null, shiftHeld: boolean) => void;
  onLoupeChange: (state: LoupeState) => void;
  loupeRef: React.MutableRefObject<LoupeState>;
  canvas2dRef: React.RefObject<HTMLCanvasElement | null>;
  photoPose: ExtractedVrmPose | null;
  videoPoseRef: React.MutableRefObject<VideoPoseFrame | null>;
  videoFaceRef: React.MutableRefObject<VideoFaceFrame | null>;
  photoFaceVersion: number;
  hasVideoMedia: boolean;
  photoPoseOptions: PoseSolveOptions;
  onUnmatchedBlendshapesChange: (keys: string[]) => void;
}

function SceneContent({ cameraSnapRef, zoomToNodeRef, meshTransformRef, undoPaintRef, onDraggingChange, onLoupeChange, loupeRef, canvas2dRef, photoPose, videoPoseRef, videoFaceRef, photoFaceVersion, hasVideoMedia, photoPoseOptions, onUnmatchedBlendshapesChange }: SceneContentProps) {
  const meshUrl         = useRiggerStore((s) => s.meshUrl);
  const meshFile        = useRiggerStore((s) => s.meshFile);
  const meshSideFileUrls = useRiggerStore((s) => s.meshSideFileUrls);
  const meshBbox        = useRiggerStore((s) => s.meshBbox);
  const stage           = useRiggerStore((s) => s.stage);
  const uiPhase         = useRiggerStore((s) => s.uiPhase);
  const lockCamera      = useRiggerStore((s) => s.lockCamera);
  const setActiveCameraView = useRiggerStore((s) => s.setActiveCameraView);
  const fitResult       = useRiggerStore((s) => s.fitResult);
  const showSkeleton       = useRiggerStore((s) => s.showSkeleton);
  const showWeightMap      = useRiggerStore((s) => s.showWeightMap);
  const selectedWeightBone = useRiggerStore((s) => s.selectedWeightBone);
  const viewportShading    = useRiggerStore((s) => s.viewportShading);
  const smoothWeights   = useRiggerStore((s) => s.smoothWeights);
  const rawWeights      = useRiggerStore((s) => s.rawWeights);
  const testAnimation   = useRiggerStore((s) => s.testAnimation);
  const weightPaintMode   = useRiggerStore((s) => s.weightPaintMode);
  const paintBrushMode    = useRiggerStore((s) => s.paintBrushMode);
  const paintBrushRadius  = useRiggerStore((s) => s.paintBrushRadius);
  const paintBrushStrength = useRiggerStore((s) => s.paintBrushStrength);
  const paintMirror       = useRiggerStore((s) => s.paintMirror);
  const weightsVersion    = useRiggerStore((s) => s.weightsVersion);
  const touchWeights      = useRiggerStore((s) => s.touchWeights);
  const pushPaintUndo     = useRiggerStore((s) => s.pushPaintUndo);
  const undoPaintStroke   = useRiggerStore((s) => s.undoPaintStroke);
  const isDraggingLandmark = useRiggerStore((s) => s.isDraggingLandmark);
  const activeLandmark  = useRiggerStore((s) => s.activeLandmark);
  const setLandmark     = useRiggerStore((s) => s.setLandmark);
  const setActiveLandmark = useRiggerStore((s) => s.setActiveLandmark);
  const clearLandmarks  = useRiggerStore((s) => s.clearLandmarks);
  const setStage        = useRiggerStore((s) => s.setStage);
  const setMeshGeometry = useRiggerStore((s) => s.setMeshGeometry);
  const setMeshMaterial = useRiggerStore((s) => s.setMeshMaterial);
  const setMeshBbox     = useRiggerStore((s) => s.setMeshBbox);
  const sceneTree       = useRiggerStore((s) => s.sceneTree);
  const setSceneTree    = useRiggerStore((s) => s.setSceneTree);
  const selectedSceneNodeId = useRiggerStore((s) => s.selectedSceneNodeId);
  const setError        = useRiggerStore((s) => s.setError);
  const landmarks       = useRiggerStore((s) => s.landmarks);
  const rigTemplate     = useRiggerStore((s) => s.rigTemplate);
  const setRigTemplate  = useRiggerStore((s) => s.setRigTemplate);
  const setLandmarkMissFlash = useRiggerStore((s) => s.setLandmarkMissFlash);

  const { camera, gl, raycaster } = useThree();
  const orbitControlsRef = useRef<OrbitControlsLike | null>(null);
  const [loadedObject, setLoadedObject] = useState<THREE.Object3D | null>(null);
  const primaryMeshRef = useRef<THREE.Mesh | null>(null);
  const rawSceneRef    = useRef<THREE.Object3D | null>(null);
  const rawMeshesById  = useRef<Map<string, THREE.Mesh>>(new Map());
  const pendingPoint = useRef<THREE.Vector3 | null>(null);
  const [ghost, setGhost] = useState<THREE.Vector3 | null>(null);

  // ── Camera snap presets (Mixamo Front / Side / Back / Fit) ─────────────────
  const snapCamera = useCallback(
    (preset: CameraViewPreset, boxOverride?: THREE.Box3 | null) => {
      const bb = boxOverride ?? meshBbox;
      const center = bb ? bb.getCenter(new THREE.Vector3()) : new THREE.Vector3(0, 0.85, 0);
      const size   = bb ? bb.getSize(new THREE.Vector3())   : new THREE.Vector3(0.6, 1.7, 0.4);
      const span   = Math.max(size.y, size.x * 0.85, 0.6);
      const dist   = span * 1.7;

      const controls = orbitControlsRef.current;
      if (preset === 'front') {
        camera.position.set(center.x, center.y + size.y * 0.03, center.z + dist);
        setActiveCameraView('front');
      } else if (preset === 'back') {
        camera.position.set(center.x, center.y + size.y * 0.03, center.z - dist);
        setActiveCameraView('back');
      } else if (preset === 'side') {
        camera.position.set(center.x + dist, center.y + size.y * 0.03, center.z);
        setActiveCameraView('side');
      } else if (preset === 'top') {
        camera.position.set(center.x, center.y + dist, center.z + 0.001);
        setActiveCameraView('top');
      } else {
        // Fit: keep current viewing angle, re-center & scale distance to bbox
        const prevTarget = controls ? controls.target : center;
        const dir = camera.position.clone().sub(prevTarget);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0.05, 1);
        dir.normalize();
        camera.position.copy(center).addScaledVector(dir, dist);
      }

      if (controls) {
        controls.target.copy(center);
        controls.update();
      } else {
        camera.lookAt(center);
      }
    },
    [camera, meshBbox],
  );

  useEffect(() => {
    cameraSnapRef.current = (preset) => snapCamera(preset);
    return () => { cameraSnapRef.current = null; };
  }, [cameraSnapRef, snapCamera]);

  // ── Zoom-to-node (Scene Outliner 🔍 button): frame the camera on one mesh's bbox ──
  useEffect(() => {
    zoomToNodeRef.current = (nodeId) => {
      const mesh = rawMeshesById.current.get(nodeId);
      if (!mesh) return;
      const box = new THREE.Box3().setFromObject(mesh);
      if (box.isEmpty()) return;
      snapCamera('fit', box);
    };
    return () => { zoomToNodeRef.current = null; };
  }, [zoomToNodeRef, snapCamera]);

  useEffect(() => {
    meshTransformRef.current = (axis, deg) => {
      const mesh = primaryMeshRef.current;
      if (!mesh || stage === 'rigging' || stage === 'done') return;
      const bb = transformMeshGeometry(mesh, axis, (deg * Math.PI) / 180);
      clearLandmarks();
      setStage('mesh-loaded');
      setMeshBbox(bb);
      snapCamera('front', bb);
    };
    return () => { meshTransformRef.current = null; };
  }, [meshTransformRef, stage, clearLandmarks, setStage, setMeshBbox, snapCamera]);

  // ── Skinned mesh for animation preview ────────────────────────────────────
  const restQuatsRef = useRef<Map<VrmBoneName, THREE.Quaternion>>(new Map());
  const boneMapRef   = useRef<Map<VrmBoneName, THREE.Bone>>(new Map());
  const weights = smoothWeights || rawWeights;
  const skinnedMesh = useMemo(() => {
    if (!fitResult || !weights || !primaryMeshRef.current?.geometry) return null;
    const geo = primaryMeshRef.current.geometry;
    const mat = useRiggerStore.getState().meshMaterial ?? primaryMeshRef.current.material ?? new THREE.MeshStandardMaterial({ color: 0xcccccc });
    // Force every bone back to its true rest pose before (re)binding — a live
    // test animation (walk/run/idle) may be mid-pose when weight sliders
    // trigger a rebuild, and calculateInverses() would otherwise bake that
    // mid-animation pose as the new bind pose, warping skin vs. skeleton.
    if (boneMapRef.current.size > 0 && restQuatsRef.current.size > 0) {
      driveTestAnimation(boneMapRef.current, restQuatsRef.current, 'tpose', 0);
      fitResult.built.root.updateMatrixWorld(true);
    }
    const sm = createRiggedSkinnedMesh(geo, mat, fitResult, weights);
    registerOriginalMeshMaterial(sm, mat);
    return sm;
    // Rebuild/rebind only when `fitResult` changes, or when `weights` first
    // becomes available for it (null -> non-null, right after rigging).
    // Later weight-slider updates (still non-null) do NOT retrigger this —
    // the effect below patches skinIndex/skinWeight in place instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitResult, Boolean(weights)]);

  // Live weight-slider updates (Diffusion Passes / Smoothing Blend): patch the
  // existing SkinnedMesh's skinIndex/skinWeight attributes in place instead of
  // rebuilding + rebinding the skeleton, so the live pose/animation and
  // skeleton overlay no longer snap/jump every time a slider moves.
  useEffect(() => {
    if (!skinnedMesh || !weights) return;
    const skinIndexAttr  = skinnedMesh.geometry.getAttribute('skinIndex')  as THREE.BufferAttribute | undefined;
    const skinWeightAttr = skinnedMesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (!skinIndexAttr || !skinWeightAttr) return;
    if (skinIndexAttr.count !== weights.vertexCount) return;
    (skinIndexAttr.array as Uint16Array).set(weights.skinIndex);
    (skinWeightAttr.array as Float32Array).set(weights.skinWeight);
    skinIndexAttr.needsUpdate = true;
    skinWeightAttr.needsUpdate = true;
  }, [skinnedMesh, weights]);

  // ── Facial blendshape mapping (dynamic/arbitrary uploaded model morph target names) ──
  const blendshapeOverrides = useRiggerStore((s) => s.blendshapeOverrides);
  const blendshapeAutoInfo = useMemo(() => {
    const dict = skinnedMesh?.morphTargetDictionary;
    if (!dict) return { mapping: new Map<string, string>(), unmatchedModelKeys: [] as string[] };
    return buildBlendshapeMapping(dict);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skinnedMesh]);
  const blendshapeMapping = useMemo(() => {
    const merged = new Map(blendshapeAutoInfo.mapping);
    for (const [arkitName, modelKey] of Object.entries(blendshapeOverrides)) {
      merged.set(arkitName, modelKey);
    }
    return merged;
  }, [blendshapeAutoInfo, blendshapeOverrides]);
  const overriddenModelKeys = useMemo(() => new Set(Object.values(blendshapeOverrides)), [blendshapeOverrides]);
  const unmatchedBlendshapeKeys = useMemo(
    () => blendshapeAutoInfo.unmatchedModelKeys.filter((k) => !overriddenModelKeys.has(k)),
    [blendshapeAutoInfo, overriddenModelKeys],
  );

  useEffect(() => {
    void preloadGlbAnimations();
  }, []);

  // Capture rest pose quaternions once when skinnedMesh is built
  useEffect(() => {
    if (!fitResult || !skinnedMesh) return;
    boneMapRef.current = fitResult.built.boneMap as Map<VrmBoneName, THREE.Bone>;
    restQuatsRef.current = captureRestPose(boneMapRef.current);
  }, [fitResult, skinnedMesh]);

  // Immediately apply static poses (T-pose reset or MediaPipe Photo Pose)
  useEffect(() => {
    if (!fitResult || restQuatsRef.current.size === 0) return;
    if (testAnimation === 'tpose') {
      driveTestAnimation(boneMapRef.current, restQuatsRef.current, 'tpose', 0);
      fitResult.built.root.updateMatrixWorld(true);
    } else if (testAnimation === 'photo' && photoPose) {
      applyExtractedPose(boneMapRef.current, restQuatsRef.current, photoPose, photoPoseOptions);
      if (videoFaceRef.current) {
        applyFaceFrame(boneMapRef.current, restQuatsRef.current, skinnedMesh, videoFaceRef.current, photoPoseOptions, 1, blendshapeMapping);
      }
      fitResult.built.root.updateMatrixWorld(true);
    }
  }, [testAnimation, fitResult, photoPose, photoPoseOptions, photoFaceVersion, blendshapeMapping]);

  // Animation loop
  useFrame(({ clock }) => {
    if (stage !== 'done' || !skinnedMesh || !fitResult || restQuatsRef.current.size === 0) return;
    if (testAnimation === 'tpose') return;
    if (testAnimation === 'photo') {
      if (hasVideoMedia && videoPoseRef.current) {
        const alpha = (photoPoseOptions.smooth ?? true) ? 0.35 : 1;
        applyPoseFrame(
          boneMapRef.current,
          restQuatsRef.current,
          videoPoseRef.current.worldLandmarks,
          photoPoseOptions,
          alpha,
        );
        if (videoFaceRef.current) {
          applyFaceFrame(
            boneMapRef.current,
            restQuatsRef.current,
            skinnedMesh,
            videoFaceRef.current,
            photoPoseOptions,
            alpha,
            blendshapeMapping,
          );
        }
        fitResult.built.root.updateMatrixWorld(true);
      }
      return;
    }
    driveTestAnimation(boneMapRef.current, restQuatsRef.current, testAnimation, clock.getElapsedTime());
    fitResult.built.root.updateMatrixWorld(true);
  });

  // ── Load Mesh ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!meshUrl) {
      rawSceneRef.current = null;
      rawMeshesById.current.clear();
      setSceneTree([]);
      setLoadedObject(null);
      primaryMeshRef.current = null;
      setMeshGeometry(null);
      setMeshMaterial(null);
      setMeshBbox(null);
      return;
    }

    const lowerName = meshFile?.name.toLowerCase() ?? '';
    const isObj = lowerName.endsWith('.obj');
    const isFbx = lowerName.endsWith('.fbx');
    let isCancelled = false;

    if (isObj) {
      // OBJ textures live in a separate .mtl file (+ referenced image files).
      // Resolve any such reference against the uploaded side files via a
      // LoadingManager URL modifier, so textures actually apply instead of
      // falling back to a flat gray material.
      const manager = new THREE.LoadingManager();
      manager.setURLModifier((url) => {
        const base = url.split('/').pop()?.split('\\').pop()?.toLowerCase() ?? '';
        return meshSideFileUrls.get(base) ?? url;
      });

      const mtlEntry = [...meshSideFileUrls.entries()].find(([name]) => name.endsWith('.mtl'));
      const loadObjWithMaterials = (materialCreator?: MaterialCreator) => {
        const objLoader = new OBJLoader(manager);
        if (materialCreator) objLoader.setMaterials(materialCreator);
        objLoader.load(
          meshUrl,
          (obj) => { if (!isCancelled) processLoadedScene(obj); },
          undefined,
          (err) => { if (!isCancelled) setError(`OBJ load failed: ${err instanceof Error ? err.message : String(err)}`); },
        );
      };

      if (mtlEntry) {
        new MTLLoader(manager).load(
          mtlEntry[1],
          (materialCreator) => { if (!isCancelled) loadObjWithMaterials(materialCreator); },
          undefined,
          () => { if (!isCancelled) loadObjWithMaterials(); },
        );
      } else {
        loadObjWithMaterials();
      }
    } else if (isFbx) {
      new FBXLoader().load(
        meshUrl,
        (fbx) => {
          if (isCancelled) return;
          // Auto-convert cm-authored FBX (e.g. 170 units tall) to meters (~1.7m)
          const rawBox = new THREE.Box3().setFromObject(fbx);
          const rawHeight = rawBox.max.y - rawBox.min.y;
          if (rawHeight > 10) {
            fbx.scale.multiplyScalar(0.01);
            fbx.updateMatrixWorld(true);
          }
          processLoadedScene(fbx);
        },
        undefined,
        (err) => { if (!isCancelled) setError(`FBX load failed: ${err instanceof Error ? err.message : String(err)}`); },
      );
    } else {
      new GLTFLoader().load(
        meshUrl,
        (gltf) => { if (!isCancelled) processLoadedScene(gltf.scene || gltf.scenes[0]); },
        undefined,
        (err) => { if (!isCancelled) setError(`GLB load failed: ${err instanceof Error ? err.message : String(err)}`); },
      );
    }

    function processLoadedScene(scene: THREE.Object3D) {
      rawSceneRef.current = scene;
      const byId = new Map<string, THREE.Mesh>();
      let meshCounter = 0;

      const buildTreeNode = (obj: THREE.Object3D): SceneTreeNode | null => {
        const asMesh = obj as THREE.Mesh;
        if (asMesh.isMesh) {
          const pos = asMesh.geometry?.getAttribute('position');
          if (!pos || pos.count === 0) return null;
          meshCounter += 1;
          const triCount = asMesh.geometry.index
            ? Math.floor(asMesh.geometry.index.count / 3)
            : Math.floor(pos.count / 3);
          byId.set(asMesh.uuid, asMesh);
          const mat = Array.isArray(asMesh.material) ? asMesh.material[0] : asMesh.material;
          const textureCount = mat
            ? (['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap'] as const)
                .filter((slot) => Boolean((mat as unknown as Record<string, unknown>)[slot])).length
            : 0;
          return {
            id: asMesh.uuid,
            name: asMesh.name?.trim() || `Mesh ${meshCounter}`,
            kind: 'mesh',
            triangles: triCount,
            visible: asMesh.visible,
            children: [],
            materialName: mat?.name?.trim() || undefined,
            textureCount,
          };
        }

        const childNodes: SceneTreeNode[] = [];
        for (const child of obj.children) {
          const built = buildTreeNode(child);
          if (built) childNodes.push(built);
        }
        if (childNodes.length === 0) return null;

        // Unwrap unnamed pass-through wrapper nodes with a single child
        if (!obj.name?.trim() && childNodes.length === 1 && obj !== scene) {
          return childNodes[0];
        }

        const totalTris = childNodes.reduce((sum, c) => sum + c.triangles, 0);
        return {
          id: obj.uuid,
          name: obj.name?.trim() || (obj === scene ? (meshFile?.name || 'Scene') : 'Group'),
          kind: 'group',
          triangles: totalTris,
          visible: childNodes.some((c) => c.visible),
          children: childNodes,
        };
      };

      const rootNode = buildTreeNode(scene);
      rawMeshesById.current = byId;
      setSceneTree(rootNode ? [rootNode] : []);

      const merged = bakeAndMergeSceneMeshes(scene);
      if (!merged) { setError('No mesh geometry found in uploaded file.'); return; }
      const geom = merged.geometry;
      geom.computeBoundingBox();
      primaryMeshRef.current?.geometry.dispose();
      primaryMeshRef.current = merged;
      registerOriginalMeshMaterial(merged, merged.material);
      const bb = geom.boundingBox?.clone() ?? new THREE.Box3().setFromObject(merged);
      setMeshGeometry(geom);
      setMeshMaterial(merged.material);
      setMeshBbox(bb);
      setRigTemplate(suggestRigTemplate(bb));
      setLoadedObject(merged);
      snapCamera('front', bb);
    }

    return () => {
      isCancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meshUrl, meshFile, meshSideFileUrls, setError, setMeshBbox, setMeshGeometry, setSceneTree]);

  // ── Re-bake merged mesh whenever Scene Outliner visibility toggles ─────────
  const flatMeshVisibility = useMemo(() => {
    const out: Array<{ id: string; visible: boolean }> = [];
    const walk = (nodes: SceneTreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'mesh') out.push({ id: n.id, visible: n.visible });
        if (n.children.length > 0) walk(n.children);
      }
    };
    walk(sceneTree);
    return out;
  }, [sceneTree]);

  const propsVisSignature = useMemo(
    () => flatMeshVisibility.map((p) => (p.visible ? '1' : '0')).join(''),
    [flatMeshVisibility],
  );
  const lastAppliedSigRef = useRef<string>('');

  useEffect(() => {
    const rawScene = rawSceneRef.current;
    if (!rawScene || flatMeshVisibility.length === 0) {
      lastAppliedSigRef.current = '';
      return;
    }
    if (lastAppliedSigRef.current === '') {
      // Initial load already baked the mesh
      lastAppliedSigRef.current = propsVisSignature;
      return;
    }
    if (lastAppliedSigRef.current === propsVisSignature) return;
    lastAppliedSigRef.current = propsVisSignature;

    for (const prop of flatMeshVisibility) {
      const m = rawMeshesById.current.get(prop.id);
      if (m) m.visible = prop.visible;
    }

    const merged = bakeAndMergeSceneMeshes(rawScene);
    primaryMeshRef.current?.geometry.dispose();
    if (!merged) {
      primaryMeshRef.current = null;
      setMeshGeometry(null);
      setMeshMaterial(null);
      setMeshBbox(null);
      setLoadedObject(null);
      return;
    }

    const geom = merged.geometry;
    geom.computeBoundingBox();
    primaryMeshRef.current = merged;
    const bb = geom.boundingBox?.clone() ?? new THREE.Box3().setFromObject(merged);
    setMeshGeometry(geom);
    setMeshMaterial(merged.material);
    setMeshBbox(bb);
    setLoadedObject(merged);
  }, [propsVisSignature, flatMeshVisibility, setMeshBbox, setMeshGeometry, setMeshMaterial]);

  // ── Heatmap colors (all-bones overview or Blender per-bone ramp) ──────────
  const heatmapColors = useMemo(() => {
    if (!showWeightMap || !weights || !fitResult) return null;
    if (selectedWeightBone !== null) {
      return buildBoneWeightHeatmapColors(weights, selectedWeightBone);
    }
    return buildWeightHeatmapColors(weights, fitResult.built.bones.length);
    // `weightsVersion` bumps on in-place paint mutations (no object identity change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWeightMap, weights, fitResult, selectedWeightBone, weightsVersion]);

  useEffect(() => {
    const targets = [primaryMeshRef.current, skinnedMesh].filter(
      (m): m is THREE.Mesh => m !== null,
    );
    if (targets.length === 0) return;

    for (const mesh of targets) {
      if (heatmapColors) {
        mesh.geometry.setAttribute('color', new THREE.BufferAttribute(heatmapColors, 3));
      } else if (mesh.geometry.getAttribute('color')) {
        mesh.geometry.deleteAttribute('color');
      }
      applyViewportShadingToMesh(mesh, viewportShading, Boolean(heatmapColors));
    }
  }, [heatmapColors, skinnedMesh, viewportShading, loadedObject]);

  // Dispose cloned skinned geometry when replaced or unmounted
  useEffect(() => {
    return () => {
      skinnedMesh?.geometry.dispose();
    };
  }, [skinnedMesh]);

  // ── Weight Painting ── brush strokes mutate weights.skinIndex/skinWeight in
  // place (no new object identity), so heatmap/buffer sync is driven by the
  // `weightsVersion` counter bumped on every sample instead of by `weights`.
  const vertexGrid = useMemo(() => {
    if (!skinnedMesh) return null;
    return buildVertexGrid(skinnedMesh.geometry, new THREE.Matrix4());
  }, [skinnedMesh]);

  const paintAdjacency = useMemo(() => {
    if (!skinnedMesh || paintBrushMode !== 'smooth') return undefined;
    return buildAdjacency(skinnedMesh.geometry);
    // ponytail: no weld-map awareness here (unlike heatDiffusion's diffuseWeights),
    // so smooth brush may not blend across welded/seam duplicate vertices.
    // Add buildPositionWeldMap() + weld-mapped adjacency if seams show up.
  }, [skinnedMesh, paintBrushMode]);

  // Mirror bone index (left<->right name swap) + bilateral mid-plane X,
  // recomputed only when the bone selection or fit result changes.
  const mirrorBoneIndex = useMemo(() => {
    if (selectedWeightBone === null || !fitResult) return undefined;
    const bones = fitResult.built.bones;
    const name = bones[selectedWeightBone]?.name ?? '';
    const mirrored = name.startsWith('left') ? name.replace(/^left/, 'right')
      : name.startsWith('right') ? name.replace(/^right/, 'left')
      : null;
    if (!mirrored) return undefined;
    const idx = bones.findIndex((b) => b.name === mirrored);
    return idx >= 0 ? idx : undefined;
  }, [selectedWeightBone, fitResult]);

  const mirrorMidX = useMemo(() => {
    if (!fitResult) return 0;
    return fitResult.worldPositions.get('hips')?.x ?? 0;
  }, [fitResult]);

  const [isDraggingPaint, setIsDraggingPaint] = useState(false);
  const paintStrokeSnapshotRef = useRef<ReturnType<typeof captureWeightSnapshot> | null>(null);

  const patchSkinBuffers = useCallback(() => {
    if (!skinnedMesh || !weights) return;
    const skinIndexAttr  = skinnedMesh.geometry.getAttribute('skinIndex')  as THREE.BufferAttribute | undefined;
    const skinWeightAttr = skinnedMesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (!skinIndexAttr || !skinWeightAttr) return;
    (skinIndexAttr.array as Uint16Array).set(weights.skinIndex);
    (skinWeightAttr.array as Float32Array).set(weights.skinWeight);
    skinIndexAttr.needsUpdate = true;
    skinWeightAttr.needsUpdate = true;
  }, [skinnedMesh, weights]);

  // ── Facial blendshape mapping (reports unmatched keys up via SceneContentProps) ──
  useEffect(() => {
    onUnmatchedBlendshapesChange(unmatchedBlendshapeKeys);
  }, [unmatchedBlendshapeKeys, onUnmatchedBlendshapesChange]);

  const paintActive = weightPaintMode && selectedWeightBone !== null && uiPhase === 'preview';

  // Coalesce heatmap-overlay rebuilds to at most once per animation frame —
  // `patchSkinBuffers` (actual skin deformation) still runs every paint event
  // for responsiveness; only the full-mesh color recompute behind `touchWeights`
  // (the expensive part: O(vertexCount) heatmap rebuild + GPU buffer reupload)
  // gets batched, since painting can fire pointermove faster than render.
  const touchWeightsRafRef = useRef<number | null>(null);
  const touchWeightsThrottled = useCallback(() => {
    if (touchWeightsRafRef.current !== null) return;
    touchWeightsRafRef.current = requestAnimationFrame(() => {
      touchWeightsRafRef.current = null;
      touchWeights();
    });
  }, [touchWeights]);
  useEffect(() => () => {
    if (touchWeightsRafRef.current !== null) cancelAnimationFrame(touchWeightsRafRef.current);
  }, []);

  const paintAtPoint = useCallback((point: THREE.Vector3) => {
    if (!weights || !vertexGrid || selectedWeightBone === null) return;
    const stroke: PaintStroke = {
      boneIndex: selectedWeightBone,
      mirrorBoneIndex,
      mode: paintBrushMode,
      radius: paintBrushRadius,
      strength: paintBrushStrength,
      mirror: paintMirror,
      mirrorMidX,
    };
    applyPaintAtPoint(weights, vertexGrid, point, stroke, paintAdjacency);
    patchSkinBuffers();
    touchWeightsThrottled();
  }, [weights, vertexGrid, selectedWeightBone, mirrorBoneIndex, paintBrushMode, paintBrushRadius, paintBrushStrength, paintMirror, mirrorMidX, paintAdjacency, patchSkinBuffers, touchWeightsThrottled]);

  const handlePaintPointerDown = (e: { stopPropagation: () => void; point: THREE.Vector3 }) => {
    if (!paintActive || !weights) return;
    e.stopPropagation();
    paintStrokeSnapshotRef.current = captureWeightSnapshot(weights);
    setIsDraggingPaint(true);
    paintAtPoint(e.point);
  };

  const handlePaintPointerMove = (e: { point: THREE.Vector3 }) => {
    if (!isDraggingPaint) return;
    paintAtPoint(e.point);
  };

  const handlePaintPointerUp = () => {
    if (!isDraggingPaint) return;
    setIsDraggingPaint(false);
    const snapshot = paintStrokeSnapshotRef.current;
    paintStrokeSnapshotRef.current = null;
    if (snapshot) pushPaintUndo(snapshot);
  };

  useEffect(() => {
    undoPaintRef.current = () => {
      if (!weights) return;
      const snapshot = undoPaintStroke();
      if (!snapshot) return;
      restoreWeightSnapshot(weights, snapshot);
      patchSkinBuffers();
      touchWeights();
    };
    return () => { undoPaintRef.current = null; };
  }, [undoPaintRef, weights, undoPaintStroke, patchSkinBuffers, touchWeights]);

  // ── Click-to-place active landmark ────────────────────────────────────────
  /* Orbiting and placing used to be mutually exclusive: selecting a marker
     disabled OrbitControls, so looking at the far side of the model meant
     Esc → orbit → re-select, eight times. Instead we let the camera stay live
     and decide on pointer-up: a press that barely moved is a placement, a
     press that travelled is an orbit. */
  const pressOrigin = useRef<{ x: number; y: number; id: AnyLandmarkId } | null>(null);
  const meshLoupeTimerRef = useRef<number | null>(null);
  const meshLoupeActiveRef = useRef(false);
  const CLICK_SLOP_PX = 5;

  const clearMeshLoupe = useCallback(() => {
    if (meshLoupeTimerRef.current !== null) {
      window.clearTimeout(meshLoupeTimerRef.current);
      meshLoupeTimerRef.current = null;
    }
    if (meshLoupeActiveRef.current) {
      meshLoupeActiveRef.current = false;
      onLoupeChange({
        active: false,
        label: '',
        color: '#0EA5E9',
        worldPos: new THREE.Vector3(),
        clientX: 0,
        clientY: 0,
      });
    }
  }, [onLoupeChange]);

  useEffect(() => {
    return () => clearMeshLoupe();
  }, [clearMeshLoupe]);

  const handleMeshPointerDown = (e: {
    stopPropagation: () => void;
    point: THREE.Vector3;
    clientX?: number;
    clientY?: number;
    intersections?: Array<{ object: THREE.Object3D }>;
  }) => {
    // Always let Mixamo-style landmark handles win even if buried inside the mesh
    if (e.intersections?.some((hit) => Boolean(hit.object.userData?.landmarkHandleId))) {
      return;
    }
    if (uiPhase !== 'rig' || !activeLandmark) return;
    e.stopPropagation();
    const cx = e.clientX ?? 0;
    const cy = e.clientY ?? 0;
    pressOrigin.current = { x: cx, y: cy, id: activeLandmark };
    // Record volume-centered 3D point (midpoint between front & back mesh surface)
    let targetPoint = e.point.clone();
    if (primaryMeshRef.current && e.clientX !== undefined && e.clientY !== undefined) {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const ndc = new THREE.Vector2(
          ((cx - rect.left) / rect.width) * 2 - 1,
          -((cy - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(ndc, camera);
        const volPt = raycastVolumeCenter(raycaster, primaryMeshRef.current);
        if (volPt) targetPoint = volPt;
      }
    }
    pendingPoint.current = targetPoint;

    // Activate magnifier loupe if holding/touching the 3D model for >200ms
    clearMeshLoupe();
    const meta = getLandmarkMeta(rigTemplate, activeLandmark);
    const pt = e.point.clone();
    meshLoupeTimerRef.current = window.setTimeout(() => {
      meshLoupeTimerRef.current = null;
      if (!pressOrigin.current) return;
      meshLoupeActiveRef.current = true;
      onLoupeChange({
        active: true,
        label: meta.label,
        color: meta.color,
        worldPos: pt,
        clientX: cx,
        clientY: cy,
      });
    }, 200);
  };

  const handleMeshPointerUp = (e: { clientX?: number; clientY?: number }) => {
    clearMeshLoupe();
    const origin = pressOrigin.current;
    pressOrigin.current = null;
    if (!origin) return;
    const dx = (e.clientX ?? 0) - origin.x;
    const dy = (e.clientY ?? 0) - origin.y;
    // The pointer travelled: the user was orbiting, not placing.
    if (Math.hypot(dx, dy) > CLICK_SLOP_PX) return;
    const point = pendingPoint.current;
    pendingPoint.current = null;
    if (!point) return;
    setLandmark(origin.id, point);
    // Advance straight to the next empty marker — Mixamo-style — instead of
    // dropping the user back to the sidebar after every single click.
    const next = rigTemplate === 'quadruped'
      ? nextUnplacedQuadrupedLandmark(QUADRUPED_LANDMARK_IDS, { ...landmarks, [origin.id]: point })
      : nextUnplacedLandmark(origin.id as LandmarkId, { ...landmarks, [origin.id]: point }, getActiveLandmarkIds(useRiggerStore.getState().enabledOptionalGroups));
    setActiveLandmark(next);
  };

  /* A miss used to do literally nothing. Surface it so the user can tell a
     misclick from a broken tool. */
  const handleMissed = () => {
    if (uiPhase !== 'rig' || !activeLandmark) return;
    setLandmarkMissFlash(true);
    window.setTimeout(() => setLandmarkMissFlash(false), 900);
  };

  // Show live preview during landmark placement only in Phase 1 (Rig)
  const showLivePreview = uiPhase === 'rig' && stage !== 'idle' && stage !== 'done' && !fitResult;

  return (
    <>
      <color attach="background" args={['#0B0D10']} />
      {/* Shading-aware lighting: Wireframe skips lights; Solid uses lightweight 3-point clay rig (no shadows) */}
      {viewportShading === 'solid' && (
        <>
          <hemisphereLight args={['#e2e8f0', '#1e293b', 0.65]} />
          <directionalLight position={[4, 8, 6]} intensity={1.35} />
          <directionalLight position={[-5, 4, 2]} intensity={0.45} color="#cbd5e1" />
          <directionalLight position={[0, 5, -6]} intensity={0.55} color="#93c5fd" />
        </>
      )}
      {viewportShading === 'material' && (
        <>
          <ambientLight intensity={0.85} />
          <hemisphereLight args={['#f8fafc', '#27272a', 0.9]} />
        </>
      )}
      {viewportShading === 'rendered' && (
        <>
          {/* Procedural studio HDRI environment map (zero external fetch, crisp PBR reflections) */}
          <Environment resolution={256} frames={1}>
            {/* Overhead softbox */}
            <Lightformer
              form="rect"
              intensity={2.2}
              color="#ffffff"
              scale={[8, 4, 1]}
              position={[0, 6, 1]}
              rotation={[Math.PI / 2, 0, 0]}
            />
            {/* Key light softbox (front-right) */}
            <Lightformer
              form="rect"
              intensity={2.0}
              color="#fff7ed"
              scale={[5, 5, 1]}
              position={[5, 3, 5]}
              target={[0, 1, 0]}
            />
            {/* Cool rim softbox (back-left) */}
            <Lightformer
              form="rect"
              intensity={2.4}
              color="#bae6fd"
              scale={[4, 6, 1]}
              position={[-5, 3, -4]}
              target={[0, 1, 0]}
            />
            {/* Subtle ground bounce */}
            <Lightformer
              form="ring"
              intensity={0.7}
              color="#334155"
              scale={10}
              position={[0, -3, 0]}
              rotation={[-Math.PI / 2, 0, 0]}
            />
          </Environment>
          <ambientLight intensity={0.45} />
          <hemisphereLight args={['#f8fafc', '#1e293b', 0.7]} />
          <directionalLight position={[5, 10, 7]} intensity={1.65} color="#fffaf0" />
          <directionalLight position={[-5, 5, 3]} intensity={0.65} color="#e0f2fe" />
          <directionalLight position={[0, 6, -6]} intensity={0.9} color="#93c5fd" />
        </>
      )}
      <DotMatrixFloor />

      {loadedObject && (
        <primitive
          object={loadedObject}
          visible={!(stage === 'done' && skinnedMesh && (testAnimation !== 'tpose' || paintActive))}
          onPointerDown={paintActive ? handlePaintPointerDown : handleMeshPointerDown}
          onPointerUp={paintActive ? handlePaintPointerUp : handleMeshPointerUp}
          onPointerMissed={handleMissed}
          onPointerMove={(e: { point: THREE.Vector3; clientX?: number; clientY?: number }) => {
            if (paintActive) { handlePaintPointerMove(e); return; }
            if (uiPhase !== 'rig' || !activeLandmark) return;
            setGhost(e.point.clone());
            if (meshLoupeActiveRef.current) {
              pendingPoint.current = e.point.clone();
              const meta = getLandmarkMeta(rigTemplate, activeLandmark);
              onLoupeChange({
                active: true,
                label: meta.label,
                color: meta.color,
                worldPos: e.point.clone(),
                clientX: e.clientX ?? 0,
                clientY: e.clientY ?? 0,
              });
            }
          }}
        />
      )}

      {uiPhase === 'rig' && selectedSceneNodeId && (
        <SceneOutlinerHighlight rawMeshesById={rawMeshesById} nodeId={selectedSceneNodeId} />
      )}

      {/* Live-animated SkinnedMesh — shown when rig is done and either animating or painting weights */}
      {stage === 'done' && skinnedMesh && (testAnimation !== 'tpose' || paintActive) && (
        <>
          <primitive
            object={skinnedMesh}
            onPointerDown={paintActive ? handlePaintPointerDown : undefined}
            onPointerUp={paintActive ? handlePaintPointerUp : undefined}
            onPointerMove={paintActive ? handlePaintPointerMove : undefined}
          />
          {fitResult && <primitive object={fitResult.built.root} />}
        </>
      )}

      {/* Ghost marker: shows where the click would land during Phase 1 placement */}
      {uiPhase === 'rig' && activeLandmark && ghost && (
        <mesh position={ghost}>
          <sphereGeometry args={[0.022, 12, 12]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.55} depthTest={false} />
        </mesh>
      )}

      {/* Draggable landmark handles & pills — ONLY shown in Phase 1 (Rig), hidden in Preview & Export, and n/a for 'object' (no landmarks) */}
      {uiPhase === 'rig' && stage !== 'idle' && rigTemplate !== 'object' && (
        <LandmarkEditor
          targetMeshRef={primaryMeshRef}
          orbitControlsRef={orbitControlsRef}
          showLivePreview={showLivePreview}
          onDraggingChange={onDraggingChange}
          onLoupeChange={onLoupeChange}
        />
      )}

      {/* Confirmed OpenPose-style skeleton overlay (tracks live animation when playing) */}
      {fitResult && (
        <SkeletonOverlay
          fitResult={fitResult}
          visible={showSkeleton}
          live={stage === 'done' && !!skinnedMesh && testAnimation !== 'tpose'}
        />
      )}

      {/* Orbit stays live during placement unless user explicitly locks camera in Phase 1 */}
      <OrbitControls
        ref={orbitControlsRef as React.RefObject<React.ComponentRef<typeof OrbitControls>>}
        makeDefault
        minDistance={0.2}
        maxDistance={20}
        enabled={!isDraggingLandmark && !isDraggingPaint && !(uiPhase === 'rig' && lockCamera)}
        onStart={() => setActiveCameraView('free')}
      />
      <GizmoHelper alignment="bottom-right" margin={[80, 80]}>
        <GizmoViewport axisColors={['#ef4444', '#22c55e', '#3b82f6']} labelColor="#ffffff" />
      </GizmoHelper>
      <MagnifierCapture loupeRef={loupeRef} canvas2dRef={canvas2dRef} />
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Canvas Component
// ─────────────────────────────────────────────────────────────────────────────

export function RiggerCanvas() {
  const stage              = useRiggerStore((s) => s.stage);
  const uiPhase            = useRiggerStore((s) => s.uiPhase);
  const setUiPhase         = useRiggerStore((s) => s.setUiPhase);
  const backToRig          = useRiggerStore((s) => s.backToRig);
  const lockCamera         = useRiggerStore((s) => s.lockCamera);
  const setLockCamera      = useRiggerStore((s) => s.setLockCamera);
  const activeCameraView   = useRiggerStore((s) => s.activeCameraView);
  const enableMagnifier    = useRiggerStore((s) => s.enableMagnifier);
  const setEnableMagnifier = useRiggerStore((s) => s.setEnableMagnifier);
  const fitResult          = useRiggerStore((s) => s.fitResult);
  const showSkeleton       = useRiggerStore((s) => s.showSkeleton);
  const showWeightMap      = useRiggerStore((s) => s.showWeightMap);
  const testAnimation      = useRiggerStore((s) => s.testAnimation);
  const viewportShading    = useRiggerStore((s) => s.viewportShading);
  const setViewportShading = useRiggerStore((s) => s.setViewportShading);
  const toggleSkeleton     = useRiggerStore((s) => s.toggleSkeleton);
  const toggleWeightMap    = useRiggerStore((s) => s.toggleWeightMap);
  const setTestAnimation   = useRiggerStore((s) => s.setTestAnimation);
  const activeLandmark     = useRiggerStore((s) => s.activeLandmark);
  const setActiveLandmark  = useRiggerStore((s) => s.setActiveLandmark);
  const landmarks             = useRiggerStore((s) => s.landmarks);
  const rigTemplate           = useRiggerStore((s) => s.rigTemplate);
  const enabledOptionalGroups = useRiggerStore((s) => s.enabledOptionalGroups);
  const activeIds: readonly AnyLandmarkId[] = rigTemplate === 'quadruped' ? QUADRUPED_LANDMARK_IDS : getActiveLandmarkIds(enabledOptionalGroups);
  const placedInPreset     = activeIds.filter((id) => Boolean(landmarks[id])).length;
  const totalInPreset      = activeIds.length;
  const missFlash          = useRiggerStore((s) => s.landmarkMissFlash);
  const useSymmetry        = useRiggerStore((s) => s.useSymmetry);

  const containerRef     = useRef<HTMLDivElement | null>(null);
  const canvas2dRef      = useRef<HTMLCanvasElement | null>(null);
  const cameraSnapRef    = useRef<((preset: CameraViewPreset) => void) | null>(null);
  const zoomToNodeRef    = useRef<((nodeId: string) => void) | null>(null);
  const meshTransformRef = useRef<((axis: 'x' | 'y' | 'z', deg: number) => void) | null>(null);
  const undoPaintRef     = useRef<(() => void) | null>(null);
  const [photoPose, setPhotoPose] = useState<ExtractedVrmPose | null>(null);
  const [videoMedia, setVideoMedia] = useState<VideoMediaState | null>(null);
  const videoPoseRef = useRef<VideoPoseFrame | null>(null);
  const videoFaceRef = useRef<VideoFaceFrame | null>(null);
  const [photoFaceVersion, setPhotoFaceVersion] = useState(0);
  const [unmatchedBlendshapeKeys, setUnmatchedBlendshapeKeys] = useState<string[]>([]);
  const [photoPoseOptions, setPhotoPoseOptions] = useState<PoseSolveOptions>({ mirrorX: false, useDepth: true, smooth: true, backView: false });
  const [photoPoseLoading, setPhotoPoseLoading] = useState(false);
  const [photoPoseError, setPhotoPoseError] = useState<string | null>(null);
  const [dragInfo, setDragInfo] = useState<{ id: AnyLandmarkId; shiftHeld: boolean } | null>(null);
  const initialLoupe: LoupeState = {
    active: false,
    label: '',
    color: '#0EA5E9',
    worldPos: new THREE.Vector3(),
    clientX: 0,
    clientY: 0,
  };
  const loupeRef = useRef<LoupeState>(initialLoupe);
  const loupeDomRef = useRef<LoupeDomHandles>({ root: null, dot: null, label: null, coords: null });

  const handleLoupeChange = useCallback((next: LoupeState) => {
    const allowed = useRiggerStore.getState().enableMagnifier;
    const effective = allowed ? next : { ...next, active: false };
    loupeRef.current = effective;
    updateLoupeHudDom(loupeDomRef.current, effective, containerRef.current);
  }, []);

  const handleDraggingChange = useCallback((id: AnyLandmarkId | null, shiftHeld: boolean) => {
    setDragInfo(id ? { id, shiftHeld } : null);
  }, []);

  const handlePhotoFileSelect = useCallback(async (file: File) => {
    setPhotoPoseError(null);
    if (file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      setPhotoPose((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return null;
      });
      videoPoseRef.current = null;
      videoFaceRef.current = null;
      setVideoMedia((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { url, name: file.name };
      });
      setTestAnimation('photo');
      return;
    }

    setPhotoPoseLoading(true);
    try {
      const extracted = await extractPoseFromImage(file);
      setVideoMedia((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return null;
      });
      videoPoseRef.current = null;
      setPhotoPose((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return extracted;
      });
      setTestAnimation('photo');

      // Face tracking is best-effort for static images (no face ≠ pose failure)
      resetFaceSmoothing();
      videoFaceRef.current = null;
      try {
        const img = await loadImageFromUrl(extracted.previewUrl);
        videoFaceRef.current = await detectFaceForImage(img);
      } catch {
        videoFaceRef.current = null;
      }
      setPhotoFaceVersion((v) => v + 1);
    } catch (err) {
      setPhotoPoseError(err instanceof Error ? err.message : 'Pose detection failed');
    } finally {
      setPhotoPoseLoading(false);
    }
  }, [setTestAnimation]);

  const handleClearPhotoPose = useCallback(() => {
    setPhotoPose((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setVideoMedia((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
    videoPoseRef.current = null;
    videoFaceRef.current = null;
    setPhotoPoseError(null);
    if (useRiggerStore.getState().testAnimation === 'photo') {
      setTestAnimation('tpose');
    }
  }, [setTestAnimation]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (useRiggerStore.getState().activeLandmark) {
          setActiveLandmark(null);
        } else if (useRiggerStore.getState().uiPhase === 'export') {
          setUiPhase('preview');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setActiveLandmark, setUiPhase]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-[#0B0D10] select-none"
      style={{ cursor: uiPhase === 'rig' && dragInfo ? 'grabbing' : uiPhase === 'rig' && activeLandmark ? 'crosshair' : 'default' }}
    >
      <Canvas key="canvas-pdb" dpr={[1, 2]} camera={{ position: [0, 1.2, 2.5], fov: 40 }} gl={{ antialias: true, alpha: false, preserveDrawingBuffer: true }} className="w-full h-full">
        <SceneContent
          cameraSnapRef={cameraSnapRef}
          zoomToNodeRef={zoomToNodeRef}
          meshTransformRef={meshTransformRef}
          undoPaintRef={undoPaintRef}
          onDraggingChange={handleDraggingChange}
          onLoupeChange={handleLoupeChange}
          loupeRef={loupeRef}
          canvas2dRef={canvas2dRef}
          photoPose={photoPose}
          videoPoseRef={videoPoseRef}
          videoFaceRef={videoFaceRef}
          photoFaceVersion={photoFaceVersion}
          hasVideoMedia={Boolean(videoMedia)}
          photoPoseOptions={photoPoseOptions}
          onUnmatchedBlendshapesChange={setUnmatchedBlendshapeKeys}
        />
      </Canvas>

      {/* Precision 6× magnifier loupe HUD (appears after >200ms marker drag/hold) */}
      <MagnifierLoupeHud
        canvas2dRef={canvas2dRef}
        domHandlesRef={loupeDomRef}
      />

      {/* Right-side floating stack: Photo Pose Controller */}
      <div className="absolute top-14 right-3 z-20 flex flex-col items-end gap-2 pointer-events-none">
        <SceneOutliner onZoomToNode={(id) => zoomToNodeRef.current?.(id)} />
        <PhotoPosePanel
          photoPose={photoPose}
          videoMedia={videoMedia}
          videoPoseRef={videoPoseRef}
          videoFaceRef={videoFaceRef}
          photoFaceVersion={photoFaceVersion}
          loading={photoPoseLoading}
          error={photoPoseError}
          options={photoPoseOptions}
          onSelectFile={handlePhotoFileSelect}
          onClear={handleClearPhotoPose}
          onOptionsChange={setPhotoPoseOptions}
        />
      </div>

      {/* Per-bone Weight Inspector + live diffusion sliders (Preview mode when Weights active) */}
      <WeightInspectorPanel onUndoPaint={() => undoPaintRef.current?.()} />
      <BlendshapeMappingPanel unmatchedModelKeys={unmatchedBlendshapeKeys} />

      {/* Camera quick-snap bar + Phase 1 mesh rotation / cam lock controls */}
      {stage !== 'idle' && (
        <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/90 p-1 backdrop-blur-sm shadow-lg max-w-[calc(100vw-24px)]">
          {([
            ['front', 'Front'],
            ['side',  'Side'],
            ['back',  'Back'],
            ['top',   'Top'],
          ] as const).map(([preset, label]) => {
            const isActive = activeCameraView === preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={isActive}
                onClick={() => cameraSnapRef.current?.(preset)}
                className={`min-h-[26px] px-2.5 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  isActive
                    ? 'bg-sky-500 text-white shadow-[0_0_8px_rgba(14,165,233,0.4)]'
                    : 'text-zinc-300 hover:text-white hover:bg-zinc-800'
                }`}
              >
                {label}
              </button>
            );
          })}
          <div className="h-4 w-px bg-zinc-700 mx-0.5" />
          {/* Blender-style 4-mode Viewport Shading switcher */}
          <div
            className="flex items-center rounded-md p-0.5 gap-0.5"
            style={{ background: '#12151A', border: '1px solid #222730' }}
            role="group"
            aria-label="Viewport Shading Mode"
          >
            {VIEWPORT_SHADING_MODES.map(({ id, tooltip }) => {
              const active = viewportShading === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={tooltip}
                  aria-pressed={active}
                  onClick={() => setViewportShading(id as ViewportShadingMode)}
                  className="flex items-center justify-center w-[26px] h-[24px] rounded transition-colors"
                  style={{
                    background: active ? '#0EA5E9' : 'transparent',
                    color: active ? '#ffffff' : '#94a3b8',
                  }}
                >
                  {id === 'wireframe' && (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2">
                      <circle cx="8" cy="8" r="6" />
                      <ellipse cx="8" cy="8" rx="3" ry="6" />
                      <line x1="2" y1="8" x2="14" y2="8" />
                    </svg>
                  )}
                  {id === 'solid' && (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <circle cx="8" cy="8" r="6" fill="currentColor" fillOpacity="0.9" />
                      <circle cx="6" cy="6" r="2" fill={active ? '#bae6fd' : '#e2e8f0'} fillOpacity="0.6" />
                    </svg>
                  )}
                  {id === 'material' && (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2">
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 2 A6 6 0 0 1 8 14 Z" fill="currentColor" fillOpacity="0.75" stroke="none" />
                      <path d="M2 8 A6 6 0 0 1 8 2 L8 8 Z" fill="currentColor" fillOpacity="0.3" stroke="none" />
                    </svg>
                  )}
                  {id === 'rendered' && (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.2" />
                      <path d="M8 2 A6 6 0 0 0 8 14 Z" fill="currentColor" fillOpacity="0.85" />
                      <circle cx="10.5" cy="5.5" r="1.5" fill="currentColor" fillOpacity="0.95" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
          {uiPhase === 'rig' && stage !== 'done' && stage !== 'rigging' && (
            <>
              <div className="h-4 w-px bg-zinc-700 mx-0.5" />
              <button
                type="button"
                title="Rotate model 90° around Y axis"
                onClick={() => meshTransformRef.current?.('y', 90)}
                className="min-h-[26px] px-2 py-1 rounded-md text-[10px] font-medium text-sky-300 hover:text-white hover:bg-sky-950/60 transition-colors"
              >
                ↺ 90°
              </button>
              <button
                type="button"
                title="Flip model 180° around Y axis"
                onClick={() => meshTransformRef.current?.('y', 180)}
                className="min-h-[26px] px-2 py-1 rounded-md text-[10px] font-medium text-sky-300 hover:text-white hover:bg-sky-950/60 transition-colors"
              >
                ⇄ 180°
              </button>
              <button
                type="button"
                title="Rotate model 90° around X axis (fix Z-up / lying down)"
                onClick={() => meshTransformRef.current?.('x', -90)}
                className="min-h-[26px] px-2 py-1 rounded-md text-[10px] font-medium text-sky-300 hover:text-white hover:bg-sky-950/60 transition-colors"
              >
                ↕ X90°
              </button>
              <div className="h-4 w-px bg-zinc-700 mx-0.5" />
              <button
                type="button"
                title={lockCamera ? 'Camera orbit locked for marker precision (click to unlock)' : 'Lock camera orbit while placing markers'}
                onClick={() => setLockCamera(!lockCamera)}
                className={`min-h-[26px] px-2 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  lockCamera
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                    : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
                }`}
              >
                {lockCamera ? '🔒 Cam Locked' : '🔓 Lock Cam'}
              </button>
              <button
                type="button"
                title={enableMagnifier ? 'Disable precision magnifier loupe' : 'Enable precision magnifier loupe when dragging markers'}
                onClick={() => {
                  const next = !enableMagnifier;
                  setEnableMagnifier(next);
                  if (!next) {
                    const off = { ...loupeRef.current, active: false };
                    loupeRef.current = off;
                    updateLoupeHudDom(loupeDomRef.current, off, containerRef.current);
                  }
                }}
                className={`min-h-[26px] px-2 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  enableMagnifier
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/50'
                    : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
                }`}
              >
                🔍 Loupe
              </button>
            </>
          )}
        </div>
      )}

      {/* Phase 2 Preview — floating bottom control dock */}
      {uiPhase === 'preview' && stage === 'done' && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 w-[calc(100%-24px)] max-w-3xl flex justify-center pointer-events-none">
          <div className="pointer-events-auto bg-zinc-900/95 border border-zinc-700/80 backdrop-blur-md rounded-2xl shadow-2xl px-3 py-2 flex flex-wrap items-center justify-center gap-2">
            {/* Test animation bar */}
            <div className="flex items-center gap-1 bg-zinc-950/70 p-1 rounded-xl border border-zinc-800">
              {(rigTemplate === 'quadruped' ? (['tpose'] as const) : (['tpose', 'idle', 'walk', 'run'] as const)).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTestAnimation(mode)}
                  className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all ${
                    testAnimation === mode
                      ? 'bg-sky-500 text-white shadow-[0_0_10px_rgba(14,165,233,0.45)]'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80'
                  }`}
                >
                  {mode === 'tpose' ? 'T-Pose' : mode.charAt(0).toUpperCase() + mode.slice(1)}
                </button>
              ))}
              {rigTemplate !== 'quadruped' && (
                <select
                  aria-label="Select animation clip"
                  value={testAnimation === 'photo' ? '' : testAnimation}
                  onChange={(e) => e.target.value && setTestAnimation(e.target.value as TestAnimationMode)}
                  className="min-h-[28px] bg-zinc-900 border border-zinc-700/80 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-200 focus:outline-none focus:border-sky-500"
                >
                  {testAnimation === 'photo' && <option value="">Photo Pose</option>}
                  {ANIMATION_CATEGORIES.map((cat) => (
                    <optgroup key={cat.label} label={cat.label}>
                      {cat.items.map((item) => (
                        <option key={item.id} value={item.id}>{item.label}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              )}
            </div>

            <div className="hidden sm:block h-5 w-px bg-zinc-700" />

            {/* Skeleton & Weights toggles */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={toggleSkeleton}
                disabled={!fitResult}
                className={`min-h-[28px] px-2.5 py-1 rounded-lg border text-[10px] font-medium transition-colors ${
                  showSkeleton
                    ? 'border-sky-500/60 bg-sky-950/50 text-sky-300'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                🦴 Skeleton
              </button>
              <button
                type="button"
                onClick={toggleWeightMap}
                className={`min-h-[28px] px-2.5 py-1 rounded-lg border text-[10px] font-medium transition-colors ${
                  showWeightMap
                    ? 'border-sky-500/60 bg-sky-950/50 text-sky-300'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                🎨 Weights
              </button>
            </div>

            <div className="hidden sm:block h-5 w-px bg-zinc-700" />

            {/* Phase flow actions */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={backToRig}
                className="min-h-[30px] px-3 py-1.5 rounded-xl text-[11px] font-medium text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 transition-colors"
              >
                ← Back to Markers
              </button>
              <button
                type="button"
                onClick={() => setUiPhase('export')}
                className="min-h-[30px] px-3.5 py-1.5 rounded-xl text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,0.4)] transition-all"
              >
                ⬇ Export →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live drag feedback banner (Phase 1 only) */}
      {uiPhase === 'rig' && dragInfo && (
        <div className="absolute top-14 sm:top-4 left-1/2 -translate-x-1/2 pointer-events-none z-10">
          <div className="bg-zinc-900/95 border border-zinc-700 text-zinc-100 text-xs font-medium px-4 py-2 rounded-full backdrop-blur-sm shadow-xl flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-full inline-block"
              style={{ background: getLandmarkMeta(rigTemplate, dragInfo.id).color }}
            />
            <span>
              <strong className="text-white">{getLandmarkMeta(rigTemplate, dragInfo.id).label}</strong>
            </span>
            <span className="text-zinc-500">·</span>
            <span className={`text-[10px] ${useSymmetry ? 'text-sky-400' : 'text-zinc-400'}`}>
              Mirror {useSymmetry ? 'ON' : 'OFF'}
            </span>
            <span className="text-zinc-500">·</span>
            <span className={`text-[10px] font-medium ${dragInfo.shiftHeld ? 'text-emerald-400' : 'text-zinc-400'}`}>
              {dragInfo.shiftHeld ? 'Surface Snap ON' : 'Hold Shift for Surface Snap'}
            </span>
          </div>
        </div>
      )}

      {/* Active landmark placement banner (Phase 1 only) */}
      {uiPhase === 'rig' && !dragInfo && activeLandmark && (
        <div className="absolute top-14 sm:top-4 left-1/2 -translate-x-1/2 pointer-events-none z-10">
          <div className="bg-sky-900/95 border border-sky-400/60 text-sky-100 text-xs font-semibold px-5 py-2.5 rounded-full backdrop-blur-sm shadow-xl flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-400 animate-pulse inline-block" />
            {missFlash ? (
              <span className="text-amber-300 font-bold">Missed the mesh — click on the body</span>
            ) : (
              <>
                Click on mesh to place <span className="text-white font-bold ml-1">{activeLandmark ? (getLandmarkMeta(rigTemplate, activeLandmark)?.label || activeLandmark) : ''}</span>
                <span className="text-sky-400 ml-1 font-normal text-[10px]">· orbit to rotate · Esc to cancel</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Landmark placement progress badge (Phase 1 only) */}
      {uiPhase === 'rig' && stage !== 'idle' && stage !== 'done' && !activeLandmark && placedInPreset > 0 && placedInPreset < totalInPreset && (
        <div className="absolute top-4 right-4 pointer-events-none z-10">
          <div className="bg-zinc-900/90 border border-zinc-700 text-zinc-300 text-[11px] px-3 py-1.5 rounded-lg backdrop-blur-sm flex items-center gap-2">
            <span className="font-mono font-bold text-sky-400">{placedInPreset}/{totalInPreset}</span>
            <span>markers placed</span>
          </div>
        </div>
      )}

      {/* Empty state */}
      {stage === 'idle' && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="text-center p-8 rounded-2xl bg-zinc-900/80 border border-zinc-800 backdrop-blur-md max-w-sm">
            <div className="text-5xl mb-4">🦴</div>
            <h3 className="text-base font-semibold text-zinc-100">Drop a 3D Model to Begin</h3>
            <p className="text-xs text-zinc-400 mt-2 leading-relaxed">
              Upload a humanoid GLB or OBJ mesh from the panel on the left.<br />
              Rig first, preview without marker clutter, then export GLB or FBX.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
