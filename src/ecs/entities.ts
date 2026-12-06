import { useCallback, useEffect, useRef } from "react";
import * as THREE from "three";
import { useRapier } from "@react-three/rapier";
import { type Entity } from "koota";
import { useWorld } from "koota/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KhrAssemblyHandle, KhrAssetBundle } from "@khr3/core";
import type { KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import {
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    Ref,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    ensureWorldSession,
} from "./traits.js";
import { kolmoActions, pilotOf, resolveVehicleSockets } from "./actions.js";

export type EntityRefHandle<T> = React.RefObject<Entity | null> & {
    readonly attachRef: (obj: T | null) => (() => void) | void;
};

export interface UseActorEntityOptions {
    readonly id?: string;
    readonly ecctrlRef: React.RefObject<EcctrlHandle | null>;
}

/**
 * Registers a `@pinkaphant/ecctrl` `<Ecctrl>` handle as a Koota `ActorTrait` entity
 * using React 19 ref callback cleanups (`entity.add(Ref(obj))` / `entity.remove(Ref)`).
 */
export function useActorEntity({
    id = "pilot",
    ecctrlRef,
}: UseActorEntityOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const rapierRef = useRef(rapierWorld);
    rapierRef.current = rapierWorld;
    const entityRef = useRef<Entity | null>(null);

    useEffect(() => {
        ensureWorldSession(world);
        const ent = world.spawn(
            ActorTrait({ id, handle: ecctrlRef.current }),
            TransformTrait,
            VelocityTrait,
        );
        if (ecctrlRef.current && ent.isAlive()) {
            ent.add(Ref(ecctrlRef.current));
        }
        entityRef.current = ent;
        return () => {
            entityRef.current = null;
            if (ent.isAlive()) {
                if (ent.targetFor(PilotLink)) {
                    kolmoActions(world).exitVehicle(rapierRef.current, ent);
                }
                ent.destroy();
            }
        };
    }, [world, id, ecctrlRef]);

    const attachRef = useCallback(
        (obj: EcctrlHandle | null) => {
            if (!obj) return;
            const entity = entityRef.current;
            if (!entity || !entity.isAlive()) return;
            entity.add(Ref(obj));
            const cur = entity.get(ActorTrait);
            if (cur) entity.set(ActorTrait, { ...cur, handle: obj });
            return () => {
                if (!entity.isAlive()) return;
                entity.remove(Ref);
                const c = entity.get(ActorTrait);
                if (c && c.handle === obj) entity.set(ActorTrait, { ...c, handle: null });
            };
        },
        [],
    );

    return Object.assign(entityRef, { attachRef });
}

export interface UseVehicleEntityOptions {
    readonly id: string;
    readonly label?: string;
    readonly bundle: KhrAssetBundle;
    readonly vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
    readonly jointsRef?: React.RefObject<KhrVehicleJointsHandle | null>;
    readonly lights?: readonly THREE.Light[];
    readonly headlightsOn?: boolean;
    readonly seatOffset?: readonly [number, number, number];
    readonly exitOffset?: readonly [number, number, number];
    readonly enterRadius?: number;
}

export type VehicleEntityRefHandle = EntityRefHandle<EcctrlVehicleHandle> & {
    readonly attachJointsRef: (joints: KhrVehicleJointsHandle | null) => (() => void) | void;
};

/**
 * Registers a `@khr3/core/vehicle` `<KhrVehicle>` handle as a boardable Koota `VehicleTrait` entity
 * using React 19 ref callback cleanups (zero per-frame handle pollers).
 */
export function useVehicleEntity({
    id,
    label,
    bundle,
    vehicleRef,
    jointsRef,
    lights,
    headlightsOn = true,
    seatOffset: explicitSeatOffset,
    exitOffset: explicitExitOffset,
    enterRadius = 3.8,
}: UseVehicleEntityOptions): VehicleEntityRefHandle {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const rapierRef = useRef(rapierWorld);
    rapierRef.current = rapierWorld;
    const entityRef = useRef<Entity | null>(null);
    const sx = explicitSeatOffset?.[0];
    const sy = explicitSeatOffset?.[1];
    const sz = explicitSeatOffset?.[2];
    const ex = explicitExitOffset?.[0];
    const ey = explicitExitOffset?.[1];
    const ez = explicitExitOffset?.[2];

    useEffect(() => {
        ensureWorldSession(world);
        const sockets = resolveVehicleSockets(bundle);
        const seatOffset: [number, number, number] =
            sx !== undefined && sy !== undefined && sz !== undefined
                ? [sx, sy, sz]
                : sockets.seatOffset;
        const exitOffset: [number, number, number] =
            ex !== undefined && ey !== undefined && ez !== undefined
                ? [ex, ey, ez]
                : sockets.exitOffset;
        const ownedLights = lights ? Array.from(lights) : [];
        for (let i = 0; i < ownedLights.length; i++) {
            ownedLights[i]!.visible = headlightsOn;
        }
        const ent = world.spawn(
            VehicleTrait({
                id,
                label: label ?? id,
                handle: vehicleRef.current,
                jointsHandle: jointsRef?.current ?? null,
                seatOffset,
                exitOffset,
                isFlight: sockets.isFlight,
                enterRadius,
                lights: ownedLights,
                headlightsOn,
            }),
            TransformTrait,
            VelocityTrait,
            VehicleTelemetryTrait,
        );
        if (vehicleRef.current && ent.isAlive()) {
            ent.add(Ref(vehicleRef.current));
        }
        entityRef.current = ent;
        return () => {
            entityRef.current = null;
            if (ent.isAlive()) {
                const actorEnt = pilotOf(world, ent);
                if (actorEnt) kolmoActions(world).exitVehicle(rapierRef.current, actorEnt);
                ent.destroy();
            }
        };
    }, [world, id, label, bundle, vehicleRef, jointsRef, lights, headlightsOn, enterRadius, sx, sy, sz, ex, ey, ez]);

    const attachRef = useCallback(
        (obj: EcctrlVehicleHandle | null) => {
            if (!obj) return;
            const entity = entityRef.current;
            if (!entity || !entity.isAlive()) return;
            entity.add(Ref(obj));
            const cur = entity.get(VehicleTrait);
            if (cur) entity.set(VehicleTrait, { ...cur, handle: obj });
            return () => {
                if (!entity.isAlive()) return;
                entity.remove(Ref);
                const c = entity.get(VehicleTrait);
                if (c && c.handle === obj) entity.set(VehicleTrait, { ...c, handle: null });
            };
        },
        [],
    );

    const attachJointsRef = useCallback(
        (joints: KhrVehicleJointsHandle | null) => {
            if (!joints) return;
            const entity = entityRef.current;
            if (!entity || !entity.isAlive()) return;
            const cur = entity.get(VehicleTrait);
            if (cur) entity.set(VehicleTrait, { ...cur, jointsHandle: joints });
            return () => {
                if (!entity.isAlive()) return;
                const c = entity.get(VehicleTrait);
                if (c && c.jointsHandle === joints) entity.set(VehicleTrait, { ...c, jointsHandle: null });
            };
        },
        [],
    );

    return Object.assign(entityRef, { attachRef, attachJointsRef });
}

export interface UseAssemblyEntityOptions {
    readonly id: string;
    readonly bundle?: KhrAssetBundle | null;
    readonly rootBodyName?: string;
    readonly assemblyRef: React.RefObject<KhrAssemblyHandle | null>;
    readonly fixed?: boolean;
    readonly position?: readonly [number, number, number];
}

/**
 * Registers a `@khr3/core` `<KhrAssembly>` handle as a Koota `AssemblyTrait` entity
 * using React 19 ref callback cleanups (zero per-frame handle pollers).
 */
export function useAssemblyEntity({
    id,
    bundle,
    rootBodyName,
    assemblyRef,
    fixed = false,
    position,
}: UseAssemblyEntityOptions): EntityRefHandle<KhrAssemblyHandle> {
    const world = useWorld();
    const entityRef = useRef<Entity | null>(null);
    const resolvedRootName =
        rootBodyName ??
        bundle?.bodies.find((b) => b.joint === null)?.nodeName ??
        bundle?.bodies[0]?.nodeName ??
        "body";
    const px = position?.[0] ?? 0;
    const py = position?.[1] ?? 0;
    const pz = position?.[2] ?? 0;

    useEffect(() => {
        ensureWorldSession(world);
        const ent = world.spawn(
            AssemblyTrait({
                id,
                rootBodyName: resolvedRootName,
                handle: assemblyRef.current,
                fixed,
            }),
            TransformTrait({ x: px, y: py, z: pz, qx: 0, qy: 0, qz: 0, qw: 1 }),
            VelocityTrait,
        );
        if (assemblyRef.current && ent.isAlive()) {
            ent.add(Ref(assemblyRef.current));
        }
        entityRef.current = ent;
        return () => {
            entityRef.current = null;
            if (ent.isAlive()) ent.destroy();
        };
    }, [world, id, resolvedRootName, assemblyRef, fixed, px, py, pz]);

    const attachRef = useCallback(
        (obj: KhrAssemblyHandle | null) => {
            if (!obj) return;
            const entity = entityRef.current;
            if (!entity || !entity.isAlive()) return;
            entity.add(Ref(obj));
            const cur = entity.get(AssemblyTrait);
            if (cur) entity.set(AssemblyTrait, { ...cur, handle: obj });
            return () => {
                if (!entity.isAlive()) return;
                entity.remove(Ref);
                const c = entity.get(AssemblyTrait);
                if (c && c.handle === obj) entity.set(AssemblyTrait, { ...c, handle: null });
            };
        },
        [],
    );

    return Object.assign(entityRef, { attachRef });
}
