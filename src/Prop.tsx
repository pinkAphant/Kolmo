import React, { useCallback, useMemo, useRef } from "react";
import type { RapierRigidBody } from "@pinkaphant/react-three-rapier";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import { KhrAssembly } from "@khr3/r3f/assembly";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { useAssemblyEntity } from "./ecs/index.ts";
import { useFrame } from "@react-three/fiber";
import { TransformTrait, VelocityTrait } from "./ecs/traits.ts";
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

    // Rapier may create the root after the assembly imperative handle commits.
    const onBody = useCallback((name: string, body: RapierRigidBody | null) => {
        if (name !== rootBodyName) return;
        assemblyRef.current = body;
        asmEnt.attachRef(body);
    }, [asmEnt, rootBodyName]);

    const transform = useRef({ x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
    const velocity = useRef({ vx: 0, vy: 0, vz: 0, speedKmh: 0 });
    useFrame(() => {
        const body = assemblyRef.current;
        const entity = asmEnt.current;
        if (!entity || !body || !body.isValid()) return;
        const p = body.translation();
        const q = body.rotation();
        const v = body.linvel();
        const pose = transform.current;
        const motion = velocity.current;
        pose.x = p.x;
        pose.y = p.y;
        pose.z = p.z;
        pose.qx = q.x;
        pose.qy = q.y;
        pose.qz = q.z;
        pose.qw = q.w;
        motion.vx = v.x;
        motion.vy = v.y;
        motion.vz = v.z;
        motion.speedKmh = Math.hypot(v.x, v.z) * 3.6;
        entity.set(TransformTrait, pose, false);
        entity.set(VelocityTrait, motion, false);
    });

    const propId = id ?? rootBodyName;
    const entityUserData = useMemo(
        () => ({ kolmoEntityKind: "prop" as const, kolmoEntityId: propId }),
        [propId],
    );
    return (
        <group name={`KolmoEntity_prop_${propId}`} userData={entityUserData}>
            <KhrAssembly
                onBody={onBody}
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
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
    return <ResolvedProp {...rest} id={id ?? src} bundle={bundle} loaded />;
}

function ResolvedProp({ bundle, loaded, ...props }: Omit<PropProps, "src" | "bundle"> & {
    bundle: KolmoAssetBundle;
    loaded?: boolean;
}) {
    if (!props.fixed && (bundle.wheels.length || bundle.propellers.length)) {
        return <Vehicle id={props.id ?? "prop-vehicle"} label={props.id ?? "Powered prop"}
            bundle={bundle} position={props.position} rotation={props.rotation}
            quaternion={props.quaternion} buoyant={props.buoyant} />;
    }
    return loaded ? <MountedProp {...props} bundle={bundle} /> : <ClonedBundleProp {...props} raw={bundle} />;
}

export function Prop(props: PropProps): React.JSX.Element {
    const overrideKey = props.id ?? props.src;
    const override = usePlayRuntimeSelector((state) => (overrideKey ? state.bundleOverrides[overrideKey] : undefined));
    const effectiveBundle = override !== undefined ? override : props.bundle;
    if (effectiveBundle) {
        return <ResolvedProp {...props} id={overrideKey} bundle={effectiveBundle} />;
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
