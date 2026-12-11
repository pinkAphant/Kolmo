# Kolmo — Repo Agent Guide (`@pinkaphant/kolmo@0.25.10`)

Read [docs/getting-started/stack.mdx](./docs/getting-started/stack.mdx) before touching physics, vehicles, or another repo. `wheen`, `NoFog*`, `Clarity*`, and `dream*` are dead. Do not resume them.

## 2027 Idiomatic PMNDRS Rules (Non-Negotiable)
- **`useRef` is a C pointer (`T*`) in `useFrame`:** Mount the scene graph once in React. All continuous simulation (physics, velocity, impulses, buoyancy, triggers, camera tracking, lap timers, shader uniforms, damage flush) runs inside `useFrame` mutating `useRef` scratch objects in-place. Zero `useState` setters inside `useFrame`; zero `useEffect` / `setInterval` simulation loops.
- **`<Physics timeStep="vary">` parity:** `<Game>` mounts `<PhysicsWorld>` with `timeStep="vary"` so `useFrame` impulses scale 1:1 with `world.timestep`. Never use `useBeforePhysicsStep`.
- **Flat stock ergonomics:** Use Koota flat SoA traits (`TransformTrait`, `VelocityTrait`, `VehicleDamageTrait`) + `updateEach`, Zustand `.getState()` / `.subscribe`, `@preact/signals-core` `signal(...)` + `batch(...)` passed straight into `@react-three/uikit` 1.x, and `@pinkaphant/ecctrl/input` (`<TouchControls>`).
- **SI Metres & Clear Skies:** Right-handed SI metres (`+Y` up, `+Z` forward, `[1, 1, 1]` world scale). Zero `<fog` / `THREE.Fog`. Zero hardcoded private `optimuspi.workers.dev` R2 URLs in public `src/` or `templates/`.

## Verification Commands
```bash
npm run typecheck   # tsc --noEmit
npm test            # node --import tsx --test "test/**/*.test.ts"
npm run build       # vite build + tsc -p tsconfig.build.json
npm run test:dist   # verify all package.json exports under Node
npm run site:build  # build the live hub + all 6 templates
```
