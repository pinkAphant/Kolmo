# Kolmo — Agent Quickstart (`@pinkaphant/kolmo` `0.25.0`)

## Core Invariants
- **Frame-1 Zero-GLB Play + Drag-and-Drop `.glb` Second:** Compile starter cars via `compileKolmogorovCarBundle(0xbfa4d5ac)` or 6DOF spacecraft via `compileKolmogorovSpacecraftBundle(0x59ace01)` with `<Vehicle defaultPiloted />` so frame 1 lands directly in play without hunting for `.glb` files. `<Game>` enables `dropSpawn={true}` by default so dropping any `.glb` (or `[Tab]` `<ToolgunStudio>` / `@pinkaphant/kolmo/gate` `bakeGateAssetGlb`) normalizes `[1, 1, 1]` SI scale (`+Y` up, `+Z` forward) and spawns it alongside the starter car.
- **Frame Loop (`<Physics timeStep="vary">`):** Step all Rapier velocity/impulse/buoyancy/damage-flush work inside `useFrame` reading `world.timestep`, drive HUD state with `@preact/signals-core` `batch(...)`, project decals with `DecalRingMesh`, and render crisp clear-air skies (never call React `setState` inside `useFrame`).
- **20-Byte Damage & Decals:** Mutate only `VehicleDamageTrait` (`w0..w4`) + `DamageDirty` inside Rapier `onContactForce`; isolate per-instance vehicle buffers with `cloneDeformableVehicleGeometries(bundle)` and flush `dirtyVehicleDamageQuery` in `useFrame` via `flushDirtyVehicleDamage(world)`.

## 20-Line Playable Starter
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
  amplitude: 8, noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 },
  maxSlope: 0.52, minShoulder: 4, verge: 3,
});
const heights = sampleRapierHeightfield(land, [-288, 0, -288], 576, 160);
const car = compileKolmogorovCarBundle(0xbfa4d5ac);

export default function App() {
  return (
    <Game skybox="day">
      <Terrain heights={heights} segments={160} size={[576, 576]} />
      <Water level={-1.5} />
      <Vehicle id="car-1" bundle={car} defaultPiloted position={[0, 1, 0]} />
      <Actor position={[3.2, ACTOR_GROUND_CLEARANCE + 1, 0]} view="tps" />
      <BreakableJunk position={[0, 1.4, 22]} seed={7} />
      <Toolgun />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## Verification Commands
```bash
npm run typecheck   # tsc --noEmit
npm test            # node --import tsx --test "test/**/*.test.ts"
npm run build       # vite build + tsc -p tsconfig.build.json
npm run test:dist   # build + verify all package.json exports under Node
npm run release:dry # dry-run single-repo publish of @pinkaphant/kolmo + @pinkaphant/create-kolmo + create-kolmo
```
