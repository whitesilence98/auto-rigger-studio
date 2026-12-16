/**
 * lib/rigger/voxelGeodesic.ts
 *
 * Geodesic Voxel Binding (Dionne & de Lasa, Autodesk 2013) — volumetric
 * automatic skin weight solver.
 *
 * Pipeline:
 *   1. Tight-bbox voxelization (Akenine-Moller triangle-box SAT rasterization).
 *   2. Exterior flood-fill from a 1-voxel padded border → non-exterior voxels
 *      represent the traversable body volume (handles non-watertight, multi-shell,
 *      and intersecting production meshes without tetrahedralization).
 *   3. Bone segment seeding (with nearest-solid snap for external joints).
 *   4. 26-connected typed-array Dijkstra per bone inside non-exterior voxels,
 *      keeping only the top-4 closest bones per voxel.
 *   5. Dionne & de Lasa closed-form falloff + disconnected-island fallback.
 */

import * as THREE from 'three';
import type { BoneCache, WeightTransferResult } from '@/lib/rigger/weightTransfer';

// ── Voxel cell states ────────────────────────────────────────────────────────
const VOXEL_INTERIOR = 0; // unvisited after exterior flood-fill = inside mesh
const VOXEL_SURFACE  = 1; // intersected by at least one mesh triangle
const VOXEL_EXTERIOR = 2; // reachable from padded outer boundary = air

export interface VoxelVolume {
  nx: number;
  ny: number;
  nz: number;
  cellSize: number;
  originX: number;
  originY: number;
  originZ: number;
  /** Length = nx * ny * nz. Values: VOXEL_INTERIOR | VOXEL_SURFACE | VOXEL_EXTERIOR */
  state: Uint8Array;
}

// ── Akenine-Moller triangle-AABB overlap test (zero allocations) ─────────────
function triBoxOverlap(
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  dx: number, dy: number, dz: number,
): boolean {
  // Shift triangle so box is centered at origin
  const v0x = ax - cx, v0y = ay - cy, v0z = az - cz;
  const v1x = bx - cx, v1y = by - cy, v1z = bz - cz;
  const v2x = dx - cx, v2y = dy - cy, v2z = dz - cz;

  // 1. Box face normals (X, Y, Z)
  if (Math.min(v0x, v1x, v2x) > hx || Math.max(v0x, v1x, v2x) < -hx) return false;
  if (Math.min(v0y, v1y, v2y) > hy || Math.max(v0y, v1y, v2y) < -hy) return false;
  if (Math.min(v0z, v1z, v2z) > hz || Math.max(v0z, v1z, v2z) < -hz) return false;

  // Edges
  const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
  const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
  const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;

  // 2. Triangle normal (plane-box overlap)
  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const rPlane = hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz);
  const dPlane = nx * v0x + ny * v0y + nz * v0z;
  if (Math.abs(dPlane) > rPlane) return false;

  // 3. 9 cross-product axes (edge × box axis)
  let p0: number, p1: number, p2: number, rad: number, fex: number, fey: number, fez: number;

  // Edge 0
  fex = Math.abs(e0x); fey = Math.abs(e0y); fez = Math.abs(e0z);
  p0 = e0z * v0y - e0y * v0z; p2 = e0z * v2y - e0y * v2z; rad = fez * hy + fey * hz;
  if (Math.min(p0, p2) > rad || Math.max(p0, p2) < -rad) return false;
  p0 = -e0z * v0x + e0x * v0z; p2 = -e0z * v2x + e0x * v2z; rad = fez * hx + fex * hz;
  if (Math.min(p0, p2) > rad || Math.max(p0, p2) < -rad) return false;
  p1 = e0y * v1x - e0x * v1y; p2 = e0y * v2x - e0x * v2y; rad = fey * hx + fex * hy;
  if (Math.min(p1, p2) > rad || Math.max(p1, p2) < -rad) return false;

  // Edge 1
  fex = Math.abs(e1x); fey = Math.abs(e1y); fez = Math.abs(e1z);
  p0 = e1z * v0y - e1y * v0z; p2 = e1z * v2y - e1y * v2z; rad = fez * hy + fey * hz;
  if (Math.min(p0, p2) > rad || Math.max(p0, p2) < -rad) return false;
  p0 = -e1z * v0x + e1x * v0z; p2 = -e1z * v2x + e1x * v2z; rad = fez * hx + fex * hz;
  if (Math.min(p0, p2) > rad || Math.max(p0, p2) < -rad) return false;
  p0 = e1y * v0x - e1x * v0y; p1 = e1y * v1x - e1x * v1y; rad = fey * hx + fex * hy;
  if (Math.min(p0, p1) > rad || Math.max(p0, p1) < -rad) return false;

  // Edge 2
  fex = Math.abs(e2x); fey = Math.abs(e2y); fez = Math.abs(e2z);
  p0 = e2z * v0y - e2y * v0z; p1 = e2z * v1y - e2y * v1z; rad = fez * hy + fey * hz;
  if (Math.min(p0, p1) > rad || Math.max(p0, p1) < -rad) return false;
  p0 = -e2z * v0x + e2x * v0z; p1 = -e2z * v1x + e2x * v1z; rad = fez * hx + fex * hz;
  if (Math.min(p0, p1) > rad || Math.max(p0, p1) < -rad) return false;
  p1 = e2y * v1x - e2x * v1y; p2 = e2y * v2x - e2x * v2y; rad = fey * hx + fex * hy;
  if (Math.min(p1, p2) > rad || Math.max(p1, p2) < -rad) return false;

  return true;
}

// ── 1. Tight-bbox voxelization + exterior flood fill ─────────────────────────
export function buildVoxelVolume(
  geometry: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4,
  resolution = 64,
): VoxelVolume {
  const posAttr = geometry.getAttribute('position');
  const vertCount = posAttr.count;
  const worldPos = new Float32Array(vertCount * 3);
  const v = new THREE.Vector3();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMatrix);
    const i3 = i * 3;
    worldPos[i3] = v.x;
    worldPos[i3 + 1] = v.y;
    worldPos[i3 + 2] = v.z;
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }

  const sizeX = Math.max(1e-4, maxX - minX);
  const sizeY = Math.max(1e-4, maxY - minY);
  const sizeZ = Math.max(1e-4, maxZ - minZ);
  const maxDim = Math.max(sizeX, sizeY, sizeZ);

  const usable = Math.max(12, resolution - 2);
  const cellSize = maxDim / usable;
  const invCell = 1 / cellSize;
  const half = cellSize * 0.5;

  // 1-voxel empty padding on all 6 sides so exterior flood-fill wraps around
  const nx = Math.ceil(sizeX * invCell) + 2;
  const ny = Math.ceil(sizeY * invCell) + 2;
  const nz = Math.ceil(sizeZ * invCell) + 2;
  const originX = minX - cellSize;
  const originY = minY - cellSize;
  const originZ = minZ - cellSize;

  const total = nx * ny * nz;
  const state = new Uint8Array(total); // initialized to VOXEL_INTERIOR (0)
  const strideZ = nx * ny;

  // Rasterize triangles onto surface voxels
  const index = geometry.index;
  const triCount = Math.floor((index ? index.count : vertCount) / 3);
  const idxArr = index ? index.array : null;

  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    const i0 = (idxArr ? idxArr[t3]! : t3) * 3;
    const i1 = (idxArr ? idxArr[t3 + 1]! : t3 + 1) * 3;
    const i2 = (idxArr ? idxArr[t3 + 2]! : t3 + 2) * 3;

    const ax = worldPos[i0]!, ay = worldPos[i0 + 1]!, az = worldPos[i0 + 2]!;
    const bx = worldPos[i1]!, by = worldPos[i1 + 1]!, bz = worldPos[i1 + 2]!;
    const dx = worldPos[i2]!, dy = worldPos[i2 + 1]!, dz = worldPos[i2 + 2]!;

    const x0 = Math.max(1, Math.floor((Math.min(ax, bx, dx) - originX) * invCell));
    const x1 = Math.min(nx - 2, Math.floor((Math.max(ax, bx, dx) - originX) * invCell));
    const y0 = Math.max(1, Math.floor((Math.min(ay, by, dy) - originY) * invCell));
    const y1 = Math.min(ny - 2, Math.floor((Math.max(ay, by, dy) - originY) * invCell));
    const z0 = Math.max(1, Math.floor((Math.min(az, bz, dz) - originZ) * invCell));
    const z1 = Math.min(nz - 2, Math.floor((Math.max(az, bz, dz) - originZ) * invCell));

    for (let z = z0; z <= z1; z++) {
      const cz = originZ + (z + 0.5) * cellSize;
      const zOff = z * strideZ;
      for (let y = y0; y <= y1; y++) {
        const cy = originY + (y + 0.5) * cellSize;
        const yzOff = zOff + y * nx;
        for (let x = x0; x <= x1; x++) {
          const idx = yzOff + x;
          if (state[idx] === VOXEL_SURFACE) continue;
          const cx = originX + (x + 0.5) * cellSize;
          if (triBoxOverlap(cx, cy, cz, half, half, half, ax, ay, az, bx, by, bz, dx, dy, dz)) {
            state[idx] = VOXEL_SURFACE;
          }
        }
      }
    }
  }

  // Exterior 6-connected BFS flood fill from (0, 0, 0)
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  state[0] = VOXEL_EXTERIOR;
  queue[tail++] = 0;

  while (head < tail) {
    const cur = queue[head++]!;
    const z = (cur / strideZ) | 0;
    const rem = cur - z * strideZ;
    const y = (rem / nx) | 0;
    const x = rem - y * nx;

    if (x > 0) {
      const n = cur - 1;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
    if (x + 1 < nx) {
      const n = cur + 1;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
    if (y > 0) {
      const n = cur - nx;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
    if (y + 1 < ny) {
      const n = cur + nx;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
    if (z > 0) {
      const n = cur - strideZ;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
    if (z + 1 < nz) {
      const n = cur + strideZ;
      if (state[n] === VOXEL_INTERIOR) { state[n] = VOXEL_EXTERIOR; queue[tail++] = n; }
    }
  }

  return { nx, ny, nz, cellSize, originX, originY, originZ, state };
}

// ── 2. Flat typed-array binary min-heap for Dijkstra ─────────────────────────
class FlatMinHeap {
  keys: Float32Array;
  vals: Int32Array;
  size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  clear(): void {
    this.size = 0;
  }

  push(key: number, val: number): void {
    let i = this.size++;
    if (i >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float32Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    const keys = this.keys;
    const vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      keys[i] = keys[p]!;
      vals[i] = vals[p]!;
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
  }

  popVal(): number {
    const keys = this.keys;
    const vals = this.vals;
    const top = vals[0]!;
    const last = --this.size;
    if (last > 0) {
      const lk = keys[last]!;
      const lv = vals[last]!;
      let i = 0;
      const half = last >> 1;
      while (i < half) {
        let c = (i << 1) + 1;
        const r = c + 1;
        if (r < last && keys[r]! < keys[c]!) c = r;
        if (lk <= keys[c]!) break;
        keys[i] = keys[c]!;
        vals[i] = vals[c]!;
        i = c;
      }
      keys[i] = lk;
      vals[i] = lv;
    }
    return top;
  }
}

// Precomputed 26-neighbor offsets and Euclidean step lengths (in voxel units)
const NB_DX = new Int8Array(26);
const NB_DY = new Int8Array(26);
const NB_DZ = new Int8Array(26);
const NB_COST = new Float32Array(26);
{
  let k = 0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        NB_DX[k] = dx;
        NB_DY[k] = dy;
        NB_DZ[k] = dz;
        NB_COST[k] = Math.hypot(dx, dy, dz);
        k++;
      }
    }
  }
}

/** Finds the nearest non-exterior voxel to `(gx, gy, gz)` within `maxRadius`. */
function findNearestSolidVoxel(
  vol: VoxelVolume,
  gx: number, gy: number, gz: number,
  maxRadius = 6,
): number {
  const { nx, ny, nz, state } = vol;
  const strideZ = nx * ny;
  const cx = Math.max(0, Math.min(nx - 1, gx));
  const cy = Math.max(0, Math.min(ny - 1, gy));
  const cz = Math.max(0, Math.min(nz - 1, gz));
  const centerIdx = cz * strideZ + cy * nx + cx;
  if (state[centerIdx] !== VOXEL_EXTERIOR) return centerIdx;

  let bestIdx = -1;
  let bestD2 = Infinity;
  for (let r = 1; r <= maxRadius; r++) {
    const x0 = Math.max(0, cx - r), x1 = Math.min(nx - 1, cx + r);
    const y0 = Math.max(0, cy - r), y1 = Math.min(ny - 1, cy + r);
    const z0 = Math.max(0, cz - r), z1 = Math.min(nz - 1, cz + r);
    for (let z = z0; z <= z1; z++) {
      const dz = z - cz;
      const zOff = z * strideZ;
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        const yzOff = zOff + y * nx;
        for (let x = x0; x <= x1; x++) {
          const idx = yzOff + x;
          if (state[idx] === VOXEL_EXTERIOR) continue;
          const dx = x - cx;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = idx;
          }
        }
      }
    }
    if (bestIdx >= 0) return bestIdx;
  }
  return -1;
}

/** Samples a bone segment onto non-exterior voxel indices. */
function rasterizeBoneSeeds(vol: VoxelVolume, bone: BoneCache): number[] {
  const { cellSize, originX, originY, originZ } = vol;
  const invCell = 1 / cellSize;
  const a = bone.segStart;
  const b = bone.segEnd;
  const len = a.distanceTo(b);
  const steps = Math.max(1, Math.ceil(len / (cellSize * 0.5)));
  const seeds = new Set<number>();

  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    const pz = a.z + (b.z - a.z) * t;
    const gx = Math.floor((px - originX) * invCell);
    const gy = Math.floor((py - originY) * invCell);
    const gz = Math.floor((pz - originZ) * invCell);
    const idx = findNearestSolidVoxel(vol, gx, gy, gz, 6);
    if (idx >= 0) seeds.add(idx);
  }
  return Array.from(seeds);
}

/** Inserts `(boneIdx, dist)` into voxel `vi`'s top-4 smallest-distance slots. */
function insertTop4(
  topIdx: Uint16Array,
  topDist: Float32Array,
  vi: number,
  boneIdx: number,
  dist: number,
): void {
  const base = vi * 4;
  if (dist >= topDist[base + 3]!) return;
  let pos = 3;
  while (pos > 0 && dist < topDist[base + pos - 1]!) {
    topDist[base + pos] = topDist[base + pos - 1]!;
    topIdx[base + pos] = topIdx[base + pos - 1]!;
    pos--;
  }
  topDist[base + pos] = dist;
  topIdx[base + pos] = boneIdx;
}

// ── 3. Main async Geodesic Voxel Binding entry point ─────────────────────────
export interface GeodesicBindParams {
  geometry: THREE.BufferGeometry;
  meshWorldMatrix: THREE.Matrix4;
  boneCache: BoneCache[];
  boneCount: number;
  resolution: 64 | 96;
  falloff: number; // Dionne & de Lasa alpha in [0..1], default 0.5
  maxInfluences: number;
  minWeight: number;
  midX?: number;
  hipWidth?: number;
  bilateralStrength?: number;
  onProgress?: (progress: number) => void;
  /** Called for any vertex on a disconnected island unreachable from all bones. */
  onFallbackVertex: (vi: number, px: number, py: number, pz: number) => void;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  boneVertexCounts: Uint32Array;
}

export async function transferWeightsGeodesicAsync(
  params: GeodesicBindParams,
): Promise<WeightTransferResult> {
  const {
    geometry,
    meshWorldMatrix,
    boneCache,
    boneCount,
    resolution,
    falloff,
    maxInfluences,
    minWeight,
    midX = 0,
    hipWidth = 0.2,
    bilateralStrength = 0.85,
    onProgress,
    onFallbackVertex,
    skinIndex,
    skinWeight,
    boneVertexCounts,
  } = params;

  const vol = buildVoxelVolume(geometry, meshWorldMatrix, resolution);
  if (onProgress) onProgress(0.15);

  const { nx, ny, nz, cellSize, originX, originY, originZ, state } = vol;
  const total = nx * ny * nz;
  const strideZ = nx * ny;

  // Safety cap: an unexpectedly huge/degenerate bbox (stray vertices, loose
  // scale, open/disconnected debris) can blow the voxel grid up to a size
  // where per-bone Dijkstra would hang the tab. Bail out to the Euclidean
  // fallback scorer for every vertex instead of risking a multi-minute solve.
  const MAX_VOXELS = 400_000;
  if (total > MAX_VOXELS || boneCache.length === 0) {
    const posAttrEarly = geometry.getAttribute('position');
    const vEarly = new THREE.Vector3();
    for (let vi = 0; vi < posAttrEarly.count; vi++) {
      vEarly.fromBufferAttribute(posAttrEarly, vi).applyMatrix4(meshWorldMatrix);
      onFallbackVertex(vi, vEarly.x, vEarly.y, vEarly.z);
    }
    if (onProgress) onProgress(1.0);
    return {
      skinIndex,
      skinWeight,
      vertexCount: posAttrEarly.count,
      activeBoneCount: boneVertexCounts.reduce((acc, c) => acc + (c > 0 ? 1 : 0), 0),
      boneVertexCounts,
    };
  }

  // Compact top-4 bone distances per voxel
  const topIdx = new Uint16Array(total * 4);
  const topDist = new Float32Array(total * 4);
  topDist.fill(Infinity);

  // Reusable Dijkstra buffers (zero per-bone allocations)
  const dist = new Float32Array(total);
  const heap = new FlatMinHeap(Math.max(1024, total >> 2));
  const scaledCost = new Float32Array(26);
  for (let k = 0; k < 26; k++) scaledCost[k] = NB_COST[k]! * cellSize;

  const nbOffsets = new Int32Array(26);
  for (let k = 0; k < 26; k++) {
    nbOffsets[k] = NB_DX[k]! + NB_DY[k]! * nx + NB_DZ[k]! * strideZ;
  }

  const runBoneDijkstra = (bone: BoneCache) => {
    const seeds = rasterizeBoneSeeds(vol, bone);
    if (seeds.length === 0) return;

    dist.fill(Infinity);
    heap.clear();
    for (const s of seeds) {
      dist[s] = 0;
      heap.push(0, s);
    }

    while (heap.size > 0) {
      const curD = heap.keys[0]!;
      const cur = heap.popVal();
      if (curD > dist[cur]!) continue;

      insertTop4(topIdx, topDist, cur, bone.index, curD);

      const z = (cur / strideZ) | 0;
      const rem = cur - z * strideZ;
      const y = (rem / nx) | 0;
      const x = rem - y * nx;

      for (let k = 0; k < 26; k++) {
        const nx2 = x + NB_DX[k]!;
        const ny2 = y + NB_DY[k]!;
        const nz2 = z + NB_DZ[k]!;
        if (nx2 < 0 || nx2 >= nx || ny2 < 0 || ny2 >= ny || nz2 < 0 || nz2 >= nz) continue;
        const nb = cur + nbOffsets[k]!;
        if (state[nb] === VOXEL_EXTERIOR) continue;
        const nd = curD + scaledCost[k]!;
        if (nd < dist[nb]!) {
          dist[nb] = nd;
          heap.push(nd, nb);
        }
      }
    }
  };

  // Run per-bone Dijkstra in small async chunks so the browser stays responsive.
  // 1 bone/tick (not 4) keeps each blocking slice short even on dense grids.
  const BONES_PER_TICK = 1;
  for (let bi = 0; bi < boneCache.length; bi += BONES_PER_TICK) {
    const end = Math.min(bi + BONES_PER_TICK, boneCache.length);
    for (let j = bi; j < end; j++) {
      runBoneDijkstra(boneCache[j]!);
    }
    if (onProgress) onProgress(0.15 + 0.7 * (end / Math.max(1, boneCache.length)));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  // Sample vertices from their containing (or nearest solid) voxel
  const posAttr = geometry.getAttribute('position');
  const vertexCount = posAttr.count;
  const invCell = 1 / cellSize;
  const alpha = Math.max(0, Math.min(1, falloff));
  const oneMinusAlpha = 1 - alpha;
  const EPS = 1e-5;
  const v = new THREE.Vector3();

  // Trilinear-interpolated falloff across the 8 surrounding voxel corners —
  // sampling a single nearest voxel (the old behaviour) makes every vertex
  // inside the same ~cellSize cell share byte-identical weights, which reads
  // as hard "square pixel" blocking on organic meshes. Blending 8 corners'
  // per-bone falloff scores removes the blocking without needing a finer grid.
  // Precompute per-bone bilateral side (+1 = left, -1 = right, 0 = centre)
  // so close limbs (e.g. feet/thighs/hands) never bleed weights across air gaps
  // when coarse voxels bridge or trilinear corners sample the opposite limb.
  const boneSide = new Int8Array(boneCount);
  for (const bc of boneCache) {
    boneSide[bc.index] = bc.side === 'left' ? 1 : bc.side === 'right' ? -1 : 0;
  }
  const bilateralBand = Math.max(0.015, hipWidth * 0.08);
  const inv2Band = 1 / (2 * bilateralBand);

  const cornerBone: number[] = [];
  const cornerWeight: number[] = [];

  for (let vi = 0; vi < vertexCount; vi++) {
    v.fromBufferAttribute(posAttr, vi).applyMatrix4(meshWorldMatrix);
    const ux = (v.x - originX) * invCell - 0.5;
    const uy = (v.y - originY) * invCell - 0.5;
    const uz = (v.z - originZ) * invCell - 0.5;
    const x0 = Math.floor(ux), y0 = Math.floor(uy), z0 = Math.floor(uz);
    const fx = ux - x0, fy = uy - y0, fz = uz - z0;

    let maskLeft = 1.0;
    let maskRight = 1.0;
    if (bilateralStrength > 0) {
      const relX = v.x - midX;
      const tL = Math.max(0, Math.min(1, (relX + bilateralBand) * inv2Band));
      maskLeft = tL <= 0 ? 0 : 1.0 - bilateralStrength * (1.0 - tL * tL * (3 - 2 * tL));
      const tR = Math.max(0, Math.min(1, (-relX + bilateralBand) * inv2Band));
      maskRight = tR <= 0 ? 0 : 1.0 - bilateralStrength * (1.0 - tR * tR * (3 - 2 * tR));
    }

    cornerBone.length = 0;
    cornerWeight.length = 0;
    const oBase = vi * 4;

    for (let cz = 0; cz <= 1; cz++) {
      const wz = cz === 0 ? 1 - fz : fz;
      for (let cy = 0; cy <= 1; cy++) {
        const wy = cy === 0 ? 1 - fy : fy;
        for (let cx = 0; cx <= 1; cx++) {
          const wx = cx === 0 ? 1 - fx : fx;
          const trilinear = wx * wy * wz;
          if (trilinear <= 1e-6) continue;
          const voxelIdx = findNearestSolidVoxel(vol, x0 + cx, y0 + cy, z0 + cz, 2);
          if (voxelIdx < 0 || !Number.isFinite(topDist[voxelIdx * 4]!)) continue;
          const vBase = voxelIdx * 4;
          for (let s = 0; s < maxInfluences; s++) {
            const d = topDist[vBase + s]!;
            if (!Number.isFinite(d)) break;
            const boneIdx = topIdx[vBase + s]!;
            const side = boneSide[boneIdx]!;
            const bMask = side === 1 ? maskLeft : side === -1 ? maskRight : 1.0;
            if (bMask <= 1e-4) continue;
            // Dionne & de Lasa (2013) closed-form geodesic falloff
            const denom = oneMinusAlpha * d + alpha * d * d + EPS;
            const w = (trilinear * bMask) / (denom * denom);
            const existing = cornerBone.indexOf(boneIdx);
            if (existing >= 0) cornerWeight[existing] = cornerWeight[existing]! + w;
            else { cornerBone.push(boneIdx); cornerWeight.push(w); }
          }
        }
      }
    }

    if (cornerBone.length === 0) {
      onFallbackVertex(vi, v.x, v.y, v.z);
      continue;
    }

    // Keep the top `maxInfluences` blended bones, normalize to sum 1.
    const order = cornerBone.map((_, i) => i).sort((a, b) => cornerWeight[b]! - cornerWeight[a]!);
    const count = Math.min(maxInfluences, order.length);
    let sum = 0;
    for (let s = 0; s < count; s++) sum += cornerWeight[order[s]!]!;

    let renormSum = 0;
    for (let s = 0; s < count; s++) {
      const wn = sum > 0 ? cornerWeight[order[s]!]! / sum : 0;
      if (wn < minWeight && s > 0) {
        skinIndex[oBase + s] = 0;
        skinWeight[oBase + s] = 0;
      } else {
        skinIndex[oBase + s] = cornerBone[order[s]!]!;
        skinWeight[oBase + s] = wn;
        renormSum += wn;
      }
    }
    for (let s = count; s < 4; s++) {
      skinIndex[oBase + s] = 0;
      skinWeight[oBase + s] = 0;
    }
    if (renormSum > 0 && renormSum !== 1) {
      const invR = 1 / renormSum;
      for (let s = 0; s < count; s++) skinWeight[oBase + s] = skinWeight[oBase + s]! * invR;
    }
    const primary = skinIndex[oBase]!;
    if (primary < boneCount) boneVertexCounts[primary]!++;
  }

  if (onProgress) onProgress(1.0);

  const activeBoneCount = boneVertexCounts.reduce((acc, c) => acc + (c > 0 ? 1 : 0), 0);
  return {
    skinIndex,
    skinWeight,
    vertexCount,
    activeBoneCount,
    boneVertexCounts,
  };
}
