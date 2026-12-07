# Kolmo Game — Agent Quickstart (`@pinkaphant/kolmo@^0.25.1`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Mount once in React, simulate in `useFrame`:** Treat `useRef` handles (`actorRef`, `vehicleRef`, `meshRef`, scratch `THREE.Vector3`/`PilotLiveTelemetry`) like C pointers dereferenced inside `useFrame` with zero heap allocations and zero `useState` calls per frame. Never run physics, movement, or timers inside `useEffect` / `setInterval`.
- **`<Physics timeStep="vary">` parity:** `<Game>` mounts Rapier with `timeStep="vary"` automatically so `useFrame` impulses match `world.timestep` 1:1.
- **Zero-GLB Frame-1 Play + Mobile Controls Built In:** Use `useKolmogorovCarBundle(0xbfa4d5ac)` or `useKolmogorovSpacecraftBundle(0x59ace01)` with `<Vehicle defaultPiloted />` so frame 1 is playable immediately. `<Game>` automatically mounts `@pinkaphant/ecctrl/input` mobile touch controls on touch devices (or `?touch=1`) and drag-and-drop `.glb` auto-rigging (`[O]` / `[Tab]`).
- **Imperative Gameplay API (all from `@pinkaphant/kolmo` root):**
  - Read live pose/velocity/RPM/slip in `useFrame`: `readPilotTelemetry(world, scratch)` (`position`, `quaternion`, `linearVelocity`, `speedKmh`, `rpm`, `gear`, `throttle`, `slip`).
  - Instant respawn/teleport without remounting React: `kolmoActions(world).resetVehicle(rapierWorld, vehEnt, { position, rotation })`.
  - Register custom ramp/wall meshes with TPS camera collision: `usePlay().registerCameraCollider(mesh)`.
  - Buoyant destructibles: `<BreakableJunk buoyant />`, `<SuikaCannon />`, `<Toolgun />`, `ECCTRL_EXCLUDE_RAY_USERDATA`.
  - Signal HUDs: mutate `@preact/signals-core` `signal(...)` inside `batch(...)` feeding `@react-three/uikit` 1.x or DOM refs via `effect()`.
  - Disable a built-in driver key when your game owns it: `<Game disabledKeys={{ flip: true }} />`.

## Starter Pattern (`src/App.tsx`)
```tsx
import { Actor, BreakableJunk, Game, Hud, SuikaCannon, Terrain, Vehicle, Water, useKolmogorovCarBundle } from "@pinkaphant/kolmo";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield } from "@khr3/roads";

const road = roadFromPoints([[0, 0, -40], [0, 0, 40]], 5, 2);
const land = makeTerrain(42, road, { amplitude: 8, noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 }, maxSlope: 0.52, minShoulder: 4, verge: 3 });
const heights = sampleRapierHeightfield(land, [-288, 0, -288], 576, 160);

export default function App() {
  const car = useKolmogorovCarBundle(0xbfa4d5ac);
  return (
    <Game skybox="day">
      <Terrain heights={heights} segments={160} size={[576, 576]} />
      <Water level={-1.5} />
      <Vehicle id="car-1" bundle={car} defaultPiloted buoyant position={[0, 1, 0]} />
      <Actor position={[3.2, 2.0, 0]} view="tps" />
      <BreakableJunk position={[0, 1.4, 22]} seed={7} buoyant />
      <SuikaCannon muzzleSpeed={28} />
      <Hud actorId="pilot" />
    </Game>
  );
}
```

## Commands (Inside This Project)
```bash
npm run dev          # Vite dev server
npx tsc --noEmit     # TypeScript check
npm run build        # tsc --noEmit && vite build
```
