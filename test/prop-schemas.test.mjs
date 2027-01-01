import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { DEFAULT_CAD_ARCHETYPES, validateKhrGlb } from "@pinkaphant/kolmo/cad";
import { compileCadDocument } from "@khr3/cad";
import { disposeSceneResources } from "@khr3/core/bundle";
import { ARCHETYPE_CATALOG, getArchetype } from "@pinkaphant/kolmo";

const props = DEFAULT_CAD_ARCHETYPES.filter(a => a.slug.startsWith("props/"));
const positions = scene => {
    const out = [];
    scene.traverse(o => { const a = o.geometry?.attributes?.position; if (a) out.push(...a.array); });
    return out;
};

test("every prop is a CAD schema in the catalog, not a Workshop builder", () => {
    assert.equal(props.length, 24);
    for (const { slug } of props) assert.equal(getArchetype(slug).kind, "cad");
    assert.ok(!ARCHETYPE_CATALOG.some(a => a.kind === "workshop" && a.group === "props"));
});

for (const { slug, document } of props) {
    test(slug + " draws from its own parameters, and each pin follows its parameter", async t => {
        const base = compileCadDocument(document);
        t.after(() => disposeSceneResources(base.scene));
        assert.equal(validateKhrGlb(await base.toGlb(true)).valid, true);
        const params = document.params ?? [];
        assert.ok(params.length >= 2);
        const rest = positions(base.scene);
        for (const p of params) {
            const moved = compileCadDocument(document, { [p.id]: p.max });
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
        if (document.units === "mm") {
            const box = new THREE.Box3().setFromObject(base.scene);
            assert.ok(Math.abs(box.min.y) < 1e-6, slug + " stands on the ground");
        }
    });
}
