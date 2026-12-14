import assert from "node:assert/strict";
import { test } from "node:test";
import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { createWorld } from "koota";
import { MeshBVH } from "three-mesh-bvh";
import {
    ATTACHED_PANEL_INTERACTION_GROUPS,
    DETACHED_PANEL_INTERACTION_GROUPS,
    createRapierImpulseJoint,
    disposeKhrBundle,
    type KhrJointSpec,
} from "@khr3/core";
import {
    DYADIC_MESH_QUANTUM_M,
    compileKolmogorovCarBundle,
    deformMeshPositionsDyadic,
} from "../src/index.ts";
import { DecalRingMesh, getOrAttachDecalRingMesh } from "../src/decals.ts";
import {
    DamageDirty,
    VehicleDamageTrait,
    VehicleTrait,
    WorldSessionTrait,
} from "../src/ecs/index.ts";
import {
    applyVehicleContactForce,
    createLockableVehiclePanelRuntime,
    flushDirtyVehicleDamage,
    toggleVehicleJointOpenClosed,
} from "../src/Vehicle.tsx";

function makeTestVehicleEntity(world: ReturnType<typeof createWorld>, id: string) {
    return world.spawn(
        VehicleTrait({
            id,
            label: id,
            handle: null,
            jointsHandle: null,
            seatOffset: [0, 0.55, 0],
            exitOffset: [-1.55, 0.55, 0],
            isFlight: false,
            enterRadius: 3.8,
        }),
        VehicleDamageTrait,
    );
}

test("DamageDirty O(1) idle skip: quiet frames & sub-yield contacts visit zero scenes", () => {
    const world = createWorld(WorldSessionTrait);
    const cars = Array.from({ length: 12 }, (_, i) => makeTestVehicleEntity(world, `car-${i}`));

    let sceneLookups = 0;
    const skipped = flushDirtyVehicleDamage(world, () => {
        sceneLookups++;
        return null;
    });
    assert.equal(skipped, 0);
    assert.equal(sceneLookups, 0);

    // Sub-yield impulse (< 950 N*s) must not mutate words or add DamageDirty
    const changed = applyVehicleContactForce(cars[3], [0.58, 0.08, 2.05], [0, 0, -1], 250);
    assert.equal(changed, false);
    assert.equal(cars[3]!.has(DamageDirty), false);
    assert.equal(
        flushDirtyVehicleDamage(world, () => {
            sceneLookups++;
            return null;
        }),
        0,
    );
    assert.equal(sceneLookups, 0);
});

test("onContactForce bit-ratchet -> deformMeshPositionsDyadic (2^-7 m) -> BVH refit & refitBarycentricDecals round-trip", () => {
    const world = createWorld(WorldSessionTrait);
    const car = makeTestVehicleEntity(world, "sedan-01");

    // Build a front-left panel triangle near zone 0 ([0.58, 0.08, 2.05])
    const bodyGeom = new THREE.BufferGeometry();
    bodyGeom.setAttribute(
        "position",
        new THREE.BufferAttribute(
            new Float32Array([
                0.30, 0.08, 2.00,
                0.80, 0.08, 2.00,
                0.55, 0.38, 2.05,
            ]),
            3,
        ),
    );
    const realBvh = new MeshBVH(bodyGeom);
    let bvhRefitCount = 0;
    const origRefit = realBvh.refit.bind(realBvh);
    realBvh.refit = () => {
        bvhRefitCount++;
        return origRefit();
    };
    bodyGeom.boundsTree = realBvh;
    const bodyMesh = new THREE.Mesh(bodyGeom);
    bodyMesh.updateMatrixWorld(true);

    // Stamp a real production DecalRingMesh onto triangle 0 so `child instanceof DecalRingMesh` runs
    const decalRing = getOrAttachDecalRingMesh(bodyMesh);
    assert.ok(decalRing instanceof DecalRingMesh);
    decalRing.stamp(bodyMesh, new THREE.Vector3(0.55, 0.18, 2.016), new THREE.Vector3(0, 0, 1), { sizeM: 0.12 });
    assert.ok(decalRing.activeVertexCount > 0, "DecalRingMesh must stamp active vertices onto triangle 0");

    const scene = new THREE.Group();
    scene.add(bodyMesh);

    // Apply heavy front-left impact
    const hit = applyVehicleContactForce(car, [0.58, 0.08, 2.05], [-0.18, -0.05, -0.98], 2600);
    assert.equal(hit, true);
    assert.equal(car.has(DamageDirty), true);
    assert.ok((car.get(VehicleDamageTrait)?.w0 ?? 0) > 0);

    // Flush dirty vehicle damage
    const flushed = flushDirtyVehicleDamage(world, (ent) => (ent === car ? scene : null));
    assert.equal(flushed, 1);
    assert.equal(car.has(DamageDirty), false);
    assert.equal(bvhRefitCount, 1);

    // Verify every deformed vertex lies on the exact 2^-7 m (1/128 m) dyadic lattice and moved inward
    const pos = bodyGeom.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count * 3; i++) {
        const v = pos.array[i]!;
        const steps = v / DYADIC_MESH_QUANTUM_M;
        assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6, `coordinate ${v} not on 2^-7 grid`);
    }
    assert.ok(pos.getZ(0) < 2.0, "front-left vertex should crush inward (-Z)");

    // Verify real DecalRingMesh refitted its stamped vertices onto the deformed surface
    const dPos = decalRing.geometry.getAttribute("position") as THREE.BufferAttribute;
    assert.ok(dPos.getZ(0) < 2.0, "stamped DecalRingMesh vertex must track inward-deformed panel");

    // Subsequent quiet frame returns 0 in O(1)
    assert.equal(flushDirtyVehicleDamage(world, () => scene), 0);
    decalRing.dispose();
    bodyGeom.dispose();
});

test("wheel_fl subtree stays round/undeformed while pivot-offset door_fl crumples in vehicle-root coordinates", () => {
    const world = createWorld(WorldSessionTrait);
    const car = makeTestVehicleEntity(world, "coupe-01");

    const scene = new THREE.Group();

    // 1. Wheel mesh placed inside FrontL crumple zone (e.g. [0.58, 0.08, 2.05]) — must NEVER deform
    const wheelRest = new Float32Array([
        0.0, 0.0, 0.0,
        0.0, 0.34, 0.0,
        0.0, 0.0, 0.34,
    ]);
    const wheelGeom = new THREE.BufferGeometry();
    wheelGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(wheelRest), 3));
    const wheelGroup = new THREE.Group();
    wheelGroup.name = "wheel_fl";
    wheelGroup.position.set(0.58, 0.08, 2.05);
    const wheelMesh = new THREE.Mesh(wheelGeom);
    wheelMesh.name = "tire_fl";
    wheelGroup.add(wheelMesh);
    scene.add(wheelGroup);

    // 2. Pivot-offset door_fl mesh at [0.88, 0.5, 0.85] with local vertices near [0, -0.44, -0.33]
    // In root-space that is [0.88, 0.06, 0.52] (dead center of SideFL zone 2!), whereas at [0,0,0] it is outside zone 2.
    const doorRest = new Float32Array([
        0.0, -0.44, -0.33,
        0.0, -0.14, -0.33,
        0.0, -0.44, -0.03,
    ]);
    const doorGeom = new THREE.BufferGeometry();
    doorGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(doorRest), 3));
    const doorMesh = new THREE.Mesh(doorGeom);
    doorMesh.name = "door_fl";
    doorMesh.position.set(0.88, 0.5, 0.85);
    scene.add(doorMesh);

    // Apply both a FrontL impact (hits wheel_fl location) and a SideFL impact (hits door_fl root-space)
    assert.equal(applyVehicleContactForce(car, [0.58, 0.08, 2.05], [0, 0, -1], 2600), true);
    assert.equal(applyVehicleContactForce(car, [0.88, 0.06, 0.52], [-1, 0, 0], 2600), true);

    assert.equal(flushDirtyVehicleDamage(world, (ent) => (ent === car ? scene : null)), 1);

    // (a) wheel_fl child mesh has 0 deformed vertices
    const wheelPos = wheelGeom.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < wheelRest.length; i++) {
        assert.equal(wheelPos.array[i], wheelRest[i], `wheel vertex ${i} must remain undeformed`);
    }

    // (b) door_fl crumples identically to root-space partPivotInVehicle: [0.88, 0.5, 0.85] and differs from [0, 0, 0]
    const dmg = car.get(VehicleDamageTrait)!;
    const expectedRootSpace = new Float32Array(doorRest.length);
    deformMeshPositionsDyadic(doorRest, expectedRootSpace, dmg, { partPivotInVehicle: [0.88, 0.5, 0.85] });
    const wrongOriginSpace = new Float32Array(doorRest.length);
    deformMeshPositionsDyadic(doorRest, wrongOriginSpace, dmg, { partPivotInVehicle: [0, 0, 0] });

    const doorPos = doorGeom.getAttribute("position") as THREE.BufferAttribute;
    assert.deepEqual(Array.from(doorPos.array as Float32Array), Array.from(expectedRootSpace));
    assert.notDeepEqual(Array.from(doorPos.array as Float32Array), Array.from(wrongOriginSpace));
    assert.ok(doorPos.getX(0) < 0, "door_fl should crush inward (-X) in root-space SideFL zone");
});

test("compiled Kolmogorov car doors merge mirror & glass meshes directly onto door_fl/fr without nested sub-joints", () => {
    const bundle = compileKolmogorovCarBundle(0x0411a51c);
    try {
        const jointedNames = bundle.bodies.filter((b) => b.joint !== null).map((b) => b.nodeName);
        assert.ok(jointedNames.includes("door_fl"), "expected door_fl hinged body");
        assert.ok(jointedNames.includes("door_fr"), "expected door_fr hinged body");
        assert.equal(jointedNames.includes("window_fl"), false, "window_fl must not be a separate jointed RigidBody");
        assert.equal(jointedNames.includes("window_fr"), false, "window_fr must not be a separate jointed RigidBody");
        assert.equal(jointedNames.includes("mirror_fl"), false, "mirror_fl must not be a separate jointed RigidBody");
        assert.equal(jointedNames.includes("mirror_fr"), false, "mirror_fr must not be a separate jointed RigidBody");
    } finally {
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }
});

test("Rapier WASM door lock lifecycle: 0.000 m closed drift at 30 m/s, physical hinge swing, auto-relock, and crash breakaway", async () => {
    await RAPIER.init();
    const rapierWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const dt = 1 / 60;
    rapierWorld.timestep = dt;

    try {
        // 1,800 kg dynamic chassis moving at 30 m/s with active yaw/pitch/roll angular velocity
        const chassisDesc = RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(0, 1.0, 0)
            .setLinvel(4.5, 0.2, 30.0)
            .setAngvel({ x: 0.35, y: 2.1, z: 0.28 })
            .setAdditionalSolverIterations(8);
        const chassisBody = rapierWorld.createRigidBody(chassisDesc);
        rapierWorld.createCollider(
            RAPIER.ColliderDesc.cuboid(0.92, 0.22, 2.15).setMass(1800),
            chassisBody,
        );

        const hingeAnchor: [number, number, number] = [0.88, 0.35, 0.72];
        const doorDesc = RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(hingeAnchor[0], 1.0 + hingeAnchor[1], hingeAnchor[2])
            .setAdditionalSolverIterations(8)
            .setAngularDamping(4)
            .setLinearDamping(0.4)
            .setUserData({ ecctrl: { excludeVehicleRay: true } });
        const doorBody = rapierWorld.createRigidBody(doorDesc);
        const doorCol = rapierWorld.createCollider(
            RAPIER.ColliderDesc.cuboid(0.06, 0.32, 0.48)
                .setTranslation(0, 0, -0.48)
                .setMass(26.3)
                .setCollisionGroups(ATTACHED_PANEL_INTERACTION_GROUPS)
                .setSolverGroups(ATTACHED_PANEL_INTERACTION_GROUPS),
            doorBody,
        );

        const bundle = compileKolmogorovCarBundle(0x0411a51c);
        try {
            const doorSpec = bundle.bodies.find((b) => b.nodeName === "door_fl" && b.joint !== null);
            assert.ok(doorSpec?.joint, "expected compiled door_fl KhrBodySpec with revolute joint");
            const jointSpec: KhrJointSpec = doorSpec.joint;
            const axisParent: [number, number, number] = [jointSpec.axis[0], jointSpec.axis[1], jointSpec.axis[2]];
            const limits: [number, number] = jointSpec.limits ?? [-1.18, 0];
            const restRelQuat: [number, number, number, number] = [0, 0, 0, 1];
            const makeJoint = () =>
                createRapierImpulseJoint(
                    RAPIER,
                    rapierWorld,
                    chassisBody,
                    doorBody,
                    jointSpec,
                    hingeAnchor,
                    [0, 0, 0],
                    axisParent,
                    axisParent,
                    restRelQuat,
                );

            let slotActive = true;
            const rt = createLockableVehiclePanelRuntime({
                rapier: RAPIER,
                world: rapierWorld,
                nodeName: doorSpec.nodeName,
                role: jointSpec.role,
                kind: jointSpec.kind,
                object: doorSpec.object,
                axisParent,
                anchorParent: hingeAnchor,
                restRelParentQuat: restRelQuat,
                limits,
                drive: jointSpec.drive,
                breakaway: doorSpec.breakaway ?? { latchImpulseNs: 550, breakImpulseNs: 2200 },
                rapierJoint: makeJoint(),
                parentBody: chassisBody,
                childBody: doorBody,
                rebuildJoint: makeJoint,
                onSlotActiveChange: (inSlot) => {
                    slotActive = inSlot;
                },
            });

            // 1. Spawn state: closed door is locked onto Chassis and disabled in Rapier (0.000 rad drift under 30 m/s + yaw)
            assert.equal(rt.isLockedClosed(), true);
            assert.equal(doorBody.isEnabled(), false);
            assert.equal(slotActive, false);
            for (let step = 0; step < 60; step++) {
                rapierWorld.step();
                rt.stepClosingLock(dt);
                assert.equal(rt.getCoordinate(), 0);
                assert.equal(doorBody.isEnabled(), false);
            }

            // 2. Open door: body enables at exact moving chassis socket pose/velocity and physically swings open on hinge
            toggleVehicleJointOpenClosed(rt);
            assert.equal(rt.isLockedClosed(), false);
            assert.equal(doorBody.isEnabled(), true);
            assert.equal(slotActive, true);
            for (let step = 0; step < 45; step++) {
                rapierWorld.step();
                rt.stepClosingLock(dt);
            }
            const openAngle = Math.abs(rt.getCoordinate());
            assert.ok(openAngle > 0.65, `expected Rapier hinge to swing open > 0.65 rad, got ${openAngle}`);
            assert.equal(rt.isLockedClosed(), false);

            // 3. Close door: motor drives hinge back to 0 rad and automatically re-locks + disables childBody
            toggleVehicleJointOpenClosed(rt);
            let relocked = false;
            for (let step = 0; step < 60; step++) {
                rapierWorld.step();
                if (rt.stepClosingLock(dt)) {
                    relocked = true;
                    break;
                }
            }
            assert.equal(relocked, true, "expected closing door to reach striker tolerance and re-lock");
            assert.equal(rt.isLockedClosed(), true);
            assert.equal(doorBody.isEnabled(), false);
            assert.equal(slotActive, false);

            // 4. Severe crash impulse (>= breakImpulseNs) wakes and severs the panel into live world debris
            const outcome = rt.applyImpactImpulse(2800);
            assert.equal(outcome, "detached");
            assert.equal(rt.detached, true);
            assert.equal(rt.isLockedClosed(), false);
            assert.equal(doorBody.isEnabled(), true);
            assert.equal(rt.rapierJoint, null);
            assert.equal(doorCol.collisionGroups(), DETACHED_PANEL_INTERACTION_GROUPS);
            assert.equal(
                (doorBody.userData as { ecctrl?: { excludeVehicleRay?: boolean } }).ecctrl?.excludeVehicleRay,
                false,
            );

            // 5. Repair / reattach restores attached collision groups, excludeVehicleRay, and locked closed state
            assert.equal(rt.reattach(), "reattached");
            assert.equal(rt.detached, false);
            assert.equal(rt.isLockedClosed(), true);
            assert.equal(doorBody.isEnabled(), false);
            assert.equal(doorCol.collisionGroups(), ATTACHED_PANEL_INTERACTION_GROUPS);
            assert.equal(
                (doorBody.userData as { ecctrl?: { excludeVehicleRay?: boolean } }).ecctrl?.excludeVehicleRay,
                true,
            );
        } finally {
            disposeKhrBundle(bundle, { disposeTemplate: true });
        }
    } finally {
        rapierWorld.free();
    }
});
