import test from "node:test";
import assert from "node:assert/strict";
import { PIECE_KINDS } from "@khr3/c12";
import { KOLMO_ARCHETYPES, compileAssetRecipe } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function piece(t, name, parameters={}) {
    const {bundle} = compileAssetRecipe({archetype:"c12/"+name,parameters});
    t.after(()=>disposeKhrBundle(bundle));
    return bundle;
}
test("the complete C12 piece set has distinct construction recipes", t=>{
    const kinds = KOLMO_ARCHETYPES.filter(e=>e.group==="c12").map(e=>piece(t,e.id).scene.userData.catalog.kind);
    assert.deepEqual(kinds.toSorted(),PIECE_KINDS.toSorted());
    for (const [name,height] of [["half-wall",1.6],["low-wall",.8]]) {
        const body = piece(t,name,{storyHeightM:3.2}).bodies[0];
        assert.equal(body.colliders[0].shape.size[1],height);
    }
});
test("each shutter, split door, hinged lid and folding ladder owns its joint",t=>{
    const leaves = piece(t,"double-door",{bayWidthM:3.6,openingWidthM:2.9}).bodies.slice(1);
    assert.equal(leaves.length,2);
    assert.equal(leaves[0].colliders[0].shape.size[0],1.394);
    assert.equal(leaves[0].localPosition[0], -leaves[1].localPosition[0]);
    assert.equal(piece(t,"window-leaf").bodies[1].joint.kind,"prismatic");
    for (const suffix of ["","-triangle"]) {
        const [frame,lid,ladder] = piece(t,"ladder-hatch"+suffix).bodies;
        assert.equal(frame.colliders[0].shape.type,"trimesh");
        assert.equal(lid.joint.connectedNodeName,frame.nodeName);
        assert.equal(ladder.joint.connectedNodeName,lid.nodeName);
        assert.ok(ladder.colliders.length>=5);
    }
});
