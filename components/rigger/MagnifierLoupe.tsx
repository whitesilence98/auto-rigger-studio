'use client';

import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';

export interface LoupeState {
  active: boolean;
  label: string;
  color: string;
  worldPos: THREE.Vector3;
  clientX: number;
  clientY: number;
}

export const LOUPE_SIZE = 160;
export const LOUPE_ZOOM = 2.5;
const CANVAS_PX = 256;

const _proj = new THREE.Vector3();

// ── Zero-stall 2D canvas crop zoom (zero extra 3D render pass, zero GPU readback) ──

interface MagnifierCaptureProps {
  loupeRef: React.MutableRefObject<LoupeState>;
  canvas2dRef: React.RefObject<HTMLCanvasElement | null>;
}

export function MagnifierCapture({ loupeRef, canvas2dRef }: MagnifierCaptureProps) {
  const { gl, camera } = useThree();

  useFrame(() => {
    const state = loupeRef.current;
    if (!state.active) return;

    const canvas2d = canvas2dRef.current;
    if (!canvas2d) return;
    const ctx = canvas2d.getContext('2d');
    if (!ctx) return;

    const src = gl.domElement;
    const srcW = src.width;
    const srcH = src.height;
    if (srcW <= 0 || srcH <= 0) return;

    // Project active marker's 3D world position onto the main WebGL canvas pixels
    _proj.copy(state.worldPos).project(camera);
    const cx = (_proj.x * 0.5 + 0.5) * srcW;
    const cy = (-_proj.y * 0.5 + 0.5) * srcH;

    const dpr = gl.getPixelRatio();
    const cropSize = (LOUPE_SIZE * dpr) / LOUPE_ZOOM;
    const rawSx = cx - cropSize * 0.5;
    const rawSy = cy - cropSize * 0.5;

    // Clamp source rect inside [0, srcW] x [0, srcH] so Chrome never distorts near edges
    const sx = Math.max(0, rawSx);
    const sy = Math.max(0, rawSy);
    const ex = Math.min(srcW, rawSx + cropSize);
    const ey = Math.min(srcH, rawSy + cropSize);
    const sw = ex - sx;
    const sh = ey - sy;

    ctx.fillStyle = '#0B0D10';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);
    if (sw > 1 && sh > 1) {
      const scale = CANVAS_PX / cropSize;
      const dx = (sx - rawSx) * scale;
      const dy = (sy - rawSy) * scale;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, sx, sy, sw, sh, dx, dy, sw * scale, sh * scale);
    }
  });

  return null;
}

// ── Floating circular 160px dark-mode HUD overlay (zero React re-renders) ────

export interface LoupeDomHandles {
  root: HTMLDivElement | null;
  dot: SVGCircleElement | null;
  label: HTMLSpanElement | null;
  coords: HTMLDivElement | null;
}

export function updateLoupeHudDom(
  dom: LoupeDomHandles,
  state: LoupeState,
  container: HTMLDivElement | null,
) {
  if (!dom.root) return;
  if (!state.active) {
    dom.root.style.display = 'none';
    return;
  }

  const rect = container?.getBoundingClientRect();
  const relX = rect ? state.clientX - rect.left : state.clientX;
  const relY = rect ? state.clientY - rect.top : state.clientY;
  const maxW = rect ? rect.width : window.innerWidth;

  const half = LOUPE_SIZE / 2;
  const left = Math.max(12, Math.min(maxW - LOUPE_SIZE - 12, relX - half));
  const preferTop = relY - LOUPE_SIZE - 46;
  const top = preferTop >= 12 ? preferTop : relY + 28;

  dom.root.style.display = 'flex';
  dom.root.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;

  if (dom.dot) dom.dot.setAttribute('fill', state.color);
  if (dom.label) dom.label.textContent = state.label.toUpperCase();
  if (dom.coords) {
    const fmt = (n: number) => (n >= 0 ? ` ${n.toFixed(3)}` : n.toFixed(3));
    dom.coords.textContent = `X:${fmt(state.worldPos.x)} Y:${fmt(state.worldPos.y)} Z:${fmt(state.worldPos.z)}`;
  }
}

interface MagnifierLoupeHudProps {
  canvas2dRef: React.RefObject<HTMLCanvasElement | null>;
  domHandlesRef: React.MutableRefObject<LoupeDomHandles>;
}

export function MagnifierLoupeHud({ canvas2dRef, domHandlesRef }: MagnifierLoupeHudProps) {
  return (
    <div
      ref={(el) => { domHandlesRef.current.root = el; }}
      className="pointer-events-none absolute left-0 top-0 z-30 flex-col items-center select-none will-change-transform"
      style={{
        display: 'none',
        width: LOUPE_SIZE,
      }}
    >
      {/* Circular 160px zoomed viewport */}
      <div
        className="relative overflow-hidden rounded-full bg-zinc-950"
        style={{
          width: LOUPE_SIZE,
          height: LOUPE_SIZE,
          border: '1px solid #0EA5E9',
          boxShadow: '0 0 0 2px rgba(14,165,233,0.18), 0 12px 28px rgba(0,0,0,0.75)',
        }}
      >
        <canvas
          ref={canvas2dRef}
          width={CANVAS_PX}
          height={CANVAS_PX}
          style={{ width: LOUPE_SIZE, height: LOUPE_SIZE, display: 'block' }}
        />

        {/* Subtle radial inner vignette */}
        <div
          className="absolute inset-0 rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgba(0,0,0,0) 58%, rgba(9,9,11,0.55) 100%)',
          }}
        />

        {/* Precision center crosshair with ticks */}
        <svg
          width={LOUPE_SIZE}
          height={LOUPE_SIZE}
          viewBox="0 0 160 160"
          className="absolute inset-0"
        >
          <line x1="0" y1="80" x2="70" y2="80" stroke="#0EA5E9" strokeWidth="0.9" strokeOpacity="0.7" />
          <line x1="90" y1="80" x2="160" y2="80" stroke="#0EA5E9" strokeWidth="0.9" strokeOpacity="0.7" />
          <line x1="80" y1="0" x2="80" y2="70" stroke="#0EA5E9" strokeWidth="0.9" strokeOpacity="0.7" />
          <line x1="80" y1="90" x2="80" y2="160" stroke="#0EA5E9" strokeWidth="0.9" strokeOpacity="0.7" />

          {[28, 46, 62, 98, 114, 132].map((p) => (
            <g key={p} stroke="#38BDF8" strokeWidth="0.75" strokeOpacity="0.45">
              <line x1={p} y1="77" x2={p} y2="83" />
              <line x1="77" y1={p} x2="83" y2={p} />
            </g>
          ))}

          <circle
            ref={(el) => { domHandlesRef.current.dot = el; }}
            cx="80"
            cy="80"
            r="4.5"
            fill="#0EA5E9"
            fillOpacity="0.92"
            stroke="#ffffff"
            strokeWidth="1"
          />
        </svg>
      </div>

      {/* Compact monospace telemetry badge */}
      <div
        className="mt-1.5 rounded-md border border-zinc-700/80 bg-zinc-950/92 px-2.5 py-1 text-center font-mono shadow-xl backdrop-blur-md"
        style={{ minWidth: 168 }}
      >
        <div className="flex items-center justify-center gap-1.5 text-[10px] font-semibold tracking-wider text-sky-400">
          <span ref={(el) => { domHandlesRef.current.label = el; }} />
          <span className="text-zinc-500">•</span>
          <span>{LOUPE_ZOOM.toFixed(1)}x</span>
        </div>
        <div
          ref={(el) => { domHandlesRef.current.coords = el; }}
          className="mt-0.5 whitespace-nowrap text-[9.5px] text-zinc-300"
        />
      </div>
    </div>
  );
}
