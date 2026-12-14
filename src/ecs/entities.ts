import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Entity } from "koota";
import type { KhrAssetBundle } from "@khr3/core";
import type { KhrAssemblyHandle } from "@khr3/core/react";
import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { kolmoActions, pilotOf, resolveVehicleSockets } from "./actions.ts";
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

const EMPTY_LIGHTS: readonly THREE.SpotLight[] = Object.freeze([]);
const EMPTY_LENS_MATERIALS: readonly THREE.MeshStandardMaterial[] = Object.freeze([]);
const DEFAULT_ASSEMBLY_POSITION: readonly [number, number, number] = Object.freeze([0, 0, 0]);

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
    const pendingHandleRef = useRef<EcctrlHandle | null>(null);

    useEffect(() => {
        const initialHandle = pendingHandleRef.current ?? ecctrlRef.current;
        const ent = world.spawn(
            ActorTrait({ id, handle: initialHandle }),
            ActorSessionTrait,
            TransformTrait,
            VelocityTrait,
        );
        if (initialHandle) {
            ent.add(Ref(initialHandle));
        }
        entRef.current = ent;
        return () => {
            if (entRef.current === ent) entRef.current = null;
            if (ent.isAlive()) ent.destroy();
        };
    }, [world, id, ecctrlRef]);

    useEffect(() => {
        const ent = entRef.current;
        if (!ent || !ent.isAlive()) return;
        const handle = pendingHandleRef.current ?? ecctrlRef.current;
        const data = ent.get(ActorTrait);
        if (data && handle) {
            data.handle = handle;
            if (ent.has(Ref)) ent.set(Ref, handle);
            else ent.add(Ref(handle));
        }
    }, [ecctrlRef]);

    const attachRef = useCallback((handle: EcctrlHandle | null) => {
        pendingHandleRef.current = handle;
        const ent = entRef.current;
        if (ent && ent.isAlive()) {
            const data = ent.get(ActorTrait);
            if (data) data.handle = handle;
            if (handle) {
                if (ent.has(Ref)) ent.set(Ref, handle);
                else ent.add(Ref(handle));
            } else if (ent.has(Ref)) {
                ent.remove(Ref);
            }
        }
        if (handle) {
            return () => {
                if (pendingHandleRef.current === handle) pendingHandleRef.current = null;
                const cur = entRef.current;
                if (!cur || !cur.isAlive()) return;
                const d = cur.get(ActorTrait);
                if (d && d.handle === handle) d.handle = null;
                if (cur.has(Ref) && cur.get(Ref) === handle) cur.remove(Ref);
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
    readonly rapierWorld?: RAPIER.World | null;
    readonly lights?: readonly THREE.SpotLight[];
    readonly lensMaterials?: readonly THREE.MeshStandardMaterial[];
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
    rapierWorld = null,
    lights = EMPTY_LIGHTS,
    lensMaterials = EMPTY_LENS_MATERIALS,
    headlightsOn = true,
    defaultPiloted = false,
    enterRadius = 3.8,
}: UseVehicleEntityOptions): VehicleEntityRefHandle {
    const world = useWorld();
    const entRef = useRef<Entity | null>(null);
    const pendingHandleRef = useRef<EcctrlVehicleHandle | null>(null);
    const pendingJointsRef = useRef<KhrVehicleJointsHandle | null>(null);
    const rapierWorldRef = useRef<RAPIER.World | null>(rapierWorld);
    rapierWorldRef.current = rapierWorld;
    const prevHeadlightsPropRef = useRef(headlightsOn);
    const sockets = useMemo(() => resolveVehicleSockets(bundle), [bundle]);

    useEffect(() => {
        const initialHandle = pendingHandleRef.current ?? vehicleRef.current;
        const initialJoints = pendingJointsRef.current ?? jointsRef.current;
        prevHeadlightsPropRef.current = headlightsOn;
        const ent = world.spawn(
            VehicleTrait({
                id,
                label,
                bundle,
                handle: initialHandle,
                jointsHandle: initialJoints,
                seatOffset: sockets.seatOffset,
                exitOffset: sockets.exitOffset,
                isFlight: sockets.isFlight,
                enterRadius,
                lights,
                lensMaterials,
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
        if (initialHandle) {
            ent.add(Ref(initialHandle));
        }
        entRef.current = ent;
        return () => {
            if (entRef.current === ent) entRef.current = null;
            if (ent.isAlive()) {
                const pilot = pilotOf(world, ent);
                if (pilot && pilot.isAlive()) {
                    kolmoActions(world).exitVehicle(rapierWorldRef.current, pilot);
                }
                ent.destroy();
            }
        };
        // Entity identity is strictly (world, id); metadata/ref updates sync in-place below
        // so prop updates never wipe damage, telemetry, or active PilotLink state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [world, id]);

    useEffect(() => {
        const ent = entRef.current;
        const headlightsPropChanged = headlightsOn !== prevHeadlightsPropRef.current;
        if (headlightsPropChanged) {
            prevHeadlightsPropRef.current = headlightsOn;
        }
        let effectiveHeadlights = headlightsOn;
        if (ent && ent.isAlive()) {
            const data = ent.get(VehicleTrait);
            if (data) {
                data.label = label;
                data.bundle = bundle;
                data.seatOffset = sockets.seatOffset;
                data.exitOffset = sockets.exitOffset;
                data.isFlight = sockets.isFlight;
                data.enterRadius = enterRadius;
                data.lights = lights;
                data.lensMaterials = lensMaterials;
                if (headlightsPropChanged) {
                    data.headlightsOn = headlightsOn;
                }
                effectiveHeadlights = data.headlightsOn ?? headlightsOn;
                data.defaultPiloted = defaultPiloted;
                const resolvedHandle = pendingHandleRef.current ?? vehicleRef.current;
                const resolvedJoints = pendingJointsRef.current ?? jointsRef.current;
                if (resolvedHandle) {
                    data.handle = resolvedHandle;
                    if (ent.has(Ref)) ent.set(Ref, resolvedHandle);
                    else ent.add(Ref(resolvedHandle));
                }
                if (resolvedJoints) data.jointsHandle = resolvedJoints;
            }
        }
        for (let i = 0; i < lights.length; i++) {
            lights[i]!.visible = effectiveHeadlights;
        }
        for (let i = 0; i < lensMaterials.length; i++) {
            const mat = lensMaterials[i]!;
            const onIntensity =
                typeof mat.userData?.__kolmoBaseEmissiveIntensity === "number"
                    ? mat.userData.__kolmoBaseEmissiveIntensity
                    : 1.6;
            mat.emissiveIntensity = effectiveHeadlights ? onIntensity : 0;
        }
    }, [label, bundle, sockets, vehicleRef, jointsRef, lights, lensMaterials, headlightsOn, defaultPiloted, enterRadius]);

    const attachRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        pendingHandleRef.current = handle;
        const ent = entRef.current;
        if (ent && ent.isAlive()) {
            const data = ent.get(VehicleTrait);
            if (data) data.handle = handle;
            if (handle) {
                if (ent.has(Ref)) ent.set(Ref, handle);
                else ent.add(Ref(handle));
            } else if (ent.has(Ref)) {
                ent.remove(Ref);
            }
        }
        if (handle) {
            return () => {
                if (pendingHandleRef.current === handle) pendingHandleRef.current = null;
                const cur = entRef.current;
                if (!cur || !cur.isAlive()) return;
                const d = cur.get(VehicleTrait);
                if (d && d.handle === handle) d.handle = null;
                if (cur.has(Ref) && cur.get(Ref) === handle) cur.remove(Ref);
            };
        }
        return undefined;
    }, []);

    const attachJointsRef = useCallback((handle: KhrVehicleJointsHandle | null) => {
        pendingJointsRef.current = handle;
        const ent = entRef.current;
        if (ent && ent.isAlive()) {
            const data = ent.get(VehicleTrait);
            if (data) data.jointsHandle = handle;
        }
        if (handle) {
            return () => {
                if (pendingJointsRef.current === handle) pendingJointsRef.current = null;
                const cur = entRef.current;
                if (!cur || !cur.isAlive()) return;
                const d = cur.get(VehicleTrait);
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
    position = DEFAULT_ASSEMBLY_POSITION,
}: UseAssemblyEntityOptions): EntityRefHandle<KhrAssemblyHandle> {
    const world = useWorld();
    const entRef = useRef<Entity | null>(null);
    const pendingHandleRef = useRef<KhrAssemblyHandle | null>(null);

    useEffect(() => {
        const initialHandle = pendingHandleRef.current ?? assemblyRef.current;
        const ent = world.spawn(
            AssemblyTrait({
                id,
                bundle,
                rootBodyName,
                handle: initialHandle,
                fixed,
            }),
            TransformTrait({ x: position[0], y: position[1], z: position[2], qx: 0, qy: 0, qz: 0, qw: 1 }),
            VelocityTrait,
        );
        if (initialHandle) {
            ent.add(Ref(initialHandle));
        }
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
            const resolvedHandle = pendingHandleRef.current ?? assemblyRef.current;
            if (resolvedHandle) {
                data.handle = resolvedHandle;
                if (ent.has(Ref)) ent.set(Ref, resolvedHandle);
                else ent.add(Ref(resolvedHandle));
            }
        }
        if (fixed && ent.has(TransformTrait)) {
            const cur = ent.get(TransformTrait);
            if (cur) {
                ent.set(TransformTrait, { ...cur, x: position[0], y: position[1], z: position[2] });
            }
        }
    }, [bundle, rootBodyName, assemblyRef, fixed, position[0], position[1], position[2]]);

    const attachRef = useCallback((handle: KhrAssemblyHandle | null) => {
        pendingHandleRef.current = handle;
        const ent = entRef.current;
        if (ent && ent.isAlive()) {
            const data = ent.get(AssemblyTrait);
            if (data) data.handle = handle;
            if (handle) {
                if (ent.has(Ref)) ent.set(Ref, handle);
                else ent.add(Ref(handle));
            } else if (ent.has(Ref)) {
                ent.remove(Ref);
            }
        }
        if (handle) {
            return () => {
                if (pendingHandleRef.current === handle) pendingHandleRef.current = null;
                const cur = entRef.current;
                if (!cur || !cur.isAlive()) return;
                const d = cur.get(AssemblyTrait);
                if (d && d.handle === handle) d.handle = null;
                if (cur.has(Ref) && cur.get(Ref) === handle) cur.remove(Ref);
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
