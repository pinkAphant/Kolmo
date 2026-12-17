# `@pinkaphant/kolmo`

Kolmo is a game engine for the PMNDRS ecosystem. Build a level and its assets in the browser, or generate them in Node.js. React Three Fiber renders the scene, Koota tracks game state, Rapier resolves contacts and joints, and ecctrl drives characters, vehicles, cameras and simulation time.

## Open the editor

From a checkout, run `npm ci` and `npm run site:dev`. Open the local URL printed by Cloudflare. Kolmo starts in Garage. Append a query string to the URL to open another station directly.

| Workspace | Routes |
| --- | --- |
| Full editors | `?play=garage`, `?play=flight`, `?play=marina`, `?play=house`, `?play=body`, `?play=armory`, `?play=melee`, `?play=world` |
| Wheel Lab and Arcade Maker | `?play=wheels` or `/wheel-lab`, `?play=arcade` |
| Recipe inspectors | `?play=cars`, `?play=aircraft`, `?play=watercraft`, `?play=buildings`, `?play=people`, `?play=props`, `?play=screens` |
| Playtest and placement | `?play=test`, `?play=tools`, `?play=catalog`, `?play=import`, `?play=person` |

To try a round trip, open Cars, select a preset, and choose **Export GLB**. Open the downloaded file with **Open GLB / JSON**. Choose **Return to recipe** to adjust the parameters or **Test in World** to try the recipe in the scene. Save JSON to keep the editable recipe.

The site loads editor code from `site/stations/` and models from `site/public/`. House loads its model catalog on demand. The eight stations and the library share one KHR3 dependency set. KHR3 reads and writes the GLB scene and physics. Kolmo adds vehicle metadata and sockets. Garage can run evolution locally. Shared evolution rooms and House AI Brief require separate service endpoints.

## Install

In an existing React Three Fiber project, run

```sh
npm install @pinkaphant/kolmo
```

## Build a mesh in Node.js

After installing the package or building the checkout, run this from the project root. The example makes a panel measuring 1 metre by 0.5 metres by 0.1 metres and prints its bounds.

```sh
node --input-type=module <<'JS'
import { makeChamferBox } from '@pinkaphant/kolmo/cad'
const panel = makeChamferBox([1, 0.5, 0.1], 0.01)
try {
  panel.computeBoundingBox()
  console.log(panel.boundingBox.min.toArray(), panel.boundingBox.max.toArray())
} finally {
  panel.dispose()
}
JS
```

## Use Kolmo with React Three Fiber

In a React 19.2 project, install Kolmo alongside Fiber 9 and Three.js. Commit the application lockfile and use `npm ci` in CI. Running `npm install` when adding or updating packages updates the lockfile.

```sh
npm install @pinkaphant/kolmo react@^19.2 react-dom@^19.2 three@^0.184 @react-three/fiber@^9.6.1
```

In an existing React entry point, render `App` into an element with a defined height. Canvas supplies the context for `useFrame`. The frame callback mutates the mesh ref and uses the frame delta to keep the rotation speed independent of refresh rate. [Fiber installation](https://r3f.docs.pmnd.rs/getting-started/installation) and [Fiber performance guidance](https://r3f.docs.pmnd.rs/advanced/pitfalls).

```tsx
import { useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { makeChamferBox } from "@pinkaphant/kolmo/cad";
import type { Mesh } from "three";

function Panel() {
  const mesh = useRef<Mesh>(null);
  const geometry = useMemo(() => makeChamferBox([1, 0.5, 0.1], 0.01), []);

  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame((_, delta) => {
    if (mesh.current) mesh.current.rotation.y += delta * 0.5;
  });

  return (
    <mesh ref={mesh} geometry={geometry}>
      <meshNormalMaterial />
    </mesh>
  );
}

export default function App() {
  return (
    <Canvas style={{ height: 400 }} camera={{ position: [0, 0, 2] }}>
      <Panel />
    </Canvas>
  );
}
```

## React Three Fiber integration

Import `Game` from `@pinkaphant/kolmo` and `kolmoWorld` from `@pinkaphant/kolmo/ecs`. Mount `<Game world={kolmoWorld}>` once inside a container with a height. It supplies the Fiber canvas, Koota and play contexts, the camera, touch controls and a paused Rapier provider stepped by one ecctrl `TimeControl`. Put scene objects inside `Game` and pass DOM controls through its `overlay` prop. Keep additional canvases, physics providers and clocks outside that scene.

When writing a custom host instead of using `Game`, create one `createKolmoRuntimeOverlayStore()` per host and pass it as `play.runtimeStore`. Call `store.getState().disposeAll()` when the host is permanently removed.

Set `density` in kg/m³ on a solid collider. Rapier derives mass, center of mass and inertia. For example, a 2 × 1 × 2 m box at 100 kg/m³ weighs 400 kg. A sensor contributes zero mass in Kolmo.

On `<Vehicle>`, `density` overrides the mass budget on the solid chassis colliders. Removing the override restores each body’s authored mass budget, or Rapier’s default of 1 kg/m³ for a body without one. Keep authored budgets separate from measured runtime values.

Keep a single owner for Rapier stepping. In a host using ecctrl `TimeControl`, mount one paused Rapier provider with a varying timestep. Publish `world.timestep` before controllers run, scale continuous impulses by that timestep and skip them while paused. Update refs in `useFrame` and read body transforms after physics. Test pause, slow motion and controllers mounted after startup.

### Mount a vehicle

Place the car above a solid floor. Normal gravity lets the wheels settle against the surface. The vehicle density is in kg/m³.

```tsx
import { RigidBody } from "@react-three/rapier";
import { Game, Vehicle, useKolmogorovCarBundle } from "@pinkaphant/kolmo";
import { kolmoWorld } from "@pinkaphant/kolmo/ecs";

function Car() {
  const bundle = useKolmogorovCarBundle(42);
  return <Vehicle bundle={bundle} position={[0, 0.5, 0]} density={250} />;
}

export default function Preview() {
  return (
    <div style={{ height: 400 }}>
      <Game world={kolmoWorld}>
        <ambientLight intensity={1.5} />
        <directionalLight position={[3, 6, 4]} intensity={2} />
        <RigidBody type="fixed" colliders="cuboid" position={[0, -0.1, 0]}>
          <mesh>
            <boxGeometry args={[16, 0.2, 16]} />
            <meshStandardMaterial color="#334155" />
          </mesh>
        </RigidBody>
        <Car />
      </Game>
    </div>
  );
}
```

## Modules

- `@pinkaphant/kolmo` — `<TouchControls>`, `<Actor>`, `<Vehicle defaultPiloted />`, `<Prop>`, `<BreakableJunk buoyant />`, `<Firearm>`, `<DiegeticScreen>`, `<SuikaCannon>`, `<SuikaBody>`, `useKolmogorovCarBundle`, `useKolmogorovRecipeBundle`, `useKolmogorovSpacecraftBundle`, `useClonedKhrBundle`, `useStrictModeDispose`, `usePlay`, `usePlayBuoyancy`, `compileKolmogorovCarBundle`, `compileKolmogorovRecipeBundle`, `compileKolmogorovSpacecraftBundle`, `<Terrain>`, `<Settlement>`, `<C12HingedDoorLeaf>`, `<C12SinglePiece>`, `<Water>`, `<Toolgun>`, `<Hud actorId />`, `<Radar>`, `ECCTRL_EXCLUDE_RAY_USERDATA`, `shatterGeometryIntoOctants`, `cloneDeformableVehicleGeometries`, `deformVehicleSceneAndRefitDecals`, `flushDirtyVehicleDamage`.
- `@pinkaphant/kolmo/ecs` (`./ecs` + pure headless `./ecs/headless`) — `ActorSessionTrait`, `commitActorSession`, `findActorById`, `readPilotTelemetry` (pose + velocity + telemetry), `kolmoActions` (`boardVehicle`, `exitVehicle`, `flipVehicleUpright`, `resetVehicle`, `toggleAssemblyJoints`), 20-byte `VehicleDamageTrait` + `DamageDirty` + `dirtyVehicleDamageQuery`, `PersistentPartTrait`, `syncPostStepWorldKinematics`, `syncPostStepRigPose`, `usePilotDriver`, `usePilotSession`.
- `@pinkaphant/kolmo/cars`, `/aircraft`, `/watercraft`, `/buildings`, `/firearms`, `/blades`, `/people`, `/screens`, `/cad` — 8 headless `[1, 1, 1]` SI `KHR_physics_rigid_bodies` domain compilers (`compileKolmogorovCarBundle`, `compileAircraftBundle`, `compileVesselBundle`, `compileBuildingBundle`, `compileArmoryWeaponBundle`, `compileMeleeBundle`, `compilePersonBundle`, `fitWardrobeToPersonBundle`, `autoRigCharacterBundle`, `compileScreenBundle`, `stampScreenApertureSocket`).
- `@pinkaphant/kolmo/decals` — `DecalRingMesh`, `getOrAttachDecalRingMesh`, `KolmoDecalPool`, `createKolmoImpactDecalTexture`.
- `@pinkaphant/kolmo/shatter` — `applyLaminatedGlassShader`, `stampLaminatedGlassCrack`, `fractureGlassPaneVoronoi`, `GlassShardPool`, `shatterGeometryIntoOctants`, `splitGlbSheetToBundles`, `decimateClusterMesh`.
- `@pinkaphant/kolmo/gate` — `[1, 1, 1]` SI Asset Gate (`bakeGateAssetGlb` with static character auto-rigging, `loadRawGatePreview`).
- `@pinkaphant/kolmo/vault` — Live Cloudflare R2 vault client (`createAssetVault`, `loadVaultGlbBundle`, `loadVaultManifestGlbBundle`, `vaultAssetUrl`).
- `@pinkaphant/kolmo/suika` — `<SuikaCannon>`, `<SuikaBody>`, `SuikaMergeArbiter`, `DEFAULT_SUIKA_TIERS`, `buildSuikaPolyhedronData`.
- `@pinkaphant/kolmo/net`, `/net/server`, `/water`, `/water/react`, `/mcp`, `/mcp-server`, `/replay`, `/remix`, `/authoring`, `/radar`, `/vite`.

## Vite and Cloudflare

In `vite.config.ts`, import `kolmoMcpBridgePlugin` and `KOLMO_SINGLETON_DEDUPE` from `@pinkaphant/kolmo/vite`. Node also resolves the older root imports. Browser code uses the runtime entry so it never loads the plugin’s `node:fs` or `node:path` dependencies.

Run `npm run site:dev` and open `/?play=arcade` at the printed address. The [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/) delegates the site build to Vite. The library has its own build command. The Worker handles API requests, rooms, R2 assets, icons and the manifest. Vite emits browser bundles under `/static/`.

Check `/api/health` for JSON with `ok: true`. An unknown path such as `/api/missing` and a missing GLB under `/assets/` should return HTTP 404. Keep these routes ahead of the [single-page application fallback](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/) in `cloudflare.config.ts`.

## Build and inspect the npm package

From the repository root, run the checks below and inspect the pack manifest. `npm run verify` builds the library and checks the package. The final command lists what npm would ship. `--ignore-scripts` reuses that build and skips `prepack`. [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/).

```sh
npm ci
npm run verify
npm pack --dry-run --ignore-scripts --json
```

When adding an entry point, update `package.json` exports and the library build inputs. Each public runtime entry needs a JavaScript file and a TypeScript declaration in the tarball. Use `files` to control the shipped contents and `peerDependencies` for shared React, Fiber, Three.js and Rapier instances. The release script enforces fewer than 500 entries and limits of 16 MiB packed and 48 MiB unpacked. [npm package.json reference](https://docs.npmjs.com/cli/v11/configuring-npm/package-json).

Run `npm pack` to create a tarball, then run `npm install /absolute/path/to/the-package.tgz` in a consumer project. Build the consumer with the imports it uses. Kolmo releases use the repository’s publish workflow with npm Trusted Publishing. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).

## Verify a checkout

Use Node 24 with npm, as in CI. From the repository root, run `npm ci` once for a clean checkout, then run

```sh
npm run verify
```

The command prints diagnostics and a result for each check. It exits nonzero on failure. If the library build fails, it skips the two checks that consume `dist` and still runs the Cloudflare build.

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | TypeScript for the library and site. Fix the first file and line reported, then rerun. |
| `npm run build` | Vite library bundles and TypeScript declarations in `dist`. |
| `npm test` | Public imports, documentation examples, vehicle input, mounted Rapier colliders and Worker routes. |
| `npm run pack:check` | npm dry run against the current build, including exported paths, binaries and package limits. |
| `npm run site:build` | Cloudflare Worker and browser bundles. Check both outputs for warnings. |

For documentation changes, also run `npm run docs:build`. The MDX site is written to `docs-out`. None of these commands publish or deploy.

### Test the CAD stations

Run `npm run test:stations` after `npm run site:build` or `npm run verify`. Playwright serves the built site on loopback, opens all eight stations in headless Chrome, checks the downloaded GLBs with KHR3 and exercises the import controls. To run a subset, use `npm run test:stations -- garage world`. That pair also checks that World can spawn the car exported by Garage. Set `KOLMO_BROWSER` to use another installed Playwright Chromium channel.

World exports terrain and roads. Placed objects and the live room’s destruction state are separate from that GLB.

### Serve House models from R2

Development and builds without a verification receipt use the full local catalog in `site/public/house`. The source files stay in the checkout. To ship just the 24 starter models as static assets, run these commands from the repository root.

1. Run `npm run house:r2` to list the local and remote counts and sizes. This only reads local files.
2. Run `npm run house:r2 -- --verify` to check an existing bucket, or `npm run house:r2 -- --upload` to upload missing models through `https://kolmo.optimuspi.workers.dev/api/assets/house/`. Set `KOLMO_UPLOAD_TOKEN` in the environment if the Worker requires it. Each object key includes its SHA-256 digest.
3. After every remote model passes read-back verification, the command writes `.cache/house-r2.json`. Run `npm run site:build` in that checkout. The production build uses the Worker’s `/assets/house/` route for the remaining models. Deployment is a separate step.

The receipt is local to the build machine. Run verification on a fresh CI checkout or after changing the catalog. A stale receipt stops the build. Use `KOLMO_HOUSE_LOCAL=1 npm run site:build` for a fully static build.

### Streaming editable terrain

Kolmo manages the active tile window and sparse terrain edits; `@khr3/world` generates deterministic heights. `StreamedTerrain` mounts the same column-major samples as Three.js terrain meshes and Rapier heightfields inside `Game`. A focus update within a tile does not rebuild the window. Moving across a boundary preserves overlapping tiles and releases the old meshes and colliders. Edits survive eviction and can be serialized without storing generated geometry.

```tsx
import { Game, StreamedTerrain, createTerrainWorld } from "@pinkaphant/kolmo";
import { kolmoWorld } from "@pinkaphant/kolmo/ecs";

const terrain = createTerrainWorld({ seed: 42, tileSize: 128, segments: 64, radius: 1 });
const scene = <Game world={kolmoWorld}><StreamedTerrain world={terrain} /></Game>;
// Call as the player crosses the world (metres, X/Z):
terrain.setFocus(256, -128);
terrain.edits.sculpt({ x: 256, z: -128, radius: 12, value: 2, mode: "add" });
const saved = terrain.edits.snapshot();
const restored = createTerrainWorld({ seed: 42, tileSize: 128, segments: 64 }, saved);
```

The caller owns the terrain world and must call `dispose()` when finished. Tile arrays are read-only by convention; use `edits` to change them. Segment counts are powers of two (1 through 256); radius is 0 through 4. This is a terrain lifecycle API, not a replacement for the existing World station's roads, zoning or island geology.
