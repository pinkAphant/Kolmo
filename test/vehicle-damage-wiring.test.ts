import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createWorld } from "koota";
import {
    DOOR_DETENT_AJAR_RAD,
    DOOR_DETENT_OPEN_RAD,
    DOOR_DETENT_STATE,
    type JointRuntime,
} from "@khr3/core";
import {
    DYADIC_MESH_QUANTUM_M,
    deformMeshPositionsDyadic,
} from "../src/index.ts";
import {
    DamageDirty,
    VehicleDamageTrait,
    VehicleTrait,
    WorldSessionTrait,
} from "../src/ecs/index.ts";
import {
    applyVehicleContactForce,
    cycleJointRuntimeDetent,
    flushDirtyVehicleDamage,
    stepPendingDoorSlams,
    type BarycentricDecalRingLike,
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
    let bvhRefitCount = 0;
    (bodyGeom as THREE.BufferGeometry & { boundsTree?: { refit: () => void } }).boundsTree = {
        refit: () => {
            bvhRefitCount++;
        },
    };
    const bodyMesh = new THREE.Mesh(bodyGeom);

    // Attach a barycentric decal vertex at the centroid (1/3, 1/3, 1/3) of triangle 0
    const decalGeom = new THREE.BufferGeometry();
    decalGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3));
    decalGeom.setAttribute("normal", new THREE.BufferAttribute(new Float32Array([0, 0, 1]), 3));
    const decalRing = new THREE.Mesh(decalGeom) as unknown as BarycentricDecalRingLike & {
        srcTriIndices: Uint32Array;
        srcBarycentrics: Float32Array;
        activeVertexCount: number;
    };
    decalRing.srcTriIndices = new Uint32Array([0]);
    decalRing.srcBarycentrics = new Float32Array([1 / 3, 1 / 3, 1 / 3]);
    decalRing.activeVertexCount = 1;
    bodyMesh.add(decalRing);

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

    // Verify barycentric decal refitted onto deformed triangle + normal bias
    const dPos = decalGeom.getAttribute("position") as THREE.BufferAttribute;
    const cx = (pos.getX(0) + pos.getX(1) + pos.getX(2)) / 3;
    const cy = (pos.getY(0) + pos.getY(1) + pos.getY(2)) / 3;
    const cz = (pos.getZ(0) + pos.getZ(1) + pos.getZ(2)) / 3;
    const distFromCentroid = Math.hypot(dPos.getX(0) - cx, dPos.getY(0) - cy, dPos.getZ(0) - cz);
    assert.ok(Math.abs(distFromCentroid - 0.0018) < 1e-5, `expected 1.8 mm normal bias, got ${distFromCentroid}`);

    // Subsequent quiet frame returns 0 in O(1)
    assert.equal(flushDirtyVehicleDamage(world, () => scene), 0);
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

test("3-stage CLICK-CLACK door detents + striker-timed slam latch & chassis torque impulse", () => {
    let coord = 0;
    const motorCalls: Array<{ target: number; kp: number; kd: number }> = [];
    const limitCalls: Array<[number, number]> = [];
    const rt: JointRuntime = {
        nodeName: "door_fl",
        role: "door_fl",
        kind: "revolute",
        limits: [0, 1.15],
        drive: { stiffness: 140, damping: 22 },
        detached: false,
        unlatched: false,
        positionTarget: 0,
        parentBody: null,
        childBody: null,
        rapierJoint: {
            configureMotorPosition(target: number, kp: number, kd: number) {
                motorCalls.push({ target, kp, kd });
            },
            setLimits(min: number, max: number) {
                limitCalls.push([min, max]);
            },
        } as unknown as JointRuntime["rapierJoint"],
        getCoordinate: () => coord,
        applyTarget: () => {},
    };

    const detentMap = new Map<string, 0 | 1 | 2>();
    const pendingSlamSet = new Set<string>();

    // Stage 1: LATCHED -> AJAR_CLICK (0.14 rad, kp=45, kd=10)
    cycleJointRuntimeDetent(rt, detentMap, pendingSlamSet);
    assert.equal(detentMap.get("door_fl"), DOOR_DETENT_STATE.AJAR_CLICK);
    assert.equal(motorCalls.at(-1)?.target, DOOR_DETENT_AJAR_RAD);
    assert.equal(motorCalls.at(-1)?.kp, 45);
    assert.deepEqual(limitCalls.at(-1), [0, 1.15]);

    // Stage 2: AJAR_CLICK -> OPEN_DETENT (1.05 rad, kp=65, kd=12)
    cycleJointRuntimeDetent(rt, detentMap, pendingSlamSet);
    assert.equal(detentMap.get("door_fl"), DOOR_DETENT_STATE.OPEN_DETENT);
    assert.equal(motorCalls.at(-1)?.target, DOOR_DETENT_OPEN_RAD);
    assert.equal(motorCalls.at(-1)?.kp, 65);

    // Stage 3: OPEN_DETENT -> LATCHED while door is open (coord = 0.85 rad): limits stay unlocked & pendingSlamSet queued
    coord = 0.85;
    cycleJointRuntimeDetent(rt, detentMap, pendingSlamSet);
    assert.equal(detentMap.get("door_fl"), DOOR_DETENT_STATE.LATCHED);
    assert.equal(pendingSlamSet.has("door_fl"), true);
    assert.deepEqual(limitCalls.at(-1), [0, 1.15]);

    const impulses: Array<{ x: number; y: number; z: number }> = [];
    const mockChassis = {
        applyTorqueImpulse(t: { x: number; y: number; z: number }) {
            impulses.push(t);
        },
    };
    const mockJoints = {
        getJointRuntime: (name: string) => (name === "door_fl" ? rt : null),
    };

    // Mid-swing (|theta - 0| = 0.25 > 0.03 rad): no striker lock yet
    coord = 0.25;
    assert.equal(stepPendingDoorSlams(mockJoints, mockChassis, 1400, [0, 0, 1], pendingSlamSet), 0);
    assert.equal(impulses.length, 0);
    assert.equal(pendingSlamSet.has("door_fl"), true);

    // Striker arrival (|theta - 0| = 0.02 <= 0.03 rad): rigid [0, 0] latch + chassis roll torque impulse!
    coord = 0.02;
    assert.equal(stepPendingDoorSlams(mockJoints, mockChassis, 1400, [0, 0, 1], pendingSlamSet), 1);
    assert.equal(pendingSlamSet.has("door_fl"), false);
    assert.equal(rt.unlatched, false);
    assert.deepEqual(limitCalls.at(-1), [0, 0]);
    assert.equal(impulses.length, 1);
    assert.ok(Math.abs(impulses[0]!.z - 0.045 * 1400) < 1e-6);
});
