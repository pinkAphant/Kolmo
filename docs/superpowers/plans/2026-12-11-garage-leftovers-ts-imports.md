# Garage Leftovers + `.ts` Import Specifiers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish moving threejs-khr-garage into Kolmo (monster tire, Wheel Lab, door cutter chain) and switch Kolmo's source to `.ts` relative import specifiers, rewritten to `.js` on emit.

**Architecture:** Garage engine code lives in `src/cars/garage/` and ships through the `@pinkaphant/kolmo/cars` entry. Runtime JS comes from `vite build` (library mode). `tsc -p tsconfig.build.json` emits only `.d.ts`, and `rewriteRelativeImportExtensions` rewrites `./x.ts` to `./x.js` in that output. The Wheel Lab is a second page of the Hub site (`vite.site.config.ts`, root `site/`).

**Tech Stack:** TypeScript 5.9.3, Vite 8 (rolldown), three 0.184, three-mesh-bvh 0.10 (drei nests 0.8.3), node:test + tsx.

**Spec:** User direction in this session: "threejs-khr-garage ... is done and moved in kolmo. If that's not true then finish the work". Use current TS patterns (`.ts` specifiers + `rewriteRelativeImportExtensions`, TS 5.7+). Source repo `threejs-khr-garage` is being archived and is read-only.

## Global Constraints

- Work only in worktree `/Users/nate/Documents/GitHub/Kolmo-garage-port`, branch `feat/garage-leftovers-ts-imports` (from `origin/main` @ `1a654be`). Never touch `/Users/nate/Documents/GitHub/Kolmo` (11 uncommitted user files there).
- No push, no publish, no `npm install` that changes `package-lock.json`.
- `threejs-khr-garage` is read-only (being archived).
- Every relative import in `src/`, `site/src/`, `test/` uses an explicit `.ts`/`.tsx` extension, never `.js` and never extensionless.
- `tsconfig.json` compilerOptions add exactly `"allowImportingTsExtensions": true` and `"rewriteRelativeImportExtensions": true`.
- `boundsTree` writes use Kolmo's existing pattern `as unknown as { boundsTree?: MeshBVH }` (see `src/decals.ts:143`), because two three-mesh-bvh versions both augment `three`.

## Review Focus

1. Published `.d.ts` still holding `.ts` specifiers: a consumer on `moduleResolution: nodenext` gets "cannot find module". Task 4 greps `dist/**/*.d.ts` for `\.tsx?['"]`.
2. Dynamic `import('./x.ts')` with `.then` is not rewritten (TS known issue). Task 4 greps built `dist/*.js` and `.d.ts` for `.ts'` specifiers.
3. Tire triangle count drifts from the doc comment (default 352, block 304). Task 2 tests both.
4. Door cutter on a preset with no side doors (e.g. box truck) must not throw. Covered by Task 3 running it over every conformance preset.
5. Wheel Lab page missing from `site:build` output, so it works in dev only. Task 5 checks `dist-site/wheel-lab.html` exists.

---

### Task 1: `.ts` specifiers across Kolmo (DONE, verify)

**Files:** Modify `tsconfig.json`, 93 files under `src/`, `site/src/`, `test/` (codemod: 307 rewrites, 0 unresolved).

- [x] **Step 1:** Codemod `.js` to `.ts`/`.tsx` where the target exists on disk.
- [x] **Step 2:** Add the two tsconfig flags.
- [ ] **Step 3:** `grep -rnE "from ['\"]\.{1,2}/[^'\"]*\.js['\"]" src site/src test`. Expected: no output.

### Task 2: Monster tire in `@pinkaphant/kolmo/cars`

**Files:**
- Create: `src/cars/garage/monsterTire.ts` (copied, no relative imports)
- Modify: `src/cars/index.ts` (append `export * from "./garage/monsterTire.ts";`)
- Test: `test/monster-tire.test.ts`

**Interfaces:**
- Produces: `buildMonsterTireGroup(spec: MonsterTireSpec, side: 1 | -1, name: string): THREE.Group`, `monsterTireTriangleCount(spec): number`, `DEFAULT_MONSTER_TIRE`, `TIRE_PRESETS`, `type LugStyle`, `type MonsterTireSpec`.

- [ ] **Step 1: Write the test** `test/monster-tire.test.ts`:
  - `monsterTireTriangleCount(DEFAULT_MONSTER_TIRE) === 352`
  - `monsterTireTriangleCount({ ...DEFAULT_MONSTER_TIRE, lugStyle: 'block' }) === 304`
  - for each key of `TIRE_PRESETS`: summed index count / 3 of all meshes in `buildMonsterTireGroup(preset, 1, 'Tire_L')` equals `monsterTireTriangleCount(preset)`
  - imports via `../src/cars/index.ts` (proves the export)
- [ ] **Step 2:** `node --import tsx --test test/monster-tire.test.ts`. Expected: PASS (code already copied; if the export is missing it fails on import).
- [ ] **Step 3: Commit** `feat(cars): monster tire from threejs-khr-garage`

### Task 3: Door cutter chain

**Files:**
- Create: `src/cars/garage/doorCutter.ts`, `src/cars/garage/paintSegmenter.ts`, `src/cars/garage/meshDecimator.ts` (copied; imports already converted to `.ts`)
- Modify: `src/cars/index.ts` (append `export * from "./garage/doorCutter.ts";`)
- Test: `test/door-cutter.test.ts`

**Interfaces:**
- Produces: `cutConcaveDoorProfileZY(...)`, `hasInteriorGeometryBehindAperture(...)`, `DoorCutResult`, `SideDoorRole`, and the `DOOR_*`/`SEAM_WELD_*` constants, exactly as in the garage source.

- [ ] **Step 1: Fix the 6 TS2322 errors** in `doorCutter.ts:865` and `paintSegmenter.ts:174,669,785,1341,1655` (+1679): replace `as THREE.BufferGeometry & { boundsTree?: MeshBVH }` with `as unknown as { boundsTree?: MeshBVH }`.
- [ ] **Step 2:** `npx tsc --noEmit`. Expected: exit 0, no output.
- [ ] **Step 3: Write the test** `test/door-cutter.test.ts`: for each id in `COMPILER_CONFORMANCE_CASES` (from `test/garage-compiler-fingerprint.ts`), build the rig and assert the exported door-cut entry point returns without throwing and yields finite vertex positions. Read `doorCutter.ts`'s exported signature first; call it the way `threejs-khr-garage/src/engine/paintVehicleRig.ts` does.
- [ ] **Step 4:** `node --import tsx --test test/door-cutter.test.ts`. Expected: PASS for every preset.
- [ ] **Step 5: Commit** `feat(cars): door cutter + paint segmenter from threejs-khr-garage`

### Task 4: Full suite + published output

**Files:** none new.

- [ ] **Step 1:** `npm test`. Expected: all pass, including the existing `garage-compiler-conformance.test.ts`.
- [ ] **Step 2:** `npm run test:dist`. Expected: build succeeds, `dist-exports.test.mjs` passes.
- [ ] **Step 3:** `grep -rnE "['\"]\.{1,2}/[^'\"]*\.tsx?['\"]" dist --include=*.d.ts --include=*.js`. Expected: no output (all rewritten to `.js`).
- [ ] **Step 4:** In a temp dir, `npm pack` the worktree, install it into a scratch project with `moduleResolution: nodenext`, and `tsc --noEmit` a file that does `import { buildMonsterTireGroup } from '@pinkaphant/kolmo/cars'`. Expected: exit 0.
- [ ] **Step 5: Commit** `build: .ts import specifiers with rewriteRelativeImportExtensions`

### Task 5: Wheel Lab on the Hub site

**Files:**
- Create: `site/wheel-lab.html`, `site/src/WheelLab.tsx` (copied; imports `../../src/cars/garage/monsterTire.ts`)
- Modify: `vite.site.config.ts` (add `build.rollupOptions.input = { main: 'site/index.html', wheelLab: 'site/wheel-lab.html' }` as absolute paths via `resolve(__dirname, ...)`)

- [ ] **Step 1:** `npm run site:build`. Expected: `dist-site/wheel-lab.html` exists.
- [ ] **Step 2:** `npm run site:dev`, open `/wheel-lab.html` in the browser pane, switch presets and lug styles. Expected: two tires render, tri count label updates, no console errors. Screenshot.
- [ ] **Step 3: Commit** `feat(site): Wheel Lab page`
