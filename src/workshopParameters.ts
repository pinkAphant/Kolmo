import { z } from "zod";
import { resolveCadMeasurements, type CadOverrides, type CadParamUnit, type KhrCadExpr } from "@khr3/cad";
import { dimensions } from "./workshopDimensions.ts";
import { additionalSettings } from "./workshopSettings.ts";

type Drawing = { group: string; id: string; key: string };
const finite = z.number().finite();
export function inputSchema(entry: Drawing) {
    const key = entry.key;
    const fields = dimensions(entry);
    const settings = Object.fromEntries(additionalSettings(entry.group, entry.id).map(d => [
        d.id, (d.unit === "count" ? finite.int() : finite).min(d.min).max(d.max)
            .meta({ title: d.label, unit: d.unit, default: d.stock }).optional(),
    ]));
    return z.object({ ...settings, ...Object.fromEntries(fields.map(d => [
        d.id, (d.unit === "mm" ? finite.int() : finite).min(d.min).max(d.max).meta({ title: d.label, unit: d.unit, default: d.stock,
            description: d.unit === "ratio" ? d.label + " relative to stock" : d.label, handle: d.id }).optional(),
    ])) }).strict();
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
