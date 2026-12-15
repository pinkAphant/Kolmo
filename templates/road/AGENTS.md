# Kolmo Road — Agent Quickstart (`@pinkaphant/kolmo@^0.26.6`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Mount once in React, simulate in `useFrame`:** Treat `useRef` handles (`actorRef`, `vehicleRef`, `meshRef`, scratch `THREE.Vector3`/`PilotLiveTelemetry`) like C pointers dereferenced inside `useFrame` with zero heap allocations and zero `useState` calls per frame. Never run physics, movement, or timers inside `useEffect` / `setInterval`.
- **`<Physics timeStep="vary">` parity:** `<Game>` mounts Rapier with `timeStep="vary"` automatically so `useFrame` impulses match `world.timestep` 1:1.
- **Zero-GLB Frame-1 Play + Mobile Controls Built In:** Use `useKolmogorovRecipeBundle("group-b-rally")` or `useKolmogorovCarBundle(0xbfa4d5ac)` with `<Vehicle defaultPiloted />` (`[E]` / `[F]` boards/exits). `<Game>` automatically mounts `@pinkaphant/ecctrl/input` mobile touch controls on touch devices (`?touch=1`) and drag-and-drop `.glb` auto-rigging (`[O]` / `[Tab]`).
- **Imperative Gameplay API (all from `@pinkaphant/kolmo` root):**
  - Read live pose/velocity/RPM/slip in `useFrame`: `readPilotTelemetry(world, scratch)`.
  - Instant respawn/teleport without remounting React: `kolmoActions(world).resetVehicle(rapierWorld, vehEnt, pose)`.
  - Signal HUDs: scope `@preact/signals-core` `signal(...)` per mount and mutate inside `batch(...)`.
  - Disable a built-in driver key when your game owns it: `<Game disabledKeys={{ flip: true }} />`.

## Installed Packages
`@pinkaphant/kolmo`, `@khr3/core`, `@khr3/c12`, `@khr3/roads`, `@pinkaphant/ecctrl`, `@preact/signals-core`, `@react-three/uikit`, `koota`, `three`.

## Commands (Inside This Project)
```bash
npm run dev          # Vite dev server
npm run typecheck    # tsc --noEmit
npm run build        # tsc --noEmit && vite build
```
