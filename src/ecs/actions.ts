import * as THREE from "three";
import { type Entity, type World } from "koota";
import type RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { clearCommands, pilotInput, parkVehicle } from "./pilotInput.ts";
import { clearDoorTransition, doorTransition } from "./doorTransition.ts";
import type { KolmoVehicleHandle } from "../vehicleMount.tsx";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import { type KolmoAssetBundle } from "../cad/bundle.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    PersistentPartTrait,
    PilotLink,
    PilotedTag,
    VehicleTrait,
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

const SEAT_SOCKET_KEYS = ["Socket_Seat_Driver", "Socket_DriverSeat", "driverSeat", "Hips_Driver", "IK_Hips_Driver"] as const;
const EXIT_SOCKET_KEYS = ["Socket_DriverExit", "driverExit"] as const;

const _zeroVec = { x: 0, y: 0, z: 0 };
const _exitWorld = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _resetQuat = new THREE.Quaternion();
const _resetEuler = new THREE.Euler();
// Target initial roll rate in rad/s for a resting, roof-down road car.
const RECOVERY_ROLL_RATE = 14;

export interface VehicleResetPose {
    readonly position: readonly [number, number, number];
    readonly rotation?: readonly [number, number, number];
    readonly quaternion?: readonly [number, number, number, number];
}

function readTypedSocket(
    bundle: KolmoAssetBundle,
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

/** Offsets are relative to the chassis pivot, independent of Rapier mass properties. */
export function resolveVehicleSockets(bundle: KolmoAssetBundle): ResolvedVehicleSockets {
    const seat = readTypedSocket(bundle, SEAT_SOCKET_KEYS) ?? [0.37, -0.14, 0.2];
    const exit = readTypedSocket(bundle, EXIT_SOCKET_KEYS) ?? [1.8, 0.32, -0.65];
    // RT-08: Resolve flight/rotorcraft control mode from propulsion capabilities rather than zero wheel count,
    // and never route watercraft to flight/drone control.
    const isWatercraft = Boolean((bundle as { water?: unknown }).water || bundle.scene?.userData?.ecctrl?.water);
    const isFlight =
        !isWatercraft &&
        Boolean(
            bundle.flightTune ||
                (bundle as { heliTune?: unknown }).heliTune ||
                bundle.droneTune ||
                (bundle.wheels.length === 0 && bundle.propellers.length > 0),
        );
    return {
        seatOffset: [seat[0], seat[1], seat[2]],
        exitOffset: [exit[0], exit[1], exit[2]],
        isFlight,
    };
}

export function pilotOf(world: World, vehicleEntity: Entity | null | undefined): Entity | undefined {
    if (vehicleEntity == null || !world.has(vehicleEntity)) return undefined;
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

    if (!actorEnt || !world.has(actorEnt)) {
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

    const vehicle = actorEnt.targetFor(PilotLink)?.get(VehicleTrait);
    const handle = vehicle?.handle;
    const body = vehicle ? handle?.body : actorEnt.get(ActorTrait)?.handle?.body;
    dst.mode = actorEnt.get(ActorSessionTrait)?.mode ?? (vehicle ? (vehicle.isFlight ? "flight" : "car") : "foot");
    dst.vehicleLabel = vehicle?.label ?? "";
    dst.rpm = handle?.engineRPM ?? 0;
    dst.gear = (handle?.gearIndex ?? 0) + 1;
    dst.throttle = handle
        ? Math.max(
              -1,
              Math.min(
                  1,
                  Number(handle.input.forward ?? false) -
                      Number(handle.input.backward ?? false) +
                      (handle.input.joystickL?.y ?? 0),
              ),
          )
        : 0;
    dst.slip = 0;
    handle?.wheelsInfo.forEach((wheel) => {
        dst.slip = Math.max(dst.slip, wheel.current.slipStrength);
    });
    if (!body) {
        dst.speedKmh = 0;
        return dst;
    }
    const t = body.translation();
    const r = body.rotation();
    const v = body.linvel();
    dst.speedKmh = Math.hypot(v.x, v.z) * 3.6;
    dst.position[0] = t.x;
    dst.position[1] = t.y;
    dst.position[2] = t.z;
    dst.quaternion[0] = r.x;
    dst.quaternion[1] = r.y;
    dst.quaternion[2] = r.z;
    dst.quaternion[3] = r.w;
    dst.linearVelocity[0] = v.x;
    dst.linearVelocity[1] = v.y;
    dst.linearVelocity[2] = v.z;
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
    readonly setVehicleWindows: (vehicle: Entity | null | undefined, fraction: number, pane?: string) => number;
    readonly toggleVehicleHeadlights: (vehicleEnt?: Entity | null) => boolean;
}

const actionsByWorld = new WeakMap<World, KolmoActionsHandle>();

export function kolmoActions(world: World): KolmoActionsHandle {
    const cached = actionsByWorld.get(world);
    if (cached) return cached;
    const resolveActor = (actorEnt?: Entity | null): Entity | undefined => {
        if (actorEnt != null) return world.has(actorEnt) && actorEnt.has(ActorTrait) ? actorEnt : undefined;
        return world.queryFirst(ActorTrait);
    };

    const setVehicleHeadlights = (vehicleEnt: Entity | null | undefined, on: boolean): boolean => {
        if (vehicleEnt == null || !world.has(vehicleEnt)) return false;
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
        const target = vehicleEnt ?? resolveActor()?.targetFor(PilotLink);
        if (!target || !world.has(target)) return false;
        const vData = target.get(VehicleTrait);
        if (!vData) return false;
        return setVehicleHeadlights(target, !(vData.headlightsOn ?? true));
    };

    // Reset before unlinking. A destroyed target or detached ref may only be reachable
    // through the actor's last binding. Parking is a separate, intentional command.
    function releasePilot(actor: Entity, previous?: Entity) {
        const input = pilotInput(actor);
        const outgoing = previous?.get(VehicleTrait)?.handle;
        if (input.controller && input.controller !== outgoing) input.controller.resetMovement();
        else if (!input.controller && !previous) actor.get(ActorTrait)?.handle?.resetMovement();
        clearCommands(input);
        input.controller = null;
        if (previous) {
            parkVehicle(outgoing);
            actor.remove(PilotLink(previous));
            if (previous.has(PilotedTag)) previous.remove(PilotedTag);
        }
    }

    const boardVehicle = (
        rapierWorld: RAPIER.World | null | undefined,
        actorEnt?: Entity | null,
        vehicleEnt?: Entity | null,
    ): boolean => {
        const actor = resolveActor(actorEnt);
        if (!actor || vehicleEnt == null || !world.has(vehicleEnt)) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        if (!vData) return false;

        const existingPilot = pilotOf(world, vehicleEnt);
        if (existingPilot && existingPilot !== actor) return false;

        const prevVeh = actor.targetFor(PilotLink);
        const nextMode: KolmoControlMode = vData.isFlight ? "flight" : "car";
        if (prevVeh === vehicleEnt) {
            commitActorSession(world, actor, { mode: nextMode });
            return true;
        }
        if (prevVeh && doorTransition(world, actor)) {
            (prevVeh.get(VehicleTrait)?.handle as KolmoVehicleHandle | null)?.setDriverDoor?.(0, true);
            clearDoorTransition(world, actor);
        }
        releasePilot(actor, prevVeh);
        if (!doorTransition(world, actor)) (vData.handle as Partial<KolmoVehicleHandle> | null)?.swingDoor?.(vData.seatOffset);
        actor.add(PilotLink(vehicleEnt));
        if (!vehicleEnt.has(PilotedTag)) vehicleEnt.add(PilotedTag);

        if (vData.handle?.body && rapierWorld && isLiveRapierBody(rapierWorld, vData.handle.body)) {
            vData.handle.body.wakeUp();
        }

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
            const isOrphaned = session != null && (session.mode !== "foot" || session.pilotedVehicleId !== null);
            if (!isOrphaned) return false;
            releasePilot(actor);
            clearDoorTransition(world, actor);
            commitActorSession(world, actor, {
                mode: "foot",
                pilotedVehicleId: null,
                pilotedVehicleLabel: null,
            });
            return true;
        }
        const vData = vehEnt.get(VehicleTrait);

        const door = doorTransition(world, actor);
        releasePilot(actor, vehEnt);
        const handle = vData?.handle as KolmoVehicleHandle | undefined;
        if (door) {
            if (!door.done) handle?.setDriverDoor?.(0, true);
            clearDoorTransition(world, actor);
        } else if (vData) handle?.swingDoor?.(vData.seatOffset);

        const car = handle?.body;
        if (vData && car && rapierWorld && isLiveRapierBody(rapierWorld, car)) {
            _vehQuat.copy(car.rotation());
            _exitWorld.fromArray(vData.exitOffset).applyQuaternion(_vehQuat).add(car.translation());
            const velocity = car.velocityAtPoint(_exitWorld);
            actor.get(ActorTrait)!.walkingSpawn = {
                position: _exitWorld.toArray(),
                quaternion: _vehQuat.toArray(),
                linearVelocity: [velocity.x, velocity.y, velocity.z],
            };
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
        const target = vehicleEnt ?? resolveActor()?.targetFor(PilotLink);
        if (!target || !world.has(target)) return false;
        const vehicle = target.get(VehicleTrait)?.handle;
        const body = vehicle?.body;
        if (!vehicle || !body || !rapierWorld || !isLiveRapierBody(rapierWorld, body) || !body.isDynamic()) return false;

        // One recovery request, one angular impulse. Rapier resolves the contacts and hinges.
        const rotation = _vehQuat.copy(body.rotation());
        const roof = new THREE.Vector3(0, 1, 0).applyQuaternion(rotation);
        const up = vehicle.upAxis;
        const spin = body.angvel();
        if (!up.lengthSq() || roof.dot(up) > 0.25 || Math.hypot(spin.x, spin.y, spin.z) > 1) return false;
        let grounded = false;
        for (let i = 0; i < body.numColliders() && !grounded; i++) {
            const collider = body.collider(i);
            rapierWorld.contactPairsWith(collider, other => {
                if (other.parent()?.isDynamic()) return;
                rapierWorld.contactPair(collider, other, manifold => {
                    if (manifold.numSolverContacts() > 0) grounded = true;
                });
            });
        }
        if (!grounded) return false;
        const axis = roof.cross(up);
        // Near inversion, a small pitch error must not turn a roll into an end-over-end flip.
        if (axis.lengthSq() < 0.1) axis.set(0, 0, 1).applyQuaternion(rotation);
        axis.normalize();
        // J = I Δω in world coordinates, including off-diagonal inertia.
        const delta = RECOVERY_ROLL_RATE - axis.dot(spin);
        const { x, y, z } = axis.multiplyScalar(delta);
        const inertia = body.effectiveAngularInertia();
        body.applyTorqueImpulse({
            x: inertia.m11 * x + inertia.m12 * y + inertia.m13 * z,
            y: inertia.m21 * x + inertia.m22 * y + inertia.m23 * z,
            z: inertia.m31 * x + inertia.m32 * y + inertia.m33 * z,
        }, true);
        return true;
    };

    const resetVehicle = (
        rapierWorld: RAPIER.World | null | undefined,
        vehicleEnt: Entity | null | undefined,
        poseOrPos: VehicleResetPose | readonly [number, number, number] = [0, 1.5, 0],
        quatArg?: readonly [number, number, number, number],
    ): boolean => {
        if (vehicleEnt == null || !world.has(vehicleEnt)) return false;
        const vData = vehicleEnt.get(VehicleTrait);
        const pilot = pilotOf(world, vehicleEnt);
        if (pilot) {
            clearCommands(pilotInput(pilot));
            vData?.handle?.resetMovement();
        } else parkVehicle(vData?.handle);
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
                _resetQuat.setFromEuler(_resetEuler);
                qx = _resetQuat.x;
                qy = _resetQuat.y;
                qz = _resetQuat.z;
                qw = _resetQuat.w;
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
        if (actorEnt == null || actor) commitActorSession(world, actor, { perspective });
    };

    const togglePerspective = (actorEnt?: Entity | null): KolmoPerspectiveMode => {
        const actor = resolveActor(actorEnt);
        const cur =
            (actor?.isAlive() ? actor.get(ActorSessionTrait)?.perspective : undefined) ??
            world.get(WorldSessionTrait)?.perspective ??
            "fps";
        if (actorEnt != null && !actor) return cur;
        const next: KolmoPerspectiveMode = cur === "fps" ? "tps" : "fps";
        commitActorSession(world, actor, { perspective: next });
        return next;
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
        setVehicleWindows(vehicle, fraction, pane) {
            if (!vehicle || !world.has(vehicle)) return 0;
            const handle = vehicle.get(VehicleTrait)?.handle as Partial<KolmoVehicleHandle> | null;
            return handle?.setWindowOpen?.(fraction, pane) ?? 0;
        },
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
