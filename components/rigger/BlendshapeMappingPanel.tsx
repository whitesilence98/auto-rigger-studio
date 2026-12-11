'use client';

/**
 * components/rigger/BlendshapeMappingPanel.tsx
 *
 * Conditional manual-mapping UI: only rendered when, after the automatic
 * alias/fuzzy blendshape matcher runs, the uploaded model still has morph
 * target names that matched none of the 52 ARKit blendshapes. Lets the user
 * map leftovers once per session (session-only, not persisted).
 */

import { useState } from 'react';
import { useRiggerStore } from '@/lib/rigger/store';
import { ARKIT_BLENDSHAPE_NAMES } from '@/lib/rigger/blendshapeMap';

export function BlendshapeMappingPanel({ unmatchedModelKeys }: { unmatchedModelKeys: string[] }) {
  const uiPhase = useRiggerStore((s) => s.uiPhase);
  const stage = useRiggerStore((s) => s.stage);
  const blendshapeOverrides = useRiggerStore((s) => s.blendshapeOverrides);
  const setBlendshapeOverride = useRiggerStore((s) => s.setBlendshapeOverride);
  const [collapsed, setCollapsed] = useState(true);

  if (uiPhase !== 'preview' || stage !== 'done' || unmatchedModelKeys.length === 0) return null;

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        title="Some model blend shapes didn't auto-match a face-tracking shape"
        className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-950/80 px-2.5 py-1.5 text-[10.5px] font-semibold text-amber-300 hover:text-amber-200 shadow-xl backdrop-blur-md transition-colors"
      >
        ⚠ {unmatchedModelKeys.length} unmapped blend shape{unmatchedModelKeys.length !== 1 ? 's' : ''}
      </button>
    );
  }

  return (
    <aside className="pointer-events-auto w-56 max-w-[calc(100vw-24px)] rounded-xl border border-amber-700/60 bg-zinc-950/92 backdrop-blur-md shadow-2xl overflow-hidden flex flex-col">
      <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-zinc-800/90 bg-amber-950/40">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
          ⚠ Unmapped Blend Shapes
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
        >
          »
        </button>
      </div>

      <div className="max-h-64 overflow-y-auto p-2 flex flex-col gap-1.5">
        <p className="text-[9.5px] text-zinc-500 leading-snug">
          These model morph targets didn't auto-match a face-tracking shape. Pick one to drive manually.
        </p>
        {unmatchedModelKeys.map((modelKey) => (
          <div key={modelKey} className="flex flex-col gap-0.5">
            <span className="text-[9.5px] font-mono text-zinc-300 truncate" title={modelKey}>
              {modelKey}
            </span>
            <select
              value={Object.entries(blendshapeOverrides).find(([, v]) => v === modelKey)?.[0] ?? ''}
              onChange={(e) => {
                if (e.target.value) setBlendshapeOverride(e.target.value, modelKey);
              }}
              className="w-full rounded-md bg-zinc-900 border border-zinc-700/80 px-1.5 py-1 text-[10px] text-zinc-200 focus:outline-none focus:border-sky-500"
            >
              <option value="">— ignore —</option>
              {ARKIT_BLENDSHAPE_NAMES.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </aside>
  );
}
