# Kolmo CAD

Kolmo CAD authors assets across the Kolmogorov domains, including architecture, vehicles, props and characters. Run `npm ci`, then `npm run dev` and open `/`. Run `npm run verify` to check the library, site and asset tests.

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
import { compileAssetRecipe, exportAssetRevision } from "@pinkaphant/kolmo";
import { applyCadRecipeParams } from "@khr3/cad/declarative";
import { disposeKhrBundle } from "@khr3/core/bundle";

const asset = compileAssetRecipe({
    archetype: "screens/flat-monitor",
    parameters: { widthM: {value: 70, unit: "cm"}, heightM: "widthM / 2" }
});
try {
    // asset.document is the monitor's khr3 CAD schema. The height expression follows the width.
    const params = applyCadRecipeParams(asset.document.params, { widthM: 0.74 }, asset.document.units);
    const glb = await exportAssetRevision({ ...asset, document: { ...asset.document, params } });
    // The new height is 0.37 m, and the GLB carries the schema with both edits.
} finally {
    disposeKhrBundle(asset.bundle);
}
```

The public compiler accepts YAML, JSON, workshop documents and native CAD documents. Workshop documents preserve expressions, display units and component edits in GLB scene extras under `kolmoWorkshop`. Native drawings expose the full KHR3 document and compiled landmark descriptors. Use `getArchetype(key).build(parameters, choices)` for a fresh KHR3 asset bundle.

## Implementation and checks

- KHR3 CAD compiles editable solids, resolves dimensions and measures stock. KHR3 core handles assembly metadata and GLB interchange.
- The browser editor compares assets, retains revisions, fits references, inspects exploded assemblies, and exports editable recipes and GLB.
- Exported assemblies retain authored mass properties, colliders, joints, attachment frames and sockets. The Gate uses KHR primitive shapes for imported convex colliders when KHR3 recognizes the geometry, with mesh hulls for other shapes.
