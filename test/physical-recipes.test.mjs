import assert from "node:assert/strict";
import test from "node:test";
import { ARCHETYPE_CATALOG, compileAssetRecipe, exportAssetGlb, getArchetype,
    workshopRecipe, editWorkshopParameter } from "@pinkaphant/kolmo";
import { disposeKhrBundle, loadKhrGlb } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

for (const {key,kind,group} of ARCHETYPE_CATALOG) {
    if (kind === "cad") test(key + " compiles and exports through the public catalog", async t => {
        const recipe = { archetype:key };
        const built = compileAssetRecipe(recipe);
        t.after(() => disposeKhrBundle(built.bundle));
        const loaded = await loadKhrGlb(await exportAssetGlb(recipe));
        t.after(() => disposeKhrBundle(loaded));
        const parts = bundle => bundle.bodies.map(body => [body.nodeName, body.colliders.map(c=>c.shape.type)]);
        assert.deepEqual(parts(loaded), parts(built.bundle));
        assert.equal(built.document.name,getArchetype(key).document.name);
    });
}

for (const entry of ARCHETYPE_CATALOG.filter(e=>e.kind==="cad")) {
    test(entry.key+" native CAD handles regenerate physical drawings",()=>{
        function sample(overrides) {
            const {compiled,bundle}=entry.compile(overrides);
            try {
                const geometry=[];
                bundle.scene.updateMatrixWorld(true);
                bundle.scene.traverse(o=>{
                    if (o.isMesh) geometry.push([o.matrixWorld.toArray(),o.geometry.attributes.position.array]);
                });
                return {geometry,handles:compiled.landmarks.map(l=>l.worldPosition),values:compiled.values,
                    physics:bundle.bodies.map(b=>[b.mass,b.centerOfMass,b.inertiaDiagonal,b.colliders.map(c=>c.shape),b.joint])};
            } finally {disposeKhrBundle(bundle)}
        }
        const stock=sample({});
        assert.ok(stock.handles.length>=2);
        for (const p of entry.document.params) {
            if (!p.handle || !["m","mm"].includes(p.unit)) continue;
            const value=p.default + (p.step??.001)*(p.default<p.max?1:-1);
            const edit=sample({[p.id]:value});
            assert.notDeepEqual(edit.handles,stock.handles,p.id);
            assert.notDeepEqual(edit.geometry,stock.geometry,p.id);
            const alternate=sample({[p.id]:{value:value*(p.unit==="mm"?.1:100),unit:"cm"}});
            assert.deepEqual(alternate.geometry,edit.geometry,p.id);
            assert.deepEqual(alternate.physics,edit.physics,p.id);
        }
    });
}

test("built-in CAD recipes reject misspelled overrides", () => {
    for (const entry of ARCHETYPE_CATALOG.filter(e => e.kind === "cad")) {
        assert.throws(() => compileAssetRecipe({archetype:entry.key,parameters:{wrongDimension:1}}),/Unknown parameter/);
    }
});

test("direct catalog authors and workshop documents share dimensional rules", t => {
    for (const entry of ARCHETYPE_CATALOG) {
        assert.throws(() => entry.build({absentField:1}),/Unknown parameter/);
    }
    const person = getArchetype("people/person");
    const bundle = person.build({heightM:{unit:"cm",value:180},hipWidth:"shoulderWidth * 0.9"});
    t.after(()=>disposeKhrBundle(bundle));
    assert.throws(()=>person.build({hipWidth:"heightM"}),/Incompatible/);
});
