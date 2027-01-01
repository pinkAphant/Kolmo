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

test("electronics use their family settings", t => {
    const monitor = getArchetype("screens/flat-monitor");
    const stock = monitor.compile(), wide = monitor.compile({widthM:{value:74,unit:"cm"}});
    t.after(() => { disposeKhrBundle(stock.bundle); disposeKhrBundle(wide.bundle); });
    const [w0] = monitor.document.params.filter(p => p.id === "widthM").map(p => p.default);
    assert.ok(Math.abs(wide.bundle.bodies[0].mass / stock.bundle.bodies[0].mass - .74 / w0) < 1e-9);
    assert.throws(() => workshopRecipe({archetype:"space/spacecraft",choices:{waterjet:"high-flow-nozzle"}}));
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

test("vessel hulls, holds and thrusters follow length, beam and depth", t => {
    const tug = getArchetype("watercraft/tug");
    assert.equal(tug.kind, "cad");
    const p = id => tug.document.params.find(q => q.id === id);
    const stock = tug.compile(), long = tug.compile({lengthM: p("lengthM").max}), wide = tug.compile({beamM: p("beamM").max});
    t.after(() => [stock, long, wide].forEach(m => disposeKhrBundle(m.bundle)));
    const hull = m => { const box = new THREE.Box3(); m.bundle.scene.traverse(o => { if (o.isMesh && /^tug-(keel-bottom|port-topside|stbd-topside)/.test(o.name)) box.expandByObject(o); }); return box; };
    const ratio = id => p(id).max / p(id).default;
    const span = (box, axis) => box.max[axis] - box.min[axis];
    assert.ok(Math.abs(span(hull(long), "z") / span(hull(stock), "z") - ratio("lengthM")) < 0.01);
    assert.ok(Math.abs(span(hull(wide), "x") / span(hull(stock), "x") - ratio("beamM")) < 0.01);
    // Buoyancy reads the hold inside the hull, which only the physics sees.
    const holds = m => { const out = []; m.bundle.scene.traverse(o => { if (o.isMesh && o.name.startsWith("tug-hold-")) out.push(o); }); return out; };
    assert.ok(holds(stock).length >= 1);
    for (const hold of holds(stock)) assert.equal(hold.material.opacity, 0);
    // Thrusters ride the stern as the hull lengthens, and keep their thrust.
    assert.ok(stock.bundle.propellers.length >= 2);
    for (const prop of stock.bundle.propellers) {
        const moved = long.bundle.propellers.find(q => q.nodeName === prop.nodeName);
        assert.ok(moved.position[2] < prop.position[2] - 0.5, prop.nodeName);
        assert.equal(moved.maxThrust, prop.maxThrust);
    }
    assert.deepEqual(stock.bundle.scene.userData.ecctrl.water, {});
    assert.ok(Object.keys(stock.bundle.scene.userData.ecctrl.diskRadiiM).length >= 2);
});
