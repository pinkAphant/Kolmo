import { useEffect } from "react";
import * as THREE from "three";
import {
    createQuery,
    createWorld,
    relation,
    trait,
    type World,
} from "koota";
import { WorldProvider, useTrait, useWorld } from "koota/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KhrAssemblyHandle } from "@khr3/core";
import type { KhrVehicleJointsHandle } from "@khr3/core/vehicle";

export { WorldProvider, useWorld };

export type KolmoControlMode = "foot" | "car" | "flight";
export type KolmoPerspectiveMode = "fps" | "tps";

export interface KolmoDriverKeys {
    forward?: boolean;
    backward?: boolean;
    leftward?: boolean;
    rightward?: boolean;
    jump?: boolean;
    run?: boolean;
    brake?: boolean;
    interact?: boolean;
    flip?: boolean;
    toggleView?: boolean;
    toggleLights?: boolean;
    yawLeft?: boolean;
    yawRight?: boolean;
    descend?: boolean;
}

export interface ActorTraitData {
    id: string;
    handle: EcctrlHandle | null;
}

export interface VehicleTraitData {
    id: string;
    label: string;
    handle: EcctrlVehicleHandle | null;
    jointsHandle: KhrVehicleJointsHandle | null;
    seatOffset: [number, number, number];
    exitOffset: [number, number, number];
    isFlight: boolean;
    enterRadius: number;
    lights?: THREE.Light[];
    headlightsOn?: boolean;
}

export interface AssemblyTraitData {
    id: string;
    rootBodyName: string;
    handle: KhrAssemblyHandle | null;
    fixed: boolean;
}

export interface PilotSessionSnapshot {
    readonly mode: KolmoControlMode;
    readonly perspective: KolmoPerspectiveMode;
    readonly nearVehicleId: string;
    readonly nearVehicleLabel: string;
    readonly pilotedVehicleId: string;
    readonly pilotedVehicleLabel: string;
}

export const ActorTrait = trait((): ActorTraitData => ({
    id: "pilot",
    handle: null,
}));

export const VehicleTrait = trait((): VehicleTraitData => ({
    id: "",
    label: "",
    handle: null,
    jointsHandle: null,
    seatOffset: [0, 0.55, 0],
    exitOffset: [-1.55, 0.55, 0],
    isFlight: false,
    enterRadius: 3.8,
    lights: [],
    headlightsOn: true,
}));

export const AssemblyTrait = trait((): AssemblyTraitData => ({
    id: "",
    rootBodyName: "",
    handle: null,
    fixed: false,
}));

/** Generic Koota Ref trait populated via React 19 ref callbacks. */
export const Ref = trait(() => null as unknown);

export const TransformTrait = trait({ x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
export const ENTITY_ID_MASK = (1 << 20) - 1;

export const VelocityTrait = trait({ vx: 0, vy: 0, vz: 0, speedKmh: 0 });
export const VehicleTelemetryTrait = trait({ rpm: 0, gear: 1, throttle: 0, slip: 0 });
export const PilotedTag = trait();
export const PilotLink = relation({ exclusive: true });
export const WorldSessionTrait = trait({
    mode: "foot" as KolmoControlMode,
    perspective: "fps" as KolmoPerspectiveMode,
    nearVehicleId: "",
    nearVehicleLabel: "",
    pilotedVehicleId: "",
    pilotedVehicleLabel: "",
});

export const actorSimQuery = createQuery(ActorTrait, TransformTrait, VelocityTrait);
export const vehicleSimQuery = createQuery(VehicleTrait, TransformTrait, VelocityTrait, VehicleTelemetryTrait);
export const assemblySimQuery = createQuery(AssemblyTrait, TransformTrait, VelocityTrait);
export const pilotedVehicleQuery = createQuery(VehicleTrait, PilotedTag);

export const kolmoWorld: World = createWorld(WorldSessionTrait);

export function ensureWorldSession(w: World): void {
    if (!w.has(WorldSessionTrait)) {
        w.add(WorldSessionTrait);
    }
}

const DEFAULT_SESSION_SNAPSHOT: PilotSessionSnapshot = Object.freeze({
    mode: "foot",
    perspective: "fps",
    nearVehicleId: "",
    nearVehicleLabel: "",
    pilotedVehicleId: "",
    pilotedVehicleLabel: "",
});

export function commitWorldSession(
    w: World,
    patch: Partial<{
        mode: KolmoControlMode;
        perspective: KolmoPerspectiveMode;
        nearVehicleId: string;
        nearVehicleLabel: string;
        pilotedVehicleId: string;
        pilotedVehicleLabel: string;
    }>,
): void {
    ensureWorldSession(w);
    const cur = w.get(WorldSessionTrait) ?? DEFAULT_SESSION_SNAPSHOT;
    const nextMode = patch.mode ?? cur.mode;
    const nextPersp = patch.perspective ?? cur.perspective;
    const nextNearId = patch.nearVehicleId ?? cur.nearVehicleId;
    const nextNearLabel = patch.nearVehicleLabel ?? cur.nearVehicleLabel;
    const nextPilotedId = patch.pilotedVehicleId ?? cur.pilotedVehicleId;
    const nextPilotedLabel = patch.pilotedVehicleLabel ?? cur.pilotedVehicleLabel;
    if (
        cur.mode === nextMode &&
        cur.perspective === nextPersp &&
        cur.nearVehicleId === nextNearId &&
        cur.nearVehicleLabel === nextNearLabel &&
        cur.pilotedVehicleId === nextPilotedId &&
        cur.pilotedVehicleLabel === nextPilotedLabel
    ) {
        return;
    }
    w.set(WorldSessionTrait, {
        mode: nextMode,
        perspective: nextPersp,
        nearVehicleId: nextNearId,
        nearVehicleLabel: nextNearLabel,
        pilotedVehicleId: nextPilotedId,
        pilotedVehicleLabel: nextPilotedLabel,
    });
}

/**
 * Subscribes to discrete `WorldSessionTrait` transitions via `koota/react` inside `<WorldProvider>`.
 */
export function usePilotSession(): PilotSessionSnapshot {
    const world = useWorld();
    useEffect(() => ensureWorldSession(world), [world]);
    return useTrait(world, WorldSessionTrait) ?? DEFAULT_SESSION_SNAPSHOT;
}
