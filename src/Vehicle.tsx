import React, { useCallback, useContext, useImperativeHandle, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useRapier, type RapierRigidBody } from "@pinkaphant/react-three-rapier";
import type { ImpulseJoint } from "@pinkaphant/rapier3d-simd-compat";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { makeHeadlight } from "./cad/headlight.ts";
import { PlayContext, assignHandle, usePlayBuoyancy } from "./playContext.ts";
import { readScene, type KhrParsedAsset } from "@khr3/r3f";
import { createKhrGltfPlugin, KHR_BUNDLE_USERDATA_KEY } from "@khr3/core/bundle";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { useKhrGltf } from "./runtime/useKhrGlb.ts";
import { readKolmoBundle } from "./cad/vehicleGlb.ts";
import {
    BundleVehicle,
    parseVehicleGltf,
    MountedVehicle,
    type KolmoVehicleHandle,
    type VehicleMountProps,
    type VehicleSeat,
} from "./vehicleMount.tsx";
import { useVehicleEntity } from "./ecs/entities.ts";
import { useWorld } from "koota/react";

export { contactImpulseNs } from "./impact.ts";

export const VEHICLE_SPAWN_DAMAGE_GRACE_S = 1.15;

export function vehicleDamageGraceOpen(ageS: number, graceS: number): boolean {
    return !(graceS > 0) || ageS >= graceS;
}

export function ensureVehicleHeadlights(bundle: KolmoAssetBundle): THREE.SpotLight[] {
    const existing: THREE.SpotLight[] = [];
    bundle.scene.traverse((node) => {
        if (!(node instanceof THREE.SpotLight)) return;
        if (!node.userData.kolmoHeadlight && !/headlight|headlamp/i.test(node.name)) return;
        // SpotLight.copy clones target separately even when it is already a child.
        // Rebind the mounted child without changing its aim in world coordinates.
        if (!node.target.parent) {
            const child = node.children.find((c) => c.name === node.target.name && c.position.z === -1);
            if (child) node.target = child;
            else {
                node.target.position.set(0, 0, -1);
                node.add(node.target);
            }
        }
        existing.push(node);
    });
    if (existing.length) return existing;

    const socketL =
        bundle.socketPoses?.Socket_Headlight_L?.position ??
        bundle.socketPoses?.Socket_Headlight_FL?.position ??
        bundle.sockets?.Socket_Headlight_L ??
        bundle.sockets?.Socket_Headlight_FL ??
        bundle.sockets?.Headlight_FL ??
        bundle.sockets?.Headlight_L;
    const socketR =
        bundle.socketPoses?.Socket_Headlight_R?.position ??
        bundle.socketPoses?.Socket_Headlight_FR?.position ??
        bundle.sockets?.Socket_Headlight_R ??
        bundle.sockets?.Socket_Headlight_FR ??
        bundle.sockets?.Headlight_FR ??
        bundle.sockets?.Headlight_R;

    // Only add lights at authored sockets. Work lights and unrelated spots stay independent.
    for (const [side, socket] of [["L", socketL], ["R", socketR]] as const) {
        if (!socket) continue;
        const spot = makeHeadlight(`Kolmo_Headlight_${side}`);
        spot.userData.__kolmoRuntimeHeadlight = true;
        spot.position.fromArray(socket);
        spot.position.z += 0.035;
        bundle.scene.add(spot);
        existing.push(spot);
    }
    return existing;
}

export interface VehicleContactBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
    readonly minZ: number;
    readonly maxZ: number;
}

const DEFAULT_CONTACT_BOUNDS: VehicleContactBounds = {
    minX: -1.1, maxX: 1.1, minY: -0.5, maxY: 1.3, minZ: -2.35, maxZ: 2.35,
};

export function computeVehicleContactBounds(bundle: KolmoAssetBundle): VehicleContactBounds {
    bundle.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(bundle.scene);
    if (box.isEmpty()) return DEFAULT_CONTACT_BOUNDS;
    const com = bundle.centerOfMass ?? [0, 0, 0];
    return {
        minX: box.min.x - com[0], maxX: box.max.x - com[0],
        minY: box.min.y - com[1], maxY: box.max.y - com[1],
        minZ: box.min.z - com[2], maxZ: box.max.z - com[2],
    };
}

export interface VehicleJointsHandle {
    readonly jointNames: readonly string[];
    getJoint(name: string): ImpulseJoint | null;
}

export interface VehicleProps extends VehicleMountProps {
    readonly id?: string;
    readonly label?: string;
    readonly buoyant?: boolean;
    readonly headlights?: boolean;
    readonly defaultPiloted?: boolean;
    readonly jointsRef?: Ref<VehicleJointsHandle | null>;
    readonly damageGraceS?: number;
}

function VehicleBuoyancy({ enabled, getHandle }: { enabled: boolean; getHandle: () => KolmoVehicleHandle | null }): React.JSX.Element | null {
    const play = useContext(PlayContext);
    if (!play || !enabled) return null;
    return <BuoyancyOn getHandle={getHandle} />;
}

function BuoyancyOn({ getHandle }: { getHandle: () => KolmoVehicleHandle | null }): null {
    // Passing the handle lets buoyancy report submersion through ecctrl's `setWaterState`.
    usePlayBuoyancy(true, () => getHandle()?.body ?? null, getHandle);
    return null;
}

/** `<Vehicle>` also mounts outside `<Game>`, where there is no world to record it in. */
function useHasKolmoWorld(): boolean {
    try {
        useWorld(); // Calls `useContext` before it can throw, so hook order holds.
        return true;
    } catch {
        return false;
    }
}

type VehicleRef = (handle: KolmoVehicleHandle | null) => (() => void) | void;

/** Compose two React 19 ref callbacks; each returned cleanup runs on detach. */
function composeRefs(a: VehicleRef, b: VehicleRef): VehicleRef {
    return (handle) => {
        const ca = a(handle);
        const cb = b(handle);
        return () => {
            if (typeof cb === "function") cb();
            if (typeof ca === "function") ca();
        };
    };
}

/**
 * Koota record for a mounted vehicle. The handle reaches the entity through the documented
 * `entity.add(Ref(handle))` ref-callback pattern (`attachRef` returns its cleanup); `attachRef`
 * buffers a handle that commits before the spawn effect.
 */
function VehicleRecord({
    id,
    label,
    bundle,
    vehicleRef,
    headlightsOn,
    defaultPiloted,
    bindRef,
    children,
}: {
    readonly id: string;
    readonly label: string;
    readonly bundle: KolmoAssetBundle;
    readonly vehicleRef: React.RefObject<KolmoVehicleHandle | null>;
    readonly headlightsOn: boolean;
    readonly defaultPiloted: boolean;
    readonly bindRef: VehicleRef;
    readonly children: (vehicleRef: VehicleRef) => React.ReactNode;
}): React.ReactNode {
    const { world: rapierWorld } = useRapier();
    const ent = useVehicleEntity({ id, label, bundle, vehicleRef, rapierWorld, headlightsOn, defaultPiloted });
    const vehicleRefCallback = useMemo(() => composeRefs(bindRef, ent.attachRef), [bindRef, ent]);
    return children(vehicleRefCallback);
}

const bytesLoader = new GLTFLoader().register(createKhrGltfPlugin());

function UrlVehicle({ source, ...props }: VehicleProps & { source: string }) {
    return <ImportedVehicle {...props} gltf={useKhrGltf(source)} />;
}

// The ECS needs authored sockets and controller settings. The mount needs a
// private, mutable scene. Both come from the same parsed GLB.
function ImportedVehicle({ gltf, ...props }: VehicleProps & { gltf: GLTF }) {
    const bundle = useMemo(() => readKolmoBundle(gltf.userData[KHR_BUNDLE_USERDATA_KEY]), [gltf]);
    const asset = useMemo(() => readScene<RapierRigidBody, ImpulseJoint>(gltf, props.src ?? "vehicle-bytes"), [gltf, props.src]);
    return <VehicleInstance {...props} asset={asset} bundle={bundle} />;
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    if (!props.asset && props.bytes) {
        const gltf = React.use(parseVehicleGltf(props.bytes, bytesLoader));
        return <ImportedVehicle {...props} gltf={gltf} />;
    }
    if (!props.asset && !props.bundle && props.src) return <UrlVehicle {...props} source={props.src} />;
    return <VehicleInstance {...props} />;
}

function VehicleInstance(props: VehicleProps): React.JSX.Element {
    const { buoyant = false, jointsRef, damageGraceS = VEHICLE_SPAWN_DAMAGE_GRACE_S, headlights = true, defaultPiloted = false, id, label, ...mount } = props;
    const hasWorld = useHasKolmoWorld();
    const paused = useContext(PlayContext)?.paused;
    const assetCell = useRef<KhrParsedAsset | null>(null);
    const internalRef = useRef<KolmoVehicleHandle | null>(null);
    const getHandle = useCallback(() => internalRef.current, []);
    useImperativeHandle(jointsRef, () => ({
        get jointNames() {
            return internalRef.current?.asset.joints.map((joint) => joint.name) ?? [];
        },
        getJoint(name) {
            return internalRef.current?.asset.joints.find((joint) => joint.name === name)?.ref.current ?? null;
        },
    }), []);
    const bindRef = useCallback<VehicleRef>((handle) => {
        if (!handle) return;
        internalRef.current = handle;
        const forwarded = assignHandle(props.vehicleRef, handle);
        return () => {
            if (internalRef.current === handle) internalRef.current = null;
            if (typeof forwarded === "function") forwarded();
            else assignHandle(props.vehicleRef, null);
        };
    }, [props.vehicleRef]);
    const mountWith = (vehicleRef: VehicleRef): React.JSX.Element => {
        const shared = { ...mount, damageGraceS, enable: !paused && props.enable !== false, vehicleRef, assetCell };
        if (props.asset) return <MountedVehicle {...shared} asset={props.asset} />;
        if (props.bundle) return <BundleVehicle {...shared} bundle={props.bundle} />;
        throw new Error("Kolmo <Vehicle> requires src, bytes, asset, or bundle");
    };
    const mounted = hasWorld && props.bundle
        ? (
            <VehicleRecord
                id={id ?? props.bundle.scene.name ?? "vehicle"}
                label={label ?? id ?? props.bundle.scene.name ?? "Vehicle"}
                bundle={props.bundle}
                vehicleRef={internalRef}
                headlightsOn={headlights}
                defaultPiloted={defaultPiloted}
                bindRef={bindRef}
            >
                {mountWith}
            </VehicleRecord>
        )
        : mountWith(bindRef);
    return (
        <>
            {mounted}
            <VehicleBuoyancy enabled={buoyant} getHandle={getHandle} />
        </>
    );
}

export type { KolmoVehicleHandle, VehicleSeat };
