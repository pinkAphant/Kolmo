import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type * as THREE from "three";
import type { Entity } from "koota";
import type { KhrAssetBundle } from "@khr3/core";
import type { KhrAssemblyHandle } from "@khr3/core/react";
import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { resolveVehicleSockets } from "./actions.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    Ref,
    TransformTrait,
    VehicleDamageTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
} from "./traits.ts";

export interface EntityRefHandle<T> {
    readonly current: Entity | null;
    readonly attachRef: (handle: T | null) => (() => void) | void;
}

export interface VehicleEntityRefHandle extends EntityRefHandle<EcctrlVehicleHandle> {
    readonly attachJointsRef: (handle: KhrVehicleJointsHandle | null) => (() => void) | void;
}

export interface UseActorEntityOptions {
    readonly id?: string;
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
}

export function useActorEntity({ id = "actor", ecctrlRef }: UseActorEntityOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const entRef = useRef<Entity | null>(null);

    useEffect(() => {
        const ent = world.spawn(
            ActorTrait({ id, handle: ecctrlRef.current }),
            ActorSessionTrait,
            TransformTrait,
            VelocityTrait,
        );
        entRef.current = ent;
        return () => {
            if (entRef.current === ent) entRef.current = null;
            if (ent.isAlive()) ent.destroy();
        };
    }, [world, id]);

    useEffect(() => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(ActorTrait);
        if (data && ecctrlRef.current) data.handle = ecctrlRef.current;
    }, [ecctrlRef]);

    const attachRef = useCallback((handle: EcctrlHandle | null) => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(ActorTrait);
        if (data) data.handle = handle;
        if (handle) {
            if (ent.has(Ref)) ent.set(Ref, handle);
            else ent.add(Ref(handle));
            return () => {
                if (!ent.isAlive()) return;
                const d = ent.get(ActorTrait);
                if (d && d.handle === handle) d.handle = null;
                if (ent.has(Ref)) ent.remove(Ref);
            };
        }
        return undefined;
    }, []);

    return useMemo(
        () => ({
            get current() {
                return entRef.current;
            },
            attachRef,
        }),
        [attachRef],
    );
}

export interface UseVehicleEntityOptions {
    readonly id: string;
    readonly label: string;
    readonly bundle: KhrAssetBundle;
    readonly vehicleRef: RefObject<EcctrlVehicleHandle | null>;
    readonly jointsRef: RefObject<KhrVehicleJointsHandle | null>;
    readonly lights?: readonly THREE.SpotLight[];
    readonly headlightsOn?: boolean;
    readonly defaultPiloted?: boolean;
    readonly enterRadius?: number;
}

export function useVehicleEntity({
    id,
    label,
    bundle,
    vehicleRef,
    jointsRef,
    lights = [],
    headlightsOn = true,
    defaultPiloted = false,
    enterRadius = 3.8,
}: UseVehicleEntityOptions): VehicleEntityRefHandle {
    const world = useWorld();
    const entRef = useRef<Entity | null>(null);
    const sockets = useMemo(() => resolveVehicleSockets(bundle), [bundle]);

    useEffect(() => {
        const ent = world.spawn(
            VehicleTrait({
                id,
                label,
                bundle,
                handle: vehicleRef.current,
                jointsHandle: jointsRef.current,
                seatOffset: sockets.seatOffset,
                exitOffset: sockets.exitOffset,
                isFlight: sockets.isFlight,
                enterRadius,
                lights,
                headlightsOn,
                defaultPiloted,
                autoBoarded: false,
                activeDoorJointName: null,
            }),
            TransformTrait,
            VelocityTrait,
            VehicleTelemetryTrait,
            VehicleDamageTrait,
        );
        entRef.current = ent;
        return () => {
            if (entRef.current === ent) entRef.current = null;
            if (ent.isAlive()) ent.destroy();
        };
        // Entity identity is strictly (world, id); metadata/ref updates sync in-place below
        // so prop updates never wipe damage, telemetry, or active PilotLink state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [world, id]);

    useEffect(() => {
        for (let i = 0; i < lights.length; i++) {
            lights[i]!.visible = headlightsOn;
        }
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(VehicleTrait);
        if (!data) return;
        data.label = label;
        data.bundle = bundle;
        data.seatOffset = sockets.seatOffset;
        data.exitOffset = sockets.exitOffset;
        data.isFlight = sockets.isFlight;
        data.enterRadius = enterRadius;
        data.lights = lights;
        data.headlightsOn = headlightsOn;
        data.defaultPiloted = defaultPiloted;
        if (vehicleRef.current) data.handle = vehicleRef.current;
        if (jointsRef.current) data.jointsHandle = jointsRef.current;
    }, [label, bundle, sockets, vehicleRef, jointsRef, lights, headlightsOn, defaultPiloted, enterRadius]);

    const attachRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(VehicleTrait);
        if (data) data.handle = handle;
        if (handle) {
            if (ent.has(Ref)) ent.set(Ref, handle);
            else ent.add(Ref(handle));
            return () => {
                if (!ent.isAlive()) return;
                const d = ent.get(VehicleTrait);
                if (d && d.handle === handle) d.handle = null;
                if (ent.has(Ref)) ent.remove(Ref);
            };
        }
        return undefined;
    }, []);

    const attachJointsRef = useCallback((handle: KhrVehicleJointsHandle | null) => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(VehicleTrait);
        if (data) data.jointsHandle = handle;
        if (handle) {
            return () => {
                if (!ent.isAlive()) return;
                const d = ent.get(VehicleTrait);
                if (d && d.jointsHandle === handle) d.jointsHandle = null;
            };
        }
        return undefined;
    }, []);

    return useMemo(
        () => ({
            get current() {
                return entRef.current;
            },
            attachRef,
            attachJointsRef,
        }),
        [attachRef, attachJointsRef],
    );
}

export interface UseAssemblyEntityOptions {
    readonly id: string;
    readonly bundle: KhrAssetBundle;
    readonly rootBodyName: string;
    readonly assemblyRef: RefObject<KhrAssemblyHandle | null>;
    readonly fixed?: boolean;
    readonly position?: readonly [number, number, number];
}

export function useAssemblyEntity({
    id,
    bundle,
    rootBodyName,
    assemblyRef,
    fixed = false,
    position = [0, 0, 0],
}: UseAssemblyEntityOptions): EntityRefHandle<KhrAssemblyHandle> {
    const world = useWorld();
    const entRef = useRef<Entity | null>(null);

    useEffect(() => {
        const ent = world.spawn(
            AssemblyTrait({
                id,
                bundle,
                rootBodyName,
                handle: assemblyRef.current,
                fixed,
            }),
            TransformTrait({ x: position[0], y: position[1], z: position[2], qx: 0, qy: 0, qz: 0, qw: 1 }),
            VelocityTrait,
        );
        entRef.current = ent;
        return () => {
            if (entRef.current === ent) entRef.current = null;
            if (ent.isAlive()) ent.destroy();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [world, id]);

    useEffect(() => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(AssemblyTrait);
        if (data) {
            data.bundle = bundle;
            data.rootBodyName = rootBodyName;
            data.fixed = fixed;
            if (assemblyRef.current) data.handle = assemblyRef.current;
        }
        if (fixed && ent.has(TransformTrait)) {
            const cur = ent.get(TransformTrait);
            if (cur) {
                ent.set(TransformTrait, { ...cur, x: position[0], y: position[1], z: position[2] });
            }
        }
    }, [bundle, rootBodyName, assemblyRef, fixed, position[0], position[1], position[2]]);

    const attachRef = useCallback((handle: KhrAssemblyHandle | null) => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const data = ent.get(AssemblyTrait);
        if (data) data.handle = handle;
        if (handle) {
            if (ent.has(Ref)) ent.set(Ref, handle);
            else ent.add(Ref(handle));
            return () => {
                if (!ent.isAlive()) return;
                const d = ent.get(AssemblyTrait);
                if (d && d.handle === handle) d.handle = null;
                if (ent.has(Ref)) ent.remove(Ref);
            };
        }
        return undefined;
    }, []);

    return useMemo(
        () => ({
            get current() {
                return entRef.current;
            },
            attachRef,
        }),
        [attachRef],
    );
}
