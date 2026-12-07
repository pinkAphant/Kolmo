# Kolmo — Agent Quickstart (`@pinkaphant/kolmo` `0.24.2`)

## Core Invariants
- **`[1, 1, 1]` SI Metres (`+Y` up, `+Z` forward):** Pass real `.glb` URLs or `KhrAssetBundle`s (`@khr3/core@^0.3.2`) to `<Actor>`, `<Vehicle>`, `<Prop>`, and `<Toolgun>`. Normalize raw `.glb`s via `[Tab]` `<ToolgunStudio>` (`@pinkaphant/kolmo/gate`) or load from R2 (`@pinkaphant/kolmo/vault`).
- **Frame Loop (`<Physics timeStep="vary">`):** Step all Rapier velocity/impulse/buoyancy/damage-flush work inside `useFrame` reading `world.timestep`, drive HUD state with `@preact/signals-core` `batch(...)`, project decals with `DecalRingMesh`, and render crisp clear-air skies.
- **20-Byte Damage & Decals:** Mutate only `VehicleDamageTrait` (`w0..w4`) + `DamageDirty` inside Rapier `onContactForce`; isolate per-instance vehicle buffers with `cloneDeformableVehicleGeometries(bundle)` and flush `dirtyVehicleDamageQuery` in `useFrame` via `flushDirtyVehicleDamage(world)` (`deformVehicleSceneAndRefitDecals` across `VehicleDeformTarget`s + `boundsTree.refit()` + `DecalRingMesh.refit(mesh)`).

## 20-Line Playable Starter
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

## Verification Commands
```bash
npm run typecheck   # tsc --noEmit
npm test            # node --import tsx --test "test/**/*.test.ts"
npm run build       # vite build + tsc -p tsconfig.build.json
npm run test:dist   # build + verify all package.json exports under Node
node bin/kolmo.mjs --help
```
