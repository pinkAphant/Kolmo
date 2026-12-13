import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { createActions, getStore, unpackEntity, type Entity, type World } from "koota";
import type { MovementInput } from "@pinkaphant/ecctrl";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import {
    closedTargetForLimits,
    isJointOpen,
    isLiveRapierBody,
    openTargetForLimits,
    type KhrAssetBundle,
} from "@khr3/core";
import type { KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    PilotedTag,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    commitActorSession,
    commitWorldSession,
    ensureWorldSession,
    findActorById,
    kolmoWorld,
    type KolmoControlMode,
    type KolmoPerspectiveMode,
    type VehicleTraitData,
} from "./traits.ts";

export function createEmptyVehicleCmd(brake = false): VehicleInput {
    return {
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake,
        throttle: undefined,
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
}

export function createEmptyFootCmd(): MovementInput {
    return {
        forward: false,
        backward: false,
        leftward: false,
        rightward: false,
        run: false,
        jump: false,
        joystick: { x: 0, y: 0 },
    };
}

const _invRootMat = new THREE.Matrix4();
const _socketTmpVec = new THREE.Vector3();
const _resetEuler = new THREE.Euler();

/**
 * Extracts authored `seat` / `exit` sockets and flight capability from a `@khr3/core` `KhrAssetBundle`.
 */
export function resolveVehicleSockets(bundle: KhrAssetBundle): {
    seatOffset: [number, number, number];
    exitOffset: [number, number, number];
    isFlight: boolean;
} {
    bundle.scene.updateMatrixWorld(true);
    _invRootMat.copy(bundle.scene.matrixWorld).invert();
    let seatOffset: [number, number, number] | null = null;
    let exitOffset: [number, number, number] | null = null;

    if (bundle.sockets) {
        const sockSeat =
            bundle.sockets.driverSeat ??
            bundle.sockets.driver_seat ??
            bundle.sockets.pilot_seat ??
            bundle.sockets.IK_Hips_Driver ??
            bundle.sockets.driver_butt ??
            bundle.sockets.butt ??
            bundle.sockets.seat;
        if (sockSeat) {
            seatOffset = [sockSeat[0], sockSeat[1], sockSeat[2]];
        }
        const sockExit = bundle.sockets.driverExit ?? bundle.sockets.exit_left ?? bundle.sockets.exit;
        if (sockExit) {
            exitOffset = [sockExit[0], sockExit[1], sockExit[2]];
        }
    }

    bundle.scene.traverse((node) => {
        const low = node.name.toLowerCase();
        if (
            !seatOffset &&
            (low === "seat" ||
                low === "socket_seat" ||
                low === "socket_driverseat" ||
                low === "driver_seat" ||
                low === "ik_hips_driver" ||
                low === "seat_cushion")
        ) {
            node.getWorldPosition(_socketTmpVec).applyMatrix4(_invRootMat);
            seatOffset = [_socketTmpVec.x, _socketTmpVec.y, _socketTmpVec.z];
        } else if (!exitOffset && (low === "exit" || low === "socket_exit" || low === "driver_exit")) {
            node.getWorldPosition(_socketTmpVec).applyMatrix4(_invRootMat);
            exitOffset = [_socketTmpVec.x, _socketTmpVec.y, _socketTmpVec.z];
        } else if (!exitOffset && low === "door_fl") {
            node.getWorldPosition(_socketTmpVec).applyMatrix4(_invRootMat);
            const side = _socketTmpVec.x >= 0 ? 1 : -1;
            exitOffset = [_socketTmpVec.x + side * 0.95, Math.max(0.55, _socketTmpVec.y + 0.25), _socketTmpVec.z];
        }
    });

    const isFlight =
        bundle.wheels.length === 0 &&
        Boolean(
            bundle.flightTune?.controlMode === "FLIGHT" ||
                bundle.flightTune?.controlMode === "6DOF" ||
                bundle.droneTune ||
                bundle.propellers.length > 0,
        );
    const com = bundle.centerOfMass ?? [0, 0, 0];
    const rawSeat = seatOffset ?? [0, 0.55, 0];
    const rawExit = exitOffset ?? [-1.55, 0.65, 0];
    return {
        seatOffset: [rawSeat[0] - com[0], rawSeat[1] - com[1], rawSeat[2] - com[2]],
        exitOffset: [rawExit[0] - com[0], rawExit[1] - com[1], rawExit[2] - com[2]],
        isFlight,
    };
}

export interface PilotLiveTelemetry {
    mode: KolmoControlMode;
    vehicleLabel: string;
    speedKmh: number;
    rpm: number;
    gear: number;
    throttle: number;
    slip: number;
    position: [number, number, number];
    quaternion: [number, number, number, number];
    linearVelocity: [number, number, number];
}

/**
 * Zero-allocation (when `out` is supplied) imperative reader for Koota SoA `TransformTrait`, `VelocityTrait`, and `VehicleTelemetryTrait`.
 */
export function readPilotTelemetry(
    world: World = kolmoWorld,
    out?: PilotLiveTelemetry,
    actor?: Entity | string | null,
): PilotLiveTelemetry {
    const target: PilotLiveTelemetry = out ?? {
        mode: "foot",
        vehicleLabel: "",
        speedKmh: 0,
        rpm: 0,
        gear: 1,
        throttle: 0,
        slip: 0,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
    };

    const actorEnt =
        typeof actor === "string"
            ? findActorById(world, actor)
            : actor ?? world.queryFirst(ActorTrait);
    const pilotedEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
    if (pilotedEnt && pilotedEnt.isAlive() && pilotedEnt.has(VehicleTrait)) {
        const v = pilotedEnt.get(VehicleTrait);
        target.mode = v?.isFlight ? "flight" : "car";
        target.vehicleLabel = v ? v.label || v.id : "";
        const { entityId: id } = unpackEntity(pilotedEnt);
        if (pilotedEnt.has(TransformTrait)) {
            const xf = getStore(world, TransformTrait);
            target.position[0] = xf.x[id] ?? 0;
            target.position[1] = xf.y[id] ?? 0;
            target.position[2] = xf.z[id] ?? 0;
            target.quaternion[0] = xf.qx[id] ?? 0;
            target.quaternion[1] = xf.qy[id] ?? 0;
            target.quaternion[2] = xf.qz[id] ?? 0;
            target.quaternion[3] = xf.qw[id] ?? 1;
        }
        if (pilotedEnt.has(VelocityTrait)) {
            const vel = getStore(world, VelocityTrait);
            target.speedKmh = vel.speedKmh[id] ?? 0;
            target.linearVelocity[0] = vel.vx[id] ?? 0;
            target.linearVelocity[1] = vel.vy[id] ?? 0;
            target.linearVelocity[2] = vel.vz[id] ?? 0;
        } else {
            target.speedKmh = 0;
            target.linearVelocity[0] = 0;
            target.linearVelocity[1] = 0;
            target.linearVelocity[2] = 0;
        }
        if (pilotedEnt.has(VehicleTelemetryTrait)) {
            const tel = getStore(world, VehicleTelemetryTrait);
            target.rpm = tel.rpm[id] ?? 0;
            target.gear = (tel.gear[id] ?? 0) + 1;
            target.throttle = tel.throttle[id] ?? 0;
            target.slip = tel.slip[id] ?? 0;
        } else {
            target.rpm = 0;
            target.gear = 1;
            target.throttle = 0;
            target.slip = 0;
        }
        return target;
    }

    target.mode = "foot";
    target.vehicleLabel = "";
    target.rpm = 0;
    target.gear = 1;
    target.throttle = 0;
    target.slip = 0;
    if (actorEnt && actorEnt.isAlive()) {
        const { entityId: id } = unpackEntity(actorEnt);
        if (actorEnt.has(TransformTrait)) {
            const xf = getStore(world, TransformTrait);
            target.position[0] = xf.x[id] ?? 0;
            target.position[1] = xf.y[id] ?? 0;
            target.position[2] = xf.z[id] ?? 0;
            target.quaternion[0] = xf.qx[id] ?? 0;
            target.quaternion[1] = xf.qy[id] ?? 0;
            target.quaternion[2] = xf.qz[id] ?? 0;
            target.quaternion[3] = xf.qw[id] ?? 1;
        }
        if (actorEnt.has(VelocityTrait)) {
            const vel = getStore(world, VelocityTrait);
            target.speedKmh = vel.speedKmh[id] ?? 0;
            target.linearVelocity[0] = vel.vx[id] ?? 0;
            target.linearVelocity[1] = vel.vy[id] ?? 0;
            target.linearVelocity[2] = vel.vz[id] ?? 0;
        } else {
            target.speedKmh = 0;
            target.linearVelocity[0] = 0;
            target.linearVelocity[1] = 0;
            target.linearVelocity[2] = 0;
        }
    } else {
        target.speedKmh = 0;
        target.position[0] = 0;
        target.position[1] = 0;
        target.position[2] = 0;
        target.quaternion[0] = 0;
        target.quaternion[1] = 0;
        target.quaternion[2] = 0;
        target.quaternion[3] = 1;
        target.linearVelocity[0] = 0;
        target.linearVelocity[1] = 0;
        target.linearVelocity[2] = 0;
    }
    return target;
}

/** Returns the actor entity whose `PilotLink` targets `vehicleEntity`, if any. */
export function pilotOf(world: World, vehicleEntity: Entity): Entity | undefined {
    for (const a of world.query(ActorTrait)) {
        if (a.targetFor(PilotLink) === vehicleEntity) return a;
    }
    return undefined;
}

const _exitWorld = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _upAxis = new THREE.Vector3();
const _backAxis = new THREE.Vector3();
const _rightAxis = new THREE.Vector3();
const _rotMat = new THREE.Matrix4();
const _zeroVec = { x: 0, y: 0, z: 0 };

const DRIVER_DOOR_CANDIDATES = ["door_fl", "door_driver", "door_l"] as const;

export function resolveDriverDoorTargets(
    jointsHandle: KhrVehicleJointsHandle | null | undefined,
    explicitName?: string,
): { readonly nodeName: string; readonly openTarget: number; readonly closedTarget: number } | null {
    if (!jointsHandle || !jointsHandle.hasJoints) return null;

    let matchedName: string | null = null;
    if (explicitName) {
        const rt = jointsHandle.getJointRuntime(explicitName);
        if (rt && !rt.detached) matchedName = rt.nodeName;
    }
    if (!matchedName) {
        for (const cand of DRIVER_DOOR_CANDIDATES) {
            const rt = jointsHandle.getJointRuntime(cand);
            if (rt && !rt.detached) {
                matchedName = rt.nodeName;
                break;
            }
        }
    }
    if (!matchedName) {
        for (const jn of jointsHandle.jointNames) {
            const rt = jointsHandle.getJointRuntime(jn);
            if (!rt || rt.detached) continue;
            if (rt.role === "door" || /^door/i.test(jn)) {
                matchedName = rt.nodeName;
                break;
            }
        }
    }
    if (!matchedName) return null;

    const rt = jointsHandle.getJointRuntime(matchedName);
    if (!rt || rt.detached) return null;
    const lim = rt.limits;
    const closedTarget = lim ? closedTargetForLimits(lim) : 0;
    const openTarget = lim ? openTargetForLimits(lim) : 1.05;
    return { nodeName: matchedName, openTarget, closedTarget };
}

export function pulseDriverDoorOpen(vData: VehicleTraitData, autoCloseSec = 0.65): boolean {
    const resolved = resolveDriverDoorTargets(vData.jointsHandle, vData.activeDoorJointName);
    if (!resolved || !vData.jointsHandle) return false;
    vData.jointsHandle.setJointTarget(resolved.nodeName, resolved.openTarget);
    const rt = vData.jointsHandle.getJointRuntime(resolved.nodeName);
    if (rt?.childBody && rt.childBody.isSleeping()) rt.childBody.wakeUp();
    vData.activeDoorJointName = resolved.nodeName;
    vData.doorAutoCloseSec = autoCloseSec;
    return true;
}

export function latchDriverDoorClosed(vData: VehicleTraitData): boolean {
    const resolved = resolveDriverDoorTargets(vData.jointsHandle, vData.activeDoorJointName);
    if (!resolved || !vData.jointsHandle) return false;
    vData.jointsHandle.setJointTarget(resolved.nodeName, resolved.closedTarget);
    const rt = vData.jointsHandle.getJointRuntime(resolved.nodeName);
    if (rt?.childBody && rt.childBody.isSleeping()) rt.childBody.wakeUp();
    vData.doorAutoCloseSec = 0;
    return true;
}

export const kolmoActions = createActions((world: World) => ({
    boardVehicle: (
        rapierWorld: Pick<RAPIER.World, "getRigidBody"> | null | undefined,
        actorEntity: Entity,
        vehicleEntity: Entity,
    ): boolean => {
        if (!actorEntity.isAlive() || !vehicleEntity.isAlive()) return false;
        if (!actorEntity.has(ActorTrait) || !vehicleEntity.has(VehicleTrait)) return false;
        const vData = vehicleEntity.get(VehicleTrait);
        if (!vData?.handle) return false;

        if (vehicleEntity.has(PilotedTag) && pilotOf(world, vehicleEntity) !== actorEntity) return false;
        const prev = actorEntity.targetFor(PilotLink);
        if (prev && prev !== vehicleEntity && prev.isAlive()) {
            const prevHandle = prev.get(VehicleTrait)?.handle;
            prevHandle?.resetMovement?.();
            prevHandle?.setMovement(createEmptyVehicleCmd(true));
            actorEntity.remove(PilotLink(prev));
            if (prev.has(PilotedTag)) prev.remove(PilotedTag);
        }

        const aData = actorEntity.get(ActorTrait);
        if (aData?.handle) {
            aData.handle.resetMovement?.();
            aData.handle.setMovement(createEmptyFootCmd());
            const actorBody =
                rapierWorld && isLiveRapierBody(rapierWorld, aData.handle.body) ? aData.handle.body : null;
            if (actorBody && actorBody.isEnabled()) {
                actorBody.setLinvel(_zeroVec, true);
                actorBody.setAngvel(_zeroVec, true);
                actorBody.setEnabled(false);
            }
        }

        actorEntity.add(PilotLink(vehicleEntity));
        if (!vehicleEntity.has(PilotedTag)) vehicleEntity.add(PilotedTag);

        const chassisBody =
            rapierWorld && vData.handle.body && isLiveRapierBody(rapierWorld, vData.handle.body)
                ? vData.handle.body
                : null;
        if (chassisBody && chassisBody.isSleeping()) chassisBody.wakeUp();
        pulseDriverDoorOpen(vData);

        commitActorSession(world, actorEntity, {
            mode: vData.isFlight ? "flight" : "car",
            nearVehicleId: "",
            nearVehicleLabel: "",
            pilotedVehicleId: vData.id,
            pilotedVehicleLabel: vData.label || vData.id,
        });
        return true;
    },

    exitVehicle: (
        rapierWorld: Pick<RAPIER.World, "getRigidBody"> | null | undefined,
        actorEntity: Entity,
    ): boolean => {
        if (!actorEntity.isAlive() || !actorEntity.has(ActorTrait)) return false;
        const targetVeh = actorEntity.targetFor(PilotLink);
        if (!targetVeh || !targetVeh.isAlive() || !targetVeh.has(VehicleTrait)) return false;

        const vData = targetVeh.get(VehicleTrait);
        const aData = actorEntity.get(ActorTrait);

        if (vData?.handle) {
            pulseDriverDoorOpen(vData);
            vData.handle.resetMovement?.();
            vData.handle.setMovement(createEmptyVehicleCmd(true));
            if (aData?.handle && rapierWorld) {
                aData.handle.resetMovement?.();
                const actorBody = isLiveRapierBody(rapierWorld, aData.handle.body) ? aData.handle.body : null;
                const chassisBody = isLiveRapierBody(rapierWorld, vData.handle.body) ? vData.handle.body : null;
                if (actorBody) {
                    if (chassisBody) {
                        const vt = chassisBody.translation();
                        const vr = chassisBody.rotation();
                        const vl = chassisBody.linvel();
                        _vehQuat.set(vr.x, vr.y, vr.z, vr.w).normalize();
                        _exitWorld
                            .set(vData.exitOffset[0], vData.exitOffset[1], vData.exitOffset[2])
                            .applyQuaternion(_vehQuat)
                            .add(vt);
                        if (vData.handle.upAxis.lengthSq() > 0.5) _upAxis.copy(vData.handle.upAxis).normalize();
                        else _upAxis.set(0, 1, 0);
                        const relHeight =
                            (_exitWorld.x - vt.x) * _upAxis.x +
                            (_exitWorld.y - vt.y) * _upAxis.y +
                            (_exitWorld.z - vt.z) * _upAxis.z;
                        if (relHeight < 0.65) _exitWorld.addScaledVector(_upAxis, 0.65 - relHeight);
                        if (!actorBody.isEnabled()) actorBody.setEnabled(true);
                        actorBody.setTranslation({ x: _exitWorld.x, y: _exitWorld.y, z: _exitWorld.z }, true);
                        _backAxis.set(0, 0, 1).applyQuaternion(_vehQuat);
                        const exitYaw = Math.atan2(_backAxis.x, _backAxis.z);
                        const halfYaw = exitYaw * 0.5;
                        const qy = Math.sin(halfYaw);
                        const qw = Math.cos(halfYaw);
                        actorBody.setRotation({ x: 0, y: qy, z: 0, w: qw }, true);
                        const vUp = vl.x * _upAxis.x + vl.y * _upAxis.y + vl.z * _upAxis.z;
                        const k = 0.35 - 0.5;
                        actorBody.setLinvel(
                            {
                                x: vl.x * 0.5 + _upAxis.x * vUp * k,
                                y: vl.y * 0.5 + _upAxis.y * vUp * k,
                                z: vl.z * 0.5 + _upAxis.z * vUp * k,
                            },
                            true,
                        );
                        actorBody.setAngvel(_zeroVec, true);
                        actorBody.wakeUp();
                    } else if (!actorBody.isEnabled()) {
                        actorBody.setEnabled(true);
                        actorBody.wakeUp();
                    }
                }
            }
        }

        actorEntity.remove(PilotLink(targetVeh));
        if (targetVeh.has(PilotedTag)) targetVeh.remove(PilotedTag);

        commitActorSession(world, actorEntity, {
            mode: "foot",
            pilotedVehicleId: "",
            pilotedVehicleLabel: "",
        });
        return true;
    },

    flipVehicleUpright: (
        rapierWorld: Pick<RAPIER.World, "getRigidBody"> | null | undefined,
        vehicleEntity: Entity,
        liftM = 1.15,
    ): boolean => {
        if (!rapierWorld || !vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTrait)) return false;
        const vData = vehicleEntity.get(VehicleTrait);
        const rawBody = vData?.handle?.body ?? null;
        if (!rawBody || !isLiveRapierBody(rapierWorld, rawBody)) return false;

        const t = rawBody.translation();
        const r = rawBody.rotation();
        _vehQuat.set(r.x, r.y, r.z, r.w).normalize();

        if (vData?.handle && vData.handle.upAxis.lengthSq() > 0.5) _upAxis.copy(vData.handle.upAxis).normalize();
        else _upAxis.set(0, 1, 0);

        _backAxis.set(0, 0, 1).applyQuaternion(_vehQuat);
        _backAxis.addScaledVector(_upAxis, -_backAxis.dot(_upAxis));
        if (_backAxis.lengthSq() < 1e-6) {
            _rightAxis.set(1, 0, 0).applyQuaternion(_vehQuat);
            _rightAxis.addScaledVector(_upAxis, -_rightAxis.dot(_upAxis));
            if (_rightAxis.lengthSq() < 1e-6) _rightAxis.set(1, 0, 0);
            else _rightAxis.normalize();
            _backAxis.crossVectors(_rightAxis, _upAxis).normalize();
        } else {
            _backAxis.normalize();
            _rightAxis.crossVectors(_upAxis, _backAxis).normalize();
        }
        _rotMat.makeBasis(_rightAxis, _upAxis, _backAxis);
        _vehQuat.setFromRotationMatrix(_rotMat);

        const nextPos = {
            x: t.x + _upAxis.x * liftM,
            y: t.y + _upAxis.y * liftM,
            z: t.z + _upAxis.z * liftM,
        };
        const nextRot = { x: _vehQuat.x, y: _vehQuat.y, z: _vehQuat.z, w: _vehQuat.w };
        rawBody.setTranslation(nextPos, true);
        rawBody.setRotation(nextRot, true);
        rawBody.setLinvel(_zeroVec, true);
        rawBody.setAngvel(_zeroVec, true);
        rawBody.wakeUp();
        vData?.jointsHandle?.syncBodiesToParent();
        return true;
    },

    /**
     * Imperatively teleports and zeroes velocities on a vehicle rigid body (and syncs jointed doors/hoods)
     * so time-trial quick-restarts never require React remounting (`key={runId}`).
     */
    resetVehicle: (
        rapierWorld: Pick<RAPIER.World, "getRigidBody"> | null | undefined,
        vehicleEntity: Entity,
        pose: {
            readonly position: readonly [number, number, number];
            readonly quaternion?: readonly [number, number, number, number];
            readonly rotation?: readonly [number, number, number];
        },
    ): boolean => {
        if (!rapierWorld || !vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTrait)) return false;
        const vData = vehicleEntity.get(VehicleTrait);
        const rawBody = vData?.handle?.body ?? null;
        if (!rawBody || !isLiveRapierBody(rapierWorld, rawBody)) return false;

        if (pose.quaternion) {
            _vehQuat.set(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]).normalize();
        } else if (pose.rotation) {
            _resetEuler.set(pose.rotation[0], pose.rotation[1], pose.rotation[2]);
            _vehQuat.setFromEuler(_resetEuler);
        } else {
            _vehQuat.set(0, 0, 0, 1);
        }

        const nextPos = { x: pose.position[0], y: pose.position[1], z: pose.position[2] };
        const nextRot = { x: _vehQuat.x, y: _vehQuat.y, z: _vehQuat.z, w: _vehQuat.w };
        rawBody.setTranslation(nextPos, true);
        rawBody.setRotation(nextRot, true);
        rawBody.setLinvel(_zeroVec, true);
        rawBody.setAngvel(_zeroVec, true);
        rawBody.wakeUp();
        vData?.handle?.resetMovement?.();
        vData?.jointsHandle?.syncBodiesToParent();
        return true;
    },

    setPerspective: (perspective: KolmoPerspectiveMode, actorEntity?: Entity | null): void => {
        if (actorEntity && actorEntity.isAlive()) {
            commitActorSession(world, actorEntity, { perspective });
            return;
        }
        commitWorldSession(world, { perspective });
    },

    togglePerspective: (actorEntity?: Entity | null): KolmoPerspectiveMode => {
        if (actorEntity && actorEntity.isAlive()) {
            const cur = actorEntity.get(ActorSessionTrait)?.perspective ?? world.get(WorldSessionTrait)?.perspective ?? "fps";
            const next: KolmoPerspectiveMode = cur === "fps" ? "tps" : "fps";
            commitActorSession(world, actorEntity, { perspective: next });
            return next;
        }
        ensureWorldSession(world);
        const cur = world.get(WorldSessionTrait)?.perspective ?? "fps";
        const next: KolmoPerspectiveMode = cur === "fps" ? "tps" : "fps";
        commitWorldSession(world, { perspective: next });
        return next;
    },

    setVehicleHeadlights: (vehicleEntity: Entity, on: boolean): boolean => {
        if (!vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTrait)) return false;
        const cur = vehicleEntity.get(VehicleTrait);
        if (!cur) return false;
        if (cur.lights) {
            for (let i = 0; i < cur.lights.length; i++) {
                cur.lights[i]!.visible = on;
            }
        }
        vehicleEntity.set(VehicleTrait, { ...cur, headlightsOn: on });
        return on;
    },

    toggleVehicleHeadlights: (vehicleEntity: Entity): boolean => {
        if (!vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTrait)) return false;
        const cur = vehicleEntity.get(VehicleTrait);
        const next = !(cur?.headlightsOn ?? true);
        if (cur?.lights) {
            for (let i = 0; i < cur.lights.length; i++) {
                cur.lights[i]!.visible = next;
            }
        }
        if (cur) vehicleEntity.set(VehicleTrait, { ...cur, headlightsOn: next });
        return next;
    },

    toggleAssemblyJoints: (assemblyEntity: Entity): boolean => {
        if (!assemblyEntity.isAlive() || !assemblyEntity.has(AssemblyTrait)) return false;
        const asm = assemblyEntity.get(AssemblyTrait);
        const handle = asm?.handle;
        if (!handle || handle.jointNames.length === 0) return false;
        let actuated = false;
        for (let i = 0; i < handle.jointNames.length; i++) {
            const name = handle.jointNames[i]!;
            const rt = handle.getJointRuntime(name);
            if (!rt || rt.detached) continue;
            const limits = rt.limits;
            if (!limits) continue;
            const currentlyOpen = isJointOpen(rt);
            const target = currentlyOpen ? closedTargetForLimits(limits) : openTargetForLimits(limits);
            handle.setJointTarget(name, target);
            actuated = true;
        }
        return actuated;
    },

    setVehicleDoorOpen: (vehicleEntity: Entity, open: boolean, doorName?: string): boolean => {
        if (!vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTrait)) return false;
        const vData = vehicleEntity.get(VehicleTrait);
        if (!vData) return false;
        const resolved = resolveDriverDoorTargets(vData.jointsHandle, doorName ?? vData.activeDoorJointName);
        if (!resolved || !vData.jointsHandle) return false;
        vData.activeDoorJointName = resolved.nodeName;
        vData.doorAutoCloseSec = 0;
        vData.jointsHandle.setJointTarget(resolved.nodeName, open ? resolved.openTarget : resolved.closedTarget);
        const rt = vData.jointsHandle.getJointRuntime(resolved.nodeName);
        if (rt?.childBody && rt.childBody.isSleeping()) rt.childBody.wakeUp();
        return true;
    },
}));
