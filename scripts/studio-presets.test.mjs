import test from "node:test";
import assert from "node:assert/strict";
import { disposeKhrBundle, loadKhrGlb, parseGlbJson, validateKhrGlb } from "../src/cad/khr/index.ts";
import { assetMetadataOptions, readKolmoBundle } from "@pinkaphant/kolmo/cad";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle, exportKhrBundleToGlb } from "@pinkaphant/kolmo/cars";
import { ARCHETYPE_SPECS, compileAircraftBundle } from "@pinkaphant/kolmo/aircraft";
import { VESSEL_IDS, compileVesselBundle } from "@pinkaphant/kolmo/watercraft";
import { HOUSE_PRESET_RECIPES, compileBuildingBundle } from "@pinkaphant/kolmo/buildings";
import { SCREEN_ARCHETYPE_IDS, compileScreenBundle } from "@pinkaphant/kolmo/screens";
import { compilePersonBundle, exportPersonBundleToKhrGlb } from "@pinkaphant/kolmo/people";

const groups = [
  ["cars", Object.keys(CAR_RECIPE_PRESETS), key => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS[key].recipe)],
  ["aircraft", Object.keys(ARCHETYPE_SPECS), compileAircraftBundle],
  ["watercraft", VESSEL_IDS, compileVesselBundle],
  ["buildings", HOUSE_PRESET_RECIPES.map(p => p.id), compileBuildingBundle],
  ["screens", SCREEN_ARCHETYPE_IDS, compileScreenBundle],
  ["people", ["default"], () => compilePersonBundle()],
];

function assertAssembly(source, loaded, label) {
  assert.equal(loaded.bodies.length, source.bodies.length, label);
  assert.deepEqual(loaded.scene.animations.map(c => c.name), source.scene.animations.map(c => c.name), label);
  const colliders = b => b.bodies.reduce((total, body) => total + body.colliders.length, 0);
  assert.equal(colliders(loaded), colliders(source), label);
  assert.ok(Math.abs(loaded.totalDynamicMass - source.totalDynamicMass) < 1e-4, label);
  assert.equal(loaded.propellers.length, source.propellers.length, label);
  assert.equal(loaded.wheels.length, source.wheels.length, label);
  for (const wheel of source.wheels) {
    const actual = loaded.wheels.find(w => w.nodeName === wheel.nodeName);
    assert.ok(actual, label);
    for (const key of ["brake", "driveTorqueWeight", "tireGripFactor", "lngSlipRatioCurveData", "latSlipRatioCurveData"]) {
      assert.deepEqual(actual[key], wheel[key], label + " " + key);
    }
  }
  // The importer may also expose short aliases for named socket nodes.
  for (const name of Object.keys(source.socketPoses)) {
    assert.ok(loaded.socketPoses[name], label + " " + name);
  }
}

for (const [group, presets, compile] of groups) {
  test(`CAD Studio ${group} presets survive KHR3 export, import and re-export`, async () => {
    assert.ok(presets.length);
    for (const preset of presets) {
      const bundle = compile(preset);
      const label = `${group}: ${preset}`;
      const owned = [bundle];
      try {
        assert.ok(bundle.scene.children.length, label);
        for (let pass = 0; pass < 2; pass++) {
          const save = group === "people" && pass === 0 ? exportPersonBundleToKhrGlb : exportKhrBundleToGlb;
          const bytes = await save(owned[pass]);
          const validation = validateKhrGlb(bytes);
          assert.ok(validation.valid, label + " " + validation.issues.join(", "));
          if (bundle.wheels.length || bundle.propellers.length) {
            const { nodes } = parseGlbJson(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
            for (const part of [...bundle.wheels, ...bundle.propellers]) {
              const node = nodes.find(n => n.name === part.nodeName);
              assert.equal(node?.extras?.ecctrl?.id, part.nodeName, label);
            }
            for (const wheel of bundle.wheels) {
              const { ecctrl } = nodes.find(n => n.name === wheel.nodeName).extras;
              assert.equal(ecctrl.driveWheel, wheel.drive, label);
              assert.equal(ecctrl.brakeWheel, wheel.brake, label);
            }
          }
          const raw = await loadKhrGlb(bytes, assetMetadataOptions());
          owned.push(raw);
          const loaded = readKolmoBundle(raw);
          owned[pass + 1] = loaded;
          assertAssembly(bundle, loaded, label);
        }
      } finally {
        for (const asset of owned) disposeKhrBundle(asset, { disposeTemplate: true });
      }
    }
  });
}

test("Marina exports each live editor rig with its current parts and joints", async () => {
  // Resolve the station's TypeScript and .js specifiers as the site does.
  const { createServer } = await import("vite");
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const station = await vite.ssrLoadModule("/site/stations/marina/engine/vessels/registry.ts");
    const { exportAndValidateVesselKhrGlb } = await vite.ssrLoadModule("/site/stations/marina/engine/khrAuthoring.ts");
    for (const id of station.VESSEL_IDS) {
      const rig = station.createVesselRig(id);
      try {
        const report = await exportAndValidateVesselKhrGlb(rig);
        assert.ok(report.valid, id + " " + report.issues.join(", "));
        assert.ok(report.colliderCount > 0 && report.dynamicBodyCount > 0, id);
      } finally {
        station.disposeVesselRig(rig);
      }
    }
  } finally {
    await vite.close();
  }
});

test("every House catalog entry resolves to a local KHR3 model", async () => {
  const { readFileSync } = await import("node:fs");
  const index = new URL("../site/stations/house/engine/glb-catalog.json", import.meta.url);
  const { count, items } = JSON.parse(readFileSync(index, "utf8"));
  assert.ok(count > 0);
  assert.equal(items.length, count);
  for (const [name] of items) {
    assert.match(name, /^[\w.-]+\.glb$/i);
    const model = new URL("../site/public/house/" + name, import.meta.url);
    const validation = validateKhrGlb(readFileSync(model));
    assert.ok(validation.valid, name + " " + validation.issues.join(", "));
  }
});
