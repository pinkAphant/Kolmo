import { Vector3, Quaternion } from "three";
import { readScreenSocketSizeM } from "@pinkaphant/kolmo/screens";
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
                    if (key.startsWith("screens/")) {
                        assert.ok(readScreenSocketSizeM(bundle.scene));
                        assert.deepEqual(readScreenSocketSizeM(loaded.scene), readScreenSocketSizeM(bundle.scene));
                    }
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
    const archetype = "chassis/pickup";
    const from = parameters => workshopRecipe({ archetype, parameters });
    const authored = from({
        tireRadius: { value: 34, unit: "cm" },
        tireWidth: "tireRadius * 0.7",
        baseMassKg: { value: 1800000, unit: "g" },
    });
    assert.deepEqual(authored, {
        ...from({ tireRadius: 0.34, tireWidth: 0.238, baseMassKg: 1800 }),
        expressions: { tireWidth: "tireRadius * 0.7" },
        displayUnits: { tireRadius: "cm", baseMassKg: "g" },
    });
    const edited = applyWorkshopFit(authored, { tireRadius: 0.4 });
    assert.equal(edited.parameters.tireWidth, 0.4 * 0.7);
    const detached = applyWorkshopFit(edited, { tireWidth: 0.25 });
    assert.equal(applyWorkshopFit(detached, { tireRadius: 0.38 }).parameters.tireWidth, 0.25);
    assert.throws(() => from({ tireWidth: "baseMassKg" }), /Incompatible/);
    assert.throws(() => from({ tireRadius: "missing" }), /missing/);
    assert.throws(() => from({ tireRadius: "tireWidth", tireWidth: "tireRadius" }));
    assert.throws(() => from({ tireWidth: { value: 20, unit: "kg" } }));
    assert.throws(() => from({ tireWidthM: 0.2 }), /Unknown/);
});

test("GLB restores the source formula, display unit, and editable gameplay choices", async () => {
    const { workshopInputs, replaceWorkshopInputs } = await import("@pinkaphant/kolmo");
    const inputs = {
        parameters: { tireRadius: { value: 34, unit: "cm" }, tireWidth: "tireRadius * 0.7" },
        choices: { bodyColorHex: "#cd5100", drivetrain: "awd" },
    };
    const doc = workshopRecipe({ archetype: "chassis/pickup", ...inputs });
    const loaded = await loadKhrGlb(await exportWorkshopGlb(doc));
    try {
        const restored = parseWorkshop(loaded.scene.userData.kolmoWorkshop);
        assert.deepEqual(workshopInputs(restored), inputs);
        inputs.parameters.tireRadius.value = 36;
        const updated = replaceWorkshopInputs(restored, inputs);
        assert.equal(updated.parameters.tireWidth, 0.36 * 0.7);
        const { bundle } = buildWorkshop(updated);
        try {
            assert.ok(bundle.wheels.length >= 4);
            for (const wheel of bundle.wheels) {
                assert.ok(Math.abs(wheel.radius - 0.36) < 1e-6);
                assert.ok(Math.abs(wheel.width - 0.252) < 1e-6);
            }
        } finally {
            disposeKhrBundle(bundle);
        }
    } finally {
        disposeKhrBundle(loaded);
    }
});
