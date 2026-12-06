import React, { useMemo, useRef } from "react";
import { KhrAssembly, useKhrGlb, type KhrAssemblyHandle } from "@khr3/core";
import { useAssemblyEntity } from "./ecs/index.js";
import { useClonedKhrBundle, usePlay, usePlayBuoyancy } from "./playContext.js";

export interface PropProps {
    readonly src: string;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly fixed?: boolean;
    readonly buoyant?: boolean;
    readonly id?: string;
}

export function Prop({
    src,
    position = [0, 0, 0],
    rotation,
    fixed = false,
    buoyant = false,
    id,
}: PropProps): React.JSX.Element {
    usePlay();
    const raw = useKhrGlb(src);
    const bundle = useClonedKhrBundle(raw);
    const assemblyRef = useRef<KhrAssemblyHandle | null>(null);
    const rootBodyName = useMemo(
        () => bundle.bodies.find((b) => b.joint === null)?.nodeName ?? bundle.bodies[0]?.nodeName ?? "body",
        [bundle],
    );
    const asmEnt = useAssemblyEntity({
        id: id ?? src,
        bundle,
        rootBodyName,
        assemblyRef,
        fixed,
        position,
    });
    usePlayBuoyancy(buoyant && !fixed, () => assemblyRef.current?.getBody(rootBodyName) ?? null);
    return (
        <KhrAssembly
            ref={(h) => {
                assemblyRef.current = h;
                return asmEnt.attachRef(h);
            }}
            bundle={bundle}
            position={position}
            {...(rotation ? { rotation } : {})}
            fixedRoot={fixed}
        />
    );
}
