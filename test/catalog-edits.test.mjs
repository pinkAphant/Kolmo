import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkshop, workshopRecipe, workshopInputs, workshopControls, KOLMO_ARCHETYPES, exportWorkshopGlb } from "@pinkaphant/kolmo";
import { disposeKhrBundle, loadKhrGlb } from "@pinkaphant/kolmo/cad";
import { BODY_ARCHETYPE_RECIPES } from "@pinkaphant/kolmo/people";
import { BUILTIN_GLB_CATALOG_TUPLES } from "@pinkaphant/kolmo/buildings";
import { WEAPON_CATALOG } from "@pinkaphant/kolmo/firearms";

function build(t, archetype, parameters = {}, choices = {}) {
    const model = buildWorkshop(workshopRecipe({archetype, parameters, choices}));
    t.after(() => disposeKhrBundle(model.bundle));
    return model.bundle;
}

test("every construction stock item, equipment variant and body type has a working recipe", () => {
    const keys = new Set(KOLMO_ARCHETYPES.map(e => e.key));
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
    const key = "furniture/living_credenza_hinged";
    const parameters = {widthM: {value: 170,unit:"cm"}, heightM: "widthM / 2"};
    const stock = build(t,key);
    const edited = build(t,key,parameters,{skinTheme:"marine"});
    assert.equal(edited.sockets.Socket_Surface[1], .85);
    assert.equal(edited.bodies[0].colliders[0].shape.size[0], 1.7);
    assert.ok(edited.bodies[1].mass > stock.bodies[1].mass);
    assert.notDeepEqual(edited.bodies[1].joint.anchor1, stock.bodies[1].joint.anchor1);
    assert.notDeepEqual(edited.scene.getObjectByName("Prop_Carcass").geometry.attributes.position.array,
        stock.scene.getObjectByName("Prop_Carcass").geometry.attributes.position.array);
    const doc = workshopRecipe({archetype:key, parameters});
    const imported = await loadKhrGlb(await exportWorkshopGlb(doc));
    t.after(() => disposeKhrBundle(imported));
    assert.deepEqual(workshopInputs(imported.scene.userData.kolmoWorkshop).parameters, parameters);
    assert.deepEqual(imported.bodies[2].joint.anchor1,edited.bodies[2].joint.anchor1);
});

test("socket loadouts and electronics use their family settings", t => {
    const jet = build(t,"watercraft/pwc",{},{"rider-seat":"sport-saddle",waterjet:"high-flow-nozzle"});
    assert.equal(jet.propellers[0].maxThrust,8400);
    const monitor = build(t,"screens/flat-monitor",{massKg:{value:6500,unit:"g"}},{bodyColor:"#ff2200",isKinematic:false});
    assert.equal(monitor.bodies[0].mass,6.5);
    assert.equal(monitor.bodies[0].isKinematic,false);
    assert.throws(() => workshopRecipe({archetype:"watercraft/tug",choices:{waterjet:"high-flow-nozzle"}}));
    assert.throws(() => workshopRecipe({archetype:"blades/dagger",parameters:{bladeLength:{value:2,unit:"kg"}}}));
});
