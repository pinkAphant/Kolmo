# `@pinkaphant/kolmo` (`0.25.0`)

`[1, 1, 1]` SI Koota ECS pilot/vehicle 3D physics game engine, frame-1 zero-GLB procedural cars & 6DOF spacecraft (`<Vehicle defaultPiloted />`), drag-and-drop `.glb` auto-rigger (`dropSpawn`), 10-identical-cars frozen-mesh Ecctrl curve race, 1-tag `<SuikaCannon />` + `<BreakableJunk />`, 20-byte dyadic vehicle damage, BVH barycentric decals, 2-stage Voronoi glass fracture, `[Tab]` `<ToolgunStudio>` Asset Gate, live `@khr3/assets` R2 vault client, 6 `npx` game templates, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + MCP App Studio, and Khronos glTF 2.0 replay.

## Scaffold a Game (`npx`)

```bash
npx create-kolmo@latest my-game --template longline
cd my-game
npm run dev
```

Templates (`--list` to print; all 3 packages `@pinkaphant/kolmo`, `@pinkaphant/create-kolmo`, and `create-kolmo` publish directly from `pinkAphant/Kolmo`):
- `road` (default) — Mile High Speedway driving sandbox, `@khr3/assets` R2 vault, BoxCar 3D Evolution, C12 paddock with Rapier revolute-hinged doors, UIKit HUD, `[Tab]` `<ToolgunStudio>`, and MCP Studio.
- `longline` — Endless `+Z` desert highway chunk streamer (`--template lonedrive` alias supported) — lands directly in the driver's seat on frame 1 with zero network `.glb` wait, plus roadside vault swap stops and drag-and-drop `.glb` auto-rigging.
- `tugline` — Gerstner ocean tugboat & 8-float tow-line arcade built on `<Game>` + `<Water>`.
- `dust` — Coastal island, buoyant scrap car, and C12 coastal outpost.
- `demolition` — `128 m` sunken bowl KHR destructible panel demolition derby with `6DOF` rocket boosters (`waterConfig: { airThrustScale: 1 }`).
- `evolution` — **10-Identical-Cars Frozen-Mesh Ecctrl Curve Race** (`KEEP WINNING TUNE`) + 8-car `uint32` BoxCar 3D KHR Evolution climb/mogul gauntlet + `.glb` exporter.

## Quickstart (`src/App.tsx`)

```tsx
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  BreakableJunk,
  Game,
  Hud,
  Terrain,
  Toolgun,
  Vehicle,
  Water,
  compileKolmogorovCarBundle,
} from "@pinkaphant/kolmo";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield } from "@khr3/roads";

const road = roadFromPoints([[0, 0, -40], [0, 0, 40]], 5, 2);
const land = makeTerrain(42, road, {
  amplitude: 8,
  noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 },
  maxSlope: 0.52,
  minShoulder: 4,
  verge: 3,
});
const heights = sampleRapierHeightfield(land, [-288, 0, -288], 576, 160);
const starterCar = compileKolmogorovCarBundle(0xbfa4d5ac);

export default function App() {
  return (
    <Game skybox="day">
      <Terrain heights={heights} segments={160} size={[576, 576]} />
      <Water level={-1.5} />
      <Vehicle id="car-1" bundle={starterCar} defaultPiloted position={[0, 1, 0]} />
      <Actor position={[3.2, ACTOR_GROUND_CLEARANCE + 1, 0]} view="tps" />
      <BreakableJunk position={[0, 1.4, 22]} seed={7} />
      <Toolgun />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## Space 6DOF + Suika Orbs + Shatter Starter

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

export function SpaceSuikaGame() {
  return (
    <Game skybox="space" gravity={[0, 0, 0]}>
      <Vehicle id="starfighter" label="Starfighter" bundle={ship} defaultPiloted position={[0, 0, 0]} />
      <Actor position={[3, 0, 0]} view="tps" />
      <SuikaCannon muzzleSpeed={28} />
      <BreakableJunk position={[0, 0, 18]} radiusM={1.6} seed={1} />
      <BreakableJunk position={[-5, 2, 26]} radiusM={1.9} seed={2} />
      <BreakableJunk position={[6, -2, 32]} radiusM={2.1} seed={3} />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## Modules

- `@pinkaphant/kolmo` — `<Game>`, `<Actor>`, `<Vehicle defaultPiloted />`, `<Prop>`, `<BreakableJunk>`, `<SuikaCannon>`, `<SuikaBody>`, `compileKolmogorovCarBundle`, `compileKolmogorovSpacecraftBundle`, `TEN_IDENTICAL_TUNE_BYTES`, `mutateTuneLineupAroundWinner`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>`, `<Hud actorId />`, `<Radar>`, `cloneDeformableVehicleGeometries`, `deformVehicleSceneAndRefitDecals`, `flushDirtyVehicleDamage`.
- `@pinkaphant/kolmo/ecs` — `ActorSessionTrait`, `commitActorSession`, `findActorById`, `readPilotTelemetry`, `kolmoActions` (`boardVehicle`, `exitVehicle`, `flipVehicleUpright`, `toggleAssemblyJoints`), 20-byte `VehicleDamageTrait` + `DamageDirty` + `dirtyVehicleDamageQuery`, `PersistentPartTrait`, `usePilotDriver`, `usePilotSession`.
- `@pinkaphant/kolmo/decals` — `DecalRingMesh` (zero-GC 64-slot / 1024-tri `MeshBVH.shapecast` + barycentric `refit`), `getOrAttachDecalRingMesh`, `KolmoDecalPool`, `createKolmoImpactDecalTexture`.
- `@pinkaphant/kolmo/shatter` — Stage 1 `applyLaminatedGlassShader` + `stampLaminatedGlassCrack`, Stage 2 `fractureGlassPaneVoronoi` + `GlassShardPool`, `shatterGeometryIntoOctants`, `splitGlbSheetToBundles`, `decimateClusterMesh`.
- `@pinkaphant/kolmo/gate` — `[1, 1, 1]` SI Asset Gate (`bakeGateAssetGlb`, `loadRawGatePreview`).
- `@pinkaphant/kolmo/vault` — Live `@khr3/assets` R2 vault client (`createAssetVault`, `loadVaultGlbBundle`, `vaultAssetUrl`).
- `@pinkaphant/kolmo/suika` — `<SuikaCannon>`, `<SuikaBody>`, deterministic `SuikaMergeArbiter`, `DEFAULT_SUIKA_TIERS`, `buildSuikaPolyhedronData`.
- `@pinkaphant/kolmo/cars`, `/water`, `/water/react`, `/mcp`, `/mcp-server`, `/replay`, `/radar`, `/world`, `/autorig`, `/vite`.

## Development & Single-Repo Publishing

```bash
npm run typecheck
npm test
npm run build
npm run test:dist
npm run release:dry   # dry-run @pinkaphant/kolmo + @pinkaphant/create-kolmo + create-kolmo
npm run release:all   # publish all 3 packages from pinkAphant/Kolmo
```
