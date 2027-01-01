import assert from "node:assert/strict";
import test from "node:test";
import { ARCHETYPE_SPECS, buildProceduralVehicle, DEFAULT_LOADOUT, exportAircraftGlb } from "@pinkaphant/kolmo/aircraft";
import { disposeSceneResources } from "@khr3/core/bundle";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

for (const archetype of Object.keys(ARCHETYPE_SPECS)) {
    test(archetype + " exports the full flight contract on either forward axis", async t => {
        const rig = buildProceduralVehicle({...DEFAULT_LOADOUT, archetype});
        t.after(() => disposeSceneResources(rig.root));
        const nodes = [];
        rig.root.traverse(o => nodes.push(o));
        for (const axis of ["+Z","-Z"]) {
            const {validation} = await exportAircraftGlb(rig,axis);
            assert.ok(validation.valid,validation.errors.join("\n"));
            const retained = [];
            rig.root.traverse(o => retained.push(o));
            assert.equal(retained.length,nodes.length);
            assert.ok(retained.every((o,i)=>o===nodes[i]));
        }
    });
}
