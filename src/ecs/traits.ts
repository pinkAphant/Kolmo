import { bindPilot, pilotInput } from "./pilotInput.ts";
export { PilotInputTrait, type PilotInput } from "./pilotInput.ts";
import { createQuery, createWorld, relation, trait, type Entity, type World } from "koota";
import type * as THREE from "three";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import type { RapierRigidBody } from "@pinkaphant/react-three-rapier";

export type KolmoControlMode = "foot" | "car" | "flight";
export type KolmoPerspectiveMode = "fps" | "tps";

export interface KolmoDriverKeys {
    forward: boolean;
    backward: boolean;
    leftward: boolean;
    rightward: boolean;
    jump: boolean;
    run: boolean;
    brake: boolean;
    interact: boolean;
    flip: boolean;
    toggleView: boolean;
    toggleLights: boolean;
    yawLeft: boolean;
    yawRight: boolean;
    descend: boolean;
}

export interface PilotSessionSnapshot {
    readonly mode: KolmoControlMode;
    readonly perspective: KolmoPerspectiveMode;
    readonly nearVehicleId: string | null;
    readonly nearVehicleLabel: string | null;
    readonly pilotedVehicleId: string | null;
    readonly pilotedVehicleLabel: string | null;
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

export interface ActorTraitData {
    walkingSpawn?: {
        position: [number, number, number];
        quaternion: [number, number, number, number];
        linearVelocity: [number, number, number];
    };
    id: string;
    handle: EcctrlHandle | null;
}

export interface VehicleTraitData {
    id: string;
    label: string;
    bundle?: KolmoAssetBundle;
    handle: EcctrlVehicleHandle | null;
    seatOffset: readonly [number, number, number];
    exitOffset: readonly [number, number, number];
    isFlight: boolean;
    enterRadius: number;
    lights?: readonly THREE.SpotLight[];
    lensMaterials?: readonly THREE.MeshStandardMaterial[];
    headlightsOn?: boolean;
    defaultPiloted?: boolean;
    autoBoarded?: boolean;
}

export interface AssemblyTraitData {
    id: string;
    bundle?: KolmoAssetBundle;
    rootBodyName: string;
    handle: RapierRigidBody | null;
    fixed: boolean;
}

export interface PersistentPartTraitData {
    partId: string;
    donorVehicleId: string;
    socketName: string;
    damageRevision: number;
    ownerId?: string;
    glbKey?: string;
    damageWords?: [number, number, number, number, number];
}

// --- Flat SoA Traits (hot per-frame numeric stores) ---

export const TransformTrait = trait({
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
});

export const VelocityTrait = trait({
    vx: 0,
    vy: 0,
    vz: 0,
    speedKmh: 0,
});

export const VehicleTelemetryTrait = trait({
    rpm: 0,
    gear: 0,
    throttle: 0,
    slip: 0,
});

// --- Discrete Session Traits (React-subscribed) ---

const DEFAULT_SESSION: PilotSessionSnapshot = {
    mode: "foot",
    perspective: "fps",
    nearVehicleId: null,
    nearVehicleLabel: null,
    pilotedVehicleId: null,
    pilotedVehicleLabel: null,
};

export const ActorSessionTrait = trait({
    mode: "foot" as KolmoControlMode,
    perspective: "fps" as KolmoPerspectiveMode,
    nearVehicleId: null as string | null,
    nearVehicleLabel: null as string | null,
    pilotedVehicleId: null as string | null,
    pilotedVehicleLabel: null as string | null,
});

export const WorldSessionTrait = trait({
    mode: "foot" as KolmoControlMode,
    perspective: "fps" as KolmoPerspectiveMode,
    nearVehicleId: null as string | null,
    nearVehicleLabel: null as string | null,
    pilotedVehicleId: null as string | null,
    pilotedVehicleLabel: null as string | null,
});

// --- Zero-Byte Archetype Tags & Exclusive Relations ---

export const PilotedTag = trait();
export const PilotLink = relation({ exclusive: true });

// --- AoS Handle / Metadata Slots (immutable structure, never hot-mutated per frame) ---

export const Ref = trait(() => null as unknown);

export const ActorTrait = trait(
    (): ActorTraitData => ({
        id: "actor",
        handle: null,
    }),
);

export const VehicleTrait = trait(
    (): VehicleTraitData => ({
        id: "vehicle",
        label: "Vehicle",
        handle: null,
        seatOffset: [0, 0, 0],
        exitOffset: [0, 0, 0],
        isFlight: false,
        enterRadius: 3.8,
        lights: [],
        lensMaterials: [],
        headlightsOn: true,
        defaultPiloted: false,
        autoBoarded: false,
    }),
);

export const AssemblyTrait = trait(
    (): AssemblyTraitData => ({
        id: "assembly",
        rootBodyName: "body",
        handle: null,
        fixed: false,
    }),
);

export const PersistentPartTrait = trait(
    (): PersistentPartTraitData => ({
        partId: "",
        donorVehicleId: "",
        socketName: "",
        damageRevision: 0,
        ownerId: "",
        glbKey: "",
        damageWords: [0, 0, 0x5a, 0, (15 << 12) | (15 << 8)],
    }),
);

// --- Reusable Queries ---

export const actorSimQuery = createQuery(ActorTrait, TransformTrait, VelocityTrait);
export const vehicleSimQuery = createQuery(VehicleTrait, TransformTrait, VelocityTrait);
export const assemblySimQuery = createQuery(AssemblyTrait, TransformTrait, VelocityTrait);
export const pilotedVehicleQuery = createQuery(VehicleTrait, PilotedTag);
export const persistentPartQuery = createQuery(PersistentPartTrait);

// --- Default Singleton World ---

export const kolmoWorld: World = createWorld(WorldSessionTrait);

export function ensureWorldSession(world: World): PilotSessionSnapshot {
    if (!world.has(WorldSessionTrait)) {
        world.add(WorldSessionTrait);
    }
    return world.get(WorldSessionTrait) ?? DEFAULT_SESSION;
}

function sameSession(prev: PilotSessionSnapshot, patch: Partial<PilotSessionSnapshot>): boolean {
    return (
        (patch.mode === undefined || patch.mode === prev.mode) &&
        (patch.perspective === undefined || patch.perspective === prev.perspective) &&
        (patch.nearVehicleId === undefined || patch.nearVehicleId === prev.nearVehicleId) &&
        (patch.nearVehicleLabel === undefined || patch.nearVehicleLabel === prev.nearVehicleLabel) &&
        (patch.pilotedVehicleId === undefined || patch.pilotedVehicleId === prev.pilotedVehicleId) &&
        (patch.pilotedVehicleLabel === undefined || patch.pilotedVehicleLabel === prev.pilotedVehicleLabel)
    );
}

export function commitWorldSession(world: World, patch: Partial<PilotSessionSnapshot>): void {
    const prev = ensureWorldSession(world);
    if (sameSession(prev, patch)) return;
    world.set(WorldSessionTrait, { ...prev, ...patch });
}

export function findActorById(world: World, actorId: string): Entity | undefined {
    const actors = world.query(ActorTrait);
    for (let i = 0; i < actors.length; i++) {
        const ent = actors[i]!;
        if (ent.get(ActorTrait)?.id === actorId) return ent;
    }
    return undefined;
}

export function commitActorSession(
    world: World,
    actorEnt: Entity | null | undefined,
    patch: Partial<PilotSessionSnapshot>,
): void {
    if (actorEnt != null && !world.has(actorEnt)) return;
    if (actorEnt == null) {
        commitWorldSession(world, patch);
        return;
    }
    if (!actorEnt.has(ActorSessionTrait)) {
        actorEnt.add(ActorSessionTrait);
    }
    const prev = actorEnt.get(ActorSessionTrait) ?? DEFAULT_SESSION;
    if (patch.mode !== undefined) {
        const target = actorEnt.targetFor(PilotLink);
        const vehicle = target?.get(VehicleTrait);
        const input = pilotInput(actorEnt);
        // A seat change or controller rebind must preserve a manual cockpit selection.
        if (prev.mode === "foot" && patch.mode === "car" && vehicle) {
            input.walkingView = prev.perspective;
            patch = { perspective: "tps", ...patch };
        } else if (patch.mode === "foot" && input.walkingView !== undefined) {
            patch = { perspective: input.walkingView, ...patch };
            input.walkingView = undefined;
        }
        bindPilot(input, patch.mode!, target,
            (vehicle ? vehicle.handle : actorEnt.get(ActorTrait)?.handle) ?? null,
            vehicle?.isFlight, vehicle?.seatOffset);
    }
    if (sameSession(prev, patch)) return;
    actorEnt.set(ActorSessionTrait, { ...prev, ...patch });
    const primary = world.queryFirst(ActorTrait);
    if (!primary || primary === actorEnt) {
        commitWorldSession(world, patch);
    }
}

export { DEFAULT_SESSION as DEFAULT_PILOT_SESSION };
