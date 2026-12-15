# Kolmo — Repo Agent Guide (`@pinkaphant/kolmo@0.26.5`)

Read [docs/getting-started/stack.mdx](./docs/getting-started/stack.mdx) before touching physics, vehicles, or another repo. `wheen`, `NoFog*`, `Clarity*`, `dream*`, and the archived `threejs-khr-*` standalone workbenches are sealed — all CAD and domain compilers live directly inside `Kolmo/src/`.

## 1. Peer-Engineer Operating Protocol
- **Pre-Write Kernel Discovery:** Read [`src/cad/`](./src/cad/index.ts) (`ops.ts`, `loft.ts`, `shells.ts`, `hardware.ts`, `profiles.ts`, `materials.ts`, `wheelMaker.ts`, `mass.ts`, `dispose.ts`) and [`test/architecture.test.ts`](./test/architecture.test.ts) before authoring geometry or adding files. Compose shared `src/cad/` operations (`extrudeProfile`, `loftSections`, `buildLoftedSolid`, `makeChamferBox`, `makeLathe`, `makeRing`, `makeTaperedStrut`, `sweepPipe`) — zero primitive `boxPart()` box-slop placeholders.
- **Zero Real-World Brands or Trademarks:** Every archetype, preset, bone prefix, palette, and catalog slug across `src/`, `templates/`, and docs must use original generic engineering names.
- **Direct Verified Execution:** Commit to one source-verified implementation with zero hedging menus or silent fallbacks. On any defect, state the single-line mechanical root cause and ship the verified test-backed fix.

## 2. 2027 Idiomatic PMNDRS Runtime Rules (Non-Negotiable)
- **`useRef` is a C pointer (`T*`) in `useFrame`:** Mount the scene graph once in React. All continuous simulation (physics, velocity, impulses, buoyancy, triggers, camera tracking, lap timers, shader uniforms, damage flush) runs inside `useFrame` mutating `useRef` scratch objects in-place. Zero `useState` setters inside `useFrame`; zero `useEffect` / `setInterval` simulation loops.
- **`<Physics timeStep="vary">` parity & native Rapier mass/inertia:** `<Game>` mounts `<PhysicsWorld>` with `timeStep="vary"` so `useFrame` impulses scale 1:1 with `world.timestep`. Never use `useBeforePhysicsStep`. Delegate rigid-body mass, CoM, and principal inertia directly to Rapier WASM (`density`/`mass` on colliders); omit optional JS `centerOfMass`, `inertiaDiagonal`, and `inertiaOrientation` overrides on `KhrExportNodeSpec.motion` / `KhrBodySpec` (`hasExplicitCom: false`, `hasExplicitInertia: false`, `hasExplicitInertiaOrientation: false`) wherever `@khr3/core` accepts native collider integration.
- **Flat stock ergonomics:** Use Koota flat SoA traits (`TransformTrait`, `VelocityTrait`, `VehicleDamageTrait`) + `updateEach`, Zustand `.getState()` / `.subscribe`, `@preact/signals-core` `signal(...)` + `batch(...)` passed straight into `@react-three/uikit` 1.x (`./ecs/headless` for pure Node/Worker ECS, `./ecs` for React hooks), and `@pinkaphant/ecctrl/input` (`<TouchControls>`).
- **SI Metres & Clear Skies:** Right-handed SI metres (`+Y` up, `+Z` forward, `[1, 1, 1]` world scale). `Socket_Screen` local `+Z` always points outward from the glass toward the viewer (`+Y` text-up, `+X` text-right). Zero `<fog` / `THREE.Fog`. Zero hardcoded private `optimuspi.workers.dev` R2 URLs in public `src/` or `templates/`.

### Ownership rules for every template and compiler

- Read the installed package declarations and implementation before replacing a kernel. Follow [frame scheduling](https://r3f.docs.pmnd.rs/advanced/pitfalls), [Koota traits](https://github.com/pmndrs/koota) and [native collider properties](https://rapier.rs/docs/user_guides/javascript/colliders/).
- Templates own recipes, objectives, HUD and controls. Kolmo owns camera alignment on boarding, physics stepping, road grading, tile sampling, collision and streaming. Reuse `compileTerrainTile` and `TerrainTile` for bounded surfaces. Use `compileSeededWorld`, `SeededLandscape` and `WorldStreamTrait` for streaming. Keep terrain caches and spline generators out of templates.
- Keep shared mesh processing, socket collection, material policies and resource ownership in `src/cad`. Use core motion decoding, scene export and KHR loading. Only unnormalized input may use the raw scene reader. Keep authored mass budgets separate from Rapier's live body properties.
- Extend `test/architecture.test.ts` with each ownership change. Verify template consumers against built declarations and run the entire verification suite below.

## 3. Enforced Architecture Walls (`test/architecture.test.ts`)
CI fails immediately if any change violates these 5 invariants:
1. **Single CAD Kernel:** `src/cad/` is the sole `cad/` directory in the repository (inner `*/cad/` folders are banned).
2. **Headless Purity:** `src/cad/`, `src/ecs/headless.ts`, `src/ecs/traits.ts`, `src/ecs/actions.ts`, and all 9 procedural kits (excluding `src/water/react.ts`) must have zero runtime value imports from `react`, `koota/react`, `@react-three/*`, or `@dimforge/*`, and zero DOM globals (`document`, `window`, `HTMLCanvasElement`).
3. **No Module Shadowing:** Never pair `src/<name>.ts` with `src/<name>/index.ts`.
4. **Clean Templates & Tree:** Zero `.DS_Store`, zero `templates/*/package-lock.json`, and zero `templates/**/*.test.*`.
5. **Tarball Budget:** `@pinkaphant/kolmo` must stay under `500` packed entries, `<= 16 MiB` packed, and `<= 50 MiB` unpacked (`test/package-contents.test.ts` and `scripts/publish-all.mjs`).

## 4. Verification & Multi-Package Release Flow (GitHub OIDC + Local Fallback)

### Verification Commands
```bash
npm run typecheck    # tsc --noEmit && tsc -p tsconfig.site.json --noEmit && tsc -p tsconfig.test.json --noEmit
npm test             # node --import tsx --test "test/**/*.test.ts" (includes architecture & brand gates)
npm run build        # vite build + tsc -p tsconfig.build.json
npm run test:dist    # import every declared package.json subpath under Node
npm run release:dry  # pack & budget-check @pinkaphant/kolmo, @pinkaphant/create-kolmo, and create-kolmo
npm run site:build   # build the live hub + all 5 templates + FPS Vault & Wheel Lab
```

### How npm Releases & GitHub OIDC Trusted Publishing Work
1. **Upstream `@khr3/*` First:** Because `npm ci` on GitHub Actions resolves strict `peerDependencies`, publish any updated `@khr3/core`, `@khr3/assets`, `@khr3/c12`, `@khr3/roads`, or `@pinkaphant/ecctrl` packages **first**, then update `Kolmo/package.json` + `package-lock.json` (`npm install`).
2. **Three Packages from One Repo:** [`scripts/publish-all.mjs`](./scripts/publish-all.mjs) packs, SHA-256/SHA-512 verifies, and publishes **three** npm packages at matching versions:
   - `@pinkaphant/kolmo` (root `package.json` engine + CLI + compilers)
   - `@pinkaphant/create-kolmo` (staged from `bin/` + `templates/`)
   - `create-kolmo` (unscoped `npx create-kolmo@latest` alias staged from `bin/` + `templates/`)
3. **Why Plain `git push origin main` Only Runs CI:**
   - Pushing to `main` triggers [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) (`npm ci`, `typecheck`, `build`, `test`, `release:dry`).
   - Pushing a **`v*` git tag** (`git tag v0.26.4 && git push origin main --follow-tags`) or clicking **Run workflow** on GitHub triggers [`.github/workflows/publish.yml`](./.github/workflows/publish.yml).
4. **npm OIDC Trusted Publishing Setup (Zero `NPM_TOKEN` Secrets):**
   - `.github/workflows/publish.yml` runs with `permissions: { id-token: write, contents: read }` and `npm@latest`.
   - For passwordless OIDC to succeed on all 3 packages without an `NPM_TOKEN`, each of the 3 packages on `npmjs.com` (`@pinkaphant/kolmo`, `@pinkaphant/create-kolmo`, `create-kolmo`) must have **Trusted Publisher** configured in its npm Package Settings:
     - **Owner:** `pinkAphant`
     - **Repository:** `Kolmo`
     - **Workflow filename:** `publish.yml`
   - `scripts/publish-all.mjs --publish` checks `npm view <name>@<version>` before each tarball publish, making it **idempotent**: if any package has not yet been OIDC-linked on `npmjs.com` (or if you want immediate publication before CI finishes), run `npm run release:all` locally from an authenticated terminal (`npm whoami`) — any already-published package is skipped cleanly by both local runs and GitHub Actions.
