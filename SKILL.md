---
name: kolmo
description: Build 3D driving, walking, space 6DOF, ocean, Suika, decal, shatter, and Toolgun sandbox games with @pinkaphant/kolmo@^0.25.0, @khr3/core@^0.3.2, @pinkaphant/ecctrl@2.0.4-beta.14, and three@^0.184.0.
---

# `@pinkaphant/kolmo` Skill (`0.25.0`)

## Engine Contracts
1. **Zero-GLB Frame-1 Play First, Drag-and-Drop `.glb` Second:**
   - Never block a playable game on hunting down an external `.glb`. Compile starter cars with `compileKolmogorovCarBundle(0xbfa4d5ac)`, starter 6DOF spacecraft with `compileKolmogorovSpacecraftBundle(0x59ace01)`, and destructible targets with `<BreakableJunk />`.
   - Pass `defaultPiloted` on `<Vehicle>` so frame 1 lands directly in steering/flight control (`[E]` exits to foot).
   - `<Game>` enables `dropSpawn={true}` by default: drag-and-drop any `.glb` (or press `[O]` / `[Tab]` `<ToolgunStudio>`) to normalize scale (`[1, 1, 1]` SI metres, `+Y` up, `+Z` forward via `@pinkaphant/kolmo/gate` `bakeGateAssetGlb`), auto-rig via `ingestPlayableGlb`, and drive it while keeping the starter vehicle playable.
2. **PMNDRS Frame Loop (`<Physics timeStep="vary">`):**
   - Run all Rapier velocity/impulse/hydrostatic/damage-flush logic inside `useFrame` reading `world.timestep`. Never call React `useState` setters inside `useFrame`.
   - Mutate `@preact/signals-core` signals inside `batch(...)` for `@react-three/uikit` HUDs; damp `THREE` refs with `maath/easing`.
   - Keep `createEmptyFootCmd` / `createEmptyVehicleCmd` joystick refs persistent and set `waterConfig: { airThrustScale: 1 }` for wheeled 6DOF boosters.
   - Keep `userData: { ecctrl: { excludeRay: true, excludeVehicleRay: true } }` on actors and debris shards (`ECCTRL_EXCLUDE_RAY_USERDATA`).

## Exact Component API (`@pinkaphant/kolmo`)
- `<Game skybox="day" | "dusk" | "night" | "space" world={kolmoWorld} gravity={[0,-9.81,0]} timeScale paused cameraRig={true} dropSpawn={true} webMcp={true} />` — R3F `<Canvas>`, `<Bvh firstHitOnly>`, `<PhysicsWorld>`, `<EcctrlCameraControls colliderMeshes>`, WebMCP, drag-and-drop `.glb` spawner, and `[Tab]` `<ToolgunStudio>`.
- `<Actor position view="fps" | "tps" src modelUrl bundle />` — Stature-measured `Ecctrl` capsule (`ACTOR_RADIUS = 0.30`, `ACTOR_FLOAT_HEIGHT = 0.15`, `ACTOR_GROUND_CLEARANCE = 0.95`); disables Rapier body cleanly when seated; `[E]` boards vehicles or actuates nearby jointed `<Prop>` assemblies (`kolmoActions(world).toggleAssemblyJoints`).
- `<Vehicle id src bundle defaultPiloted={false} position rotation quaternion label buoyant headlights vehicleRef jointsRef />` — KHR chassis + `ShapeCastWheel` / propellers + `VehicleDamageTrait` + 3-stage `CLICK-CLACK` door detents.
- `<Prop src bundle position rotation quaternion fixed={false} buoyant={false} id />` — Rigid, buoyant, or `[E]`-actuated jointed KHR assembly.
- `<SuikaCannon tiers={DEFAULT_SUIKA_TIERS} muzzleSpeed={26} maxBodies={48} maxSpawnTier={2} fireKey="KeyF" clickToFire={true} onMerge />` — 1-tag Suika polyhedron launcher + `SuikaMergeArbiter` runner (fires along camera ray inheriting carrier velocity; colliding matching tiers merge up `ASTEROID_SUIKA_TIERS`).
- `<BreakableJunk position rotation linearVelocity radiusM={1.05} massKg={80} color seed src bundle breakSpeed={5.5} burstSpeed={3.4} fixed={false} onBreak />` — 1-tag destructible salvage/asteroid/GLB prop that fractures into 8 convex-hull octants (`shatterGeometryIntoOctants`) on impact.
- `<Toolgun />` — Modes: `"spawn" | "c12" | "suika" | "shatter" | "decal" | "inspect"`.
- `<Terrain heights segments size position={[0,0,0]} color="#3f4d38" />` — Rapier `HeightfieldCollider` + heightfield mesh.
- `<Settlement batches hingedDoors={true} />` — C12 modular buildings with physical Rapier revolute-hinged doors.
- `<Water level={0} size={[576,576]} segments={96} seed={1} waveCount={6} wavelength={24} amplitude={0.42} steepness={0.75} foam={1.0} field surface clock followPosition />` — Gerstner ocean shader + buoyancy field.
- `<Hud world={kolmoWorld} actorId />` — Signal-driven `@react-three/uikit` HUD (`actorId` scopes to any of 18 players via `ActorSessionTrait` + `readPilotTelemetry`).

## Space 6DOF + Suika + Shatter Recipe
```tsx
import {
  Actor,
  BreakableJunk,
  Game,
  Hud,
  SuikaCannon,
  Vehicle,
  compileKolmogorovSpacecraftBundle,
} from "@pinkaphant/kolmo";

const ship = compileKolmogorovSpacecraftBundle(0x59ace01);

export default function App() {
  return (
    <Game skybox="space" gravity={[0, 0, 0]}>
      <Vehicle id="ship" label="Starfighter" bundle={ship} defaultPiloted position={[0, 0, 0]} />
      <Actor position={[3, 0, 0]} view="tps" />
      <SuikaCannon muzzleSpeed={28} />
      <BreakableJunk position={[0, 0, 18]} radiusM={1.6} seed={1} />
      <BreakableJunk position={[-5, 2, 26]} radiusM={1.9} seed={2} />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## 10-Identical-Cars Tune Race & Damage / Decals / Voronoi Shatter
- **10-Identical-Cars Curve Race (`@pinkaphant/kolmo/cars`):** Freeze `gene` (`compileKolmogorovCarBundle(gene, { tuneByte })`) across `TEN_IDENTICAL_TUNE_BYTES`, race on identical spline inputs, keep the winning `tuneByte` via `mutateTuneLineupAroundWinner(winnerByte, seed, 10)`, and export with `exportKolmogorovCarGlb(gene, { tuneByte: winnerByte })`.
- **20-Byte Vehicle Damage (`@pinkaphant/kolmo/ecs` + `@khr3/core`):** Mutate only `VehicleDamageTrait` + `DamageDirty` in `onContactForce` (`applyVehicleContactForce`); flush in `useFrame` via `flushDirtyVehicleDamage(world)` (`cloneDeformableVehicleGeometries`, `deformVehicleSceneAndRefitDecals`).
- **BVH Barycentric Decals (`@pinkaphant/kolmo/decals`):** `getOrAttachDecalRingMesh(mesh)` (`DecalRingMesh` 64-slot / 1024-tri `MeshBVH.shapecast` + `ring.refit(mesh)`).
- **2-Stage Glass Fracture (`@pinkaphant/kolmo/shatter`):** `applyLaminatedGlassShader` + `stampLaminatedGlassCrack`, then `fractureGlassPaneVoronoi` + `GlassShardPool`.

## CLI & Scaffold
```bash
npx create-kolmo@latest my-game --template longline   # road | tugline | longline | dust | demolition | evolution
cd my-game && npm run dev
```
