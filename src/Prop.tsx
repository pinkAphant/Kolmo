import React, { useCallback, useMemo, useRef } from "react";
import type { KhrAssetBundle } from "@khr3/core";
import { KhrAssembly, useKhrGlb, type KhrAssemblyHandle } from "@khr3/core/react";
import { useAssemblyEntity } from "./ecs/index.ts";
import { preserveNearestTextures } from "./textures.ts";
import { KolmoAssetBoundary, useClonedKhrBundle, usePlay, usePlayBuoyancy } from "./playContext.ts";
import { Vehicle } from "./Vehicle.tsx";

export interface PropProps {
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly fixed?: boolean;
    readonly buoyant?: boolean;
    readonly id?: string;
}

function MountedProp({
    bundle,
    position = [0, 0, 0],
    rotation,
    quaternion,
    fixed = false,
    buoyant = false,
    id,
}: Omit<PropProps, "src" | "bundle"> & { readonly bundle: KhrAssetBundle }): React.JSX.Element {
    useMemo(() => preserveNearestTextures(bundle.scene, false), [bundle]);
    const assemblyRef = useRef<KhrAssemblyHandle | null>(null);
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
        position,
    });
    const getRootBody = useCallback(() => assemblyRef.current?.getBody(rootBodyName) ?? null, [rootBodyName]);
    usePlayBuoyancy(buoyant && !fixed, getRootBody);

    const handleAssemblyRef = useCallback(
        (h: KhrAssemblyHandle | null) => {
            assemblyRef.current = h;
            const cleanup = asmEnt.attachRef(h);
            if (!h) return;
            return () => {
                if (assemblyRef.current === h) assemblyRef.current = null;
                cleanup?.();
            };
        },
        [asmEnt],
    );

    const propId = id ?? rootBodyName;
    return (
        <group name={`KolmoEntity_prop_${propId}`} userData={{ kolmoEntityKind: "prop", kolmoEntityId: propId }}>
            <KhrAssembly
                ref={handleAssemblyRef}
                bundle={bundle}
                position={position}
                {...(rotation ? { rotation } : {})}
                {...(quaternion ? { quaternion } : {})}
                fixedRoot={fixed}
            />
        </group>
    );
}

function ClonedBundleProp(props: Omit<PropProps, "src" | "bundle"> & { readonly raw: KhrAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedProp {...rest} bundle={bundle} />;
}

function LoadedProp({ src, id, ...rest }: Omit<PropProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const bundle = useKhrGlb(src);
    return <MountedProp {...rest} id={id ?? src} bundle={bundle} />;
}

export function Prop(props: PropProps): React.JSX.Element {
    const play = usePlay();
    const overrideKey = props.id ?? props.src;
    const override = overrideKey ? play.bundleOverrides?.[overrideKey] : undefined;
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
        <KolmoAssetBoundary>
            <LoadedProp {...rest} src={src} />
        </KolmoAssetBoundary>
    );
}
