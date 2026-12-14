---
name: kolmo
description: Build 3D driving, walking, space 6DOF, ocean, Suika, decal, shatter, person/wardrobe, diegetic screen, and Toolgun sandbox games with @pinkaphant/kolmo@^0.26.4, @khr3/core@^0.4.3, @pinkaphant/ecctrl@2.0.4-beta.19, and three@^0.184.0.
---

# `@pinkaphant/kolmo` Skill (`0.26.4`)

## 2027 PMNDRS Frame-Loop Contract (`useRef` = C Pointer in `useFrame`)
1. **React mounts the scene graph once. `useFrame` runs the simulation.**
   - Treat `useRef` (`actorRef`, `vehicleRef`, `meshRef`, scratch `THREE.Vector3`/`Quaternion`, telemetry buffers) like raw C pointers (`T*`) dereferenced in `useFrame` with **zero heap allocations and zero React `useState` updates per frame**.
   - Never run physics, movement, lap timers, or collision polling inside `useEffect` / `setInterval` / `useState`.
   - Always run Rapier with `<Physics timeStep="vary">` (provided automatically by `<Game>` / `<PhysicsWorld>`): every `useFrame` tick matches one Rapier step (`world.timestep`) at 60/120 Hz and slow-mo.
   - Read live pose/velocity/RPM/slip in `useFrame` via zero-alloc `readPilotTelemetry(world, scratch)` or Koota flat SoA queries (`world.query(vehicleSimQuery)` -> `TransformTrait`, `VelocityTrait`, `VehicleTelemetryTrait`).
   - Mutate `@preact/signals-core` `signal(...)` inside `batch(...)` for `@react-three/uikit` 1.x HUDs (or mutate DOM refs directly via `effect()`). Use Zustand `.getState()` / `.subscribe(...)` for discrete game-mode transitions.
   - Use `kolmoActions(world).resetVehicle(rapierWorld, vehicleEntity, { position, rotation })` for instant teleports/restarts instead of remounting React components.
2. **Zero-GLB Frame-1 Play First, Drag-and-Drop `.glb` Second:**
   - Use `useKolmogorovCarBundle(0xbfa4d5ac)`, `useKolmogorovRecipeBundle("group-b-rally")`, or `useKolmogorovSpacecraftBundle(0x59ace01)` (StrictMode-safe React hooks) — or `compileKolmogorovCarBundle` / `compileKolmogorovRecipeBundle` / `compileKolmogorovSpacecraftBundle` at module scope — so frame 1 is immediately playable with `defaultPiloted` (`[E]` or `[F]` boards/exits to foot).
   - `<Game>` enables `dropSpawn={true}` and `touchControls="auto"` by default: desktop players drag-and-drop any `.glb` (or press `[O]` / `[Tab]` `<ToolgunStudio>`); mobile/touch devices automatically get `@pinkaphant/ecctrl/input` multi-touch `<Joystick>` + mode-adaptive `<VirtualButton>` controls (`?touch=1` forces them on desktop).
   - Keep `[1, 1, 1]` SI metres (`+Y` up, `+Z` forward, `+X` port/left) and `userData={ECCTRL_EXCLUDE_RAY_USERDATA}` on debris/actors.

## Exact Component & Hook API (`@pinkaphant/kolmo`)
- `<Game skybox="day" | "dusk" | "night" | "space" world={kolmoWorld} gravity={[0,-9.81,0]} timeScale paused cameraRig={true} dropSpawn={true} webMcp={true} touchControls="auto" | boolean disabledKeys />`
- `<Actor position view="fps" | "tps" src modelUrl bundle />` — Stature-measured `Ecctrl` capsule (`ACTOR_RADIUS = 0.30`, `ACTOR_FLOAT_HEIGHT = 0.15`, `ACTOR_GROUND_CLEARANCE = 0.95`); `[E]` / `[F]` boards vehicles or actuates nearby jointed `<Prop>`s.
- `<Vehicle id src bundle defaultPiloted={false} position rotation quaternion label buoyant headlights vehicleRef jointsRef />`
- `<Prop src bundle position rotation quaternion fixed={false} buoyant={false} id />`
- `<BreakableJunk position rotation linearVelocity radiusM={1.05} massKg color seed src bundle breakSpeed={5.5} burstSpeed={3.4} fixed={false} buoyant={false} onBreak />` — Geological boulder / destructible prop using native Rapier collider `density` (`1450 kg/m³` solid rock, `520 kg/m³` buoyant) that fractures into 8 volumetric convex-hull octants (`shatterGeometryIntoOctants`); `buoyant` floats both intact boulder and fractured shards in `<Water>`.
- `<SuikaCannon tiers={DEFAULT_SUIKA_TIERS} muzzleSpeed={26} maxBodies={48} maxSpawnTier={2} fireKey="KeyF" clickToFire={true} onMerge />` — Fires on click, `fireKey`, or mobile `Fire` virtual button.
- `<Firearm src bundle />` — Articulated `[1, 1, 1]` SI sidearm (`compileArmoryWeaponBundle("pistol")`) mounted on `Socket_Hand_R` (`[1]` Toolgun, `[2]` Firearm, `[0]` Holster).
- `<DiegeticScreen bundle socketName="Socket_Screen" pixelDensity={256} />` — Anchors `@react-three/uikit` 1.x `<Container>` onto `Socket_Screen` (`screenSizeM: [widthM, heightM]`, `+0.0015 m` `+Z` offset) driven by `@preact/signals-core` signals.
- `<Toolgun />` — Modes: `"spawn" | "c12" | "suika" | "shatter" | "decal" | "inspect"`. Defaults to `usePlay().actorRef` and procedural `[1,1,1]` SI emitter bundle with diegetic `Socket_Screen` deck readout.
- `<Terrain heights segments size position={[0,0,0]} color="#3f4d38" />`
- `<Settlement batches hingedDoors={true} />`
- `<Water level={0} size={[576,576]} segments={96} seed={1} waveCount={6} wavelength={24} amplitude={0.42} steepness={0.75} foam={1.0} field surface clock followPosition />`
- `<Hud world={kolmoWorld} actorId />` — Inside `<Game>` renders signal-driven `@react-three/uikit` HUD; outside `<Game>` renders DOM signal fallback. `<Radar spec />` mounts outside `<Game>`.
- **8 Headless `[1, 1, 1]` SI Domain Compilers:** `./cars`, `./aircraft`, `./watercraft`, `./buildings`, `./firearms`, `./blades`, `./people` (`compilePersonBundle`, `fitWardrobeToPersonBundle`, `autoRigCharacterBundle`, `exportPersonKhrGlb`), `./screens` (`compileScreenBundle`, `exportScreenKhrGlb`, `stampScreenApertureSocket`).
- **Hooks & Helpers (all exported from `@pinkaphant/kolmo` root):** `useKolmogorovCarBundle`, `useKolmogorovRecipeBundle`, `useKolmogorovSpacecraftBundle`, `useClonedKhrBundle`, `useStrictModeDispose`, `usePlay` (`registerCameraCollider`), `usePlayBuoyancy`, `useWorld`, `readPilotTelemetry` (includes `position`, `quaternion`, `linearVelocity`, `speedKmh`, `rpm`, `gear`, `throttle`, `slip`), `kolmoActions(world)` (`boardVehicle`, `exitVehicle`, `flipVehicleUpright`, `resetVehicle`, `toggleAssemblyJoints`), `ECCTRL_EXCLUDE_RAY_USERDATA`, `shatterGeometryIntoOctants`, `TouchControls`.

## Idiomatic `useRef` + `useFrame` Game Loop Pattern
```tsx
import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { batch, signal } from "@preact/signals-core";
import { kolmoActions, readPilotTelemetry, useWorld, type PilotLiveTelemetry } from "@pinkaphant/kolmo";

export const speedSignal = signal("0.0");

export function RaceReferee() {
  const world = useWorld();
  const { world: rapierWorld } = useRapier();
  const scratch = useRef<PilotLiveTelemetry>({
    mode: "foot", vehicleLabel: "", speedKmh: 0, rpm: 0, gear: 1, throttle: 0, slip: 0,
    position: [0, 0, 0], quaternion: [0, 0, 0, 1], linearVelocity: [0, 0, 0],
  });

  useFrame(() => {
    const t = readPilotTelemetry(world, scratch.current);
    const next = t.speedKmh.toFixed(1);
    if (speedSignal.value !== next) batch(() => { speedSignal.value = next; });
    if (t.position[1] < -20) {
      const veh = world.queryFirst(/* VehicleTrait */);
      if (veh) kolmoActions(world).resetVehicle(rapierWorld, veh, { position: [0, 2, 0] });
    }
  });
  return null;
}
```

## CLI & Live Hub
- Live playable templates & Wheel Lab: `https://kolmo.optimuspi.workers.dev/`
- Scaffold: `npx create-kolmo@latest my-game --template longline` (`road | tugline | longline | dust | demolition`; aliases `speedway`, `marina`, `lonedrive`, `island`, `derby`)
