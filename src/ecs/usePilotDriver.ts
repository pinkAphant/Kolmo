import { useRef, type RefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { getStore, unpackEntity, type Entity, type World } from "koota";
import { isLiveRapierBody } from "@khr3/core";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import type { MovementInput } from "@pinkaphant/ecctrl";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { kolmoActions, latchDriverDoorClosed } from "./actions.ts";
import { useActorEntity, type EntityRefHandle } from "./entities.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    actorSimQuery,
    assemblySimQuery,
    commitActorSession,
    vehicleSimQuery,
    type KolmoDriverKeys,
} from "./traits.ts";

const _seatLocal = new THREE.Vector3();
const _seatWorld = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _targetPos = new THREE.Vector3();
const _camUp = new THREE.Vector3(0, 1, 0);
const _camFwd = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUpOrtho = new THREE.Vector3();
const _camRotMat = new THREE.Matrix4();
const _camQuat = new THREE.Quaternion();
const _worldUp = new THREE.Vector3(0, 1, 0);

const _footInput: MovementInput = {
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    run: false,
    jump: false,
    joystick: { x: 0, y: 0 },
};

const _carInput: VehicleInput = {
    forward: false,
    backward: false,
    steerLeft: false,
    steerRight: false,
    brake: false,
    boost: false,
    joystickL: { x: 0, y: 0 },
    joystickR: { x: 0, y: 0 },
};

const _flightInput: VehicleInput = {
    throttleUp: false,
    throttleDown: false,
    yawLeft: false,
    yawRight: false,
    pitchForward: false,
    pitchBackward: false,
    rollLeft: false,
    rollRight: false,
    boost: false,
    joystickL: { x: 0, y: 0 },
    joystickR: { x: 0, y: 0 },
};

/**
 * Copies live post-step Rapier body poses, velocities, and vehicle telemetry directly into
 * flat Koota SoA stores with zero heap allocations.
 */
export function syncPostStepWorldKinematics(
    world: World,
    rapierWorld: RAPIER.World | null | undefined,
    actorHandle?: EcctrlHandle | null,
): void {
    if (!rapierWorld) return;

    const actors = world.query(actorSimQuery);
    if (actors.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        for (let i = 0; i < actors.length; i++) {
            const ent = actors[i]!;
            const handle = ent.get(ActorTrait)?.handle ?? (i === 0 ? actorHandle : null);
            const body = handle?.body;
            if (!body || !isLiveRapierBody(rapierWorld, body) || !body.isEnabled()) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;
        }
    }

    const vehicles = world.query(vehicleSimQuery);
    if (vehicles.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        for (let i = 0; i < vehicles.length; i++) {
            const ent = vehicles[i]!;
            const handle = ent.get(VehicleTrait)?.handle;
            const body = handle?.body;
            if (!body || !isLiveRapierBody(rapierWorld, body)) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;

            if (ent.has(VehicleTelemetryTrait)) {
                const telStore = getStore(world, VehicleTelemetryTrait);
                telStore.rpm[entityId] = Number.isFinite(handle.engineRPM) ? handle.engineRPM : 0;
                telStore.gear[entityId] = Number.isFinite(handle.gearIndex) ? handle.gearIndex : 0;
                const inp = handle.input;
                const thr =
                    typeof inp?.throttle === "number"
                        ? Math.abs(inp.throttle)
                        : inp?.forward || inp?.throttleUp
                          ? 1
                          : Math.abs(inp?.joystickL?.y ?? 0);
                telStore.throttle[entityId] = Math.min(1, Math.max(0, thr));
                let maxSlip = 0;
                if (handle.wheelsInfo) {
                    for (const wRef of handle.wheelsInfo.values()) {
                        const slip = wRef.current?.slipStrength ?? 0;
                        if (slip > maxSlip) maxSlip = slip;
                    }
                }
                telStore.slip[entityId] = maxSlip;
            }
        }
    }

    const assemblies = world.query(assemblySimQuery);
    if (assemblies.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        for (let i = 0; i < assemblies.length; i++) {
            const ent = assemblies[i]!;
            const data = ent.get(AssemblyTrait);
            if (!data || data.fixed || !data.handle) continue;
            const body = data.handle.getBody(data.rootBodyName);
            if (!body || !isLiveRapierBody(rapierWorld, body)) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;
        }
    }
}

export interface PostStepRigPoseOptions {
    readonly world: World;
    readonly rapierWorld: RAPIER.World | null | undefined;
    readonly actorHandle: EcctrlHandle | null | undefined;
    readonly cam: EcctrlCameraControlsHandle | null | undefined;
    readonly camera: THREE.Camera;
    readonly delta: number;
    readonly paused?: boolean;
    readonly footEyeOffsetY: number;
    readonly smoothedCamUp: THREE.Vector3;
    readonly cockpitState: { veh: Entity | null; prevAzimuth: number };
}

function hardAttachFpsCamera(
    camera: THREE.Camera,
    targetPos: THREE.Vector3,
): void {
    camera.position.copy(targetPos);
    camera.updateMatrixWorld(true);
}

/**
 * Post-step camera & seated actor pose synchronization (runs immediately after `rapier.step(dt)`
 * and `syncPostStepWorldKinematics` inside `Game.tsx`'s tail pipeline for zero 1-frame lag).
 */
export function syncPostStepRigPose({
    world,
    rapierWorld,
    actorHandle,
    cam,
    camera,
    delta,
    paused = false,
    footEyeOffsetY,
    smoothedCamUp,
    cockpitState,
}: PostStepRigPoseOptions): void {
    if (rapierWorld) {
        syncPostStepWorldKinematics(world, rapierWorld, actorHandle);
    }

    const actorEnt = world.queryFirst(ActorTrait);
    const session =
        (actorEnt?.isAlive() ? actorEnt.get(ActorSessionTrait) : undefined) ??
        world.get(WorldSessionTrait);
    const perspective = session?.perspective ?? "fps";

    const vehEnt = actorEnt?.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
    let hasTarget = false;

    if (vehEnt && vehEnt.isAlive()) {
        const xfStore = getStore(world, TransformTrait);
        const vData = vehEnt.get(VehicleTrait);
        const { entityId: vid } = unpackEntity(vehEnt);
        const vx = xfStore.x[vid] ?? 0;
        const vy = xfStore.y[vid] ?? 0;
        const vz = xfStore.z[vid] ?? 0;
        _vehQuat.set(xfStore.qx[vid] ?? 0, xfStore.qy[vid] ?? 0, xfStore.qz[vid] ?? 0, xfStore.qw[vid] ?? 1);

        const seat = vData?.seatOffset ?? [0, 0, 0];
        _seatLocal.set(seat[0], seat[1], seat[2]);
        _seatWorld.copy(_seatLocal).applyQuaternion(_vehQuat);
        _seatWorld.x += vx;
        _seatWorld.y += vy;
        _seatWorld.z += vz;

        if (actorEnt && actorEnt.isAlive()) {
            const { entityId: aid } = unpackEntity(actorEnt);
            xfStore.x[aid] = _seatWorld.x;
            xfStore.y[aid] = _seatWorld.y;
            xfStore.z[aid] = _seatWorld.z;
            xfStore.qx[aid] = _vehQuat.x;
            xfStore.qy[aid] = _vehQuat.y;
            xfStore.qz[aid] = _vehQuat.z;
            xfStore.qw[aid] = _vehQuat.w;
        }

        _targetPos.copy(_seatWorld);
        if (perspective === "fps") {
            _targetPos.y += 0.62;
        } else {
            _targetPos.set(vx, vy + 0.9, vz);
        }

        const up = vData?.handle?.upAxis ?? _worldUp;
        _camUp.copy(up).normalize();
        hasTarget = true;

        if (cockpitState.veh !== vehEnt) {
            cockpitState.veh = vehEnt;
            cockpitState.prevAzimuth = cam?.azimuthAngle ?? 0;
        }
    } else {
        cockpitState.veh = null;
        const resolvedActorHandle = actorHandle ?? (actorEnt?.isAlive() ? actorEnt.get(ActorTrait)?.handle : null);
        const aBody = resolvedActorHandle?.body;
        if (aBody && rapierWorld && isLiveRapierBody(rapierWorld, aBody)) {
            const t = aBody.translation();
            _targetPos.set(t.x, t.y + footEyeOffsetY, t.z);
            hasTarget = true;
        } else if (resolvedActorHandle?.currPos) {
            _targetPos.set(
                resolvedActorHandle.currPos.x,
                resolvedActorHandle.currPos.y + footEyeOffsetY,
                resolvedActorHandle.currPos.z,
            );
            hasTarget = true;
        } else if (actorEnt && actorEnt.isAlive() && actorEnt.has(TransformTrait)) {
            const xfStore = getStore(world, TransformTrait);
            const { entityId: aid } = unpackEntity(actorEnt);
            _targetPos.set(xfStore.x[aid] ?? 0, (xfStore.y[aid] ?? 0) + footEyeOffsetY, xfStore.z[aid] ?? 0);
            hasTarget = true;
        }
        if (hasTarget) {
            const up = resolvedActorHandle?.upAxis ?? _worldUp;
            _camUp.copy(up).normalize();
        }
    }

    if (!cam || !hasTarget) return;

    const blend = 1 - Math.exp(-Math.max(delta, 0) * 10);
    smoothedCamUp.lerp(_camUp, blend).normalize();
    if (typeof cam.setUp === "function") {
        cam.setUp(smoothedCamUp);
    }

    cam.moveTo(_targetPos.x, _targetPos.y, _targetPos.z, false);

    const camExt = cam as EcctrlCameraControlsHandle & { stepPostPhysics?: (d: number) => boolean };
    if (!paused) {
        if (typeof camExt.stepPostPhysics === "function") {
            camExt.stepPostPhysics(delta);
        } else if (typeof cam.update === "function") {
            cam.update(delta);
        }
    }

    if (perspective === "fps") {
        hardAttachFpsCamera(camera, _targetPos);
    }
}

export interface UsePilotDriverOptions {
    readonly id?: string;
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
    readonly camCtrlRef?: RefObject<EcctrlCameraControlsHandle | null>;
    readonly getKeys: () => KolmoDriverKeys;
    readonly footEyeOffsetY?: number;
}

export function usePilotDriver({
    id = "actor",
    ecctrlRef,
    camCtrlRef,
    getKeys,
    footEyeOffsetY = 0.62,
}: UsePilotDriverOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const actorEnt = useActorEntity({ id, ecctrlRef });

    const prevEdgesRef = useRef({
        interact: false,
        flip: false,
        toggleView: false,
        toggleLights: false,
    });
    const smoothedUpRef = useRef(new THREE.Vector3(0, 1, 0));
    const cockpitStateRef = useRef<{ veh: Entity | null; prevAzimuth: number }>({
        veh: null,
        prevAzimuth: 0,
    });

    useFrame((state, rawDt) => {
        const dt = Math.min(Math.max(rawDt, 0), 0.1);
        const actor = actorEnt.current;
        if (!actor || !actor.isAlive()) return;

        const actions = kolmoActions(world);
        const xfStore = getStore(world, TransformTrait);

        // 1. Auto-board defaultPiloted vehicle once on spawn + tick SoA door auto-close timers
        const vehicles = world.query(vehicleSimQuery);
        for (let i = 0; i < vehicles.length; i++) {
            const ve = vehicles[i]!;
            const vData = ve.get(VehicleTrait);
            if (!vData) continue;
            if (vData.defaultPiloted && !vData.autoBoarded && !actor.targetFor(PilotLink)) {
                vData.autoBoarded = true;
                actions.boardVehicle(rapierWorld, actor, ve);
            }
            if (ve.has(VehicleTelemetryTrait)) {
                const telStore = getStore(world, VehicleTelemetryTrait);
                const { entityId: vid } = unpackEntity(ve);
                const rem = telStore.doorAutoCloseSec[vid] ?? 0;
                if (rem > 0) {
                    const nextRem = rem - dt;
                    if (nextRem <= 0) {
                        latchDriverDoorClosed(vData, world, ve);
                    } else {
                        telStore.doorAutoCloseSec[vid] = nextRem;
                    }
                }
            }
        }

        // 2. Read keyboard + touch buttons/joysticks
        const keys = getKeys();
        const btnState = useButtonStore.getState().buttons;
        const joyState = useJoystickStore.getState();
        const interactDown = keys.interact || Boolean(btnState.interact);
        const flipDown = keys.flip || Boolean(btnState.flip);
        const viewDown = keys.toggleView || Boolean(btnState.view);
        const lightsDown = keys.toggleLights || Boolean(btnState.lights);

        const prev = prevEdgesRef.current;
        const interactEdge = interactDown && !prev.interact;
        const flipEdge = flipDown && !prev.flip;
        const viewEdge = viewDown && !prev.toggleView;
        const lightsEdge = lightsDown && !prev.toggleLights;
        prev.interact = interactDown;
        prev.flip = flipDown;
        prev.toggleView = viewDown;
        prev.toggleLights = lightsDown;

        if (viewEdge) actions.togglePerspective(actor);
        if (lightsEdge) actions.toggleVehicleHeadlights();

        const pilotedVeh = actor.targetFor(PilotLink);

        if (pilotedVeh && pilotedVeh.isAlive()) {
            if (flipEdge) actions.flipVehicleUpright(rapierWorld, pilotedVeh);
            if (interactEdge) {
                actions.exitVehicle(rapierWorld, actor);
                return;
            }
            const vData = pilotedVeh.get(VehicleTrait);
            const vHandle = vData?.handle;
            if (vHandle) {
                const joy = joyState.joysticks.default ?? joyState.joysticks.left;
                const jx = joy?.x ?? 0;
                const jy = joy?.y ?? 0;
                if (vData.isFlight) {
                    _flightInput.throttleUp = keys.jump || keys.forward;
                    _flightInput.throttleDown = keys.descend || keys.backward;
                    _flightInput.yawLeft = keys.yawLeft || keys.leftward;
                    _flightInput.yawRight = keys.yawRight || keys.rightward;
                    _flightInput.pitchForward = keys.forward;
                    _flightInput.pitchBackward = keys.backward;
                    _flightInput.rollLeft = keys.leftward;
                    _flightInput.rollRight = keys.rightward;
                    _flightInput.boost = keys.run || Boolean(btnState.boost);
                    _flightInput.joystickL!.x = jx;
                    _flightInput.joystickL!.y = jy;
                    _flightInput.joystickR!.x = 0;
                    _flightInput.joystickR!.y = 0;
                    vHandle.setMovement(_flightInput);
                } else {
                    _carInput.forward = keys.forward;
                    _carInput.backward = keys.backward;
                    _carInput.steerLeft = keys.leftward;
                    _carInput.steerRight = keys.rightward;
                    _carInput.brake = keys.brake || keys.jump || Boolean(btnState.brake);
                    _carInput.boost = keys.run || Boolean(btnState.boost);
                    _carInput.joystickL!.x = jx;
                    _carInput.joystickL!.y = jy;
                    _carInput.joystickR!.x = 0;
                    _carInput.joystickR!.y = 0;
                    vHandle.setMovement(_carInput);
                }
            }
        } else {
            // Foot mode: scan nearest vehicle & nearest jointed assembly
            const { entityId: aid } = unpackEntity(actor);
            const ax = xfStore.x[aid] ?? 0;
            const ay = xfStore.y[aid] ?? 0;
            const az = xfStore.z[aid] ?? 0;

            let bestVeh: Entity | null = null;
            let bestVehDistSq = Number.POSITIVE_INFINITY;
            for (let i = 0; i < vehicles.length; i++) {
                const ve = vehicles[i]!;
                const vData = ve.get(VehicleTrait);
                if (!vData) continue;
                const { entityId: vid } = unpackEntity(ve);
                const dx = (xfStore.x[vid] ?? 0) - ax;
                const dy = (xfStore.y[vid] ?? 0) - ay;
                const dz = (xfStore.z[vid] ?? 0) - az;
                const dSq = dx * dx + dy * dy + dz * dz;
                const maxSq = vData.enterRadius * vData.enterRadius;
                if (dSq <= maxSq && dSq < bestVehDistSq) {
                    bestVehDistSq = dSq;
                    bestVeh = ve;
                }
            }

            const bestVData = bestVeh?.get(VehicleTrait);
            commitActorSession(world, actor, {
                nearVehicleId: bestVData?.id ?? null,
                nearVehicleLabel: bestVData?.label ?? null,
            });

            if (interactEdge) {
                if (bestVeh) {
                    actions.boardVehicle(rapierWorld, actor, bestVeh);
                    return;
                }
                const assemblies = world.query(assemblySimQuery);
                let bestAsm: Entity | null = null;
                let bestAsmDistSq = 3.2 * 3.2;
                for (let i = 0; i < assemblies.length; i++) {
                    const ae = assemblies[i]!;
                    const aHandle = ae.get(AssemblyTrait)?.handle;
                    if (!aHandle || aHandle.jointNames.length === 0) continue;
                    const { entityId: asmid } = unpackEntity(ae);
                    const dx = (xfStore.x[asmid] ?? 0) - ax;
                    const dy = (xfStore.y[asmid] ?? 0) - ay;
                    const dz = (xfStore.z[asmid] ?? 0) - az;
                    const dSq = dx * dx + dy * dy + dz * dz;
                    if (dSq < bestAsmDistSq) {
                        bestAsmDistSq = dSq;
                        bestAsm = ae;
                    }
                }
                if (bestAsm) {
                    actions.toggleAssemblyJoints(bestAsm);
                }
            }

            const aHandle = ecctrlRef.current;
            if (aHandle) {
                const joy = joyState.joysticks.default ?? joyState.joysticks.left;
                _footInput.forward = keys.forward;
                _footInput.backward = keys.backward;
                _footInput.leftward = keys.leftward;
                _footInput.rightward = keys.rightward;
                _footInput.run = keys.run || Boolean(btnState.run);
                _footInput.jump = keys.jump || Boolean(btnState.jump);
                _footInput.joystick!.x = joy?.x ?? 0;
                _footInput.joystick!.y = joy?.y ?? 0;
                aHandle.setMovement(_footInput);
            }
        }

        // Standalone fallback when mounted outside Game.tsx's postStepCameraRig
        if (camCtrlRef?.current) {
            syncPostStepWorldKinematics(world, rapierWorld, ecctrlRef.current);
            syncPostStepRigPose({
                world,
                rapierWorld,
                actorHandle: ecctrlRef.current,
                cam: camCtrlRef.current,
                camera: state.camera,
                delta: dt,
                footEyeOffsetY,
                smoothedCamUp: smoothedUpRef.current,
                cockpitState: cockpitStateRef.current,
            });
        }
    }, -2);

    return actorEnt;
}
