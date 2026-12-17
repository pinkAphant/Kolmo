import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { readScene } from "@khr3/r3f";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "../src/cars/index.ts";
import { exportKhrBundleToGlb } from "../src/cad/vehicleExport.ts";
import { createHeadlessTexturePlugin, exportKhrGlb, parseGlbJson, validateKhrGlb } from "../src/cad/khr/index.ts";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;

await RAPIER.init();

function parseAsset(bytes, label) {
    const loader = new GLTFLoader();
    loader.register(createHeadlessTexturePlugin());
    return new Promise((resolve, reject) => {
        loader.parse(bytes, "", (gltf) => resolve(readScene(gltf, label)), reject);
    });
}

function boxCollider(world, body, size, position, rotation) {
    const [sx, sy, sz] = size;
    const collider = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2)
        .setTranslation(position.x, position.y, position.z)
        .setRotation(rotation)
        .setFriction(0.05)
        .setRestitution(0);
    world.createCollider(collider, body);
}

function spawnParsedCar(world, asset, offset) {
    const bodies = new Map();
    for (const parsed of asset.bodies) {
        const desc = parsed.motion
            ? RAPIER.RigidBodyDesc.dynamic()
            : RAPIER.RigidBodyDesc.fixed();
        desc.setTranslation(parsed.position.x + offset.x, parsed.position.y + offset.y, parsed.position.z + offset.z);
        desc.setRotation(parsed.rotation);
        if (parsed.motion?.mass) desc.setAdditionalMass(parsed.motion.mass);
        const body = world.createRigidBody(desc);
        for (const item of parsed.colliders) {
            const shape = asset.shapes?.[item.data.geometry.shape];
            if (shape?.type !== "box" || !shape.box?.size) continue;
            boxCollider(world, body, shape.box.size, item.position, item.quaternion);
        }
        bodies.set(parsed, body);
    }
    for (const link of asset.joints) {
        const first = bodies.get(link.first);
        const second = bodies.get(link.second);
        if (!first || !second) continue;
        const axis = new THREE.Vector3().setComponent((link.axis ?? 1) % 3, 1).applyQuaternion(link.a.quaternion);
        const data = RAPIER.JointData.revolute(link.a.position, link.b.position, axis);
        const joint = world.createImpulseJoint(data, first, second, true);
        joint.setContactsEnabled(link.contacts);
        if (!link.contacts) joint.setLimits(0, 0);
    }
    return bodies;
}

function speed(body) {
    const v = body.linvel();
    return Math.hypot(v.x, v.y, v.z);
}

test("parametric car and mattress GLBs validate without OMI and parse in r3f", async () => {
    const recipe = CAR_RECIPE_PRESETS[Object.keys(CAR_RECIPE_PRESETS)[0]];
    const car = compileKolmogorovRecipeBundle(recipe.recipe);
    const carBytes = await exportKhrBundleToGlb(car);
    const carReport = validateKhrGlb(carBytes);
    assert.equal(carReport.valid, true, carReport.issues.join("\n"));
    assert.equal(JSON.stringify(parseGlbJson(carBytes.buffer)).includes("OMI_"), false);
    const carAsset = await parseAsset(carBytes.buffer, "parametric-car");
    assert.ok(carAsset.bodies.length >= 1);

    const root = new THREE.Group();
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2, 0.4, 1.2));
    chassis.name = "Chassis";
    chassis.position.y = 0.21;
    root.add(chassis);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.35, 0.9));
    door.name = "Door";
    door.position.set(1.03, 0.21, 0);
    root.add(door);
    for (const [name, x, z, steer] of [
        ["Wheel_FL", -0.8, 0.45, true],
        ["Wheel_FR", 0.8, 0.45, true],
        ["Wheel_RL", -0.8, -0.45, false],
        ["Wheel_RR", 0.8, -0.45, false],
    ]) {
        const wheel = new THREE.Object3D();
        wheel.name = name;
        wheel.position.set(x, 0.28, z);
        wheel.userData.ecctrl = { radius: 0.28, width: 0.16, steer, drive: true, brake: true, travel: 0.12 };
        root.add(wheel);
    }
    const mattress = await exportKhrGlb(root, [
        { nodeName: "Chassis", motion: { mass: 180 }, collider: { shape: { type: "box", size: [2, 0.4, 1.2] } } },
        {
            nodeName: "Door",
            motion: { mass: 12 },
            collider: { shape: { type: "box", size: [0.03, 0.35, 0.9] } },
            joint: {
                connectedNodeName: "Chassis",
                kind: "revolute",
                axis: [0, 1, 0],
                limits: [0, 1.1],
                enableCollision: false,
            },
        },
    ]);
    const report = validateKhrGlb(mattress);
    assert.equal(report.valid, true, report.issues.join("\n"));
    const json = JSON.stringify(parseGlbJson(mattress));
    assert.equal(json.includes("OMI_"), false);
    assert.equal(json.includes("KHR_physics_rigid_bodies"), true);
    const asset = await parseAsset(mattress, "mattress");
    assert.equal(asset.bodies.length, 2);
    assert.equal(asset.joints.length, 1);
    assert.equal(asset.joints[0].contacts, false);
    const wheels = [];
    asset.scene.traverse((object) => {
        if (typeof object.userData.ecctrl?.radius === "number") wheels.push(object.name);
    });
    assert.equal(wheels.length, 4);
});

test("latched mattress rests and two copies collide instead of phasing", async () => {
    const root = new THREE.Group();
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2, 0.4, 1.2));
    chassis.name = "Chassis";
    chassis.position.y = 0.21;
    root.add(chassis);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.35, 0.9));
    door.name = "Door";
    door.position.set(1.03, 0.21, 0);
    root.add(door);
    const mattress = await exportKhrGlb(root, [
        { nodeName: "Chassis", motion: { mass: 180 }, collider: { shape: { type: "box", size: [2, 0.4, 1.2] } } },
        {
            nodeName: "Door",
            motion: { mass: 12 },
            collider: { shape: { type: "box", size: [0.03, 0.35, 0.9] } },
            joint: { connectedNodeName: "Chassis", kind: "revolute", axis: [0, 1, 0], limits: [0, 1.1], enableCollision: false },
        },
    ]);
    const asset = await parseAsset(mattress, "mattress-sim");
    function worldWithGround() {
        const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
        const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        world.createCollider(RAPIER.ColliderDesc.cuboid(40, 0.2, 40).setTranslation(0, -0.2, 0).setFriction(0.02), ground);
        return world;
    }
    const restWorld = worldWithGround();
    const resting = spawnParsedCar(restWorld, asset, { x: 0, y: 0, z: 0 });
    for (let frame = 0; frame < 180; frame += 1) restWorld.step();
    for (const body of resting.values()) {
        assert.ok(speed(body) < 0.02, `rest speed ${speed(body)}`);
    }

    const world = worldWithGround();
    const moving = spawnParsedCar(world, asset, { x: 0, y: 0, z: -2.4 });
    const parked = spawnParsedCar(world, asset, { x: 0, y: 0, z: 0 });
    const chassisOf = (map) => [...map.entries()].find(([parsed]) => parsed.object.name === "Chassis")[1];
    const mover = chassisOf(moving);
    const target = chassisOf(parked);
    mover.setLinvel({ x: 0, y: 0, z: 15 }, true);
    const launch = mover.linvel().z;
    for (let frame = 0; frame < 60; frame += 1) world.step();
    assert.ok(target.linvel().z > 3, `target vz ${target.linvel().z}`);
    assert.ok(mover.linvel().z < launch, `mover vz ${mover.linvel().z}`);
});
