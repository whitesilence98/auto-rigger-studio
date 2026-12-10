'use client';

import { useState, useMemo } from 'react';
import { useRiggerStore, type SceneTreeNode } from '@/lib/rigger/store';

function formatTris(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function countMeshes(nodes: SceneTreeNode[]): { total: number; visible: number } {
  let total = 0;
  let visible = 0;
  const walk = (list: SceneTreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'mesh') {
        total += 1;
        if (n.visible) visible += 1;
      }
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return { total, visible };
}

interface TreeRowProps {
  node: SceneTreeNode;
  depth: number;
  locked: boolean;
  canSolo: boolean;
  collapsedIds: Set<string>;
  onToggleExpand: (id: string) => void;
  onToggleVisible: (id: string) => void;
  onSolo: (id: string) => void;
}

function TreeRow({
  node,
  depth,
  locked,
  canSolo,
  collapsedIds,
  onToggleExpand,
  onToggleVisible,
  onSolo,
}: TreeRowProps) {
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsedIds.has(node.id);

  return (
    <>
      <div
        className={`group flex items-center gap-1 pr-2 py-1 text-[11px] transition-colors ${
          node.visible
            ? 'text-zinc-200 hover:bg-zinc-800/70'
            : 'text-zinc-500 bg-zinc-950/30 hover:bg-zinc-900/60'
        }`}
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        {/* Expand/collapse chevron for groups */}
        {hasChildren ? (
          <button
            type="button"
            onClick={() => onToggleExpand(node.id)}
            className="w-3.5 h-3.5 flex items-center justify-center text-[9px] text-zinc-400 hover:text-white shrink-0"
            title={isCollapsed ? 'Expand' : 'Collapse'}
          >
            {isCollapsed ? '▸' : '▾'}
          </button>
        ) : (
          <span className="w-3.5 shrink-0" />
        )}

        {/* Node type icon */}
        <span
          className={`text-[9.5px] shrink-0 ${
            node.visible
              ? node.kind === 'group'
                ? 'text-amber-400'
                : 'text-sky-400'
              : 'text-zinc-600'
          }`}
        >
          {node.kind === 'group' ? '◈' : '◆'}
        </span>

        {/* Node name */}
        <span
          className={`truncate flex-1 font-medium ${
            node.visible ? '' : 'line-through decoration-zinc-600'
          }`}
          title={node.name}
        >
          {node.name}
        </span>

        {/* Triangle count */}
        <span className="text-[9px] font-mono text-zinc-500 shrink-0">
          {formatTris(node.triangles)}
        </span>

        {/* Solo button */}
        {canSolo && !locked && (
          <button
            type="button"
            onClick={() => onSolo(node.id)}
            title="Solo / Unsolo"
            className="opacity-0 group-hover:opacity-100 rounded px-1 py-0.5 text-[9px] font-mono text-zinc-400 hover:text-amber-300 hover:bg-amber-500/15 transition-all shrink-0"
          >
            S
          </button>
        )}

        {/* Blender-style eye toggle */}
        <button
          type="button"
          disabled={locked}
          onClick={() => onToggleVisible(node.id)}
          title={
            locked
              ? 'Return to Rig phase to toggle visibility'
              : node.visible
              ? `Hide ${node.name}`
              : `Show ${node.name}`
          }
          className={`rounded px-1 py-0.5 text-[11px] transition-colors shrink-0 ${
            locked
              ? 'opacity-40 cursor-not-allowed'
              : node.visible
              ? 'text-zinc-300 hover:text-white hover:bg-zinc-700/70'
              : 'text-zinc-600 hover:text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          {node.visible ? '👁' : '◌'}
        </button>
      </div>

      {hasChildren &&
        !isCollapsed &&
        node.children.map((child) => (
          <TreeRow
            key={child.id}
            node={child}
            depth={depth + 1}
            locked={locked}
            canSolo={canSolo}
            collapsedIds={collapsedIds}
            onToggleExpand={onToggleExpand}
            onToggleVisible={onToggleVisible}
            onSolo={onSolo}
          />
        ))}
    </>
  );
}

export function SceneOutliner() {
  const sceneTree               = useRiggerStore((s) => s.sceneTree);
  const toggleSceneNode         = useRiggerStore((s) => s.toggleSceneNode);
  const soloSceneNode           = useRiggerStore((s) => s.soloSceneNode);
  const setAllSceneNodesVisible = useRiggerStore((s) => s.setAllSceneNodesVisible);
  const stage                   = useRiggerStore((s) => s.stage);

  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const { total, visible } = useMemo(() => countMeshes(sceneTree), [sceneTree]);

  if (stage === 'idle' || sceneTree.length === 0) return null;

  const hiddenCount = total - visible;
  const locked = stage === 'rigging' || stage === 'done';

  const toggleExpand = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Collapsed compact tab on right edge
  if (panelCollapsed) {
    return (
      <div className="pointer-events-auto">
        <button
          type="button"
          onClick={() => setPanelCollapsed(false)}
          title="Expand Scene Outliner"
          className="flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/90 px-2.5 py-1.5 text-[10.5px] font-semibold text-zinc-200 hover:text-white hover:border-sky-500/60 shadow-xl backdrop-blur-md transition-colors"
        >
          <span className="text-sky-400">«</span>
          <span>Outliner</span>
          <span className="font-mono text-[9.5px] text-zinc-400">
            {visible}/{total}
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside className="pointer-events-auto w-60 max-w-[calc(100vw-24px)] rounded-xl border border-zinc-800 bg-zinc-950/90 backdrop-blur-md shadow-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-zinc-800/90 bg-zinc-900/70">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-200">
          Scene Outliner
        </span>
        <span className="ml-auto text-[9.5px] font-mono text-zinc-400">
          {visible}/{total}
        </span>

        {hiddenCount > 0 && !locked && (
          <button
            type="button"
            onClick={() => setAllSceneNodesVisible(true)}
            className="rounded px-1.5 py-0.5 text-[9.5px] font-medium text-sky-400 hover:bg-sky-500/15 hover:text-sky-300 transition-colors"
            title="Show all hidden objects"
          >
            Show All
          </button>
        )}

        <button
          type="button"
          onClick={() => setPanelCollapsed(true)}
          title="Collapse Outliner"
          className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
        >
          »
        </button>
      </div>

      {/* Tree list */}
      <div className="max-h-64 overflow-y-auto py-1 divide-y divide-zinc-900/40">
        {sceneTree.map((node) => (
          <TreeRow
            key={node.id}
            node={node}
            depth={0}
            locked={locked}
            canSolo={total > 1}
            collapsedIds={collapsedIds}
            onToggleExpand={toggleExpand}
            onToggleVisible={toggleSceneNode}
            onSolo={soloSceneNode}
          />
        ))}
      </div>

      {/* Hint when all meshes are hidden */}
      {visible === 0 && (
        <div className="px-2.5 py-1.5 text-[10px] text-amber-400 bg-amber-950/40 border-t border-amber-500/20">
          All meshes hidden — show at least one to rig.
        </div>
      )}
    </aside>
  );
}
