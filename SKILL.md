---
name: kolmo
description: Build 3D driving, walking, physics, ocean, and Toolgun sandbox games with @pinkaphant/kolmo, @khr3/*, and @pinkaphant/ecctrl.
---

# `@pinkaphant/kolmo` Skill (`0.23.0+`)

## Non-Negotiable Engine Contracts

1. **`[1, 1, 1]` SI `.glb` Assets Only (`1.0 = 1 m`, `+Y` up, `+Z` forward):**
   - Never hardcode `.glb` URLs, character heights, bone name tables, or fake car catalogs inside engine logic.
   - `<Actor src={...} />`, `<Vehicle src={...} />`, and `<Prop src={...} />` load `[1, 1, 1]` SI `.glb`s via `@khr3/core` `useKhrGlb` (Draco + Meshopt enabled). `<Actor>` measures stature `(box.max.y - box.min.y)` directly off the `.glb` while keeping `capsuleRadius = 0.30 m` and `floatHeight = 0.15 m` fixed; when `src`/`bundle` is omitted, `<Actor>` is an invisible FPS capsule.
   - Normalize raw external `.glb`s through `@pinkaphant/kolmo/gate` (`bakeGateAssetGlb`) or press `[Tab]` in-game to open `<ToolgunStudio>` (`character | vehicle | handheld | building | prop | junk`).

2. **2027 PMNDRS Frame-Loop Discipline:**
   - **Zero `useState` / `setState` inside `useFrame`.** Mutate `@preact/signals-core` signals inside `batch(...)` for `@react-three/uikit` HUDs, and damp `THREE` refs with `maath/easing` (`damp`, `damp3`, `dampQ`, `dampAngle`) using variable `delta`.
   - **Zero `useBeforePhysicsStep` / `useAfterPhysicsStep`.** Run hydrostatics (`useBuoyancy`), autopilots, and referees inside `useFrame` reading `world.timestep`.
   - **Zero `<fog>`.** Keep ordered-Bayer-dithered textures on `THREE.NearestFilter` (`preserveNearestTextures`) and wrap interactive raycastable scenes in `<Bvh firstHitOnly>` (`<Game>` provides this + `colliderMeshes` on `<EcctrlCameraControls>` automatically).
   - **`@pinkaphant/ecctrl` Inputs:** Always mutate persistent `{ x: 0, y: 0 }` joystick refs (`createEmptyFootCmd`, `createEmptyVehicleCmd`) and use `waterConfig: { airThrustScale: 1 }` for car/6DOF rocket boosters.
