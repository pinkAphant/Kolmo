import { additionalSettings } from "./workshopSettings.ts";
import { cadValue, convertCadValue } from "@khr3/cad";
import { type CadParamDescriptor, type CadRecipeSchema, type Landmark } from "./cad/workshopSchema.ts";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { personStock } from "./people/bodyArchetypes.ts";

type Dimension = {
    id: string;
    label: string;
    unit: "m" | "mm" | "ratio" | "deg";
    stock: number;
    min: number;
    max: number;
    legacy?: string;
};

function field(
    id: string,
    label: string,
    stock = 1,
    legacy?: string,
    unit: Dimension["unit"] = legacy ? "m" : "ratio",
): Dimension {
    return { id, label, stock, legacy, unit, min: Number((stock * 0.75).toPrecision(15)), max: Number((stock * 1.25).toPrecision(15)) };
}

export function dimensions({ group, id }: { group: string; id: string }): Dimension[] {
    switch (group) {
        case "people":
            return [field("heightM", "Stature (m)", personStock(id).heightM, "sizeScale")];
        default:
            return [];
    }
}

export interface WorkshopParam extends CadParamDescriptor {
    /** Conversion to the version-one generator input. */
    inputPerUnit: number;
}
/** Numeric controls that don't have a unique linear drag axis in the 3D view. */
export type WorkshopSetting = Omit<WorkshopParam, "position" | "tangent">;
export interface WorkshopSchema extends CadRecipeSchema {
    parameters: WorkshopParam[];
    settings?: WorkshopSetting[];
}

function recipeSettings(key: string, values: Record<string, number>): WorkshopSetting[] {
    const settings: WorkshopSetting[] = [];
    function add(id: string, label: string, unit: "mm" | "ratio" | "count", min: number, max: number,
        stock: number, value: number, step = 1) {
        const convert = (n: number) => unit === "mm" ? Math.round(convertCadValue(n, "m", "mm")) : n;
        settings.push({id, label, unit, frame:"asset", quantity:unit === "mm" ? "length" : unit,
            step, inputPerUnit:unit === "mm" ? convertCadValue(1, "mm", "m") : 1, min:convert(min), max:convert(max),
            default:convert(stock), value:convert(value)});
    }
    const [group, id] = key.split("/");
    for (const d of additionalSettings(group,id)) {
        const value = values[d.id] ?? d.stock;
        if (d.unit === "deg" || d.unit === "kg") {
            settings.push({ ...d, quantity:d.unit === "kg" ? "mass" : "angle", frame:"asset", default:d.stock, value: values[d.id] ?? d.stock, inputPerUnit:1 });
        } else add(d.id, d.label, d.unit === "m" ? "mm" : d.unit, d.min, d.max, d.stock, value, d.step);
    }
    return settings;
}

export function workshopControls(schema: WorkshopSchema): (WorkshopParam | WorkshopSetting)[] {
    return [...schema.parameters, ...(schema.settings ?? [])];
}

/** One binding for the inspector, keyboard, pointer and headless authoring API. */
export function constructionSchema(key: string, bundle: KolmoAssetBundle, values: Record<string,number>): WorkshopSchema {
    const parameters: WorkshopParam[] = [];
    const [group,id] = key.split("/");
    function length(h: Landmark, stock: number, mmPerInput: number, datum?: string) {
        const mm = (n:number) => Math.round(n * mmPerInput);
        parameters.push({...h, label:h.label.replace(" (m)", ""), quantity:"length", unit:"mm", step:1,
            frame:"asset", datum, default:mm(stock), value:mm(h.value),
            min: Math.ceil(h.min * mmPerInput - 1e-8), max: Math.floor(h.max * mmPerInput + 1e-8),
            tangent:h.tangent.map(n => n/mmPerInput) as Landmark["tangent"], inputPerUnit:1/mmPerInput });
    }
    for (const field of dimensions({group,id})) {
        const point = bundle.constructionPoints?.[field.id];
        if (!point) throw new Error("Missing construction point " + key + "/" + field.id);
        const h = {...field,...point,value:values[field.id] ?? field.stock};
        if (field.unit === "deg") {
            parameters.push({...h, quantity:"angle",unit:"deg",step:.1,frame:"asset",default:field.stock,inputPerUnit:1});
        } else if (field.unit === "mm") length(h,field.stock,1);
        else length(h,field.stock,1000);
    }
    return {key,parameters,settings:recipeSettings(key, values)};
}

export function workshopEditSchema(schema: WorkshopSchema) {
    return {type:"object", additionalProperties:false, properties:Object.fromEntries(workshopControls(schema).map(p =>
        [p.id,{type:p.unit === "mm" || p.unit === "count" ? "integer" : "number", title:p.label, minimum:p.min,maximum:p.max,
            default:p.default,unit:p.unit,quantity:p.quantity,step:p.step,frame:p.frame,datum:p.datum,
            ...("position" in p && {position:p.position,tangent:p.tangent})}]))};
}

export function workshopPatch(schema: WorkshopSchema, id: string, value: number) {
    const spatial = schema.parameters.find(field => field.id === id);
    const p = spatial ?? schema.settings?.find(field => field.id === id);
    if (!p) throw new RangeError("Unknown CAD parameter " + id);
    cadValue(p, value);
    if (p.unit === "mm" && !Number.isSafeInteger(value)) throw new RangeError("Invalid " + p.id + " (mm)");
    const input = value*p.inputPerUnit;
    return {[id]:Number(input.toPrecision(15))};
}
