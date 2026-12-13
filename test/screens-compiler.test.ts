import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { assertSceneIdentityWorldScale, loadKhrGlb, validateKhrGlb } from "@khr3/core";
import { compileKolmogorovToolgunBundle } from "../src/Toolgun.tsx";
import {
    SCREEN_ARCHETYPE_IDS,
    compileScreenBundle,
    exportScreenKhrGlb,
    readScreenSocketSizeM,
    stampScreenApertureSocket,
} from "../src/screens/index.ts";
import { boxPart, createCadMaterial, extrudeProfile, makePlaneBasis3D, type Vec2 } from "../src/cad/index.ts";

test("@pinkaphant/kolmo/screens: all 5 archetypes pass [1,1,1] SI gate, author Socket_Screen + screenSizeM, and round-trip GLB", async () => {
    for (const archetype of SCREEN_ARCHETYPE_IDS) {
        const bundle = compileScreenBundle(archetype);
        assertSceneIdentityWorldScale(bundle.scene);

        const pose = bundle.socketPoses.Socket_Screen;
        assert.ok(pose, `${archetype}: missing Socket_Screen in bundle.socketPoses`);
        assert.ok(bundle.sockets.Socket_Screen, `${archetype}: missing Socket_Screen in bundle.sockets`);

        const sizeM = readScreenSocketSizeM(bundle.scene, "Socket_Screen");
        assert.ok(sizeM, `${archetype}: missing userData.screenSizeM on Socket_Screen`);
        assert.ok(sizeM[0] > 0 && Number.isFinite(sizeM[0]), `${archetype}: invalid widthM ${sizeM[0]}`);
        assert.ok(sizeM[1] > 0 && Number.isFinite(sizeM[1]), `${archetype}: invalid heightM ${sizeM[1]}`);

        if (archetype === "handheld-phone") {
            assert.ok(bundle.socketPoses.Socket_Hand_R, "handheld-phone must author Socket_Hand_R");
        }

        assert.equal(bundle.bodies.length, 1, `${archetype}: expected 1 KHR body`);
        const body = bundle.bodies[0]!;
        assert.ok(body.mass > 0 && Number.isFinite(body.mass), `${archetype}: invalid mass`);
        assert.ok(body.colliders.length >= 1, `${archetype}: expected >= 1 collider`);
        assert.ok(
            body.inertiaDiagonal.every((v) => Number.isFinite(v) && v > 0),
            `${archetype}: invalid inertiaDiagonal`,
        );

        const glb = await exportScreenKhrGlb(archetype);
        const report = validateKhrGlb(glb);
        assert.equal(report.valid, true, `${archetype} validateKhrGlb failed: ${report.issues.join("; ")}`);

        const loaded = await loadKhrGlb(glb);
        assertSceneIdentityWorldScale(loaded.scene);
        assert.ok(loaded.socketPoses.Socket_Screen, `${archetype}: round-trip GLB missing Socket_Screen`);
        const rtSize = readScreenSocketSizeM(loaded.scene, "Socket_Screen");
        assert.ok(rtSize, `${archetype}: round-trip GLB missing screenSizeM`);
        assert.ok(Math.abs(rtSize[0] - sizeM[0]) < 1e-4);
        assert.ok(Math.abs(rtSize[1] - sizeM[1]) < 1e-4);
    }
});

test("@pinkaphant/kolmo/screens: stampScreenApertureSocket locates recessed screen quad on unnamed arbitrary 3D bezel mesh", () => {
    const customTv = new THREE.Group();
    customTv.name = "UnnamedImportedMonitor";

    const housingMat = createCadMaterial("Housing", 0xd1d5db, { roughness: 0.65, metalness: 0.1 });
    const glassMat = createCadMaterial("Panel", 0x090d14, { roughness: 0.15, metalness: 0.12 });

    // Outer cabinet + recessed front bezel hole (`0.52 m × 0.34 m`) at z = +0.16 m, glass recessed to z = +0.142 m
    customTv.add(boxPart("Mesh_0", [0.68, 0.48, 0.28], [0, 0.26, 0.0], housingMat));
    const outer: Vec2[] = [
        [-0.34, 0.02],
        [0.34, 0.02],
        [0.34, 0.50],
        [-0.34, 0.50],
    ];
    const hole: Vec2[] = [
        [-0.26, 0.09],
        [0.26, 0.09],
        [0.26, 0.43],
        [-0.26, 0.43],
    ];
    customTv.add(
        extrudeProfile("Mesh_1", outer, [hole], makePlaneBasis3D([0, 0, 0.16], [1, 0, 0], [0, 1, 0]), 0.02, housingMat, {
            offsetMode: "inward",
        }),
    );
    const recessedQuad = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.34), glassMat);
    recessedQuad.name = "Mesh_2"; // deliberately generic name — zero string hints!
    recessedQuad.position.set(0, 0.26, 0.142);
    customTv.add(recessedQuad);
    customTv.updateMatrixWorld(true);

    const pose = stampScreenApertureSocket(customTv);
    assertSceneIdentityWorldScale(customTv);

    assert.equal(pose.name, "Socket_Screen");
    assert.ok(Math.abs(pose.position[0] - 0) < 0.005, `expected center X ~0, got ${pose.position[0]}`);
    assert.ok(Math.abs(pose.position[1] - 0.26) < 0.005, `expected center Y ~0.26, got ${pose.position[1]}`);
    assert.ok(Math.abs(pose.position[2] - 0.142) < 0.005, `expected center Z ~0.142, got ${pose.position[2]}`);

    // Verify local +Z normal points outward along +Z
    const q = new THREE.Quaternion(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
    const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    assert.ok(outward.z > 0.99, `expected outward normal +Z, got (${outward.x}, ${outward.y}, ${outward.z})`);

    const sizeM = readScreenSocketSizeM(customTv, "Socket_Screen");
    assert.ok(sizeM, "expected screenSizeM stamped onto Socket_Screen userData");
    assert.ok(Math.abs(sizeM[0] - 0.52) < 0.005, `expected widthM ~0.52, got ${sizeM[0]}`);
    assert.ok(Math.abs(sizeM[1] - 0.34) < 0.005, `expected heightM ~0.34, got ${sizeM[1]}`);
});

test("@pinkaphant/kolmo/screens: compileKolmogorovToolgunBundle authors angled top-deck Socket_Screen (0.044m × 0.028m)", () => {
    const toolgun = compileKolmogorovToolgunBundle();
    assertSceneIdentityWorldScale(toolgun.scene);

    const screenPose = toolgun.socketPoses.Socket_Screen;
    assert.ok(screenPose, "Toolgun bundle must export Socket_Screen in socketPoses");
    assert.ok(toolgun.sockets.Socket_Screen, "Toolgun bundle must export Socket_Screen in sockets");

    const sizeM = readScreenSocketSizeM(toolgun.scene, "Socket_Screen");
    assert.deepEqual(sizeM, [0.044, 0.028]);
});
