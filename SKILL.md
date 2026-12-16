---
name: kolmo
description: Build procedural assets, integrate Rapier and ecctrl in React Three Fiber, and verify Kolmo builds.
---

# Working in Kolmo

1. Read `docs/getting-started/stack.mdx` and inspect `git status --short`.
2. Run `npm ls @khr3/core @pinkaphant/ecctrl three --depth=0`. Check installed declarations and the lockfile before changing integrations.
3. Check `package.json` exports and `src/index.ts`. Verify consumer imports against built declarations.
4. Keep geometry in `src/cad/` and domain compilers under `src/`. Use metres, +Y up, +Z forward and unit scale.
5. Give ecctrl vehicles explicit colliders. Mount wheels and propellers as children and send input through `setMovement`. Let Rapier solve contacts and joints.
6. Run the checks below. For each failure, report the command, file, line and cause. Recheck after editing.

## React Three Fiber integration

Import `Game` from `@pinkaphant/kolmo` and `kolmoWorld` from `@pinkaphant/kolmo/ecs`. Mount `<Game world={kolmoWorld}>` once inside a container with a height. It supplies the Fiber canvas, Koota and play contexts, the camera, touch controls and a paused Rapier provider stepped by one ecctrl `TimeControl`. Put scene objects inside `Game` and pass DOM controls through its `overlay` prop. Keep additional canvases, physics providers and clocks outside that scene.

When writing a custom host instead of using `Game`, create one `createKolmoRuntimeOverlayStore()` per host and pass it as `play.runtimeStore`. Call `store.getState().disposeAll()` when the host is permanently removed.

Set `density` in kg/m³ on a solid collider. Rapier derives mass, center of mass and inertia. For example, a 2 × 1 × 2 m box at 100 kg/m³ weighs 400 kg. A sensor contributes zero mass in Kolmo.

On `<Vehicle>`, `density` overrides the mass budget on the solid chassis colliders. Removing the override restores each body’s authored mass budget, or Rapier’s default of 1 kg/m³ for a body without one. Keep authored budgets separate from measured runtime values.

Keep a single owner for Rapier stepping. In a host using ecctrl `TimeControl`, mount one paused Rapier provider with a varying timestep. Publish `world.timestep` before controllers run, scale continuous impulses by that timestep and skip them while paused. Update refs in `useFrame` and read body transforms after physics. Test pause, slow motion and controllers mounted after startup.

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
