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
    readScreenSocketTech,
    stampScreenApertureAtHit,
    stampScreenApertureSocket,
} from "../src/screens/index.ts";
import { boxPart, createCadMaterial, extrudeProfile, makePlaneBasis3D, type Vec2 } from "../src/cad/index.ts";

test("@pinkaphant/kolmo/screens v2: all 12 archetypes pass [1,1,1] SI gate, author Socket_Screen + joints, and round-trip GLB", async () => {
    assert.equal(SCREEN_ARCHETYPE_IDS.length, 12, "expected exactly 12 v2 screen archetypes");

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
        assert.ok(readScreenSocketTech(bundle.scene, "Socket_Screen"), `${archetype}: missing screenTech`);

        const q = new THREE.Quaternion(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
        const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);

        if (archetype === "smart-phone" || archetype === "y2k-phone") {
            const hand = bundle.socketPoses.Socket_Hand_R;
            assert.ok(hand, `${archetype} must author Socket_Hand_R`);
            assert.ok(Math.abs(hand.quaternion[1]) > 0.99, `${archetype} Socket_Hand_R must be yawed π`);
        }

        if (archetype === "toolgun-deck") {
            assert.ok(bundle.socketPoses.Socket_Hand_R, "toolgun-deck must author Socket_Hand_R");
            assert.ok(bundle.socketPoses.Socket_Muzzle, "toolgun-deck must author Socket_Muzzle");
            assert.ok(outward.z < -0.2 && outward.y > 0.2, `toolgun-deck screen must rake -Z/+Y, got ${outward.toArray()}`);
        }

        if (archetype === "car-headunit") {
            assert.ok(outward.z < -0.99, `car-headunit screen must face aft -Z, got ${outward.toArray()}`);
        }

        if (archetype === "appliance-vfd") {
            assert.equal(bundle.bodies.length, 2, "appliance-vfd must author chassis + revolute door_fl");
            const door = bundle.bodies.find((b) => b.nodeName === "door_fl");
            assert.ok(door?.joint && door.joint.kind === "revolute", "appliance-vfd door_fl must have revolute joint");
        } else if (archetype === "cash-register") {
            assert.equal(bundle.bodies.length, 2, "cash-register must author chassis + prismatic CashDrawer");
            const drawer = bundle.bodies.find((b) => b.nodeName === "CashDrawer");
            assert.ok(drawer?.joint && drawer.joint.kind === "prismatic", "cash-register drawer must have prismatic joint");
            assert.ok(bundle.socketPoses.Socket_Screen_Customer, "cash-register must author Socket_Screen_Customer");
        } else {
            assert.equal(bundle.bodies.length, 1, `${archetype}: expected 1 KHR body`);
        }

        if (archetype === "fuel-totem") {
            for (let i = 0; i < 3; i++) {
                assert.ok(bundle.socketPoses[`Socket_Screen_${i}`], `fuel-totem missing Socket_Screen_${i}`);
            }
        }

        for (const body of bundle.bodies) {
            assert.ok(body.mass > 0 && Number.isFinite(body.mass), `${archetype}/${body.nodeName}: invalid mass`);
            assert.ok(body.colliders.length >= 1, `${archetype}/${body.nodeName}: expected >= 1 collider`);
            assert.equal(
                body.hasExplicitInertia,
                false,
                `${archetype}/${body.nodeName}: must delegate inertia natively to Rapier`,
            );
        }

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

test("@pinkaphant/kolmo/screens v2: stampScreenApertureSocket locates recessed screen quad with assetKind directionality", () => {
    const customTv = new THREE.Group();
    customTv.name = "UnnamedImportedMonitor";

    const housingMat = createCadMaterial("Housing", 0xd1d5db, { roughness: 0.65, metalness: 0.1 });
    const glassMat = createCadMaterial("Panel", 0x090d14, { roughness: 0.15, metalness: 0.12 });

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
    recessedQuad.name = "Mesh_2";
    recessedQuad.position.set(0, 0.26, 0.142);
    customTv.add(recessedQuad);
    customTv.updateMatrixWorld(true);

    const pose = stampScreenApertureSocket(customTv, { assetKind: "prop" });
    assertSceneIdentityWorldScale(customTv);

    assert.equal(pose.name, "Socket_Screen");
    assert.ok(Math.abs(pose.position[0] - 0) < 0.005);
    assert.ok(Math.abs(pose.position[1] - 0.26) < 0.005);
    assert.ok(Math.abs(pose.position[2] - 0.142) < 0.005);

    const q = new THREE.Quaternion(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
    const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    assert.ok(outward.z > 0.99);

    const sizeM = readScreenSocketSizeM(customTv, "Socket_Screen");
    assert.ok(sizeM);
    assert.ok(Math.abs(sizeM[0] - 0.52) < 0.005);
    assert.ok(Math.abs(sizeM[1] - 0.34) < 0.005);
});

test("@pinkaphant/kolmo/screens v2: stampScreenApertureAtHit floods coplanar island and computes SI OBB + frame", () => {
    const root = new THREE.Group();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(0.40, 0.25, 2, 2), createCadMaterial("Glass", 0x090d14));
    quad.position.set(0, 0.5, 0.12);
    root.add(quad);
    root.updateMatrixWorld(true);

    const res = stampScreenApertureAtHit(root, quad, 0);
    assert.equal(res.pose.name, "Socket_Screen");
    assert.equal(res.triangleCount, 8, "2×2 plane grid has 8 coplanar triangles");
    assert.ok(Math.abs(res.screenSizeM[0] - 0.40) < 1e-3);
    assert.ok(Math.abs(res.screenSizeM[1] - 0.25) < 1e-3);
    assert.ok(Math.abs(res.pose.position[1] - 0.5) < 1e-3);
    assert.ok(Math.abs(res.pose.position[2] - 0.12) < 1e-3);
});

test("@pinkaphant/kolmo/screens: compileKolmogorovToolgunBundle authors angled top-deck Socket_Screen (0.044m × 0.028m)", () => {
    const toolgun = compileKolmogorovToolgunBundle();
    assertSceneIdentityWorldScale(toolgun.scene);

    const screenPose = toolgun.socketPoses.Socket_Screen;
    assert.ok(screenPose, "Toolgun bundle must export Socket_Screen in socketPoses");
    assert.ok(toolgun.sockets.Socket_Screen, "Toolgun bundle must export Socket_Screen in sockets");

    const sizeM = readScreenSocketSizeM(toolgun.scene, "Socket_Screen");
    assert.deepEqual(sizeM, [0.044, 0.028]);

    const q = new THREE.Quaternion(
        screenPose.quaternion[0],
        screenPose.quaternion[1],
        screenPose.quaternion[2],
        screenPose.quaternion[3],
    );
    const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    assert.ok(
        outward.y > 0.45 && outward.z < -0.75,
        `Toolgun Socket_Screen normal must face upward & back toward FPS eye, got ${outward.toArray()}`,
    );
});

test("@pinkaphant/kolmo/screens v2: appliance-vfd door_fl and cash-register CashDrawer author runtime drives, outward swing, and GLB round-trip", async () => {
    // 1. appliance-vfd revolute door_fl: runtime angular drive + outward +Z swing geometry
    const vfd = compileScreenBundle("appliance-vfd");
    const doorBody = vfd.bodies.find((b) => b.nodeName === "door_fl");
    assert.ok(doorBody?.joint, "appliance-vfd must author door_fl runtime joint");
    assert.equal(doorBody.joint.kind, "revolute");
    assert.deepEqual(doorBody.joint.axis, [0, 1, 0]);
    assert.ok(doorBody.joint.limits, "door_fl must author angular limits");
    const [minAngle, maxAngle] = doorBody.joint.limits;
    assert.ok(minAngle < -1.5 && minAngle > -1.75, `expected ~-95° (-1.658 rad) min limit, got ${minAngle}`);
    assert.equal(maxAngle, 0, "closed door must sit at 0 rad upper limit");

    // Verify negative rotation around +Y swings the +X door leaf outward into +Z (away from cavity)
    const leafTip = new THREE.Vector3(0.365, 0, 0);
    const openQuat = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(...doorBody.joint.axis),
        minAngle,
    );
    const swungTip = leafTip.clone().applyQuaternion(openQuat);
    assert.ok(
        swungTip.z > 0.30,
        `left-hinged door_fl at limits[0] must swing outward into +Z, got z=${swungTip.z.toFixed(4)}`,
    );

    // Verify runtime drive + drives array
    assert.ok(doorBody.joint.drive, "appliance-vfd door_fl must author runtime drive");
    assert.equal(doorBody.joint.drive.type, "angular");
    assert.equal(doorBody.joint.drive.mode, "force");
    assert.equal(doorBody.joint.drive.axis, 1);
    assert.ok((doorBody.joint.drive.stiffness ?? 0) > 0, "door_fl drive stiffness must be > 0");
    assert.ok((doorBody.joint.drive.damping ?? 0) > 0, "door_fl drive damping must be > 0");
    assert.equal(doorBody.joint.drive.positionTarget, 0);
    assert.equal(doorBody.joint.drive.velocityTarget, 0);
    assert.ok(Array.isArray(doorBody.joint.drives) && doorBody.joint.drives.length >= 1);

    // Round-trip through binary KHR GLB
    const vfdGlb = await exportScreenKhrGlb("appliance-vfd");
    const vfdLoaded = await loadKhrGlb(vfdGlb);
    const rtDoor = vfdLoaded.bodies.find((b) => b.nodeName === "door_fl");
    assert.ok(rtDoor?.joint, "round-trip appliance-vfd missing door_fl joint");
    assert.equal(rtDoor.joint.kind, "revolute");
    assert.ok(rtDoor.joint.limits && rtDoor.joint.limits[0] < -1.5 && Math.abs(rtDoor.joint.limits[1]) < 1e-4);
    assert.ok(rtDoor.joint.drive, "round-trip appliance-vfd missing door_fl drive");
    assert.equal(rtDoor.joint.drive.type, "angular");
    assert.ok((rtDoor.joint.drive.stiffness ?? 0) > 0);

    // 2. cash-register prismatic CashDrawer: runtime linear +Z drive + GLB round-trip
    const reg = compileScreenBundle("cash-register");
    const drawerBody = reg.bodies.find((b) => b.nodeName === "CashDrawer");
    assert.ok(drawerBody?.joint, "cash-register must author CashDrawer runtime joint");
    assert.equal(drawerBody.joint.kind, "prismatic");
    assert.deepEqual(drawerBody.joint.axis, [0, 0, 1]);
    assert.ok(drawerBody.joint.limits, "CashDrawer must author prismatic limits");
    assert.equal(drawerBody.joint.limits[0], 0);
    assert.ok(Math.abs(drawerBody.joint.limits[1] - 0.22) < 1e-4);

    assert.ok(drawerBody.joint.drive, "cash-register CashDrawer must author runtime drive");
    assert.equal(drawerBody.joint.drive.type, "linear");
    assert.equal(drawerBody.joint.drive.mode, "force");
    assert.equal(drawerBody.joint.drive.axis, 2);
    assert.ok((drawerBody.joint.drive.stiffness ?? 0) > 0, "CashDrawer drive stiffness must be > 0");
    assert.ok((drawerBody.joint.drive.damping ?? 0) > 0, "CashDrawer drive damping must be > 0");
    assert.equal(drawerBody.joint.drive.positionTarget, 0);
    assert.equal(drawerBody.joint.drive.velocityTarget, 0);
    assert.ok(Array.isArray(drawerBody.joint.drives) && drawerBody.joint.drives.length >= 1);

    const regGlb = await exportScreenKhrGlb("cash-register");
    const regLoaded = await loadKhrGlb(regGlb);
    const rtDrawer = regLoaded.bodies.find((b) => b.nodeName === "CashDrawer");
    assert.ok(rtDrawer?.joint, "round-trip cash-register missing CashDrawer joint");
    assert.equal(rtDrawer.joint.kind, "prismatic");
    assert.ok(rtDrawer.joint.limits && Math.abs(rtDrawer.joint.limits[1] - 0.22) < 1e-4);
    assert.ok(rtDrawer.joint.drive, "round-trip cash-register missing CashDrawer drive");
    assert.equal(rtDrawer.joint.drive.type, "linear");
    assert.ok((rtDrawer.joint.drive.stiffness ?? 0) > 0);
});

test("@pinkaphant/kolmo/screens v2: stampScreenApertureAtHit flips normal to face incoming camera rayDirection", () => {
    // Case A: Inward-wound / back-facing quad (geometric normal -Z) clicked by camera looking -Z from +Z
    const rootA = new THREE.Group();
    const backQuad = new THREE.Mesh(
        new THREE.PlaneGeometry(0.40, 0.25, 2, 2),
        createCadMaterial("Glass", 0x090d14, { side: THREE.DoubleSide }),
    );
    backQuad.rotation.y = Math.PI; // Geometric normal points along -Z
    backQuad.position.set(0, 0.5, 0.12);
    rootA.add(backQuad);
    rootA.updateMatrixWorld(true);

    // Without rayDirection, geometric normal stays -Z
    const rawRes = stampScreenApertureAtHit(rootA, backQuad, 0, { socketName: "Socket_Screen_Raw" });
    const rawQ = new THREE.Quaternion(...rawRes.pose.quaternion);
    const rawNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(rawQ);
    assert.ok(rawNormal.z < -0.99, `expected unflipped geometric normal -Z, got ${rawNormal.toArray()}`);

    // With rayDirection = [0, 0, -1], normal must flip to +Z (facing back toward camera)
    const flippedRes = stampScreenApertureAtHit(rootA, backQuad, 0, {
        socketName: "Socket_Screen",
        rayDirection: [0, 0, -1],
    });
    const flippedQ = new THREE.Quaternion(...flippedRes.pose.quaternion);
    const flippedNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(flippedQ);
    assert.ok(flippedNormal.z > 0.99, `expected ray-facing flipped normal +Z, got ${flippedNormal.toArray()}`);
    assert.ok(Math.abs(flippedRes.screenSizeM[0] - 0.40) < 1e-3);
    assert.ok(Math.abs(flippedRes.screenSizeM[1] - 0.25) < 1e-3);

    // Case B: World-rotated parent root (+90° around Y: local +Z -> world +X) clicked along world -X
    const rootB = new THREE.Group();
    rootB.rotation.y = Math.PI / 2;
    const rotatedBackQuad = new THREE.Mesh(
        new THREE.PlaneGeometry(0.32, 0.20),
        createCadMaterial("GlassRot", 0x090d14, { side: THREE.DoubleSide }),
    );
    rotatedBackQuad.rotation.y = Math.PI; // Local normal -Z -> world -X
    rotatedBackQuad.position.set(0, 0.4, 0.10);
    rootB.add(rotatedBackQuad);
    rootB.updateMatrixWorld(true);

    const rotRes = stampScreenApertureAtHit(rootB, rotatedBackQuad, 0, {
        rayDirection: [-1, 0, 0], // World ray traveling -X (from +X camera toward local +Z face)
    });
    const rotQ = new THREE.Quaternion(...rotRes.pose.quaternion);
    const rotLocalNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(rotQ);
    assert.ok(
        rotLocalNormal.z > 0.99,
        `expected rotated-root local normal flipped to +Z (world +X), got ${rotLocalNormal.toArray()}`,
    );
});

test("@pinkaphant/kolmo/screens v2: handheld and vehicle assetKind prefer aft/raked screen over competing front face, and rolled quad resolves tight 2D OBB", async () => {
    const housingMat = createCadMaterial("Chassis", 0x9ca3af, { roughness: 0.7, metalness: 0.2 });
    const glassMat = createCadMaterial("ScreenGlass", 0x070b12, { roughness: 0.14, metalness: 0.1 });

    // Competing mesh with BOTH a front (+Z) plate and an aft-raked (-Z/+Y) display quad
    const dualScene = new THREE.Group();
    const frontFace = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.08), housingMat);
    frontFace.position.set(0, 0.12, 0.15);
    const aftScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.05), glassMat);
    aftScreen.position.set(0, 0.14, -0.10);
    aftScreen.rotation.set(0.55, Math.PI, 0); // Normal points aft-upward (-Z/+Y)
    dualScene.add(frontFace, aftScreen);
    dualScene.updateMatrixWorld(true);

    const handheldPose = stampScreenApertureSocket(dualScene, { assetKind: "handheld", socketName: "Socket_Handheld" });
    const hhOut = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(...handheldPose.quaternion));
    assert.ok(hhOut.z < -0.7 && hhOut.y > 0.3, `handheld must pick aft-upward screen, got ${hhOut.toArray()}`);

    const vehiclePose = stampScreenApertureSocket(dualScene, { assetKind: "vehicle", socketName: "Socket_Dash" });
    const vehOut = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(...vehiclePose.quaternion));
    assert.ok(vehOut.z < -0.7, `vehicle must pick aft-facing screen, got ${vehOut.toArray()}`);

    // Rolled quad (28° around +Z): true 2D OBB must still measure 0.40 × 0.24 m rather than inflated AABB
    const rollRoot = new THREE.Group();
    const rolledQuad = new THREE.Mesh(new THREE.PlaneGeometry(0.40, 0.24, 2, 2), glassMat);
    rolledQuad.rotation.z = THREE.MathUtils.degToRad(28);
    rolledQuad.position.set(0, 0.5, 0.1);
    rollRoot.add(rolledQuad);
    rollRoot.updateMatrixWorld(true);

    const obbRes = stampScreenApertureAtHit(rollRoot, rolledQuad, 0, { rayDirection: [0, 0, -1] });
    assert.ok(Math.abs(obbRes.screenSizeM[0] - 0.40) < 0.006, `expected tight OBB width 0.40, got ${obbRes.screenSizeM[0]}`);
    assert.ok(Math.abs(obbRes.screenSizeM[1] - 0.24) < 0.006, `expected tight OBB height 0.24, got ${obbRes.screenSizeM[1]}`);

    // Verify zero __exportJoint leak on exported glTF scene userData
    const vfdBundle = compileScreenBundle("appliance-vfd");
    for (const b of vfdBundle.bodies) {
        assert.equal("__exportJoint" in (b.object.userData ?? {}), false, "__exportJoint must not leak onto userData");
    }
});
