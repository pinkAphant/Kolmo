import * as THREE from "three";
import { getStore, unpackEntity, type Entity, type World } from "koota";
import type RAPIER from "@dimforge/rapier3d-compat";
import {
    KhrValidationError,
    closedTargetForLimits,
    isJointOpen,
    isLiveRapierBody,
    openTargetForLimits,
    type JointRuntime,
    type KhrAssetBundle,
} from "@khr3/core";
import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PersistentPartTrait,
    PilotLink,
    PilotedTag,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    commitActorSession,
    findActorById,
    persistentPartQuery,
    type KolmoControlMode,
    type KolmoPerspectiveMode,
    type PersistentPartTraitData,
    type PilotLiveTelemetry,
    type VehicleTraitData,
} from "./traits.ts";

const SEAT_SOCKET_KEYS = ["Socket_DriverSeat", "driverSeat", "Hips_Driver", "IK_Hips_Driver"] as const;
const EXIT_SOCKET_KEYS = ["Socket_DriverExit", "driverExit"] as const;

const _zeroVec = { x: 0, y: 0, z: 0 };
const _exitLocal = new THREE.Vector3();
const _exitWorld = new THREE.Vector3();
const _vehPos = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _flipFwd = new THREE.Vector3();
const _flipQuat = new THREE.Quaternion();
const _resetEuler = new THREE.Euler();
const _upAxis = new THREE.Vector3(0, 1, 0);

export interface VehicleResetPose {
    readonly position: readonly [number, number, number];
    readonly rotation?: readonly [number, number, number];
    readonly quaternion?: readonly [number, number, number, number];
}

function readTypedSocket(
    bundle: KhrAssetBundle,
    keys: readonly string[],
): readonly [number, number, number] | null {
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const pose = bundle.socketPoses?.[key];
        if (pose) return pose.position;
        const pos = bundle.sockets?.[key];
        if (pos) return pos;
    }
    return null;
}

export interface ResolvedVehicleSockets {
    readonly seatOffset: [number, number, number];
    readonly exitOffset: [number, number, number];
    readonly isFlight: boolean;
}

/**
 * Strict KHR socket resolver: reads typed `Socket_DriverSeat` / `driverSeat` and
 * `Socket_DriverExit` / `driverExit` directly from `bundle.socketPoses` / `bundle.sockets`,
 * returning CoM-relative offsets. Throws `KhrValidationError` if either socket is absent.
 */
export function resolveVehicleSockets(bundle: KhrAssetBundle): ResolvedVehicleSockets {
    const seat = readTypedSocket(bundle, SEAT_SOCKET_KEYS);
    if (!seat) {
        throw new KhrValidationError(
            "Vehicle bundle is missing required driver seat socket (expected Socket_DriverSeat or driverSeat in bundle.socketPoses / bundle.sockets).",
        );
    }
    const exit = readTypedSocket(bundle, EXIT_SOCKET_KEYS);
    if (!exit) {
        throw new KhrValidationError(
            "Vehicle bundle is missing required driver exit socket (expected Socket_DriverExit or driverExit in bundle.socketPoses / bundle.sockets).",
        );
    }
    const isFlight =
        bundle.wheels.length === 0 &&
        Boolean(bundle.flightTune || bundle.droneTune || bundle.propellers.length > 0);
    return {
        seatOffset: [seat[0], seat[1], seat[2]],
        exitOffset: [exit[0], exit[1], exit[2]],
        isFlight,
    };
}

export function resolveDriverDoorTargets(
    jointsHandle: KhrVehicleJointsHandle | null | undefined,
    explicitName?: string | null,
): JointRuntime[] {
    if (!jointsHandle || !jointsHandle.hasJoints) return [];
    if (explicitName) {
        const rt = jointsHandle.getJointRuntime(explicitName);
        if (rt && !rt.detached && rt.kind === "revolute") return [rt];
    }
    const names = jointsHandle.jointNames;
    for (let i = 0; i < names.length; i++) {
        const rt = jointsHandle.getJointRuntime(names[i]!);
        if (!rt || rt.detached || rt.kind !== "revolute") continue;
        if (rt.role === "door_fl" || rt.nodeName === "door_fl") return [rt];
    }
    for (let i = 0; i < names.length; i++) {
        const rt = jointsHandle.getJointRuntime(names[i]!);
        if (!rt || rt.detached || rt.kind !== "revolute") continue;
        if (rt.role?.startsWith("door")) return [rt];
    }
    return [];
}

function setVehicleDoorAutoCloseSec(
    world: World | null | undefined,
    vehicleEntity: Entity | null | undefined,
    seconds: number,
): void {
    if (!world || !vehicleEntity || !vehicleEntity.isAlive() || !vehicleEntity.has(VehicleTelemetryTrait)) return;
    const { entityId } = unpackEntity(vehicleEntity);
    const store = getStore(world, VehicleTelemetryTrait);
    store.doorAutoCloseSec[entityId] = seconds;
}

export function pulseDriverDoorOpen(
    vData: VehicleTraitData,
    world?: World | null,
    vehicleEntity?: Entity | null,
    autoCloseSec = 0.65,
): boolean {
    const targets = resolveDriverDoorTargets(vData.jointsHandle, vData.activeDoorJointName);
    if (targets.length === 0) return false;
    for (let i = 0; i < targets.length; i++) {
        const rt = targets[i]!;
        if (!rt.limits) continue;
        const target = openTargetForLimits(rt.limits);
        rt.applyTarget(target);
        vData.activeDoorJointName = rt.nodeName;
    }
    setVehicleDoorAutoCloseSec(world, vehicleEntity, Math.max(0, autoCloseSec));
    return true;
}

export function latchDriverDoorClosed(
    vData: VehicleTraitData,
    world?: World | null,
    vehicleEntity?: Entity | null,
): boolean {
    const targets = resolveDriverDoorTargets(vData.jointsHandle, vData.activeDoorJointName);
    if (targets.length === 0) {
        setVehicleDoorAutoCloseSec(world, vehicleEntity, 0);
        return false;
    }
    for (let i = 0; i < targets.length; i++) {
        const rt = targets[i]!;
        if (!rt.limits) continue;
        const target = closedTargetForLimits(rt.limits);
        rt.applyTarget(target);
    }
    setVehicleDoorAutoCloseSec(world, vehicleEntity, 0);
    return true;
}

export function pilotOf(world: World, vehicleEntity: Entity | null | undefined): Entity | undefined {
    if (!vehicleEntity || !vehicleEntity.isAlive()) return undefined;
    const actors = world.query(ActorTrait);
    for (let i = 0; i < actors.length; i++) {
        const actor = actors[i]!;
        if (actor.targetFor(PilotLink) === vehicleEntity) return actor;
    }
    return undefined;
}

function createTelemetryFallback(): PilotLiveTelemetry {
    return {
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
}

export function readPilotTelemetry(
    world: World,
    out?: PilotLiveTelemetry,
    actor?: Entity | string | null,
): PilotLiveTelemetry {
    const dst = out ?? createTelemetryFallback();
    const actorEnt =
        typeof actor === "string"
            ? findActorById(world, actor)
            : actor ?? world.queryFirst(ActorTrait);

    if (!actorEnt || !actorEnt.isAlive()) {
        dst.mode = "foot";
        dst.vehicleLabel = "";
        dst.speedKmh = 0;
        dst.rpm = 0;
        dst.gear = 1;
        dst.throttle = 0;
        dst.slip = 0;
        dst.position[0] = 0;
        dst.position[1] = 0;
        dst.position[2] = 0;
        dst.quaternion[0] = 0;
        dst.quaternion[1] = 0;
        dst.quaternion[2] = 0;
        dst.quaternion[3] = 1;
        dst.linearVelocity[0] = 0;
        dst.linearVelocity[1] = 0;
        dst.linearVelocity[2] = 0;
        return dst;
    }

    const vehEnt = actorEnt.targetFor(PilotLink);
    const xfStore = getStore(world, TransformTrait);
    const velStore = getStore(world, VelocityTrait);

    if (vehEnt && vehEnt.isAlive()) {
        const vData = vehEnt.get(VehicleTrait);
        const { entityId: vid } = unpackEntity(vehEnt);
        dst.mode = vData?.isFlight ? "flight" : "car";
        dst.vehicleLabel = vData?.label ?? "";
        dst.speedKmh = velStore.speedKmh[vid] ?? 0;
        dst.position[0] = xfStore.x[vid] ?? 0;
        dst.position[1] = xfStore.y[vid] ?? 0;
        dst.position[2] = xfStore.z[vid] ?? 0;
        dst.quaternion[0] = xfStore.qx[vid] ?? 0;
        dst.quaternion[1] = xfStore.qy[vid] ?? 0;
        dst.quaternion[2] = xfStore.qz[vid] ?? 0;
        dst.quaternion[3] = xfStore.qw[vid] ?? 1;
        dst.linearVelocity[0] = velStore.vx[vid] ?? 0;
        dst.linearVelocity[1] = velStore.vy[vid] ?? 0;
        dst.linearVelocity[2] = velStore.vz[vid] ?? 0;
        if (vehEnt.has(VehicleTelemetryTrait)) {
            const telStore = getStore(world, VehicleTelemetryTrait);
            dst.rpm = telStore.rpm[vid] ?? 0;
            dst.gear = Math.max(1, Math.round((telStore.gear[vid] ?? 0) + 1));
            dst.throttle = telStore.throttle[vid] ?? 0;
            dst.slip = telStore.slip[vid] ?? 0;
        } else {
            dst.rpm = 0;
            dst.gear = 1;
            dst.throttle = 0;
            dst.slip = 0;
        }
        return dst;
    }

    const { entityId: aid } = unpackEntity(actorEnt);
    dst.mode = "foot";
    dst.vehicleLabel = "";
    dst.speedKmh = velStore.speedKmh[aid] ?? 0;
    dst.rpm = 0;
    dst.gear = 1;
    dst.throttle = 0;
    dst.slip = 0;
    dst.position[0] = xfStore.x[aid] ?? 0;
    dst.position[1] = xfStore.y[aid] ?? 0;
    dst.position[2] = xfStore.z[aid] ?? 0;
    dst.quaternion[0] = xfStore.qx[aid] ?? 0;
    dst.quaternion[1] = xfStore.qy[aid] ?? 0;
    dst.quaternion[2] = xfStore.qz[aid] ?? 0;
    dst.quaternion[3] = xfStore.qw[aid] ?? 1;
    dst.linearVelocity[0] = velStore.vx[aid] ?? 0;
    dst.linearVelocity[1] = velStore.vy[aid] ?? 0;
    dst.linearVelocity[2] = velStore.vz[aid] ?? 0;
    return dst;
}

export interface KolmoActionsHandle {
    readonly boardVehicle: (
        rapierWorld: RAPIER.World | null | undefined,
        actorEnt?: Entity | null,
        vehicleEnt?: Entity | null,
    ) => boolean;
    readonly exitVehicle: (
        rapierWorld: RAPIER.World | null | undefined,
        actorEnt?: Entity | null,
    ) => boolean;
    readonly flipVehicleUpright: (
        rapierWorld: RAPIER.World | null | undefined,
        vehicleEnt?: Entity | null,
    ) => boolean;
    readonly resetVehicle: (
        rapierWorld: RAPIER.World | null | undefined,
        vehicleEnt: Entity | null | undefined,
        poseOrPos?: VehicleResetPose | readonly [number, number, number],
        quatArg?: readonly [number, number, number, number],
    ) => boolean;
    readonly setPerspective: (perspective: KolmoPerspectiveMode, actorEnt?: Entity | null) => void;
    readonly togglePerspective: (actorEnt?: Entity | null) => KolmoPerspectiveMode;
    readonly setVehicleHeadlights: (vehicleEnt: Entity | null | undefined, on: boolean) => boolean;
    readonly toggleVehicleHeadlights: (vehicleEnt?: Entity | null) => boolean;
    readonly toggleAssemblyJoints: (asmEnt: Entity | null | undefined) => boolean;
    readonly setVehicleDoorOpen: (vehicleEnt: Entity | null | undefined, open: boolean) => boolean;
}

const actionsByWorld = new WeakMap<World, KolmoActionsHandle>();

export function kolmoActions(world: World): KolmoActionsHandle {
    const cached = actionsByWorld.get(world);
    if (cached) return cached;
    const resolveActor = (actorEnt?: Entity | null): Entity | undefined => {
        if (actorEnt && actorEnt.isAlive()) return actorEnt;
        return world.queryFirst(ActorTrait);
    };

    const setVehicleHeadlights = (vehicleEnt: Entity | null | undefined, on: boolean): boolean => {
        if (!vehicleEnt || !vehicleEnt.isAlive()) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        if (!vData) return false;
        vData.headlightsOn = on;
        const lights = vData.lights;
        if (lights) {
            for (let i = 0; i < lights.length; i++) {
                lights[i]!.visible = on;
            }
        }
        const lensMaterials = vData.lensMaterials;
        if (lensMaterials) {
            for (let i = 0; i < lensMaterials.length; i++) {
                const mat = lensMaterials[i]!;
                const onIntensity =
                    typeof mat.userData?.__kolmoBaseEmissiveIntensity === "number"
                        ? mat.userData.__kolmoBaseEmissiveIntensity
                        : 1.6;
                mat.emissiveIntensity = on ? onIntensity : 0;
            }
        }
        return true;
    };

    const toggleVehicleHeadlights = (vehicleEnt?: Entity | null): boolean => {
        const target =
            vehicleEnt && vehicleEnt.isAlive()
                ? vehicleEnt
                : resolveActor()?.targetFor(PilotLink);
        if (!target || !target.isAlive()) return false;
        const vData = target.get(VehicleTrait);
        if (!vData) return false;
        return setVehicleHeadlights(target, !(vData.headlightsOn ?? true));
    };

    const boardVehicle = (
        rapierWorld: RAPIER.World | null | undefined,
        actorEnt?: Entity | null,
        vehicleEnt?: Entity | null,
    ): boolean => {
        const actor = resolveActor(actorEnt);
        if (!actor || !vehicleEnt || !vehicleEnt.isAlive()) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        if (!vData) return false;

        const existingPilot = pilotOf(world, vehicleEnt);
        if (existingPilot && existingPilot !== actor) return false;

        const prevVeh = actor.targetFor(PilotLink);
        if (prevVeh === vehicleEnt) return true;

        if (prevVeh && prevVeh.isAlive()) {
            const prevData = prevVeh.get(VehicleTrait);
            prevData?.handle?.resetMovement?.();
            prevData?.handle?.setMovement({ brake: true });
            actor.remove(PilotLink(prevVeh));
            if (prevVeh.has(PilotedTag)) prevVeh.remove(PilotedTag);
        }

        const actorHandle = actor.get(ActorTrait)?.handle;
        actorHandle?.resetMovement?.();
        if (actorHandle?.body && rapierWorld && isLiveRapierBody(rapierWorld, actorHandle.body)) {
            actorHandle.body.setLinvel(_zeroVec, false);
            actorHandle.body.setAngvel(_zeroVec, false);
            actorHandle.body.setEnabled(false);
        }

        actor.add(PilotLink(vehicleEnt));
        if (!vehicleEnt.has(PilotedTag)) vehicleEnt.add(PilotedTag);

        vData.handle?.resetMovement?.();
        if (vData.handle?.body && rapierWorld && isLiveRapierBody(rapierWorld, vData.handle.body)) {
            vData.handle.body.wakeUp();
        }
        pulseDriverDoorOpen(vData, world, vehicleEnt);

        const nextMode: KolmoControlMode = vData.isFlight ? "flight" : "car";
        commitActorSession(world, actor, {
            mode: nextMode,
            pilotedVehicleId: vData.id,
            pilotedVehicleLabel: vData.label,
            nearVehicleId: null,
            nearVehicleLabel: null,
        });
        return true;
    };

    const exitVehicle = (
        rapierWorld: RAPIER.World | null | undefined,
        actorEnt?: Entity | null,
    ): boolean => {
        const actor = resolveActor(actorEnt);
        if (!actor) return false;
        const vehEnt = actor.targetFor(PilotLink);
        if (!vehEnt || !vehEnt.isAlive()) {
            const session = actor.get(ActorSessionTrait);
            const actorHandle = actor.get(ActorTrait)?.handle;
            const body = actorHandle?.body;
            const liveBody = Boolean(body && rapierWorld && isLiveRapierBody(rapierWorld, body));
            const bodyDisabled = liveBody && !body!.isEnabled();
            const isOrphaned =
                bodyDisabled ||
                (session != null && (session.mode !== "foot" || session.pilotedVehicleId !== null));
            if (!isOrphaned) return false;
            if (liveBody && body) {
                body.setEnabled(true);
                body.setLinvel(_zeroVec, false);
                body.setAngvel(_zeroVec, false);
                body.wakeUp();
                actorHandle?.resetMovement?.();
            }
            commitActorSession(world, actor, {
                mode: "foot",
                pilotedVehicleId: null,
                pilotedVehicleLabel: null,
            });
            return true;
        }
        const vData = vehEnt.get(VehicleTrait);

        vData?.handle?.resetMovement?.();
        vData?.handle?.setMovement({ brake: true });

        actor.remove(PilotLink(vehEnt));
        if (vehEnt.has(PilotedTag)) vehEnt.remove(PilotedTag);

        const actorHandle = actor.get(ActorTrait)?.handle;
        if (vData && actorHandle?.body && rapierWorld && isLiveRapierBody(rapierWorld, actorHandle.body)) {
            const vBody = vData.handle?.body;
            if (vBody && isLiveRapierBody(rapierWorld, vBody)) {
                const vt = vBody.translation();
                const vr = vBody.rotation();
                _vehQuat.set(vr.x, vr.y, vr.z, vr.w);
                _exitLocal.set(vData.exitOffset[0], vData.exitOffset[1], vData.exitOffset[2]);
                _vehPos.set(vt.x, vt.y, vt.z);
                _exitWorld.copy(_exitLocal).applyQuaternion(_vehQuat).add(_vehPos);
            } else {
                const { entityId: vid } = unpackEntity(vehEnt);
                const xf = getStore(world, TransformTrait);
                _vehQuat.set(xf.qx[vid] ?? 0, xf.qy[vid] ?? 0, xf.qz[vid] ?? 0, xf.qw[vid] ?? 1);
                _exitLocal.set(vData.exitOffset[0], vData.exitOffset[1], vData.exitOffset[2]);
                _vehPos.set(xf.x[vid] ?? 0, xf.y[vid] ?? 0, xf.z[vid] ?? 0);
                _exitWorld.copy(_exitLocal).applyQuaternion(_vehQuat).add(_vehPos);
            }
            actorHandle.body.setEnabled(true);
            actorHandle.body.setTranslation({ x: _exitWorld.x, y: _exitWorld.y, z: _exitWorld.z }, true);
            actorHandle.body.setLinvel(_zeroVec, false);
            actorHandle.body.setAngvel(_zeroVec, false);
            actorHandle.body.wakeUp();
            actorHandle.resetMovement?.();
        }

        if (vData) {
            pulseDriverDoorOpen(vData, world, vehEnt);
        }

        commitActorSession(world, actor, {
            mode: "foot",
            pilotedVehicleId: null,
            pilotedVehicleLabel: null,
        });
        return true;
    };

    const flipVehicleUpright = (
        rapierWorld: RAPIER.World | null | undefined,
        vehicleEnt?: Entity | null,
    ): boolean => {
        const target =
            vehicleEnt && vehicleEnt.isAlive()
                ? vehicleEnt
                : resolveActor()?.targetFor(PilotLink);
        if (!target || !target.isAlive()) return false;
        const body = target.get(VehicleTrait)?.handle?.body;
        if (!body || !rapierWorld || !isLiveRapierBody(rapierWorld, body)) return false;
        const t = body.translation();
        const r = body.rotation();
        _vehQuat.set(r.x, r.y, r.z, r.w);
        _flipFwd.set(0, 0, 1).applyQuaternion(_vehQuat);
        _flipFwd.y = 0;
        if (_flipFwd.lengthSq() < 1e-6) _flipFwd.set(0, 0, 1);
        else _flipFwd.normalize();
        const yaw = Math.atan2(_flipFwd.x, _flipFwd.z);
        _flipQuat.setFromAxisAngle(_upAxis, yaw);
        body.setTranslation({ x: t.x, y: t.y + 0.8, z: t.z }, true);
        body.setRotation({ x: _flipQuat.x, y: _flipQuat.y, z: _flipQuat.z, w: _flipQuat.w }, true);
        body.setLinvel(_zeroVec, false);
        body.setAngvel(_zeroVec, false);
        body.wakeUp();
        return true;
    };

    const resetVehicle = (
        rapierWorld: RAPIER.World | null | undefined,
        vehicleEnt: Entity | null | undefined,
        poseOrPos: VehicleResetPose | readonly [number, number, number] = [0, 1.5, 0],
        quatArg?: readonly [number, number, number, number],
    ): boolean => {
        if (!vehicleEnt || !vehicleEnt.isAlive()) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        vData?.handle?.resetMovement?.();
        const body = vData?.handle?.body;
        if (!body || !rapierWorld || !isLiveRapierBody(rapierWorld, body)) return false;

        let pos: readonly [number, number, number];
        let qx = 0;
        let qy = 0;
        let qz = 0;
        let qw = 1;

        if ("position" in poseOrPos) {
            pos = poseOrPos.position;
            if (poseOrPos.quaternion) {
                [qx, qy, qz, qw] = poseOrPos.quaternion;
            } else if (poseOrPos.rotation) {
                _resetEuler.set(poseOrPos.rotation[0], poseOrPos.rotation[1], poseOrPos.rotation[2], "XYZ");
                _flipQuat.setFromEuler(_resetEuler);
                qx = _flipQuat.x;
                qy = _flipQuat.y;
                qz = _flipQuat.z;
                qw = _flipQuat.w;
            }
        } else {
            pos = poseOrPos;
            if (quatArg) {
                [qx, qy, qz, qw] = quatArg;
            }
        }

        body.setTranslation({ x: pos[0], y: pos[1], z: pos[2] }, true);
        body.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
        body.setLinvel(_zeroVec, false);
        body.setAngvel(_zeroVec, false);
        body.wakeUp();
        return true;
    };

    const setPerspective = (perspective: KolmoPerspectiveMode, actorEnt?: Entity | null): void => {
        const actor = resolveActor(actorEnt);
        commitActorSession(world, actor, { perspective });
    };

    const togglePerspective = (actorEnt?: Entity | null): KolmoPerspectiveMode => {
        const actor = resolveActor(actorEnt);
        const cur =
            (actor?.isAlive() ? actor.get(ActorSessionTrait)?.perspective : undefined) ??
            world.get(WorldSessionTrait)?.perspective ??
            "fps";
        const next: KolmoPerspectiveMode = cur === "fps" ? "tps" : "fps";
        commitActorSession(world, actor, { perspective: next });
        return next;
    };

    const toggleAssemblyJoints = (asmEnt: Entity | null | undefined): boolean => {
        if (!asmEnt || !asmEnt.isAlive()) return false;
        const handle = asmEnt.get(AssemblyTrait)?.handle;
        if (!handle || handle.jointNames.length === 0) return false;
        let toggled = false;
        for (let i = 0; i < handle.jointNames.length; i++) {
            const name = handle.jointNames[i]!;
            const rt = handle.getJointRuntime(name);
            if (!rt || rt.detached || !rt.limits) continue;
            const open = isJointOpen(rt);
            const nextTarget = open ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits);
            handle.setJointTarget(name, nextTarget);
            toggled = true;
        }
        return toggled;
    };

    const setVehicleDoorOpen = (vehicleEnt: Entity | null | undefined, open: boolean): boolean => {
        if (!vehicleEnt || !vehicleEnt.isAlive()) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        if (!vData) return false;
        return open
            ? pulseDriverDoorOpen(vData, world, vehicleEnt, 0)
            : latchDriverDoorClosed(vData, world, vehicleEnt);
    };

    const handle: KolmoActionsHandle = {
        boardVehicle,
        exitVehicle,
        flipVehicleUpright,
        resetVehicle,
        setPerspective,
        togglePerspective,
        setVehicleHeadlights,
        toggleVehicleHeadlights,
        toggleAssemblyJoints,
        setVehicleDoorOpen,
    };
    actionsByWorld.set(world, handle);
    return handle;
}

export interface PersistentPartRecord {
    readonly partId: string;
    readonly donorVehicleId: string;
    readonly socketName: string;
    readonly damageRevision: number;
    readonly ownerId: string;
    readonly glbKey: string;
    readonly damageWords: readonly [number, number, number, number, number];
}

const DEFAULT_PART_DAMAGE_WORDS: readonly [number, number, number, number, number] = [
    0,
    0,
    0x5a,
    0,
    (15 << 12) | (15 << 8),
];

function cloneDamageWords(
    words?: readonly [number, number, number, number, number],
): [number, number, number, number, number] {
    const src = words ?? DEFAULT_PART_DAMAGE_WORDS;
    return [src[0] >>> 0, src[1] >>> 0, src[2] >>> 0, src[3] >>> 0, src[4] >>> 0];
}

export function findPersistentPartById(world: World, partId: string): Entity | undefined {
    const parts = world.query(persistentPartQuery);
    for (let i = 0; i < parts.length; i++) {
        const ent = parts[i]!;
        if (ent.get(PersistentPartTrait)?.partId === partId) return ent;
    }
    return undefined;
}

/**
 * Registers or updates a physical donor part in the Koota ECS world with stable identity,
 * owner, socket binding, GLB key, and 20-byte dyadic damage words.
 */
export function registerPersistentPart(
    world: World,
    spec: Omit<PersistentPartTraitData, "damageRevision"> & { readonly damageRevision?: number },
): Entity {
    const cleanPartId = typeof spec.partId === "string" ? spec.partId.trim() : "";
    if (!cleanPartId) {
        throw new RangeError("registerPersistentPart: partId must be a non-empty string");
    }
    const existing = findPersistentPartById(world, cleanPartId);
    const data: PersistentPartTraitData = {
        partId: cleanPartId,
        donorVehicleId: spec.donorVehicleId,
        socketName: spec.socketName,
        damageRevision: Math.max(0, Math.trunc(spec.damageRevision ?? 0)),
        ownerId: spec.ownerId ?? "",
        glbKey: spec.glbKey ?? "",
        damageWords: cloneDamageWords(spec.damageWords),
    };
    if (existing && existing.isAlive()) {
        existing.set(PersistentPartTrait, data);
        return existing;
    }
    return world.spawn(PersistentPartTrait(data));
}

/**
 * Removes and destroys a tracked persistent part entity by `partId`.
 * Returns `true` when an entity was found and destroyed, `false` otherwise.
 */
export function removePersistentPart(world: World, partId: string): boolean {
    const cleanPartId = typeof partId === "string" ? partId.trim() : "";
    if (!cleanPartId) return false;
    const ent = findPersistentPartById(world, cleanPartId);
    if (!ent || !ent.isAlive()) return false;
    ent.destroy();
    return true;
}

/**
 * Transfers a tracked donor part onto a new parent entity and socket while preserving its
 * `partId`, `ownerId`, `glbKey`, and 20-byte `damageWords`, advancing `damageRevision` by 1.
 */
export function transferPersistentPart(
    world: World,
    partId: string,
    targetEntityId: string,
    targetSocketName: string,
): PersistentPartRecord | null {
    const ent = findPersistentPartById(world, partId);
    if (!ent || !ent.isAlive()) return null;
    const prev = ent.get(PersistentPartTrait);
    if (!prev) return null;
    const next: PersistentPartTraitData = {
        partId: prev.partId,
        donorVehicleId: targetEntityId,
        socketName: targetSocketName,
        damageRevision: prev.damageRevision + 1,
        ownerId: prev.ownerId ?? "",
        glbKey: prev.glbKey ?? "",
        damageWords: cloneDamageWords(prev.damageWords),
    };
    ent.set(PersistentPartTrait, next);
    return {
        partId: next.partId,
        donorVehicleId: next.donorVehicleId,
        socketName: next.socketName,
        damageRevision: next.damageRevision,
        ownerId: next.ownerId ?? "",
        glbKey: next.glbKey ?? "",
        damageWords: cloneDamageWords(next.damageWords),
    };
}

/**
 * Stamps updated 20-byte dyadic damage words onto a tracked persistent part and advances its revision.
 */
export function recordPersistentPartDamage(
    world: World,
    partId: string,
    damageWords: readonly [number, number, number, number, number],
): PersistentPartRecord | null {
    const ent = findPersistentPartById(world, partId);
    if (!ent || !ent.isAlive()) return null;
    const prev = ent.get(PersistentPartTrait);
    if (!prev) return null;
    const next: PersistentPartTraitData = {
        ...prev,
        damageRevision: prev.damageRevision + 1,
        damageWords: cloneDamageWords(damageWords),
    };
    ent.set(PersistentPartTrait, next);
    return {
        partId: next.partId,
        donorVehicleId: next.donorVehicleId,
        socketName: next.socketName,
        damageRevision: next.damageRevision,
        ownerId: next.ownerId ?? "",
        glbKey: next.glbKey ?? "",
        damageWords: cloneDamageWords(next.damageWords),
    };
}

/**
 * Serializes all tracked `PersistentPartTrait` entities in deterministic `partId` order
 * for Durable Object SQLite or JSON snapshot storage.
 */
export function serializePersistentParts(world: World): PersistentPartRecord[] {
    const out: PersistentPartRecord[] = [];
    const parts = world.query(persistentPartQuery);
    for (let i = 0; i < parts.length; i++) {
        const data = parts[i]!.get(PersistentPartTrait);
        if (!data || !data.partId) continue;
        out.push({
            partId: data.partId,
            donorVehicleId: data.donorVehicleId,
            socketName: data.socketName,
            damageRevision: data.damageRevision,
            ownerId: data.ownerId ?? "",
            glbKey: data.glbKey ?? "",
            damageWords: cloneDamageWords(data.damageWords),
        });
    }
    out.sort((a, b) => a.partId.localeCompare(b.partId));
    return out;
}

/**
 * Restores persisted donor-part records idempotently into a Koota world.
 */
export function restorePersistentParts(
    world: World,
    records: readonly PersistentPartRecord[],
): Entity[] {
    const entities: Entity[] = [];
    for (let i = 0; i < records.length; i++) {
        const rec = records[i]!;
        entities.push(
            registerPersistentPart(world, {
                partId: rec.partId,
                donorVehicleId: rec.donorVehicleId,
                socketName: rec.socketName,
                damageRevision: rec.damageRevision,
                ownerId: rec.ownerId,
                glbKey: rec.glbKey,
                damageWords: cloneDamageWords(rec.damageWords),
            }),
        );
    }
    return entities;
}
