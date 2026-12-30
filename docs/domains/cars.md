# Automotive (`garage` / `chassis` + CAD Preset)

- **Kolmo Workstation:** `garage` (`Automotive`)
- **Sources:** [`src/cars/garage/vehicleSpecs.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cars/garage/vehicleSpecs.ts), [`src/cars/garage/rigBundle.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cars/garage/rigBundle.ts), [`src/cars/garage/parts/buildContext.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cars/garage/parts/buildContext.ts), [`src/cars/garage/parts/frontClip.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cars/garage/parts/frontClip.ts), [`src/cad/polyglotPresets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/polyglotPresets.json)
- **Procedural Archetypes:** **6** — **6 / 6 (100%)** use `convexHull` mesh approximations
- **@khr3/cad JSON Presets:** **1** (`01_fastback_coupe_car`) — **2 / 31 colliders (6.5%)** are `convexHull` *(down from 50 / 75 after replacing 48 rim annulus cells with 4 `cylinder` rims)*

## Procedural Archetypes (`KOLMO_ARCHETYPES`)

| Archetype Key | ID | Label | Uses Mesh Approx? | Mesh Approximation Pieces (`convexHull`) | Real KHR Implicit Pieces |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `chassis/pickup` | `pickup` | Kolmogorov Pickup | **Yes** | Exterior hull panels (`panelSolid`), 2 door skins/headers/posts (`panelCells`), `chassis_wheelhouses` (`liner_cell_*`), tapered `chassis_pan` (`pan_taper_*`), non-primitive interior/powertrain meshes | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |
| `chassis/pickup-ext` | `pickup-ext` | Kolmogorov Pickup Extended Cab | **Yes** | Exterior hull panels, 2 extended-cab doors (`panelCells`), `chassis_wheelhouses`, tapered `chassis_pan`, non-primitive sub-meshes | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |
| `chassis/car-2door-trunk` | `car-2door-trunk` | Kolmogorov Coupe | **Yes** | Exterior hull panels, 2 doors (`panelCells`), hood, trunk, fenders, quarters, `chassis_wheelhouses`, tapered `chassis_pan` | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |
| `chassis/car-4door-trunk` | `car-4door-trunk` | Kolmogorov Sedan | **Yes** | Exterior hull panels, 4 doors (`panelCells`), hood, trunk, fenders, quarters, `chassis_wheelhouses`, tapered `chassis_pan` | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |
| `chassis/minivan` | `minivan` | Kolmogorov Minivan | **Yes** | Exterior hull panels, 4 doors (`panelCells`), hood, liftgate, quarters, `chassis_wheelhouses`, tapered `chassis_pan` | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |
| `chassis/suv-4door` | `suv-4door` | Kolmogorov SUV 4D | **Yes** | Exterior hull panels, 4 doors (`panelCells`), hood, liftgate, quarters, `chassis_wheelhouses`, tapered `chassis_pan` | Straight floor-pan stretches (`box`), bumper beams & door rails (`box`), glass panes (`box`) |

## `@khr3/cad` JSON Preset (`polyglotPresets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `01_fastback_coupe_car` | `FastbackSportCoupe` | **31** | **29** (17 `box`, 12 `cylinder`) | **2 (6.5%)** | `FastbackCabin_Cell_0`, `CabinGlass_Cell_0` *(48 rim annulus hulls replaced with `cylinder`s)* |

## Path to Pure KHR Implicit Shapes

- Replace `FastbackSportCoupe` wheel rim `profile: annulus` colliders (48 `convexHull`s!) with solid `cylinder` colliders (the tire already surrounds the rim!).
- Replace flat/angled body panels (hood, roof, trunk/tailgate, doors, fenders, cabin) with oriented `box` colliders (`localQuaternion`) or multi-box compounds around window openings.
- Replace wheelhouse arches with 3–5 oriented `box` plates and tapered floor-pan spans with overlapping `box` slabs.
