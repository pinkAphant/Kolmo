# Stack (read this first)

Live engine. Ignore `wheen`, `NoFog`, `NoFog2`, `NoFog-4`, `Clarity`, `Clarity2`, `dream`, `dream99`, `Foggy`. Those are dead ends.

Repos sit side by side under `~/Documents/GitHub`. Kolmo is the product. The others are libraries and makers.

## Who owns what

| Layer | Package / repo | Owns |
|---|---|---|
| Tires, body control | `@pinkaphant/ecctrl@2.0.4-beta.15` (`ecctrl/`) | `Ecctrl` character, `EcctrlVehicle`, `ShapeCastWheel`, `ThrustPropeller`, slip curves, water mixer. Docs: `ecctrl/docs/api-reference.md`. Example car: `ecctrl/example/map/SpeedwayMap.tsx`. |
| GLB physics | `@khr3/core@0.3.3` | Load a GLB, `KHR_physics_rigid_bodies`, joints, `KhrVehicle`. |
| Buildings | `@khr3/c12@0.4.2` | Cyclotomic 3 m kit. Real frames, not fake doors. |
| Roads | `@khr3/roads@0.1.4` | Ribbons. Mile High uses this. |
| World sim pieces | `@khr3/world@0.2.1` | Heightfield, water, zones. The playable world app is `threejs-khr-world`, not this package. |
| Props | `@khr3/assets@0.2.10` | R2 vault client and GLB CDN. |
| Game | `@pinkaphant/kolmo@0.25.10` | Koota ECS, SI gate, Toolgun, WebMCP, six templates, damage/decals. |

`@khr3/vehicles` (`khr3-cars`) `0.1.1` did not publish. Do not depend on it.

## How a car actually moves

1. Author or import a GLB. Joints named in the file are the doors, hood, and bumpers. They are revolute. They open. A hit can shear them.
2. `bakeGateAssetGlb` (`Kolmo/src/gate.ts`) measures the mesh, yaws it, and sets one axis in metres. Up is `+Y`. Nose is `+Z`. Vehicle default is **4.4 m on Z**. A Tripo “1 m” car is not 1 m.
3. `Kolmo/src/Vehicle.tsx` mounts `@khr3/core` `KhrVehicle` and holds an `EcctrlVehicleHandle` from `@pinkaphant/ecctrl/vehicle`.
4. Wheels are `ShapeCastWheel` inside `EcctrlVehicle`. They shape-cast, spring (`springK` / `dampingC`), and grip through `lngSlipRatioCurveData` / `latSlipRatioCurveData`. Land input is `forward`, `backward`, `brake`, steer. `throttle` and `boost` are the water-screw path (`waterConfig` on the vehicle).
5. On the wake frame, wheel speed is 0, so the spring would launch the car. `ShapeCastWheel` drops `floatingImpulse` for that one frame (`ecctrl` `2.0.4-beta.15`). Do not remove it.
6. `<Physics timeStep="vary">` always. Controllers run in `useFrame` and scale impulses by `world.timestep`. No `useState` inside `useFrame`.

Crash damage, door slam, and decals live in `Kolmo/src/Vehicle.tsx`. Tire forces do not.

## Make a thing

The garage, house, and world apps are workbenches. The builders already live in the engine. `threejs-khr-garage/src/engine/vehicleBuilder.ts` and `Kolmo/src/cars/garage/vehicleBuilder.ts` are the same CAD; Kolmo's copy only adds `.js` import suffixes. Do not fork a third builder. New cars are compiled here:

```ts
import { compileKolmogorovCarBundle, compileKolmogorovRecipeBundle } from "@pinkaphant/kolmo/cars";
import { Vehicle } from "@pinkaphant/kolmo";

const bundle = compileKolmogorovRecipeBundle("beige-bugatti");
// or compileKolmogorovCarBundle(0xBFA4D5AC)
<Vehicle id="bug" bundle={bundle} />;
```

`compileKolmogorovRecipeBundle` accepts `"ae86-coupe"`, `"group-b-rally"`, `"baja-trophy"`, `"beige-bugatti"`. `buildProceduralVehicle` is the same loft: cab, hinged doors, front clip, rear body, powertrain. `rigToKhrBundle` stamps the KHR joints. `KhrVehicle` then mounts `ShapeCastWheel` from `bundle.wheels`.

A block of city is `<Settlement batches={...} hingedDoors />` (`Kolmo/src/Settlement.tsx`). Pieces are the C12 kit from `@khr3/c12` through `Kolmo/src/world.ts`: `FoundationSquare`, `Wall`, `Doorway`, `DoorLeaf`, `Floor`, `Roof`, `Stairs`. The house workbench (`threejs-khr-house/src/engine/houseRecipes.ts`) only places those same `@khr3/c12` pieces and saves a GLB. It is not a second architecture system.

`threejs-khr-world` already consumes the engine: `src/core/worldAssetLoader.ts` calls `compileKolmogorovCarBundle`. Leave that app as the island scene. Point it at `@pinkaphant/kolmo@0.25.10`.

## Spawn

WebMCP tools in `Kolmo/src/mcp/webmcp.ts`:

- `spawn_vault_asset` — any vault key or `.glb` URL, `kind: "vehicle" | "prop"`.
- `spawn_r2_car` — vehicle alias.
- `spawn_gene_car` — 32-bit BoxCar gene, no file.

Toolgun studio (`Kolmo/src/ToolgunStudio.tsx`) is the same gate with a UI.

## Makers (`threejs-khr-*`)

Private workbenches. They write GLBs. They are not the game.

| Repo | Makes |
|---|---|
| `threejs-khr-garage` | Cars, BoxCar genes, KHR rigid bodies |
| `threejs-khr-house` | C12 buildings, hinged doors |
| `threejs-khr-flight` | Aircraft, 6DOF, propellers |
| `threejs-khr-marina` | Hulls |
| `threejs-khr-body` | Rigs |
| `threejs-khr-melee` | Blades, grips |
| `threejs-khr-armory` | Guns, slides |
| `threejs-khr-world` | The island / highway / urban scene. Loads `CubicWave/out_sand3d/*.glb` by URL. `PlayerRig.tsx` already has a vehicle ref. |

## CubicWave

Python `sand3d` programs compile to Khronos-valid GLBs (real door joints, implicit shapes, physics). The fine-tune writes those programs. Wishlist runner: `CubicWave/tools/run_wishlist.py`. Local model notes: `CubicWave/docs/SAND3D_LOCAL.md`. Do not reimplement sand3d in TypeScript.

## Versions Kolmo is on

`Kolmo/package.json` `@0.25.10`: ecctrl `2.0.4-beta.18`, core `^0.3.3`, c12 `^0.4.2`, roads `^0.1.4`, world `^0.2.1`, assets `^0.2.10`.

## Do not

- Restart a game inside `wheen`, `NoFog*`, `Clarity*`, or `dream*`.
- Put fog back. Kolmo rule is clear sky.
- Publish over an existing npm version. ecctrl betas go out with `npm publish --tag beta --access public`. khr packages use `latest`.
- Treat `ecctrl/docs/api-reference.md` imports of `"ecctrl/vehicle"` as the package name. The published import is `@pinkaphant/ecctrl/vehicle`.
