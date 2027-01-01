import { Box3, Vector3, Quaternion } from "three";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ARCHETYPE_CATALOG, applyWorkshopFit, buildWorkshop, KOLMO_ARCHETYPES, WORKSTATIONS, exportWorkshopGlb, newWorkshop, parseWorkshop, workshopRecipe } from "@pinkaphant/kolmo";
import { disposeKhrBundle, loadKhrGlb, validateKhrGlb } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function checkPhysicalState(source, loaded) {
    const close = (label, a, b) => {
        if (a == null || b == null) return assert.equal(a ?? null,b ?? null,label);
        const expected = [a].flat(), actual = [b].flat();
        assert.equal(actual.length,expected.length,label);
        expected.forEach((n,i) => assert.ok(Math.abs(n-actual[i]) <= 1e-5 * Math.max(1,Math.abs(n)),
            label + " " + expected + " vs " + actual));
    };
    const axis = joint => new Vector3(...joint.axis)
        .applyQuaternion(new Quaternion(...(joint.frame1 ?? [0,0,0,1]))).toArray();
    for (const original of source.bodies) {
        const restored = loaded.bodies.find(b => b.nodeName === original.nodeName);
        for (const field of ["mass","centerOfMass","inertiaDiagonal","inertiaOrientation","localPosition","localQuaternion"]) {
            close(original.nodeName + " " + field,original[field],restored[field]);
        }
        if (!original.joint) continue;
        for (const field of ["anchor1","anchor2","limits"]) {
            close(original.nodeName + " " + field,original.joint[field],restored.joint[field]);
        }
        if (["prismatic","revolute"].includes(original.joint.kind)) {
            close(original.nodeName + " joint axis in parent frame",axis(original.joint),axis(restored.joint));
        }
    }
    for (const name of Object.keys(source.sockets)) {
        close(name,source.sockets[name],loaded.scene.userData.ecctrl?.sockets?.[name]);
    }
}

test("each game archetype has exactly one workshop", () => {
    assert.equal(new Set(ARCHETYPE_CATALOG.map(e => e.key)).size, ARCHETYPE_CATALOG.length);
    const keys = Object.values(WORKSTATIONS).flatMap(s => s.archetypes);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(keys.sort(), KOLMO_ARCHETYPES.map(e => e.key).sort());
});

for (const station of Object.values(WORKSTATIONS)) {
    for (const key of station.archetypes) {
        test(key + " retains physics bodies and colliders through GLB", async () => {
            const doc = newWorkshop(station, key);
            const { bundle } = buildWorkshop(doc);
            try {
                const bytes = await exportWorkshopGlb(doc);
                const report = validateKhrGlb(bytes);
                assert.ok(report.valid, report.issues.join("\n"));
                const loaded = await loadKhrGlb(bytes);
                try {
                    assert.deepEqual(parseWorkshop(loaded.scene.userData.kolmoWorkshop), doc);
                    const physics = asset => asset.bodies.map(body => ({
                        name: body.nodeName,
                        colliders: body.colliders.map(c => c.shape.type).sort(),
                        joint: body.joint?.kind,
                        parent: body.joint?.connectedNodeName,
                    })).sort((a, b) => a.name.localeCompare(b.name));
                    assert.deepEqual(physics(loaded), physics(bundle));
                    checkPhysicalState(bundle,loaded);
                } finally {
                    disposeKhrBundle(loaded);
                }
            } finally {
                disposeKhrBundle(bundle);
            }
        });
    }
}

test("mixed workshop measurements resolve against editable fields", () => {
    const archetype = "people/person";
    const from = parameters => workshopRecipe({ archetype, parameters });
    const authored = from({
        heightM: { value: 180, unit: "cm" },
        shoulderWidth: 1.2,
        hipWidth: "shoulderWidth * 0.75",
    });
    assert.deepEqual(authored, {
        ...from({ heightM: 1.8, shoulderWidth: 1.2, hipWidth: 1.2 * 0.75 }),
        expressions: { hipWidth: "shoulderWidth * 0.75" },
        displayUnits: { heightM: "cm" },
    });
    const edited = applyWorkshopFit(authored, { shoulderWidth: 1.3 });
    assert.equal(edited.parameters.hipWidth, 1.3 * 0.75);
    const detached = applyWorkshopFit(edited, { hipWidth: 0.8 });
    assert.equal(applyWorkshopFit(detached, { shoulderWidth: 1.1 }).parameters.hipWidth, 0.8);
    assert.throws(() => from({ hipWidth: "heightM" }), /Incompatible/);
    assert.throws(() => from({ hipWidth: "missing" }), /missing/);
    assert.throws(() => from({ hipWidth: "shoulderWidth", shoulderWidth: "hipWidth" }));
    assert.throws(() => from({ heightM: { value: 20, unit: "kg" } }));
    assert.throws(() => from({ heightMm: 1.8 }), /Unknown/);
});

test("GLB restores the source formula, display unit, and editable choices", async () => {
    const { workshopInputs, replaceWorkshopInputs } = await import("@pinkaphant/kolmo");
    const inputs = {
        parameters: { heightM: { value: 180, unit: "cm" }, hipWidth: "shoulderWidth * 0.9" },
        choices: { top: "vest", topColor: "#cd5100" },
    };
    const doc = workshopRecipe({ archetype: "people/person", ...inputs });
    const loaded = await loadKhrGlb(await exportWorkshopGlb(doc));
    try {
        const restored = parseWorkshop(loaded.scene.userData.kolmoWorkshop);
        assert.deepEqual(workshopInputs(restored), inputs);
        inputs.parameters.heightM.value = 176;
        const updated = replaceWorkshopInputs(restored, inputs);
        assert.equal(updated.parameters.heightM, 1.76);
        assert.equal(updated.parameters.hipWidth, 0.9);
        const { bundle } = buildWorkshop(updated);
        try {
            const bounds = new Box3().setFromObject(bundle.scene);
            assert.ok(Math.abs(bounds.max.y - bounds.min.y - 1.76) < 0.1);
        } finally {
            disposeKhrBundle(bundle);
        }
    } finally {
        disposeKhrBundle(loaded);
    }
});
