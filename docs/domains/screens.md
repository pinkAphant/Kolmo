# Screens (`screens`)

- **Kolmo Workstation:** `screens` (`Screens`)
- **Source:** [`src/screens/compiler.ts`](file:///Users/nate/Documents/Github/Kolmo/src/screens/compiler.ts)
- **Archetypes:** **11**
- **Using mesh approximations (`convexHull` / `trimesh`):** **0 / 11 (0%)**
- **100% real `KHR_implicit_shapes`:** **11 / 11 (100%)**

## Archetypes

| Archetype Key | ID | Label | Uses Mesh Approx? | KHR Implicit Shapes Used |
| :--- | :--- | :--- | :--- | :--- |
| `screens/crt-tv` | `crt-tv` | CRT TV | **No** | Compound `box` colliders |
| `screens/flat-monitor` | `flat-monitor` | Flat Monitor | **No** | Compound `box` colliders |
| `screens/arcade-cabinet` | `arcade-cabinet` | Arcade Cabinet | **No** | Compound `box` colliders |
| `screens/jumbotron` | `jumbotron` | Jumbotron | **No** | Compound `box` colliders |
| `screens/smart-phone` | `smart-phone` | Smart Phone | **No** | Compound `box` colliders |
| `screens/y2k-phone` | `y2k-phone` | Y2K Phone | **No** | Compound `box` colliders |
| `screens/car-headunit` | `car-headunit` | Car Headunit | **No** | Compound `box` colliders |
| `screens/appliance-vfd` | `appliance-vfd` | Appliance VFD | **No** | Compound `box` colliders (chassis + hinged `door_fl` `box`) |
| `screens/led-marquee` | `led-marquee` | LED Marquee | **No** | Compound `box` colliders |
| `screens/fuel-totem` | `fuel-totem` | Fuel Totem | **No** | Compound `box` colliders |
| `screens/cash-register` | `cash-register` | Cash Register | **No** | Compound `box` colliders (chassis + prismatic drawer `box`) |

## Notes

- Zero `convexHull` or `trimesh` colliders anywhere in `src/screens/compiler.ts` — every collider is an analytical `KHR_implicit_shapes` `box`.
