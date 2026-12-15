# Kolmo Longline — Agent Quickstart (`@pinkaphant/kolmo@^0.26.5`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Mount once in React, simulate in `useFrame`:** Treat `useRef` handles (`actorRef`, `vehicleRef`, `hudRef`, scratch `PilotLiveTelemetry`) like C pointers dereferenced inside `useFrame` with zero heap allocations and zero `useState` calls per frame. Never run physics, movement, or timers inside `useEffect` / `setInterval`.
- **Precompile & dispose bundles outside render:** Precompile swap vehicles in `useMemo` and release them with `useStrictModeDispose` (`disposeKhrBundle(..., { disposeTemplate: true })`). Compute exact wheel contact offsets with `computeBundleLowestTireY(bundle)`.
- **`<Physics timeStep="vary">` parity:** `<Game>` steps Rapier 1:1 with render frames (`world.timestep`). Use `kolmoActions(world).resetVehicle(rapierWorld, vehEnt, pose)` for `[R]` highway recovery without remounting React.
- **Controls:** `WASD` / Arrows drive · `[E]` / `[F]` board or exit vehicles · `[R]` recover to highway (`disabledKeys={{ flip: true }}`) · `[Tab]` `<ToolgunStudio>`.

## Installed Packages
`@pinkaphant/kolmo`, `@khr3/core`, `@khr3/c12`, `@khr3/roads`, `@pinkaphant/ecctrl`, `koota`, `three`.

## Commands (Inside This Project)
```bash
npm run dev          # Vite dev server
npm run typecheck    # tsc --noEmit
npm run build        # tsc --noEmit && vite build
```
