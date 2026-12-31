# Kolmo authoring

Run `npm ci`, then `npm run verify` to typecheck, build the library and game, and exercise the test suites. Run `npm run dev` and open `/cad.html` for CAD Studio or `/` for the island.

## Find a drawing

After building, `node bin/kolmo.mjs archetypes --all` lists the catalog. Run `node bin/kolmo.mjs inventory chassis/pickup` to inspect one assembly. Omit the key to inspect all stock assemblies. The inventory compiles the current drawings and reports the input schema, controls, choices, named components, materials, bodies, collider kinds, joints, sockets, wheels and propulsion.

## Author a pickup

Save this example as `pickup.yaml` and run `node bin/kolmo.mjs cad pickup.yaml pickup.glb`.

```yaml
archetype: chassis/pickup-ext
parameters:
  wheelbaseMm: {value: 2.9, unit: m}
  trackM: {value: 168, unit: cm}
  tireRadius: {value: 350, unit: mm}
  tireWidth: tireRadius * 0.7
  suspensionTravelM: {value: 28, unit: cm}
  engineHp: 320
choices:
  fourDoor: true
  drivetrain: awd
  finish: factory-gloss
  bodyColorHex: "#cd5100"
```

Bare numbers use the units in the input schema. Controls can display a different unit. The tire width expression follows the radius until you explicitly edit the width. An omitted track follows the body and tire dimensions. An explicit track fixes the distance between the left and right wheel centers.

## Use the same drawing in code

```ts
import { compileAssetRecipe, exportAssetGlb, editWorkshopParameter } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@khr3/core/bundle";

const asset = compileAssetRecipe({
    archetype: "screens/flat-monitor",
    parameters: { widthM: {value: 70, unit: "cm"}, heightM: "widthM / 2" }
});
try {
    if (asset.kind === "workshop") {
        const edited = editWorkshopParameter(asset.document, asset.schema, "widthM", 740);
        const glb = await exportAssetGlb(edited);
        // The width control uses millimeters. The new height is 0.37 m.
    }
} finally {
    disposeKhrBundle(asset.bundle);
}
```

The public compiler accepts YAML, JSON, workshop documents and native CAD documents. Workshop documents preserve expressions, display units and component edits in GLB scene extras under `kolmoWorkshop`. Native drawings expose the full KHR3 document and compiled landmark descriptors. Use `getArchetype(key).build(parameters, choices)` for a fresh runtime bundle. The React `Archetype` component accepts the same key as `name`.

## Implementation and checks

- `src/archetypes.ts` composes the game catalog. Domain drawings and gameplay choices live alongside their families. `src/workshopParameters.ts` defines accepted measurements and uses KHR3 for dimensional evaluation.
- KHR3 CAD builds solids, resolves mechanical dimensions, measures stock and solves hydrostatics. KHR3 core owns bundle and binary interchange. The R3F assembly entry point mounts colliders and joints and applies authored mass properties. Kolmo supplies controller settings, editor state and gameplay behavior.
- The catalog tests compare body transforms, mass properties, colliders, attachment frames, limits, sockets and display surfaces after GLB reload. They also mount stock assets in Rapier. Powered assembly tests run flight and marine inputs against both source and reloaded assemblies. Vehicle tests cover driving and detachment.
- Audio settings accept a local track for the session. Builds without the optional game soundtrack start with effects only. The television expects a local broadcast at `site/public/traffic.mp4`.
