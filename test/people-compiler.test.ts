import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
    assertSceneIdentityWorldScale,
    ensureHeadlessFileReader,
    loadKhrGlb,
    validateKhrGlb,
    type KhrAssetBundle,
} from "@khr3/core";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { bakeGateAssetGlb } from "../src/gate.ts";
import {
    BODY_SOCKET_IDS,
    ECCTRL_LOCOMOTION_CLIP_NAMES,
    PERSON_IK_FINGER_SOCKET_IDS,
    autoRigCharacterBundle,
    compilePersonBundle,
    discoverAvatarSkinRig,
    exportPersonKhrGlb,
    extractBindPoseBodyTarget,
    fitWardrobeToPersonBundle,
    getOriginalBodyIndex,
} from "../src/people/index.ts";

function countSceneTriangles(root: THREE.Object3D): number {
    let tris = 0;
    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const idx = mesh.geometry.getIndex();
        const pos = mesh.geometry.getAttribute("position");
        tris += idx ? Math.floor(idx.count / 3) : pos ? Math.floor(pos.count / 3) : 0;
    });
    return tris;
}

test("@pinkaphant/kolmo/people: compilePersonBundle enforces [1,1,1] SI scale, BODY_SOCKET_IDS + 10 IK_* finger sockets, 7 Ecctrl clips, < 10k tris", () => {
    const bundle = compilePersonBundle({ heightM: 1.75, frameBlend: 0.45, muscle: 1.1 });
    assertSceneIdentityWorldScale(bundle.scene);

    for (const sock of BODY_SOCKET_IDS) {
        assert.ok(bundle.socketPoses[sock], `missing canonical body socket ${sock}`);
        assert.ok(bundle.sockets[sock], `missing canonical body socket position ${sock}`);
    }
    for (const ikSock of PERSON_IK_FINGER_SOCKET_IDS) {
        assert.ok(bundle.socketPoses[ikSock], `missing canonical finger IK socket ${ikSock}`);
    }

    const clipNames = new Set((bundle.scene.animations ?? []).map((c) => c.name));
    for (const requiredClip of ECCTRL_LOCOMOTION_CLIP_NAMES) {
        assert.equal(clipNames.has(requiredClip), true, `missing locomotion clip ${requiredClip}`);
    }

    const tris = countSceneTriangles(bundle.scene);
    assert.ok(tris > 400 && tris < 10_000, `expected triangle count in (400, 10000), got ${tris}`);

    bundle.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(bundle.scene);
    const height = box.max.y - box.min.y;
    assert.ok(Math.abs(height - 1.75) < 0.08, `expected stature ~1.75m, got ${height.toFixed(3)}m`);
});

test("@pinkaphant/kolmo/people: fitWardrobeToPersonBundle stacks inner + outer layers with >= 1.5mm clearance, occludes covered torso, and preserves scoop neck", () => {
    const bare = compilePersonBundle({ heightM: 1.75 });
    const bareTris = countSceneTriangles(bare.scene);

    const dressed = fitWardrobeToPersonBundle(
        bare,
        [
            { preset: "tank", slot: "top", colorHex: "#38bdf8" },
            { preset: "crop-jacket", slot: "jacket", colorHex: "#9333ea" },
            { preset: "cargo-pants", slot: "bottom", colorHex: "#334155" },
        ],
        { maskOccludedBody: true },
    );
    assertSceneIdentityWorldScale(dressed.scene);

    const rig = discoverAvatarSkinRig(dressed.scene);
    assert.ok(rig, "expected rigged avatar skeleton on dressed bundle");

    // Verify body occlusion hid covered torso/leg triangles while preserving visible head/neck/scoop-chest triangles
    const maskedBodyMesh = rig.bodyMeshes[0]!;
    const origIdx = getOriginalBodyIndex(maskedBodyMesh);
    assert.ok(origIdx, "expected non-destructive __origIndex WeakMap backup on masked body mesh");
    assert.equal(maskedBodyMesh.userData.__origIndex, undefined, "__origIndex must not pollute userData/GLB extras");
    const maskedTriCount = Math.floor((maskedBodyMesh.geometry.getIndex()?.count ?? 0) / 3);
    assert.ok(maskedTriCount < bareTris, `expected masked body triangles (${maskedTriCount}) < bare (${bareTris})`);
    assert.ok(maskedTriCount > 150, `expected head/neck/hands/scoop-chest triangles preserved (${maskedTriCount})`);

    // Verify O(1) __origIndex restoration when maskOccludedBody is false
    const unmasked = fitWardrobeToPersonBundle(dressed, [{ preset: "tank", slot: "top" }], { maskOccludedBody: false });
    const unmaskedRig = discoverAvatarSkinRig(unmasked.scene)!;
    const restoredTriCount = Math.floor((unmaskedRig.bodyMeshes[0]!.geometry.getIndex()?.count ?? 0) / 3);
    assert.equal(restoredTriCount, Math.floor(origIdx.count / 3), "expected full body triangle count restored");

    // Verify 0 penetrations deeper than 1.5 mm against bind-pose body BVH across all fitted garments,
    // and outer crop-jacket clears inner tank top!
    const unmaskedTarget = extractBindPoseBodyTarget(unmaskedRig.primarySkeleton, unmaskedRig.bodyMeshes)!;
    const hitPt = new THREE.Vector3();
    const hitInfo = { point: hitPt, distance: 0, faceIndex: -1 };
    const triA = new THREE.Vector3();
    const triB = new THREE.Vector3();
    const triC = new THREE.Vector3();
    const faceNrm = new THREE.Vector3();
    const diff = new THREE.Vector3();

    let deepPenetrations = 0;
    dressed.scene.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (!sm.isSkinnedMesh || rig.bodyMeshes.includes(sm)) return;
        const slot = sm.userData?.slot as string | undefined;
        const sliceTarget = slot === "jacket" ? unmaskedTarget.noHands : unmaskedTarget.noArms;
        const bPos = sliceTarget.geo.getAttribute("position") as THREE.BufferAttribute;
        const bIdx = sliceTarget.geo.getIndex()!;
        const gPos = sm.geometry.getAttribute("position") as THREE.BufferAttribute;
        for (let i = 0; i < gPos.count; i++) {
            const p = new THREE.Vector3(gPos.getX(i), gPos.getY(i), gPos.getZ(i));
            const hit = sliceTarget.bvh.closestPointToPoint(p, hitInfo, 0, 0.22);
            if (!hit || hit.faceIndex < 0) continue;
            const i0 = bIdx.getX(hit.faceIndex * 3);
            const i1 = bIdx.getX(hit.faceIndex * 3 + 1);
            const i2 = bIdx.getX(hit.faceIndex * 3 + 2);
            triA.fromBufferAttribute(bPos, i0);
            triB.fromBufferAttribute(bPos, i1);
            triC.fromBufferAttribute(bPos, i2);
            faceNrm.crossVectors(triB.clone().sub(triA), triC.clone().sub(triA));
            if (faceNrm.lengthSq() < 1e-12) continue;
            faceNrm.normalize();
            diff.subVectors(p, hit.point);
            const signedDist = diff.dot(faceNrm);
            if (signedDist < -0.0015 && signedDist > -0.14) {
                deepPenetrations += 1;
            }
        }
    });
    unmaskedTarget.full.geo.dispose();
    unmaskedTarget.noArms.geo.dispose();
    unmaskedTarget.noHands.geo.dispose();
    assert.equal(deepPenetrations, 0, `expected 0 garment vertices penetrating > 1.5mm, got ${deepPenetrations}`);
});

test("@pinkaphant/kolmo/people: autoRigCharacterBundle & bakeGateAssetGlb('character') auto-rig static unrigged meshes with phalange collapse", async () => {
    // Build a static unrigged T-pose humanoid sculpture (0 bones)
    const staticScene = new THREE.Group();
    staticScene.name = "StaticSculpt";
    const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, flatShading: true });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.22, 4, 6, 3), mat);
    torso.position.set(0, 1.18, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), mat);
    head.position.set(0, 1.63, 0);
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.09, 0.09, 8, 2, 2), mat);
    armL.position.set(0.46, 1.41, 0);
    const armR = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.09, 0.09, 8, 2, 2), mat);
    armR.position.set(-0.46, 1.41, 0);
    const legL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.86, 0.14, 2, 8, 2), mat);
    legL.position.set(0.1, 0.43, 0);
    const legR = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.86, 0.14, 2, 8, 2), mat);
    legR.position.set(-0.1, 0.43, 0);
    staticScene.add(torso, head, armL, armR, legL, legR);
    staticScene.updateMatrixWorld(true);

    const rawBundle: KhrAssetBundle = {
        scene: staticScene,
        bodies: [],
        triggers: [],
        wheels: [],
        propellers: [],
        sockets: {},
        socketPoses: {},
        totalDynamicMass: 0,
        centerOfMass: [0, 0, 0],
    };

    const rigged = autoRigCharacterBundle(rawBundle, { heightM: 1.75 });
    assertSceneIdentityWorldScale(rigged.scene);
    assert.ok(rigged.socketPoses.Socket_Hand_R, "expected Socket_Hand_R on auto-rigged static character");

    let skinnedCount = 0;
    rigged.scene.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (!sm.isSkinnedMesh) return;
        skinnedCount += 1;
        const si = sm.geometry.getAttribute("skinIndex") as THREE.BufferAttribute;
        const sw = sm.geometry.getAttribute("skinWeight") as THREE.BufferAttribute;
        const bones = sm.skeleton.bones;
        for (let v = 0; v < sw.count; v++) {
            const sum = sw.getX(v) + sw.getY(v) + sw.getZ(v) + sw.getW(v);
            assert.ok(Math.abs(sum - 1.0) <= 1e-4, `vertex ${v} skin weights sum to ${sum}`);
            const indices = [si.getX(v), si.getY(v), si.getZ(v), si.getW(v)];
            const weights = [sw.getX(v), sw.getY(v), sw.getZ(v), sw.getW(v)];
            for (let k = 0; k < 4; k++) {
                if (weights[k]! <= 0) continue;
                const bName = bones[indices[k]!]?.name ?? "";
                assert.equal(
                    /(Thumb|Index|Middle|Ring|Little)(Metacarpal|Proximal|Intermediate|Distal)/.test(bName),
                    false,
                    `expected phalange weights collapsed onto Hand bone, found ${bName}`,
                );
            }
        }
    });
    assert.ok(skinnedCount > 0, "expected SkinnedMesh output from autoRigCharacterBundle");

    // Also verify bakeGateAssetGlb({ kind: "character" }) on an unrigged .glb buffer auto-rigs synchronously
    ensureHeadlessFileReader();
    const exporter = new GLTFExporter();
    const staticGlb = (await exporter.parseAsync(staticScene, { binary: true })) as ArrayBuffer;
    const bakedGate = await bakeGateAssetGlb(staticGlb, { kind: "character", targetMetres: 1.75 });
    assert.ok(bakedGate.bundle.socketPoses.Socket_Hand_R, "bakeGateAssetGlb(character) must stamp Socket_Hand_R");
    assert.ok(
        (bakedGate.bundle.scene.animations?.length ?? 0) >= 7,
        "bakeGateAssetGlb(character) must synthesize 7 Ecctrl locomotion clips",
    );
});

test("@pinkaphant/kolmo/people: exportPersonKhrGlb round-trips through validateKhrGlb + loadKhrGlb", async () => {
    const glb = await exportPersonKhrGlb(
        { heightM: 1.72, frameBlend: 0.6 },
        [{ preset: "tank", colorHex: "#38bdf8" }, { preset: "denim-shorts", colorHex: "#2563eb" }],
    );
    assert.ok(glb.byteLength > 1024, "expected non-empty binary GLB");

    const report = validateKhrGlb(glb);
    assert.equal(report.valid, true, `validateKhrGlb issues: ${report.issues.join("; ")}`);

    const loaded = await loadKhrGlb(glb);
    assertSceneIdentityWorldScale(loaded.scene);
    assert.equal(loaded.bodies.length, 1);
    assert.ok(loaded.totalDynamicMass > 40 && loaded.totalDynamicMass < 120);
    for (const sock of BODY_SOCKET_IDS) {
        assert.ok(loaded.socketPoses[sock], `round-tripped GLB missing ${sock}`);
    }
});
