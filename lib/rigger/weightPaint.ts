/**
 * lib/rigger/weightPaint.ts
 *
 * Interactive Weight Painting — manual brush-based skin weight editing on
 * top of the automatic weight transfer + diffusion pipeline. Mutates the
 * interleaved `skinIndex`/`skinWeight` typed arrays in place (same layout
 * produced by `weightTransfer.ts` / `heatDiffusion.ts`): 4 slots per vertex.
 */

import * as THREE from 'three';
import type { Adjacency } from '@/lib/rigger/heatDiffusion';
import { queryVerticesInRadius, type VertexGrid } from '@/lib/rigger/meshBvh';

/** Common shape of `WeightTransferResult` and `DiffusionResult` — only the
 * mutable typed arrays painting touches, so either can be passed in. */
export interface WeightArrays {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  vertexCount: number;
}

export type BrushMode = 'add' | 'subtract' | 'smooth';

export interface PaintStroke {
  boneIndex: number;
  /** Mirrored bone index to also edit when `mirror` is enabled, if any. */
  mirrorBoneIndex?: number;
  mode: BrushMode;
  /** Brush radius in world units (meters). */
  radius: number;
  /** Brush strength per application, 0..1. */
  strength: number;
  mirror: boolean;
  /** World-space X of the bilateral mid-plane, for mirrored point reflection. */
  mirrorMidX: number;
}

export interface WeightSnapshot {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
}

const MAX_SLOTS = 4;
const _slotBone = new Int32Array(MAX_SLOTS);
const _slotWeight = new Float32Array(MAX_SLOTS);

function smoothFalloff(distSq: number, radiusSq: number): number {
  if (radiusSq <= 1e-12) return 1;
  const t = Math.max(0, Math.min(1, 1 - distSq / radiusSq));
  return t * t * (3 - 2 * t); // smoothstep
}

/** Reads a vertex's 4 (boneIndex, weight) slots into the scratch buffers. */
function readSlots(weights: WeightArrays, vi: number): number {
  const base = vi * MAX_SLOTS;
  let count = 0;
  for (let s = 0; s < MAX_SLOTS; s++) {
    const w = weights.skinWeight[base + s]!;
    if (w <= 0) break;
    _slotBone[count] = weights.skinIndex[base + s]!;
    _slotWeight[count] = w;
    count++;
  }
  return count;
}

function writeSlots(weights: WeightArrays, vi: number, count: number): void {
  const base = vi * MAX_SLOTS;
  let sum = 0;
  for (let s = 0; s < count; s++) sum += _slotWeight[s]!;
  const inv = sum > 0 ? 1 / sum : 0;
  for (let s = 0; s < MAX_SLOTS; s++) {
    if (s < count && _slotWeight[s]! > 1e-4) {
      weights.skinIndex[base + s] = _slotBone[s]!;
      weights.skinWeight[base + s] = _slotWeight[s]! * inv;
    } else {
      weights.skinIndex[base + s] = 0;
      weights.skinWeight[base + s] = 0;
    }
  }
}

function applyAddSubtract(
  weights: WeightArrays,
  vi: number,
  boneIndex: number,
  delta: number, // positive = add, negative = subtract
): void {
  let count = readSlots(weights, vi);
  let slot = -1;
  for (let s = 0; s < count; s++) {
    if (_slotBone[s] === boneIndex) { slot = s; break; }
  }
  if (slot === -1) {
    if (delta <= 0) return; // nothing to subtract from
    if (count >= MAX_SLOTS) {
      // Replace the weakest existing influence to make room
      let weakest = 0;
      for (let s = 1; s < count; s++) if (_slotWeight[s]! < _slotWeight[weakest]!) weakest = s;
      slot = weakest;
      _slotBone[slot] = boneIndex;
      _slotWeight[slot] = 0;
    } else {
      slot = count;
      _slotBone[slot] = boneIndex;
      _slotWeight[slot] = 0;
      count++;
    }
  }

  const target = delta > 0 ? 1 : 0;
  _slotWeight[slot] = _slotWeight[slot]! + (target - _slotWeight[slot]!) * Math.abs(delta);

  // Redistribute the complementary delta across the other slots proportionally
  // so the vertex's raw (pre-normalize) sum trends back toward 1.0.
  const othersSum = (() => {
    let s2 = 0;
    for (let s = 0; s < count; s++) if (s !== slot) s2 += _slotWeight[s]!;
    return s2;
  })();
  if (othersSum > 1e-6) {
    const shrink = Math.max(0, 1 - _slotWeight[slot]!) / othersSum;
    for (let s = 0; s < count; s++) {
      if (s !== slot) _slotWeight[s] = _slotWeight[s]! * Math.min(1, shrink);
    }
  }

  writeSlots(weights, vi, count);
}

function applySmooth(
  weights: WeightArrays,
  vi: number,
  boneIndex: number,
  adjacency: Adjacency | undefined,
  strength: number,
): void {
  if (!adjacency) return;
  const { offsets, data } = adjacency;
  const nbStart = offsets[vi];
  const nbEnd = offsets[vi + 1];
  if (nbStart === undefined || nbEnd === undefined || nbEnd <= nbStart) return;

  let neighborSum = 0;
  let neighborCount = 0;
  for (let ni = nbStart; ni < nbEnd; ni++) {
    const nv = data[ni]!;
    const base = nv * MAX_SLOTS;
    for (let s = 0; s < MAX_SLOTS; s++) {
      if (weights.skinIndex[base + s] === boneIndex && weights.skinWeight[base + s]! > 0) {
        neighborSum += weights.skinWeight[base + s]!;
        break;
      }
    }
    neighborCount++;
  }
  if (neighborCount === 0) return;
  const neighborAvg = neighborSum / neighborCount;

  const count = readSlots(weights, vi);
  let slot = -1;
  for (let s = 0; s < count; s++) if (_slotBone[s] === boneIndex) { slot = s; break; }
  const current = slot >= 0 ? _slotWeight[slot]! : 0;
  const blended = current + (neighborAvg - current) * strength;

  if (slot === -1) {
    if (blended <= 1e-4 || count >= MAX_SLOTS) return;
    _slotBone[count] = boneIndex;
    _slotWeight[count] = blended;
    writeSlots(weights, vi, count + 1);
  } else {
    _slotWeight[slot] = blended;
    writeSlots(weights, vi, count);
  }
}

/**
 * Surface-locked vertex query: starts at the vertex closest to `(px, py, pz)`
 * and BFS-walks `adjacency` edges while staying within `radius`. Prevents the
 * brush from bleeding across air gaps or into separate mesh islands.
 */
function queryConnectedVerticesInRadius(
  vertexGrid: VertexGrid,
  px: number,
  py: number,
  pz: number,
  radius: number,
  adjacency: Adjacency,
): number[] {
  const candidates = queryVerticesInRadius(vertexGrid, px, py, pz, radius);
  if (candidates.length === 0) return candidates;

  const pos = vertexGrid.positions;
  const radiusSq = radius * radius;

  // Pick closest vertex to the brush hit point as the surface seed
  let seed = candidates[0]!;
  let bestDistSq = Infinity;
  for (const vi of candidates) {
    const ox = pos[vi * 3]! - px;
    const oy = pos[vi * 3 + 1]! - py;
    const oz = pos[vi * 3 + 2]! - pz;
    const dSq = ox * ox + oy * oy + oz * oz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      seed = vi;
    }
  }

  const visited = new Set<number>([seed]);
  const queue: number[] = [seed];
  const { offsets, data } = adjacency;

  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]!;
    const start = offsets[u];
    const end = offsets[u + 1];
    if (start === undefined || end === undefined) continue;
    for (let i = start; i < end; i++) {
      const nb = data[i]!;
      if (visited.has(nb)) continue;
      const ox = pos[nb * 3]! - px;
      const oy = pos[nb * 3 + 1]! - py;
      const oz = pos[nb * 3 + 2]! - pz;
      if (ox * ox + oy * oy + oz * oz <= radiusSq) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }

  return queue;
}

/**
 * Applies one brush sample at `point` (world space) to `weights` in place.
 * Returns the set of vertex indices that were touched, for targeted
 * buffer/heatmap patching by the caller.
 */
export function applyPaintAtPoint(
  weights: WeightArrays,
  vertexGrid: VertexGrid,
  point: THREE.Vector3,
  stroke: PaintStroke,
  adjacency?: Adjacency,
): Set<number> {
  const touched = new Set<number>();
  const radiusSq = stroke.radius * stroke.radius;

  const paintOne = (px: number, py: number, pz: number, boneIndex: number) => {
    const verts = adjacency
      ? queryConnectedVerticesInRadius(vertexGrid, px, py, pz, stroke.radius, adjacency)
      : queryVerticesInRadius(vertexGrid, px, py, pz, stroke.radius);
    for (const vi of verts) {
      const ox = vertexGrid.positions[vi * 3]! - px;
      const oy = vertexGrid.positions[vi * 3 + 1]! - py;
      const oz = vertexGrid.positions[vi * 3 + 2]! - pz;
      const distSq = ox * ox + oy * oy + oz * oz;
      const falloff = smoothFalloff(distSq, radiusSq);
      if (falloff <= 0) continue;
      const effective = stroke.strength * falloff;

      if (stroke.mode === 'add') applyAddSubtract(weights, vi, boneIndex, effective);
      else if (stroke.mode === 'subtract') applyAddSubtract(weights, vi, boneIndex, -effective);
      else applySmooth(weights, vi, boneIndex, adjacency, effective);

      touched.add(vi);
    }
  };

  paintOne(point.x, point.y, point.z, stroke.boneIndex);

  if (stroke.mirror && stroke.mirrorBoneIndex !== undefined) {
    const mx = stroke.mirrorMidX + (stroke.mirrorMidX - point.x);
    paintOne(mx, point.y, point.z, stroke.mirrorBoneIndex);
  }

  return touched;
}

/** Cheap typed-array copy for undo history. */
export function captureWeightSnapshot(weights: WeightArrays): WeightSnapshot {
  return {
    skinIndex: weights.skinIndex.slice(),
    skinWeight: weights.skinWeight.slice(),
  };
}

/** Restores a previously captured snapshot into `weights` in place. */
export function restoreWeightSnapshot(weights: WeightArrays, snapshot: WeightSnapshot): void {
  weights.skinIndex.set(snapshot.skinIndex);
  weights.skinWeight.set(snapshot.skinWeight);
}
