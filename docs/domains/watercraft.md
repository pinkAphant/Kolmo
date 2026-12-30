# Marina (`marine` / `watercraft` + CAD Preset)

- **Kolmo Workstation:** `marine` (`Marina`)
- **Sources:** [`src/watercraft/vessels/registry.ts`](file:///Users/nate/Documents/Github/Kolmo/src/watercraft/vessels/registry.ts), [`src/watercraft/khrAuthoring.ts`](file:///Users/nate/Documents/Github/Kolmo/src/watercraft/khrAuthoring.ts), [`src/watercraft/vessels/hullLoft.ts`](file:///Users/nate/Documents/Github/Kolmo/src/watercraft/vessels/hullLoft.ts), [`src/watercraft/vessels/personalCraft.ts`](file:///Users/nate/Documents/Github/Kolmo/src/watercraft/vessels/personalCraft.ts), [`src/cad/polyglotPresets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/polyglotPresets.json)
- **Procedural Archetypes:** **12** — **12 / 12 (100%)** use `convexHull` (and `trimesh` on boardable GLB hulls/decks)
- **@khr3/cad JSON Presets:** **1** (`03_marina_cabin_cruiser_boat`) — **5 / 26 colliders (19.2%)** are `convexHull`

## Procedural Archetypes (`KOLMO_ARCHETYPES`)

| Archetype Key | ID | Label | Boardable | Uses Mesh Approx? | Mesh Approximation Pieces | Real KHR Implicit Pieces |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `watercraft/yacht` | `yacht` | Yacht | Yes | **Yes** | Lofted hull `displacementCells` + `collisionCells` (`convexHull`), non-box parts (`convexHull`; boardable hull & cutout interiors emit `trimesh` on GLB export) | 6+ interior furniture/counter/berth `box`es |
| `watercraft/canoe` | `canoe` | Canoe | No | **Yes** | Lofted hull `displacementCells` (`convexHull`), non-box hull/gunwale parts (`convexHull`) | 2+ thwart & seat `box`es |
| `watercraft/kayak` | `kayak` | Kayak | No | **Yes** | Lofted hull `displacementCells` (`convexHull`), non-box deck/cockpit parts (`convexHull`) | 1 seat pan `box` |
| `watercraft/fishing` | `fishing` | Fishing boat | No | **Yes** | Lofted hull `displacementCells` (`convexHull`), non-box console/hull parts (`convexHull`) | 3+ deck/console/seat `box`es |
| `watercraft/speed` | `speed` | Speed boat | No | **Yes** | Lofted deep-V hull `displacementCells` (`convexHull`), non-box parts (`convexHull`) | 5+ seating/console `box`es |
| `watercraft/pwc` | `pwc` | Personal watercraft | No | **Yes** | Faceted hull `displacementCells` (`convexHull`), 6 non-box saddle/deck/hood parts (`convexHull`) | 0 |
| `watercraft/sailboat` | `sailboat` | Sailboat | No | **Yes** | Lofted ballasted hull `displacementCells` (`convexHull`), keel/mast/collider parts (`convexHull`) | 1+ cockpit `box` |
| `watercraft/classic` | `classic` | Classic ship | No | **Yes** | Lofted timber hull `displacementCells` (`convexHull`), non-box parts (`convexHull`) | 1+ deck `box` |
| `watercraft/tug` | `tug` | Tug boat | Yes | **Yes** | Lofted hull `displacementCells` + `collisionCells` (`convexHull`), non-box parts (`convexHull`; boardable hull & cutout interiors emit `trimesh` on GLB export) | Kit `box`es (winch, bitt, stairs/cabins) |
| `watercraft/bodyboard` | `bodyboard` | Bodyboard | No | **Yes** | Shaped board `displacementCells` (`convexHull`) + lofted core (`convexHull`) | 0 |
| `watercraft/surfboard` | `surfboard` | Surfboard | No | **Yes** | Shaped board `displacementCells` (`convexHull`) + lofted core/fin (`convexHull`) | 0 |
| `watercraft/tube` | `tube` | Inner tube | No | **Yes** | 12 toroidal `displacementCells` (`convexHull` ring segments) | 0 |

## `@khr3/cad` JSON Preset (`polyglotPresets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `03_marina_cabin_cruiser_boat` | `MarinaCabinCruiser` | **26** | **21** (16 `box`, 4 `cylinder`, 1 `capsule`) | **5 (19.2%)** | `LowerChineHull_Cell_0`, `BowPeak_Cell_0`, `CabinWindshield_Cell_0`, `BowRail_Hull`, `BowRail_Mx_Hull` |

## Path to Pure KHR Implicit Shapes

- **Boards (`bodyboard`, `surfboard`):** 1–3 angled `box`/`capsule` slabs + thin `box` fin.
- **Inner tube (`tube`):** 12 tangent `capsule`/`cylinder` segments in a ring.
- **Boats & ships:** Stepped `box`/`capsule` keel + bilge + side-wall compounds; replace `BowRail` sweeps with `cylinder` rail segments and `CabinWindshield` with an angled `box`.
