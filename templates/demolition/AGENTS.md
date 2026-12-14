# Kolmo Demolition Derby — Agent Quickstart (`@pinkaphant/kolmo@^0.26.4`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Mount once in React, simulate in `useFrame`:** Mutate `sim.kinematics[i]` and scratch `THREE.Vector3`/`Quaternion` objects in-place inside `useFrame` with zero per-frame allocations and zero `useState` calls. Always read Koota via `useWorld()` rather than a hardcoded singleton.
- **`<Physics timeStep="vary">` parity & native Rapier colliders:** `<Game>` mounts Rapier with `timeStep="vary"` so delta-V impact detection and `applyImpactImpulse` panel shearing scale 1:1 with `world.timestep`.
- **StrictMode-safe procedural lineups:** Compile seeded bouts with `compileKolmogorovCarBundle(gene, { armorScale: 0.62 })` inside `useMemo` and dispose stale bouts with `useStrictModeDispose` (`disposeKhrBundle(..., { disposeTemplate: true })`).
- **Controls:** `WASD` / Arrows drive · `Shift` `6DOF` boosters · `[E]` / `[F]` board or exit · `[R]` flip upright (or new bout on foot) · `[B]` / `Shift+R` new bout · `[Tab]` `<ToolgunStudio>`.

## Installed Packages
`@pinkaphant/kolmo`, `@khr3/core`, `@pinkaphant/ecctrl`, `koota`, `three` (terrain is generated analytically via `sampleRapierHeightfieldFromFn` from `@pinkaphant/kolmo`; no `@khr3/roads` dependency).

## Starter Pattern (`src/App.tsx`)
```tsx
import { useMemo } from "react";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  Game,
  Hud,
  Terrain,
  Vehicle,
  sampleRapierHeightfieldFromFn,
  useKolmogorovCarBundle,
} from "@pinkaphant/kolmo";

const heights = sampleRapierHeightfieldFromFn(
  (x, z) => -1.5 + 0.002 * (x * x + z * z),
  -64,
  -64,
  128,
  128,
  64,
);

export default function App() {
  const brawler = useKolmogorovCarBundle(0x80a4d5ac, { armorScale: 0.62 });
  const actorPos = useMemo<[number, number, number]>(() => [-3, ACTOR_GROUND_CLEARANCE, 0], []);
  return (
    <Game skybox="dusk">
      <Terrain heights={heights} segments={64} size={[128, 128]} color="#54473b" />
      <Vehicle id="brawler" bundle={brawler} defaultPiloted position={[0, 1, 0]} />
      <Actor position={actorPos} view="tps" />
      <Hud />
    </Game>
  );
}
```

## Commands (Inside This Project)
```bash
npm run dev          # Vite dev server
npm run typecheck    # tsc --noEmit
npm run build        # tsc --noEmit && vite build
```
