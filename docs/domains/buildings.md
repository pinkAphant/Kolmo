# Architecture (`architecture` / `buildings` + 14 C12 CAD Presets)

- **Kolmo Workstation:** `architecture` (`Architecture`)
- **Sources:** [`src/buildings/houseRecipes.ts`](file:///Users/nate/Documents/Github/Kolmo/src/buildings/houseRecipes.ts), [`src/buildings/houseExporter.ts`](file:///Users/nate/Documents/Github/Kolmo/src/buildings/houseExporter.ts), [`src/cad/c12Presets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/c12Presets.json)
- **Procedural Building Presets:** **6** — **5 / 6 (83%)** use `convexHull` (only C12 triangle pieces)
- **@khr3/cad C12 JSON Presets (`c12Presets.json`):** **14** — **6 / 14 (43%)** use `convexHull` (**22 / 161 colliders = 13.7% mesh**, down from 34 / 161 after `@khr3/cad` orthogonal rect-frame promotion)

## Procedural Building Presets (`HOUSE_PRESET_RECIPES`)

| Archetype Key | ID | Label | Uses Mesh Approx? | Mesh Approximation Pieces (`convexHull`) | Real KHR Implicit Pieces (`box`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `buildings/cabin-cruiser` | `cabin-cruiser` | Cabin Cruiser Boat | **Yes** | `FoundationTriangle` pieces (`convexHull`) | `FoundationSquare`, `Floor`, `Doorway` (3–4 boxes), `DoorLeaf`, `Stairs`, `Roof`, interiors |
| `buildings/catamaran-houseboat` | `catamaran-houseboat` | Catamaran Houseboat | **Yes** | `FoundationTriangle` pieces (`convexHull`) | `FoundationSquare`, `Doorway`, `DoorLeaf`, `Roof`, interiors |
| `buildings/bay-cottage` | `bay-cottage` | Rambler Wing Villa | **Yes** | `FoundationTriangle` + `RoofTriangle` pieces (`convexHull`; gabled `RoofTriangle` = 3 hulls) | `FoundationSquare`, `Wall`, `Doorway`, `DoorLeaf`, `Roof`, interiors |
| `buildings/hex-lodge` | `hex-lodge` | Hex Ring Pavilion | **Yes** | `FoundationTriangle` + `RoofTriangle` pieces (`convexHull`) | `FoundationSquare`, `Wall`, `Doorway`, `DoorLeaf`, `Roof`, interiors |
| `buildings/diner-loft` | `diner-loft` | Corner Diner & Loft | **Yes** | `FoundationTriangle` piece(s) (`convexHull`) | `FoundationSquare`, `Street`, `Floor`, `Wall`, `Doorway`, `DoorLeaf`, `Stairs`, `Roof`, interiors |
| `buildings/starter-pad` | `starter-pad` | Single 3m Pad | **No** | **0** | 1 × `FoundationSquare` (`box`) |

## `@khr3/cad` C12 Presets (`src/cad/c12Presets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit (`box`) | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `foundation_sq` | `RustC12FoundationSquare` | 11 | **11** | **0** | — |
| `foundation_tri` | `RustC12FoundationTriangle` | 3 | 0 | **3** | `TriFootingPad_Cell_0`, `TriPlinthCore_Cell_0`, `TriTopWalkDeck_Cell_0` |
| `wall_doorway` | `RustC12WallDoorway` | 9 | 7 | **2** | `DoorwayPier_Cell_0`, `DoorwayPier_Mx_Cell_0` *(rectangular piers built as `profile`!)* |
| `insert_single_door_armored_hatch` | `RustInsertArmoredSingleDoorHatch` | 12 | **12** | **0** | — |
| `wall_window` | `RustC12WallWindow` | 8 | 4 | **4** | `WindowSillWall_Cell_0`, `WindowHeaderWall_Cell_0`, `WindowSidePier_Cell_0`, `WindowSidePier_Mx_Cell_0` *(rectangular slabs built as `profile`!)* |
| `insert_window_reinforced_glass` | `RustInsertReinforcedGlassWindow` | 11 | **11** | **0** | — |
| `insert_window_shutters_pair` | `RustInsertWoodShuttersPair` | 14 | **14** | **0** | — |
| `wall_frame` | `RustC12WallFrame` | 5 | 3 | **2** | `PortalColumn_Cell_0`, `PortalColumn_Mx_Cell_0` *(rectangular columns built as `profile`!)* |
| `insert_garage_door_rollup` | `RustInsertGarageDoorRollup` | 28 | **28** | **0** | — |
| `insert_double_door` | `RustInsertDoubleDoor` | 15 | **15** | **0** | — |
| `floor_frame_sq` | `RustC12FloorFrameSquare` | 8 | **8** | **0** | *(Fixed: `@khr3/cad` now promotes rect-in-rect `perforated` profiles to 4 disjoint `box`es)* |
| `insert_ladder_hatch_sq` | `RustInsertLadderHatchSquare` | 17 | **17** | **0** | *(Fixed: `SteelHatchCoaming` now promotes to 4 disjoint `box`es)* |
| `floor_frame_tri` | `RustC12FloorFrameTriangle` | 6 | 0 | **6** | `TriLowerStructuralRim_Cell_0..2`, `TriUpperDeckRabbetPlate_Cell_0..2` |
| `insert_ladder_hatch_tri` | `RustInsertLadderHatchTriangle` | 14 | 9 | **5** | `TriSteelHatchCoaming_Cell_0..3`, `TriDiamondPlateLid_Cell_0` |
| **Total (14 C12 presets)** | | **161** | **139 (86.3%)** | **22 (13.7%)** | |

## Easy Wins

- **20 of the 34 `convexHull`s in `c12Presets.json`** (`wall_doorway`, `wall_window`, `wall_frame`, `floor_frame_sq`, `insert_ladder_hatch_sq`) are literally axis-aligned rectangular slabs/frames authored with `profile` instead of `box` — swapping them to `box` cuts C12 preset mesh hulls by **59%** immediately!
