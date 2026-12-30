# People (`people`)

- **Kolmo Workstation:** `people` (`People`)
- **Source:** [`src/people/index.ts`](file:///Users/nate/Documents/Github/Kolmo/src/people/index.ts)
- **Archetypes:** **1**
- **Using mesh approximations (`convexHull` / `trimesh`):** **0 / 1 (0%)**
- **100% real `KHR_implicit_shapes`:** **1 / 1 (100%)**

## Archetypes

| Archetype Key | ID | Label | Uses Mesh Approx? | KHR Implicit Shapes Used |
| :--- | :--- | :--- | :--- | :--- |
| `people/person` | `person` | Person | **No** | 1 × `capsule` (`radiusTop: 0.3`, `radiusBottom: 0.3`, `height: max(0.25, heightM - 0.6)`) |

## Notes

- Zero `convexHull` or `trimesh` colliders — uses a single analytical `KHR_implicit_shapes` `capsule` scaled from `heightM`.
