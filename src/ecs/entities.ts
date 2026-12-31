import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type * as THREE from "three";
import type RAPIER from "@pinkaphant/rapier3d-simd-compat";
import type { Entity, World } from "koota";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import type { RapierRigidBody } from "@pinkaphant/react-three-rapier";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { kolmoActions, pilotOf, resolveVehicleSockets } from "./actions.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    PilotInputTrait,
    AssemblyTrait,
    Ref,
    TransformTrait,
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

export type VehicleEntityRefHandle = EntityRefHandle<EcctrlVehicleHandle>;

/** Ref callbacks can run before registration, or detach after another handle
 * has replaced them. Only the latest attachment owns the Koota Ref trait. */
function useBoundEntity<T extends object>(
    id: string,
    source: RefObject<T | null>,
    spawn: (world: World, handle: T | null) => Entity,
    assign: (entity: Entity, handle: T | null) => void,
    release?: (world: World, entity: Entity) => void,
): EntityRefHandle<T> {
    const world = useWorld();
    const current = useRef<Entity | null>(null);
    const pending = useRef<T | null>(null);
    const lifecycle = useRef({ source, spawn, release });
    const binding = useMemo(() => {
        function publish(handle: T | null) {
            pending.current = handle;
            const entity = current.current;
            if (entity == null || !entity.isAlive()) return;
            assign(entity, handle);
            if (handle === null) {
                if (entity.has(Ref)) entity.remove(Ref);
            } else if (!entity.has(Ref)) entity.add(Ref(handle));
            else if (entity.get(Ref) !== handle) entity.set(Ref, handle);
        }
        return {
            get current() {
                return current.current;
            },
            attachRef(handle: T | null) {
                publish(handle);
                if (handle) return () => {
                    if (pending.current === handle) publish(null);
                };
            },
        };
    }, [assign]);

    useLayoutEffect(() => {
        if (lifecycle.current.source !== source) binding.attachRef(source.current);
        lifecycle.current = { source, spawn, release };
    });

    // Metadata and handle changes must preserve the entity and its relations.
    useLayoutEffect(() => {
        const handle = pending.current ?? lifecycle.current.source.current;
        const entity = lifecycle.current.spawn(world, handle);
        if (handle) entity.add(Ref(handle));
        current.current = entity;
        return () => {
            current.current = null;
            if (!world.has(entity)) return;
            lifecycle.current.release?.(world, entity);
            entity.destroy();
        };
    }, [world, id]);

    return binding;
}

export interface UseActorEntityOptions {
    readonly id?: string;
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
}

function assignActor(entity: Entity, handle: EcctrlHandle | null) {
    entity.get(ActorTrait)!.handle = handle;
}

export function useActorEntity({ id = "actor", ecctrlRef }: UseActorEntityOptions): EntityRefHandle<EcctrlHandle> {
    return useBoundEntity(
        id,
        ecctrlRef,
        (world, handle) => world.spawn(
            ActorTrait({ id, handle }),
            ActorSessionTrait,
            PilotInputTrait,
            TransformTrait,
            VelocityTrait,
        ),
        assignActor,
        (world, actor) => {
            // Removing the actor while seated must also release the parked car.
            kolmoActions(world).exitVehicle(null, actor);
        },
    );
}

/** Headlights published on a mounted Kolmo vehicle handle (`KolmoVehicleHandle.headlights`). */
function handleLights(handle: EcctrlVehicleHandle | null): readonly THREE.SpotLight[] | undefined {
    const lights = (handle as { headlights?: readonly THREE.SpotLight[] } | null)?.headlights;
    return lights && lights.length > 0 ? lights : undefined;
}

function applyHeadlights(lights: readonly THREE.SpotLight[], lensMaterials: readonly THREE.MeshStandardMaterial[], on: boolean): void {
    for (let i = 0; i < lights.length; i++) lights[i]!.visible = on;
    for (let i = 0; i < lensMaterials.length; i++) {
        const mat = lensMaterials[i]!;
        const onIntensity =
            typeof mat.userData?.__kolmoBaseEmissiveIntensity === "number"
                ? mat.userData.__kolmoBaseEmissiveIntensity
                : 1.6;
        mat.emissiveIntensity = on ? onIntensity : 0;
    }
}

export interface UseVehicleEntityOptions {
    readonly id: string;
    readonly label: string;
    readonly bundle: KolmoAssetBundle;
    readonly vehicleRef: RefObject<EcctrlVehicleHandle | null>;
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
    rapierWorld = null,
    lights = EMPTY_LIGHTS,
    lensMaterials = EMPTY_LENS_MATERIALS,
    headlightsOn = true,
    defaultPiloted = false,
    enterRadius = 3.8,
}: UseVehicleEntityOptions): VehicleEntityRefHandle {
    const sockets = useMemo(() => resolveVehicleSockets(bundle), [bundle]);
    const previousLights = useRef(headlightsOn);
    const assign = useCallback((entity: Entity, handle: EcctrlVehicleHandle | null) => {
        const data = entity.get(VehicleTrait)!;
        data.handle = handle;
        data.lights = lights.length ? lights : handleLights(handle) ?? EMPTY_LIGHTS;
        if (handle) applyHeadlights(data.lights, data.lensMaterials ?? EMPTY_LENS_MATERIALS, data.headlightsOn ?? true);
    }, [lights]);
    const binding = useBoundEntity(
        id,
        vehicleRef,
        (world, handle) => world.spawn(
            VehicleTrait({
                id, label, bundle, handle, ...sockets, enterRadius,
                lights: lights.length ? lights : handleLights(handle) ?? EMPTY_LIGHTS,
                lensMaterials, headlightsOn, defaultPiloted, autoBoarded: false,
            }),
            TransformTrait,
            VelocityTrait,
            VehicleTelemetryTrait,
        ),
        assign,
        (world, entity) => {
            const pilot = pilotOf(world, entity);
            if (pilot != null) kolmoActions(world).exitVehicle(rapierWorld, pilot);
        },
    );

    useLayoutEffect(() => {
        const data = binding.current?.get(VehicleTrait);
        if (!data) return;
        Object.assign(data, sockets, { label, bundle, enterRadius, lensMaterials, defaultPiloted });
        if (headlightsOn !== previousLights.current) data.headlightsOn = headlightsOn;
        previousLights.current = headlightsOn;
        data.lights = lights.length ? lights : handleLights(data.handle) ?? EMPTY_LIGHTS;
        applyHeadlights(data.lights, lensMaterials, data.headlightsOn ?? true);
    }, [binding, id, label, bundle, sockets, enterRadius, lensMaterials, defaultPiloted, headlightsOn, lights]);
    return binding;
}

export interface UseAssemblyEntityOptions {
    readonly id: string;
    readonly bundle: KolmoAssetBundle;
    readonly rootBodyName: string;
    readonly assemblyRef: RefObject<RapierRigidBody | null>;
    readonly fixed?: boolean;
    readonly position?: readonly [number, number, number];
}

function assignAssembly(entity: Entity, handle: RapierRigidBody | null) {
    entity.get(AssemblyTrait)!.handle = handle;
}

export function useAssemblyEntity({
    id,
    bundle,
    rootBodyName,
    assemblyRef,
    fixed = false,
    position = DEFAULT_ASSEMBLY_POSITION,
}: UseAssemblyEntityOptions): EntityRefHandle<RapierRigidBody> {
    const [x, y, z] = position;
    const binding = useBoundEntity(
        id,
        assemblyRef,
        (world, handle) => world.spawn(
            AssemblyTrait({ id, bundle, rootBodyName, handle, fixed }),
            TransformTrait({ x, y, z }),
            VelocityTrait,
        ),
        assignAssembly,
    );
    useLayoutEffect(() => {
        const entity = binding.current;
        if (!entity) return;
        Object.assign(entity.get(AssemblyTrait)!, { bundle, rootBodyName, fixed });
        if (fixed) entity.set(TransformTrait, { x, y, z });
    }, [binding, bundle, rootBodyName, fixed, x, y, z]);
    return binding;
}
