import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { PIECE_KINDS } from "@khr3/c12";
import { ARCHETYPE_CATALOG, compileAssetRecipe } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function piece(t, name, parameters={}) {
    const {bundle} = compileAssetRecipe({archetype:"c12/"+name,parameters});
    t.after(()=>disposeKhrBundle(bundle));
    return bundle;
}
const bounds = body => new THREE.Box3().setFromObject(body.object);

test("the complete C12 piece set is drawn by khr3 CAD schemas", t=>{
    const entries = ARCHETYPE_CATALOG.filter(e=>e.key.startsWith("c12/"));
    assert.ok(entries.every(e=>e.kind==="cad"));
    assert.deepEqual(entries.map(e=>e.document.extras.catalog.kind).toSorted(),PIECE_KINDS.toSorted());
    for (const [name,height] of [["half-wall",1.6],["low-wall",.8]]) {
        const body = piece(t,name,{storyHeightM:3.2}).bodies[0];
        assert.ok(Math.abs(bounds(body).max.y-height)<1e-6, name);
    }
});
test("each shutter, split door, hinged lid and folding ladder owns its joint",t=>{
    const leaves = piece(t,"double-door",{bayWidthM:3.6,openingWidthM:2.6}).bodies.slice(1);
    assert.equal(leaves.length,2);
    assert.ok(Math.abs(bounds(leaves[0]).getSize(new THREE.Vector3()).x-1.244)<1e-6);
    assert.equal(leaves[0].localPosition[0], -leaves[1].localPosition[0]);
    assert.equal(piece(t,"window-leaf").bodies[1].joint.kind,"prismatic");
    for (const suffix of ["","-triangle"]) {
        const [frame,lid,ladder] = piece(t,"ladder-hatch"+suffix).bodies;
        assert.equal(lid.joint.connectedNodeName,frame.nodeName);
        assert.equal(ladder.joint.connectedNodeName,lid.nodeName);
        assert.ok(ladder.colliders.length>=5);
    }
});
