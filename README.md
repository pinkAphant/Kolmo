# `@pinkaphant/kolmo`

Minimal, modular Koota ECS pilot/vehicle 3D physics game engine, 6 built-in `npx` game templates, 86-car Cloudflare R2 vault, 32-bit BoxCar 3D Evolution + 1-byte `CurveLUT` tuner, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + `@modelcontextprotocol/ext-apps` Studio (`ui://kolmo/studio.html`), and Khronos glTF 2.0 scene replay for React Three Fiber, `@pinkaphant/ecctrl`, and `@khr3/core`.

## Scaffold a Game (`npx`)

`@pinkaphant/kolmo` ships all 6 playable game templates directly inside this package (`./templates/` + `./bin/kolmo.mjs`):

```bash
npx @pinkaphant/kolmo@latest my-game --template road
cd my-game
npm run dev
```

Templates (`--list` to print):
- `road` (default) — Mile High Speedway driving sandbox, 86 R2 cars, BoxCar 3D Evolution, C12 paddock with Rapier revolute-hinged doors, UIKit HUD, and MCP Studio.
- `tugline` — Gerstner ocean tugboat & 8-float tow-line arcade (`@pinkaphant/kolmo/water` + `<PhysicsWorld>`).
- `longline` — Endless `+Z` desert highway chunk streamer (`--template lonedrive` alias supported).
- `dust` — Coastal island, buoyant scrap car, and C12 coastal outpost.
- `demolition` — `128 m` sunken bowl KHR destructible panel demolition derby with `6DOF` rocket boosters (`waterConfig: { airThrustScale: 1 }`).
- `evolution` — Real-time 8-car `uint32` BoxCar 3D KHR Evolution climb/mogul gauntlet + `.glb` exporter.

## Modules

- `@pinkaphant/kolmo` — `<Game>`, `<Actor>`, `<Vehicle>`, `<Prop>`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>`, `<Hud>`, `<Radar>`, 512×512 `THREE.NearestFilter` ordered-Bayer-dithered atlases (`createKolmoRoadTexture`, `createKolmoFacadeTexture`, `createKolmoPaverTexture`, `createKolmoTerrainTexture`), MPFB 53-bone character loader (`loadKolmoCharacter`), and Koota ECS hooks.
- `@pinkaphant/kolmo/ecs` — `useActorEntity`, `useVehicleEntity`, `useAssemblyEntity` (React 19 ref cleanups), `usePilotDriver`, `kolmoActions`.
- `@pinkaphant/kolmo/cars` — 4-byte `uint32` gene compiler (`compileKolmogorovCarBundle`, `parseKolmogorovGene`), 1-byte `CurveLUT` nibble encoding (`encodeCurveLutByte`, `bakeDriveCurveLuts`), and BoxCar 3D Evolution (`runBoxCarTournament`, `breedNextGeneration`).
- `@pinkaphant/kolmo/vault` — Typed 86-car Cloudflare R2 catalog (`R2_CAR_CATALOG`, `filterR2Cars`, `loadR2CarBundle`).
- `@pinkaphant/kolmo/mcp` & `@pinkaphant/kolmo/mcp-server` (`kolmo-mcp` / `npx @pinkaphant/kolmo mcp`) — `navigator.modelContext` WebMCP + `@modelcontextprotocol/ext-apps` Studio (`ui://kolmo/studio.html`).
- `@pinkaphant/kolmo/water`, `/water/gpu`, `/water/react` — Gerstner hydrostatics and WebGPU/TSL ocean.
- `@pinkaphant/kolmo/replay`, `/radar`, `/world`, `/autorig`, `/vite`.

## Release Pipeline (`@khr3/core` → `@pinkaphant/kolmo` → `create-kolmo`)

Publish packages in strict upstream-first order — waiting for each `npm publish` to succeed on `https://registry.npmjs.org` **before** testing/pushing downstream dependents — so every scaffolded `npx` template and GitHub Actions CI run resolves live npm versions on a cold cache:

1. **`@khr3/core` (`../khr3`)**:
   ```bash
   cd ../khr3
   npm run typecheck && npm test && npm run build
   npm publish --access public
   git commit -am "feat(core): ... (vX.Y.Z)" && git tag vX.Y.Z && git push origin main --tags
   ```
2. **`@pinkaphant/kolmo` (`.` — includes unified `./templates/` + `./bin/kolmo.mjs`)**:
   ```bash
   npm run typecheck && npm test && npm run build && npm run pack:dry
   npm publish --access public
   git commit -am "feat: Kolmo vX.Y.Z" && git tag vX.Y.Z && git push origin main --tags
   ```
3. **`@pinkaphant/create-kolmo` + unscoped `create-kolmo` (`../create-kolmo`)**:
   Keep `./templates/` synced with `../create-kolmo/templates/`, then run the dual publisher (`npm run release:both` sets `CREATE_KOLMO_TEST_REGISTRY=1` to verify all 6 templates install from the **live npm registry** without local tarball overrides, and publishes both scoped `@pinkaphant/create-kolmo` and unscoped `create-kolmo` cleanly):
   ```bash
   cd ../create-kolmo
   npm run release:both
   git commit -am "feat(templates): Kolmo vX.Y.Z (vA.B.C)" && git tag vA.B.C && git push origin main --tags
   ```
