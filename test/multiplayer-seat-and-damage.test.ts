import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createWorld } from "koota";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import { discoverHumanoidBones, retargetHumanoidClips } from "../src/Actor.tsx";
import {
    ActorSessionTrait,
    ActorTrait,
    DamageDirty,
    PersistentPartTrait,
    PilotLink,
    TransformTrait,
    VehicleDamageTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    dirtyVehicleDamageQuery,
    kolmoActions,
    latchDriverDoorClosed,
    pilotOf,
    readPilotTelemetry,
} from "../src/ecs/index.ts";
import { formatHudStrings } from "../src/Hud.tsx";
import { SkyTrait, ToolgunTrait } from "../src/playContext.ts";

function makeStubActorHandle(): EcctrlHandle {
    return {
        setMovement: () => {},
        body: null,
    } as unknown as EcctrlHandle;
}

function makeStubVehicleHandle(): EcctrlVehicleHandle {
    return {
        setMovement: () => {},
        body: null,
    } as unknown as EcctrlVehicleHandle;
}

test("multi-actor seat contention: two actors claim Pickup A on the same tick -> one wins, second boards Pickup B, and each HUD tracks its own car", () => {
    const world = createWorld(WorldSessionTrait, ToolgunTrait, SkyTrait);
    const actions = kolmoActions(world);

    const tris = world.spawn(
        ActorTrait({ id: "tris", handle: makeStubActorHandle() }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );
    const bobby = world.spawn(
        ActorTrait({ id: "bobby", handle: makeStubActorHandle() }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );

    const pickupA = world.spawn(
        VehicleTrait({
            id: "pickup-a",
            label: "Pickup Alpha",
            handle: makeStubVehicleHandle(),
            jointsHandle: null,
            seatOffset: [0, 0.55, 0],
            exitOffset: [-1.55, 0.55, 0],
            isFlight: false,
            enterRadius: 3.8,
            headlightsOn: true,
        }),
        TransformTrait,
        VelocityTrait({ vx: 0, vy: 0, vz: 25, speedKmh: 90 }),
        VehicleTelemetryTrait({ rpm: 5400, gear: 3, throttle: 0.9, slip: 0.1 }),
        VehicleDamageTrait,
    );
    const pickupB = world.spawn(
        VehicleTrait({
            id: "pickup-b",
            label: "Pickup Bravo",
            handle: makeStubVehicleHandle(),
            jointsHandle: null,
            seatOffset: [0, 0.55, 0],
            exitOffset: [-1.55, 0.55, 0],
            isFlight: false,
            enterRadius: 3.8,
            headlightsOn: false,
        }),
        TransformTrait,
        VelocityTrait({ vx: 0, vy: 0, vz: 10, speedKmh: 36 }),
        VehicleTelemetryTrait({ rpm: 2800, gear: 1, throttle: 0.4, slip: 0 }),
        VehicleDamageTrait,
    );

    // Same-tick race for Pickup A: Tris wins exclusive claim, Bobby is cleanly rejected
    assert.equal(actions.boardVehicle(null, tris, pickupA), true);
    assert.equal(actions.boardVehicle(null, bobby, pickupA), false);
    assert.equal(pilotOf(world, pickupA), tris);

    // Bobby boards Pickup B in the same world without clobbering Tris's session or perspective
    assert.equal(actions.boardVehicle(null, bobby, pickupB), true);
    actions.togglePerspective(bobby); // Bobby switches to TPS; Tris remains FPS

    assert.equal(tris.targetFor(PilotLink), pickupA);
    assert.equal(bobby.targetFor(PilotLink), pickupB);
    assert.equal(tris.get(ActorSessionTrait)?.pilotedVehicleId, "pickup-a");
    assert.equal(tris.get(ActorSessionTrait)?.perspective, "fps");
    assert.equal(bobby.get(ActorSessionTrait)?.pilotedVehicleId, "pickup-b");
    assert.equal(bobby.get(ActorSessionTrait)?.perspective, "tps");
    assert.equal(world.get(WorldSessionTrait)?.pilotedVehicleId, "pickup-a");

    // Independent per-actor telemetry & HUD output
    const liveTris = readPilotTelemetry(world, undefined, "tris");
    const liveBobby = readPilotTelemetry(world, undefined, "bobby");
    assert.equal(liveTris.vehicleLabel, "Pickup Alpha");
    assert.equal(liveTris.speedKmh, 90);
    assert.equal(liveTris.rpm, 5400);
    assert.equal(liveTris.gear, 4);

    assert.equal(liveBobby.vehicleLabel, "Pickup Bravo");
    assert.equal(liveBobby.speedKmh, 36);
    assert.equal(liveBobby.rpm, 2800);
    assert.equal(liveBobby.gear, 2);

    const hudTris = formatHudStrings(
        world,
        liveTris,
        liveTris.speedKmh,
        liveTris.rpm,
        { modeLabel: "", speedText: "", rpmGearText: "", controlsText: "", showCrosshair: true },
        "tris",
    );
    const hudBobby = formatHudStrings(
        world,
        liveBobby,
        liveBobby.speedKmh,
        liveBobby.rpm,
        { modeLabel: "", speedText: "", rpmGearText: "", controlsText: "", showCrosshair: true },
        "bobby",
    );

    assert.equal(hudTris.modeLabel, "FPS PICKUP ALPHA");
    assert.equal(hudTris.speedText, "90.0 KM/H");
    assert.equal(hudTris.rpmGearText, "5400 RPM / G4");
    assert.ok(hudTris.controlsText.includes("Lights:ON"));

    assert.equal(hudBobby.modeLabel, "TPS PICKUP BRAVO");
    assert.equal(hudBobby.speedText, "36.0 KM/H");
    assert.equal(hudBobby.rpmGearText, "2800 RPM / G2");
    assert.ok(hudBobby.controlsText.includes("Lights:OFF"));
});

test("DamageDirty archetype tag skips untouched fleet in O(1) and PersistentPartTrait retains donor identity", () => {
    const world = createWorld(WorldSessionTrait);
    const cars = Array.from({ length: 16 }, (_, idx) =>
        world.spawn(
            VehicleTrait({
                id: `car-${idx}`,
                label: `Car ${idx}`,
                handle: null,
                jointsHandle: null,
                seatOffset: [0, 0.55, 0],
                exitOffset: [-1.55, 0.55, 0],
                isFlight: false,
                enterRadius: 3.8,
            }),
            VehicleDamageTrait,
        ),
    );

    // Quiet frame: 0 entities matched by dirtyVehicleDamageQuery
    assert.equal(world.query(dirtyVehicleDamageQuery).length, 0);

    // Car 7 takes a front-left crunch (w0 = 6) + marks DamageDirty
    const hitCar = cars[7]!;
    hitCar.set(VehicleDamageTrait, { w0: 6, w1: 0, w2: 0x5a, w3: 0x12, w4: (15 << 12) | (10 << 8) });
    hitCar.add(DamageDirty);

    const dirty = world.query(dirtyVehicleDamageQuery);
    assert.equal(dirty.length, 1);
    assert.equal(dirty[0], hitCar);
    assert.equal(dirty[0]!.get(VehicleDamageTrait)?.w0, 6);

    // Clear dirty tag after mesh/BVH refit -> back to 0 entities visited on subsequent frames
    hitCar.remove(DamageDirty);
    assert.equal(world.query(dirtyVehicleDamageQuery).length, 0);

    // Donor door carries persistent part ID + damage revision across vehicle transfers
    const donorDoor = world.spawn(
        PersistentPartTrait({
            partId: "door_fl#wreck-07",
            donorVehicleId: "car-7",
            socketName: "Socket_Door_FL",
            damageRevision: 3,
        }),
        VehicleDamageTrait({ w0: 6, w1: 0, w2: 0x5a, w3: 0x12, w4: 0 }),
    );
    assert.equal(donorDoor.get(PersistentPartTrait)?.donorVehicleId, "car-7");
    assert.equal(donorDoor.get(VehicleDamageTrait)?.w0, 6);
});

test("boardVehicle and exitVehicle physically swing door_fl revolute hinge open and latchDriverDoorClosed latches shut", () => {
    const world = createWorld(WorldSessionTrait, ToolgunTrait, SkyTrait);
    const actions = kolmoActions(world);

    let doorTarget = 0;
    const stubJoints: KhrVehicleJointsHandle = {
        hasJoints: true,
        jointNames: ["door_fl", "door_fr"],
        getBody: () => null,
        getJointRuntime: (name: string) =>
            name === "door_fl"
                ? ({
                      nodeName: "door_fl",
                      role: "door",
                      kind: "revolute",
                      limits: [-1.12, 0],
                      detached: false,
                      childBody: null,
                      applyTarget: (t: number) => {
                          doorTarget = t;
                      },
                  } as never)
                : null,
        getJointCoordinate: () => doorTarget,
        getJointAngle: () => doorTarget,
        resolveHitJoint: () => null,
        setJointTarget: (name: string, target: number) => {
            if (name === "door_fl") doorTarget = target;
        },
        setRoleTarget: () => {},
        shiftBodies: () => {},
        syncBodiesToParent: () => {},
    };

    const pilot = world.spawn(
        ActorTrait({ id: "pilot", handle: makeStubActorHandle() }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );
    const coupe = world.spawn(
        VehicleTrait({
            id: "coupe-01",
            label: "Kolmo Coupe",
            handle: makeStubVehicleHandle(),
            jointsHandle: stubJoints,
            seatOffset: [-0.42, 0.54, 0.12],
            exitOffset: [-1.45, 0.58, 0.12],
            isFlight: false,
            enterRadius: 3.8,
        }),
        TransformTrait,
        VelocityTrait,
        VehicleTelemetryTrait,
    );

    assert.equal(actions.boardVehicle(null, pilot, coupe), true);
    assert.equal(doorTarget, -1.12);
    assert.ok(Math.abs((coupe.get(VehicleTelemetryTrait)?.doorAutoCloseSec ?? 0) - 0.65) < 1e-5);

    assert.equal(latchDriverDoorClosed(coupe.get(VehicleTrait)!, world, coupe), true);
    assert.equal(doorTarget, 0);
    assert.equal(coupe.get(VehicleTelemetryTrait)?.doorAutoCloseSec, 0);

    assert.equal(actions.exitVehicle(null, pilot), true);
    assert.equal(doorTarget, -1.12);
    assert.equal(actions.setVehicleDoorOpen(coupe, false), true);
    assert.equal(doorTarget, 0);
});

test("discoverHumanoidBones recognizes DEF-* Rigify skeletons and retargetHumanoidClips cancels root rest offsets", () => {
    const srcRoot = new THREE.Group();
    const srcHips = new THREE.Bone();
    srcHips.name = "DEF-hips";
    srcHips.position.set(0, 0.95, 0);
    srcHips.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI * 0.5);
    const srcThighL = new THREE.Bone();
    srcThighL.name = "DEF-thigh.L";
    const srcThighR = new THREE.Bone();
    srcThighR.name = "DEF-thigh.R";
    srcHips.add(srcThighL, srcThighR);
    srcRoot.add(srcHips);

    assert.ok(discoverHumanoidBones(srcRoot)?.hips === srcHips);

    const dstRoot = new THREE.Group();
    const dstHips = new THREE.Bone();
    dstHips.name = "hips";
    dstHips.position.set(0, 0.95, 0);
    const dstThighL = new THREE.Bone();
    dstThighL.name = "leftUpperLeg";
    const dstThighR = new THREE.Bone();
    dstThighR.name = "rightUpperLeg";
    dstHips.add(dstThighL, dstThighR);
    dstRoot.add(dstHips);

    const yawSwing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4);
    const keyedHipsQuat = yawSwing.clone().multiply(srcHips.quaternion);
    const srcClip = new THREE.AnimationClip("Driving_Loop", 1.0, [
        new THREE.QuaternionKeyframeTrack(
            "DEF-hips.quaternion",
            [0, 1],
            [
                srcHips.quaternion.x,
                srcHips.quaternion.y,
                srcHips.quaternion.z,
                srcHips.quaternion.w,
                keyedHipsQuat.x,
                keyedHipsQuat.y,
                keyedHipsQuat.z,
                keyedHipsQuat.w,
            ],
        ),
    ]);

    const retargeted = retargetHumanoidClips(srcRoot, [srcClip], dstRoot);
    assert.equal(retargeted.length, 1);
    const track = retargeted[0]!.tracks[0]!;
    assert.equal(track.name, "hips.quaternion");
    const q0 = new THREE.Quaternion(track.values[0], track.values[1], track.values[2], track.values[3]);
    const q1 = new THREE.Quaternion(track.values[4], track.values[5], track.values[6], track.values[7]);
    assert.ok(q0.angleTo(new THREE.Quaternion()) < 1e-5, "rest keyframe maps to identity on Y-up target");
    assert.ok(q1.angleTo(yawSwing) < 1e-5, "world +0.4 rad yaw delta preserved across -90 deg root rest rotation");
});
