# Aerial & Space (`aviation` / `aircraft` + `space` + CAD Preset)

- **Kolmo Workstation:** `aviation` (`Aerial`)
- **Sources:** [`src/aircraft/vehicleSpecs.ts`](file:///Users/nate/Documents/Github/Kolmo/src/aircraft/vehicleSpecs.ts), [`src/aircraft/glbExporter.ts`](file:///Users/nate/Documents/Github/Kolmo/src/aircraft/glbExporter.ts), [`src/cars/compiler.ts`](file:///Users/nate/Documents/Github/Kolmo/src/cars/compiler.ts), [`src/cad/polyglotPresets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/polyglotPresets.json)
- **Procedural Archetypes:** **7** (6 aircraft + 1 spacecraft) — **0 / 7 (0%)** use mesh approximations (100% `box`)
- **@khr3/cad JSON Presets:** **1** (`04_scout_heli_rotorcraft`) — **5 / 21 colliders (23.8%)** are `convexHull`

## Procedural Archetypes (`KOLMO_ARCHETYPES`)

| Archetype Key | ID | Label | Uses Mesh Approx? | KHR Implicit Shapes Used |
| :--- | :--- | :--- | :--- | :--- |
| `aircraft/helicopter` | `helicopter` | Light Scout Rotorcraft | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `aircraft/quad-drone` | `quad-drone` | Heavy Cargo Quadrotor | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `aircraft/prop-plane` | `prop-plane` | STOL Utility Bush Plane | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `aircraft/supersonic-jet` | `supersonic-jet` | Delta Supersonic Spaceplane | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `aircraft/starfighter` | `starfighter` | 6DOF Space Interceptor | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `aircraft/jetpack` | `jetpack` | Twin-Bell Vector Jetpack | **No** | Compound `box` colliders (`chassisColliders` + per-joint `box`es) |
| `space/spacecraft` | `spacecraft` | Kolmogorov Spacecraft | **No** | 2 compound `box` colliders (fuselage + delta wing) |

## `@khr3/cad` JSON Preset (`polyglotPresets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `04_scout_heli_rotorcraft` | `ScoutHeliRotorcraft` | **21** | **16** (8 `box`, 8 `cylinder`) | **5 (23.8%)** | `LandingSkid_Hull`, `LandingSkid_Mx_Hull`, `FuselageCabin_Cell_0`, `CanopyGlazing_Cell_0`, `VerticalFin_Cell_0` |

## Path to Pure KHR Implicit Shapes

- Replace `LandingSkid` sweep hulls with `capsule`/`cylinder` skid tubes + strut `cylinder`s, `VerticalFin` with an oriented `box`, and `FuselageCabin`/`CanopyGlazing` with `box`/`capsule` compounds.
