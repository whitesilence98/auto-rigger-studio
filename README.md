# Auto-Rigger Studio

Standalone browser-based 3D humanoid Auto-Rigger built with **Next.js 16**, **React 19**, **Three.js / React Three Fiber**, **Zustand 5**, and **Tailwind CSS v4**.

## Features
- Upload unrigged `.glb` / `.gltf` / `.obj` character meshes
- Guided 8-landmark placement & auto-estimation (`headTop`, `neckBase`, shoulders, hips, ankles) with mirror symmetry
- Template VRM 1.0 humanoid skeleton fitting (Standard / Unity / Unreal / Mixamo / VRM profiles)
- Distance-based skin weight transfer + Laplacian heat diffusion + bone weight heatmap preview
- Real-time locomotion preview (`T-Pose`, `Idle`, `Walk`, `Run`)
- Client-side rigged `.glb` (with optional 1-draw-call `Skin_Atlas` packing) and ASCII `.fbx` export

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Verification

```bash
npm run typecheck
npm run check:rigger
npm run build
```
