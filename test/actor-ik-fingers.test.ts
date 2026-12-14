import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { buildActorIkRig, stepActorIkAndFingers } from "../src/Actor.tsx";
import { compilePersonBundle } from "../src/people/index.ts";

test("<Actor> IK & finger poser: drives 2-bone arm IK + index button press onto equipped item anchors", () => {
    const bundle = compilePersonBundle({ heightM: 1.75 });
    const rig = buildActorIkRig(bundle.scene);

    assert.ok(rig.bones.rightUpperArm, "expected rightUpperArm bone");
    assert.ok(rig.bones.rightLowerArm, "expected rightLowerArm bone");
    assert.ok(rig.bones.rightHand, "expected rightHand bone");
    assert.equal(rig.fingerPoser.boneCount, 30, "expected all 30 VRM phalanx bones calibrated");

    // Held handheld remote / device in front of chest (+Z forward, +Y up)
    const remote = new THREE.Group();
    remote.name = "HandheldRemote";
    remote.position.set(-0.18, 1.24, 0.34);

    const palmAnchor = new THREE.Object3D();
    palmAnchor.name = "IK_Palm_Primary";
    palmAnchor.position.set(0, 0, 0);
    remote.add(palmAnchor);

    const buttonAnchor = new THREE.Object3D();
    buttonAnchor.name = "IK_Index_Primary";
    buttonAnchor.position.set(0.015, 0.02, 0.065);
    remote.add(buttonAnchor);

    remote.updateMatrixWorld(true);

    const restIndexQ = rig.bones.rightIndexProximal!.quaternion.clone();

    stepActorIkAndFingers({
        rig,
        equippedObject: remote,
        fingerPose: "trigger_ready",
        triggerSqueeze: 0.85,
        ikWeight: 1.0,
    });

    const handWorld = rig.bones.rightHand!.getWorldPosition(new THREE.Vector3());
    const targetWorld = palmAnchor.getWorldPosition(new THREE.Vector3());
    const reachErrM = handWorld.distanceTo(targetWorld);
    assert.ok(reachErrM < 0.005, `expected rightHand within 5mm of IK_Palm_Primary, got ${reachErrM.toFixed(4)}m`);

    const activeIndexQ = rig.bones.rightIndexProximal!.quaternion;
    assert.ok(
        1 - Math.abs(restIndexQ.dot(activeIndexQ)) > 1e-4,
        "expected rightIndexProximal rotation to articulate toward button press",
    );
});
