import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
    CAR_YAML_RECIPE,
    STARTER_CAR_DOCUMENT,
    compileCadDocument,
    disposeKhrBundle,
    lowerKolmoRecipe,
    parseKolmoRecipe,
    validateKhrGlb,
} from "@pinkaphant/kolmo/cad";
import { exportKhrBundleToGlb } from "@pinkaphant/kolmo/cars";
import { admitAsset } from "@pinkaphant/kolmo/gate";
import {
    WORKSTATIONS,
    buildWorkshop,
    exportWorkshopComponent,
    newWorkshop,
} from "@pinkaphant/kolmo";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

describe("@khr3/cad Schema CAD Studio, kolmo/v1 YAML & the Workshop domains", () => {
    it("compiles STARTER_CAR_DOCUMENT, CAR_YAML_RECIPE, polyglotPresets, and c12Presets into valid KHR GLBs", async () => {
        const starterCompiled = compileCadDocument(STARTER_CAR_DOCUMENT);
        assert.ok(starterCompiled.landmarks.length >= 15, `Expected >= 15 parametric landmarks, got ${starterCompiled.landmarks.length}`);
        const starterGlb = await starterCompiled.toGlb(true);
        const starterReport = validateKhrGlb(starterGlb);
        assert.equal(starterReport.valid, true, `STARTER_CAR_DOCUMENT GLB invalid: ${starterReport.issues.join("; ")}`);

        const admitted = await admitAsset(new Uint8Array(starterGlb));
        try {
            assert.equal(admitted.kind, "vehicle");
            assert.ok(admitted.bundle.bodies.length >= 5);
        } finally {
            disposeKhrBundle(admitted.bundle);
        }

        const yamlDoc = lowerKolmoRecipe(parseKolmoRecipe(CAR_YAML_RECIPE));
        const yamlCompiled = compileCadDocument(yamlDoc);
        const yamlGlb = await yamlCompiled.toGlb(true);
        assert.equal(validateKhrGlb(yamlGlb).valid, true);

        const polyglotPresets = JSON.parse(fs.readFileSync(path.join(repoRoot, "src/cad/polyglotPresets.json"), "utf8"));
        assert.ok(Array.isArray(polyglotPresets) && polyglotPresets.length >= 5);
        for (const preset of polyglotPresets) {
            const compiled = compileCadDocument(preset.document);
            const glb = await compiled.toGlb(true);
            const res = validateKhrGlb(glb);
            assert.equal(res.valid, true, `polyglotPreset "${preset.slug}" failed validateKhrGlb: ${res.issues.join("; ")}`);
        }

        const c12Presets = JSON.parse(fs.readFileSync(path.join(repoRoot, "src/cad/c12Presets.json"), "utf8"));
        assert.ok(Array.isArray(c12Presets) && c12Presets.length >= 10);
        for (const preset of c12Presets) {
            const compiled = compileCadDocument(preset.document);
            const glb = await compiled.toGlb(true);
            const res = validateKhrGlb(glb);
            assert.equal(res.valid, true, `c12Preset "${preset.slug}" failed validateKhrGlb: ${res.issues.join("; ")}`);
        }
    });

    it("compiles and exports valid KHR GLBs across every Workshop domain plus detached car components", async () => {
        const stationIds = Object.keys(WORKSTATIONS);
        // Props, furniture, C12 stock, houses, screens, firearms, watercraft, aircraft and the spacecraft are CAD schemas, so they have no Workshop station.
        assert.deepEqual(
            stationIds.sort(),
            ["garage", "people"],
        );

        for (const [stationId, schema] of Object.entries(WORKSTATIONS)) {
            assert.ok(schema.archetypes.length >= 1, `Station ${stationId} has no archetypes`);
            const firstKey = schema.archetypes[0];
            const doc = newWorkshop(schema, firstKey);
            const built = buildWorkshop(doc);
            try {
                assert.ok(built.bundle.scene, `Station ${stationId} (${firstKey}) missing scene`);
                if (stationId !== "people") {
                    const exported = await exportKhrBundleToGlb(built.bundle);
                    assert.ok(exported.byteLength > 256, `Station ${stationId} (${firstKey}) exported empty GLB`);
                    const check = validateKhrGlb(exported);
                    assert.equal(
                        check.valid,
                        true,
                        `Station ${stationId} (${firstKey}) failed validateKhrGlb: ${check.issues.join("; ")}`,
                    );
                }
            } finally {
                disposeKhrBundle(built.bundle);
            }
        }

        // Detached automotive component export (`door_fl` and `wheel_fl`)
        const garageDoc = newWorkshop(WORKSTATIONS.garage, WORKSTATIONS.garage.archetypes[0]);
        for (const componentId of ["door_fl", "wheel_fl"]) {
            const compGlb = await exportWorkshopComponent(garageDoc, componentId);
            const compCheck = validateKhrGlb(compGlb);
            assert.equal(compCheck.valid, true, `Detached component "${componentId}" failed validateKhrGlb: ${compCheck.issues.join("; ")}`);
        }
    });
});
