import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { DEFAULT_CAD_ARCHETYPES, validateKhrGlb } from "@pinkaphant/kolmo/cad";
import { disposeSceneResources } from "@khr3/core/bundle";
import { ARCHETYPE_CATALOG, compileKolmoCad, getArchetype } from "@pinkaphant/kolmo";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const props = DEFAULT_CAD_ARCHETYPES.filter(a => a.slug.startsWith("props/"));
// The families Kolmo now draws as schemas. Each is checked the same way.
const schemas = DEFAULT_CAD_ARCHETYPES.filter(a => /^(props|furniture|blades|c12|buildings|screens|firearms|watercraft|aircraft|space|chassis)\//.test(a.slug));
const positions = scene => {
    const out = [];
    scene.traverse(o => { const a = o.geometry?.attributes?.position; if (a) out.push(...a.array); });
    return out;
};

test("props, furniture, blades, C12 stock, houses, screens, firearms, watercraft, aircraft, the spacecraft and cars are CAD schemas in the catalog, not Workshop builders", () => {
    assert.equal(props.length, 24);
    assert.equal(schemas.length, 24 + 86 + 13 + 25 + 6 + 11 + 20 + 12 + 6 + 1 + 6);
    for (const { slug } of schemas) assert.equal(getArchetype(slug).kind, "cad");
    for (const group of ["props", "furniture", "blades", "c12", "buildings", "screens", "firearms", "watercraft", "aircraft", "space", "chassis"])
        assert.ok(!ARCHETYPE_CATALOG.some(a => a.kind === "workshop" && a.group === group), group);
});

for (const { slug, document } of schemas) {
    test(slug + " draws from its own parameters, and each pin follows its parameter", async t => {
        const base = compileKolmoCad(document);
        t.after(() => disposeSceneResources(base.scene));
        assert.equal(validateKhrGlb(await base.toGlb(true)).valid, true);
        const params = document.params ?? [];
        assert.ok(params.length >= 2);
        const rest = positions(base.scene);
        for (const p of params) {
            const moved = compileKolmoCad(document, { [p.id]: p.max });
            try {
                const next = positions(moved.scene);
                assert.ok(next.length !== rest.length || next.some((v, i) => Math.abs(v - rest[i]) > 1e-9), p.id + " changes the solid");
                if (!p.handle) continue;
                const before = base.landmarks.find(l => l.id === p.id), after = moved.landmarks.find(l => l.id === p.id);
                const step = p.max - p.default;
                after.worldPosition.forEach((v, i) =>
                    assert.ok(Math.abs(v - before.worldPosition[i] - before.worldTangent[i] * step) < 1e-6, p.id + " pin tracks its tangent"));
            } finally { disposeSceneResources(moved.scene); }
        }
        if (slug.startsWith("props/") && document.units === "mm") {
            const box = new THREE.Box3().setFromObject(base.scene);
            assert.ok(Math.abs(box.min.y) < 1e-6, slug + " stands on the ground");
        }
    });
}
