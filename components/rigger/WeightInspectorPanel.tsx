'use client';

import { useEffect, useRef, useState } from 'react';
import { useRiggerStore } from '@/lib/rigger/store';
import { diffuseWeights } from '@/lib/rigger/heatDiffusion';

export function WeightInspectorPanel() {
  const uiPhase            = useRiggerStore((s) => s.uiPhase);
  const stage              = useRiggerStore((s) => s.stage);
  const showWeightMap      = useRiggerStore((s) => s.showWeightMap);
  const fitResult          = useRiggerStore((s) => s.fitResult);
  const rawWeights         = useRiggerStore((s) => s.rawWeights);
  const meshGeometry       = useRiggerStore((s) => s.meshGeometry);
  const setSmoothWeights   = useRiggerStore((s) => s.setSmoothWeights);
  const selectedWeightBone = useRiggerStore((s) => s.selectedWeightBone);
  const setSelectedWeightBone = useRiggerStore((s) => s.setSelectedWeightBone);
  const diffuseIterations  = useRiggerStore((s) => s.diffuseIterations);
  const bilateralStrength  = useRiggerStore((s) => s.bilateralStrength);
  const setOption          = useRiggerStore((s) => s.setOption);

  const [filter, setFilter] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const lastRunRef = useRef<string>('');

  // Live re-diffusion when sliders change in Preview mode
  useEffect(() => {
    if (uiPhase !== 'preview' || stage !== 'done' || !showWeightMap) return;
    if (!rawWeights || !meshGeometry) return;

    const sig = `${diffuseIterations}:${bilateralStrength.toFixed(2)}`;
    if (lastRunRef.current === '') {
      lastRunRef.current = sig;
      return;
    }
    if (lastRunRef.current === sig) return;

    setIsUpdating(true);
    const timer = window.setTimeout(() => {
      try {
        const diffused = diffuseWeights(rawWeights, meshGeometry, {
          iterations: diffuseIterations,
          lambda: 0.25 + bilateralStrength * 0.25,
        });
        setSmoothWeights(diffused);
        lastRunRef.current = sig;
      } finally {
        setIsUpdating(false);
      }
    }, 100);

    return () => window.clearTimeout(timer);
  }, [uiPhase, stage, showWeightMap, rawWeights, meshGeometry, diffuseIterations, bilateralStrength, setSmoothWeights]);

  if (uiPhase !== 'preview' || stage !== 'done' || !showWeightMap || !fitResult) {
    return null;
  }

  const bones = fitResult.built.bones;
  const q = filter.trim().toLowerCase();
  const filteredBones = bones
    .map((b, idx) => ({ name: b.name, idx }))
    .filter((b) => !q || b.name.toLowerCase().includes(q));

  return (
    <aside className="absolute top-14 left-3 z-20 w-64 max-w-[calc(100vw-24px)] rounded-xl border border-zinc-800 bg-zinc-950/92 backdrop-blur-md shadow-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-zinc-800/90 bg-zinc-900/70">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-300">
          Weight Inspector
        </span>
        {isUpdating && (
          <span className="text-[9.5px] font-mono text-amber-400">Updating…</span>
        )}
      </div>

      {/* Color ramp legend */}
      <div className="px-3 pt-2 pb-1.5 border-b border-zinc-800/60">
        <div
          className="h-2 w-full rounded-full"
          style={{
            background:
              'linear-gradient(90deg, #14245c 0%, #0f8ef2 25%, #22c55e 50%, #eab308 75%, #ef4444 100%)',
          }}
        />
        <div className="mt-1 flex justify-between text-[9px] font-mono text-zinc-400">
          <span>0.0</span>
          <span>0.25</span>
          <span>0.5</span>
          <span>0.75</span>
          <span>1.0</span>
        </div>
      </div>

      {/* Live Diffusion & Smoothing sliders */}
      <div className="px-3 py-2 border-b border-zinc-800/80 flex flex-col gap-2">
        <div>
          <div className="flex justify-between text-[10px] mb-0.5">
            <span className="text-zinc-300">Diffusion Passes</span>
            <span className="font-mono text-sky-400">{diffuseIterations}</span>
          </div>
          <input
            type="range"
            min={1}
            max={8}
            value={diffuseIterations}
            onChange={(e) => setOption('diffuseIterations', Number(e.target.value))}
            className="w-full accent-sky-500 h-1 bg-zinc-700 rounded-lg cursor-pointer"
          />
        </div>

        <div>
          <div className="flex justify-between text-[10px] mb-0.5">
            <span className="text-zinc-300">Bilateral Symmetry</span>
            <span className="font-mono text-sky-400">{(bilateralStrength * 100).toFixed(0)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={bilateralStrength}
            onChange={(e) => setOption('bilateralStrength', Number(e.target.value))}
            className="w-full accent-sky-500 h-1 bg-zinc-700 rounded-lg cursor-pointer"
          />
        </div>
      </div>

      {/* Bone search + selector */}
      <div className="p-2 border-b border-zinc-800/60">
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter bones…"
          className="w-full rounded-md bg-zinc-900 border border-zinc-700/80 px-2 py-1 text-[10.5px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-sky-500"
        />
      </div>

      <div className="max-h-52 overflow-y-auto py-1 divide-y divide-zinc-900/40">
        <button
          type="button"
          onClick={() => setSelectedWeightBone(null)}
          className={`w-full text-left px-3 py-1.5 text-[10.5px] font-medium transition-colors ${
            selectedWeightBone === null
              ? 'bg-sky-500/20 text-sky-300'
              : 'text-zinc-300 hover:bg-zinc-800/60'
          }`}
        >
          All Bones (Overview)
        </button>

        {filteredBones.map(({ name, idx }) => (
          <button
            key={name}
            type="button"
            onClick={() => setSelectedWeightBone(idx)}
            className={`w-full text-left px-3 py-1 text-[10.5px] font-mono transition-colors flex items-center justify-between ${
              selectedWeightBone === idx
                ? 'bg-sky-500/20 text-sky-300 font-semibold'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60'
            }`}
          >
            <span className="truncate">{name}</span>
            <span className="text-[9px] text-zinc-600">#{idx}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
