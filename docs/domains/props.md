# Props (`props` / `profileStocks` + `islandProps` + 2 CAD Presets)

- **Kolmo Workstation:** `props` (`Props`)
- **Sources:** [`src/cad/roundProp.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cad/roundProp.ts), [`src/cad/islandProps.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cad/islandProps.ts), [`@khr3/cad/src/profileSolid.ts`](file:///Users/nate/Documents/Github/khr3/packages/cad/src/profileSolid.ts), [`src/cad/polyglotPresets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/polyglotPresets.json)
- **Procedural Archetypes:** **24** (5 profile props + 19 island props) — **4 / 24 (17%)** use `convexHull`, **20 / 24 (83%)** are 100% real `KHR_implicit_shapes` *(all 19 island props + `door-opening` are now 0% mesh)*
- **@khr3/cad JSON Presets (`polyglotPresets.json`):** **2** (`05_roadside_junk_dumpster_prop`, `06_phyllotaxis_tapered_pine_tree`) — **0 / 57 colliders (0%)** are `convexHull` *(100% pure `KHR_implicit_shapes`)*

## Profile Props (`src/cad/roundProp.ts` — 5 / 5 use `convexHull`, 66 / 66 colliders)

| Archetype Key | ID | Label | Uses Mesh Approx? | Exact Compiled Colliders (after `implicitCollider`) | Why |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `props/disk` | `disk` | Disk (`boreM=0.2`, 32 segs) | **Yes** | **32 × `convexHull`**, 0 implicit | `profileSolid` only promotes `annulus` to `cylinder` when `boreM === 0` |
| `props/pipe-collar` | `pipe-collar` | Pipe Collar (`boreM=0.2`, 12 segs) | **Yes** | **12 × `convexHull`**, 0 implicit | Same as `disk` |
| `props/arch` | `arch` | Arch (6 segs) | **Yes** | **6 × `convexHull`**, 0 implicit | `profileSolid` emits 6 wedge `convexHull`s |
| `props/door-opening` | `door-opening` | Door Opening | **No** *(fixed)* | **3 × `box`**, 0 mesh | *(Fixed: `@khr3/cad` `profileSolid` now partitions `door` into 3 exact orthogonal `box`es)* |
| `props/perforated-plate` | `perforated-plate` | Perforated Plate | **Yes** | **13 × `convexHull`**, 0 implicit | 2-hole plate decomposed into 13 `convexHull` cells |

## Island Props (`src/cad/islandProps.ts` — 3 / 19 use `convexHull`, 16 / 19 pure implicit)

| Archetype Key | ID | Label | Category | Uses Mesh Approx? | Mesh Approx (`convexHull`) | Real KHR Implicit Pieces |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `props/round-tree` | `round-tree` | Round tree | trees | **No** | 0 | 1 `cylinder` + 1 `sphere` (2 total) |
| `props/pine-tree` | `pine-tree` | Fir tree | trees | **No** *(fixed)* | 0 | 1 `cylinder` (`Trunk`) + 3 tapered `cylinder`s (`Tier_1..3`) |
| `props/stout-palm` | `stout-palm` | Stout palm | trees | **No** | 0 | 1 `cylinder` + 1 `sphere` + 6 frond `box`es (8 total) |
| `props/bamboo-grove` | `bamboo-grove` | Bamboo grove | trees | **No** | 0 | 1 `box` mound + culm `cylinder`s + leaf tuft `box`es |
| `props/shrub-cluster` | `shrub-cluster` | Grass tuft | plants | **No** | 0 | 1 `sphere` + 2 `box`es (3 total) |
| `props/flower-bed` | `flower-bed` | Flower bed | plants | **No** | 0 | 2 `box`es (blooms `colliderMode: "none"`) |
| `props/mushroom-cluster` | `mushroom-cluster` | Mushroom cluster | plants | **No** | 0 | 1 `box` pad + stem `cylinder`s + cap `sphere`s |
| `props/wood-lantern` | `wood-lantern` | Wood lantern | lights | **No** | 0 | 7 `box`es (plinth + glow + 4 posts + roof) |
| `props/stone-lantern` | `stone-lantern` | Stone lantern | lights | **No** *(fixed)* | 0 | 2 `cylinder`s + 1 tapered `cylinder` (`PagodaRoof`) + 2 `box`es |
| `props/planter-box` | `planter-box` | Planter box | garden | **No** | 0 | 3 `box`es + 1 `sphere` (4 total) |
| `props/water-bucket` | `water-bucket` | Water bucket | garden | **No** | 0 | 1 `cylinder` |
| `props/stepping-stones` | `stepping-stones` | Stepping stones | garden | **No** | 0 | 2 `box`es |
| `props/garden-rock` | `garden-rock` | Garden rock | garden | **No** *(fixed)* | 0 | 1 `sphere` (`BoulderMain`) + 1 `box` (`BoulderShoulder`) |
| `props/park-bench` | `park-bench` | Park bench | furniture | **No** | 0 | 12 `box`es (4 legs/posts × 2 sides + 4 slats) |
| `props/picnic-table` | `picnic-table` | Picnic table | furniture | **No** | 0 | 7 `box`es (top + 2 trestles + 2 beams + 2 benches) |
| `props/timber-fence` | `timber-fence` | Timber fence | fences | **No** | 0 | 5 `box`es (3 posts + 2 rails) |
| `props/torii-gate` | `torii-gate` | Torii gate | fences | **No** | 0 | 2 `cylinder` pillars + 6 `box`es (2 shoes + 4 beams/tablet) |
| `props/footbridge` | `footbridge` | Footbridge | fences | **No** | 0 | 11 `box`es (deck + 6 posts + 2 handrails + 2 midrails) |
| `props/storage-barrel` | `storage-barrel` | Storage barrel | garden | **No** | 0 | 1 `cylinder` (bands `colliderMode: "none"`) |

## `@khr3/cad` JSON Presets (`polyglotPresets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `05_roadside_junk_dumpster_prop` | `RoadsideSalvageDumpster` | **28** | **28** (26 `box`, 1 `sphere`, 1 `cylinder`) | **0 (0%)** | *(Fixed: `ScrapMound` → `sphere`)* |
| `06_phyllotaxis_tapered_pine_tree` | `PhyllotaxisTaperedPineTree` | **29** | **29** (28 `cylinder`, 1 `capsule`) | **0 (0%)** | *(Fixed: `RootButtress`, 23 whorl tufts, `LeaderSpire` → tapered `cylinder`s)* |

## Easy Wins to Pure KHR Implicit Shapes

- **`pine-tree` (3 hulls) & `PhyllotaxisTaperedPineTree` (25 hulls):** `KHR_implicit_shapes` `cylinder` supports `radiusTop: 0` (exact cones/frustums!).
- **`stone-lantern` (`PagodaRoof`, 1 hull):** Tapered `cylinder` (`radiusBottom > radiusTop`).
- **`garden-rock` (`BoulderMain`, 1 hull) & `ScrapMound_Hull` (1 hull):** `sphere` or tapered `capsule`.
- **`door-opening` (3 hulls):** Emit 3 `box`es directly instead of `profileSolid` convex cells.
