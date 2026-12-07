# Runtime architecture

Evidence from the trees on 2026-12-07. This is a map of what the code does. It is not a claim that the silos are already one product.

## Responsibilities

- **ecctrl** (`2.0.4-beta.14`) owns the character controller, vehicle wheel/propeller impulses, and camera controls. Input is a `movementState` ref written by the caller. `Ecctrl` and `EcctrlVehicle` apply forces in their own `useFrame`. The example in `example/EcctrlWrapper.tsx` is the reference for board/exit: one camera, unmount the character on board, `setMovement` on the active controller. Pointer lock is a Leva button (`lockPointer`), not a click.
- **khr3** (`0.3.2`) owns glTF/`KhrAssetBundle` loading, `PhysicsWorld` (paused `<Physics>`, then `TimeStepper` calls Rapier `step`), `KhrVehicle`, and `KhrAssembly`. `KhrVehicle` merges car config as mass-scaled horsepower, then `bundle.tune`, then props (`src/ecctrl/KhrVehicle.tsx`).
- **Kolmo** (`0.25.6`) is the game runtime: Koota session, `Game` / `Actor` / `Vehicle`, play input, post-step camera rig, templates, vault client, and the site worker. It does not reimplement wheel friction. It calls `setMovement`.
- **Silos** (`threejs-khr-*`) author assets. They stay separate. Kolmo consumes exported bundles and recipe compilers, not copied silo source.

## Frame contract

- Mount the scene for lifecycle. Keep poses, input, and scratch math in refs.
- Mutate those refs inside `useFrame`. Do not `setState` every frame. Kolmo tests forbid `setState` inside `useFrame` and forbid Kolmo from calling `useBeforePhysicsStep` / `useAfterPhysicsStep`.
- Read `world.timestep` for forces. `<Physics>` stays paused; `khr3` `TimeStepper` steps Rapier.
- Subscription order inside `<Physics>` is presync, then scene controllers, then `usePilotDriver` (so `setMovement` is one frame behind the controller read), then `TimeStepper`. `PerspectiveAndViewModelRig` is a sibling after `PhysicsWorld`, so the chase camera runs after the step when `cameraRig` is on.

## Assets

- Silos export SI-metre glTF with sockets and `KhrAssetBundle` metadata.
- Kolmo `Vehicle` mounts that bundle through `KhrVehicle`. Seat and exit sockets are read in `src/ecs/actions.ts`.
- The site worker (`site/worker.ts`) binds `KOLMO_ASSETS` and `KHR3_ASSETS`. `GET /api/assets/tree` lists keys. `GET /assets/<key>` returns the object. A missing key is not replaced with a procedural mesh in the vault client test.

## Divergences

- flight, house, body, melee, and armory declare `@khr3/core` `^0.2.24`. world, garage, Kolmo, and KolmoGrove declare `^0.3.2`.
- marina has no direct `@khr3/core` dependency. Its lockfile resolves `@khr3/core@0.2.27` and the package declares `@pinkaphant/kolmo` `^0.22.0`.
- armory's lockfile resolves `rapier3d-compat@0.19.3`. The runtime stack used by Kolmo and khr3 is `0.19.2`.
- world, marina, flight, and house `package.json` files have no `test` script. A typecheck there is not a behavior test.
- Kolmo already contains a garage recipe compiler under `src/cars/garage/`. That is a second authoring path next to `threejs-khr-garage`. Do not grow it by pasting more silo source in.
- ecctrl does not click-lock. Kolmo `Game.tsx` calls `lockPointer` on canvas click in both FPS and TPS.
- Boarding hides Kolmo's own avatar. A seated body only exists if the scene draws one.

## Verified on this machine

Commands were run in `/Users/nate/Documents/GitHub/Kolmo` on commit `45085d3` plus the `rock-crawler` studio fix:

- `npm run typecheck` passed.
- `npm run build` passed.
- `npm test`: 40 pass, 0 fail.
- `npm run test:dist`: 18 pass, 0 fail.
- `npm run site:build` passed.

The pilot test's committed floor is `> 3.0` m along +Z in 90 ticks. A measured run moved **3.373 m** and ended at **4.727 m/s**, not sleeping. An earlier uncommitted `> 4.0` m bar fails that same run. The floor was not raised back to 4.0: at the measured acceleration, 4.0 m in 1.5 s is past what this traction-limited start does. A dead throttle still fails 3.0 m.

`longline` template TypeScript errors from the handoff did not reproduce after `npm run build`. The template test compiled all 6 templates against that dist.

npm, read with `npm view <pkg>@0.25.6 version`:

- `@pinkaphant/kolmo@0.25.6` time `2026-12-07T22:24:39.042Z`
- `@pinkaphant/create-kolmo@0.25.6` time `2026-12-07T22:24:41.182Z`
- `create-kolmo@0.25.6` time `2026-12-07T22:24:43.113Z`

No new npm publish was made for the studio fix. The site is a Worker asset bundle, not the npm tarball.

## Live browser

`https://kolmo.optimuspi.workers.dev/` served the hub and showed npm 0.25.6.

`GET /api/assets/tree?prefix=cars/` returned real keys. `GET /assets/cars/kolmogorov_hatchback.glb` was `200`, `content-type: model/gltf-binary`, magic `glTF`.

`/?play=road` loaded a canvas. The player was already in `Group B Rally` (`defaultPiloted`). Within about 6 s the car was inverted against another car (peak 30 km/h). `R` (browser key) put it back on its wheels. A page-dispatched `KeyW` for 1.2 s moved it and reported 17 km/h. That is not a physical key hold.

`Tab` then threw, unmounted the canvas, and left an empty document:

`TypeError: Cannot read properties of undefined (reading 'label')` in `ToolgunStudio`.

Cause: `BUILTIN_VEHICLES` read `CAR_RECIPE_PRESETS["moab-crawler"]`. The preset id is `rock-crawler` (label `Moab Crawler`). The module throws while evaluating, so the studio never opens. Fixed in `src/ToolgunStudio.tsx`. Importing that module under `node --import tsx` then succeeded. The live Worker does not include this fix until it is rebuilt and deployed.

Door and window clicks, exit-on-foot, and an in-page R2 spawn were not completed in the browser. The hatchback bytes above are a direct asset fetch, not a spawn through the menu.

## KolmoGrove

Already on `@pinkaphant/kolmo@0.25.6`, commit `0d16811`, deployed to `https://kolmo-grove.optimuspi.workers.dev` (version `b5946c5e-9a8a-4cbc-952f-4a16985d608b`). An earlier browser load showed sky, ground, first person, and the toolgun. Hull read `Dents 39` on that load. No further Grove edits in this pass.

## Next integration step

Do not upgrade the 0.2.24 silos in the same change as a Kolmo runtime fix. The next contract test is: a silo exports one `KhrAssetBundle` glTF, Kolmo mounts it with `KhrVehicle` or `KhrAssembly`, and a fixed-dt test checks sockets plus one steered drive. Leave marina's fixed-step watercraft and armory's own solver in their repos until that boundary exists.
