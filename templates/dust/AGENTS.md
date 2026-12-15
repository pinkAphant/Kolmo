# Dust (Coastal Island) — Agent Quickstart (`@pinkaphant/kolmo@^0.26.5`)

## 2027 Idiomatic PMNDRS Rules (`useRef` = C Pointer in `useFrame`)
- **Mount once in React, simulate in `useFrame`:** Treat `useRef` handles (`actorRef`, scratch `PilotLiveTelemetry`) like C pointers dereferenced inside `useFrame` with zero heap allocations and zero `useState` calls per frame. Never run physics, movement, or timers inside `useEffect` / `setInterval`.
- **Scoped signals & buoyant physics:** Scope `@preact/signals-core` `signal(...)` instances per mount inside `useMemo` so remounts start clean. Pass `buoyant` on `<Vehicle buoyant />` and `<BreakableJunk buoyant />` to couple directly with `<Water />`.
- **Imperative Gameplay API:** Read live pose/velocity via `readPilotTelemetry(world, scratch)` and recover vehicles via `kolmoActions(world).resetVehicle(rapierWorld, vehEnt, carPose)` (`[R]` with `disabledKeys={{ flip: true }}`).
- **Controls:** `WASD` / Arrows move or drive · `[E]` / `[F]` board or exit vehicle · `[R]` reset to bridge junction · `[Tab]` `<ToolgunStudio>`.

Use `compileSeededWorld` from `@pinkaphant/kolmo/world` and `<SeededLandscape>` for generation. Share the same edit store between the landscape, Game and Toolgun.

## Installed Packages
`@pinkaphant/kolmo`, `@khr3/core`, `@khr3/c12`, `@khr3/roads`, `@pinkaphant/ecctrl`, `@preact/signals-core`, `koota`, `three`.

## Commands (Inside This Project)
```bash
npm run dev          # Vite dev server
npm run typecheck    # tsc --noEmit
npm run build        # tsc --noEmit && vite build
```
