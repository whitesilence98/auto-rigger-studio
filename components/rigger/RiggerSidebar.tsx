'use client';

import * as THREE from 'three';
import { useRef } from 'react';
import { useRiggerStore, areAllLandmarksSet, isRigTemplateReady, type AnyLandmarkId } from '@/lib/rigger/store';
import {
  LANDMARK_IDS,
  OPTIONAL_LANDMARK_GROUPS,
  getActiveLandmarkIds,
  type LandmarkId,
  type LandmarkMap,
} from '@/lib/rigger/vrmSkeleton';
import { LANDMARK_META, getLandmarkMeta } from '@/components/rigger/LandmarkEditor';
import { ExportPanel } from '@/components/rigger/ExportPanel';
import { TargetEngineSelector } from '@/components/rigger/TargetEngineSelector';
import { getEngineProfile } from '@/lib/rigger/engineProfiles';
import { fitSkeletonToLandmarks, estimateLandmarksFromBounds, validateLandmarks } from '@/lib/rigger/templateFitter';
import { fitQuadrupedSkeletonToLandmarks } from '@/lib/rigger/quadrupedFitter';
import { QUADRUPED_LANDMARK_IDS, type QuadrupedLandmarkMap } from '@/lib/rigger/quadrupedLandmarks';
import { transferWeightsAsync } from '@/lib/rigger/weightTransfer';
import { diffuseWeightsAsync } from '@/lib/rigger/heatDiffusion';


// ── Main component ────────────────────────────────────────────────────────────

export function RiggerSidebar() {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Store state
  const stage                 = useRiggerStore((s) => s.stage);
  const uiPhase               = useRiggerStore((s) => s.uiPhase);
  const meshFile              = useRiggerStore((s) => s.meshFile);
  const meshGeometry          = useRiggerStore((s) => s.meshGeometry);
  const meshBbox              = useRiggerStore((s) => s.meshBbox);
  const rigTemplate           = useRiggerStore((s) => s.rigTemplate);
  const setRigTemplate        = useRiggerStore((s) => s.setRigTemplate);
  const landmarks             = useRiggerStore((s) => s.landmarks);
  const enabledOptionalGroups = useRiggerStore((s) => s.enabledOptionalGroups);
  const toggleOptionalGroup   = useRiggerStore((s) => s.toggleOptionalGroup);
  const landmarkMode          = useRiggerStore((s) => s.landmarkMode);
  const activeLandmark        = useRiggerStore((s) => s.activeLandmark);
  const progress              = useRiggerStore((s) => s.progress);
  const error                 = useRiggerStore((s) => s.error);
  const characterName         = useRiggerStore((s) => s.characterName);
  const exportTarget          = useRiggerStore((s) => s.exportTarget);
  const useSymmetry           = useRiggerStore((s) => s.useSymmetry);
  const diffuseIterations     = useRiggerStore((s) => s.diffuseIterations);
  const bilateralStrength     = useRiggerStore((s) => s.bilateralStrength);
  const requiredBonesOnly     = useRiggerStore((s) => s.requiredBonesOnly);
  const includeSecondaryBones = useRiggerStore((s) => s.includeSecondaryBones);
  const visibilityGating = useRiggerStore((s) => s.visibilityGating);
  const weightMethod     = useRiggerStore((s) => s.weightMethod);
  const voxelResolution  = useRiggerStore((s) => s.voxelResolution);

  // Store actions
  const setMeshFile        = useRiggerStore((s) => s.setMeshFile);
  const setLandmark        = useRiggerStore((s) => s.setLandmark);
  const clearLandmarks     = useRiggerStore((s) => s.clearLandmarks);
  const deleteLandmark     = useRiggerStore((s) => s.deleteLandmark);
  const setActiveLandmark  = useRiggerStore((s) => s.setActiveLandmark);
  const setLandmarkMode    = useRiggerStore((s) => s.setLandmarkMode);
  const setUseSymmetry     = useRiggerStore((s) => s.setUseSymmetry);
  const confirmLandmarks   = useRiggerStore((s) => s.confirmLandmarks);
  const setFitResult       = useRiggerStore((s) => s.setFitResult);
  const setRawWeights      = useRiggerStore((s) => s.setRawWeights);
  const setSmoothWeights   = useRiggerStore((s) => s.setSmoothWeights);
  const setStage           = useRiggerStore((s) => s.setStage);
  const setUiPhase         = useRiggerStore((s) => s.setUiPhase);
  const backToRig          = useRiggerStore((s) => s.backToRig);
  const setProgress        = useRiggerStore((s) => s.setProgress);
  const setError           = useRiggerStore((s) => s.setError);
  const setTestAnimation   = useRiggerStore((s) => s.setTestAnimation);
  const setCharacterName   = useRiggerStore((s) => s.setCharacterName);
  const setOption          = useRiggerStore((s) => s.setOption);
  const reset              = useRiggerStore((s) => s.reset);

  const activeProfile = getEngineProfile(exportTarget);

  const activeLandmarkIds: readonly AnyLandmarkId[] = rigTemplate === 'quadruped' ? QUADRUPED_LANDMARK_IDS : getActiveLandmarkIds(enabledOptionalGroups);
  const placedActiveCount = activeLandmarkIds.filter((id) => Boolean(landmarks[id])).length;
  const totalActiveCount  = activeLandmarkIds.length;
  const coreSet           = isRigTemplateReady(rigTemplate, landmarks);
  const requiredIds: readonly AnyLandmarkId[] = rigTemplate === 'quadruped' ? QUADRUPED_LANDMARK_IDS : LANDMARK_IDS;
  const coreCount         = requiredIds.filter((id) => Boolean(landmarks[id])).length;
  const optionalIds       = activeLandmarkIds.filter((id) => !requiredIds.includes(id));
  const placedOptionalCount = optionalIds.filter((id) => Boolean(landmarks[id])).length;

  const activeLandmarksMap: Partial<Record<AnyLandmarkId, THREE.Vector3>> = {};
  for (const id of activeLandmarkIds) {
    const pos = landmarks[id];
    if (pos) activeLandmarksMap[id] = pos;
  }

  /* `validateLandmarks` blocks rigging if L/R pairs are swapped or head < ankles — humanoid-only check, quadruped has no equivalent in v1. */
  const landmarkWarnings = coreSet && rigTemplate === 'humanoid' ? validateLandmarks(activeLandmarksMap as LandmarkMap) : [];
  const canRig = coreSet && landmarkWarnings.length === 0 && Boolean(meshGeometry);

  // ── File handlers ──────────────────────────────────────────────────────────
  const MESH_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx'];
  const handleFiles = (files: File[]) => {
    if (files.length === 0) return;
    const meshFile = files.find((f) =>
      MESH_EXTENSIONS.some((ext) => f.name.toLowerCase().endsWith(ext)),
    ) ?? files[0]!;
    const sideFiles = files.filter((f) => f !== meshFile);
    setMeshFile(meshFile, sideFiles);
    if (!characterName) setCharacterName(meshFile.name.replace(/\.[^/.]+$/, '') || 'Character');
  };
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []); if (files.length) handleFiles(files);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files ?? []); if (files.length) handleFiles(files);
  };

  // ── Auto-detect landmarks (humanoid-only in v1) ──────────────────────────────
  const handleAutoDetect = () => {
    if (rigTemplate === 'quadruped') return;
    if (!meshBbox) { setError('Bounding box not ready — wait for model to appear in viewport.'); return; }
    const positionBuffer = meshGeometry?.getAttribute('position')?.array as Float32Array | undefined;
    const estimated = estimateLandmarksFromBounds({
      boundingBox: meshBbox,
      positionBuffer,
      preset: '16',
    });
    clearLandmarks();
    const activeSet = new Set(activeLandmarkIds);
    for (const [id, vec] of Object.entries(estimated)) {
      if (vec && activeSet.has(id as LandmarkId)) {
        setLandmark(id as LandmarkId, vec);
      }
    }
    confirmLandmarks();
  };

  // ── Phase 1 Rig pipeline (transitions into Phase 2 Preview) ────────────────
  const handleRig = async () => {
    if (rigTemplate === 'object') {
      // No skeleton needed — skip straight to Export with the mesh as-is.
      setStage('done');
      setUiPhase('export');
      return;
    }
    if (!isRigTemplateReady(rigTemplate, landmarks)) {
      setError(rigTemplate === 'quadruped' ? 'All 8 required quadruped landmarks must be placed before rigging.' : 'All 8 core landmark points must be placed before rigging.');
      return;
    }
    if (!meshGeometry) {
      setError('3D mesh geometry is not ready yet. Wait for the model to fully appear in the viewport.');
      return;
    }
    try {
      setStage('rigging');
      setActiveLandmark(null);
      setError(null);

      setProgress({ label: 'Fitting skeleton to landmarks…', value: 0.12 });
      const fit = rigTemplate === 'quadruped'
        ? fitQuadrupedSkeletonToLandmarks(activeLandmarksMap as unknown as QuadrupedLandmarkMap, {
            requiredOnly: requiredBonesOnly,
          })
        : fitSkeletonToLandmarks(activeLandmarksMap as LandmarkMap, {
            requiredOnly: requiredBonesOnly,
            includeSecondaryBones,
          });
      setFitResult(fit);

      // Geodesic Voxel is the only weight method valid for quadruped (Euclidean's
      // classifyVertexRegion assumes biped shoulder/hip proportions) — force it
      // regardless of the stored `weightMethod`, not just default it.
      const effectiveWeightMethod = rigTemplate === 'quadruped' ? 'geodesic-voxel' : weightMethod;
      setProgress({ label: effectiveWeightMethod === 'geodesic-voxel' ? 'Voxelizing & solving geodesic weights…' : 'Transferring vertex weights…', value: 0.35 });
      const raw = await transferWeightsAsync(meshGeometry, fit, new THREE.Matrix4(), {
        bilateralStrength,
        visibilityGating,
        weightMethod: effectiveWeightMethod,
        voxelResolution,
        onProgress: (p) => setProgress({ label: effectiveWeightMethod === 'geodesic-voxel' ? 'Solving geodesic voxel weights…' : 'Transferring vertex weights…', value: 0.35 + p * 0.35 }),
      });
      setRawWeights(raw);

      setProgress({ label: 'Smoothing joint seams…', value: 0.72 });
      const smooth = await diffuseWeightsAsync(raw, meshGeometry, {
        iterations: diffuseIterations,
        blend: bilateralStrength,
        onProgress: (p) => setProgress({ label: 'Smoothing joint seams…', value: 0.72 + p * 0.28 }),
      });
      setSmoothWeights(smooth);

      setProgress(null);
      setStage('done');
      setTestAnimation(rigTemplate === 'quadruped' ? 'tpose' : 'idle');
      setUiPhase('preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStage('error');
      setProgress(null);
    }
  };

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100 select-none overflow-hidden">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="px-4 pt-4 pb-3 border-b border-zinc-800 flex items-center justify-between flex-shrink-0">
        <div>
          <h1 className="text-sm font-bold text-zinc-100 flex items-center gap-2">
            <span className="text-base">🦴</span>
            <span>Auto-Rigger Studio</span>
            <span className="text-[10px] font-normal text-zinc-300 bg-zinc-800 px-1.5 py-0.5 rounded">
              {activeProfile.badgeText}
            </span>
          </h1>
          <p className="text-[10px] text-zinc-500 mt-0.5">Rig → Preview → Export (GLB &amp; FBX)</p>
        </div>
      </div>

      {/* ── Scrollable body ────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto scrollbar-none flex flex-col gap-3 p-4">

        {/* ── Error banner ─────────────────────────────────────────────────── */}
        {error && (
          <div className="bg-red-950/80 border border-red-800 text-red-200 p-3 rounded-xl flex flex-col gap-1">
            <div className="font-semibold text-[11px] flex items-center gap-1.5">⚠️ Error</div>
            <div className="text-[10px] leading-tight">{error}</div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="self-end min-h-[24px] px-1 text-[10px] text-red-400 underline hover:text-white mt-0.5"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            PHASE 1 — Upload + Place Markers + Rig Settings
        ════════════════════════════════════════════════════════════════════ */}
        {uiPhase === 'rig' && (
          <>
            {/* Upload card */}
            <div className={`rounded-xl border transition-all ${
              stage === 'idle' ? 'border-sky-500/40 bg-sky-950/10' : 'border-zinc-800 bg-zinc-900/40'
            }`}>
              <div className="flex items-center gap-2 px-3 pt-2.5 pb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                  1 · Model
                </span>
                {meshFile && (
                  <span className="ml-auto text-[10px] text-emerald-400 font-medium truncate max-w-[160px]">
                    {meshFile.name}
                  </span>
                )}
              </div>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`mx-3 mb-3 border-2 border-dashed rounded-xl ${meshFile ? 'p-2.5' : 'p-4'} text-center cursor-pointer transition-all ${
                  meshFile ? 'border-emerald-500/50 bg-emerald-950/20' : 'border-zinc-700 hover:border-zinc-500 bg-zinc-900/50'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".glb,.gltf,.obj,.fbx,.mtl,.jpg,.jpeg,.png,.bin"
                  multiple
                  onChange={handleFileChange}
                  className="hidden"
                />
                {meshFile ? (
                  <div className="flex items-center justify-center gap-2">
                    <span className="text-lg">📦</span>
                    <div className="text-[10px] text-zinc-400">
                      {(meshFile.size / 1024 / 1024).toFixed(2)} MB · Click or drop to replace
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1.5">
                    <span className="text-3xl text-zinc-500">📥</span>
                    <div className="font-semibold text-zinc-300 text-xs">Drop 3D Mesh Here</div>
                    <div className="text-[10px] text-zinc-500">GLB, GLTF, FBX, or OBJ (+ .mtl + textures)</div>
                  </div>
                )}
              </div>

              {/* Rig Template selector — shown once mesh is loaded, before landmark placement */}
              {stage !== 'idle' && (
                <div className="px-3 pb-3 pt-1 border-t border-zinc-800/70 flex flex-col gap-1.5">
                  <span className="text-[10px] text-zinc-400">Rig Template</span>
                  <div className="grid grid-cols-3 gap-1">
                    {([
                      ['humanoid', '🧍 Humanoid'],
                      ['quadruped', '🐾 Quadruped'],
                      ['object', '🪨 Object'],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        title={id === 'object' ? 'Not a creature — skip rigging, keep as a static prop' : undefined}
                        onClick={() => {
                          if (rigTemplate === id) return;
                          setRigTemplate(id);
                          clearLandmarks();
                          if (id === 'quadruped') {
                            setLandmarkMode('manual');
                            setOption('weightMethod', 'geodesic-voxel');
                          }
                        }}
                        className={`px-2 py-1 rounded-md text-[10px] font-medium border transition-colors ${
                          rigTemplate === id
                            ? 'bg-sky-500/20 border-sky-500/60 text-sky-300'
                            : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {rigTemplate === 'object' && (
                    <p className="text-[10px] text-zinc-500 leading-snug">
                      No skeleton — mesh exports as-is (geometry + material only).
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Place Markers */}
            {stage !== 'idle' && rigTemplate !== 'object' && (
              <div className="rounded-xl border border-sky-500/40 bg-sky-950/10 transition-all">
                <div className="flex items-center gap-2 px-3 pt-3 pb-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                    2 · Place Markers
                  </span>
                  <span
                    className={`ml-auto text-[10px] font-mono font-bold ${
                      coreSet && placedActiveCount === totalActiveCount
                        ? 'text-emerald-400'
                        : coreSet
                        ? 'text-sky-300'
                        : 'text-zinc-400'
                    }`}
                  >
                    {placedActiveCount}/{totalActiveCount}
                  </span>
                </div>

                <div className="px-3 pb-3 flex flex-col gap-2.5">
                  {/* Mode toggle — quadruped is manual-only in v1 (MediaPipe/bbox heuristics are human-only) */}
                  {rigTemplate === 'humanoid' ? (
                    <div className="flex bg-zinc-900 rounded-lg p-0.5 text-[10px] border border-zinc-800">
                      <button
                        type="button"
                        onClick={() => setLandmarkMode('auto')}
                        className={`flex-1 min-h-[26px] py-1 rounded-md transition-colors font-medium ${landmarkMode === 'auto' ? 'bg-sky-500 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
                      >
                        ⚡ Auto-Detect
                      </button>
                      <button
                        type="button"
                        onClick={() => setLandmarkMode('manual')}
                        className={`flex-1 min-h-[26px] py-1 rounded-md transition-colors font-medium ${landmarkMode === 'manual' ? 'bg-sky-500 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
                      >
                        🎯 Manual
                      </button>
                    </div>
                  ) : (
                    <div className="text-[10px] text-zinc-400 bg-zinc-900/60 border border-zinc-800 rounded-lg px-2.5 py-1.5">
                      🐾 Place 8 quadruped markers manually (auto-detect is humanoid-only in v1).
                    </div>
                  )}

                  {/* Symmetry Toggle */}
                  <label className="min-h-[28px] flex items-center justify-between cursor-pointer bg-zinc-900/50 hover:bg-zinc-900 px-2.5 py-1.5 rounded-lg border border-zinc-800 transition-colors">
                    <span className="text-[10px] text-zinc-300 flex items-center gap-1.5">
                      <span>🪞</span> Use Symmetry (mirror L/R)
                    </span>
                    <input
                      type="checkbox"
                      checked={useSymmetry}
                      onChange={(e) => setUseSymmetry(e.target.checked)}
                      className="accent-sky-500 h-3.5 w-3.5 rounded"
                    />
                  </label>

                  {landmarkMode === 'auto' && rigTemplate === 'humanoid' ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-[10px] text-zinc-400 leading-relaxed">
                        Estimates {totalActiveCount} anatomical points (10 core
                        {enabledOptionalGroups.length > 0
                          ? ` + ${enabledOptionalGroups.join(', ')}`
                          : ''}
                        ) from mesh geometry and symmetry.
                      </p>
                      <button
                        type="button"
                        onClick={handleAutoDetect}
                        className="w-full min-h-[34px] py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5"
                      >
                        ⚡ Auto-Detect All Markers
                      </button>
                      {placedActiveCount > 0 && (
                        <button
                          type="button"
                          onClick={clearLandmarks}
                          className="w-full min-h-[26px] py-1 rounded-lg text-[10px] text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 transition-colors"
                        >
                          Clear &amp; Re-detect
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="text-[10px] text-zinc-400">
                      Select a marker, then <strong className="text-zinc-200">click on the mesh</strong> to place it. Drag placed markers to adjust.
                    </p>
                  )}

                  {/* Landmark grid */}
                  <div className="grid grid-cols-2 gap-1">
                    {activeLandmarkIds.map((id) => {
                      const isSet    = Boolean(landmarks[id as LandmarkId]);
                      const isActive = activeLandmark === id;
                      const meta     = getLandmarkMeta(rigTemplate, id as LandmarkId);
                      const isCore   = (requiredIds as readonly string[]).includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setActiveLandmark(isActive ? null : (id as LandmarkId))}
                          title={`${meta.label}${isCore ? ' (Required core)' : ' (Optional precision)'}`}
                          className={`min-h-[28px] py-1 px-1.5 rounded-lg text-left text-[10px] flex items-center gap-1 border transition-all ${
                            isActive
                              ? 'border-sky-400 bg-sky-950/50 text-sky-200 shadow-[0_0_8px_rgba(14,165,233,0.3)] font-semibold'
                              : isSet
                              ? 'border-zinc-700 bg-zinc-800/60 text-zinc-200'
                              : 'border-zinc-800 bg-zinc-900/50 text-zinc-500 hover:border-zinc-700 hover:text-zinc-400'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ background: meta.color, boxShadow: isSet ? `0 0 4px ${meta.color}` : 'none' }}
                          />
                          <span className="truncate">{meta.label}</span>
                          {isSet ? (
                            <span
                              role="button"
                              tabIndex={0}
                              aria-label={`Remove ${meta.label}`}
                              title={`Remove ${meta.label}`}
                              onClick={(ev) => { ev.stopPropagation(); deleteLandmark(id as LandmarkId); }}
                              onKeyDown={(ev) => {
                                if (ev.key === 'Enter' || ev.key === ' ') {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  deleteLandmark(id as LandmarkId);
                                }
                              }}
                              className="ml-auto flex-shrink-0 min-w-[24px] min-h-[24px] flex items-center justify-center rounded text-[11px] text-zinc-400 hover:bg-red-950/60 hover:text-red-300"
                            >
                              ×
                            </span>
                          ) : (
                            <span className="ml-auto flex-shrink-0 px-1 text-[10px]">
                              {isActive ? '●' : isCore ? '○' : '+'}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {optionalIds.length > 0 && (
                    <div className="flex items-center justify-between text-[10px] text-zinc-400 px-0.5">
                      <span>
                        Core:{' '}
                        <strong className={coreSet ? 'text-emerald-400' : 'text-zinc-300'}>
                          {coreCount}/8
                        </strong>
                      </span>
                      <span>
                        Optional:{' '}
                        <strong className={placedOptionalCount === optionalIds.length ? 'text-sky-300' : 'text-zinc-300'}>
                          {placedOptionalCount}/{optionalIds.length}
                        </strong>
                      </span>
                    </div>
                  )}

                  {(landmarkMode === 'manual' || rigTemplate === 'quadruped') && (
                    <div className="flex gap-1.5 mt-0.5">
                      <button
                        type="button"
                        onClick={clearLandmarks}
                        className="flex-1 min-h-[28px] py-1 rounded-lg bg-zinc-800/80 hover:bg-zinc-700 text-zinc-400 text-[10px]"
                      >
                        Clear All
                      </button>
                      <button
                        type="button"
                        disabled={!coreSet}
                        onClick={confirmLandmarks}
                        className={`flex-1 min-h-[28px] py-1 rounded-lg text-[10px] font-semibold transition-colors ${
                          coreSet ? 'bg-emerald-600 hover:bg-emerald-500 text-white' : 'bg-zinc-800 text-zinc-600 cursor-not-allowed'
                        }`}
                      >
                        Confirm ({placedActiveCount}/{totalActiveCount})
                      </button>
                    </div>
                  )}

                  {landmarkWarnings.length > 0 && (
                    <ul className="mt-1 flex flex-col gap-1 rounded-lg border border-amber-700/40 bg-amber-950/20 px-2 py-1.5">
                      {landmarkWarnings.map((w) => (
                        <li key={w} className="text-[10px] leading-snug text-amber-300">⚠ {w}</li>
                      ))}
                    </ul>
                  )}

                  {/* Progress dots */}
                  <div className="flex gap-1 mt-0.5">
                    {activeLandmarkIds.map((id) => {
                      const meta = getLandmarkMeta(rigTemplate, id as LandmarkId);
                      return (
                        <div
                          key={id}
                          title={meta.label}
                          className="flex-1 h-1 rounded-full transition-all"
                          style={{ background: landmarks[id as LandmarkId] ? meta.color : '#3f3f46' }}
                        />
                      );
                    })}
                  </div>

                  {/* Modular "+ Add More Joints" toggles (humanoid-only in v1) */}
                  {rigTemplate === 'humanoid' && (
                  <div className="pt-1.5 border-t border-zinc-800/70">
                    <div className="text-[9.5px] font-medium uppercase tracking-wider text-zinc-500 mb-1.5">
                      Add More Joints
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {OPTIONAL_LANDMARK_GROUPS.map((group) => {
                        const enabled = enabledOptionalGroups.includes(group.id);
                        return (
                          <button
                            key={group.id}
                            type="button"
                            onClick={() => toggleOptionalGroup(group.id)}
                            className={`px-2 py-1 rounded-md text-[10px] font-medium border transition-colors ${
                              enabled
                                ? 'bg-sky-500/20 border-sky-500/60 text-sky-300 hover:bg-sky-500/30'
                                : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                            }`}
                            title={
                              enabled
                                ? `Remove ${group.label} markers`
                                : `Add ${group.label} markers`
                            }
                          >
                            {enabled ? `✓ ${group.label} ×` : `+ ${group.label}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  )}
                </div>
              </div>
            )}

            {/* Rig Options (no animation preview bar here — clean Phase 1) */}
            {stage !== 'idle' && rigTemplate !== 'object' && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 flex flex-col gap-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                  3 · Rig Options
                </span>

                <TargetEngineSelector variant="compact" />

                <div className="border-t border-zinc-800 pt-2 flex flex-col gap-1.5">
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] text-zinc-400">Weight Binding</span>
                    <div className="grid grid-cols-2 gap-1">
                      {([
                        ['geodesic-voxel', 'Geodesic Voxel'],
                        ['euclidean', 'Euclidean'],
                      ] as const).map(([id, label]) => {
                        const disabledForQuad = rigTemplate === 'quadruped' && id === 'euclidean';
                        const selected = (rigTemplate === 'quadruped' ? 'geodesic-voxel' : weightMethod) === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            disabled={disabledForQuad}
                            title={disabledForQuad ? 'Euclidean weight transfer is humanoid-only; quadruped uses Geodesic Voxel' : undefined}
                            onClick={() => !disabledForQuad && setOption('weightMethod', id)}
                            className={`px-2 py-1 rounded-md text-[10px] font-medium border transition-colors ${
                              disabledForQuad
                                ? 'bg-zinc-900/40 border-zinc-800/60 text-zinc-600 cursor-not-allowed opacity-50'
                                : selected
                                ? 'bg-sky-500/20 border-sky-500/60 text-sky-300'
                                : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {(rigTemplate === 'quadruped' || weightMethod === 'geodesic-voxel') && (
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-zinc-300">Voxel Detail</span>
                      <div className="flex gap-1">
                        {([64, 96] as const).map((res) => (
                          <button
                            key={res}
                            type="button"
                            onClick={() => setOption('voxelResolution', res)}
                            className={`px-2 py-0.5 rounded text-[9.5px] font-mono border transition-colors ${
                              voxelResolution === res
                                ? 'bg-sky-500/20 border-sky-500/60 text-sky-300'
                                : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {res === 64 ? '64 · Fast' : '96 · High'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <label className="min-h-[24px] flex items-center justify-between cursor-pointer" title="Prevents weights bleeding across nearby limbs and clothing gaps">
                    <span className="text-[10px] text-zinc-300">Visibility Gating</span>
                    <input type="checkbox" checked={visibilityGating} onChange={(e) => setOption('visibilityGating', e.target.checked)} className="accent-sky-500 h-3.5 w-3.5" />
                  </label>
                  <label className="min-h-[24px] flex items-center justify-between cursor-pointer">
                    <span className="text-[10px] text-zinc-300">Required Bones Only (22)</span>
                    <input
                      type="checkbox"
                      checked={requiredBonesOnly}
                      onChange={(e) => setOption('requiredBonesOnly', e.target.checked)}
                      className="accent-sky-500 h-3.5 w-3.5"
                    />
                  </label>
                  <label
                    className={`min-h-[24px] flex items-center justify-between ${requiredBonesOnly ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                    title={
                      requiredBonesOnly
                        ? 'Disable "Required Bones Only" to include custom secondary bones'
                        : 'Adds custom pelvisLower, glute, and chest helper bones'
                    }
                  >
                    <span className="text-[10px] text-zinc-300 flex items-center gap-1.5">
                      <span>Pelvis / Glutes &amp; Chest</span>
                      <span className="text-[10px] text-zinc-500 bg-zinc-800/80 px-1.5 py-0.5 rounded">Custom</span>
                    </span>
                    <input
                      type="checkbox"
                      disabled={requiredBonesOnly}
                      checked={includeSecondaryBones && !requiredBonesOnly}
                      onChange={(e) => setOption('includeSecondaryBones', e.target.checked)}
                      className="accent-sky-500 h-3.5 w-3.5"
                    />
                  </label>
                </div>
              </div>
            )}
          </>
        )}

        {/* ══════════════════════════════════════════════════════════════════
            PHASE 3 — Export Panel (GLB & FBX)
        ════════════════════════════════════════════════════════════════════ */}
        {uiPhase === 'export' && <ExportPanel />}

        {/* ── Progress bar ─────────────────────────────────────────────────── */}
        {progress && (
          <div className="bg-zinc-900 border border-sky-500/30 p-3 rounded-xl flex flex-col gap-2">
            <div className="flex justify-between text-sky-300 font-medium text-[11px]">
              <span>{progress.label}</span>
              <span>{(progress.value * 100).toFixed(0)}%</span>
            </div>
            <div className="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-sky-500 h-full rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, progress.value * 100))}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Sticky action footer ───────────────────────────────────────────── */}
      <div className="flex-shrink-0 p-4 pt-2 border-t border-zinc-800/70 flex flex-col gap-2">
        {uiPhase === 'rig' && stage !== 'idle' && (
          <button
            type="button"
            disabled={!canRig || stage === 'rigging'}
            onClick={handleRig}
            className={`w-full min-h-[42px] py-2.5 px-4 rounded-xl font-bold text-sm shadow-lg flex items-center justify-center gap-2 transition-all ${
              stage === 'rigging'
                ? 'bg-sky-600/80 text-white cursor-wait animate-pulse'
                : canRig
                ? 'bg-sky-500 hover:bg-sky-400 text-white shadow-sky-900/40 cursor-pointer active:scale-[0.98]'
                : 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
            }`}
          >
            <span>{stage === 'rigging' ? '⚙️' : rigTemplate === 'object' ? '➡️' : '▶'}</span>
            <span>
              {stage === 'rigging'
                ? 'Auto-Rigging…'
                : rigTemplate === 'object'
                ? 'Continue (No Rig)'
                : !coreSet
                ? `Place ${requiredIds.length - coreCount} Core Marker${requiredIds.length - coreCount !== 1 ? 's' : ''}`
                : landmarkWarnings.length > 0
                ? 'Fix Landmark Warnings'
                : !meshGeometry
                ? 'Loading mesh…'
                : 'Rig Character'}
            </span>
          </button>
        )}

        {uiPhase === 'export' && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setUiPhase('preview')}
                className="min-h-[34px] py-2 px-3 rounded-xl text-xs font-medium text-zinc-200 hover:text-white bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 transition-colors"
              >
                ← Preview
              </button>
              <button
                type="button"
                onClick={backToRig}
                className="min-h-[34px] py-2 px-3 rounded-xl text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 transition-colors"
              >
                ✎ Edit Markers
              </button>
            </div>
            <button
              type="button"
              onClick={reset}
              className="w-full min-h-[34px] py-2 px-4 rounded-xl text-xs text-zinc-400 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 transition-colors"
            >
              ↩ Start Over with New Model
            </button>
          </>
        )}
      </div>
    </div>
  );
}
