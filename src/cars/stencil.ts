import { RANGES, defaultValue, rng, type CarNumericKey } from "./recipeRanges.ts";
import type { CarRecipe } from "./garage/vehicleBlueprint.ts";
import { ARCHETYPE_SPECS, type VehicleArchetypeId } from "./garage/vehicleSpecs.ts";

export type CarMeasurements = Partial<Record<CarNumericKey, number>>;
export interface CarStencil {
    version: 2;
    archetype: VehicleArchetypeId;
    count: number;
    fields: CarNumericKey[];
    mean: number[];
    covariance: number[][];
}

function clip(key: CarNumericKey, x: number) {
    if (!Number.isFinite(x)) throw new Error("Invalid measurement: " + key);
    const [lo, hi] = RANGES[key];
    return Math.min(hi, Math.max(lo, key === "wheelSides" ? Math.round(x) : x));
}

function archetypeOf(archetype: VehicleArchetypeId) {
    if (!Object.hasOwn(ARCHETYPE_SPECS, archetype)) throw new RangeError("Unknown archetype " + archetype);
    return archetype;
}

/** Fit a Gaussian in native recipe units. Unobserved dimensions retain the archetype defaults. */
export function trainCarStencil(archetype: VehicleArchetypeId, examples: readonly CarRecipe[]): CarStencil {
    archetypeOf(archetype);
    if (!examples.length) throw new Error("Provide at least one example");
    for (const row of examples) {
        if (!row || row.gene !== undefined || row.archetype !== archetype)
            throw new Error("Use expanded recipes with the same archetype");
    }
    const fields = (Object.keys(RANGES) as CarNumericKey[]).filter(k => examples.some(r => r[k] !== undefined));
    if (!fields.length) throw new Error("No numeric measurements");
    const rows = examples.map(r => fields.map(k => clip(k, r[k] ?? defaultValue(archetype, k))));
    const count = rows.length;
    const mean = fields.map((_, i) => rows.reduce((s, r) => s + r[i], 0) / count);
    const covariance = fields.map((_, i) => fields.map((_, j) =>
        rows.reduce((s, r) => s + (r[i] - mean[i]) * (r[j] - mean[j]), 0) / count));
    return { version: 2, archetype, count, fields, mean, covariance };
}

/** Sequential Gaussian conditioning, then seeded sampling. Works with singular covariance. */
export function sampleCarStencil(model: CarStencil, seed: number, pins: CarMeasurements = {}): CarRecipe {
    const { fields, archetype } = model;
    if (model.version !== 2 || !Object.hasOwn(ARCHETYPE_SPECS, archetype) || !Number.isFinite(seed)
        || fields.length > Object.keys(RANGES).length || fields.some(k => !Object.hasOwn(RANGES, k)))
        throw new Error("Invalid stencil or seed");
    const recipe: CarRecipe = { archetype };
    const random = rng(seed);
    const m = model.mean.slice();
    const c = model.covariance.map(row => row.slice());
    function observe(i: number, value: number) {
        const variance = c[i][i];
        const residual = value - m[i];
        if (variance > 1e-10) {
            const row = c[i].slice();
            for (let j = 0; j < fields.length; j++) {
                const gain = row[j] / variance;
                m[j] += residual * gain;
                for (let k = 0; k < fields.length; k++) c[j][k] -= gain * row[k];
            }
        }
        recipe[fields[i]] = value;
    }
    for (const k of Object.keys(pins) as CarNumericKey[]) {
        if (!Object.hasOwn(RANGES, k)) throw new Error("Unknown pin " + k);
        const value = clip(k, pins[k]!);
        const i = fields.indexOf(k);
        if (i < 0) recipe[k] = value;
        else observe(i, value);
    }
    fields.forEach((key, i) => {
        if (Object.hasOwn(pins, key)) return;
        const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
        observe(i, clip(key, m[i] + z * Math.sqrt(Math.max(0, c[i][i]))));
    });
    return fitStations(archetype, recipe, pins);
}

/** An edit is deterministic. Only generating a variation samples the distribution. */
export function editCarDimensions(base: CarRecipe, edits: CarMeasurements): CarRecipe {
    if (!base.archetype) throw new Error("Recipe needs an archetype");
    const archetype = archetypeOf(base.archetype);
    const recipe = { ...base };
    for (const key of Object.keys(edits) as CarNumericKey[]) {
        if (!Object.hasOwn(RANGES, key)) throw new Error("Unknown dimension " + key);
        recipe[key] = clip(key, edits[key]!);
    }
    return edits.lengthM === undefined ? recipe : fitStations(archetype, recipe, edits);
}

function fitStations(archetype: VehicleArchetypeId, recipe: CarRecipe, pins: CarMeasurements) {
    // Kolmo applies the three station lengths after lengthM. Fit free stations
    // proportionally, respecting their individual bounds and any fixed stations.
    const stations = ["hoodLenM", "cabLenM", "rearLenM"] as const;
    const free = stations.filter(k => !Object.hasOwn(pins, k));
    const size = (k: typeof stations[number]) => recipe[k] ?? defaultValue(archetype, k);
    const total = (scale: number) => stations.reduce((sum, k) =>
        sum + clip(k, size(k) * (free.includes(k) ? scale : 1)), 0);
    const target = recipe.lengthM ?? total(1);
    if (pins.lengthM !== undefined && (target < total(0) - 1e-8 || target > total(10) + 1e-8))
        throw new Error("Pinned sections cannot fit the requested length");
    let low = 0, high = 10;
    for (let n = 0; n < 40; n++) {
        const mid = (low + high) / 2;
        if (total(mid) < target) low = mid;
        else high = mid;
    }
    recipe.lengthM = Math.round(total(high) * 1e8) / 1e8;
    for (const key of free) recipe[key] = clip(key, size(key) * high);
    return recipe;
}
