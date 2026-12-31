import type { CadParamUnit, LandmarkHandle } from "@khr3/cad";

export interface Landmark extends LandmarkHandle {
    label: string;
    position: [number, number, number];
}

export interface CadParamDescriptor extends Landmark {
    quantity: "length" | "angle" | "ratio" | "count" | "mass" | "power" | "force" | "density";
    unit: CadParamUnit;
    default: number;
    step: number;
    frame: "asset" | "body";
    datum?: string;
}

export interface CadRecipeSchema {
    key: string;
    parameters: readonly CadParamDescriptor[];
}

export interface WorkstationSchema<Extras extends Record<string, unknown> = Record<string, unknown>> {
    domain: string;
    archetypes: readonly string[];
    extras?: Extras;
}

export function workstationSchema<T extends WorkstationSchema>(schema: T, registry: Iterable<string>): T {
    const known = new Set(registry);
    if (!schema.domain.trim() || !schema.archetypes.length || new Set(schema.archetypes).size !== schema.archetypes.length) {
        throw new RangeError("Expected a domain and distinct archetypes");
    }
    for (const key of schema.archetypes) {
        if (!known.has(key)) throw new RangeError(`Unknown archetype ${key}`);
    }
    return structuredClone(schema);
}
