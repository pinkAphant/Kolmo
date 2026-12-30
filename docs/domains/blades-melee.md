# Equipment: Melee / Blades (`equipment` / `blades`)

- **Kolmo Workstation:** `equipment` (`Equipment`)
- **Source:** [`src/blades/presets.ts`](file:///Users/nate/Documents/Github/Kolmo/src/blades/presets.ts), [`src/blades/exporter.ts`](file:///Users/nate/Documents/Github/Kolmo/src/blades/exporter.ts)
- **Archetypes:** **13**
- **Using mesh approximations (`convexHull` / `trimesh`):** **0 / 13 (0%)**
- **100% real `KHR_implicit_shapes`:** **13 / 13 (100%)** *(caveat below: currently 1 coarse AABB `box` per weapon)*

## Archetypes

| Archetype Key | ID | Label | Handedness | Uses Mesh Approx? | KHR Implicit Shapes Used |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `blades/short_sword` | `short_sword` | Short Sword | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/long_sword` | `long_sword` | Long Sword | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/heavy_sword` | `heavy_sword` | Heavy Two-Hander | 2H | **No** | 1 × `box` (overall AABB) |
| `blades/scimitar` | `scimitar` | Curve Scimitar | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/dagger` | `dagger` | Compact Dagger | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/spear` | `spear` | Long Spear | 2H | **No** | 1 × `box` (overall AABB) |
| `blades/cane` | `cane` | Hook Cane | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/crowbar` | `crowbar` | Wrecking Crowbar | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/tire_iron` | `tire_iron` | Tire Iron | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/mace` | `mace` | Twenty-Spike Mace | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/hatchet` | `hatchet` | Salvage Hatchet | 1H | **No** | 1 × `box` (overall AABB) |
| `blades/chainsaw` | `chainsaw` | Jointed Chainsaw | 2H | **No** | 1 × `box` (overall AABB) |
| `blades/bright_saber` | `bright_saber` | Bright Saber | 1H | **No** | 1 × `box` (overall AABB) |

## Caveat (Coarse Single-Box Collider)

- While **none** of the 13 melee archetypes use `convexHull` or `trimesh`, [`compileMeleeBundle()`](file:///Users/nate/Documents/Github/Kolmo/src/blades/exporter.ts#L101-L166) wraps the entire weapon in a **single axis-aligned bounding `box`** (`computeLocalBounds(scene)`).
- For cleaner compound KHR physics shapes (still 100% `KHR_implicit_shapes`):
  - **Swords / Daggers / Bright Saber:** `cylinder` grip + `box` crossguard + `box` (or `capsule` for `bright_saber` beam) blade + `sphere`/`cylinder` pommel.
  - **Mace:** `cylinder` shaft + `sphere` head.
  - **Spear / Hatchet / Crowbar / Cane / Tire Iron:** `cylinder`/`capsule` shaft + `box` blade/head/hook.
  - **Chainsaw:** `box` engine housing + `box` guide bar + `cylinder` front bail handle.
