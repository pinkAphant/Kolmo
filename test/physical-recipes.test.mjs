import assert from "node:assert/strict";
import test from "node:test";
import { ARCHETYPE_CATALOG, compileAssetRecipe, exportAssetGlb, getArchetype,
    workshopInputs, workshopRecipe, parseWorkshop, editWorkshopParameter } from "@pinkaphant/kolmo";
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
    if (!["aircraft","watercraft","screens","space"].includes(group)) continue;
    test(key+" measurements agree across equivalent unit systems", t => {
        const build = parameters => {
            const model = compileAssetRecipe({archetype:key,parameters});
            t.after(()=>disposeKhrBundle(model.bundle));
            return model;
        };
        const stock = build({});
        const measures = stock.schema.parameters;
        const input = factor => Object.fromEntries(measures.map(p=>[p.id,{value: p.default*1.08/factor,unit:factor===10?"cm":"mm"}]));
        const a = build(input(10)), b = build(input(1));
        assert.deepEqual(a.document.parameters,b.document.parameters);
        assert.deepEqual(a.bundle.constructionPoints,b.bundle.constructionPoints);
        assert.notDeepEqual(stock.bundle.constructionPoints,a.bundle.constructionPoints);
        const physics = bundle => bundle.bodies.map(({mass,colliders,centerOfMass,inertiaDiagonal,inertiaOrientation,joint})=>({
            mass,centerOfMass,inertiaDiagonal,inertiaOrientation,joint, shapes:colliders.map(c=>c.shape),
        }));
        assert.deepEqual(physics(a.bundle), physics(b.bundle));
        assert.deepEqual(a.bundle.sockets,b.bundle.sockets);
        for (const p of measures) {
            assert.equal(p.unit,"mm");
            assert.ok(p.id.endsWith("M"));
            assert.throws(()=>workshopRecipe({archetype:key,parameters:{[p.id]:{value:1,unit:"kg"}}}));
        }
    });
}

test("legacy screen formulas reopen and follow physical edits", t => {
    const model = compileAssetRecipe({archetype:"screens/flat-monitor", parameters:{widthScale:1.1,heightScale:"widthScale"}});
    t.after(()=>disposeKhrBundle(model.bundle));
    const doc = parseWorkshop(model.document);
    const edited = editWorkshopParameter(doc, model.schema, "widthM", 626);
    assert.equal(edited.parameters.widthM, .626);
    assert.equal(edited.parameters.heightM, .362);
    assert.match(workshopInputs(edited).parameters.heightM,/widthM/);
    assert.throws(()=>workshopRecipe({archetype:doc.key,parameters:{widthM:.626,widthScale:1}}));
});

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

for (const {key} of ARCHETYPE_CATALOG.filter(e => e.group === "chassis")) {
    test(key + " edits track independently of body width and tires", async t => {
        const parameters = {trackM: {value: 165, unit:"cm"}, tireWidth: 0.25, engineHp: 315};
        const model = compileAssetRecipe({archetype:key, parameters});
        t.after(() => disposeKhrBundle(model.bundle));
        const next = editWorkshopParameter(model.document,model.schema,"trackM",1700);
        const moved = compileAssetRecipe(next);
        t.after(() => disposeKhrBundle(moved.bundle));
        assert.equal(model.indexedHull.spec.widthM,moved.indexedHull.spec.widthM);
        assert.equal(moved.recipe.engineHp,315);
        assert.equal(moved.recipe.tireWidth,0.25);
        for (const [asset,track] of [[model,1.65],[moved,1.7]]) {
            for (const wheel of asset.bundle.wheels) assert.equal(Math.abs(wheel.position[0]),track/2);
        }
        const loaded = await loadKhrGlb(await exportAssetGlb(next));
        t.after(() => disposeKhrBundle(loaded));
        for (const wheel of moved.bundle.wheels) {
            const x = loaded.scene.getObjectByName(wheel.nodeName).position.x;
            assert.ok(Math.abs(Math.abs(x)-0.85)<1e-6);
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
    const pickup = getArchetype("chassis/pickup");
    const bundle = pickup.build({tireRadius:{unit:"cm",value:36},tireWidth:"tireRadius / 2"});
    t.after(()=>disposeKhrBundle(bundle));
    assert.equal(bundle.wheels[0].radius,0.36);
    assert.equal(bundle.wheels[0].width,0.18);
    assert.throws(()=>pickup.build({tireWidth:"baseMassKg"}),/Incompatible/);
});
