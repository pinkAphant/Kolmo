import { Suspense, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Group } from "three";
import type { CadOverrides } from "@khr3/cad";
import type { WorkshopChoices } from "./workshopChoices.ts";
import { compileAssetRecipe, type AssetInput } from "./assetRecipe.ts";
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
    if (entry.kind === "cad" && choices) throw new RangeError("CAD drawings accept parameter overrides only");
    const recipe = useMemo(()=>({archetype:name, ...(parameters && {parameters}), ...(choices && {choices})}),
        [name,parameters,choices]);
    return <RecipeAsset {...{recipe,id,position,preview,spin}}/>;
}

export type RecipeAssetProps = Pick<ArchetypeProps,"id"|"position"|"preview"|"spin"> & {
    recipe: AssetInput;
    schema?: string;
};

/** A stock key, YAML, an edited recipe and a full drawing use the same compiler. */
export function RecipeAsset({recipe,schema,id,position,preview=false,spin=0}:RecipeAssetProps) {
    const result = useMemo(()=>compileAssetRecipe(recipe,schema),[recipe,schema]);
    const {bundle} = result;
    const name = result.kind==="workshop" ? result.document.key : result.archetype ?? result.document.name;
    const group = result.kind==="workshop" ? getArchetype(result.document.key).group : undefined;
    useStrictModeDispose(bundle,disposeRigBundle);
    const turntable = useRef<Group>(null);
    useFrame((_,dt)=>{
        if (turntable.current && spin) turntable.current.rotation.y += dt*spin;
    });
    if (preview) return <group position={position} ref={turntable} dispose={null}>
        <primitive object={bundle.scene}/>
    </group>;
    const props = {id:id ?? name,position,bundle};
    const boat = group==="watercraft";
    const vehicle = bundle.wheels.length>0 || bundle.propellers.length>0;
    return <Suspense key={name} fallback={null}>
        {group==="people" ? <Actor position={position} bundle={bundle}/> :
        vehicle ? <Vehicle {...props} label={name} buoyant={boat}/> :
        <Prop {...props} buoyant={boat} fixed={group==="buildings"}/>}
    </Suspense>;
}
