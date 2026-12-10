import * as THREE from 'three';

export type ViewportShadingMode = 'wireframe' | 'solid' | 'material' | 'rendered';

export const VIEWPORT_SHADING_MODES: ReadonlyArray<{
  id: ViewportShadingMode;
  label: string;
  tooltip: string;
}> = [
  { id: 'wireframe', label: 'Wireframe',        tooltip: 'Wireframe — unlit mesh edges (max FPS)' },
  { id: 'solid',     label: 'Solid (Clay)',     tooltip: 'Solid — studio clay MatCap, lights off (default for Rig)' },
  { id: 'material',  label: 'Material Preview', tooltip: 'Material Preview — original textures, lightweight lighting' },
  { id: 'rendered',  label: 'Rendered',         tooltip: 'Rendered — full studio PBR lighting & contact shadows' },
];

// WeakMap cache so original materials are never leaked when meshes are GC'd
const originalMaterialCache = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();

let sharedWireframeMat: THREE.MeshBasicMaterial | null = null;
let sharedClayMat: THREE.MeshStandardMaterial | null = null;

export function getWireframeMaterial(): THREE.MeshBasicMaterial {
  if (!sharedWireframeMat) {
    sharedWireframeMat = new THREE.MeshBasicMaterial({
      color: '#7c8ba1',
      wireframe: true,
      transparent: false,
      depthWrite: true,
    });
  }
  return sharedWireframeMat;
}

export function getClayMatcapMaterial(): THREE.MeshStandardMaterial {
  if (!sharedClayMat) {
    sharedClayMat = new THREE.MeshStandardMaterial({
      color: '#d4d8e0',
      roughness: 0.65,
      metalness: 0.05,
    });
  }
  return sharedClayMat;
}

/**
 * Caches a mesh's original material once and swaps its active material
 * according to the selected ViewportShadingMode with zero geometry rebuilds.
 */
export function applyViewportShadingToMesh(
  mesh: THREE.Mesh,
  mode: ViewportShadingMode,
  heatmapActive: boolean,
): void {
  if (!originalMaterialCache.has(mesh)) {
    originalMaterialCache.set(mesh, mesh.material);
  }
  const original = originalMaterialCache.get(mesh)!;

  if (mode === 'wireframe') {
    const mat = getWireframeMaterial();
    mat.vertexColors = heatmapActive;
    mat.needsUpdate = true;
    mesh.material = mat;
    return;
  }

  if (mode === 'solid') {
    const mat = getClayMatcapMaterial();
    mat.vertexColors = heatmapActive;
    mat.needsUpdate = true;
    mesh.material = mat;
    return;
  }

  // 'material' or 'rendered' — restore original PBR/textured materials
  mesh.material = original;
  const mats = Array.isArray(original) ? original : [original];
  for (const m of mats) {
    if (m.vertexColors !== heatmapActive) {
      m.vertexColors = heatmapActive;
      m.needsUpdate = true;
    }
  }
}

/**
 * Updates the cached original material when a brand-new mesh is baked/loaded.
 */
export function registerOriginalMeshMaterial(
  mesh: THREE.Mesh,
  material: THREE.Material | THREE.Material[],
): void {
  originalMaterialCache.set(mesh, material);
}
