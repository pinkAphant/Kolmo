# CLARITY / Kolmo (`@khr3/world@0.4.0`) — Engineering Consolidation & Handoff

## 0. Canonical Merge Target Decision (`Kolmo/main` vs Legacy `@pinkaphant/kolmo`)

**Use `Kolmo/main` (`@khr3/world@0.4.0` — this tree) as the single finished engine target, and merge any remaining standalone makers/workbenches into `Kolmo/main`.**

Why `Kolmo/main` (`@khr3/world@0.4.0`) wins over `@pinkaphant/kolmo@0.23.0-beta.0` and `0.25.9`:
1. **`@pinkaphant/kolmo@0.23.0-beta.0` / `0.25.9` predate the `@khr3/*` modular package split.** Everything `threejs-khr-world` used to import from `@pinkaphant/kolmo/authoring` now lives in `@khr3/core` (`@khr3/core/gate`: `validateSiScene`, `inspectAndNormalizeSiAsset`, `bakeExplicitSiTransform`) and `src/core/siloLoader.ts` (`inspectWorldGlbBytes`, `finalizeWorldGlbMount`, `StagedWorldGlb`).
2. **`Kolmo/main` (`@khr3/world@0.4.0`) already unifies the live workbenches** on `@khr3/core@^0.3.3` + `@pinkaphant/ecctrl@^2.0.4-beta.18` + `koota@0.6.6` + `@khr3/c12` + `@khr3/roads`:
   - **Proving Ground** (`src/kolmo/KolmoSandbox.tsx`, `src/kolmo/garage/*`, `src/kolmo/cad/*`, `src/kolmo/launchers/*`): 6 procedural `threejs-khr-garage` car archetypes, wheel maker, shared CAD cockpit IK parts, 20-byte dyadic crumple ratchet, and 7 `khr3-launchers` armory rigs.
   - **Marina** (`src/kolmo/marina/KolmoMarina.tsx`, `src/water.ts`, `src/water-react.ts`): Gerstner/trochoidal hydrostatics & watercraft hydrodynamics.
   - **Evolution Arena** (`src/kolmo/evolution/*`): 6-car genetic BoxCar 3D course evolution & autopilot.
   - **World** (`src/App.tsx`, `src/core/*`, `src/scene/*`, `src/ui/ControlDock.tsx`): 4.5 km Island, ±420 km Forever Road, Track, Citadel, Multi-Planetoid custom gravity, RCI districts, Koota structural crater destruction, and SI `.glb` Gate import/export.
3. If you still want the `@pinkaphant/kolmo` npm name for downstream consumers, publish a thin re-export wrapper or rename `"name"` at release time—**do not** rebase onto the `0.23.0-beta.0` pre-`@khr3/core` monolith.

---

## 1. Clean Dependency DAG

```text
@dimforge/rapier3d-compat (0.19.2) + three (0.184.0) + @react-three/fiber (9.6.1) + @react-three/rapier (2.2.0) + koota (0.6.6)
   ├── @pinkaphant/ecctrl (2.0.4-beta.18)  [UNFORKED: character & raycast vehicle controller + custom gravity]
   └── @khr3/core (^0.3.3)                 [PhysicsWorld (<Physics timeStep="vary">), KhrCollider, KhrAssembly, KhrVehicle, KhrVehicleJoints, @khr3/core/gate]
          ├── @khr3/c12 (^0.4.1)           [12-gon cyclotomic lattice, socket pieces, settlement planner]
          ├── @khr3/roads (^0.1.3)         [Hermite/clothoid road splines & deterministic PRNG]
          ├── threejs-khr-garage           [src/kolmo/garage/* + src/kolmo/cad/*: 6 car archetypes, 20-byte integer crumple ratchet]
          ├── khr3-launchers               [src/kolmo/launchers/*: 7 SI [1,1,1] weapon rigs + IK sockets]
          └── CLARITY / @khr3/world        [4-mode router (Proving Ground | Marina | Evolution Arena | World) + R2 manifest loader]
```

---

## 2. Root Causes Fixed & Exact File Paths

### A. `@khr3/core` & PMNDRS Frame-Sandwich Consolidation
- **Root Cause**: Custom `KolmoWorld.tsx` and `KolmoCollider.tsx` duplicated `@khr3/core/react` (`PhysicsWorld`, `KhrCollider`), while `KolmoVehicle.tsx` re-implemented `@khr3/core/ecctrl` (`KhrVehicle` + `KhrVehicleJoints`), interfering with `<Physics timeStep="vary">` frame-sandwich stepping.
- **Fixes Applied**:
  - **Deleted**: `src/kolmo/KolmoWorld.tsx`, `src/kolmo/KolmoCollider.tsx`.
  - **Updated `src/kolmo/KolmoVehicle.tsx`**: Thinly wraps `<KhrVehicle>` from `@khr3/core/ecctrl` directly while preserving `computeVehicleSpawnY`, `KhrVehicleJointsHandle` breakaway telemetry, and lazy-cloned 20-byte `@khr3/core` dyadic crumple-zone mesh deformation (`ratchetVehicleImpact`, `deformMeshPositionsDyadic`).
  - **Updated `src/kolmo/index.ts` & `src/index.ts`**: Re-export `PhysicsWorld`, `KhrCollider`, `KhrAssembly`, `useKhrGlb`, `KhrVehicle`, and `KhrVehicleJoints` directly from `@khr3/core/react` and `@khr3/core/ecctrl` (keeping `KolmoWorld` / `KolmoCollider` aliases for backwards compatibility).
  - **Updated `src/kolmo/KolmoSandbox.tsx`, `src/kolmo/marina/KolmoMarina.tsx`, `src/kolmo/evolution/KolmoEvolutionArena.tsx`, `src/App.tsx`**: Mount `<PhysicsWorld>` and `<KhrCollider>` directly from `@khr3/core/react`.
  - **Updated `vite.config.ts`**: Added `@khr3/core/ecctrl` to `optimizeDeps.include` so `<KhrVehicle>` and `<PhysicsWorld>` share a single pre-bundled React/Rapier/Three module graph on first load (`hmr: false`).

### B. Flat-Shaded Dreamcast/PS2 Ocean & Single-Clock Uniform Sync
- **Root Cause**:
  1. `createOceanWaterMaterial` in `src/shaders/dcps2Terrain.ts` computed smooth vertex wave normals (`vWaveNormal`) and blended smooth `noised2` macro-swell normal perturbations instead of true flat geometric triangle normals.
  2. `OceanClipmap.tsx` already read `state.clock.elapsedTime` (not `t += dt` accumulation), so wave time was not triple-accumulating—however, `CameraConcentratedOcean`, `AlpineRiverMesh`, and `InlandWaterMesh` still ran three separate `useFrame` uniform writes across separate `uTime` objects.
  3. `GerstnerOceanMesh` in `src/kolmo/marina/KolmoMarina.tsx` called `geo.computeVertexNormals()` every frame with smooth shading instead of flat face normals.
- **Fixes Applied**:
  - **`src/shaders/dcps2Terrain.ts`**: Exported a single shared `SHARED_WATER_TIME_UNIFORM = { value: 0 }` bound across `createOceanWaterMaterial`, `createRiverWaterMaterial`, and `createInlandWaterMaterial`. Removed `vWaveNormal` smooth normal interpolation and macro normal perturbation; fragment lighting now evaluates `kolmoGeometricFaceNormal(vWorldPos, vec3(0.0, 1.0, 0.0))` via `dFdx`/`dFdy` with directional flat-triangle sun facet contrast (`flatSunTilt`), extended `waveLod` (`5,200..15,500 m`), and exact 1:1 `OCEAN_CASCADES` 1× wave amplitudes (`[0.62, 0.38, 0.21, 0.11]`) and 1× deep-water dispersion (`omega = sqrt(9.81 * k)`), matching `src/core/water.ts` buoyancy 1:1.
  - **`src/scene/OceanClipmap.tsx` & `src/scene/TerrainSystem.tsx`**: Upgraded `CameraConcentratedOcean` to a $C^1$-continuous two-zone radial clipmap (`132` inner rings covering `0..3,850 m` at `4.8–46 m` facet spacing + `44` outer rings out to `420,000 m`) so island and coastal water resolves crisp flat-shaded trochoidal triangles instead of aliasing at overview altitudes; rotated `InlandWaterMesh` basin coordinates by `(body.rotCos, body.rotSin)`; and consolidated water time writes into one `SHARED_WATER_TIME_UNIFORM.value = state.clock.elapsedTime` update.
  - **`src/kolmo/marina/KolmoMarina.tsx`**: Enabled `flatShading` with `dFdx`/`dFdy` geometric face normals on `GerstnerOceanMesh` and eliminated per-frame `computeVertexNormals()`.

### C. RCI Residential Strobe Flicker, Inverted Drag Math, & Missing-R2 Parcel Footprints
- **Root Causes**:
  1. **Depth-buffer Z-fighting strobe**: With World Editor camera `near = 1.2, far = 680000` at `d ≈ 800–3,900 m`, `RciLotGroundPads` previously sank decals to `ov.y - 0.014` (`+0.016 m` above `groundY`, `< 1` depth-buffer ULP!) with `polygonOffset (-1, -1)` and stacked duplicate overlapping lot quads.
  2. **Unconfigured `.glb` retry churn**: With `.glb` binaries moved out of `public/assets/glb/` and `VITE_KOLMO_ASSETS_BASE_URL` unset, `RciZoneRenderer.tsx` / `siloLoader.ts` re-attempted async `.glb` fetches on every zone state update without caching failed stems.
  3. **24 m zero-crossing drag inversion**: In `snapRciZoneBoxToC12` (`src/core/rciZoning.ts`), dragging `>= 4.5 m` along one axis while the perpendicular delta was `< 4.5 m` branched on `if (v1 >= v0) vCell1 = vCell0 + 8; else vCell0 = vCell1 - 8;`, flipping the 24 m zone across the anchor whenever `v1 - v0` crossed `0`. Meanwhile, hillside mesh raycasts and the `useFrame` center-reticle raycast fought active drags.
- **Fixes Applied**:
  - **`src/kolmo/assetUrl.ts`, `src/kolmo/sceneLoader.ts`, `src/core/siloLoader.ts`**: Added module-level `failedKolmoAssets = new Set<string>()` (`markKolmoAssetFailed`, `isKolmoAssetFailed`), 4-byte binary GLB magic header validation (`0x46546c67`, rejecting SPA HTML fallbacks), and single-shot `logMissingKolmoAssetsOnce()` logging when `VITE_KOLMO_ASSETS_BASE_URL` is unset.
  - **`src/core/rciZoning.ts`**: Replaced the zero-crossing perpendicular flip in `snapRciZoneBoxToC12` with monotonic `snapAxis(a0, a1)` snapping around the anchor 6 m tile, and unified industrial `lotOverlays` to `groundY` (`zone.groundY + 0.03`).
  - **`src/scene/RciZoneRenderer.tsx`**: Deduplicated `lotOverlays`, lifted `RciLotGroundPads` to `ov.y` (`+0.03 m` above graded pad) with `polygonOffsetFactor = -4, polygonOffsetUnits = -6`, added `RciParcelFootprintOutlines` (`THREE.LineSegments` parcel boundaries + 6 m street curb outlines — zero fake grey box buildings), gated vertical building `CuboidCollider` boxes when no `.glb` meshes are loaded, and skipped `.glb` fetches cleanly when `!hasKolmoRemoteAssets()`.
  - **`src/scene/TerrainSystem.tsx`**: Added a horizontal ground-plane (`y = rciDragPlaneYRef.current`) `window` `pointermove` raycaster during active RCI drags and paused the `useFrame` center-reticle raycaster while dragging or sculpting.

### D. Legacy Toolbar Cleanup & Permanent `CLARITY` Zero-Fog
- **Fixes Applied**:
  - **`src/ui/ControlDock.tsx`, `src/ecs/world.ts`, `src/App.tsx`, `src/scene/ForeverHorizon.tsx`, `src/core/siloLoader.ts`, `index.html`**:
    - Removed all legacy/bloated buttons and strings: `"NOFOG"`, `"Rim"`, `"Aim"`, `"Center Aim Ready"`, `"Yaw"`, `"Bodega"`, `"Corpus"`, `"C221"`, and duplicate `"C12"` labels.
    - Removed `strictNoFog` / `setStrictNoFog` toggle state completely; `CLARITY` zero-fog (`scene.fog = null`, `uStrictNoFog = 1.0`) is permanently active.
    - Unified the 4-mode `CLARITY` navigation bar (`Proving Ground`, `Marina`, `Evolution Arena`, `World`) across all 4 modes inside the bottom dock, removed the floating top-right `← Kolmo Sandbox` button, and restored `World` (`editor`) as the default `/` boot route matching `Kolmo/main` (while preserving `?mode=sandbox`, `?mode=marina`, and `?mode=evolution` deep links).

### E. True Per-Seed Macro Island Geography & Zero-Overhang River Mouth (`LA3VZ8VV` vs `K7M9P2QR`)
- **Root Causes**:
  1. **Predetermined macro island layout**: Previously, `island` evaluated genuine procedural relief over fixed world coordinates (`Massif` at `(-335, -695)`, `Lake` at `(-880, 360)`, `Desert` at `(980, 640)`, `Oasis` at `(920, 540)`), and `generateIslandRingNodes2D` applied only `±17 m` radial jitter to 19 hardcoded waypoints (`27.17 m` max shift across a `4,500 m` island between `LA3VZ8VV` and `K7M9P2QR`).
  2. **240 m floating offshore river overhang**: `getIslandAlpineRiver` hardcoded terminal waypoints outside the `2,235 m` coastline radius (`[-1165, 0.08, 2175]` and `[-1210, -0.45, 2360]`), leaving ~240 m of river ribbon floating above sea level over open ocean on `LA3VZ8VV`.
- **Fixes Applied**:
  - **`src/core/geologySplines.ts`**:
    - Added seeded trig-free Chebyshev 2nd/3rd/4th-harmonic peninsula/bay lobes + seeded harbor cove azimuth/depth in `evaluateIslandCoastDistInland(sCont, x, z)` and exact 12-step shoreline bisection in `evaluateIslandShoreRadius(sCont, dirX, dirZ)`.
    - Added cached `getIslandMacroLayout(seedInt)` driving uniform `[0, 2\pi)` `macroAngle` + `mirrorSign \in \{1, -1\}` tectonic rotation/chirality across the 5-spline arête cordillera (`getIslandTectonicMassif`), glacial cirque lake, rain-shadow desert erg, artesian oasis, coastal town terrace, and harbor boat berth.
    - Rebuilt `getIslandAlpineRiver(seedInt, lakeLevelY)` to drain from each seed's relocated cirque lake down `(riverValleyDirX, riverValleyDirZ)`, bisect the exact shoreline arc-length `sShore` where `distInland === 0`, grade `waterY` monotonically to `0.0 m` right at `sShore`, and clamp `waterY <= 0` whenever `distInland <= 0` (0 offshore overhang across all seeds).
  - **`src/core/roadNetwork.ts` & `src/core/kolmogorov.ts`**:
    - Rebuilt `generateIslandRingNodes2D(seedInt)` to trace each seed's actual procedural shoreline via `evaluateIslandShoreRadius` with moraine-rim and oasis-dune deflection (`> 600–2,000 m` control-point displacement between seeds while keeping every node `> 145 m` inland of surf), and anchored all 3 tangential highway Y-splits (`buildIslandRingNetwork`) plus 7 coastal Split-Grammar settlement terraces to `getIslandMacroLayout(seedInt)`.
  - **`src/core/topologies/island.ts` & `src/App.tsx`**:
    - Added dynamic `getIslandCameraPresets(seed)` and wired `TopologyCameraFramer` to re-target `Overview`, `Ring Road`, `Mountain`, `Snow Peak`, `Lake`, `Desert`, and `Oasis` presets to each seed's actual procedural landmarks.

---

## 3. Cloudflare R2 Asset Vault Wiring (`VITE_KOLMO_ASSETS_BASE_URL`)

All code paths work out-of-the-box with `VITE_KOLMO_ASSETS_BASE_URL` unset (rendering procedural `threejs-khr-garage` vehicles, `@khr3/c12` modular lattice pieces, and deterministic flat RCI parcel footprints while logging `[Kolmo] VITE_KOLMO_ASSETS_BASE_URL is unset` once).

To enable the hosted `.glb` building, prop, and vehicle vault from Cloudflare R2:
1. Upload your SI-meter `.glb` assets and `manifest.json` (`string[]` or `{ files: string[] }`) to your public R2 bucket prefix:
   - `<R2_PUBLIC_ORIGIN>/assets/glb/manifest.json`
   - `<R2_PUBLIC_ORIGIN>/assets/glb/<asset_stem>.glb`
2. Configure `.env.local` (see `.env.example`):
   ```bash
   VITE_KOLMO_ASSETS_BASE_URL=https://pub-<account-hash>.r2.dev
   ```
3. Enable CORS `GET, HEAD` on the R2 bucket for `http://localhost:3000` and your production domain.

---

## 4. Verification Commands

```bash
npm run typecheck
npm test
npm run build
```

---

## 5. Remaining P0–P2 Roadmap Tasks

- **P0 — Publish R2 `manifest.json` & `.glb` Vault**: Sync the 3,000+ SI-validated `.glb` assets + `manifest.json` to Cloudflare R2 and set `VITE_KOLMO_ASSETS_BASE_URL` in deployment env vars so Split-Grammar cities, RCI districts, and Proving Ground track props stream live `.glb` geometry.
- **P1 — Port Remaining Standalone Makers into `src/kolmo/`**: Drop any uncommitted CAD/prop makers from local `@pinkaphant/kolmo@0.23.0-beta.0` workbenches into `src/kolmo/cad/` using `@khr3/core/gate` (`inspectAndNormalizeSiAsset`, `validateSiScene`) instead of legacy `@pinkaphant/kolmo/authoring`.
- **P2 — Multiplayer Party Sync Damage Replication**: Broadcast the 20-byte `packVehicleDamageBytes(damage)` payload over `src/net/usePartySync.ts` (`NetMessage`) so dyadic crumple states and detached breakaway panels replicate across 1–8 co-op peers.
