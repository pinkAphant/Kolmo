# `@pinkaphant/kolmo`

Pure, modular `[1, 1, 1]` SI Koota ECS pilot/vehicle 3D physics game engine, universal `[Tab]` `<ToolgunStudio>` Asset Gate, live `@khr3/assets` Cloudflare R2 vault client, 6 built-in `npx` game templates, 32-bit BoxCar 3D Evolution + 1-byte `CurveLUT` tuner, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + `@modelcontextprotocol/ext-apps` Studio (`ui://kolmo/studio.html`), and Khronos glTF 2.0 scene replay for React Three Fiber, `@pinkaphant/ecctrl`, and `@khr3/core`.

## Scaffold a Game (`npx`)

```bash
npx @pinkaphant/kolmo@latest my-game --template road
cd my-game
npm run dev
```

Templates (`--list` to print):
- `road` (default) — Mile High Speedway driving sandbox, live `@khr3/assets` R2 vault, BoxCar 3D Evolution, C12 paddock with Rapier revolute-hinged doors, UIKit HUD, `[Tab]` `<ToolgunStudio>`, and MCP Studio.
- `tugline` — Gerstner ocean tugboat & 8-float tow-line arcade (`@pinkaphant/kolmo/water` + `<PhysicsWorld>`).
- `longline` — Endless `+Z` desert highway chunk streamer (`--template lonedrive` alias supported).
- `dust` — Coastal island, buoyant scrap car, and C12 coastal outpost.
- `demolition` — `128 m` sunken bowl KHR destructible panel demolition derby with `6DOF` rocket boosters (`waterConfig: { airThrustScale: 1 }`).
- `evolution` — Real-time 8-car `uint32` BoxCar 3D KHR Evolution climb/mogul gauntlet + `.glb` exporter.

## Modules

- `@pinkaphant/kolmo` — `<Game>` (with `<EcctrlCameraControls colliderMeshes>`), `<Actor>` (`[1, 1, 1]` SI `.glb` stature measurement + `@khr3/body` head cull), `<Vehicle>`, `<Prop>`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>` + lazy `[Tab]` `<ToolgunStudio>`, `<Hud>`, `<Radar>`, and `512x512` `THREE.NearestFilter` ordered-Bayer-dithered atlases.
- `@pinkaphant/kolmo/gate` — Universal `[1, 1, 1]` SI Asset Gate (`bakeGateAssetGlb`, `loadRawGatePreview`) for `character | vehicle | handheld | building | prop | junk`.
- `@pinkaphant/kolmo/vault` — Live `@khr3/assets` R2 vault client (`createAssetVault`, `loadVaultGlbBundle`, `vaultAssetUrl`) with zero fake car tables or silent boxcar fallbacks.
- `@pinkaphant/kolmo/suika` — Deterministic `SuikaMergeArbiter` + convex-hull `<SuikaBody>`.
- `@pinkaphant/kolmo/shatter` — `splitGlbSheetToBundles` (`Junk` island extractor) + `shatterGeometryIntoOctants` + `decimateClusterMesh`.
- `@pinkaphant/kolmo/decals` — Ring-buffered `KolmoDecalPool` parenting `DecalGeometry` into hit `Object3D` local space.
- `@pinkaphant/kolmo/ecs`, `/cars`, `/water`, `/water/react`, `/mcp`, `/mcp-server`, `/replay`, `/radar`, `/world`, `/autorig`, `/vite`.
