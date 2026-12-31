/**
 * Numeric recipe fields, their legal ranges and the value the compiler uses when a recipe leaves
 * a field unset. Everything here comes from the six archetype specs and the parameter table.
 */
import { PICKUP_PARAMS } from "./garage/vehicleBlueprint.ts";
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT, type VehicleArchetypeId } from "./garage/vehicleSpecs.ts";

export type CarNumericKey =
    | "lengthM" | "widthM" | "chassisBottomY" | "beltlineY" | "roofY"
    | "hoodLenM" | "cabLenM" | "rearLenM"
    | "hoodSlopeDeg" | "windshieldDeg" | "backlightDeg" | "tumblehomeDeg" | "approachDeg" | "departureDeg"
    | "noseTaperRatio" | "tailTaperRatio" | "rockerTuckM" | "trunkSlopeDeg" | "tailRakeDeg"
    | "wheelbaseScale" | "trackScale" | "rideHeightM" | "suspensionTravelM"
    | "tireRadius" | "tireWidth" | "wheelSides"
    | "engineHp" | "baseMassKg";

/** Legal range for every numeric key, from the engine's parameter table plus mass and power bounds. */
export const RANGES: Record<CarNumericKey, readonly [number, number]> = (() => {
    const out: Partial<Record<CarNumericKey, readonly [number, number]>> = {
        tireRadius: [0.24, 0.6],
        tireWidth: [0.14, 0.42],
        wheelSides: [5, 64],
        engineHp: [40, 1600],
        baseMassKg: [500, 4200],
    };
    for (const def of PICKUP_PARAMS) {
        if (def.key.startsWith("wheelPuck.")) continue;
        out[def.key as CarNumericKey] = [def.min, def.max];
    }
    return out as Record<CarNumericKey, readonly [number, number]>;
})();

/** Value the compiler uses when a recipe leaves `key` unset. */
export function defaultValue(archetype: VehicleArchetypeId, key: CarNumericKey): number {
    if (!Object.hasOwn(ARCHETYPE_SPECS, archetype)) throw new RangeError(`Unknown vehicle archetype "${archetype}"`);
    const spec = ARCHETYPE_SPECS[archetype] as unknown as Record<string, number | undefined>;
    switch (key) {
        case "tireRadius": return DEFAULT_LOADOUT.wheelPuck.radius;
        case "tireWidth": return DEFAULT_LOADOUT.wheelPuck.width;
        case "wheelSides": return DEFAULT_LOADOUT.wheelPuck.sides;
        case "wheelbaseScale":
        case "trackScale":
        case "rideHeightM":
        case "suspensionTravelM":
            return DEFAULT_LOADOUT[key];
        default: {
            const fromSpec = spec[key];
            if (typeof fromSpec === "number") return fromSpec;
            const def = PICKUP_PARAMS.find((p) => p.key === key);
            if (!def) throw new Error(`No default for ${key} on ${archetype}`);
            return def.default;
        }
    }
}

/** Deterministic 32-bit PRNG (mulberry32). */
export function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
