# `@pinkaphant/kolmo` (`0.26.5`)

**Live Hub (all 5 playable templates + FPS Vault & Wheel Lab, mobile + desktop):** https://kolmo.optimuspi.workers.dev/

`[1, 1, 1]` SI Koota ECS pilot/vehicle 3D physics game engine, frame-1 zero-GLB procedural cars & 6DOF spacecraft (`<Vehicle defaultPiloted />`), built-in `@pinkaphant/ecctrl/input` multi-touch mobile controls (`touchControls="auto"`), drag-and-drop `.glb` auto-rigger (`dropSpawn`), 1-tag `<SuikaCannon />` + `<BreakableJunk buoyant />`, 20-byte dyadic vehicle damage, BVH barycentric decals, 2-stage Voronoi glass fracture, `[Tab]` `<ToolgunStudio>` Asset Gate, live `@khr3/assets` R2 vault client, 5 `npx` game templates, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + MCP App Studio, and Khronos glTF 2.0 replay.

## Architecture: One Engine, 8 Headless `[1, 1, 1]` SI CAD Compilers

- **8 Headless `[1, 1, 1]` SI Domain Compilers** (`./cars`, `./aircraft`, `./watercraft`, `./buildings`, `./firearms`, `./blades`, `./people`, `./screens`, built on `./cad`) each author pure `[1, 1, 1]` SI `KHR_physics_rigid_bodies` `.glb` assets and synchronous `KhrAssetBundle`s in Node, CLI, WebMCP, and the browser with zero React/DOM/Rapier imports.
- **`@pinkaphant/kolmo` is the game engine** that plays all of them together under one flat PMNDRS runtime (`R3F` + `Rapier` `<Physics paused timeStep="vary">` + `@pinkaphant/ecctrl@2.0.4-beta.19` + `@khr3/core@^0.4.3` + `koota` flat SoA + `zustand` + `@preact/signals-core` -> `@react-three/uikit` 1.x).

## Idiomatic PMNDRS Frame Loop (`useRef` = C Pointer in `useFrame`)

React mounts your 3D scene graph **once**. Every frame runs imperatively inside `useFrame` with zero heap allocations and zero React `useState` updates:

1. **Refs are C pointers (`T*`):** Keep handles (`actorRef`, `vehicleRef`, `meshRef`) and scratch structs (`THREE.Vector3`, `PilotLiveTelemetry`) in `useRef`, and mutate them in-place inside `useFrame`.
2. **Physics parity (`<Physics timeStep="vary">`):** `<Game>` steps Rapier 1:1 with render frames (`world.timestep`). Apply all impulses, buoyancy, triggers, and timers in `useFrame` — never in `useEffect` or `setInterval`.
3. **Koota flat SoA + zero-alloc readers:** Query `TransformTrait`, `VelocityTrait`, `VehicleTelemetryTrait`, or call `readPilotTelemetry(world, scratch)` (`position`, `quaternion`, `linearVelocity`, `speedKmh`, `rpm`, `gear`, `throttle`, `slip`). Reset vehicles imperatively with `kolmoActions(world).resetVehicle(rapierWorld, vehEnt, pose)`.
4. **Signals & Zustand for UI:** Mutate `@preact/signals-core` signals inside `batch(...)` feeding `@react-three/uikit` `<Text>`/`<Container>` directly. Read Zustand transiently with `useStore.getState()` inside `useFrame`.
5. **Mobile controls included automatically:** `<Game touchControls="auto">` mounts `@pinkaphant/ecctrl/input` `<Joystick>` + mode-adaptive `<VirtualButton>` controls on touch devices (or `?touch=1`), writing directly into `useJoystickStore`/`useButtonStore` with zero React re-renders per frame.

## Scaffold a Game (`npx`)

```bash
npx create-kolmo@latest my-game --template longline
cd my-game
npm run dev
```

All 5 templates live in [`./templates/`](./templates/) and are playable live at https://kolmo.optimuspi.workers.dev/:
- [`road`](./templates/road) (default, alias `speedway`) — Mile High Speedway driving sandbox, C12 paddock with Rapier revolute-hinged doors, UIKit HUD, `[Tab]` `<ToolgunStudio>`, and MCP Studio.
- [`longline`](./templates/longline) (alias `lonedrive`) — Endless `+Z` desert highway chunk streamer — frame-1 driver's seat, roadside swap cars, C12 stops, procedural `<Toolgun />`.
- [`tugline`](./templates/tugline) (alias `marina`) — Gerstner ocean tugboat & 8-float tow-line arcade on `<Game>` + `<Water>`.
- [`dust`](./templates/dust) (alias `island`) — [World Studio and seeded worlds](./docs/api/world.mdx) with a ring road, bridge, editable terrain, C12 villages and a streamed mainland highway.
- [`demolition`](./templates/demolition) (alias `derby`) — `128 m` sunken bowl KHR destructible panel demolition derby with `6DOF` rocket boosters (`waterConfig: { airThrustScale: 1 }`).

Controls across driving templates: `WASD` / Arrows move or drive · `[E]` / `[F]` board or exit vehicles · `Space` jump / brake · `V` toggle FPS/TPS camera · `L` headlights · `Tab` `<ToolgunStudio>`.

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
      <BreakableJunk position={[0, 1.4, 22]} seed={7} buoyant />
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

- `@pinkaphant/kolmo` — `<Game>`, `<TouchControls>`, `<Actor>`, `<Vehicle defaultPiloted />`, `<Prop>`, `<BreakableJunk buoyant />`, `<Firearm>`, `<DiegeticScreen>`, `<SuikaCannon>`, `<SuikaBody>`, `useKolmogorovCarBundle`, `useKolmogorovRecipeBundle`, `useKolmogorovSpacecraftBundle`, `useClonedKhrBundle`, `useStrictModeDispose`, `usePlay`, `usePlayBuoyancy`, `compileKolmogorovCarBundle`, `compileKolmogorovRecipeBundle`, `compileKolmogorovSpacecraftBundle`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>`, `<Hud actorId />`, `<Radar>`, `ECCTRL_EXCLUDE_RAY_USERDATA`, `shatterGeometryIntoOctants`, `cloneDeformableVehicleGeometries`, `deformVehicleSceneAndRefitDecals`, `flushDirtyVehicleDamage`.
- `@pinkaphant/kolmo/ecs` (`./ecs` + pure headless `./ecs/headless`) — `ActorSessionTrait`, `commitActorSession`, `findActorById`, `readPilotTelemetry` (pose + velocity + telemetry), `kolmoActions` (`boardVehicle`, `exitVehicle`, `flipVehicleUpright`, `resetVehicle`, `toggleAssemblyJoints`), 20-byte `VehicleDamageTrait` + `DamageDirty` + `dirtyVehicleDamageQuery`, `PersistentPartTrait`, `syncPostStepWorldKinematics`, `syncPostStepRigPose`, `usePilotDriver`, `usePilotSession`.
- `@pinkaphant/kolmo/cars`, `/aircraft`, `/watercraft`, `/buildings`, `/firearms`, `/blades`, `/people`, `/screens`, `/cad` — 8 headless `[1, 1, 1]` SI `KHR_physics_rigid_bodies` domain compilers (`compileKolmogorovCarBundle`, `compileAircraftBundle`, `compileVesselBundle`, `compileBuildingBundle`, `compileArmoryWeaponBundle`, `compileMeleeBundle`, `compilePersonBundle`, `fitWardrobeToPersonBundle`, `autoRigCharacterBundle`, `compileScreenBundle`, `stampScreenApertureSocket`).
- `@pinkaphant/kolmo/decals` — `DecalRingMesh`, `getOrAttachDecalRingMesh`, `KolmoDecalPool`, `createKolmoImpactDecalTexture`.
- `@pinkaphant/kolmo/shatter` — `applyLaminatedGlassShader`, `stampLaminatedGlassCrack`, `fractureGlassPaneVoronoi`, `GlassShardPool`, `shatterGeometryIntoOctants`, `splitGlbSheetToBundles`, `decimateClusterMesh`.
- `@pinkaphant/kolmo/gate` — `[1, 1, 1]` SI Asset Gate (`bakeGateAssetGlb` with static character auto-rigging, `loadRawGatePreview`).
- `@pinkaphant/kolmo/vault` — Live Cloudflare R2 vault client (`createAssetVault`, `loadVaultGlbBundle`, `loadVaultManifestGlbBundle`, `vaultAssetUrl`).
- `@pinkaphant/kolmo/suika` — `<SuikaCannon>`, `<SuikaBody>`, `SuikaMergeArbiter`, `DEFAULT_SUIKA_TIERS`, `buildSuikaPolyhedronData`.
- `@pinkaphant/kolmo/net`, `/net/server`, `/water`, `/water/react`, `/mcp`, `/mcp-server`, `/replay`, `/remix`, `/authoring`, `/radar`, `/world`, `/vite`.

## Development & Single-Repo Publishing

```bash
npm run typecheck
npm test
npm run build
npm run test:dist
npm run site:build    # builds https://kolmo.optimuspi.workers.dev/
npm run release:dry   # dry-run @pinkaphant/kolmo + @pinkaphant/create-kolmo + create-kolmo
npm run release:all   # publish all 3 packages from pinkAphant/Kolmo
```
