import { z } from "zod";
import { resolveCadMeasurements, type CadOverrides, type CadParamUnit, type KhrCadExpr } from "@khr3/cad";
import { drawingAxes, dimensions, surfaceFields, carFieldUnit } from "./workshopDimensions.ts";
import { additionalSettings } from "./workshopSettings.ts";
import { segmentField } from "./cad/roundProp.ts";
import { RANGES, defaultValue, type CarNumericKey } from "./cars/recipeRanges.ts";
import type { VehicleArchetypeId } from "./cars/index.ts";

type Drawing = { group: string; id: string; key: string };
const finite = z.number().finite();
const carHandles = new Set(["roofY", "beltlineY"]);
/** Every numeric recipe field, so a car document is complete without any lookup. */
function carParameters(type: VehicleArchetypeId) {
    const fields: Record<string, z.ZodOptional<z.ZodNumber>> = {};
    for (const key of Object.keys(RANGES) as CarNumericKey[]) {
        if (key === "wheelbaseScale") continue;
        const [min, max] = RANGES[key];
        const unit = carFieldUnit(key);
        fields[key] = (key === "wheelSides" ? finite.int() : finite).min(min).max(max)
            .meta({ ...(carHandles.has(key) && { handle: key }), unit, default: defaultValue(type, key) }).optional();
    }
    for (const {id,unit,min,max,stock,label} of surfaceFields) {
        fields[id] = (unit === "count" ? finite.int() : finite).min(min).max(max)
            .meta({unit, default:stock, title:label}).optional();
    }
    fields.trackM = finite.min(1).max(3).meta({ unit: "m" }).optional();
    fields.frontAxleZ = finite.meta({ unit: "m" }).optional();
    fields.rearAxleZ = finite.meta({ unit: "m" }).optional();
    fields.bodyScaleZ = finite.min(RANGES.wheelbaseScale[0]).max(RANGES.wheelbaseScale[1]).meta({unit:"ratio"}).optional();
    fields.wheelbaseMm = finite.int().positive().meta({unit:"mm",handle:"wheelbaseMm"}).optional();
    if (type === "car-4door-trunk") fields.pillarFromCowlMm = finite.int().positive()
        .meta({unit:"mm",handle:"pillarFromCowlMm"}).optional();
    fields.glassDensity = finite.positive().max(30000).meta({ unit: "kg/m³", default: 2500 }).optional();
    return z.object(fields).strict();
}

export function inputSchema(entry: Drawing) {
    const key = entry.key;
    const fields = dimensions(entry);
    if (entry.group === "chassis") return carParameters(entry.id as VehicleArchetypeId);
    const segments = segmentField(key);
    const settings = Object.fromEntries(additionalSettings(entry.group, entry.id).map(d => [
        d.id, (d.unit === "count" ? finite.int() : finite).min(d.min).max(d.max)
            .meta({ title: d.label, unit: d.unit, default: d.stock }).optional(),
    ]));
    return z.object({ ...settings, ...Object.fromEntries(fields.map(d => [
        d.id, (d.unit === "mm" ? finite.int() : finite).min(d.min).max(d.max).meta({ title: d.label, unit: d.unit, default: d.stock,
            description: d.unit === "ratio" ? d.label + " relative to stock" : d.label, handle: d.id }).optional(),
    ])), ...(segments && { segments: finite.int().min(segments.min).max(segments.max)
        .meta({ title: "Segments", unit: "count", default: segments.stock }).optional() }) }).strict();
}

// Preserve dependencies when opening earlier station-ratio documents.
export function migrateMeasurements({group, id}: Drawing, inputs: CadOverrides) {
    const axes = drawingAxes(group, id);
    const fields = new Map(axes.map(d => [d.legacy!, d]));
    const result: Record<string, KhrCadExpr> = Object.create(null);
    for (const [name, input] of Object.entries(inputs)) {
        const axis = fields.get(name);
        if (axis && Object.hasOwn(inputs, axis.id)) throw new RangeError("Duplicate dimension " + name);
        if (typeof input === "string") {
            const expr = input.replace(/\b[a-zA-Z_]\w*\b/g, token => {
                const d = fields.get(token);
                return d ? `(${d.id} / m(${d.stock}))` : token;
            });
            result[axis?.id ?? name] = axis ? `m(${axis.stock}) * (${expr})` : expr;
        } else if (axis) {
            const ratio = resolveCadMeasurements({ ratio: { unit: "ratio", input } }).ratio;
            result[axis.id] = ratio * axis.stock;
        } else result[name] = input;
    }
    return result;
}

export function resolveMeasurements(entry: Drawing, parameters: CadOverrides) {
    const fields = inputSchema(entry).shape;
    const measurements: Record<string, { unit: CadParamUnit; input: KhrCadExpr }> = Object.create(null);
    for (const id of Object.keys(parameters)) {
        if (!Object.hasOwn(fields, id)) throw new RangeError("Unknown parameter " + id);
    }
    for (const [id, field] of Object.entries(fields)) {
        const meta = field.unwrap().meta();
        const input = Object.hasOwn(parameters, id) ? parameters[id] : meta?.default;
        if (input !== undefined) measurements[id] = { unit: meta?.unit as CadParamUnit, input: input as KhrCadExpr };
    }
    const resolved = resolveCadMeasurements(measurements);
    const values = Object.fromEntries(Object.keys(parameters).map(id => [id, resolved[id]]));
    return values;
}
