import React, { useCallback, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useKhrGlb, type KhrAssetBundle } from "@khr3/core";
import { KhrVehicle, type KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { useVehicleEntity } from "./ecs/index.js";
import { preserveNearestTextures } from "./textures.js";
import {
    KolmoAssetBoundary,
    assignHandle,
    useClonedKhrBundle,
    usePlay,
    usePlayBuoyancy,
} from "./playContext.js";

const _hlBox = new THREE.Box3();
const _hlMeshBox = new THREE.Box3();
const _hlWorldPos = new THREE.Vector3();
const _hlInvRoot = new THREE.Matrix4();

/**
 * Ensures `bundle.scene` carries chassis-parented `THREE.SpotLight` headlights whose `target`
 * objects live inside the chassis hierarchy and aim strictly `+Z` forward (`[±hw*0.7, hh*0.5, hl + 4.0]`).
 */
export function ensureVehicleHeadlights(bundle: KhrAssetBundle): THREE.SpotLight[] {
    bundle.scene.updateMatrixWorld(true);
    const existing: THREE.SpotLight[] = [];
    bundle.scene.traverse((node) => {
        if ((node as THREE.SpotLight).isSpotLight === true) {
            existing.push(node as THREE.SpotLight);
        }
    });

    if (existing.length > 0) {
        for (let i = 0; i < existing.length; i++) {
            const spot = existing[i]!;
            let inScene = false;
            let cur: THREE.Object3D | null = spot.target;
            while (cur) {
                if (cur === bundle.scene) {
                    inScene = true;
                    break;
                }
                cur = cur.parent;
            }
            if (!inScene) {
                spot.target.position.set(spot.position.x, spot.position.y - 0.15, spot.position.z + 4.0);
                bundle.scene.add(spot.target);
            } else if (spot.target.position.z < spot.position.z && spot.target.parent === bundle.scene) {
                spot.target.position.set(spot.position.x, spot.position.y - 0.15, spot.position.z + 4.0);
            } else if (spot.target.parent === spot && spot.target.position.z < 0) {
                spot.target.position.set(0, -0.15, 4.0);
            }
            spot.intensity = Math.max(spot.intensity, 520);
            spot.distance = Math.max(spot.distance || 0, 68);
            spot.decay = 1.35;
            spot.penumbra = Math.max(spot.penumbra, 0.28);
        }
        return existing;
    }

    _hlInvRoot.copy(bundle.scene.matrixWorld).invert();
    let leftPos: THREE.Vector3 | null = null;
    let rightPos: THREE.Vector3 | null = null;
    _hlBox.makeEmpty();

    bundle.scene.traverse((node) => {
        const low = node.name.toLowerCase();
        if (
            !leftPos &&
            (low === "headlight_l" || low === "hl_beam_l" || low === "hl_beam_fl" || low === "hl_l" || low === "lamp_fl")
        ) {
            node.getWorldPosition(_hlWorldPos).applyMatrix4(_hlInvRoot);
            leftPos = _hlWorldPos.clone();
        } else if (
            !rightPos &&
            (low === "headlight_r" || low === "hl_beam_r" || low === "hl_beam_fr" || low === "hl_r" || low === "lamp_fr")
        ) {
            node.getWorldPosition(_hlWorldPos).applyMatrix4(_hlInvRoot);
            rightPos = _hlWorldPos.clone();
        }
        if ((node as THREE.Mesh).isMesh) {
            const mesh = node as THREE.Mesh;
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox) {
                _hlMeshBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).applyMatrix4(_hlInvRoot);
                _hlBox.union(_hlMeshBox);
            }
        }
    });

    const minX = Number.isFinite(_hlBox.min.x) ? _hlBox.min.x : -0.88;
    const maxX = Number.isFinite(_hlBox.max.x) ? _hlBox.max.x : 0.88;
    const minY = Number.isFinite(_hlBox.min.y) ? _hlBox.min.y : -0.32;
    const maxY = Number.isFinite(_hlBox.max.y) ? _hlBox.max.y : 1.12;
    const maxZ = Number.isFinite(_hlBox.max.z) ? _hlBox.max.z : 2.15;
    const hw = Math.max(0.45, (maxX - minX) * 0.5);
    const hh = minY + (maxY - minY) * 0.5;
    const hl = maxZ - 0.02;

    const posL = leftPos ?? new THREE.Vector3(hw * 0.7, hh, hl);
    const posR = rightPos ?? new THREE.Vector3(-hw * 0.7, hh, hl);

    const makeLamp = (name: string, pos: THREE.Vector3): THREE.SpotLight => {
        const spot = new THREE.SpotLight(0xfff6e5, 520, 68, 0.58, 0.28, 1.35);
        spot.name = name;
        spot.position.copy(pos);
        spot.target.name = `${name}_Target`;
        spot.target.position.set(pos.x, pos.y - 0.15, pos.z + 4.0);
        bundle.scene.add(spot.target);
        bundle.scene.add(spot);
        return spot;
    };

    return [makeLamp("Kolmo_Headlight_L", posL), makeLamp("Kolmo_Headlight_R", posR)];
}

export interface VehicleProps {
    readonly id: string;
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    /** Asset origin. The tire crown in that asset is `y = 0`, and that crown is the `ShapeCastWheel` origin. */
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly label?: string;
    readonly buoyant?: boolean;
    readonly headlights?: boolean;
    readonly vehicleRef?: Ref<EcctrlVehicleHandle | null>;
    readonly jointsRef?: Ref<KhrVehicleJointsHandle | null>;
}

const WHEELED_BOOSTER_WATER_CONFIG = Object.freeze({
    airThrustScale: 1,
});

function MountedVehicle({
    id,
    bundle,
    position,
    rotation,
    quaternion,
    label,
    buoyant = false,
    headlights = true,
    vehicleRef: externalVehicleRef,
    jointsRef: externalJointsRef,
}: Omit<VehicleProps, "src" | "bundle"> & { readonly bundle: KhrAssetBundle }): React.JSX.Element {
    const lights = useMemo(() => {
        preserveNearestTextures(bundle.scene, false);
        return ensureVehicleHeadlights(bundle);
    }, [bundle]);
    const vehicleRef = useRef<EcctrlVehicleHandle | null>(null);
    const jointsRef = useRef<KhrVehicleJointsHandle | null>(null);
    const vehEnt = useVehicleEntity({
        id,
        label: label ?? id,
        bundle,
        vehicleRef,
        jointsRef,
        lights,
        headlightsOn: headlights,
    });
    const getBody = useCallback(() => vehicleRef.current?.body ?? null, []);
    const getVehicle = useCallback(() => vehicleRef.current, []);
    usePlayBuoyancy(buoyant, getBody, getVehicle);

    const handleVehicleRef = useCallback(
        (h: EcctrlVehicleHandle | null) => {
            vehicleRef.current = h;
            const c1 = assignHandle(externalVehicleRef, h);
            const c2 = vehEnt.attachRef(h);
            if (!h) return;
            return () => {
                if (vehicleRef.current === h) vehicleRef.current = null;
                c1?.();
                c2?.();
            };
        },
        [externalVehicleRef, vehEnt],
    );

    const handleJointsRef = useCallback(
        (jh: KhrVehicleJointsHandle | null) => {
            jointsRef.current = jh;
            const c1 = assignHandle(externalJointsRef, jh);
            const c2 = vehEnt.attachJointsRef(jh);
            if (!jh) return;
            return () => {
                if (jointsRef.current === jh) jointsRef.current = null;
                c1?.();
                c2?.();
            };
        },
        [externalJointsRef, vehEnt],
    );

    const isWheeledBooster = bundle.wheels.length > 0 && bundle.propellers.length > 0 && !bundle.droneTune;

    return (
        <KhrVehicle
            bundle={bundle}
            vehicleRef={handleVehicleRef}
            jointsRef={handleJointsRef}
            position={position}
            {...(rotation ? { rotation } : {})}
            {...(quaternion ? { quaternion } : {})}
            {...(isWheeledBooster ? { waterConfig: WHEELED_BOOSTER_WATER_CONFIG } : {})}
        />
    );
}

function ClonedBundleVehicle(props: Omit<VehicleProps, "src" | "bundle"> & { readonly raw: KhrAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

function LoadedVehicle(props: Omit<VehicleProps, "src" | "bundle"> & { readonly src: string }): React.JSX.Element {
    const { src, ...rest } = props;
    const bundle = useKhrGlb(src);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    usePlay();
    if (props.bundle) {
        const { bundle, src: _src, ...rest } = props;
        return <ClonedBundleVehicle {...rest} raw={bundle} />;
    }
    if (!props.src) {
        throw new Error(`Kolmo <Vehicle id="${props.id}"> requires either "src" or "bundle".`);
    }
    const { src, bundle: _bundle, ...rest } = props;
    return (
        <KolmoAssetBoundary>
            <LoadedVehicle {...rest} src={src} />
        </KolmoAssetBoundary>
    );
}
