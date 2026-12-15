# Tugline (Marina) — Agent Quickstart (`@pinkaphant/kolmo@^0.26.6`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Frame priority parity with `<Game>`:** Pre-step helm and arena boundary impulses run in `useFrame(..., -1)` (`Referee.tsx`) using hoisted scratch `Vec3` structs (zero per-step allocations). Post-step crate hauls, radar sync, and chase camera updates register on `usePlay().afterCameraRef.current` so they execute strictly after `<Game>`'s `KolmoPostPhysicsStage` (`step(dt)`) and before `gl.render`.
- **Native Rapier buoyancy & colliders:** Float hulls, tow-line floats, and cargo crates using `@pinkaphant/kolmo/water/react` `useBuoyancy` + `usePhysicsClock` with Rapier collider `density` and `<Water />` from `@pinkaphant/kolmo`.
- **Scoped CSS & hub embedding:** Keep all template styles scoped under `.tugline-root` (never mutate global `html, body, #root`) and guard `window` keyboard listeners on `document.documentElement.dataset.kolmoMenuOpen === "true"`.
- **Controls:** `WASD` / Arrows helm & throttle · `1`–`3` sea state · `Space` pause · `R` restart.

## Installed Packages
`@pinkaphant/kolmo` (including `/water` and `/water/react`), `@khr3/core`, `@pinkaphant/ecctrl`, `koota`, `three` (no `@khr3/roads` or `@khr3/c12` dependency).

## Starter Pattern (`src/App.tsx`)
```tsx
import { useRef } from "react";
import { Game, Water } from "@pinkaphant/kolmo";
import { useBuoyancy, usePhysicsClock } from "@pinkaphant/kolmo/water/react";
import { createWaveSurface, WaveField } from "@pinkaphant/kolmo/water";
import { CuboidCollider, RigidBody, type RapierRigidBody } from "@react-three/rapier";

const field = new WaveField({ level: 0, waves: [{ wavelength: 22, amplitude: 0.35, heading: 0, steepness: 0.5, phase: 0 }] });
const surface = createWaveSurface(field);

function BuoyantHull() {
  const clock = usePhysicsClock();
  const bodyRef = useRef<RapierRigidBody>(null);
  useBuoyancy(bodyRef, { surface, clock, cells: { slices: 4 } });
  return (
    <>
      <Water field={field} surface={surface} clock={clock} size={[320, 320]} segments={128} />
      <RigidBody ref={bodyRef} colliders={false} position={[0, 0.5, 0]} canSleep={false}>
        <CuboidCollider args={[1.0, 0.45, 2.2]} density={500} />
      </RigidBody>
    </>
  );
}

export default function App() {
  return (
    <Game skybox="day" cameraRig={false} dropSpawn={false} touchControls={false}>
      <BuoyantHull />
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
