'use client';

import { useEffect, useRef, useState } from 'react';
import { useRiggerStore } from '@/lib/rigger/store';
import {
  MP,
  detectPoseForVideoFrame,
  getVideoPoseLandmarker,
  type ExtractedVrmPose,
  type Landmark2D,
  type PoseSolveOptions,
  type VideoPoseFrame,
} from '@/lib/rigger/imageToPose';

export interface VideoMediaState {
  url: string;
  name: string;
}

interface PhotoPosePanelProps {
  photoPose: ExtractedVrmPose | null;
  videoMedia: VideoMediaState | null;
  videoPoseRef: React.MutableRefObject<VideoPoseFrame | null>;
  loading: boolean;
  error: string | null;
  options: PoseSolveOptions;
  onSelectFile: (file: File) => void;
  onClear: () => void;
  onOptionsChange: (next: PoseSolveOptions) => void;
}

type OverlayPoint = { x: number; y: number };

function getMid(a?: Landmark2D, b?: Landmark2D): OverlayPoint | null {
  if (!a || !b) return null;
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

interface OverlaySegment {
  a: OverlayPoint;
  b: OverlayPoint;
  color: string;
}

function buildOpenPoseSegments(lms: Landmark2D[]): {
  segments: OverlaySegment[];
  joints: Array<{ pt: OverlayPoint; color: string }>;
} {
  const pt = (idx: number): OverlayPoint | null =>
    lms[idx] ? { x: lms[idx].x, y: lms[idx].y } : null;

  const neck = getMid(lms[MP.LEFT_SHOULDER], lms[MP.RIGHT_SHOULDER]);
  const midHip = getMid(lms[MP.LEFT_HIP], lms[MP.RIGHT_HIP]);
  const nose = pt(MP.NOSE);
  const lEye = pt(MP.LEFT_EYE);
  const rEye = pt(MP.RIGHT_EYE);
  const lEar = pt(MP.LEFT_EAR);
  const rEar = pt(MP.RIGHT_EAR);
  const lSh = pt(MP.LEFT_SHOULDER);
  const rSh = pt(MP.RIGHT_SHOULDER);
  const lEl = pt(MP.LEFT_ELBOW);
  const rEl = pt(MP.RIGHT_ELBOW);
  const lWr = pt(MP.LEFT_WRIST);
  const rWr = pt(MP.RIGHT_WRIST);
  const lHp = pt(MP.LEFT_HIP);
  const rHp = pt(MP.RIGHT_HIP);
  const lKn = pt(MP.LEFT_KNEE);
  const rKn = pt(MP.RIGHT_KNEE);
  const lAn = pt(MP.LEFT_ANKLE);
  const rAn = pt(MP.RIGHT_ANKLE);

  const segments: OverlaySegment[] = [];
  const add = (a: OverlayPoint | null, b: OverlayPoint | null, color: string) => {
    if (a && b) segments.push({ a, b, color });
  };

  // Classic OpenPose color palette
  add(neck, rSh, '#ff3300');
  add(rSh, rEl, '#ff8800');
  add(rEl, rWr, '#ffff00');

  add(neck, lSh, '#ff5500');
  add(lSh, lEl, '#88ff00');
  add(lEl, lWr, '#00ff00');

  add(neck, midHip, '#0055ff');
  add(midHip, rHp, '#00ff55');
  add(rHp, rKn, '#00ffaa');
  add(rKn, rAn, '#00ffff');

  add(midHip, lHp, '#00aaff');
  add(lHp, lKn, '#0055ff');
  add(lKn, lAn, '#5500ff');

  add(neck, nose, '#aa00ff');
  add(nose, rEye, '#ff00aa');
  add(rEye, rEar, '#ff0055');
  add(nose, lEye, '#ff00ff');
  add(lEye, lEar, '#aa00ff');

  const joints: Array<{ pt: OverlayPoint; color: string }> = [];
  const addJoint = (p: OverlayPoint | null, color: string) => {
    if (p) joints.push({ pt: p, color });
  };

  addJoint(nose, '#ff00aa');
  addJoint(neck, '#ff5500');
  addJoint(rSh, '#ff8800');
  addJoint(rEl, '#ffcc00');
  addJoint(rWr, '#ffff00');
  addJoint(lSh, '#aaff00');
  addJoint(lEl, '#55ff00');
  addJoint(lWr, '#00ff00');
  addJoint(rHp, '#00ff88');
  addJoint(rKn, '#00ffcc');
  addJoint(rAn, '#00ffff');
  addJoint(lHp, '#00aaff');
  addJoint(lKn, '#0055ff');
  addJoint(lAn, '#5500ff');

  return { segments, joints };
}

export function PhotoPosePanel({
  photoPose,
  videoMedia,
  videoPoseRef,
  loading,
  error,
  options,
  onSelectFile,
  onClear,
  onOptionsChange,
}: PhotoPosePanelProps) {
  const uiPhase = useRiggerStore((s) => s.uiPhase);
  const stage = useRiggerStore((s) => s.stage);
  const testAnimation = useRiggerStore((s) => s.testAnimation);
  const setTestAnimation = useRiggerStore((s) => s.setTestAnimation);

  const [collapsed, setCollapsed] = useState(false);
  const [showOverlay, setShowOverlay] = useState(true);
  const [videoPlaying, setVideoPlaying] = useState(true);
  const [videoReady, setVideoReady] = useState(false);
  const [videoAspect, setVideoAspect] = useState(1);
  const [videoOverlayLms, setVideoOverlayLms] = useState<Landmark2D[] | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Preload VIDEO landmarker and run per-frame pose detection loop when videoMedia is loaded
  useEffect(() => {
    if (!videoMedia) {
      setVideoOverlayLms(null);
      setVideoReady(false);
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let lastVideoTime = -1;
    let busy = false;

    void getVideoPoseLandmarker().then(() => {
      if (!cancelled) setVideoReady(true);
    });

    const tick = () => {
      if (cancelled) return;
      rafId = requestAnimationFrame(tick);

      const video = videoRef.current;
      if (!video || video.readyState < 2 || busy) return;
      if (video.currentTime === lastVideoTime) return;

      lastVideoTime = video.currentTime;
      busy = true;
      void detectPoseForVideoFrame(video, performance.now())
        .then((frame) => {
          if (cancelled || !frame) return;
          videoPoseRef.current = frame;
          setVideoOverlayLms(frame.landmarks2d);
        })
        .finally(() => {
          busy = false;
        });
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [videoMedia, videoPoseRef]);

  if (uiPhase !== 'preview' || stage !== 'done') return null;

  const hasMedia = Boolean(photoPose || videoMedia);
  const isActive = testAnimation === 'photo' && hasMedia;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      setVideoPlaying(true);
      onSelectFile(file);
    }
  };

  const toggleVideoPlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
      setVideoPlaying(true);
    } else {
      v.pause();
      setVideoPlaying(false);
    }
  };

  if (collapsed) {
    return (
      <div className="pointer-events-auto">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          title="Expand Photo / Video Pose Controller"
          className="flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/90 px-2.5 py-1.5 text-[10.5px] font-semibold text-zinc-200 hover:text-white hover:border-sky-500/60 shadow-xl backdrop-blur-md transition-colors"
        >
          <span className="text-sky-400">«</span>
          <span>Photo / Video</span>
          {isActive && <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />}
        </button>
      </div>
    );
  }

  const activeLms = videoMedia ? videoOverlayLms : photoPose?.landmarks2d ?? null;
  const overlay = activeLms ? buildOpenPoseSegments(activeLms) : null;
  const previewAspect = videoMedia
    ? Math.max(0.55, Math.min(1.6, videoAspect))
    : photoPose
    ? Math.max(0.55, Math.min(1.6, photoPose.aspectRatio))
    : 1;

  return (
    <aside className="pointer-events-auto w-60 max-w-[calc(100vw-24px)] rounded-xl border border-zinc-800 bg-zinc-950/90 backdrop-blur-md shadow-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-zinc-800/90 bg-zinc-900/70">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-200">
          Photo / Video Pose
        </span>
        {isActive && (
          <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
            Active
          </span>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          title="Collapse Photo / Video Pose"
          className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
        >
          »
        </button>
      </div>

      {/* Hidden file input */}
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Preview / Dropzone */}
      <div className="p-2 flex flex-col gap-2">
        {hasMedia ? (
          <div
            className="relative w-full overflow-hidden rounded-lg border border-zinc-800 bg-black flex items-center justify-center"
            style={{ aspectRatio: String(previewAspect) }}
          >
            {videoMedia ? (
              <video
                ref={videoRef}
                src={videoMedia.url}
                autoPlay
                loop
                muted
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth > 0 && v.videoHeight > 0) {
                    setVideoAspect(v.videoWidth / v.videoHeight);
                  }
                }}
                className="w-full h-full object-contain select-none"
                style={{ transform: options.mirrorX ? 'scaleX(-1)' : undefined }}
              />
            ) : photoPose ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={photoPose.previewUrl}
                alt={photoPose.sourceName}
                className="w-full h-full object-contain select-none"
                style={{ transform: options.mirrorX ? 'scaleX(-1)' : undefined }}
              />
            ) : null}

            {showOverlay && overlay && (
              <svg
                viewBox="0 0 1 1"
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
                style={{ transform: options.mirrorX ? 'scaleX(-1)' : undefined }}
              >
                {overlay.segments.map((seg, i) => (
                  <line
                    key={i}
                    x1={seg.a.x}
                    y1={seg.a.y}
                    x2={seg.b.x}
                    y2={seg.b.y}
                    stroke={seg.color}
                    strokeWidth={0.014}
                    strokeLinecap="round"
                    strokeOpacity={0.9}
                  />
                ))}
                {overlay.joints.map((j, i) => (
                  <circle
                    key={i}
                    cx={j.pt.x}
                    cy={j.pt.y}
                    r={0.014}
                    fill={j.color}
                    stroke="#000000"
                    strokeWidth={0.004}
                  />
                ))}
              </svg>
            )}

            {(loading || (videoMedia && !videoReady)) && (
              <div className="absolute inset-0 bg-zinc-950/75 flex items-center justify-center text-[11px] font-medium text-sky-300">
                {videoMedia ? 'Loading pose tracker…' : 'Detecting pose…'}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={loading}
            onClick={() => inputRef.current?.click()}
            className="w-full py-5 px-3 rounded-lg border border-dashed border-zinc-700 hover:border-sky-500/70 bg-zinc-900/50 hover:bg-zinc-900/90 text-center transition-colors flex flex-col items-center gap-1 disabled:opacity-50"
          >
            <span className="text-lg leading-none">{loading ? '⏳' : '🎬'}</span>
            <span className="text-[11px] font-semibold text-zinc-200">
              {loading ? 'Detecting pose…' : 'Upload Photo or Video'}
            </span>
            <span className="text-[9.5px] text-zinc-500">
              Image → pose · Video → animation
            </span>
          </button>
        )}

        {error && (
          <div className="rounded-md border border-rose-500/30 bg-rose-950/40 px-2 py-1 text-[10px] text-rose-300">
            {error}
          </div>
        )}

        {/* Controls when photo or video is loaded */}
        {hasMedia && (
          <>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => setShowOverlay((v) => !v)}
                className={`py-1 px-1.5 rounded-md border text-[10px] font-medium transition-colors ${
                  showOverlay
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Overlay
              </button>
              <button
                type="button"
                onClick={() =>
                  onOptionsChange({ ...options, mirrorX: !options.mirrorX })
                }
                className={`py-1 px-1.5 rounded-md border text-[10px] font-medium transition-colors ${
                  options.mirrorX
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Mirror
              </button>
              <button
                type="button"
                onClick={() =>
                  onOptionsChange({ ...options, useDepth: !options.useDepth })
                }
                className={`py-1 px-1.5 rounded-md border text-[10px] font-medium transition-colors ${
                  options.useDepth
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                3D Depth
              </button>
              <button
                type="button"
                title="Toggle on when the photo/video shows the subject's back"
                onClick={() =>
                  onOptionsChange({ ...options, backView: !options.backView })
                }
                className={`py-1 px-1.5 rounded-md border text-[10px] font-medium transition-colors ${
                  options.backView
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Back View
              </button>
            </div>

            {videoMedia && (
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={toggleVideoPlay}
                  className="py-1 px-2 rounded-md border border-zinc-800 bg-zinc-900/80 text-[10px] font-medium text-zinc-200 hover:text-white hover:border-zinc-700 transition-colors"
                >
                  {videoPlaying ? '⏸ Pause' : '▶ Play'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOptionsChange({
                      ...options,
                      smooth: !(options.smooth ?? true),
                    })
                  }
                  className={`py-1 px-2 rounded-md border text-[10px] font-medium transition-colors ${
                    options.smooth ?? true
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Smooth
                </button>
              </div>
            )}

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTestAnimation(isActive ? 'tpose' : 'photo')}
                className={`flex-1 py-1.5 px-2 rounded-md text-[10.5px] font-semibold transition-colors ${
                  isActive
                    ? 'bg-sky-500 text-white shadow-[0_0_10px_rgba(14,165,233,0.35)]'
                    : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                }`}
              >
                {isActive ? 'Pose Active' : 'Apply Pose'}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => inputRef.current?.click()}
                title="Load another photo or video"
                className="py-1.5 px-2 rounded-md border border-zinc-800 bg-zinc-900 text-[10.5px] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors"
              >
                Change
              </button>
              <button
                type="button"
                onClick={onClear}
                title="Clear photo/video pose"
                className="py-1.5 px-2 rounded-md border border-zinc-800 bg-zinc-900 text-[10.5px] text-zinc-400 hover:text-rose-300 hover:border-rose-500/40 transition-colors"
              >
                ✕
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
