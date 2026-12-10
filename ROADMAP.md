# Auto-Rigger Studio Roadmap

Track implemented (`✅`) and planned (`⬜`) features across the local browser pipeline and optional ComfyUI GPU backend. Mark items `✅` as they are completed.

## Without ComfyUI (100% Browser / Local)

| No | Feature | Simple Desc | Achieved |
| :-: | :--- | :--- | :-: |
| 1 | Mesh Upload & Normalization | Upload 3D mesh and normalize scale/orientation | ✅ |
| 2 | Auto & Manual Landmarks | Place/drag 8 anatomical markers with L/R symmetry | ✅ |
| 3 | VRM 1.0 Skeleton Fitting | Fit 59-bone humanoid skeleton to T-pose / A-pose | ✅ |
| 4 | Auto Skinning & Heat Diffusion | Compute & smooth bone weights + heatmap preview | ✅ |
| 5 | Built-in Animation Preview | Retarget Idle / Walk / Run GLBs onto fitted rig | ✅ |
| 6 | Multi-Engine Export (VRM, Unity, UE5) | Export GLB/FBX with bone rename, UE5 root & cm scale | ✅ |
| 7 | Texture Atlas Packing | Pack multi-material textures into a 2048px atlas | ✅ |
| 8 | Skeleton Factory & Target Selector | Selectable 7 skeleton types with factory pattern | ✅ |
| 9 | VRM 0.x / Rigify / Mocap Export | Bone-name maps & export profiles for remaining humanoids | ⬜ |
| 10 | Custom Animation Upload | Drag-and-drop `.glb` / `.fbx` / `.bvh` clips to retarget | ⬜ |
| 11 | Interactive Weight Painting | Brush to paint/smooth/erase skin weights in viewport | ⬜ |
| 12 | Joint Adjustment Gizmos | Manually tweak fitted bone positions/rotations | ⬜ |
| 13 | Secondary / Spring Bones | Physics chains for hair, capes, skirts, tails | ⬜ |
| 14 | Template Non-Humanoid Rig | Preset landmark templates (e.g. quadruped, bird) | ⬜ |
| 15 | Webcam Mocap (MediaPipe) | Live browser-side pose/hand/face tracking & recording | ⬜ |

## With ComfyUI (GPU Server Backend)

| No | Feature | Simple Desc | Achieved |
| :-: | :--- | :--- | :-: |
| 1 | Zero-Click AI Auto-Rigging | Predict joints & bones automatically (UniRig / RigNet) | ⬜ |
| 2 | True Non-Humanoid AI Rigging | Auto-rig any creature, mech, or quadruped with no template | ⬜ |
| 3 | Neural Skin Weights | ML-predicted weights for cleaner cloth & joint deformation | ⬜ |
| 4 | Arbitrary Pose → T-Pose | Auto un-pose sculpted/scanned action-pose meshes | ⬜ |
| 5 | Text / Image → 3D Mesh | Generate 3D character GLBs (Hunyuan3D / TRELLIS) | ⬜ |
| 6 | Auto Retopology & PBR Textures | Clean quad remeshing + AI albedo/normal/roughness maps | ⬜ |
| 7 | Auto Facial Blendshapes & Lip-Sync | Generate 52 ARKit/VRM expressions + Audio-to-Face | ⬜ |
| 8 | Text-to-Motion | Generate new animations from text prompts (HY-Motion / MDM) | ⬜ |
| 9 | Video-to-Motion (AI Mocap) | Extract 3D skeletal animation from any MP4 video (WHAM) | ⬜ |
| 10 | Headless Blender Export | Native FBX, Rigify, USD, and IK rig export via Blender | ⬜ |
