import * as THREE from 'three';

/**
 * Raycasts through `mesh` with temporary `DoubleSide` material visibility to
 * find both the front entry hit and back exit hit, returning their 3D midpoint
 * so markers land centered inside the torso/limb volume instead of on the front skin.
 */
export function raycastVolumeCenter(
  raycaster: THREE.Raycaster,
  mesh: THREE.Object3D,
  maxDepth = 0.85,
): THREE.Vector3 | null {
  const savedSides: Array<{ mat: THREE.Material; side: THREE.Side }> = [];

  mesh.traverse((child) => {
    const asMesh = child as THREE.Mesh;
    if (!asMesh.isMesh || !asMesh.material) return;
    const mats = Array.isArray(asMesh.material) ? asMesh.material : [asMesh.material];
    for (const mat of mats) {
      if (mat.side !== THREE.DoubleSide) {
        savedSides.push({ mat, side: mat.side });
        mat.side = THREE.DoubleSide;
      }
    }
  });

  try {
    const hits = raycaster.intersectObject(mesh, true);
    if (hits.length === 0) return null;

    const entry = hits[0];
    // Find the first exit hit meaningfully behind the entry surface (within maxDepth)
    for (let i = 1; i < hits.length; i++) {
      const depth = hits[i].distance - entry.distance;
      if (depth > 0.004 && depth <= maxDepth) {
        return entry.point.clone().lerp(hits[i].point, 0.5);
      }
    }
    return entry.point.clone();
  } finally {
    for (const { mat, side } of savedSides) {
      mat.side = side;
    }
  }
}
