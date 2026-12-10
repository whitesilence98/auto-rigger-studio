# MediaPipe Tasks Roadmap

Reference list of Google's MediaPipe Tasks suite (free, open-source, 100% browser-side via WASM/WebGL — no GPU server, no API key) and how each could extend Auto-Rigger Studio's Photo/Video Pose pipeline. Mark items `✅` as they are completed.

Currently integrated: `@mediapipe/tasks-vision` → `PoseLandmarker` (IMAGE + VIDEO modes), used in [imageToPose.ts](lib/rigger/imageToPose.ts) + [PhotoPosePanel.tsx](components/rigger/PhotoPosePanel.tsx).

## Vision Tasks — Relevant to Auto-Rigger Studio

| No | Task | Simple Desc | Fits Here | Status |
| :-: | :--- | :--- | :--- | :-: |
| 1 | Pose Landmarker | 33-point body skeleton → VRM body bone directions | Core pose/animation driver | ✅ |
| 2 | Hand Landmarker | 21 points × 2 hands → VRM finger bone posing | Fixes fixed-offset finger bones from a photo/video | ⬜ |
| 3 | Face Landmarker | 478 points + 52 ARKit blendshapes → VRM `BlendShapeProxy` expressions | Live facial expression (smile, blink, jaw, brow) | ⬜ |
| 4 | Gesture Recognizer | Built-in hand gestures (👍👎✌️✊🖐️) | Trigger preset poses/animations instantly | ⬜ |
| 5 | Image Segmenter | Pixel mask: person vs. background/hair/clothes | Clean background removal before posing | ⬜ |
| 6 | Interactive Segmenter | Click-a-point → mask of that object | Manual background isolation fallback | ⬜ |
| 7 | Face Detector | Lightweight face bounding box (lighter than Face Landmarker) | Pre-crop step before Face Landmarker | ⬜ |

## Vision Tasks — Not a fit for this app

| Task | Why not |
| :--- | :--- |
| Object Detector | Generic object boxes, no humanoid/VRM use |
| Image Classifier | Content tagging, not pose-relevant |
| Face Stylizer | Cartoon/anime face filter, cosmetic only |

## Audio Tasks

| No | Task | Simple Desc | Fits Here | Status |
| :-: | :--- | :--- | :--- | :-: |
| 1 | Audio Classifier | Detect sound events (clap, laugh, music) from mic | Auto-trigger `clap`/`greeting` test animations by sound | ⬜ |

## Text / GenAI Tasks

Not applicable — NLP/on-device-LLM tasks have no relevance to a 3D VRM rigging pipeline.

## Target End State: Full Browser Mocap

```mermaid
flowchart LR
    A["Pose Landmarker (done)"] --> D["Full-body VRM animation"]
    B["Hand Landmarker"] --> E["Finger bone posing"]
    C["Face Landmarker"] --> F["VRM blendshape expressions"]
    D & E & F --> G["Full webcam mocap: body + hands + face"]
```

Combining Pose + Hand + Face Landmarker on one live webcam feed = a complete, free, local, real-time VTuber-style motion-capture rig for the fitted VRM model, with zero added server/GPU cost.

## Resilience Notes

- `@mediapipe/tasks-vision` is an installed npm package (works offline from `node_modules`/cache regardless of CDN uptime).
- Model/WASM files currently load from `storage.googleapis.com` — can be copied into `public/` for fully offline/self-hosted operation if ever needed.
- All MediaPipe code is isolated to [lib/rigger/imageToPose.ts](lib/rigger/imageToPose.ts) + [components/rigger/PhotoPosePanel.tsx](components/rigger/PhotoPosePanel.tsx); the core rigging/export pipeline has no dependency on it.
- Drop-in alternatives if ever needed: TensorFlow.js `BlazePose`/`MoveNet` (pose), `handpose`/`MediaPipe Hands` forks (hands) — only the landmark-extraction function would need swapping; the `applyPoseFrame` VRM solver stays the same.
