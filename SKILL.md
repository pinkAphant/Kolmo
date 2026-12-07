---
name: kolmo
description: Build 3D driving, walking, physics, ocean, decal, shatter, and Toolgun sandbox games with @pinkaphant/kolmo@^0.24.1, @khr3/core@^0.3.2, @pinkaphant/ecctrl@2.0.4-beta.14, and three@^0.184.0.
---

# `@pinkaphant/kolmo` Skill (`0.24.1`)

## Engine Contracts
1. **`[1, 1, 1]` SI `.glb` Assets (`1.0 = 1 m`, `+Y` up, `+Z` forward):**
   - `<Actor>`, `<Vehicle>`, `<Prop>`, and `<Toolgun>` load `[1, 1, 1]` SI `.glb`s via `@khr3/core/react` `useKhrGlb`.
   - Normalize raw `.glb`s via `@pinkaphant/kolmo/gate` (`bakeGateAssetGlb`) or press `[Tab]` in-game for `<ToolgunStudio>`.
   - Keep `THREE.NearestFilter` on Bayer-dithered textures (`preserveNearestTextures`).
2. **PMNDRS Frame Loop (`<Physics timeStep="vary">`):**
   - Run all Rapier velocity/impulse/hydrostatic/damage-flush logic inside `useFrame` reading `world.timestep`.
   - Mutate `@preact/signals-core` signals inside `batch(...)` for `@react-three/uikit` HUDs; damp `THREE` refs with `maath/easing`.
   - Keep `createEmptyFootCmd` / `createEmptyVehicleCmd` joystick refs persistent and set `waterConfig: { airThrustScale: 1 }` for 6DOF boosters.
   - Keep `userData: { ecctrl: { excludeRay: true, excludeVehicleRay: true } }` on actors and debris shards (`ECCTRL_EXCLUDE_RAY_USERDATA`).

## Exact Component API (`@pinkaphant/kolmo`)
- `<Game skybox="day" world={kolmoWorld} gravity={[0,-9.81,0]} timeScale dropSpawn={false} webMcp={true} />` — R3F `<Canvas>`, `<Bvh firstHitOnly>`, `<PhysicsWorld>`, `<EcctrlCameraControls colliderMeshes>`, WebMCP, and `[Tab]` `<ToolgunStudio>`.
- `<Actor position view="fps" src modelUrl bundle />` — Stature-measured `Ecctrl` capsule (`ACTOR_RADIUS = 0.30`, `ACTOR_FLOAT_HEIGHT = 0.15`, `ACTOR_GROUND_CLEARANCE = 0.95`); disables Rapier body cleanly when seated.
- `<Vehicle id src bundle position rotation quaternion label buoyant headlights vehicleRef jointsRef />` — KHR chassis + `ShapeCastWheel` / propellers + `VehicleDamageTrait` + 3-stage `CLICK-CLACK` door detents.
- `<Prop src bundle position rotation quaternion fixed={false} buoyant={false} id />` — Rigid or buoyant KHR assembly.
- `<Toolgun />` — Modes: `"spawn" | "c12" | "suika" | "shatter" | "decal" | "inspect"`.
- `<Terrain heights segments size position={[0,0,0]} color="#3f4d38" />` — Rapier `HeightfieldCollider` + heightfield mesh.
- `<Settlement batches hingedDoors={true} />` — C12 modular buildings with physical Rapier revolute-hinged doors.
- `<Water level={0} size={[576,576]} segments={96} seed={1} waveCount={6} wavelength={24} amplitude={0.42} steepness={0.75} foam={1.0} />` — Gerstner ocean shader + buoyancy field.
- `<Hud world={kolmoWorld} actorId />` — Signal-driven `@react-three/uikit` HUD (`actorId` scopes to any of 18 players via `ActorSessionTrait` + `readPilotTelemetry`).

## Damage, Barycentric Decals & Voronoi Shatter Recipes
- **20-Byte Vehicle Damage (`@pinkaphant/kolmo/ecs` + `@khr3/core`):**
  1. In Rapier `onContactForce`, call `ratchetVehicleImpact` to update ONLY the 20-byte (`5 x uint32`) `VehicleDamageTrait` (`w0..w4`) and tag `DamageDirty`.
  2. In `useFrame`, call `flushDirtyVehicleDamage(world)` (queries `dirtyVehicleDamageQuery` with O(1) 0.000 ms skip on quiet frames, runs `deformVehicleSceneAndRefitDecals` across cloned `VehicleDeformTarget`s + `restPivot` on `2^-7 m`, recomputes normals, calls `boundsTree?.refit()`, refits child `DecalRingMesh`, and clears `DamageDirty`). Always isolate per-instance geometries with `cloneDeformableVehicleGeometries(bundle)`.
- **BVH Barycentric Decals (`@pinkaphant/kolmo/decals`):**
  - `getOrAttachDecalRingMesh(mesh)` creates a zero-GC 64-slot / 1024-tri `DecalRingMesh` (`MeshBVH.shapecast` + 6-plane OBB clip, `DECAL_MAX_GRAZE_COS = cos(75 deg)`).
  - Stamp via `ring.stamp(mesh, worldPoint, worldNormal)` or `KolmoDecalPool`; refit after dyadic deformation via `ring.refit(mesh)`.
- **2-Stage Glass Fracture (`@pinkaphant/kolmo/shatter`):**
  - Stage 1: `applyLaminatedGlassShader(material)` + `stampLaminatedGlassCrack(uniforms, uv2X, uv2Y)` (`MAX_GLASS_CRACKS = 8` cobweb SDF).
  - Stage 2: `fractureGlassPaneVoronoi(options)` + `GlassShardPool` (`0.008 m` extruded Voronoi shards tagged `ECCTRL_EXCLUDE_RAY_USERDATA`).

## Multi-Actor ECS (`@pinkaphant/kolmo/ecs`)
- `ActorSessionTrait`, `commitActorSession(world, actorEnt, patch)`, `findActorById(world, actorId)`, `readPilotTelemetry(world, out, actor)`, `PersistentPartTrait`.

## CLI & Scaffold
```bash
npx @pinkaphant/kolmo@latest my-game --template road   # road | tugline | longline | dust | demolition | evolution
cd my-game && npm run dev
```
