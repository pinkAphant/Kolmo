import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import { admitAsset, inspectAndNormalizeSiAsset, validateSiScene } from "@pinkaphant/kolmo/gate";
import {
    SCREEN_ARCHETYPE_IDS,
    attachScreenSocketNode,
    compileScreenBundle,
    exportScreenKhrGlb,
    readScreenSocketSizeM,
    readScreenSocketTech,
    stampScreenApertureAtHit,
} from "@pinkaphant/kolmo/screens";
import { disposeKhrBundle, exportSceneToRawGlb, loadKhrGlb, validateKhrGlb } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

describe("SI asset validation and screen socket authoring", () => {
    it("normalizes non-unit scale scenes to [1, 1, 1] SI meters, grounds minY = 0, and preserves sockets in gate", () => {
        const root = new THREE.Group();
        root.scale.set(0.01, 0.01, 0.01);
        const boxMesh = new THREE.Mesh(
            new THREE.BoxGeometry(200, 100, 80),
            new THREE.MeshStandardMaterial(),
        );
        boxMesh.name = "Crate";
        boxMesh.position.set(10, 90, -20);
        root.add(boxMesh);

        const socket = new THREE.Object3D();
        socket.name = "Socket_Grab";
        socket.position.set(10, 140, -20);
        root.add(socket);

        const res = inspectAndNormalizeSiAsset(root, { min: 0.2, max: 10 }, { bake: true });
        assert.equal(res.valid, true, `SI gate issues: ${res.issues.join(", ")}`);
        assert.ok(Math.abs(res.sizeM[0] - 2.0) < 1e-3);
        assert.ok(Math.abs(res.sizeM[1] - 1.0) < 1e-3);
        assert.ok(Math.abs(res.sizeM[2] - 0.8) < 1e-3);

        const postCheck = validateSiScene(root, { min: 0.2, max: 10 });
        assert.equal(postCheck.valid, true);

        const bounds = new THREE.Box3().setFromObject(root);
        assert.ok(Math.abs(bounds.min.y) < 1e-3, `Expected grounded minY ≈ 0, got ${bounds.min.y}`);
        const grabWorld = new THREE.Vector3();
        socket.getWorldPosition(grabWorld);
        assert.ok(Math.abs(grabWorld.y - 1.0) < 1e-2, `Socket_Grab should sit at top of 1.0m crate, got ${grabWorld.y}`);
    });

    it("exports native KHR collider shapes for fitted primitives and preserves irregular hulls", async () => {
        for (const [geometry, type] of [
            [new THREE.BoxGeometry(1, 0.5, 0.25), "box"],
            [new THREE.CylinderGeometry(0.25, 0.25, 0.8, 32), "cylinder"],
            [new THREE.TetrahedronGeometry(0.5), "convexHull"],
        ]) {
            const material = new THREE.MeshStandardMaterial();
            const original = new THREE.Group();
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.set(2, 0.6, -1);
            original.add(mesh);
            let result;
            try {
                const source = await exportSceneToRawGlb(original);
                result = await admitAsset(source, { kind: "prop" });
                const [body] = result.bundle.bodies;
                assert.equal(body.colliders.length, 1);
                const [collider] = body.colliders;
                assert.equal(collider.shape.type, type);
                assert.equal(collider.friction, 0.68);
                if (type === "box") {
                    assert.deepEqual(collider.shape.size, result.sizeM);
                    assert.ok(Math.abs(collider.localPosition[1] - result.sizeM[1] / 2) < 1e-6);
                }
            } finally {
                if (result) disposeKhrBundle(result.bundle);
                geometry.dispose();
                material.dispose();
            }
        }
    });

    it("compiles procedural KHR screens and stamps diegetic screen sockets via BVH hit projection", async () => {
        assert.ok(SCREEN_ARCHETYPE_IDS.length >= 4);
        const archetype = SCREEN_ARCHETYPE_IDS[0];
        const screenBundle = compileScreenBundle(archetype);
        assert.ok(screenBundle.bodies.length >= 1);
        const screenGlb = await exportScreenKhrGlb(archetype);
        assert.equal(validateKhrGlb(screenGlb).valid, true);
        // The schema's screen socket carries its glass size and follows the width handle.
        const size = readScreenSocketSizeM(screenBundle.scene);
        assert.ok(size && size[0] > 0 && size[1] > 0);
        const loadedScreen = await loadKhrGlb(screenGlb);
        assert.deepEqual(readScreenSocketSizeM(loadedScreen.scene), size);
        disposeKhrBundle(loadedScreen);
        const wide = compileScreenBundle(archetype, { dimensions: { widthScale: 1.2 } });
        assert.ok(readScreenSocketSizeM(wide.scene)[0] > size[0]);
        disposeKhrBundle(wide);
        disposeKhrBundle(screenBundle);

        const cabinet = new THREE.Group();
        const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.6, 0.6), new THREE.MeshStandardMaterial());
        bodyMesh.name = "ArcadeCabinet";
        cabinet.add(bodyMesh);
        cabinet.updateMatrixWorld(true);

        const stamped = stampScreenApertureAtHit(cabinet, bodyMesh, 8, {
            socketName: "Socket_Screen",
            rayDirection: [0, 0, -1],
        });
        assert.ok(stamped.pose.name === "Socket_Screen");
        const screenSize = readScreenSocketSizeM(cabinet, "Socket_Screen");
        assert.ok(screenSize);
        assert.ok(Math.abs(screenSize[0] - 0.8) < 1e-2 && Math.abs(screenSize[1] - 1.6) < 1e-2);

        attachScreenSocketNode(cabinet, [0, 0.7, 0.3], [0, 0, 0, 1], [0.32, 0.12], "Socket_VFD", "vfd");
        assert.equal(readScreenSocketTech(cabinet, "Socket_VFD"), "vfd");
        assert.deepEqual(
            readScreenSocketSizeM(cabinet, "Socket_VFD")?.map((v) => Math.round(v * 100)),
            [32, 12],
        );
    });
});
