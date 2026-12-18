import React, { useCallback, useMemo, useRef } from "react";
import type { RapierRigidBody } from "@react-three/rapier";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import { parsedAssetOf } from "./runtime/parsedBundle.ts";
import { ParsedMount } from "./runtime/ParsedMount.tsx";
import { KhrAssembly, type KhrAssemblyHandle } from "./runtime/KhrAssembly.tsx";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { useAssemblyEntity } from "./ecs/index.ts";
import { preserveNearestTextures } from "./textures.ts";
import {
    KolmoAssetBoundary,
    useClonedKhrBundle,
    usePlayBuoyancy,
    usePlayRuntimeSelector,
} from "./playContext.ts";
import { Vehicle } from "./Vehicle.tsx";

const DEFAULT_ORIGIN: [number, number, number] = Object.freeze([0, 0, 0]) as [number, number, number];

export interface PropProps {
    readonly src?: string;
    readonly bundle?: KolmoAssetBundle;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly fixed?: boolean;
    readonly buoyant?: boolean;
    readonly id?: string;
}

function MountedProp({
    bundle,
    position = DEFAULT_ORIGIN,
    rotation,
    quaternion,
    fixed = false,
    buoyant = false,
    id,
}: Omit<PropProps, "src" | "bundle"> & { readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    useMemo(() => preserveNearestTextures(bundle.scene, false), [bundle]);
    const assemblyRef = useRef<RapierRigidBody | null>(null);
    const px = position[0];
    const py = position[1];
    const pz = position[2];
    const stablePos = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    const rx = rotation?.[0];
    const ry = rotation?.[1];
    const rz = rotation?.[2];
    const stableRot = useMemo<[number, number, number] | undefined>(
        () => (rx !== undefined && ry !== undefined && rz !== undefined ? [rx, ry, rz] : undefined),
        [rx, ry, rz],
    );
    const qx = quaternion?.[0];
    const qy = quaternion?.[1];
    const qz = quaternion?.[2];
    const qw = quaternion?.[3];
    const stableQuat = useMemo<[number, number, number, number] | undefined>(
        () => (qx !== undefined && qy !== undefined && qz !== undefined && qw !== undefined ? [qx, qy, qz, qw] : undefined),
        [qx, qy, qz, qw],
    );
    const rootBodyName = useMemo(
        () => bundle.bodies.find((b) => b.joint === null)?.nodeName ?? bundle.bodies[0]?.nodeName ?? "body",
        [bundle],
    );
    const asmEnt = useAssemblyEntity({
        id: id ?? rootBodyName,
        bundle,
        rootBodyName,
        assemblyRef,
        fixed,
        position: stablePos,
    });
    const getRootBody = useCallback(() => assemblyRef.current, []);
    usePlayBuoyancy(buoyant && !fixed, getRootBody);

    const handleAssemblyRef = useCallback(
        (assembly: KhrAssemblyHandle | null) => {
            const h = assembly?.getBody(rootBodyName) ?? null;
            assemblyRef.current = h;
            const cleanup = asmEnt.attachRef(h);
            if (!h) return;
            return () => {
                if (assemblyRef.current === h) assemblyRef.current = null;
                cleanup?.();
            };
        },
        [asmEnt, rootBodyName],
    );

    const propId = id ?? rootBodyName;
    const entityUserData = useMemo(
        () => ({ kolmoEntityKind: "prop" as const, kolmoEntityId: propId }),
        [propId],
    );
    return (
        <group name={`KolmoEntity_prop_${propId}`} userData={entityUserData}>
            <KhrAssembly
                ref={handleAssemblyRef}
                bundle={bundle}
                position={stablePos}
                {...(stableRot ? { rotation: stableRot } : {})}
                {...(stableQuat ? { quaternion: stableQuat } : {})}
                fixedRoot={fixed}
            />
        </group>
    );
}

function ClonedBundleProp(props: Omit<PropProps, "src" | "bundle"> & { readonly raw: KolmoAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedProp {...rest} bundle={bundle} />;
}

function LoadedProp({ src, id, ...rest }: Omit<PropProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const parsed = parsedAssetOf(asset);
    if (parsed && (parsed.bodies.length > 0 || parsed.joints.length > 0)) {
        return (
            <ParsedMount
                asset={parsed}
                position={rest.position}
                rotation={rest.rotation}
                quaternion={rest.quaternion}
                fixed={rest.fixed}
            />
        );
    }
    const bundle = readKolmoBundle(asset);
    return <MountedProp {...rest} id={id ?? src} bundle={bundle} />;
}

export function Prop(props: PropProps): React.JSX.Element {
    const overrideKey = props.id ?? props.src;
    const override = usePlayRuntimeSelector((state) => (overrideKey ? state.bundleOverrides[overrideKey] : undefined));
    const effectiveBundle = override !== undefined ? override : props.bundle;
    if (effectiveBundle) {
        const { bundle: _b, src: _src, fixed, ...rest } = props;
        if (effectiveBundle.wheels.length > 0 || effectiveBundle.propellers.length > 0) {
            return (
                <Vehicle
                    id={overrideKey ?? "prop-vehicle"}
                    label={overrideKey ?? "Wheeled Prop"}
                    bundle={effectiveBundle}
                    position={props.position}
                    rotation={props.rotation}
                    quaternion={props.quaternion}
                    buoyant={props.buoyant}
                />
            );
        }
        return <ClonedBundleProp {...rest} fixed={fixed} raw={effectiveBundle} />;
    }
    if (!props.src) {
        throw new Error(`Kolmo <Prop id="${props.id ?? ""}"> requires either "src" or "bundle".`);
    }
    const { src, bundle: _bundle, ...rest } = props;
    return (
        <KolmoAssetBoundary key={src}>
            <LoadedProp {...rest} src={src} />
        </KolmoAssetBoundary>
    );
}
