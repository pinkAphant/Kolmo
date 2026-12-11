# threejs-khr-* to Kolmo Authoring Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate the proven authoring and CAD capabilities of the eight `threejs-khr-*` workbenches into canonical, tested `@pinkaphant/kolmo` modules while leaving each workbench UI functional through compatibility adapters.

**Architecture:** Kolmo owns a small pure Three.js CAD kernel plus explicit domain compilers; `@khr3/core` remains the sole owner of KHR glTF physics serialization/loading, and Kolmo runtime remains separate from authoring. Each migration is a strangler vertical slice: preserve semantic behavior, move code and tests, expose a package subpath, convert the donor to an adapter, then delete the donor duplicate. No universal scene graph, universal rig, runtime physics rewrite, or UI big-bang is part of this plan.

**Tech Stack:** Node `>=22`, TypeScript `5.8.3`, ESM, Three.js `0.184.0`, `@khr3/core@0.3.3`, `@pinkaphant/ecctrl@2.0.4-beta.18`, Rapier `0.19.2`, Vite library builds, Node `node:test`, Zustand only in scene/UI adapters, Zod authoring contracts.

## Global Constraints

- Destination repository: `pinkAphant/Kolmo`; package: `@pinkaphant/kolmo`.
- Execute in a clean worktree created with `superpowers:using-git-worktrees`; do not overwrite the current Kolmo `dist-site` edits or any dirty donor work.
- Preserve right-handed SI metres, `+Y` up, `+Z` forward, and `[1,1,1]` baked node scale.
- Use ESM imports with `.js` suffixes inside Kolmo source and tests.
- `/cad` and domain compiler entries must import under headless Node. No React, R3F, Zustand, DOM access at module scope, Rapier world, `useFrame`, or simulation loop in those entries.
- `@khr3/core` owns `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, sockets, joints, export, load, and validation. Do not fork those schemas or exporters.
- `ecctrl` owns runtime wheel/propeller forces. Flight mixers, ballistics, melee contact, buoyancy frame loops, audio, VFX, and React scenes are not CAD and are not moved into `/cad`.
- Preserve current behavior before refactoring algorithms. Golden changes require an explicit reviewed reason; never regenerate goldens merely to make a migration pass.
- Compare semantic fingerprints—parts, bounds, triangle counts, sockets, bodies, colliders, joints, mass, inertia, tune—not GLB bytes, timestamps, UUIDs, or exporter ordering.
- Every domain slice ends with green Kolmo tests, green donor tests, `typecheck`, `build`, and `test:dist`. Run `site:build` before the final cutover.
- Do not publish npm packages, deploy Workers, commit, push, or reset existing work without the owner's explicit execution approval. Commit blocks below are for the approved execution phase.
- Package budgets in `test/package-contents.test.ts` remain enforced: fewer than 500 packed entries, packed size at most 16 MiB, unpacked size at most 48 MiB, no individual unallowlisted asset over 1 MiB.
- Each task is an independently reviewable PR. Do not batch all domains into one migration PR.

## Evidence and Donor Priorities

Observed locally on 2026-12-10:

| Donor | Local behavioral evidence | Migration decision |
|---|---:|---|
| `threejs-khr-melee` | 10/10 passing | First vertical: compact pure CAD, 13 presets, principal inertia, plane clipping, grip sockets, KHR round-trip. |
| `threejs-khr-marina` | 30/30 passing | Best modular base for lattice, profiles, shells, finalization, diagnostics; then migrate all 12 vessel compilers and hydrostatic gates. |
| `threejs-khr-flight` | 7/7 passing | Best hull coverage, Z-fighting, collider-clearance, and six-archetype aircraft quality suite. |
| `threejs-khr-armory` | 4/4 passing | Rich extrusion/lathe/tube/spring hardware and articulated KHR assets; migrate after shared profile/mass APIs exist. |
| `threejs-khr-house` | 4/4 passing | Exact C12 recipes, import pivot preservation, auto-furnish, validated export; preserve its uncommitted pivot work. |
| `threejs-khr-body` | 9/9 passing | Strong but broad VRM/ragdoll/garment/project vertical; isolate its optional VRM dependency. |
| `threejs-khr-world` | 6/6 passing | Reuse scene runtime contracts; deduplicate world/water/car/house code by delegation rather than creating `world2`. |
| `threejs-khr-garage` | 0/5 passing | Its untracked conformance suite expects no `collisionGroups`, while current output adds `196605`. Kolmo's canonical garage conformance is 5/5. Start from Kolmo, port donor-only features selectively. |

Working-tree constraints observed:

- Kolmo `main` is three commits behind `origin/main` and has modified/deleted `dist-site` files.
- Garage has modified package/build files and untracked wheel-lab/conformance files.
- House has modified `src/engine/houseExporter.ts` and untracked `src/engine/importPivot.test.ts`.
- Melee has a staged `.DS_Store` deletion; leave it alone.

## Target File Structure

```text
Kolmo/src/
  cad/
    index.ts                 # deliberate public API; no ambiguous star exports
    types.ts                 # Vec2/Vec3/ShellFace/options/diagnostics
    lattice.ts               # dyadic macro/vertex snapping
    shape.ts                 # arbitrary-plane 2D contours/extrusion/slicing
    profiles.ts              # fillets, rounded/ellipse/NACA profiles, extrusion
    loft.ts                  # shared offsets, mitered frames, quad shells
    shells.ts                # lofted solids and cambered shells
    finalize.ts              # UVs, crease attributes, export preparation
    diagnostics.ts           # finite/manifold/winding/degenerate analysis
    mass.ts                  # polyhedral and composite mass properties
    clip.ts                  # non-destructive plane clipping/guillotine
    hardware.ts              # chamfer/lathe/ring/sweep/strut primitives
    surface.ts               # BVH surface snap and connected islands
    trace.ts                 # pure traced-shell state and compiler
    paint.ts                 # pure paint session, brush/fill/islands/undo
    doors.ts                 # concave cut, jambs, hinge solving
  cars/                     # existing public /cars API remains compatible
  melee/                    # pure presets, CAD, import, KHR compiler/exporter
  watercraft/               # pure vessels, hydrostatics, KHR compiler/exporter
  aircraft/                 # pure aircraft rigs, hull/aero CAD, KHR exporter
  armory/                   # pure weapon/ammo CAD and KHR exporters
  buildings/                # C12 recipes, geometry, import, validation, export
  characters/               # VRM/body/ragdoll/garment pure authoring
  scene/                    # optional /scene runtime adapter from world
  world/                    # reusable generation math re-exported by world.ts
```

Dependency direction is strictly:

```text
three + @khr3/core
        ↓
      /cad
        ↓
domain compilers → /authoring contracts
        ↓
donor adapters / Kolmo scene or game runtime
```

`/authoring` does not import domain compilers. `/watercraft` may import the existing pure `/water` solver. `/characters` alone may depend on optional `@pixiv/three-vrm`. No domain imports another domain's private source; cross-domain reuse goes through `/cad`, `/authoring`, or a public domain API.

## Shared Verification Commands

Run from `Kolmo` after every task:

```bash
npm run typecheck
npm test
npm run build
npm run test:dist
```

Expected: all commands exit `0`; `test:dist` includes every newly declared export.

Run the relevant donor suite after its adapter cutover:

```bash
# armory, body, garage, melee, world
npm test

# flight, house, marina (until their package test scripts are restored)
node --import tsx --test "src/**/*.test.ts"
```

Expected: the pre-migration counts remain green—armory 4, body 9, flight 7, house 4, marina 30, melee 10, world 6. Garage is gated by Kolmo's 5 conformance cases plus donor tests that are already green; its five stale golden failures are recorded separately and are not hidden.

---

### Task 1: Establish the CAD Package Boundary and Baseline Gate

**Files:**
- Create: `src/cad/types.ts`
- Create: `src/cad/index.ts`
- Create: `test/cad-package-contract.test.ts`
- Modify: `package.json` exports
- Modify: `vite.config.ts` library entries

**Interfaces:**
- Consumes: existing Three.js and `@khr3/core` peer dependencies.
- Produces: `@pinkaphant/kolmo/cad`; canonical `Vec2`, `Vec3`, `ShellFace`, `SharedCadOptions`, and `GeometryDiagnostics` types.

- [ ] **Step 1: Write the failing package contract**

```ts
// test/cad-package-contract.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { SHARED_GRID_STEPS_PER_M, snapVertexScalar } from "../src/cad/index.js";

test("CAD entry is headless and exposes exact dyadic snapping", () => {
    assert.equal(SHARED_GRID_STEPS_PER_M, 128);
    assert.equal(snapVertexScalar(1 / 1024 + 0.0001), 1 / 1024);
    assert.equal(typeof THREE.BufferGeometry, "function");
});
```

- [ ] **Step 2: Verify the test fails for the missing module**

Run: `node --import tsx --test test/cad-package-contract.test.ts`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/cad/index.js`.

- [ ] **Step 3: Add the canonical types and minimal entry**

```ts
// src/cad/types.ts
export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type ShellFace = readonly [Vec3, Vec3, Vec3] | readonly [Vec3, Vec3, Vec3, Vec3];

export interface SharedCadOptions {
    readonly flatShading?: boolean;
    readonly creaseDeg?: number;
    readonly edgeInkDeg?: number;
    readonly uvTileM?: number;
    readonly cornerRadiusM?: number;
    readonly cornerSegs?: number;
    readonly bevelM?: number;
    readonly seamGapM?: number;
    readonly rotate?: Vec3;
    readonly translate?: Vec3;
    readonly forceBoxUVs?: boolean;
}

export interface GeometryDiagnostics {
    readonly finite: boolean;
    readonly triangleCount: number;
    readonly signedVolume: number;
    readonly duplicateTriangleKeys: string[];
    readonly nonManifoldEdgeKeys: string[];
    readonly boundaryEdgeKeys: string[];
    readonly inconsistentOrientationEdgeCount: number;
    readonly degenerateTriangleCount: number;
}
```

```ts
// src/cad/index.ts
export type { GeometryDiagnostics, SharedCadOptions, ShellFace, Vec2, Vec3 } from "./types.js";
export { SHARED_GRID_STEPS_PER_M, VERTEX_LATTICE_STEPS_PER_M, snapVertexScalar } from "./lattice.js";
```

Create `src/cad/lattice.ts` as a direct move of marina's `src/engine/cad/lattice.ts`, retaining `@khr3/core` dyadic constants and the `2^-10 m` vertex lattice.

Add the package export:

```json
"./cad": {
  "types": "./dist/cad.d.ts",
  "import": "./dist/cad.js"
}
```

Add `cad: "src/cad/index.ts"` to Vite's `build.lib.entry`.

- [ ] **Step 4: Run the new test and baseline verification**

Run: `node --import tsx --test test/cad-package-contract.test.ts`
Expected: PASS, including exact `128` macro steps/m and `1024` vertex steps/m behavior.

Run all shared verification commands.
Expected: PASS; `@pinkaphant/kolmo/cad` appears in `test:dist` output and imports under Node.

- [ ] **Step 5: Commit the boundary**

```bash
git add package.json vite.config.ts src/cad test/cad-package-contract.test.ts
git commit -m "feat: establish shared CAD authoring entrypoint"
```

---

### Task 2: Make Kolmo's Green Garage Compiler Consume Canonical CAD

**Files:**
- Move: `src/cars/garage/shapeCad.ts` → `src/cad/shape.ts`
- Move: `src/cars/garage/cadLoft.ts` → `src/cad/loft.ts`
- Replace: `src/cars/garage/shapeCad.ts` with compatibility re-exports
- Replace: `src/cars/garage/cadLoft.ts` with compatibility re-exports
- Modify: `src/cad/index.ts`
- Create: `test/cad-garage-compatibility.test.ts`
- Test: `test/garage-compiler-conformance.test.ts`

**Interfaces:**
- Consumes: Kolmo's currently green `src/cars/garage` implementation, not garage's stale donor goldens.
- Produces: identical function identities through old garage paths and new `/cad` exports; unchanged `/cars` output.

- [ ] **Step 1: Add failing identity and behavior tests**

```ts
// test/cad-garage-compatibility.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { extrudeShapeOnPlane3D, buildMiteredQuadShellGeometry } from "../src/cad/index.js";
import { extrudeShapeOnPlane3D as garageExtrude } from "../src/cars/garage/shapeCad.js";
import { buildQuadShellGeometry as garageShell } from "../src/cars/garage/cadLoft.js";

test("garage compatibility paths reference the canonical CAD functions", () => {
    assert.equal(garageExtrude, extrudeShapeOnPlane3D);
    assert.equal(garageShell, buildMiteredQuadShellGeometry);
});
```

Run the test before changing `src/cad/index.ts`; expected FAIL because the two public exports do not exist.

- [ ] **Step 2: Move implementations and leave compatibility facades**

```ts
// src/cars/garage/shapeCad.ts
export * from "../../cad/shape.js";
```

```ts
// src/cars/garage/cadLoft.ts
export * from "../../cad/loft.js";
```

Add explicit public aliases without colliding with marina-style operations:

```ts
// src/cad/index.ts (additional exports)
export {
    createShapeFromContours2D,
    extrudeCoplanarPolygon3D,
    extrudeShapeOnPlane3D,
    filletPolygon2D as filletSheetPolygon2D,
    makePlaneBasis3D,
    sliceTrianglesAtCoord,
    triangulateCoplanarShapeToFaces3D,
} from "./shape.js";
export {
    SpatialVertexIndex,
    buildArchStripSolid,
    buildLoftedCenterSolid,
    buildMiteredQuadFrame,
    buildQuadShellGeometry as buildMiteredQuadShellGeometry,
    buildSharedShellOffsetMap,
    mirrorFaceX,
    mirrorFacesX,
    translateFaces,
} from "./loft.js";
```

Keep `src/cars/garage/cad/cadOps.ts` and all existing garage imports pointed at the compatibility facades in this task. Do not mix in donor `vehicleBuilder`, `doorCutter`, or golden regeneration.

- [ ] **Step 3: Prove canonical garage behavior is unchanged**

Run: `node --import tsx --test test/cad-garage-compatibility.test.ts test/garage-compiler-conformance.test.ts`
Expected: 2 compatibility assertions plus all 5 garage compiler/export cases PASS with the existing Kolmo golden file unchanged.

Run all shared verification commands.
Expected: PASS.

- [ ] **Step 4: Commit the deduplication**

```bash
git add src/cad src/cars/garage test/cad-garage-compatibility.test.ts
git commit -m "refactor: canonicalize garage sheet and loft CAD"
```

---

### Task 3: Port Marina's Modular CAD Core and Quality Diagnostics

**Files:**
- Create from marina `src/engine/cad/`: `options.ts`, `diagnostics.ts`, `profiles.ts`, `shells.ts`, `finalize.ts`, `hardware.ts` under `src/cad/`
- Modify: `src/cad/types.ts`, `src/cad/index.ts`
- Create: `test/cad-core.test.ts`
- Modify: `test/cad-package-contract.test.ts`

**Interfaces:**
- Consumes: Task 1 lattice and Task 2 sheet/loft modules.
- Produces: `analyzeGeometry`, `ensureOutwardWinding`, `filletPolygon2D`, `roundedRectProfile`, `ellipseProfile`, `naca00Profile`, `extrudeProfile`, `buildLoftedSolid`, `buildCamberedSailGeometry`, `finalizeCadGeometry`, `prepareRootForGltfExport`, and hardware primitives with their current donor semantics.

- [ ] **Step 1: Write failing core operation tests**

```ts
// test/cad-core.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { analyzeGeometry, ensureOutwardWinding, extrudeProfile, filletPolygon2D } from "../src/cad/index.js";

test("diagnostics detects and repairs a reversed closed box", () => {
    const geometry = new THREE.BoxGeometry(1, 2, 3);
    const index = geometry.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
        const second = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, second);
    }
    assert.ok(analyzeGeometry(geometry).signedVolume < 0);
    ensureOutwardWinding(geometry);
    const result = analyzeGeometry(geometry);
    assert.ok(result.signedVolume > 0);
    assert.equal(result.finite, true);
    assert.equal(result.inconsistentOrientationEdgeCount, 0);
    geometry.dispose();
});

test("profile fillets are deterministic and extrusion is finite", () => {
    const points = filletPolygon2D([[0, 0], [1, 0], [1, 1], [0, 1]], 0.1, 3);
    assert.ok(points.length > 4);
    const geometry = extrudeProfile(points, [], 0.2, "XY");
    const result = analyzeGeometry(geometry);
    assert.equal(result.finite, true);
    assert.ok(result.triangleCount > 0);
    geometry.dispose();
});
```

The call above intentionally uses marina's existing positional signature `extrudeProfile(contour, holes, depthM, plane)`; do not redesign the donor API in this task.

Run: `node --import tsx --test test/cad-core.test.ts`
Expected: FAIL on missing exports.

- [ ] **Step 2: Move the small marina modules without their vessel dependencies**

Copy the implementations and convert all relative imports to `.js` Kolmo paths. Merge `Vec2`, `Vec3`, and `ShellFace` with Task 1 types instead of redefining incompatible versions. Keep material palettes and vessel builders out of `/cad`.

Public naming must avoid the garage collision:

```ts
// src/cad/index.ts (additional exports)
export { analyzeGeometry, ensureOutwardWinding } from "./diagnostics.js";
export { DEFAULT_CAD_OPTIONS, resolveCadOptions } from "./options.js";
export { ellipseProfile, extrudeProfile, filletPolygon2D, naca00Profile, roundedRectProfile } from "./profiles.js";
export { buildCamberedSailGeometry, buildLoftedSolid } from "./shells.js";
export { applyBoxUVs, applyCadCreaseAttributes, finalizeCadGeometry, prepareRootForGltfExport } from "./finalize.js";
export {
    makeChamferBox,
    makeHelmWheelGeometry,
    makeLathe,
    makeNacaFoil,
    makeRing,
    makeSweptTube,
    makeTaperedStrut,
} from "./hardware.js";
```

Do not change the marina defaults (`0.48 m` UV tiles, `34°` smooth crease, `18°` ink crease, `3` fillet segments). Garage compatibility wrappers retain their own defaults.

- [ ] **Step 3: Run core and all regression suites**

Run: `node --import tsx --test test/cad-core.test.ts test/cad-garage-compatibility.test.ts test/garage-compiler-conformance.test.ts`
Expected: all PASS; garage fingerprints remain unchanged.

Run all shared verification commands and marina's original 30-test suite.
Expected: all PASS before the donor imports are switched in Task 5.

- [ ] **Step 4: Commit the CAD core**

```bash
git add src/cad test/cad-core.test.ts test/cad-package-contract.test.ts
git commit -m "feat: add reusable CAD profiles shells and diagnostics"
```

---

### Task 4: Migrate Shared Mass/Clipping and the Complete Melee Vertical

**Files:**
- Create: `src/cad/mass.ts` from melee `src/cad/polyhedralInertia.ts`
- Create: `src/cad/clip.ts` from generic clipping in melee `src/import/assetTools.ts`
- Create: `src/melee/{index.ts,types.ts,presets.ts,frame.ts,geometryUtils.ts,kolmoMelee.ts,materials.ts,buildMeleeWeapon.ts,import.ts,exporter.ts}`
- Create: `test/melee-compiler.test.ts` from melee `src/cad/melee.test.ts`
- Modify: `package.json`, `vite.config.ts`, `src/cad/index.ts`
- Modify in donor: `threejs-khr-melee/package.json`, `src/store/useMeleeStore.ts`, CAD/import files become adapters

**Interfaces:**
- Consumes: `/cad` diagnostics/finalize and `@khr3/core` `jacobiPrincipalInertia`, `exportKhrGlb`, `loadKhrGlb`.
- Produces: `computeSignedGeometryVolume`, `computePolyhedralMassProperties`, `clipGeometryBelowPlane`, `clipSceneBelowY`; public `/melee` exports `MELEE_PRESETS`, `defaultPrimaryHand`, `defaultOffHand`, `buildMeleeWeapon`, `buildReplacementGrip`, `buildAttachmentSockets`, `exportMeleeKhrGlb`, and import/guillotine helpers.

- [ ] **Step 1: Move the 10 donor tests into Kolmo before implementation**

Create `test/melee-compiler.test.ts` with the donor assertions unchanged: 13 presets, SI bounds, unit scales, flush collars, all palm/finger sockets, positive signed volume, principal inertia triangle inequality, non-destructive clipping, GLB body/collider/socket round-trip. Change imports to the proposed `src/melee` and `src/cad` paths.

Run: `node --import tsx --test test/melee-compiler.test.ts`
Expected: FAIL because `/melee` and mass/clip modules do not exist.

- [ ] **Step 2: Extract generic mass and plane clipping**

Use the donor's exact tetrahedral covariance and Jacobi diagonalization. The shared API requires an explicit density policy; melee's name-based density inference stays in `src/melee/buildMeleeWeapon.ts`:

```ts
// src/cad/mass.ts public signature
export function computePolyhedralMassProperties(
    root: THREE.Object3D,
    densityResolver: (mesh: THREE.Mesh) => number,
): PolyhedralMassResult;
```

The melee caller is:

```ts
const properties = computePolyhedralMassProperties(root, inferMeleeMaterialDensity);
```

Move `clipGeometryBelowPlane` and its attribute-preserving triangle clipping into `/cad/clip.ts`. Keep `clipSceneBelowY` as the scene-level compatibility operation and preserve restore-on-error behavior.

- [ ] **Step 3: Move pure melee code and separate presets from Zustand**

Move `MELEE_PRESETS`, `MeleePreset`, `defaultPrimaryHand`, and `defaultOffHand` from `src/store/useMeleeStore.ts` into `src/melee/presets.ts`. The donor store imports them from `@pinkaphant/kolmo/melee`; no Zustand store enters Kolmo's compiler entry.

```ts
// src/melee/index.ts
export { buildAttachmentSockets, buildMeleeWeapon, buildReplacementGrip, MELEE_FINGER_SOCKET_NAMES } from "./buildMeleeWeapon.js";
export { exportMeleeKhrGlb } from "./exporter.js";
export { MELEE_PRESETS, defaultOffHand, defaultPrimaryHand, type MeleePreset } from "./presets.js";
export type { FingerPoints, HandGrip, KolmoParams, MeleeManifest, WeaponKind } from "./types.js";
```

Add `/melee` to `package.json` and Vite using the same export pattern as `/cad`.

- [ ] **Step 4: Verify the first complete vertical**

Run: `node --import tsx --test test/melee-compiler.test.ts test/cad-core.test.ts`
Expected: all 10 migrated melee tests and CAD core tests PASS.

Run all shared verification commands.
Expected: PASS; `@pinkaphant/kolmo/melee` imports from built `dist` under Node.

- [ ] **Step 5: Convert the donor to adapters and delete duplicates**

Pin the donor to the Kolmo version containing `/melee`. Replace moved donor modules with named re-exports from `@pinkaphant/kolmo/melee` and `@pinkaphant/kolmo/cad`; retain its React components, physics smash lab, store, and controls. Restore a conventional donor script:

```json
"test": "node --import tsx --test \"src/**/*.test.ts\""
```

Run donor `npm test` and `npm run lint`.
Expected: 10/10 tests PASS and TypeScript exits `0`, with no local copies of migrated CAD/mass/clip implementations.

- [ ] **Step 6: Commit Kolmo and donor separately**

```bash
git add package.json vite.config.ts src/cad src/melee test/melee-compiler.test.ts
git commit -m "feat: migrate melee CAD compiler and shared mass clipping"

# in threejs-khr-melee after installing the verified Kolmo release
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo melee authoring APIs"
```

---

### Task 5: Migrate the Watercraft Compiler Without Moving the Marina Runtime

**Files:**
- Create: `src/watercraft/index.ts`
- Move pure donor modules: `engine/vessels/**`, `engine/{vesselPhysics.ts,hydroRudder.ts,mass.ts,khrAuthoring.ts,manifest.ts}` → `src/watercraft/`
- Create: `test/watercraft-compiler.test.ts` from marina `src/engine/vessels/geometryIntegrity.test.ts`
- Modify: `package.json`, `vite.config.ts`
- Modify donor: marina engine files become adapters; React components stay local

**Interfaces:**
- Consumes: `/cad`, existing pure `@pinkaphant/kolmo/water` `Submerged` and `cellSubmerged`.
- Produces: `/watercraft` exports `VESSEL_IDS`, `VESSEL_CATALOG`, `createVesselRig`, `disposeVesselRig`, `equilibriumLocalWaterline`, `rigHydroCells`, `computeSingleRudderLocalForce`, `exportAndValidateVesselKhrGlb`, `createAssemblyManifest`, `serializeAssemblyManifest`, and all vessel rig/spec types.

- [ ] **Step 1: Move the 30-test marina suite and verify red**

Copy the geometry/manifold/hydrostatic assertions into `test/watercraft-compiler.test.ts` and point them at `src/watercraft` plus Kolmo's existing `src/water`.

Run: `node --import tsx --test test/watercraft-compiler.test.ts`
Expected: FAIL on missing watercraft modules.

- [ ] **Step 2: Move only pure authoring and hydrostatic code**

Move all 12 vessel builders and their `VesselRig` contracts. Replace marina `src/engine/cad/*` imports with Kolmo `/cad` relative imports. Keep `Ocean.tsx`, `Watercraft.tsx`, boarding, input, camera, launch ramp, replay UI, and all `useFrame` code in the donor.

```ts
// src/watercraft/index.ts
export { VESSEL_CATALOG, VESSEL_IDS, createVesselRig, disposeVesselRig } from "./vessels/registry.js";
export { exportAndValidateVesselKhrGlb, type KhrVesselGateReport } from "./khrAuthoring.js";
export { equilibriumLocalWaterline, rigHydroCells } from "./vesselPhysics.js";
export { computeSingleRudderLocalForce } from "./hydroRudder.js";
export { createAssemblyManifest, serializeAssemblyManifest } from "./manifest.js";
export type { VesselId, VesselLoadout, VesselRig, VesselSpec } from "./vessels/types.js";
```

Move `downloadAssemblyManifest` to a donor UI helper because it touches `document`, `Blob`, and `URL`.

- [ ] **Step 3: Verify all watercraft behavior**

Run: `node --import tsx --test test/watercraft-compiler.test.ts`
Expected: all 30 assertions PASS, including every vessel's finite/outward geometry, 12° roll-righting stability, rudder sign, and sailboat/classic trim/freeboard.

Add one export test for `speed` asserting `KhrVesselGateReport.valid === true`, at least one dynamic body/collider/thruster, and a finite equilibrium waterline. Run all shared verification commands.

- [ ] **Step 4: Convert marina to the public package**

Pin `@pinkaphant/kolmo` to the version containing `/watercraft`, replace migrated files with re-exports, restore the `test` script, and delete duplicate CAD/vessel implementations only after tests pass.

Run donor `node --import tsx --test "src/**/*.test.ts" && npm run typecheck && npm run build`.
Expected: 30/30 PASS; typecheck and production build PASS.

- [ ] **Step 5: Commit both sides**

```bash
git add package.json vite.config.ts src/watercraft test/watercraft-compiler.test.ts
git commit -m "feat: migrate watercraft compilers and hydrostatic gates"

# in threejs-khr-marina
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo watercraft authoring APIs"
```

---

### Task 6: Migrate Aircraft CAD, Hull Coverage, and KHR Export

**Files:**
- Create: `src/aircraft/{index.ts,vehicleSpecs.ts,vehicleBuilder.ts,glbExporter.ts,glbValidation.ts,nozzleGeometry.ts}`
- Move: flight `src/engine/cad/**` → `src/aircraft/cad/`
- Move: flight `src/engine/archetypes/**` → `src/aircraft/archetypes/`
- Move pure shared candidates only after Task 7 characterization: `cadLoft.ts`, `massInertia.ts`, `wheelMaker.ts`
- Create: `test/aircraft-compiler.test.ts` from flight `src/engine/cad/cadQuality.test.ts`
- Modify: `package.json`, `vite.config.ts`

**Interfaces:**
- Consumes: `/cad`, `/cars` only for explicitly public shared wheel/tune contracts, `@khr3/core` flight/drone types.
- Produces: `/aircraft` `ARCHETYPE_SPECS`, `DEFAULT_LOADOUT`, `buildProceduralVehicle`, `exportVehicleGlb` (also exported as `exportAircraftGlb`), `validateFlightKhrBuffer`, all six archetype builders and rig types.

- [ ] **Step 1: Port the seven flight tests and verify red**

Copy the complete quality suite, including RGB555 endpoint checks, triangle budgets, `_cadBary`/`_cadEdge`, zero coplanar overlaps, unified hull coverage, required structural parts, and 15 mm collider clearance. Point imports at `src/aircraft`.

Run: `node --import tsx --test test/aircraft-compiler.test.ts`
Expected: FAIL on missing aircraft modules.

- [ ] **Step 2: Move the compiler with its domain-specific CAD intact**

Keep `cadAeroParts.ts`, `cadHull.ts`, and `buildContext.ts` aircraft-specific. Route generic operations through `/cad`; retain flight's exact `qMm`, hull station, NACA, De Laval, rotor, and oleo behavior. Do not replace flight's hull implementation with garage's merely because names match.

```ts
// src/aircraft/index.ts
export { ARCHETYPE_SPECS, DEFAULT_LOADOUT } from "./vehicleSpecs.js";
export { buildProceduralVehicle, type BuiltVehicleRig, type VacantSocketPreview } from "./vehicleBuilder.js";
export { exportVehicleGlb, exportVehicleGlb as exportAircraftGlb } from "./glbExporter.js";
export { validateFlightKhrBuffer } from "./glbValidation.js";
export type { VehicleArchetypeId, VehicleLoadout } from "./vehicleSpecs.js";
```

Keep `singleMainRotorMixer.ts`, flight controls, test-pad React scenes, thruster VFX, and runtime aerodynamics in the donor/runtime owner. They are not compiler dependencies.

- [ ] **Step 3: Verify the six archetypes and package**

Run: `node --import tsx --test test/aircraft-compiler.test.ts`
Expected: 7/7 PASS and every archetype exports a valid GLB.

Run all shared verification commands.
Expected: PASS; `/aircraft` imports from built package under Node.

- [ ] **Step 4: Convert flight to adapters**

Pin the new Kolmo version, re-export migrated engine APIs, restore the `test` script, and leave flight runtime/UI modules local.

Run donor `node --import tsx --test "src/**/*.test.ts" && npm run lint && npm run build`.
Expected: 7/7 PASS; typecheck and build PASS.

- [ ] **Step 5: Commit both sides**

```bash
git add package.json vite.config.ts src/aircraft test/aircraft-compiler.test.ts
git commit -m "feat: migrate aircraft CAD and KHR compiler"

# in threejs-khr-flight
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo aircraft authoring APIs"
```

---

### Task 7: Consolidate Divergent Surface CAD and Port Garage-Only Door Cutting

**Files:**
- Create: `src/cad/{surface.ts,trace.ts,paint.ts,doors.ts}`
- Create: `src/cad/materials.ts` for shared RGB555 quantization/crease helpers only
- Move pure logic from garage/flight `bvhSurfaceSnap.ts`, `traceMath.ts`, `shellTracer.ts`, `paintSegmenter.ts`, `meshDecimator.ts`, `massInertia.ts`
- Move: garage `doorCutter.ts` → `src/cad/doors.ts`
- Modify: `src/cars/garage`, `src/aircraft`, `src/melee` compatibility imports
- Create: `test/cad-surface.test.ts`, `test/cad-doors.test.ts`, `test/cad-drift-fingerprint.ts`

**Interfaces:**
- Consumes: now-coexisting garage and aircraft compilers, plus their divergent donor implementations.
- Produces: shared pure trace/paint/BVH/decimation/door operations; vehicle-specific semantic tagging and `compileTracedShellToVehicleRig` remain in domain adapters.

- [ ] **Step 1: Characterize both divergent implementations before selecting code**

Create a fingerprint helper that records function outputs for the same inputs from garage and flight: snapped vertices, shared shell offsets, open ring edges, painted triangle assignments, decimated triangle counts, mass/CoM/inertia. Include known divergences—paint files have substantial drift and shell tracers differ—so neither implementation is silently overwritten.

```ts
export interface CadDriftFingerprint {
    readonly source: "garage" | "flight";
    readonly sharedOffsets: readonly number[];
    readonly openEdges: readonly string[];
    readonly paintedFaceIds: readonly number[];
    readonly decimatedTriangles: number;
    readonly mass: readonly number[];
}
```

Run the fingerprint script against both donors and store reviewed JSON fixtures under `test/fixtures/cad-drift/`. Expected: differences are displayed and classified as intentional domain behavior or merge candidates before source moves.

- [ ] **Step 2: Move exact duplicates and isolate domain policies**

Move byte-identical `bvhSurfaceSnap.ts` and `traceMath.ts` first. For `shellTracer.ts` and `paintSegmenter.ts`, extract the common state/geometry algorithms, then retain domain functions for wheel detection, procedural import presets, KHR vehicle ingestion, and vehicle-rig compilation.

Keep these policies out of `/cad`:

```ts
// Domain adapter, not shared CAD
compileTracedShellToVehicleRig(...)
autoDetectWheelIslands(...)
buildProceduralImportStarter(...)
ingestUniversalGarageFile(...)
```

Shared `applyBoxUVs` requires the caller's tile size; garage passes `0.55`, marina `0.48`, house `1.0`. Shared RGB555 quantization requires explicit `spread`; no domain default is silently changed.

- [ ] **Step 3: Port garage-only concave door operations**

Move `cutConcaveDoorProfileZY`, `hasInteriorGeometryBehindAperture`, `buildDoorCutJambGeometries`, and `solveLowerPillarDoorHinge` with their `64 mm` jamb, `140 mm` outer-skin depth gate, `1024` seam-weld steps/m, earcut triangulation, and BVH checks intact. Replace the car-only role union with a generic string only at the shared boundary; preserve the original union in the garage adapter.

Add tests for concave aperture triangulation, no-interior miter behavior, hinge placement on the lower pillar, finite jamb geometry, and unchanged door cut fingerprints. Do not concurrently redesign Kolmo's existing procedural door builder; first expose the imported/painted vehicle path through `src/cars/garage/paintVehicleRig.ts`.

- [ ] **Step 4: Run cross-domain regression gates**

Run: `node --import tsx --test test/cad-surface.test.ts test/cad-doors.test.ts test/aircraft-compiler.test.ts test/garage-compiler-conformance.test.ts`
Expected: all PASS, garage goldens unchanged, all six aircraft quality gates unchanged.

Run all shared verification commands, then garage/flight donor suites. Expected: no new failure; the five known stale garage golden diffs remain isolated from this change.

- [ ] **Step 5: Commit the surface consolidation**

```bash
git add src/cad src/cars/garage src/aircraft test/cad-surface.test.ts test/cad-doors.test.ts test/cad-drift-fingerprint.ts test/fixtures/cad-drift
git commit -m "feat: unify traced painted and concave-cut CAD operations"
```

---

### Task 8: Migrate Armory Hardware CAD and Articulated Exporters

**Files:**
- Create: `src/armory/{index.ts,types.ts,weaponSpecs.ts,materials.ts,proceduralGeometry.ts,jointGraph.ts,glbPhysicsExporter.ts,assemblyVerifier.ts}`
- Move: armory `src/engine/parts/**` → `src/armory/parts/`
- Move reusable operations: `parts/cadKernel.ts` → `/cad` profile/hardware functions; `orthoExtruder.ts` loop operations → `/cad/profiles.ts`
- Keep domain-specific: `src/armory/{orthoExtruder.ts,meshSegmenter.ts,bvhExploder.ts}`
- Create: `test/armory-compiler.test.ts` from armory `src/engine/armory.test.ts`
- Modify: `package.json`, `vite.config.ts`

**Interfaces:**
- Consumes: `/cad` extrusion, lathe, sweep, mass, clipping, diagnostics.
- Produces: `/armory` `WEAPON_ARCHETYPES`, `DEFAULT_LOADOUT`, `DEFAULT_TUNING`, `buildWeaponRig`, `buildWeaponKhrGlbBuffer`, `exportWeaponKhrGlb`, `buildAmmoLodsGlbBuffer`, `buildTaggedExternalKhrGlbBuffer`, `exportCustomCadGlb`, and schema types.

- [ ] **Step 1: Port the four armory tests and verify red**

Copy all seven archetype SI/unit-scale/finite-geometry assertions, analytic box/cylinder/capsule inertia checks, KHR joint/socket round-trips, and the fixed 240 Hz determinism test. Move only the deterministic `simSolver.ts` needed by that test into `src/armory/simSolver.ts`; do not move React ballistics or audio.

Run: `node --import tsx --test test/armory-compiler.test.ts`
Expected: FAIL on missing armory modules.

- [ ] **Step 2: Split generic CAD from weapon assembly**

Move `sanitizeAndBoxProjectGeometry`, profile extrusion with holes, safe lathe, hollow tube, strut, turned knob, and helical spring into the appropriate `/cad` modules with explicit options. Keep rail, fire-control, magazine, optic, weapon-role, and joint semantics in `/armory`.

Preserve `proceduralGeometry.ts` as a facade over the existing `parts/` modules rather than growing another 2,000-line implementation. Keep its exported `BuiltWeaponRig`, `buildWeaponRig`, LOD chain, and imported-segment APIs compatible.

- [ ] **Step 3: Verify all armory behavior and exports**

Run: `node --import tsx --test test/armory-compiler.test.ts`
Expected: 4/4 PASS; all seven archetypes contain a `Receiver`, at least four joints, `IK_Palm_Primary`, and `Socket_Muzzle` after `loadKhrGlb`; deterministic sim states match exactly.

Run all shared verification commands.
Expected: PASS, including `/armory` dist import and package budgets.

- [ ] **Step 4: Convert armory to adapters and commit**

Pin Kolmo, replace migrated donor files with re-exports, retain workbench UI and live runtime, then run donor `npm test && npm run lint && npm run build`. Expected: 4/4 PASS and clean build.

```bash
git add package.json vite.config.ts src/cad src/armory test/armory-compiler.test.ts
git commit -m "feat: migrate armory CAD and articulated asset compilers"

# in threejs-khr-armory
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo armory authoring APIs"
```

---

### Task 9: Migrate C12 Buildings, Import Pivot, Validation, and Auto-Furnish

**Files:**
- Create: `src/buildings/index.ts`
- Move pure house engine modules: `houseRecipes.ts`, `recipeFiles.ts`, `c12Geometries.ts`, `geometryTransforms.ts`, `importValidation.ts`, `physicsManifest.ts`, `houseValidation.ts`, `houseExporter.ts`, `autoFurnishEngine.ts`, `glbPropLoader.ts`, `glbCatalog.ts`, `asyncOperations.ts`, `dispose.ts`
- Move: `src/engine/cad/*` → shared `/cad` only where behavior is generic; otherwise `src/buildings/cad/`
- Create: `test/buildings-compiler.test.ts` from house's four tests
- Modify: `package.json`, `vite.config.ts`, `src/world.ts` only for explicit public recipe interoperability

**Interfaces:**
- Consumes: `@khr3/c12@0.4.2`, `/cad`, `/authoring` schemas.
- Produces: `/buildings` recipe parse/serialize/snap, C12 geometry library, `normalizeImportedHouseScene`, `exportC12HouseGlb`, `exportImportedHouseGlb`, `validateLoadedHouseBundle`, `inspectGlbKhrMetadata`, auto-furnish solver, and recipe/schema types.

- [ ] **Step 1: Preserve the dirty donor state and port its four tests**

Include the uncommitted `normalizeImportedHouseScene` pivot fix and `importPivot.test.ts` exactly as found; do not reset or overwrite them. Move the catalog 3,268-model filtering, non-overlapping auto-furnish, recipe/prop/joint round-trip, and edge-pivot assertions into Kolmo.

Run: `node --import tsx --test test/buildings-compiler.test.ts`
Expected: FAIL on missing building modules.

- [ ] **Step 2: Move pure building authoring and separate browser APIs**

Move exact C12 coordinates and decimal integer strings unchanged. Keep localStorage downloads, `window.khrHouse`, React stores, walk mode, and WebMCP registration in the donor adapter. Pure recipe parsing/validation and GLB export belong in `/buildings`.

```ts
// src/buildings/index.ts
export { deserializeHouseRecipe, serializeHouseRecipe, HOUSE_PRESET_RECIPES } from "./houseRecipes.js";
export { createC12GeometryLibrary, createParametricCutoutWallGeo } from "./c12Geometries.js";
export { exportC12HouseGlb, exportImportedHouseGlb, inspectGlbKhrMetadata, normalizeImportedHouseScene } from "./houseExporter.js";
export { validateLoadedHouseBundle, HouseExportValidationError } from "./houseValidation.js";
export { autoFurnishFloorplan } from "./autoFurnishEngine.js";
```

The exported solver is the donor's existing `autoFurnishFloorplan`; preserve its options/result contract and seeded RNG behavior unchanged.

- [ ] **Step 3: Verify building behavior and compatibility**

Run: `node --import tsx --test test/buildings-compiler.test.ts test/house-pads.test.ts`
Expected: all four migrated house tests and existing Kolmo house-pad tests PASS; a plain glTF door retains its edge pivot at `x=-1.5` after 3 m normalization.

Run all shared verification commands.
Expected: PASS; `/buildings` imports headlessly and no C12 float approximation enters recipe JSON.

- [ ] **Step 4: Convert house to adapters and commit**

Pin Kolmo, re-export migrated engine functions, retain the UI/store/Walk/WebMCP shell, restore `test` and browser-test scripts, then run donor unit tests, typecheck, build, and its existing Chromium suite.

Expected: 4/4 Node tests PASS, browser downloads/uploads/WebMCP/export checks remain green.

```bash
git add package.json vite.config.ts src/cad src/buildings src/world.ts test/buildings-compiler.test.ts
git commit -m "feat: migrate C12 building authoring and validated export"

# in threejs-khr-house, preserving the existing pivot change
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo building authoring APIs"
```

---

### Task 10: Migrate Character Authoring with an Optional VRM Boundary

**Files:**
- Create: `src/characters/index.ts`
- Move pure body modules: `people/**`, `garment/**`, `anthropometrics.ts`, `bodyImporter.ts`, `bodyExporter.ts`, `vrmSkeleton.ts`, `springBoneSolver.ts`, `skinToRigidRagdoll.ts`, `ikSolver.ts`, `fingerPoser.ts`, `locomotionClips.ts`, `prosthetics.ts`, `wearableImporter.ts`, `bvhImporter.ts`, `bodyProject.ts`
- Create: `src/characters/projectDocument.ts` for pure V2 serialization/validation split from IndexedDB/localStorage
- Create: `test/characters-compiler.test.ts` from body's nine tests
- Modify: `package.json`, `vite.config.ts`

**Interfaces:**
- Consumes: `/cad`, `@khr3/body`, optional `@pixiv/three-vrm`, existing Rapier peer only where ragdoll metadata requires it.
- Produces: `/characters` procedural person generation/export, VRM import/export, BVH retargeting, ragdoll partition, two-bone IK, spring bones, garment transfer/shrinkwrap, body project V2 validation, and canonical finger/socket helpers.

- [ ] **Step 1: Port the nine body tests and verify red**

Preserve assertions for watertight topology and 52+ MPFB bones, VRM 1.0 plus `VRMC_springBone`, BVH retargeting, four-bone garment weights, two-bone IK and `IK_Pinky_*`, rotated-axis fitting without source mutation, and atomic/lossless BodyProject V2 behavior.

Run: `node --import tsx --test test/characters-compiler.test.ts`
Expected: FAIL on missing character modules.

- [ ] **Step 2: Move pure character code and isolate optional dependencies**

Add `@pixiv/three-vrm` to `peerDependencies` and `devDependencies` at the donor-compatible `^3.3.0`, mark it optional in `peerDependenciesMeta`, and keep it out of `/cad` and the root Kolmo entry. Importing `/characters` requires it; importing `@pinkaphant/kolmo` does not.

Split BodyProject V2 schema/geometry validation from browser persistence:

```ts
// src/characters/projectDocument.ts
export function parseBodyProjectDocument(input: unknown): BodyProjectDocumentV2;
export function serializeBodyProjectDocument(document: BodyProjectDocumentV2): string;
export function deserializeGarmentGeometry(data: SerializedGarmentGeometry): THREE.BufferGeometry;
```

IndexedDB/localStorage commits and Zustand store types remain in the donor. Preserve atomic storage behavior in its adapter tests.

- [ ] **Step 3: Verify character behavior and package isolation**

Run: `node --import tsx --test test/characters-compiler.test.ts`
Expected: 9/9 PASS.

Run all shared verification commands and a root-import smoke test with VRM temporarily unavailable to the root consumer. Expected: root and `/cad` imports remain functional; `/characters` reports the normal missing optional peer only when that subpath is imported without its dependency.

- [ ] **Step 4: Convert body to adapters and commit**

Pin Kolmo and `@pixiv/three-vrm`, replace migrated donor engines with re-exports, keep UI/store/browser persistence local, then run donor `npm test && npm run lint && npm run build`. Expected: 9/9 PASS and clean build.

```bash
git add package.json package-lock.json vite.config.ts src/characters test/characters-compiler.test.ts
git commit -m "feat: migrate character VRM ragdoll and garment authoring"

# in threejs-khr-body
git add package.json package-lock.json src
git commit -m "refactor: consume Kolmo character authoring APIs"
```

---

### Task 11: Converge World Scene Runtime and Remove Delegated Duplicates

**Files:**
- Create: `src/scene/{index.ts,assetLoader.ts,store.ts,runtimeApi.ts}`
- Create: `test/scene-runtime.test.ts` from world `test/scene-roundtrip.test.ts`
- Create: `test/world-generation.test.ts` from world `test/world-baseline.test.ts`
- Move reusable generation functions into `src/world/` and re-export through existing `src/world.ts`
- Modify: `/cars`, `/water`, `/buildings` adapters for delegated world duplicates
- Modify: `package.json`, `vite.config.ts`

**Interfaces:**
- Consumes: `/authoring` `AssetDocument`/`SceneDocument`, public domain compilers, existing `/world`, `/water`, `/cars`, `/buildings` APIs.
- Produces: `/scene` `loadWorldAssetDocument`, `sceneAssetKey`, scene store, and `installKhrRuntimeApi`; world tests continue to exercise save/serialize/fresh-runtime/respawn, digest verification, embedded GLB, spawn/transform/delete, deterministic IDs, and global undo.

- [ ] **Step 1: Port the six world tests and verify red**

Copy world `test/scene-roundtrip.test.ts` and relevant baseline assertions. Point authoring imports to `src/authoring` and runtime imports to `src/scene`.

Run: `node --import tsx --test test/scene-runtime.test.ts`
Expected: FAIL on missing scene modules.

- [ ] **Step 2: Move scene runtime, then replace duplicate domain code with delegation**

Move `worldAssetLoader.ts`, `sceneStore.ts`, and pure runtime API logic. Keep `window.KHR3` installation in a thin browser adapter; the store and verified asset-resolution logic are headless.

Delegation map:

```text
world/core/houseRecipes.ts → /buildings recipe APIs
world/core/boatHull.ts + water.ts → existing /water solver plus /watercraft hull contracts
world/core/mathCar.ts → /cars public compilers
world/core/kolmogorov.ts + planetoids.ts → src/world/* re-exported by existing /world
```

Port only world functions with existing tests or new characterization fixtures: `sanitizeSeed`, `randomSeed`, `evaluateInfiniteHighwayX/Y`, `evaluateInfiniteCrossroadY/Z`, `evaluateWildLand`, `buildKolmogorovWorld`, `evaluateMultiPlanetGravity`, `samplePlanetoidSurfaceRadius`, and `buildPlanetoidMesh`. Do not replace `@khr3/roads`, `@khr3/world`, or `@khr3/c12` internals.

- [ ] **Step 3: Verify scene and generation behavior**

Run: `node --import tsx --test test/scene-runtime.test.ts test/world-generation.test.ts`
Expected: all six scene tests PASS; corrupted SHA-256 leaves scene state unchanged; embedded raw GLB requires no network; deterministic IDs and undo ordering match the donor.

Run all shared verification commands and `npm run site:build`.
Expected: PASS, including `/scene` dist import and all six game template builds.

- [ ] **Step 4: Convert world to adapters and commit**

Pin Kolmo, replace migrated world modules with re-exports/delegation, retain the island/highway/FIA scene and cooperative server, then run donor `npm test && npm run lint && npm run build`.

Expected: 6/6 scene tests PASS and the app builds without a second scene/water/car/house implementation.

```bash
git add package.json vite.config.ts src/scene src/world src/world.ts src/cars src/water src/buildings test/scene-runtime.test.ts test/world-generation.test.ts
git commit -m "feat: converge world scene runtime and generation APIs"

# in threejs-khr-world
git add package.json package-lock.json src test
git commit -m "refactor: consume Kolmo scene and domain authoring APIs"
```

---

### Task 12: Final Garage Cutover, Documentation, and Migration Completion Gate

**Files:**
- Modify: `src/cars/garage/**` only for donor-only features not already covered by Tasks 2 and 7
- Modify: `threejs-khr-garage/src/engine/**` into Kolmo adapters
- Modify: `README.md`, `docs/STACK.md`, `docs/architecture.md`
- Modify: donor `README.md` files to state their new thin-workbench role
- Create: `test/authoring-migration-inventory.test.ts`

**Interfaces:**
- Consumes: all previous domain slices.
- Produces: a tested inventory proving every target export exists and every donor migrated module has exactly one canonical implementation.

- [ ] **Step 1: Write the inventory guard**

```ts
// test/authoring-migration-inventory.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import packageJson from "../package.json" with { type: "json" };

test("all migrated authoring subpaths are declared", () => {
    const declaredExports = packageJson.exports as Record<string, unknown>;
    for (const subpath of ["./cad", "./cars", "./melee", "./watercraft", "./aircraft", "./armory", "./buildings", "./characters", "./scene"]) {
        assert.ok(declaredExports[subpath], `missing ${subpath}`);
    }
});
```

Add source scans that forbid React/R3F/Zustand imports under `src/cad`, forbid `useFrame`/`useEffect` simulation in compiler entries, and forbid `@khr3/vehicles`. Run the test before the final garage cutover and expect the inventory to expose any missing export or duplicate migration path.

- [ ] **Step 2: Finish garage by selective donor comparison**

Compare donor-only `monsterTire.ts`, wheel-lab changes, `doorCutter` integration, and `vehicleCompiler.conformance.test.ts` against Kolmo. Port wheel/monster-tire behavior only with semantic fixtures and keep experimental UI in the donor. Do not copy modified donor package/build files or delete its untracked tests.

The stale golden discrepancy is resolved explicitly by reviewing `ATTACHED_PANEL_INTERACTION_GROUPS === 196605`: retain Kolmo's current behavior and update the donor fixture only in a separate reviewed commit whose message states that collision groups were added. No geometry or physics golden may be regenerated in the same commit.

- [ ] **Step 3: Run the complete verification matrix**

From Kolmo:

```bash
npm run typecheck
npm test
npm run build
npm run test:dist
npm run site:build
npm run pack:dry
```

Expected: all PASS; all migrated subpaths import; package budgets pass; all six templates and the hub build.

From every donor: install the verified Kolmo version, run unit tests, typecheck, and production build. Expected: armory 4, body 9, flight 7, house 4, marina 30, melee 10, world 6 green; garage Kolmo conformance 5 plus donor behavioral tests green. Run house browser tests and the relevant garage/flight import/paint/trace interaction tests before deleting adapters.

- [ ] **Step 4: Update ownership documentation**

Replace the old “do not migrate silo source” guidance with the new boundary:

```md
Kolmo owns canonical pure CAD and domain asset compilers under `/cad`, `/cars`,
`/melee`, `/watercraft`, `/aircraft`, `/armory`, `/buildings`, `/characters`,
and `/scene`. The `threejs-khr-*` repositories are focused workbench UIs and
runtime testbeds consuming those public APIs. khr3 owns KHR glTF physics;
ecctrl owns runtime vehicle/body control. Do not copy a compiler back into a
workbench; change the Kolmo owner and preserve its semantic conformance tests.
```

Document each public compiler, its donor compatibility status, optional VRM peer, and verification command in `README.md`/`docs/STACK.md`.

- [ ] **Step 5: Commit the final cutover**

```bash
git add README.md docs src test package.json vite.config.ts
git commit -m "docs: establish Kolmo as canonical KHR authoring home"

# each donor gets its own reviewed adapter/cleanup commit
git add README.md package.json package-lock.json src test
git commit -m "refactor: complete Kolmo authoring migration"
```

## Completion Definition

The migration is complete only when:

1. Every listed domain compiler is available from Kolmo and imports from the built package under Node.
2. Every donor workbench runs against Kolmo public APIs with no migrated implementation duplicated locally.
3. Existing semantic suites pass in both Kolmo and donors; known garage fixture drift is explicitly reviewed rather than suppressed.
4. Advanced CAD—profiles, arbitrary-plane extrusion, loft/shells, dyadic snapping, diagnostics, mass/inertia, plane clipping, door cutting, tracing, painting, BVH snapping, and finalization—has one canonical owner.
5. Runtime physics and workbench UI remain decoupled from authoring, with no frame-loop regressions or new optional dependency burden on root Kolmo consumers.
6. Typecheck, unit tests, build, dist exports, package dry-run, site build, and relevant browser interaction suites all pass.

## Execution Sequencing Note

Tasks 1–4 form the first independently useful release: shared CAD plus melee. Tasks 5–6 add watercraft and aircraft; Task 7 is intentionally after both so their drift is measured in Kolmo. Tasks 8–11 are separate subsystem migrations and should each receive their own execution review rather than being collapsed into a single large change. UI consolidation into one Kolmo-hosted workbench is a separate product project; this plan completes shared authoring/CAD migration while keeping the existing focused UIs operational.
