# Equipment: Firearms (`equipment` / `firearms` + CAD Preset)

- **Kolmo Workstation:** `equipment` (`Equipment`)
- **Sources:** [`src/firearms/weaponSpecs.ts`](file:///Users/nate/Documents/Github/Kolmo/src/firearms/weaponSpecs.ts), [`src/firearms/compiler.ts`](file:///Users/nate/Documents/Github/Kolmo/src/firearms/compiler.ts), [`src/cad/polyglotPresets.json`](file:///Users/nate/Documents/Github/Kolmo/src/cad/polyglotPresets.json)
- **Procedural Archetypes:** **7** — **0 / 7 (0%)** use mesh approximations (100% `box`, `cylinder`, `capsule`)
- **@khr3/cad JSON Presets:** **1** (`02_pewpew_recoil_launcher`) — **20 / 33 colliders (60.6%)** are `convexHull`

## Procedural Archetypes (`KOLMO_ARCHETYPES`)

| Archetype Key | ID | Label | Uses Mesh Approx? | Compiled Bodies & Real KHR Implicit Shapes |
| :--- | :--- | :--- | :--- | :--- |
| `firearms/pistol` | `pistol` | Semi-Auto Pistol | **No** | `Receiver` (`box`), `Slide` (`box`) — spec also defines hammer/trigger/mag (`box`), chamber (`cylinder`) |
| `firearms/revolver` | `revolver` | Revolver | **No** | `Receiver` (`box`), `Slide`/cylinder (`cylinder`) — spec also defines crane/hammer/trigger (`box`), speedloader (`cylinder`) |
| `firearms/shotgun` | `shotgun` | Pump Shotgun | **No** | `Receiver` (`box`), `Slide`/bolt (`box`), `Pump_Action` (`cylinder`) — spec also defines gate/hammer/trigger/lifter (`box`) |
| `firearms/smg` | `smg` | Compact SMG | **No** | `Receiver` (`box`), `Slide`/bolt (`box`) — spec also defines cover/hammer/trigger/mag (`box`) |
| `firearms/bolt-rifle` | `bolt-rifle` | Bolt-Action Rifle | **No** | `Receiver` (`box`), `Slide`/bolt (`cylinder`) — spec also defines hammer/trigger/mag (`box`) |
| `firearms/rotary-gl` | `rotary-gl` | Rotary 40mm Launcher | **No** | `Receiver` (`box`), `Slide`/cylinder (`cylinder`) — spec also defines chamber/hammer/trigger (`box`), speedloader (`cylinder`) |
| `firearms/rpg` | `rpg` | Rocket Launcher | **No** | `Receiver` (`box`), `Slide`/chamber (`cylinder`) — spec also defines warhead/mag (`capsule`), hammer/trigger (`box`) |

## `@khr3/cad` JSON Preset (`polyglotPresets.json`) — Exact Compiled Counts

| Slug | Document Name | Total Colliders | Real KHR Implicit | Mesh Approx (`convexHull`) | Offending Collider Nodes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `02_pewpew_recoil_launcher` | `PewPewPlasmaLauncher` | **33** | **13** (9 `box`, 3 `cylinder`, 1 `capsule`) | **20 (60.6%)** | `TriggerGuard_Cell_0..7` (8), `MuzzleBrakeBore_Cell_0..11` (12) — both are bored `profile` rings |

## Path to Pure KHR Implicit Shapes

- Replace `TriggerGuard` (8 `convexHull`s) with 3 `box` bars (bottom + front + rear) and `MuzzleBrakeBore` (12 `convexHull`s) with a `cylinder` barrel collar.
