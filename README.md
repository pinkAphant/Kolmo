# `@pinkaphant/kolmo` (`0.24.1`)

`[1, 1, 1]` SI Koota ECS pilot/vehicle 3D physics game engine, 20-byte dyadic vehicle damage, BVH barycentric decals, 2-stage Voronoi glass fracture, `[Tab]` `<ToolgunStudio>` Asset Gate, live `@khr3/assets` R2 vault client, 6 `npx` game templates, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + MCP App Studio, and Khronos glTF 2.0 replay.

## Scaffold a Game (`npx`)

```bash
npx @pinkaphant/kolmo@latest my-game --template road
cd my-game
npm run dev
```

Templates (`--list` to print):
- `road` (default) — Mile High Speedway driving sandbox, `@khr3/assets` R2 vault, BoxCar 3D Evolution, C12 paddock with Rapier revolute-hinged doors, UIKit HUD, `[Tab]` `<ToolgunStudio>`, and MCP Studio.
- `tugline` — Gerstner ocean tugboat & 8-float tow-line arcade (`@pinkaphant/kolmo/water` + `<Water>`).
- `longline` — Endless `+Z` desert highway chunk streamer (`--template lonedrive` alias supported).
- `dust` — Coastal island, buoyant scrap car, and C12 coastal outpost.
- `demolition` — `128 m` sunken bowl KHR destructible panel demolition derby with `6DOF` rocket boosters (`waterConfig: { airThrustScale: 1 }`).
- `evolution` — Real-time 8-car `uint32` BoxCar 3D KHR Evolution climb/mogul gauntlet + `.glb` exporter.

## Quickstart (`src/App.tsx`)

```tsx
import { Actor, ACTOR_GROUND_CLEARANCE, Game, Hud, Prop, Terrain, Toolgun, Vehicle, Water } from "@pinkaphant/kolmo";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield } from "@khr3/roads";

const road = roadFromPoints([[0, 0, 40], [0, 0, -40]], 5, 2);
const land = makeTerrain(42, road, {
  amplitude: 8, noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 },
  maxSlope: 0.52, minShoulder: 4, verge: 3,
});
const heights = sampleRapierHeightfield(land, [-288, 0, -288], 576, 160);

export default function App() {
  return (
    <Game skybox="day">
      <Terrain heights={heights} segments={160} size={[576, 576]} />
      <Water level={-1.5} />
      <Actor position={[0, ACTOR_GROUND_CLEARANCE + 2, 0]} view="fps" />
      <Vehicle id="car-1" src="/models/car.glb" position={[4, 1, -6]} />
      <Prop src="/models/crate.glb" position={[-3, 1, -5]} />
      <Toolgun />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## Modules

- `@pinkaphant/kolmo` — `<Game>`, `<Actor>`, `<Vehicle>`, `<Prop>`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>`, `<Hud actorId />`, `<Radar>`, `cloneDeformableVehicleGeometries`, `deformVehicleSceneAndRefitDecals`, `flushDirtyVehicleDamage`, and `512x512` `THREE.NearestFilter` Bayer-dithered textures.
- `@pinkaphant/kolmo/ecs` — `ActorSessionTrait`, `commitActorSession`, `findActorById`, `readPilotTelemetry`, 20-byte `VehicleDamageTrait` + `DamageDirty` + `dirtyVehicleDamageQuery`, `PersistentPartTrait`, `usePilotDriver`, `usePilotSession`.
- `@pinkaphant/kolmo/decals` — `DecalRingMesh` (zero-GC 64-slot / 1024-tri `MeshBVH.shapecast` + barycentric `refit`), `getOrAttachDecalRingMesh`, `KolmoDecalPool`, `createKolmoImpactDecalTexture`.
- `@pinkaphant/kolmo/shatter` — Stage 1 `applyLaminatedGlassShader` + `stampLaminatedGlassCrack`, Stage 2 `fractureGlassPaneVoronoi` + `GlassShardPool`, `shatterGeometryIntoOctants`, `splitGlbSheetToBundles`, `decimateClusterMesh`.
- `@pinkaphant/kolmo/gate` — `[1, 1, 1]` SI Asset Gate (`bakeGateAssetGlb`, `loadRawGatePreview`).
- `@pinkaphant/kolmo/vault` — Live `@khr3/assets` R2 vault client (`createAssetVault`, `loadVaultGlbBundle`, `vaultAssetUrl`).
- `@pinkaphant/kolmo/suika` — Deterministic `SuikaMergeArbiter` + convex-hull `<SuikaBody>`.
- `@pinkaphant/kolmo/cars`, `/water`, `/water/react`, `/mcp`, `/mcp-server`, `/replay`, `/radar`, `/world`, `/autorig`, `/vite`.

## Development

```bash
npm run typecheck
npm test
npm run build
npm run test:dist
```
