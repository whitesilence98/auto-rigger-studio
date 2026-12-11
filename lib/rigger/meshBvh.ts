import * as THREE from 'three';

export interface MeshBvh {
  triangles: Float32Array;
  order: Uint32Array;
  bounds: Float32Array;
  left: Int32Array;
  right: Int32Array;
  start: Uint32Array;
  count: Uint32Array;
  root: number;
}

const LEAF_TRIANGLES = 8;

/** Minimal flat AABB BVH for short segment/mesh visibility queries. */
export function buildMeshBvh(
  geometry: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4 = new THREE.Matrix4(),
): MeshBvh | null {
  const pos = geometry.getAttribute('position');
  if (!pos) return null;
  const index = geometry.index;
  const triCount = Math.floor((index?.count ?? pos.count) / 3);
  if (triCount === 0) return null;

  const triangles = new Float32Array(triCount * 9);
  const centroids = new Float32Array(triCount * 3);
  const order = new Uint32Array(triCount);
  const v = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    order[t] = t;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) {
      const vi = index ? index.getX(t * 3 + k) : t * 3 + k;
      v.fromBufferAttribute(pos, vi).applyMatrix4(worldMatrix);
      const o = t * 9 + k * 3;
      triangles[o] = v.x; triangles[o + 1] = v.y; triangles[o + 2] = v.z;
      cx += v.x; cy += v.y; cz += v.z;
    }
    centroids[t * 3] = cx / 3; centroids[t * 3 + 1] = cy / 3; centroids[t * 3 + 2] = cz / 3;
  }

  const maxNodes = triCount * 2;
  const bounds = new Float32Array(maxNodes * 6);
  const left = new Int32Array(maxNodes).fill(-1);
  const right = new Int32Array(maxNodes).fill(-1);
  const start = new Uint32Array(maxNodes);
  const count = new Uint32Array(maxNodes);
  let nodeCount = 0;

  const build = (first: number, n: number): number => {
    const node = nodeCount++;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cminX = Infinity, cminY = Infinity, cminZ = Infinity;
    let cmaxX = -Infinity, cmaxY = -Infinity, cmaxZ = -Infinity;
    for (let i = first; i < first + n; i++) {
      const t = order[i]!;
      const co = t * 3;
      const cx = centroids[co]!, cy = centroids[co + 1]!, cz = centroids[co + 2]!;
      cminX = Math.min(cminX, cx); cmaxX = Math.max(cmaxX, cx);
      cminY = Math.min(cminY, cy); cmaxY = Math.max(cmaxY, cy);
      cminZ = Math.min(cminZ, cz); cmaxZ = Math.max(cmaxZ, cz);
      for (let k = 0; k < 3; k++) {
        const o = t * 9 + k * 3;
        const x = triangles[o]!, y = triangles[o + 1]!, z = triangles[o + 2]!;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
    }
    const bo = node * 6;
    bounds[bo] = minX; bounds[bo + 1] = minY; bounds[bo + 2] = minZ;
    bounds[bo + 3] = maxX; bounds[bo + 4] = maxY; bounds[bo + 5] = maxZ;
    if (n <= LEAF_TRIANGLES) { start[node] = first; count[node] = n; return node; }

    const ex = cmaxX - cminX, ey = cmaxY - cminY, ez = cmaxZ - cminZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const sorted = Array.from(order.subarray(first, first + n));
    sorted.sort((a, b) => centroids[a * 3 + axis]! - centroids[b * 3 + axis]!);
    order.set(sorted, first);
    const half = Math.floor(n / 2);
    left[node] = build(first, half);
    right[node] = build(first + half, n - half);
    return node;
  };

  const root = build(0, triCount);
  return { triangles, order, bounds: bounds.subarray(0, nodeCount * 6), left: left.subarray(0, nodeCount), right: right.subarray(0, nodeCount), start: start.subarray(0, nodeCount), count: count.subarray(0, nodeCount), root };
}

function segmentHitsAabb(b: Float32Array, o: number, ax: number, ay: number, az: number, dx: number, dy: number, dz: number): boolean {
  let lo = 0, hi = 1;
  for (let axis = 0; axis < 3; axis++) {
    const a = axis === 0 ? ax : axis === 1 ? ay : az;
    const d = axis === 0 ? dx : axis === 1 ? dy : dz;
    const min = b[o + axis]!, max = b[o + 3 + axis]!;
    if (Math.abs(d) < 1e-12) { if (a < min || a > max) return false; continue; }
    let t0 = (min - a) / d, t1 = (max - a) / d;
    if (t0 > t1) [t0, t1] = [t1, t0];
    lo = Math.max(lo, t0); hi = Math.min(hi, t1);
    if (lo > hi) return false;
  }
  return true;
}

function segmentHitsTriangle(tri: Float32Array, o: number, ax: number, ay: number, az: number, dx: number, dy: number, dz: number): boolean {
  const e1x = tri[o + 3]! - tri[o]!, e1y = tri[o + 4]! - tri[o + 1]!, e1z = tri[o + 5]! - tri[o + 2]!;
  const e2x = tri[o + 6]! - tri[o]!, e2y = tri[o + 7]! - tri[o + 1]!, e2z = tri[o + 8]! - tri[o + 2]!;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return false;
  const inv = 1 / det;
  const tx = ax - tri[o]!, ty = ay - tri[o + 1]!, tz = az - tri[o + 2]!;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 && t < 1;
}

/** Counts segment/triangle intersections, early-exiting at `maxHits`. */
export function countSegmentHits(bvh: MeshBvh, ax: number, ay: number, az: number, bx: number, by: number, bz: number, maxHits = 2): number {
  let dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-5) return 0;
  const nudge = Math.min(0.002 / len, 0.1);
  ax += dx * nudge; ay += dy * nudge; az += dz * nudge;
  bx -= dx * nudge; by -= dy * nudge; bz -= dz * nudge;
  dx = bx - ax; dy = by - ay; dz = bz - az;

  const stack = [bvh.root];
  let hits = 0;
  while (stack.length) {
    const node = stack.pop()!;
    if (!segmentHitsAabb(bvh.bounds, node * 6, ax, ay, az, dx, dy, dz)) continue;
    const n = bvh.count[node]!;
    if (n > 0) {
      const first = bvh.start[node]!;
      for (let i = first; i < first + n; i++) {
        const tri = bvh.order[i]!;
        if (segmentHitsTriangle(bvh.triangles, tri * 9, ax, ay, az, dx, dy, dz) && ++hits >= maxHits) return hits;
      }
    } else {
      if (bvh.left[node]! >= 0) stack.push(bvh.left[node]!);
      if (bvh.right[node]! >= 0) stack.push(bvh.right[node]!);
    }
  }
  return hits;
}

// ───────────────────────────────────────────────────────────────────────
// Vertex spatial grid — fast "vertices within radius" for brush painting
// ───────────────────────────────────────────────────────────────────────

export interface VertexGrid {
  cellSize: number;
  cells: Map<string, number[]>;
  positions: Float32Array; // world-space xyz per vertex, 3 floats each
}

function cellKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

/** Builds a flat spatial hash over a geometry's vertex positions in world space. */
export function buildVertexGrid(
  geometry: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4 = new THREE.Matrix4(),
  cellSize = 0.05,
): VertexGrid {
  const pos = geometry.getAttribute('position');
  const vertexCount = pos?.count ?? 0;
  const positions = new Float32Array(vertexCount * 3);
  const cells = new Map<string, number[]>();
  const v = new THREE.Vector3();

  for (let vi = 0; vi < vertexCount; vi++) {
    v.fromBufferAttribute(pos, vi).applyMatrix4(worldMatrix);
    positions[vi * 3] = v.x;
    positions[vi * 3 + 1] = v.y;
    positions[vi * 3 + 2] = v.z;
    const cx = Math.floor(v.x / cellSize);
    const cy = Math.floor(v.y / cellSize);
    const cz = Math.floor(v.z / cellSize);
    const key = cellKey(cx, cy, cz);
    let bucket = cells.get(key);
    if (!bucket) { bucket = []; cells.set(key, bucket); }
    bucket.push(vi);
  }

  return { cellSize, cells, positions };
}

/** Returns vertex indices within `radius` world units of `(x, y, z)`. */
export function queryVerticesInRadius(
  grid: VertexGrid,
  x: number,
  y: number,
  z: number,
  radius: number,
): number[] {
  const { cellSize, cells, positions } = grid;
  const result: number[] = [];
  const radiusSq = radius * radius;
  const span = Math.ceil(radius / cellSize);
  const cx0 = Math.floor(x / cellSize);
  const cy0 = Math.floor(y / cellSize);
  const cz0 = Math.floor(z / cellSize);

  for (let dx = -span; dx <= span; dx++) {
    for (let dy = -span; dy <= span; dy++) {
      for (let dz = -span; dz <= span; dz++) {
        const bucket = cells.get(cellKey(cx0 + dx, cy0 + dy, cz0 + dz));
        if (!bucket) continue;
        for (const vi of bucket) {
          const ox = positions[vi * 3]! - x;
          const oy = positions[vi * 3 + 1]! - y;
          const oz = positions[vi * 3 + 2]! - z;
          if (ox * ox + oy * oy + oz * oz <= radiusSq) result.push(vi);
        }
      }
    }
  }
  return result;
}
