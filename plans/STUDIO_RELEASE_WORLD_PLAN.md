# Kolmo 0.25.9 + World authoring vertical slice

Status: REVISED DRAFT FOR RE-AUDIT. No implementation swarm is authorized by this document until the exact audited revision receives a PASS.

## Objective

Release the implemented and revised Kolmo authoring contracts, strict manifest loader, and canonical garage alignment as a clean 0.25.9 package family; then make `threejs-khr-world` consume that published release for a real manifest-backed asset placement workflow using `SceneDocument` commands.

This is a vertical slice, not the entire Studio migration. It must prove this path without local package hacks:

```text
manifest URL/key -> strict digest/engine/schema verification -> KhrAssetBundle
-> World asset registry -> scene.entity.spawn -> rendered stable entity
-> transform/delete commands -> reloadable JSON scene + embedded asset documents
-> fresh runtime -> verified asset resolution -> respawn
```

Package proof is ordered as follows, with no exceptions:

```text
pack all three packages -> hash exact tarballs -> install those tarballs in isolation
-> test imports and all six scaffolds -> independent Gate 2 PASS -> publish those tarballs
-> verify registry artifacts against the recorded hashes -> World integration
```

## Non-negotiable boundaries

- Do not access, read, modify, stage, commit, or deploy `threejs-khr-body`. The user is actively working there.
- Do not use `file:`, `link:`, npm aliases to local paths, workspace symlinks, or unpublished tarball dependencies in `threejs-khr-world`. World must install the exact public `@pinkaphant/kolmo@0.25.9` release. Temporary pre-publication tarball installs are for isolated release verification only.
- Never publish over an existing version. Check all three package names and versions before packing and again immediately before publishing.
- Do not reset, restore, stash, clean, or otherwise discard pre-existing work. Stage only intentional task changes. Preserve the Kolmo Ecctrl beta.18 and template updates already in the working tree.
- Do not add a second scene source of truth. Every custom manifest-backed placement, including vehicles, must live in one `SceneDocument`; existing terrain/road/zone/house `MapOp` handling remains unchanged in this slice.
- Do not infer asset semantics from folder names or bundle shape, silently auto-rig manifest assets, catch failed verification and fabricate replacements, or execute asset-provided scripts.
- Do not change the PMNDRS frame contract: `<Physics timeStep="vary">`, imperative `useFrame` simulation, no React state setters per frame, and no fixed-step rewrite.
- Do not add fog, private hardcoded asset hosts, or a new physics solver.
- Do not migrate House, Flight, Marina, Melee, Armory, Studio UI, or all Garage production imports in this milestone. The mirrored garage sources remain pinned by identical semantic goldens until the later public authoring-API migration.
- Do not claim collaborative asset replication. New scene commands are local-only in this slice; existing cooperative terrain/peer behavior must not regress.

## Current evidence

- Kolmo `src/authoring/index.ts` contains strict v1 asset/project/scene/game/command schemas and immutable spawn/transform/delete reducers. `AssetReference` currently contains only `{id, revision}` and `SceneDocument` has no serialized asset-document registry; this must be corrected before packing.
- Kolmo `src/vault/manifest.ts` verifies schema, engine range, exact bytes, and SHA-256 before `loadKhrGlb`.
- Five identical vehicle semantic goldens pass in Kolmo and Garage.
- Parent verification passed 32 focused Kolmo tests, typecheck, build, and all 19 dist-export checks. Garage passed five conformance tests, lint, and build.
- Full Kolmo `npm test` has three pre-existing failures: `house-pads`, live-vehicle launch velocity, and a TypeScript internal failure in the road-template test. The live-vehicle failure is a blocker for this vehicle-bearing milestone, not an allowable exception. Do not alter tests to hide failures.
- Kolmo 0.25.8 already exists on npm, so the release must be 0.25.9.
- The 0.25.8 dry run contains 70,242 entries, approximately 397 MB compressed and 1.46 GiB unpacked. Six `templates/*/node_modules` directories account for nearly all of it. An entry ceiling alone cannot prevent a recurrence through one enormous asset.
- `scripts/publish-all.mjs` currently publishes immediately and also copies nested dependencies into both create-package staging directories. `bin/kolmo.mjs` copies them when scaffolding directly from the repository.
- World is clean and currently depends on `@pinkaphant/kolmo@0.25.7`. Custom vehicles live in `customVehicleAsset`; custom assemblies live separately in `placedAssemblies`.
- World undo currently compares placement and `MapOp` IDs lexicographically. Those IDs contain time plus randomness and do not define a cross-domain action order.
- World has README test claims but no current test script or `src/**/*.test.ts` files. Add real tests rather than relying on typecheck alone.

## Required contract decisions

These are implementation requirements, not optional design suggestions.

### Reloadable scene and serialized asset resolution

1. Extend v1 `SceneDocument` with a strict `assets: AssetDocument[]` registry. Each entry embeds the complete validated manifest, including the GLB URI, SHA-256 digest, byte length, semantic kind, capabilities, and engine range. A scene entity continues to reference its asset by exact `{id, revision}`.
2. Scene validation must reject duplicate asset keys, ambiguous documents, and every entity reference that lacks an exactly matching asset document. Asset-document identity is the pair `id@revision`; the full document must also match for repeated registration.
3. Add a strict `scene.asset.register` command/reducer or an equivalent atomic scene-level registration API. Registering a new asset document adds it and increments the scene revision once. Re-registering the identical canonical document is an idempotent no-op; the same `id@revision` with different content is an error. No replacement is inferred from URI, name, or folder.
4. Deleting an entity does not silently remove its serialized asset document. Explicit pruning may be added only with a reducer that rejects pruning while any entity still references the asset.
5. Save must serialize the scene and its asset registry without runtime-only fields. Load must parse the strict document, resolve each entity through `scene.assets`, re-run manifest/engine/schema checks, fetch the exact GLB URI, and verify its bytes and digest before instantiation. The previous runtime registry is neither required nor consulted.
6. Add an end-to-end test with no shared runtime state: spawn vehicle and assembly entities -> save -> JSON serialize -> parse in a fresh registry/runtime -> resolve and digest-verify both assets -> reconstruct both entities -> allocate and spawn another entity. Assert IDs, revisions, kinds, and TRS exactly. Missing asset documents, mismatched references, wrong digests, and incompatible engines must fail without scene mutation or leaked resources.

### One scene path for vehicles and assemblies

1. Put every supported custom manifest-backed placement into `SceneDocument`. `vehicle.land`, `vehicle.water`, and `vehicle.air` spawn scene entities whose renderer adapter mounts the existing `KhrVehicle` path at the entity TRS; `building`, `prop`, and `world` spawn scene entities rendered as assemblies.
2. Remove `customVehicleAsset` and `placedAssemblies` as serialized placement sources. Runtime bundle caches are not scene state. Vehicle selection/drive mode may hold an entity ID, never a second owned vehicle placement.
3. Capability checks are mandatory: land requires `drivable`, water requires `drivable` and `buoyant`, and air requires `flyable`; incompatible manifests are rejected before scene mutation. Reject character/handheld manifests with actionable unsupported-kind errors.
4. Acceptance must instrument or spy on the command layer and prove that both the vehicle and the assembly each execute `scene.entity.spawn`, transform, and delete. A vehicle mount or an assembly renderer alone is not evidence of a scene command.
5. Keep `placedAssemblyCount` explicitly limited to building/prop/world entities for compatibility, and add unambiguous scene-entity and vehicle counts. Expose immutable scene ID/revision diagnostics.

### Global local undo

1. Introduce one monotonically increasing local action sequence shared by committed scene commands and local `MapOp` actions. Each undoable entry stores its domain, stable target identity, and the data needed to invert it. Never derive ordering from entity IDs, command IDs, `MapOp` IDs, timestamps, or randomness.
2. Maintain an undo cursor or equivalent inverse-log discipline. Undo applies the latest still-active local action, then moves to the preceding one; undo operations are not pushed as new undoable user actions. Scene inverses still use normal target revisions and reducers. Terrain inverses retain the existing `MapOp` undo transport behavior.
3. Remote peer operations and snapshot application do not enter the local undo log. Reset/mode change clears the scene, resource registry, and local undo log together. A snapshot establishes a new baseline with an empty local undo log. Road-operation coalescing updates its existing log entry rather than creating extra undo steps.
4. Add the exact interleaved acceptance test `spawn -> terrain edit -> transform -> undo -> undo -> undo`. It must prove transform restoration first, terrain restoration second, and spawn deletion last, with correct scene revisions, `MapOp` targets, counts, and an empty undo log. Also test interleaved delete and remote operations.

### Deterministic entity IDs

1. Allocate IDs only from the current validated scene's entity-ID set: use `entity.1`, `entity.2`, and so on, selecting the smallest positive integer whose exact ID is absent. Do not use wall time, randomness, revision alone, or historical counters.
2. Allocation and command application must occur in one synchronous store transaction so two placements cannot commit the same candidate. The reducer's duplicate-ID rejection remains the final guard.
3. Deletion makes an ID eligible for reuse; reset restarts an empty scene at `entity.1`; restored populated scenes allocate from their actual restored IDs, including non-contiguous IDs.
4. Test placing one asset twice, deleting then re-adding it, deleting a non-last ID, loading a populated scene before another spawn, reset, and a forced duplicate-candidate failure. Assert exact IDs and no input-document mutation.

### Atomic resource ownership

Document immutability alone is not command atomicity. Define and test the runtime ownership rules separately:

- Fetch/verify/load into a provisional owner first. A failed fetch, validation, digest check, registration, spawn, or instance construction disposes only provisional/newly acquired resources and leaves the prior document, registry, instances, refcounts, and disposal counts unchanged.
- Identical duplicate registration shares the existing verified entry; it does not fetch or construct a second owner. Conflicting `id@revision` registration rejects the candidate and never disposes the incumbent.
- A different revision is a distinct asset, not an implicit replacement. Old revisions remain alive while referenced or explicitly retained; importing a replacement never silently swaps existing entities or disposes their bundles.
- Spawn preparation and document/registry commit form one transaction. Any failure releases the entity lease and removes provisional registry state; already-shared resources retain their prior ownership.
- Delete releases that entity's instance/lease exactly once. Cached source disposal follows an explicit refcount/lease rule, not entity-array length accidents.
- Reset/mode change/full disposal clears scene and registry together and disposes every live instance and cached bundle exactly once. Repeated disposal is an idempotent no-op.
- Snapshot/load resolves and instantiates into isolated staging before the atomic swap. Failure disposes staging and preserves the old runtime; success disposes the replaced runtime exactly once.
- Tests use fetch, construction, registry, and disposal spies for duplicate registration, conflict, failed spawn, replacement, deletion, reset, failed snapshot, and repeated disposal, independently from reducer immutability tests.

## Work breakdown and swarm ownership

### Wave 1 — parallel local preparation

**Agent A: package hygiene and pack/publish tooling, Kolmo only**

Own only `.npmignore`, `bin/kolmo.mjs`, `scripts/publish-all.mjs`, and package/scaffold tests. Do not edit authoring, vault, cars, runtime, site output, or World.

Required changes:

1. Exclude nested `node_modules`, build output, VCS metadata, caches, logs, and local files from root package contents without excluding template source, README files, tsconfigs, or required assets.
2. Apply the same exclusion policy when `publish-all.mjs` copies `templates/` into create-package staging. An ignore file at the root alone is insufficient.
3. Apply equivalent filtering when the CLI scaffolds directly from a source checkout. Installed-package behavior must remain unchanged, and `--no-install` must still create a complete source project without dependencies.
4. Add hermetic package-content tests using `npm pack --dry-run --ignore-scripts --json`; assert paths, entry counts, packed bytes, unpacked bytes, and the large-asset allowlist below. Ensure tests leave no tarball.
5. Add scaffold copy-filter tests that do not perform network installs.
6. Add explicit pack-candidate and publish-from-candidate modes. The pack mode must emit all three real tarballs plus a JSON manifest containing package name/version, filename, entry count, packed/unpacked bytes, SHA-256, and SHA-512 integrity. The publish mode must accept only those exact files, recompute and match their hashes, and run `npm publish <tarball>` rather than repacking the working tree.

**Agent B: World baseline tests only**

Own only new World tests and the test script necessary to run them. Do not change production behavior or the Kolmo dependency yet.

Pin current behavior needed for a safe migration: custom asset registration, placement pose conversion, stable render keys where currently available, last-placement undo, reset clearing, disposal, and runtime count reporting. Tests must not require WebGL. Any production seam needed for testability must be minimal and reviewed by the parent.

**Agent C: Kolmo scene contract hardening**

Own `src/authoring/index.ts`, directly related authoring tests, and the serialized asset-resolution contract tests. Implement the asset-document registry, registration semantics, deterministic allocation helper, and full save/load resolution fixtures specified above. Do not edit package tooling, vehicles, garage, or World.

**Parent-owned release blocker: live vehicle**

Diagnose and fix the known live-vehicle launch-velocity failure in the appropriate live source before Gate 1, with focused regression coverage and the existing `timeStep="vary"`/wake-frame contract intact. Do not weaken or delete the failing assertion. If this is not fixed, vehicle integration must be removed from the milestone before re-audit; it cannot ship under a pre-existing-failure exception.

### Package budgets for every candidate

The limits apply to each of `@pinkaphant/kolmo`, `@pinkaphant/create-kolmo`, and `create-kolmo` after version mutation and immediately before publication:

| Package | Entries | Packed bytes | Unpacked bytes |
|---|---:|---:|---:|
| `@pinkaphant/kolmo@0.25.9` | `< 500` | `<= 16 MiB (16,777,216)` | `<= 48 MiB (50,331,648)` |
| `@pinkaphant/create-kolmo@0.25.9` | `< 500` | `<= 8 MiB (8,388,608)` | `<= 24 MiB (25,165,824)` |
| `create-kolmo@0.25.9` | `< 500` | `<= 8 MiB (8,388,608)` | `<= 24 MiB (25,165,824)` |

The initial large-asset allowlist is **empty**: any individual package file larger than 1 MiB (1,048,576 bytes) blocks packing. A future legitimate exception requires an exact package-relative path, a per-file byte ceiling, and a written reason in the package-content test; wildcards and directory-wide exceptions are forbidden. Unexpected assets are investigated, not accommodated by silently raising limits.

### Gate 1 — parent review before candidate packing

The parent, not the agents, must:

- Inspect every diff and confirm ownership boundaries and no Body access.
- Run Kolmo typecheck, focused authoring/vault/garage tests, scene asset round-trip/ownership tests, build, `test:dist`, and package-content/scaffold tests.
- Run World baseline tests, lint, and `build:coop`.
- Run full Kolmo `npm test`. The live-vehicle launch-velocity test must pass. The release may proceed with zero failures, or with only the two explicitly disclosed unrelated failures (`house-pads` and the road-template TypeScript internal failure). Any vehicle failure, changed failure, or additional failure blocks release.
- Run `npm pack --dry-run --ignore-scripts --json` and inspect actual paths, entry count, packed bytes, unpacked bytes, and per-file sizes against the table. Require all six template source trees and no nested dependency/build/cache/VCS output.
- Run `node scripts/publish-all.mjs --dry-run` and verify all three prospective packages have clean contents and correct versions.
- Run `git diff --check` and inspect status for generated files. Do not stage unrelated output.

If any required check fails, stop before version mutation, candidate packing, commit, push, or publication.

## Candidate creation — after Gate 1, before publication

1. Set root Kolmo and lockfile versions to `0.25.9`; update the six template Kolmo ranges to `^0.25.9` and regenerate only the required lock metadata using the standard npm workflow.
2. Update version-specific package documentation where it describes current behavior, including `docs/STACK.md`; do not rewrite historical evidence in `docs/architecture.md`.
3. Re-run Gate 1 after version changes.
4. Verify all three `0.25.9` package names are absent from npm.
5. Commit the intentional Kolmo task changes so the candidate is tied to an inspected commit. Preserve unrelated dirty files and say what remains; do not push yet.
6. Build once, then pack all three candidates into a new empty release directory using the new pack-only mode. Packing must not include nested dependencies or run a later implicit rebuild.
7. Freeze the candidate manifest with all three filenames, sizes, SHA-256 hashes, SHA-512 integrities, and source commit. Any subsequent source or tarball change invalidates the entire candidate and requires Gate 1 and packing again.

### Wave 2 — Agent D independent pre-publication verification

Agent D starts now, **before any package is public**, owns no production source, and cannot modify or repack the candidate. In isolated temporary directories Agent D must:

1. Recompute all candidate hashes and match the frozen manifest and expected versions.
2. Install each exact tarball by path into a fresh isolated directory with no repository/workspace links. Test `@pinkaphant/kolmo`, `/authoring`, and `/vault` imports from the installed root artifact.
3. Install both exact create-package tarballs. With each one, scaffold all six templates using `--no-install` (12 scaffold runs total); verify complete source trees, no copied `node_modules`, and no local path dependency.
4. Run the normal checks for all six scaffolds from each create package against the exact root candidate tarball in isolated verification directories. Never use the World repository for these pre-publication installs.
5. Independently inspect actual entry counts, packed/unpacked bytes, and the empty large-asset allowlist for all three tarballs.
6. Report command evidence, hashes, sizes, and failures to the parent. A failure blocks publication; Agent D does not attempt a corrective publish.

### Gate 2 — pre-publication release proof

All of the following must be true before any `npm publish`:

- The three exact candidate tarballs have frozen hashes and satisfy every entry/byte/asset budget.
- Independent installation and runtime import tests used those exact tarballs and passed.
- All six scaffolds passed for both create-package candidates using `--no-install`, and their normal checks passed against the exact root candidate.
- No candidate source or artifact changed after hashing.
- The parent reviewed Agent D's evidence and explicitly authorized publication of this candidate manifest.

No World dependency bump before registry proof below.

## Publication and registry proof — authorized only after Gate 2

1. Reconfirm that all three registry versions are still absent. Recompute candidate hashes and compare the frozen manifest immediately before publishing.
2. Push the reviewed Kolmo commit, then run the candidate publish mode for the exact tarballs. If one publish fails, stop; do not retry blindly, repack, or bump versions to escape a partially completed release.
3. For each published package, fetch its registry tarball and `dist` metadata. Verify name/version, SHA-256, SHA-512/`dist.integrity`, byte sizes, and contents against the corresponding local candidate. A registry mismatch blocks World integration and is handled as a defective release, not silently replaced.
4. Install all three exact public versions into new isolated directories and repeat runtime imports plus the six-scaffold matrix against the public root artifact.

### Gate 3 — public release proof

- Registry versions are all 0.25.9 and registry artifacts exactly match the pre-verified candidate hashes/integrities.
- Public installed packages contain the revised authoring and manifest APIs.
- All three public packages satisfy entry and byte budgets; create packages contain no nested dependencies.
- All six public scaffolds contain complete source and no copied `node_modules`; their checks pass against public Kolmo 0.25.9.
- The Kolmo commit is pushed and working-tree remnants are explicitly identified.

## Wave 3 — post-release World integration

**Agent E: World integration**

Own `threejs-khr-world/package.json`, lockfile, `src/core/worldAssetLoader.ts`, `src/core/runtimeApi.ts`, `src/ecs/world.ts`, `src/scene/TerrainSystem.tsx`, the directly affected vehicle selection/rendering code, and directly related new tests.

Requirements:

1. Install exactly `@pinkaphant/kolmo@0.25.9` from npm.
2. Add a manifest-loading adapter around `loadVaultManifestGlbBundle` and persist complete asset documents in `SceneDocument`, not only runtime metadata.
3. Implement the single scene path for vehicles and assemblies, global local action sequence, deterministic entity allocation, reloadable save/load, and atomic resource ownership exactly as specified above.
4. Convert the existing `[x,y,z] + rotY` placement UI into quaternion TRS with unit scale. Runtime registries contain bundles/leases only, never a second serialized scene.
5. Render both kinds from scene entities with stable entity IDs. Transform/delete vehicle and assembly entities through reducers. Preserve existing vehicle mounting behavior through an adapter keyed by scene entity ID.
6. Clear scenes, undo history, and resource ownership together on world reset/mode changes. Dispose every instance and registered bundle exactly once on full disposal. Failed commands and failed loads must not mutate state or leak resources.
7. Keep runtime counts accurate and expose scene ID/revision and save/load APIs without exposing mutable internal documents.
8. Add hermetic tests for manifest adaptation, unsupported kinds/capabilities, command immutability/stale revisions, quaternion conversion, asset registration, complete fresh-runtime round trip, entity allocation, interleaved undo, reset/snapshot, counts, and resource ownership. Mock network and rendering where appropriate; separately use real GLB bytes for loader verification.
9. Do not broadcast the new scene document or commands over the current coop transport in this milestone.

### Gate 4 — parent World acceptance

The parent must inspect and run:

- `npm ci` or the repo-standard clean install proof, confirming Kolmo resolves to exactly 0.25.9 with no local path.
- World tests, lint, `build:coop`, and `git diff --check`.
- A real local browser scenario that imports a valid manifest-backed vehicle and assembly and proves `scene.entity.spawn` for each; places each twice; transforms and deletes both; verifies exact allocated IDs, counts, and revisions; runs the interleaved undo sequence; resets; and repeats placement/disposal without duplicated scene objects or resource growth.
- A real save -> serialize -> fresh page/runtime -> asset resolution -> reconstructed vehicle and assembly -> additional spawn scenario. The fresh runtime must fetch and verify assets solely from the serialized scene's asset documents; pre-populating its registry is forbidden.
- Negative browser or adapter scenarios: wrong manifest/GLB digest, failed validation, incompatible engine, missing asset document, conflicting duplicate registration, unsupported semantic kind, and failed spawn produce visible actionable errors with no scene mutation or resource growth.
- Existing garage preset, raw GLB import, house placement, terrain editing, live vehicle launch behavior, and coop build behavior remain functional.

No World commit, push, or deploy until these checks pass.

## Commit, push, deploy, and rollback

After Gate 4:

1. Commit the World dependency and scene integration changes separately from Kolmo. Commit Garage conformance tests separately if not already committed; do not include Garage's unrelated package/vite edits.
2. Push the reviewed commits.
3. Deploy World with its standard `npm run deploy`; do not deploy Body or unrelated workbenches.
4. Verify the deployed World URL returns HTTP 200 and exercise the deployed manifest import/placement/save/reload path with test manifests whose GLB digests and engine ranges are valid. A homepage-only 200 is not sufficient acceptance.

Rollback:

- Revert and redeploy World if the integrated workflow regresses.
- Stop further consumers from upgrading if the package is defective.
- Do not automatically deprecate, unpublish, force-push, or rewrite release history. Those require a separate user decision. Document any defective 0.25.9 release precisely and publish a fix as a new version when authorized.

## Definition of done

- Three clean 0.25.9 packages were hash-locked and independently installed/tested **before** publication, and public registry artifacts match those exact candidates.
- Every package meets its entry, packed-byte, unpacked-byte, and large-asset rules.
- Kolmo and Garage conformance evidence remains green, including the live-vehicle launch-velocity regression test.
- World uses the published strict manifest loader and one reloadable scene document with embedded asset documents for every custom vehicle and assembly placement.
- The save -> serialize -> fresh runtime -> verified asset resolution -> respawn path passes automated and real browser acceptance.
- Both vehicle and assembly commands, deterministic IDs, global interleaved undo, reset, diagnostics, and atomic resource ownership pass real tests.
- No local dependency workaround, silent fallback, duplicate scene state, asset-replication claim, Body modification, unrelated commit, or hidden test regression exists.
- Reviewed commits are pushed; World is deployed and its actual workflow is verified live.
