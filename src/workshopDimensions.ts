import { profileStocks, segmentField, type ProfileProp } from "./cad/roundProp.ts";
import { ISLAND_PROP_SPECS, isIslandPropId } from "./cad/islandProps.ts";
import { cadValue, type CadParamDescriptor, type CadRecipeSchema, type Landmark } from "@khr3/cad";
import { RANGES, defaultValue } from "./cars/recipeRanges.ts";
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT as carDefaults, type VehicleArchetypeId } from "./cars/garage/vehicleSpecs.ts";
import { applyCarRecipe, type CarRecipe } from "./cars/garage/vehicleBlueprint.ts";
import { resolveArchetypeSpec } from "./cars/garage/vehicleBuilder.ts";
import { DEFAULT_HULL_SHAPE, HULL_SHAPE_RANGES, type IndexedHull } from "./cars/garage/indexedHull.ts";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { defaultBuildingDimensions } from "./buildings/c12Geometries.ts";
import { DEFAULT_PERSON_RECIPE } from "./people/types.ts";
import { DEFAULT_LOADOUT } from "./firearms/weaponSpecs.ts";
import { MELEE_PRESETS } from "./blades/presets.ts";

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
        case "buildings": {
            const d = defaultBuildingDimensions;
            return [
                field("bayWidthM", "Bay (m)", d.bayWidthM, "widthScale"),
                field("foundationDepthM", "Foundation (m)", d.foundationDepthM, "depthScale"),
                id === "starter-pad"
                    ? field("rimWidthM", "Rim (m)", d.rimWidthM, "heightScale")
                    : field("storyHeightM", "Story (m)", d.storyHeightM, "heightScale"),
            ];
        }
        case "watercraft":
            return [
                field("lengthScale", "Length"),
                field("beamScale", "Beam"),
                field(
                    "heightScale",
                    id === "tube" ? "Tube radius" : id.endsWith("board") ? "Thickness" : "Hull depth",
                ),
            ];
        case "space":
        case "aircraft":
            return [
                field("spanScale", id === "helicopter" ? "Rotor span" : id === "quad-drone" ? "Arm span" : "Span"),
                field("lengthScale", "Fuselage"),
            ];
        case "screens":
            return [field("widthScale", "Width"), field("heightScale", "Height"), field("depthScale", "Depth")];
        case "props": {
            if (isIslandPropId(id)) {
                return ISLAND_PROP_SPECS[id].dimsMm.map((d) => ({
                    id: d.id,
                    label: d.label,
                    unit: "mm" as const,
                    stock: d.stockMm,
                    min: d.minMm,
                    max: d.maxMm,
                }));
            }
            const stock = profileStocks[id as ProfileProp];
            const length = (key: string, label: string, value: number) => field(key, label, value, undefined, "m");
            if ("diameterM" in stock) return [
                length("diameterM", "Diameter", stock.diameterM),
                { ...length("boreM", "Bore", stock.boreM), min: id === "arch" ? 0.6 : 0 },
                length("heightM", "Thickness", stock.heightM),
            ];
            const width = length("widthM", "Width", stock.widthM);
            const height = length("heightM", "Height", stock.heightM);
            const depth = length("depthM", "Thickness", stock.depthM);
            if ("openingWidthM" in stock) return [
                width, { ...height, min: 2.4 },
                length("openingWidthM", "Opening width", stock.openingWidthM),
                { ...length("openingHeightM", "Opening height", stock.openingHeightM), max: 2.32 }, depth,
            ];
            return [width, height, length("boreM", "Bore", stock.boreM), depth];
        }
        case "people":
            return [field("heightM", "Stature (m)", DEFAULT_PERSON_RECIPE.heightM, "sizeScale")];
        case "blades":
            return [
                field(
                    "gripLengthM",
                    "Grip (m)",
                    MELEE_PRESETS.find((p) => p.id === id)!.params.gripLength,
                    "sizeScale",
                ),
            ];
        case "firearms":
            return [field("gripRakeDeg", "Rake (°)", DEFAULT_LOADOUT.gripRakeDeg, "sizeScale", "deg")];
        default:
            return [];
    }
}

/** Distances refer to the evaluated cabin and wheel stations, never the display mesh bounds. */
export function carStations(type: VehicleArchetypeId, values: Record<string, number>) {
    const {bodyScaleZ = 1, ...params} = values;
    const recipe: CarRecipe = { ...params, archetype: type, wheelbaseScale: bodyScaleZ };
    const spec = resolveArchetypeSpec(applyCarRecipe(carDefaults, recipe));
    return { cab: spec.cabLenM * bodyScaleZ, rear: spec.axleZList.at(-1)! * bodyScaleZ,
        front: spec.axleZList[0] * bodyScaleZ };
}

export function carInputs(type: VehicleArchetypeId, values: Record<string, number>): CarRecipe {
    const {bodyScaleZ = values.wheelbaseScale ?? 1, pillarFromCowlMm, wheelbaseMm, ...params} = values;
    const result: CarRecipe = {...params, archetype:type, wheelbaseScale:bodyScaleZ};
    if (pillarFromCowlMm !== undefined || wheelbaseMm !== undefined) {
        const {cab, rear} = carStations(type, values);
        if (pillarFromCowlMm !== undefined) {
            const ratio = pillarFromCowlMm / (cab * 1000);
            // The limits themselves can fall between grid points.
            if (pillarFromCowlMm < Math.round(340*cab) || pillarFromCowlMm > Math.round(560*cab))
                throw new RangeError("Pillar outside cabin");
            result.pillarFraction = Math.max(.34, Math.min(.56, ratio));
        }
        if (wheelbaseMm !== undefined) {
            if (params.frontAxleZ !== undefined) throw new RangeError("Duplicate front station");
            result.frontAxleZ = (rear + wheelbaseMm / 1000) / bodyScaleZ;
        }
    }
    return result;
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

function shapeField(id: "roofCrownM" | "hoodCrownM" | "crownSlope" | "waistBowM", label: string) {
    const [min,max] = HULL_SHAPE_RANGES[id];
    return {id,label,min,max,stock:DEFAULT_HULL_SHAPE[id],unit:id === "crownSlope" ? "ratio" : "m"} as const;
}

/** Raw recipe units for both document validation and the editor's unit conversion. */
export const surfaceFields = [
    shapeField("roofCrownM", "Roof crown"),
    shapeField("hoodCrownM", "Hood crown"),
    shapeField("crownSlope", "Edge tangent"),
    shapeField("waistBowM", "Side bow"),
    { id:"panelSmoothing", label:"Panel smoothing", unit:"ratio", min:0, max:1, stock:0 },
    { id:"hullLod", label:"Hull resolution", unit:"count", min:1, max:4, stock:1 },
] as const;

function recipeSettings(key: string, values: Record<string, number>, hull?: IndexedHull): WorkshopSetting[] {
    const settings: WorkshopSetting[] = [];
    function add(id: string, label: string, unit: "mm" | "ratio" | "count", min: number, max: number,
        stock: number, value: number, step = 1) {
        const convert = (n: number) => unit === "mm" ? Math.round(1000 * n) : n;
        settings.push({id, label, unit, frame:"asset", quantity:unit === "mm" ? "length" : unit,
            step, inputPerUnit:unit === "mm" ? .001 : 1, min:convert(min), max:convert(max),
            default:convert(stock), value:convert(value)});
    }
    if (hull) {
        for (const {id,label,min,max,stock,unit} of surfaceFields) {
            const current = id === "panelSmoothing" || id === "hullLod" ? values[id] ?? stock : hull.shape[id];
            add(id, label, unit === "m" ? "mm" : unit, min, max, stock, current, unit === "ratio" ? .01 : 1);
        }
    }
    const segments = segmentField(key);
    if (segments) add("segments", "Segments", "count", segments.min, segments.max, segments.stock,
        values.segments ?? segments.stock);
    return settings;
}

export function workshopControls(schema: WorkshopSchema): (WorkshopParam | WorkshopSetting)[] {
    return [...schema.parameters, ...(schema.settings ?? [])];
}

/** One binding for the inspector, keyboard, pointer and headless authoring API. */
export function constructionSchema(key: string, bundle: KolmoAssetBundle, values: Record<string,number>,
    hull?: IndexedHull): WorkshopSchema {
    const parameters: WorkshopParam[] = [];
    const [group,id] = key.split("/");
    function length(h: Landmark, stock: number, mmPerInput: number, datum?: string) {
        const mm = (n:number) => Math.round(n * mmPerInput);
        parameters.push({...h, label:h.label.replace(" (m)", ""), quantity:"length", unit:"mm", step:1,
            frame:"asset", datum, default:mm(stock), value:mm(h.value),
            min: Math.ceil(h.min * mmPerInput - 1e-8), max: Math.floor(h.max * mmPerInput + 1e-8),
            tangent:h.tangent.map(n => n/mmPerInput) as Landmark["tangent"], inputPerUnit:1/mmPerInput });
    }
    if (hull) {
        const type = id as VehicleArchetypeId;
        const s = bundle.scene.userData.cadStations;
        for (const name of ["roofY","beltlineY"] as const) {
            const stock = defaultValue(type,name);
            const roof = name === "roofY";
            const [min,max] = RANGES[name];
            length({id:name, label:roof ? "Roof" : "Belt", min,max,
                value: roof ? values.roofY ?? stock : s.beltFromGround,
                position: roof ? [s.roofX,s.roof,s.roofZ] : [s.side,s.belt,s.zCowl],
                tangent:[0,1,0]}, stock,1000,"Ground before suspension lift");
        }
        const {frontAxleZ, rearAxleZ, panelThicknessM} = hull.spec;
        const [front,rear] = ARCHETYPE_SPECS[type].axleZList;
        const radius = hull.arches[0]?.r ?? hull.frame.wheelRadius;
        length({id:"wheelbaseMm",label:"Wheelbase", value:frontAxleZ-rearAxleZ,
            min:2*radius+panelThicknessM, max:hull.planes.zFront-radius-rearAxleZ,
            position:[s.side,s.hub,frontAxleZ], tangent:[0,0,1]},front-rear,1000,"Rear axle");
        parameters.at(-1)!.inputPerUnit = 1;
        if (type === "car-4door-trunk") {
            length({id:"pillarFromCowlMm", label:"Pillar", value:Math.round((s.zCowl-s.zDoorRear)*1000),
                min:Math.round(s.cab*340), max:Math.round(s.cab*560),
                position:[s.side,s.belt,s.zDoorRear], tangent:[0,0,-.001]}, Math.round(s.cab*440),1,"Cowl toward rear");
        }
    } else for (const field of dimensions({group,id})) {
        const point = bundle.constructionPoints?.[field.id];
        if (!point) throw new Error("Missing construction point " + key + "/" + field.id);
        const h = {...field,...point,value:values[field.id] ?? field.stock};
        if (field.unit === "deg") {
            parameters.push({...h, quantity:"angle",unit:"deg",step:.1,frame:"asset",default:field.stock,inputPerUnit:1});
        } else if (field.unit === "mm") length(h,field.stock,1);
        else if (field.unit === "m") length(h,field.stock,1000);
        else {
            // Construction points describe full spans via a half-section, or a single
            // offset from a fixed datum (deck, bottom, or fuselage origin).
            const single = field.id === "heightScale" && !(group === "watercraft" && id.endsWith("board"))
                || field.id === "lengthScale" && group !== "screens" && !id.endsWith("board") && id !== "tube";
            const span = point.stockLengthM ?? Math.hypot(...point.tangent) * (single ? 1 : 2);
            const datum = single && field.id === "lengthScale" && !point.stockLengthM ? "Origin to nose" : undefined;
            length({...h, label:datum ? (group === "watercraft" ? "Bow reach" : "Nose reach") : h.label},
                field.stock, span*1000,datum);
        }
    }
    return {key,parameters,settings:recipeSettings(key, values, hull)};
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
    if (spatial) cadValue(spatial,value);
    else if (!Number.isFinite(value) || value < p.min || value > p.max ||
        ((p.unit === "mm" || p.unit === "count") && !Number.isSafeInteger(value)))
        throw new RangeError("Invalid " + p.id + " (" + p.unit + ")");
    const input = value*p.inputPerUnit;
    return {[id]:Number(input.toPrecision(15))};
}
