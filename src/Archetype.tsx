import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import type { CadOverrides } from "@khr3/cad";
import type { WorkshopChoices } from "./workshopChoices.ts";
import { getArchetype } from "./archetypes.ts";
import { useStrictModeDispose } from "./playContext.ts";
import { disposeRigBundle } from "./cars/index.ts";
import { Vehicle } from "./Vehicle.tsx";
import { Actor } from "./Actor.tsx";
import { Prop } from "./Prop.tsx";

export interface ArchetypeProps {
    name:string;
    parameters?: CadOverrides;
    choices?: WorkshopChoices;
    id?:string;
    position?:[number,number,number];
    /** Preview in a bare Canvas. Only the preview wrapper rotates, in radians/s. */
    preview?:boolean;
    spin?:number;
}

export function Archetype({name,id=name,position,parameters,choices,preview=false,spin=0}:ArchetypeProps) {
    const entry = getArchetype(name);
    const bundle = useMemo(() => {
        if (entry.kind === "workshop") return entry.build(parameters, choices);
        if (choices) throw new RangeError("CAD drawings accept parameter overrides only");
        return entry.build(parameters);
    }, [entry, parameters, choices]);
    useStrictModeDispose(bundle,disposeRigBundle);
    const turntable = useRef<Group>(null);
    useFrame((_,dt)=>{
        if (turntable.current && spin) turntable.current.rotation.y += dt*spin;
    });
    if (preview) return <group position={position} ref={turntable} dispose={null}>
        <primitive object={bundle.scene}/>
    </group>;
    const props = {id,position,bundle};
    const boat = entry.group==="watercraft";
    const vehicle = ["cars","chassis","recipes","aircraft","space"].includes(entry.group)
        || (boat && bundle.propellers.length>0);
    return <Suspense key={name} fallback={null}>
        {entry.group==="people" ? <Actor position={position} bundle={bundle}/> :
        vehicle ? <Vehicle {...props} label={entry.id} buoyant={boat}/> :
        <Prop {...props} buoyant={boat} fixed={entry.group==="buildings"}/>}
    </Suspense>;
}
