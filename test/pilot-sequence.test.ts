import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createRef, useMemo, useRef } from "react";
import * as THREE from "three";
import { act, create } from "@react-three/test-renderer";
import { useFrame, useThree } from "@react-three/fiber";
import { CuboidCollider, RigidBody, useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { disposeKhrBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { createWorld } from "koota";
import {
    ACTOR_GROUND_CLEARANCE,
    Actor,
    ActorTrait,
    PilotLink,
    TransformTrait,
    Vehicle,
    VehicleTrait,
    WorldProvider,
    WorldSessionTrait,
    compileKolmogorovRecipeBundle,
    computeBundleLowestTireY,
    discoverHumanoidBones,
    generateHumanoidLocomotionClips,
    syncPostStepRigPose,
    type KolmoDriverKeys,
} from "../src/index.ts";
import { PlayContext, type PlayContextValue } from "../src/playContext.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DT = 1 / 60;

interface MockCameraStub {
    target: THREE.Vector3;
    azimuthAngle: number;
    polarAngle: number;
    currentAction: number;
    dollyDistance: number;
    lockCalls: number;
    moveTo: (x: number, y: number, z: number, enableTransition?: boolean) => void;
    rotate: (azDelta: number, polDelta: number, enableTransition?: boolean) => void;
    rotateTo: (az: number, pol: number, enableTransition?: boolean) => void;
    dollyTo: (d: number, enableTransition?: boolean) => void;
    setUp: (_up: THREE.Vector3) => void;
    lockPointer: () => void;
    update: (_dt: number) => void;
}

function createMockCameraControls(camera: THREE.Camera): MockCameraStub {
    const stub: MockCameraStub = {
        target: new THREE.Vector3(),
        azimuthAngle: Math.PI,
        polarAngle: Math.PI * 0.5,
        currentAction: 0,
        dollyDistance: 0.02,
        lockCalls: 0,
        moveTo(x, y, z) {
            this.target.set(x, y, z);
            this.update(0);
        },
        rotate(azDelta, polDelta) {
            this.azimuthAngle += azDelta;
            this.polarAngle = Math.max(0.05, Math.min(Math.PI - 0.05, this.polarAngle + polDelta));
            this.update(0);
        },
        rotateTo(az, pol) {
            this.azimuthAngle = az;
            this.polarAngle = pol;
            this.update(0);
        },
        dollyTo(d) {
            this.dollyDistance = d;
            this.update(0);
        },
        setUp(up) {
            camera.up.copy(up);
        },
        lockPointer() {
            this.lockCalls += 1;
        },
        update() {
            const sinP = Math.sin(this.polarAngle);
            const ox = Math.sin(this.azimuthAngle) * sinP * this.dollyDistance;
            const oy = Math.cos(this.polarAngle) * this.dollyDistance;
            const oz = Math.cos(this.azimuthAngle) * sinP * this.dollyDistance;
            camera.position.set(this.target.x + ox, this.target.y + oy, this.target.z + oz);
            camera.lookAt(this.target);
        },
    };
    return stub;
}

function RapierBridge({ outRef }: { readonly outRef: React.MutableRefObject<RAPIER.World | null> }): null {
    const { world } = useRapier();
    outRef.current = world;
    return null;
}

function PostStepCameraHarness({
    world,
    play,
    camStubRef,
}: {
    readonly world: ReturnType<typeof createWorld>;
    readonly play: PlayContextValue;
    readonly camStubRef: React.MutableRefObject<MockCameraStub | null>;
}): null {
    const camera = useThree((s) => s.camera);
    const smoothedUp = useRef(new THREE.Vector3(0, 1, 0));
    const vehicleCamera = useRef({ vehicle: null, heading: 0, cockpit: false });
    if (!camStubRef.current) {
        camStubRef.current = createMockCameraControls(camera);
    }
    React.useLayoutEffect(() => {
        play.camRef.current = camStubRef.current as unknown as EcctrlCameraControlsHandle;
        return () => { play.camRef.current = null; };
    }, [play.camRef, camStubRef]);

    useFrame((state, dt) => {
        const actor = play.actorRef.current;
        const vehicle = world.queryFirst(VehicleTrait)?.get(VehicleTrait)?.handle;
        const actorBefore = actor ? [actor.currPos.toArray(), actor.currQuat.toArray()] : null;
        const vehicleBefore = vehicle ? [
            vehicle.currPos.toArray(), vehicle.currQuat.toArray(),
            vehicle.bodyYAxis.toArray(), vehicle.bodyZAxis.toArray(),
        ] : null;
        syncPostStepRigPose({
            world,
            rapierWorld: play.rapierWorldRef.current,
            actorHandle: play.actorRef.current,
            cam: play.camRef.current,
            camera: state.camera,
            delta: dt,
            footEyeOffsetY: play.footEyeOffsetYRef.current,
            smoothedCamUp: smoothedUp.current,
            vehicleCamera: vehicleCamera.current,
        });
        if (actor && actorBefore) {
            assert.deepEqual([actor.currPos.toArray(), actor.currQuat.toArray()], actorBefore,
                "Kolmo camera/pose synchronization must not write ecctrl actor state");
        }
        if (vehicle && vehicleBefore) {
            assert.deepEqual([
                vehicle.currPos.toArray(), vehicle.currQuat.toArray(),
                vehicle.bodyYAxis.toArray(), vehicle.bodyZAxis.toArray(),
            ], vehicleBefore, "Kolmo camera/pose synchronization must not write ecctrl vehicle state");
        }
    });
    return null;
}

test("walk -> click-to-look -> board -> drive -> exit integration on garage CAD car has zero capsule collision and 0.000m post-step cockpit lag", async () => {
    const world = createWorld(WorldSessionTrait);
    const bundle = compileKolmogorovRecipeBundle("baja-trophy");
    const lowestTireY = computeBundleLowestTireY(bundle);
    assert.ok(lowestTireY < -0.5 && lowestTireY > -1.2, `Expected physical tire drop Y, got ${lowestTireY}`);

    const keys: KolmoDriverKeys = {
        forward: false,
        backward: false,
        leftward: false,
        rightward: false,
        jump: false,
        run: false,
        brake: false,
        interact: false,
        flip: false,
        toggleView: false,
        toggleLights: false,
        yawLeft: false,
        yawRight: false,
        descend: false,
    };

    const actorRef = createRef<EcctrlHandle>();
    const vehicleRef = createRef<EcctrlVehicleHandle>();
    const camStubRef: React.MutableRefObject<MockCameraStub | null> = { current: null };

    function Harness() {
        const internalActorRef = useRef<EcctrlHandle | null>(null);
        const camRef = useRef<EcctrlCameraControlsHandle | null>(null);
        const rapierWorldRef = useRef<RAPIER.World | null>(null);
        const waterRef = useRef(null);
        const footEyeOffsetYRef = useRef(1.12);
        const afterCameraRef = useRef(new Set<(camera: THREE.Camera) => void>());
        const cameraColliderMeshes = useMemo<THREE.Object3D[]>(() => [], []);
        const play = useMemo<PlayContextValue>(
            () => ({
                getKeys: () => keys,
                actorRef: internalActorRef,
                camRef,
                rapierWorldRef,
                waterRef,
                cameraColliderMeshes,
                registerCameraCollider: () => undefined,
                setActorOverrideBundle: () => undefined,
                setToolgunStudioProps: () => undefined,
                getViewModelSocket: () => null,
                triggerWeaponRecoil: () => undefined,
                footEyeOffsetYRef,
                postStepCameraRig: true,
                afterCameraRef,
            } as unknown as PlayContextValue),
            [cameraColliderMeshes],
        );

        return React.createElement(WorldProvider, {
            world,
            children: React.createElement(PlayContext.Provider, {
                value: play,
                children: [
                    React.createElement(PhysicsWorld, {
                        key: "physics",
                        gravity: [0, -9.81, 0],
                        children: [
                            React.createElement(RapierBridge, { key: "bridge", outRef: rapierWorldRef }),
                            React.createElement(
                                RigidBody,
                                { key: "ground", type: "fixed", colliders: false, position: [0, -0.5, 0] },
                                React.createElement(CuboidCollider, { args: [120, 0.5, 120], friction: 0.9 }),
                            ),
                            React.createElement(Vehicle, {
                                key: "vehicle",
                                id: "baja",
                                label: "Baja Trophy 4x4",
                                bundle,
                                position: [0, -lowestTireY + 0.03, 5.0],
                                vehicleRef,
                            }),
                            React.createElement(Actor, {
                                key: "actor",
                                ref: actorRef,
                                view: "fps",
                                position: [-1.8, ACTOR_GROUND_CLEARANCE, 1.8],
                            }),
                        ],
                    }),
                    React.createElement(PostStepCameraHarness, { key: "cam", world, play, camStubRef }),
                ],
            }),
        });
    }

    let renderer: Awaited<ReturnType<typeof create>> | undefined;
    const harnessTree = React.createElement(Harness);
    try {
        await act(async () => {
            renderer = await create(harnessTree);
        });
        assert.ok(renderer);

        const mountStarted = performance.now();
        let ready = false;
        for (let i = 0; i < 500 && !ready && performance.now() - mountStarted < 5000; i++) {
            await act(async () => {
                await new Promise<void>((r) => setImmediate(r));
                await renderer!.update(harnessTree);
                await renderer!.advanceFrames(1, DT);
            });
            ready = Boolean(actorRef.current?.body && vehicleRef.current?.wheelsInfo.size === 4 && camStubRef.current);
        }
        assert.ok(ready, "Actor, CAD Vehicle, and camera rig must mount cleanly");

        const actor = actorRef.current!;
        const veh = vehicleRef.current!;
        const cam = camStubRef.current!;

        // 1. Click-to-look & walk toward the CAD pickup without clipping through ground
        cam.lockPointer();
        cam.rotateTo(Math.PI, Math.PI * 0.5, false);
        assert.equal(cam.lockCalls, 1);

        const walkStart = actor.body.translation();
        keys.forward = true;
        for (let step = 0; step < 50; step++) {
            await act(async () => {
                await renderer!.advanceFrames(1, DT);
            });
            const p = actor.body.translation();
            assert.ok(p.y > 0.55 && p.y < 1.6, `Actor clipped ground or popped vertically while walking: y=${p.y}`);
        }
        keys.forward = false;
        const walkEnd = actor.body.translation();
        const walkedDist = Math.hypot(walkEnd.x - walkStart.x, walkEnd.z - walkStart.z);
        assert.ok(walkedDist > 0.6, `Expected character to walk >0.6 m on foot, moved ${walkedDist.toFixed(3)} m`);

        const vehBeforeBoard = veh.body.translation();
        const distToVeh = Math.hypot(vehBeforeBoard.x - walkEnd.x, vehBeforeBoard.z - walkEnd.z);
        assert.ok(distToVeh < 3.8, `Actor must reach enterRadius (<3.8 m), got ${distToVeh.toFixed(3)} m`);

        // 2. Press [F]/[E] interact to board the CAD pickup
        keys.interact = true;
        await act(async () => {
            await renderer!.advanceFrames(1, DT);
        });
        keys.interact = false;
        await act(async () => {
            await renderer!.advanceFrames(1, DT);
        });

        assert.equal(world.get(WorldSessionTrait)?.mode, "car", "Session mode must switch to 'car' on board");
        assert.equal(actor.body.isEnabled(), false, "Actor capsule collider must disable while boarded so car cannot hit it");

        const mounted = world.queryFirst(VehicleTrait)!.get(VehicleTrait)!;
        assert.equal(mounted.lights?.length, 2);
        assert.equal(mounted.lensMaterials?.length, 1, "the reverse lenses must stay independent");
        for (const spot of mounted.lights!) {
            assert.equal(spot.target.parent, spot);
            const beam = spot.target.position.clone().applyQuaternion(spot.quaternion).normalize();
            assert.ok(beam.z > 0.99 && beam.y < 0, "beam must point ahead and dip toward the road");
        }
        assert.equal(world.get(WorldSessionTrait)?.perspective, "fps");
        assert.ok(cam.polarAngle < Math.PI / 2, "camera aligned on boarding");
        const cockpitPitch = cam.polarAngle;
        keys.toggleLights = keys.toggleView = true;
        await act(async () => { await renderer!.advanceFrames(1, DT); });
        keys.toggleLights = keys.toggleView = false;
        await act(async () => { await renderer!.advanceFrames(1, DT); });
        assert.ok(cam.polarAngle < cockpitPitch, "chase view looks down more than the cockpit");
        assert.ok(mounted.lights!.every((lamp) => !lamp.visible));
        assert.ok(mounted.lensMaterials!.every((lens) => lens.emissiveIntensity === 0));
        keys.toggleLights = keys.toggleView = true;
        await act(async () => { await renderer!.advanceFrames(1, DT); });
        keys.toggleLights = keys.toggleView = false;
        assert.ok(mounted.lights!.every((lamp) => lamp.visible));
        assert.equal(cam.polarAngle, cockpitPitch);

        // 3. Drive forward for 90 ticks: verify forward acceleration AND 0.000 m post-step cockpit seat lag!
        keys.forward = true;
        for (let step = 0; step < 90; step++) {
            await act(async () => {
                await renderer!.advanceFrames(1, DT);
            });
        }
        keys.forward = false;

        const vehAfterDrive = veh.body.translation();
        const vehRotAfterDrive = veh.body.rotation();
        assert.ok(
            vehAfterDrive.z - vehBeforeBoard.z > 3.0,
            `Expected CAD pickup to drive >3.0 m forward along +Z, drove ${(vehAfterDrive.z - vehBeforeBoard.z).toFixed(3)} m`,
        );

        const vehEnt = world.queryFirst(VehicleTrait)!;
        const vehXf = vehEnt.get(TransformTrait)!;
        const xfLagM = Math.hypot(
            vehXf.x - vehAfterDrive.x,
            vehXf.y - vehAfterDrive.y,
            vehXf.z - vehAfterDrive.z,
        );
        assert.ok(xfLagM < 1e-6, `Post-step Vehicle TransformTrait lagged Rapier by ${xfLagM} m (expected 0.000 m)`);

        const vTrait = vehEnt.get(VehicleTrait)!;
        const expectedSeat = new THREE.Vector3(...vTrait.seatOffset)
            .applyQuaternion(new THREE.Quaternion(vehRotAfterDrive.x, vehRotAfterDrive.y, vehRotAfterDrive.z, vehRotAfterDrive.w))
            .add(new THREE.Vector3(vehAfterDrive.x, vehAfterDrive.y, vehAfterDrive.z));
        const seatedActor = world.queryFirst(ActorTrait)!;
        const seatedTransform = seatedActor.get(TransformTrait)!;
        const seatLagM = Math.hypot(
            seatedTransform.x - expectedSeat.x,
            seatedTransform.y - expectedSeat.y,
            seatedTransform.z - expectedSeat.z,
        );
        assert.ok(seatLagM < 1e-6, `Cockpit seat lagged post-step chassis by ${seatLagM} m (expected 0.000 m)`);

        // 4. Press [F]/[E] interact to exit vehicle and walk again
        keys.interact = true;
        await act(async () => {
            await renderer!.advanceFrames(1, DT);
        });
        keys.interact = false;
        await act(async () => {
            await renderer!.advanceFrames(5, DT);
        });

        assert.equal(world.get(WorldSessionTrait)?.mode, "foot", "Session mode must return to 'foot' on exit");
        assert.equal(actor.body.isEnabled(), true, "Actor capsule collider must re-enable on exit");
        const actorEnt = world.queryFirst(ActorTrait);
        assert.strictEqual(actorEnt, seatedActor, "expected ActorTrait entity on exit");
        assert.equal(actorEnt?.targetFor(PilotLink), undefined, "PilotLink must clear on exit");
        const exitPos = actor.body.translation();
        assert.ok(
            Math.hypot(exitPos.x - vehAfterDrive.x, exitPos.z - vehAfterDrive.z) > 0.8,
            "Actor must exit beside the vehicle without overlapping its center",
        );
    } finally {
        if (renderer) {
            await act(async () => {
                await renderer!.unmount();
            });
        }
        disposeKhrBundle(bundle, { disposeTemplate: true });
        world.destroy();
    }
});

test("discoverHumanoidBones + generateHumanoidLocomotionClips produce all 7 seamless Ecctrl clips for T-pose skeletons", () => {
    const root = new THREE.Group();
    const hips = new THREE.Bone();
    hips.name = "rig:Hips";
    hips.position.set(0, 0.95, 0);
    const spine = new THREE.Bone();
    spine.name = "rig:Spine";
    spine.position.set(0, 0.15, 0);
    const head = new THREE.Bone();
    head.name = "rig:Head";
    head.position.set(0, 0.45, 0);
    const lUpLeg = new THREE.Bone();
    lUpLeg.name = "LeftUpperLeg";
    lUpLeg.position.set(0.1, -0.05, 0);
    const lLoLeg = new THREE.Bone();
    lLoLeg.name = "LeftLowerLeg";
    lLoLeg.position.set(0, -0.42, 0);
    const rUpLeg = new THREE.Bone();
    rUpLeg.name = "RightUpperLeg";
    rUpLeg.position.set(-0.1, -0.05, 0);
    const rLoLeg = new THREE.Bone();
    rLoLeg.name = "RightLowerLeg";
    rLoLeg.position.set(0, -0.42, 0);
    const lUpArm = new THREE.Bone();
    lUpArm.name = "LeftUpperArm";
    lUpArm.position.set(0.18, 0.35, 0);
    const lLoArm = new THREE.Bone();
    lLoArm.name = "LeftLowerArm";
    lLoArm.position.set(0.26, 0, 0);
    const rUpArm = new THREE.Bone();
    rUpArm.name = "RightUpperArm";
    rUpArm.position.set(-0.18, 0.35, 0);
    const rLoArm = new THREE.Bone();
    rLoArm.name = "RightLowerArm";
    rLoArm.position.set(-0.26, 0, 0);

    root.add(hips);
    hips.add(spine, lUpLeg, rUpLeg);
    spine.add(head, lUpArm, rUpArm);
    lUpLeg.add(lLoLeg);
    rUpLeg.add(rLoLeg);
    lUpArm.add(lLoArm);
    rUpArm.add(rLoArm);
    root.updateMatrixWorld(true);

    const discovered = discoverHumanoidBones(root);
    assert.ok(discovered);
    const clips = generateHumanoidLocomotionClips(discovered);
    assert.equal(clips.length, 7);
    assert.deepEqual(
        clips.map((c) => c.name),
        ["Idle_Loop", "Walk_Loop", "Jog_Fwd_Loop", "Jump_Start", "Jump_Loop", "Jump_Fall", "Jump_Land"],
    );
    for (const clip of clips.slice(0, 3)) {
        for (const track of clip.tracks) {
            const n = track.values.length;
            assert.ok(n >= 8);
            for (let k = 0; k < 4; k++) {
                assert.ok(
                    Math.abs(track.values[k]! - track.values[n - 4 + k]!) < 1e-5,
                    `${clip.name}/${track.name}: loop start/end mismatch`,
                );
            }
        }
    }
});

test("steering across the yaw wrap keeps free look and reboarding realigns the driver", () => {
    const world = createWorld(WorldSessionTrait);
    const car = world.spawn(VehicleTrait, TransformTrait);
    const actor = world.spawn(ActorTrait, TransformTrait, PilotLink(car));
    const camera = new THREE.PerspectiveCamera();
    const cam = createMockCameraControls(camera);
    const vehicleCamera = { vehicle: null, heading: 0, cockpit: true };
    const tick = (yaw: number) => {
        car.set(TransformTrait, { qy: Math.sin(yaw / 2), qw: Math.cos(yaw / 2) });
        syncPostStepRigPose({
            world, rapierWorld: null, actorHandle: null, camera, vehicleCamera,
            cam: cam as unknown as EcctrlCameraControlsHandle,
            delta: DT, footEyeOffsetY: 0, smoothedCamUp: new THREE.Vector3(0, 1, 0),
        });
    };
    try {
        for (const perspective of ["fps", "tps"] as const) {
            world.set(WorldSessionTrait, { perspective });
            tick(-0.01);
            cam.rotate(0.4, 0.05);
            const before = cam.azimuthAngle, pitch = cam.polarAngle;
            tick(0.01);
            assert.ok(Math.abs(cam.azimuthAngle - before - 0.02) < 1e-6);
            assert.equal(cam.polarAngle, pitch);
            actor.remove(PilotLink(car));
            tick(0.5);
            assert.equal(vehicleCamera.vehicle, null);
            actor.add(PilotLink(car));
            tick(0.5);
            assert.ok(Math.abs(cam.azimuthAngle - (0.5 - Math.PI)) < 1e-6);
        }
    } finally {
        world.destroy();
    }
});
