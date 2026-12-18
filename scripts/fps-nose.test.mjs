import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { BODY_SI } from "../src/people/bodySi.ts";
import { generateRiggedScaffoldPerson } from "../src/people/scaffold.ts";
import { nasalBridgeLayout } from "../src/people/skeleton.ts";

test("Socket_Nose sits on the nasal-bridge tip, ahead of the old capsule-centre near plane", () => {
    const { root, mesh, metrics } = generateRiggedScaffoldPerson();
    root.updateMatrixWorld(true);
    const nose = root.getObjectByName("Socket_Nose");
    const head = root.getObjectByName("head");
    assert.ok(nose);
    assert.equal(nose.parent, head);
    assert.equal(mesh.parent, root);
    assert.equal(mesh.isSkinnedMesh, true);

    const tip = nasalBridgeLayout(metrics.heightM).tip;
    const at = new THREE.Vector3();
    nose.getWorldPosition(at);
    assert.ok(Math.abs(at.x - tip[0]) < 1e-4, `nose x ${at.x} != ${tip[0]}`);
    assert.ok(Math.abs(at.y - tip[1]) < 1e-4, `nose y ${at.y} != ${tip[1]}`);
    assert.ok(Math.abs(at.z - tip[2]) < 1e-4, `nose z ${at.z} != ${tip[2]}`);

    const pos = mesh.geometry.getAttribute("position");
    let headFront = -Infinity;
    for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) > metrics.heightM * 0.84) headFront = Math.max(headFront, pos.getZ(i));
    }
    assert.ok(Math.abs(at.z - headFront) < 1e-3, `socket ${at.z} is not the head front ${headFront}`);

    const near = new THREE.PerspectiveCamera().near;
    const aheadOfPivot = near - BODY_SI.firstPersonDistance;
    assert.ok(aheadOfPivot > 0);
    assert.ok(at.z > aheadOfPivot, "a 2 cm dolly from the capsule centre still cuts the nose");

    // CameraControls puts the lens `dolly` behind the orbit target. A target on the
    // nose leaves that lens inside the skull. The lens has to clear the head front.
    const lensZ = at.z + BODY_SI.firstPersonLensClearance;
    assert.ok(lensZ > headFront + 0.02, `lens ${lensZ} is still inside the head front ${headFront}`);
});
