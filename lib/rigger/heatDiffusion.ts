/**
 * lib/rigger/heatDiffusion.ts
 *
 * Laplacian Heat Diffusion — Phase 4 of the CC-Kit Auto-Rigger pipeline.
 *
 * Uses flat CSR typed arrays (`buildAdjacency`) and fixed-capacity typed-array
 * buffers (`INTER_SLOTS = 8`) with zero per-vertex `Set`/`Map` allocations, so
 * high-poly external meshes (500k+ vertices, ~1M triangles) smooth rapidly with
 * low memory overhead.
 */

import * as THREE from 'three';
import type { WeightTransferResult } from '@/lib/rigger/weightTransfer';

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export interface DiffusionOptions {
  /** Number of Laplacian smoothing passes (1–8). Default: 4. */
  iterations?: number;
  /** Diffusion rate λ per iteration [0–1]. Default: 0.35. */
  lambda?: number;
  /** Maximum bone influences per vertex in output (1–4). Default: 4. */
  maxInfluences?: number;
  /** Minimum weight to retain after re-normalisation. Default: 0.001. */
  minWeight?: number;
  /** Optional per-vertex anchor strength [0–1]. */
  anchorStrength?: Float32Array;
  /**
   * Blend ratio between the original raw (unsmoothed) weights and the
   * fully-diffused weights, applied once after the diffusion loop: 0 = raw
   * weights only (blocky, per-triangle), 1 = fully diffused (smooth seams).
   * Unlike `lambda` (which only changes the step size toward the same
   * converged result), this changes the actual end result. When omitted,
   * no blending is applied (pure diffused output — previous behaviour).
   */
  blend?: number;
  /** Progress callback — called periodically (`progress` in 0..1). */
  onProgress?: (progress: number) => void;
}

export interface DiffusionResult {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  vertexCount: number;
  iterationsRun: number;
  finalMaxDelta: number;
}

export interface Adjacency {
  offsets: Uint32Array;
  data: Uint32Array;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Flat CSR Adjacency Builder (zero per-vertex Set allocations)
// ─────────────────────────────────────────────────────────────────────────────

function sortSliceInPlace(arr: Uint32Array, start: number, end: number): void {
  // Small valence (typically 4–12): fast in-place insertion sort with zero heap alloc
  if (end - start <= 32) {
    for (let i = start + 1; i < end; i++) {
      const key = arr[i]!;
      let j = i - 1;
      while (j >= start && arr[j]! > key) {
        arr[j + 1] = arr[j]!;
        j--;
      }
      arr[j + 1] = key;
    }
    return;
  }
  arr.subarray(start, end).sort();
}

interface PositionWeldMap {
  vertToWeld: Uint32Array;
  weldToRep: Uint32Array;
  uniqueCount: number;
}

/**
 * Welds coincident vertices (e.g. non-indexed FBX triangles, UV seams, hard
 * normals) by quantized 3D position (0.1 mm precision on a normalized mesh).
 * Ensures all coincident vertices share identical adjacency and final smoothed
 * bone weights so skinned meshes never tear apart along seams during animation.
 */
function buildPositionWeldMap(geometry: THREE.BufferGeometry): PositionWeldMap {
  const posAttr = geometry.getAttribute('position');
  const vertexCount = posAttr.count;
  const vertToWeld = new Uint32Array(vertexCount);
  const weldToRepBuf = new Uint32Array(vertexCount);
  const map = new Map<string, number>();
  let uniqueCount = 0;

  for (let i = 0; i < vertexCount; i++) {
    const qx = Math.round(posAttr.getX(i) * 1e4);
    const qy = Math.round(posAttr.getY(i) * 1e4);
    const qz = Math.round(posAttr.getZ(i) * 1e4);
    const key = `${qx},${qy},${qz}`;
    let id = map.get(key);
    if (id === undefined) {
      id = uniqueCount++;
      map.set(key, id);
      weldToRepBuf[id] = i;
    }
    vertToWeld[i] = id;
  }

  return {
    vertToWeld,
    weldToRep: weldToRepBuf.subarray(0, uniqueCount),
    uniqueCount,
  };
}

function gatherWeldedInputs(
  rawIdx: Uint16Array,
  rawWgt: Float32Array,
  weldToRep: Uint32Array,
  anchorStrength?: Float32Array,
): { idx: Uint16Array; wgt: Float32Array; anchor?: Float32Array } {
  const uniqueCount = weldToRep.length;
  const idx = new Uint16Array(uniqueCount * 4);
  const wgt = new Float32Array(uniqueCount * 4);
  const anchor = anchorStrength ? new Float32Array(uniqueCount) : undefined;

  for (let w = 0; w < uniqueCount; w++) {
    const rep = weldToRep[w]!;
    const src4 = rep * 4;
    const dst4 = w * 4;
    idx[dst4]     = rawIdx[src4]!;
    idx[dst4 + 1] = rawIdx[src4 + 1]!;
    idx[dst4 + 2] = rawIdx[src4 + 2]!;
    idx[dst4 + 3] = rawIdx[src4 + 3]!;
    wgt[dst4]     = rawWgt[src4]!;
    wgt[dst4 + 1] = rawWgt[src4 + 1]!;
    wgt[dst4 + 2] = rawWgt[src4 + 2]!;
    wgt[dst4 + 3] = rawWgt[src4 + 3]!;
    if (anchor && anchorStrength) {
      anchor[w] = anchorStrength[rep]!;
    }
  }

  return { idx, wgt, anchor };
}

function scatterWeldedOutputs(
  weldIdx: Uint16Array,
  weldWgt: Float32Array,
  vertToWeld: Uint32Array,
): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const vertexCount = vertToWeld.length;
  const skinIndex = new Uint16Array(vertexCount * 4);
  const skinWeight = new Float32Array(vertexCount * 4);

  for (let v = 0; v < vertexCount; v++) {
    const w4 = vertToWeld[v]! * 4;
    const v4 = v * 4;
    skinIndex[v4]     = weldIdx[w4]!;
    skinIndex[v4 + 1] = weldIdx[w4 + 1]!;
    skinIndex[v4 + 2] = weldIdx[w4 + 2]!;
    skinIndex[v4 + 3] = weldIdx[w4 + 3]!;
    skinWeight[v4]     = weldWgt[w4]!;
    skinWeight[v4 + 1] = weldWgt[w4 + 1]!;
    skinWeight[v4 + 2] = weldWgt[w4 + 2]!;
    skinWeight[v4 + 3] = weldWgt[w4 + 3]!;
  }

  return { skinIndex, skinWeight };
}

/**
 * Builds deduplicated vertex edge-adjacency using flat typed arrays.
 * When `vertToWeld` / `weldedCount` are provided, edges are mapped into welded
 * vertex space so coincident seam/non-indexed vertices share neighbours.
 */
export function buildAdjacency(
  geometry: THREE.BufferGeometry,
  vertToWeld?: Uint32Array,
  weldedCount?: number,
): Adjacency {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) {
    throw new Error('[heatDiffusion] Geometry has no position attribute.');
  }
  const rawVertexCount = posAttr.count;
  const vertexCount = weldedCount ?? rawVertexCount;
  const deg = new Uint32Array(vertexCount);
  const index = geometry.index;

  // Pass 1: count raw edge incidences per vertex
  if (index !== null) {
    const idx = index.array;
    for (let f = 0; f + 2 < idx.length; f += 3) {
      const ra = idx[f]!;
      const rb = idx[f + 1]!;
      const rc = idx[f + 2]!;
      if (ra >= rawVertexCount || rb >= rawVertexCount || rc >= rawVertexCount) continue;
      const a = vertToWeld ? vertToWeld[ra]! : ra;
      const b = vertToWeld ? vertToWeld[rb]! : rb;
      const c = vertToWeld ? vertToWeld[rc]! : rc;
      if (a !== b) { deg[a]!++; deg[b]!++; }
      if (b !== c) { deg[b]!++; deg[c]!++; }
      if (c !== a) { deg[c]!++; deg[a]!++; }
    }
  } else {
    for (let f = 0; f + 2 < rawVertexCount; f += 3) {
      const a = vertToWeld ? vertToWeld[f]! : f;
      const b = vertToWeld ? vertToWeld[f + 1]! : f + 1;
      const c = vertToWeld ? vertToWeld[f + 2]! : f + 2;
      if (a !== b) { deg[a]!++; deg[b]!++; }
      if (b !== c) { deg[b]!++; deg[c]!++; }
      if (c !== a) { deg[c]!++; deg[a]!++; }
    }
  }

  // Pass 2: prefix sum raw offsets & fill raw neighbour slots
  const rawOffsets = new Uint32Array(vertexCount + 1);
  let totalRaw = 0;
  for (let i = 0; i < vertexCount; i++) {
    rawOffsets[i] = totalRaw;
    totalRaw += deg[i]!;
  }
  rawOffsets[vertexCount] = totalRaw;

  const rawTargets = new Uint32Array(totalRaw);
  const writePtr = new Uint32Array(rawOffsets.subarray(0, vertexCount));

  if (index !== null) {
    const idx = index.array;
    for (let f = 0; f + 2 < idx.length; f += 3) {
      const ra = idx[f]!;
      const rb = idx[f + 1]!;
      const rc = idx[f + 2]!;
      if (ra >= rawVertexCount || rb >= rawVertexCount || rc >= rawVertexCount) continue;
      const a = vertToWeld ? vertToWeld[ra]! : ra;
      const b = vertToWeld ? vertToWeld[rb]! : rb;
      const c = vertToWeld ? vertToWeld[rc]! : rc;
      if (a !== b) {
        rawTargets[writePtr[a]!++] = b;
        rawTargets[writePtr[b]!++] = a;
      }
      if (b !== c) {
        rawTargets[writePtr[b]!++] = c;
        rawTargets[writePtr[c]!++] = b;
      }
      if (c !== a) {
        rawTargets[writePtr[c]!++] = a;
        rawTargets[writePtr[a]!++] = c;
      }
    }
  } else {
    for (let f = 0; f + 2 < rawVertexCount; f += 3) {
      const a = vertToWeld ? vertToWeld[f]! : f;
      const b = vertToWeld ? vertToWeld[f + 1]! : f + 1;
      const c = vertToWeld ? vertToWeld[f + 2]! : f + 2;
      if (a !== b) {
        rawTargets[writePtr[a]!++] = b;
        rawTargets[writePtr[b]!++] = a;
      }
      if (b !== c) {
        rawTargets[writePtr[b]!++] = c;
        rawTargets[writePtr[c]!++] = b;
      }
      if (c !== a) {
        rawTargets[writePtr[c]!++] = a;
        rawTargets[writePtr[a]!++] = c;
      }
    }
  }

  // Pass 3: sort & deduplicate each vertex's slice in-place forward (safe since uniquePtr <= start)
  const offsets = rawOffsets; // reuse allocation safely
  let uniquePtr = 0;
  for (let i = 0; i < vertexCount; i++) {
    const start = offsets[i]!;
    const end = offsets[i + 1]!;
    offsets[i] = uniquePtr;
    if (start >= end) continue;

    sortSliceInPlace(rawTargets, start, end);
    let prev = -1;
    for (let k = start; k < end; k++) {
      const nb = rawTargets[k]!;
      if (nb !== prev) {
        rawTargets[uniquePtr++] = nb;
        prev = nb;
      }
    }
  }
  offsets[vertexCount] = uniquePtr;

  const data = rawTargets.slice(0, uniquePtr);
  return { offsets, data };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Typed Sparse Buffers & Zero-Allocation Laplacian Pass
// ─────────────────────────────────────────────────────────────────────────────

const INTER_SLOTS = 8;

interface DiffusionWorkspace {
  curIdx: Uint16Array;
  curWgt: Float32Array;
  nxtIdx: Uint16Array;
  nxtWgt: Float32Array;
  boneAcc: Float32Array;
  boneSeen: Uint8Array;
  touchedBones: Uint16Array;
  topBone: Uint16Array;
  topWgt: Float32Array;
}

function createWorkspace(
  rawIdx: Uint16Array,
  rawWgt: Float32Array,
  vertexCount: number,
): DiffusionWorkspace {
  let maxBoneIdx = 0;
  const len4 = vertexCount * 4;
  for (let i = 0; i < len4; i++) {
    if (rawWgt[i]! > 0 && rawIdx[i]! > maxBoneIdx) {
      maxBoneIdx = rawIdx[i]!;
    }
  }
  const boneSpace = maxBoneIdx + 1;

  const curIdx = new Uint16Array(vertexCount * INTER_SLOTS);
  const curWgt = new Float32Array(vertexCount * INTER_SLOTS);
  const nxtIdx = new Uint16Array(vertexCount * INTER_SLOTS);
  const nxtWgt = new Float32Array(vertexCount * INTER_SLOTS);

  for (let vi = 0; vi < vertexCount; vi++) {
    const src = vi * 4;
    const dst = vi * INTER_SLOTS;
    for (let s = 0; s < 4; s++) {
      curIdx[dst + s] = rawIdx[src + s]!;
      curWgt[dst + s] = rawWgt[src + s]!;
    }
  }

  return {
    curIdx,
    curWgt,
    nxtIdx,
    nxtWgt,
    boneAcc: new Float32Array(boneSpace),
    boneSeen: new Uint8Array(boneSpace),
    touchedBones: new Uint16Array(boneSpace),
    topBone: new Uint16Array(INTER_SLOTS),
    topWgt: new Float32Array(INTER_SLOTS),
  };
}

function stepVertexRange(
  startVi: number,
  endVi: number,
  ws: DiffusionWorkspace,
  adjacency: Adjacency,
  lambda: number,
  anchorStrength: Float32Array | undefined,
): number {
  const { curIdx, curWgt, nxtIdx, nxtWgt, boneAcc, boneSeen, touchedBones, topBone, topWgt } = ws;
  const { offsets, data } = adjacency;
  let maxDelta = 0;

  for (let vi = startVi; vi < endVi; vi++) {
    const base = vi * INTER_SLOTS;
    const anchor = anchorStrength ? (anchorStrength[vi] ?? 0) : 0;
    const effLambda = lambda * (1 - anchor);

    const nbStart = offsets[vi]!;
    const nbEnd = offsets[vi + 1]!;
    const nbCount = nbEnd - nbStart;

    if (nbCount === 0 || effLambda <= 0) {
      for (let s = 0; s < INTER_SLOTS; s++) {
        nxtIdx[base + s] = curIdx[base + s]!;
        nxtWgt[base + s] = curWgt[base + s]!;
      }
      continue;
    }

    const selfScale = 1 - effLambda;
    const nbScale = effLambda / nbCount;
    let touchedCount = 0;

    // Self weights
    for (let s = 0; s < INTER_SLOTS; s++) {
      const w = curWgt[base + s]!;
      if (w <= 0) break;
      const b = curIdx[base + s]!;
      if (!boneSeen[b]) {
        boneSeen[b] = 1;
        touchedBones[touchedCount++] = b;
      }
      boneAcc[b]! += w * selfScale;
    }

    // Neighbour weights
    for (let ni = nbStart; ni < nbEnd; ni++) {
      const nBase = data[ni]! * INTER_SLOTS;
      for (let s = 0; s < INTER_SLOTS; s++) {
        const w = curWgt[nBase + s]!;
        if (w <= 0) break;
        const b = curIdx[nBase + s]!;
        if (!boneSeen[b]) {
          boneSeen[b] = 1;
          touchedBones[touchedCount++] = b;
        }
        boneAcc[b]! += w * nbScale;
      }
    }

    // Keep top INTER_SLOTS descending & reset accumulators
    let topCount = 0;
    for (let t = 0; t < touchedCount; t++) {
      const b = touchedBones[t]!;
      const newW = boneAcc[b]!;
      boneAcc[b] = 0;
      boneSeen[b] = 0;
      if (newW <= 1e-6) continue;

      if (topCount < INTER_SLOTS) {
        let pos = topCount++;
        while (pos > 0 && topWgt[pos - 1]! < newW) {
          topWgt[pos] = topWgt[pos - 1]!;
          topBone[pos] = topBone[pos - 1]!;
          pos--;
        }
        topWgt[pos] = newW;
        topBone[pos] = b;
      } else if (newW > topWgt[INTER_SLOTS - 1]!) {
        let pos = INTER_SLOTS - 1;
        while (pos > 0 && topWgt[pos - 1]! < newW) {
          topWgt[pos] = topWgt[pos - 1]!;
          topBone[pos] = topBone[pos - 1]!;
          pos--;
        }
        topWgt[pos] = newW;
        topBone[pos] = b;
      }
    }

    let sum = 0;
    for (let s = 0; s < topCount; s++) sum += topWgt[s]!;

    if (sum > 0) {
      const invSum = 1 / sum;
      for (let s = 0; s < topCount; s++) {
        const normalizedW = topWgt[s]! * invSum;
        const b = topBone[s]!;
        nxtIdx[base + s] = b;
        nxtWgt[base + s] = normalizedW;

        // Track convergence delta against previous self weight
        let prevW = 0;
        for (let k = 0; k < INTER_SLOTS; k++) {
          const cw = curWgt[base + k]!;
          if (cw <= 0) break;
          if (curIdx[base + k]! === b) {
            prevW = cw;
            break;
          }
        }
        const delta = Math.abs(normalizedW - prevW);
        if (delta > maxDelta) maxDelta = delta;
      }
      for (let s = topCount; s < INTER_SLOTS; s++) {
        nxtIdx[base + s] = 0;
        nxtWgt[base + s] = 0;
      }
    } else {
      for (let s = 0; s < INTER_SLOTS; s++) {
        nxtIdx[base + s] = curIdx[base + s]!;
        nxtWgt[base + s] = curWgt[base + s]!;
      }
    }
  }

  return maxDelta;
}

function packWorkspace(
  ws: DiffusionWorkspace,
  vertexCount: number,
  maxInfluences: number,
  minWeight: number,
): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const { curIdx, curWgt } = ws;
  const skinIndex = new Uint16Array(vertexCount * 4);
  const skinWeight = new Float32Array(vertexCount * 4);

  for (let vi = 0; vi < vertexCount; vi++) {
    const src = vi * INTER_SLOTS;
    const dst = vi * 4;

    let sum = 0;
    let count = 0;
    for (let s = 0; s < maxInfluences; s++) {
      const w = curWgt[src + s]!;
      if (w < minWeight) break;
      sum += w;
      count++;
    }

    if (count === 0) {
      skinIndex[dst] = curIdx[src]!;
      skinWeight[dst] = 1.0;
      continue;
    }

    const invSum = 1 / sum;
    for (let s = 0; s < count; s++) {
      skinIndex[dst + s] = curIdx[src + s]!;
      skinWeight[dst + s] = curWgt[src + s]! * invSum;
    }
  }

  return { skinIndex, skinWeight };
}

function swapWorkspaceBuffers(ws: DiffusionWorkspace): void {
  const tmpIdx = ws.curIdx;
  ws.curIdx = ws.nxtIdx;
  ws.nxtIdx = tmpIdx;

  const tmpWgt = ws.curWgt;
  ws.curWgt = ws.nxtWgt;
  ws.nxtWgt = tmpWgt;
}

/**
 * Blends raw (unsmoothed, per-triangle) weights with fully-diffused weights
 * per vertex, at ratio `blend` (0 = raw only, 1 = diffused only), then
 * re-normalises to the top `maxInfluences` bones. This is what makes the
 * "Bilateral Symmetry" / smoothing-strength slider actually change the final
 * result — `lambda` alone only changes how fast the loop *converges* to the
 * same fixed point, not where it ends up.
 */
function blendRawAndDiffused(
  rawIdx: Uint16Array,
  rawWgt: Float32Array,
  diffIdx: Uint16Array,
  diffWgt: Float32Array,
  vertexCount: number,
  blend: number,
  maxInfluences: number,
  minWeight: number,
): { skinIndex: Uint16Array; skinWeight: Float32Array } {
  const b = Math.max(0, Math.min(1, blend));
  const skinIndex = new Uint16Array(vertexCount * 4);
  const skinWeight = new Float32Array(vertexCount * 4);

  const mergeBones = new Uint16Array(8);
  const mergeWgts = new Float32Array(8);

  for (let vi = 0; vi < vertexCount; vi++) {
    const base = vi * 4;
    let mergeCount = 0;

    for (let s = 0; s < 4; s++) {
      const w = rawWgt[base + s]!;
      if (w <= 0) break;
      mergeBones[mergeCount] = rawIdx[base + s]!;
      mergeWgts[mergeCount] = w * (1 - b);
      mergeCount++;
    }
    for (let s = 0; s < 4; s++) {
      const w = diffWgt[base + s]!;
      if (w <= 0) break;
      const bone = diffIdx[base + s]!;
      const contribution = w * b;
      let found = -1;
      for (let m = 0; m < mergeCount; m++) {
        if (mergeBones[m] === bone) { found = m; break; }
      }
      if (found >= 0) {
        mergeWgts[found] += contribution;
      } else if (mergeCount < 8) {
        mergeBones[mergeCount] = bone;
        mergeWgts[mergeCount] = contribution;
        mergeCount++;
      }
    }

    // Selection sort top maxInfluences descending by weight
    const topN = Math.min(maxInfluences, mergeCount);
    for (let t = 0; t < topN; t++) {
      let maxIdx = t;
      for (let m = t + 1; m < mergeCount; m++) {
        if (mergeWgts[m]! > mergeWgts[maxIdx]!) maxIdx = m;
      }
      if (maxIdx !== t) {
        const tb = mergeBones[t]!, tw = mergeWgts[t]!;
        mergeBones[t] = mergeBones[maxIdx]!; mergeWgts[t] = mergeWgts[maxIdx]!;
        mergeBones[maxIdx] = tb; mergeWgts[maxIdx] = tw;
      }
    }

    let sum = 0;
    let count = 0;
    for (let t = 0; t < topN; t++) {
      if (mergeWgts[t]! < minWeight) break;
      sum += mergeWgts[t]!;
      count++;
    }

    const dst = vi * 4;
    if (count === 0) {
      skinIndex[dst] = mergeCount > 0 ? mergeBones[0]! : rawIdx[base]!;
      skinWeight[dst] = 1.0;
      continue;
    }

    const invSum = 1 / sum;
    for (let s = 0; s < count; s++) {
      skinIndex[dst + s] = mergeBones[s]!;
      skinWeight[dst + s] = mergeWgts[s]! * invSum;
    }
  }

  return { skinIndex, skinWeight };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Main exported functions (sync + async)
// ─────────────────────────────────────────────────────────────────────────────

export function diffuseWeights(
  rawResult: WeightTransferResult,
  geometry: THREE.BufferGeometry,
  options: DiffusionOptions = {},
): DiffusionResult {
  const iterations = Math.max(1, Math.round(options.iterations ?? 4));
  const lambda = Math.max(0, Math.min(1, options.lambda ?? 0.35));
  const maxInfluences = Math.min(4, Math.max(1, options.maxInfluences ?? 4));
  const minWeight = options.minWeight ?? 0.001;
  const anchorStrength = options.anchorStrength;
  const onProgress = options.onProgress;

  const { vertexCount, skinIndex: rawIdx, skinWeight: rawWgt } = rawResult;
  const weld = buildPositionWeldMap(geometry);
  const useWeld = weld.uniqueCount < vertexCount;
  const activeCount = useWeld ? weld.uniqueCount : vertexCount;
  const adjacency = useWeld
    ? buildAdjacency(geometry, weld.vertToWeld, weld.uniqueCount)
    : buildAdjacency(geometry);

  const gathered = useWeld
    ? gatherWeldedInputs(rawIdx, rawWgt, weld.weldToRep, anchorStrength)
    : { idx: rawIdx, wgt: rawWgt, anchor: anchorStrength };
  const ws = createWorkspace(gathered.idx, gathered.wgt, activeCount);

  const CONVERGE_THRESHOLD = 5e-5;
  let iterationsRun = 0;
  let finalMaxDelta = 0;

  for (let iter = 0; iter < iterations; iter++) {
    finalMaxDelta = stepVertexRange(0, activeCount, ws, adjacency, lambda, gathered.anchor);
    swapWorkspaceBuffers(ws);
    iterationsRun++;

    if (onProgress) onProgress((iter + 1) / iterations);
    if (finalMaxDelta < CONVERGE_THRESHOLD) break;
  }

  const packed = packWorkspace(ws, activeCount, maxInfluences, minWeight);
  const finalPacked = options.blend !== undefined
    ? blendRawAndDiffused(gathered.idx, gathered.wgt, packed.skinIndex, packed.skinWeight, activeCount, options.blend, maxInfluences, minWeight)
    : packed;
  const { skinIndex, skinWeight } = useWeld
    ? scatterWeldedOutputs(finalPacked.skinIndex, finalPacked.skinWeight, weld.vertToWeld)
    : finalPacked;
  return { skinIndex, skinWeight, vertexCount, iterationsRun, finalMaxDelta };
}

export function applyDiffusedWeightsToGeometry(
  rawResult: WeightTransferResult,
  geometry: THREE.BufferGeometry,
  options?: DiffusionOptions,
): THREE.BufferGeometry {
  const result = diffuseWeights(rawResult, geometry, options);

  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(result.skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(result.skinWeight, 4));
  return geometry;
}

/**
 * Chunked async Laplacian diffusion yielding every ~25,000 vertices so dense
 * external sculpts (500k+ verts) stay responsive without freezing the browser tab.
 */
export async function diffuseWeightsAsync(
  rawResult: WeightTransferResult,
  geometry: THREE.BufferGeometry,
  options: DiffusionOptions = {},
): Promise<DiffusionResult> {
  const iterations = Math.max(1, Math.round(options.iterations ?? 4));
  const lambda = Math.max(0, Math.min(1, options.lambda ?? 0.35));
  const maxInfluences = Math.min(4, Math.max(1, options.maxInfluences ?? 4));
  const minWeight = options.minWeight ?? 0.001;
  const anchorStrength = options.anchorStrength;
  const onProgress = options.onProgress;

  const { vertexCount, skinIndex: rawIdx, skinWeight: rawWgt } = rawResult;
  const weld = buildPositionWeldMap(geometry);
  const useWeld = weld.uniqueCount < vertexCount;
  const activeCount = useWeld ? weld.uniqueCount : vertexCount;
  const adjacency = useWeld
    ? buildAdjacency(geometry, weld.vertToWeld, weld.uniqueCount)
    : buildAdjacency(geometry);

  const gathered = useWeld
    ? gatherWeldedInputs(rawIdx, rawWgt, weld.weldToRep, anchorStrength)
    : { idx: rawIdx, wgt: rawWgt, anchor: anchorStrength };
  const ws = createWorkspace(gathered.idx, gathered.wgt, activeCount);

  const CONVERGE_THRESHOLD = 5e-5;
  const CHUNK_VERTS = 25000;
  let iterationsRun = 0;
  let finalMaxDelta = 0;

  for (let iter = 0; iter < iterations; iter++) {
    let iterMaxDelta = 0;
    for (let start = 0; start < activeCount; start += CHUNK_VERTS) {
      await new Promise<void>((r) => setTimeout(r, 0));
      const end = Math.min(activeCount, start + CHUNK_VERTS);
      const chunkMax = stepVertexRange(start, end, ws, adjacency, lambda, gathered.anchor);
      if (chunkMax > iterMaxDelta) iterMaxDelta = chunkMax;
      if (onProgress) {
        onProgress((iter + end / Math.max(1, activeCount)) / iterations);
      }
    }

    finalMaxDelta = iterMaxDelta;
    swapWorkspaceBuffers(ws);
    iterationsRun++;

    if (finalMaxDelta < CONVERGE_THRESHOLD) break;
  }

  const packed = packWorkspace(ws, activeCount, maxInfluences, minWeight);
  const finalPacked = options.blend !== undefined
    ? blendRawAndDiffused(gathered.idx, gathered.wgt, packed.skinIndex, packed.skinWeight, activeCount, options.blend, maxInfluences, minWeight)
    : packed;
  const { skinIndex, skinWeight } = useWeld
    ? scatterWeldedOutputs(finalPacked.skinIndex, finalPacked.skinWeight, weld.vertToWeld)
    : finalPacked;
  return { skinIndex, skinWeight, vertexCount, iterationsRun, finalMaxDelta };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Anchor & diagnostic helpers
// ─────────────────────────────────────────────────────────────────────────────

export function buildJointAnchorStrength(
  geometry: THREE.BufferGeometry,
  boneWorldPositions: Map<string, THREE.Vector3>,
  meshWorldMatrix: THREE.Matrix4 = new THREE.Matrix4(),
  pinRadius = 0.03,
  blendRadius = 0.08,
): Float32Array {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) {
    throw new Error('[heatDiffusion] Geometry has no position attribute.');
  }

  const vertexCount = posAttr.count;
  const anchor = new Float32Array(vertexCount);

  const jointPositions = Array.from(boneWorldPositions.values());
  if (jointPositions.length === 0) return anchor;

  const vWorld = new THREE.Vector3();
  const bandWidth = Math.max(1e-6, blendRadius - pinRadius);

  for (let vi = 0; vi < vertexCount; vi++) {
    vWorld.fromBufferAttribute(posAttr, vi).applyMatrix4(meshWorldMatrix);

    let minDist = Infinity;
    for (const jPos of jointPositions) {
      const d = vWorld.distanceTo(jPos);
      if (d < minDist) minDist = d;
    }

    if (minDist <= pinRadius) {
      anchor[vi] = 1.0;
    } else if (minDist >= blendRadius) {
      anchor[vi] = 0.0;
    } else {
      const t = (minDist - pinRadius) / bandWidth;
      anchor[vi] = 1 - t * t * (3 - 2 * t);
    }
  }

  return anchor;
}

export function computeWeightEntropy(skinWeight: Float32Array, vertexCount: number): number {
  let totalEntropy = 0;
  const LOG2_4 = Math.log2(4);

  for (let vi = 0; vi < vertexCount; vi++) {
    const base = vi * 4;
    let H = 0;
    for (let s = 0; s < 4; s++) {
      const w = skinWeight[base + s]!;
      if (w > 1e-7) H -= w * Math.log2(w);
    }
    totalEntropy += H / LOG2_4;
  }

  return totalEntropy / vertexCount;
}

export function diffusionSummary(result: DiffusionResult, maxIterations: number): string {
  const converged = result.finalMaxDelta < 5e-5;
  const entropy = computeWeightEntropy(result.skinWeight, result.vertexCount);

  const entropyLabel =
    entropy > 0.6 ? 'very soft / over-smoothed' :
    entropy > 0.35 ? 'well-blended' :
    entropy > 0.15 ? 'moderate' :
                     'stiff / under-smoothed';

  return [
    `Iterations:     ${result.iterationsRun} / ${maxIterations}`,
    `Final Δmax:     ${result.finalMaxDelta.toFixed(6)}  (converged: ${converged ? 'yes' : 'no'})`,
    `Weight entropy: ${entropy.toFixed(3)}  (${entropyLabel})`,
  ].join('\n');
}
