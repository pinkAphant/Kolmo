# `@pinkaphant/kolmo`

Modular Koota ECS pilot/vehicle runtime, 86-car Cloudflare R2 vault, 32-bit BoxCar 3D Evolution + 1-byte `CurveLUT` tuner, `@react-three/uikit` + `@preact/signals-core` HUD, W3C WebMCP + `@modelcontextprotocol/ext-apps` Studio (`ui://kolmo/studio.html`), and Khronos glTF 2.0 scene replay for React Three Fiber, `@pinkaphant/ecctrl`, and `@khr3/core`.

## Modules

- `@pinkaphant/kolmo` — `<Game>`, `<Actor>`, `<Vehicle>`, `<Prop>`, `<Terrain>`, `<RoadRibbon>`, `<Settlement>`, `<Water>`, `<Toolgun>`, `<Hud>`, `<Radar>`, MPFB 53-bone character loader (`loadKolmoCharacter`), and Koota ECS hooks.
- `@pinkaphant/kolmo/ecs` — `useActorEntity`, `useVehicleEntity`, `useAssemblyEntity` (React 19 ref cleanups), `usePilotDriver`, `kolmoActions`.
- `@pinkaphant/kolmo/cars` — 4-byte `uint32` gene compiler (`compileKolmogorovCarBundle`, `parseKolmogorovGene`), 1-byte `CurveLUT` nibble encoding (`encodeCurveLutByte`, `bakeDriveCurveLuts`), and BoxCar 3D Evolution (`runBoxCarTournament`, `breedNextGeneration`).
- `@pinkaphant/kolmo/vault` — Typed 86-car Cloudflare R2 catalog (`R2_CAR_CATALOG`, `filterR2Cars`, `loadR2CarBundle`).
- `@pinkaphant/kolmo/mcp` & `@pinkaphant/kolmo/mcp-server` (`kolmo-mcp` bin) — `navigator.modelContext` WebMCP + `@modelcontextprotocol/ext-apps` Studio (`ui://kolmo/studio.html`).
  - **Transport split**: `kolmo-mcp` runs standalone over stdio (`@modelcontextprotocol/sdk` + `@modelcontextprotocol/ext-apps/server`), while `/__kolmo_mcp` is local Vite dev middleware (`kolmoMcpBridgePlugin()`) gated on `import.meta.env.DEV` (or `enableDevBridge: true`) so static production builds never poll `/__kolmo_mcp`.
  - **Diagnostics**: `installKolmoWebMcp()` checks `window.isSecureContext` and `typeof ctx?.registerTool === "function"`, exposing `window.kolmoMcp.diagnostics = { isSecureContext, webMcpHostAvailable, registeredTools, devBridgeActive }`.
- `@pinkaphant/kolmo/water`, `/water/gpu`, `/water/react` — Gerstner hydrostatics and WebGPU/TSL ocean.
- `@pinkaphant/kolmo/replay`, `/radar`, `/world`, `/autorig`, `/vite`.
