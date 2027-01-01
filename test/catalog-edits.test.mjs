import * as THREE from "three";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkshop, workshopRecipe, workshopControls, KOLMO_ARCHETYPES, ARCHETYPE_CATALOG, getArchetype, readAssetSource } from "@pinkaphant/kolmo";
import { compileCadDocument } from "@khr3/cad";
import { disposeKhrBundle, loadKhrGlb } from "@pinkaphant/kolmo/cad";
import { BODY_ARCHETYPE_RECIPES } from "@pinkaphant/kolmo/people";
import { BUILTIN_GLB_CATALOG_TUPLES } from "@pinkaphant/kolmo/buildings";
import { WEAPON_CATALOG } from "@pinkaphant/kolmo/firearms";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function build(t, archetype, parameters = {}, choices = {}) {
    const model = buildWorkshop(workshopRecipe({archetype, parameters, choices}));
    t.after(() => disposeKhrBundle(model.bundle));
    return model.bundle;
}

test("every construction stock item, equipment variant and body type has a working recipe", () => {
    const keys = new Set(ARCHETYPE_CATALOG.map(e => e.key));
    for (const [file,,,,,,,,slot] of BUILTIN_GLB_CATALOG_TUPLES) {
        const key = (slot === "c12" ? "c12/" : "furniture/") + file.slice(0, -4);
        assert.ok(keys.has(key), key);
    }
    for (const {id} of WEAPON_CATALOG) assert.ok(keys.has("firearms/" + id));
    for (const id of Object.keys(BODY_ARCHETYPE_RECIPES)) assert.ok(keys.has("people/" + id));
});

test("stock workshop controls have finite editable defaults", () => {
    for (const {key} of KOLMO_ARCHETYPES) {
        const {bundle,schema} = buildWorkshop(workshopRecipe({archetype:key}));
        try {
            for (const f of workshopControls(schema)) {
                assert.ok(Number.isFinite(f.value) && f.min <= f.value && f.value <= f.max && f.step > 0, key + "/" + f.id);
            }
        } finally { disposeKhrBundle(bundle); }
    }
});

test("cabinet dimensions move sockets, mass, geometry and both hinge anchors together", async t => {
    const entry = getArchetype("furniture/living_credenza_hinged");
    assert.equal(entry.kind, "cad");
    const parameters = {widthM: {value: 170,unit:"cm"}, heightM: "widthM / 2"};
    const stock = entry.compile(), edited = entry.compile(parameters);
    t.after(() => { disposeKhrBundle(stock.bundle); disposeKhrBundle(edited.bundle); });
    const [body, leaf, second] = ["Structure_Static", "Prop_Leaf_0", "Prop_Leaf_1"].map(id => edited.bundle.bodies.find(b => b.nodeName === id));
    const stockLeaf = stock.bundle.bodies.find(b => b.nodeName === "Prop_Leaf_0");
    assert.equal(edited.bundle.sockets.Socket_Surface[1], .85);
    assert.ok(body.colliders.some(c => c.shape.type === "box" && Math.abs(c.shape.size[0] - 1.7) < 1e-9));
    assert.ok(leaf.mass > stockLeaf.mass);
    assert.notDeepEqual(leaf.joint.anchor1, stockLeaf.joint.anchor1);
    const positions = bundle => { const out = []; bundle.scene.traverse(o => { if (o.isMesh) out.push(...o.geometry.attributes.position.array); }); return out; };
    assert.notDeepEqual(positions(edited.bundle), positions(stock.bundle));
    // The schema and its edits travel in the GLB and reopen to the same hinges.
    const reopened = readAssetSource(await edited.compiled.toGlb(true));
    assert.equal(reopened.kind, "cad");
    const again = compileCadDocument(reopened.document);
    assert.deepEqual(again.joints.map(j => j.worldPivot), edited.compiled.joints.map(j => j.worldPivot));
    assert.ok(second);
});

test("socket loadouts and electronics use their family settings", t => {
    const jet = build(t,"watercraft/pwc",{},{"rider-seat":"sport-saddle",waterjet:"high-flow-nozzle"});
    assert.equal(jet.propellers[0].maxThrust,8400);
    const monitor = getArchetype("screens/flat-monitor");
    const stock = monitor.compile(), wide = monitor.compile({widthM:{value:74,unit:"cm"}});
    t.after(() => { disposeKhrBundle(stock.bundle); disposeKhrBundle(wide.bundle); });
    const [w0] = monitor.document.params.filter(p => p.id === "widthM").map(p => p.default);
    assert.ok(Math.abs(wide.bundle.bodies[0].mass / stock.bundle.bodies[0].mass - .74 / w0) < 1e-9);
    assert.throws(() => workshopRecipe({archetype:"watercraft/tug",choices:{waterjet:"high-flow-nozzle"}}));
    assert.throws(() => getArchetype("blades/dagger").compile({bladeLengthM:{value:2,unit:"kg"}}));
});

test("firearm grips turn with the rake and barrels stretch to the muzzle", t => {
    const pistol = getArchetype("firearms/pistol");
    assert.equal(pistol.kind, "cad");
    const stock = pistol.compile(), raked = pistol.compile({gripRakeDeg: 16}), long = pistol.compile({barrelLengthM: {value: 17, unit: "cm"}});
    t.after(() => [stock, raked, long].forEach(m => disposeKhrBundle(m.bundle)));
    const hand = m => m.bundle.socketPoses.Socket_Hand_R.position, muzzle = m => m.bundle.socketPoses.Socket_Muzzle.position;
    const grip = m => { const box = new THREE.Box3(); m.bundle.scene.traverse(o => { if (o.isMesh && o.name.startsWith("Ergonomic_HollowPolymerGrip")) box.expandByObject(o); }); return box; };
    assert.ok(grip(raked).min.z < grip(stock).min.z - 0.003);
    assert.deepEqual(muzzle(raked), muzzle(stock));
    const length = pistol.document.params.find(p => p.id === "barrelLengthM").default;
    assert.ok(Math.abs(muzzle(long)[2] - muzzle(stock)[2] - (0.17 - length)) < 1e-9);
    assert.deepEqual(hand(long), hand(stock));
    const slide = m => m.bundle.bodies.find(b => b.nodeName === "Slide");
    assert.equal(slide(long).joint.kind, "prismatic");
    assert.equal(slide(long).mass, slide(stock).mass);
});
