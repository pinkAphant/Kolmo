import { choiceSchema, type WorkshopChoices } from "./workshopChoices.ts";
export type { WorkshopChoices } from "./workshopChoices.ts";
import { inputSchema, migrateMeasurements, resolveMeasurements } from "./workshopParameters.ts";
import { convertCadValue, type CadParamUnit, type KhrCadExpr } from "@khr3/cad";
import { panelPartitions } from "@khr3/cad/drawing";
import { applyAssemblyEdits, placeAssemblySockets, solidVolume } from "@khr3/cad/mechanics";
export { solidVolume };
import { Mesh, type Object3D } from "three";
import { wheelExtras } from "./cad/vehicleGlb.ts";
import { workstationSchema, type WorkstationSchema } from "./cad/workshopSchema.ts";
import { z } from "zod";
import { drawingAxes, dimensions, constructionSchema, carStations, workshopPatch, type WorkshopSchema } from "./workshopDimensions.ts";
import { carFitPoints, FIT_VIEWS, type FitProjection } from "./cars/fitting.ts";
import { KOLMO_ARCHETYPES, getWorkshopArchetype } from "./archetypes.ts";
import {
    disposeRigBundle,
    type VehicleArchetypeId,
} from "./cars/index.ts";
import { type CarNumericKey } from "./cars/recipeRanges.ts";
import { computeAssemblyMassAndCom } from "@khr3/cad/mechanics";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import { DOMAIN_NAMES } from "./assetDomains.ts";

export { workshopEditSchema, workshopPatch, workshopControls, type WorkshopParam, type WorkshopSetting, type WorkshopSchema } from "./workshopDimensions.ts";
export { carFitPoints, FIT_VIEWS, type FitPoint, type FitView, type FitProjection } from "./cars/fitting.ts";

const keys = KOLMO_ARCHETYPES.map((a) => a.key);
function domain(id: keyof typeof DOMAIN_NAMES, groups: string[], initial?: string) {
    const entries = KOLMO_ARCHETYPES.filter((a) => groups.includes(a.group)).map((a) => a.key);
    if (!entries.length) return [];
    return [[id, workstationSchema(
        { domain: DOMAIN_NAMES[id], archetypes: initial ? [initial, ...entries.filter((k) => k !== initial)] : entries },
        keys,
    )] as const];
}
// A domain has a Workshop station while the Workshop still builds some of its assets. CAD schemas open in the CAD editor.
const stations = Object.fromEntries([
    ...domain("garage", ["chassis"], "chassis/car-4door-trunk"),
    ...domain("aviation", ["aircraft", "space"]),
    ...domain("marine", ["watercraft"], "watercraft/tug"),
    ...domain("architecture", ["buildings", "c12"]),
    ...domain("equipment", ["firearms", "blades"]),
    ...domain("screens", ["screens"]),
    ...domain("people", ["people"]),
]);

export type WorkshopId = keyof typeof DOMAIN_NAMES;
export const WORKSTATIONS: Partial<Record<WorkshopId, WorkstationSchema>> = stations;

const finite = z.number().finite();
const unit = finite.min(0).max(1);
const extrasObject = z.record(z.string(), z.json());
const editableWheel = wheelExtras
    .pick({
        springK: true,
        dampingC: true,
        staticSag: true,
        maxSteeringAngle: true,
        driveTorqueWeight: true,
        rollingResistanceCoef: true,
        wheelDensity: true,
        steerInvert: true,
        driveInvert: true,
        latFrictionEllipseScale: true,
        relaxLngRate: true,
        relaxLatRate: true,
    })
    .extend({
        tireGripFactor: finite.positive().max(10),
        travel: finite.positive().max(5),
        maxBrakeTorque: finite.min(0).max(50000),
    })
    .partial()
    .strict();
function choicesFor(key: string) {
    const {group,id} = getWorkshopArchetype(key);
    return choiceSchema(group, id);
}
export function workshopOptions(key: string) {
    const { properties } = z.toJSONSchema(choicesFor(key));
    return Object.entries(properties ?? {}).map(([id, raw]) => {
        const field = raw as { type?: string, enum?: string[] };
        return { id, label: id.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase()),
            type: field.type, options: field.enum };
    });
}
/** Authoring units and admissible input bounds before display conversion. */
export function workshopParameterSchema(key: string) {
    return z.toJSONSchema(parametersFor(key));
}

function parametersFor(key: string) {
    return inputSchema(getWorkshopArchetype(key));
}

function migrateDrawingInputs(key: string, parameters: Record<string, KhrCadExpr>) {
    return migrateMeasurements(getWorkshopArchetype(key), parameters);
}

function resolveInputs(key: string, parameters: Record<string, unknown>) {
    return resolveMeasurements(getWorkshopArchetype(key), parameters as Record<string, KhrCadExpr>);
}

const docSchema = z.object({
    version: z.literal(1),
    key: z.string(),
    domain: z.string(),
    extras: z.record(z.string(), z.json()),
    parameters: z.record(z.string(), finite),
    expressions: z.record(z.string(), z.string().min(1)).optional(),
    displayUnits: z.record(z.string(), z.string()).optional(),
    /** Non-numeric construction inputs, such as finish or drivetrain. */
    choices: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
    nodeExtras: z.record(z.string(), extrasObject).optional(),
    wheels: z.record(z.string(), editableWheel).optional(),
    sockets: z.record(z.string(), z.tuple([finite, finite, finite])).optional(),
    materials: z
        .record(
            z.string(),
            z
                .object({ density: finite.positive(), friction: finite.min(0).max(3), restitution: unit })
                .partial()
                .strict(),
        )
        .optional(),
    joints: z.record(
        z.string(),
        z
            .object({
                fraction: unit,
                stiffness: finite.min(0).max(10000),
                damping: finite.min(0).max(1000),
                travel: unit.positive(),
                velocity: finite.min(-10).max(10),
            })
            .partial()
            .strict(),
    ),
    reference: z
        .object({
            name: z.string(),
            sourceId: z.string().uuid().optional(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
            scale: finite.positive(),
            yaw: finite,
            pitch: finite.optional(),
            roll: finite.optional(),
            offset: z.tuple([finite, finite, finite]),
        })
        .optional(),
});
export type WorkshopDocument = z.infer<typeof docSchema>;
/** Generate a constrained document schema from the same fields the editor parses. */
export function workshopJsonSchema(station: WorkstationSchema, key?: string) {
    const schema = workstationSchema(station, keys);
    if (key && !schema.archetypes.includes(key)) throw new RangeError("Archetype outside station");
    const entries = key ? [key] : schema.archetypes;
    const result = z.toJSONSchema(
        docSchema
            .extend({
                domain: z.literal(schema.domain),
                key: key ? z.literal(key) : z.enum([...schema.archetypes]),
                choices: entries.length === 1 ? choicesFor(entries[0]).optional() : docSchema.shape.choices,
                parameters: entries.length === 1 ? parametersFor(entries[0]) : docSchema.shape.parameters,
            })
            .strict(),
    );
    if (entries.length > 1) {
        result.allOf = entries.map(id => ({
            if: { properties: { key: { const: id } } },
            then: { properties: { parameters: z.toJSONSchema(parametersFor(id)), choices: z.toJSONSchema(choicesFor(id)) } },
        }));
    }
    return result;
}

export function parseWorkshop(value: unknown): WorkshopDocument {
    const doc = docSchema.parse(value);
    const entry = getWorkshopArchetype(doc.key);
    if (doc.expressions) {
        doc.expressions = migrateDrawingInputs(doc.key, doc.expressions) as Record<string, string>;
    }
    for (const axis of drawingAxes(entry.group, entry.id)) {
        if (doc.displayUnits?.[axis.legacy!] === "ratio") delete doc.displayUnits[axis.legacy!];
    }
    // Normalize version-one ratio fields once, before a document enters history.
    for (const field of dimensions(entry)) {
        const alias = field.legacy;
        if (!alias || !Object.hasOwn(doc.parameters, alias)) continue;
        if (Object.hasOwn(doc.parameters, field.id)) throw new RangeError("Duplicate dimension " + alias);
        doc.parameters[field.id] = doc.parameters[alias] * field.stock;
        delete doc.parameters[alias];
    }
    if (entry.group === "chassis") {
        const p = doc.parameters;
        const type = entry.id as VehicleArchetypeId;
        if (p.wheelbaseScale !== undefined) {
            if (p.bodyScaleZ !== undefined || p.wheelbaseMm !== undefined) throw new RangeError("Duplicate wheelbase");
            // Old files stretched the entire body. Retain this as a separate longitudinal scale.
            p.bodyScaleZ = p.wheelbaseScale;
            delete p.wheelbaseScale;
        }
        if (p.pillarFraction !== undefined) {
            if (p.pillarFromCowlMm !== undefined) throw new RangeError("Duplicate pillar");
            const fraction = finite.min(.34).max(.56).parse(p.pillarFraction);
            if (type === "car-4door-trunk")
                p.pillarFromCowlMm = Math.round(carStations(type,p).cab * fraction * 1000);
            delete p.pillarFraction;
        }
    }
    if (doc.expressions) {
        doc.parameters = resolveInputs(doc.key, { ...doc.parameters, ...doc.expressions });
    }
    const schema = parametersFor(doc.key);
    for (const [id, unit] of Object.entries(doc.displayUnits ?? {})) {
        const field = (schema.shape as Record<string, z.ZodOptional<z.ZodNumber>>)[id];
        if (!Object.hasOwn(schema.shape, id)) throw new RangeError("Unknown display field " + id);
        convertCadValue(1, unit as CadParamUnit, field.unwrap().meta()?.unit as CadParamUnit);
    }
    schema.parse(doc.parameters);
    choicesFor(doc.key).parse(doc.choices ?? {});
    const station = Object.values(WORKSTATIONS).find((s) => s.domain === doc.domain);
    if (station && !station.archetypes.includes(doc.key)) throw new RangeError("Archetype outside station");
    return doc;
}
/** Initial values supplied by the caller. The selected entry constrains the allowed subset. */
export type WorkshopParameters = Partial<Record<
    | CarNumericKey | "trackM" | "pillarFromCowlMm" | "bodyScaleZ" | "wheelbaseMm" | "frontAxleZ" | "rearAxleZ" | "pillarFraction" | "glassDensity" | "crownSlope" | "waistBowM" | "roofCrownM" | "hoodCrownM" | "hullLod" | "panelSmoothing"
    | "sillM" | "bayWidthM" | "foundationDepthM" | "storyHeightM" | "rimWidthM"
    | "lengthM" | "beamM" | "spanM" | "hullDepthM" | "tubeRadiusM" | "thicknessM"
    | "lengthScale" | "spanScale" | "beamScale" | "widthScale" | "depthScale" | "heightScale"
    | "diameterM" | "boreM" | "segments" | "widthM" | "depthM" | "openingWidthM" | "openingHeightM"
    | import("./workshopSettings.ts").AdditionalKey
    | "gripLengthM" | "gripRakeDeg" | "heightM" | "sizeScale", number>>;

export function newWorkshop(
    station: WorkstationSchema,
    key = station.archetypes[0],
    parameters: WorkshopParameters = {},
    choices?: WorkshopChoices,
) {
    const schema = workstationSchema(station, keys);
    if (!schema.archetypes.includes(key)) throw new RangeError("Archetype outside station");
    return parseWorkshop({
        version: 1,
        domain: schema.domain,
        key,
        extras: schema.extras ?? {},
        parameters,
        ...(choices && { choices }),
        joints: {},
    });
}


const recipeInput = docSchema.pick({
    extras:true, joints:true, wheels:true, sockets:true, nodeExtras:true, materials:true, reference:true,
}).partial().extend({
    archetype: z.string(),
    parameters: z.record(z.string(), z.union([
        finite, z.string().min(1), z.object({ value: finite, unit: z.string() }).strict(),
    ])).optional(),
    choices: docSchema.shape.choices,
}).strict();

/** Resolve author measurements against the same field definitions used for editing.
 * Bare values use the field unit. Expressions may refer to stock or overridden fields.
 */
export function workshopRecipe(input: unknown): WorkshopDocument {
    const { archetype, parameters: supplied = {}, choices, ...edits } = recipeInput.parse(input);
    const parameters = migrateDrawingInputs(archetype, supplied as Record<string, KhrCadExpr>) as typeof supplied;
    const station = Object.values(WORKSTATIONS).find(s => s.archetypes.includes(archetype));
    if (!station) throw new RangeError("Unknown workshop archetype " + archetype);
    const expressions: Record<string, string> = {};
    const displayUnits: Record<string, string> = {};
    for (const [id, input] of Object.entries(parameters)) {
        if (typeof input === "string") expressions[id] = input;
        if (typeof input === "object") displayUnits[id] = input.unit;
    }
    const values = resolveInputs(archetype, parameters);
    return {
        ...newWorkshop(station, archetype, values, choices), ...edits,
        ...(Object.keys(expressions).length && { expressions }),
        ...(Object.keys(displayUnits).length && { displayUnits }),
    };
}

/** Keep only authored inputs and nonempty edits in the portable recipe. */
export function toWorkshopRecipe(doc: WorkshopDocument) {
    const {parameters, choices} = workshopInputs(doc);
    const {extras, joints, wheels, sockets, nodeExtras, materials, reference} = doc;
    const fields = {parameters, choices, extras, joints, wheels, sockets, nodeExtras, materials, reference};
    return {archetype:doc.key, ...Object.fromEntries(Object.entries(fields)
        .filter(([, value]) => value && Object.keys(value).length))};
}

/** Author-facing inputs, including expressions and the author's chosen display units. */
export function workshopInputs(doc: WorkshopDocument) {
    const fields = parametersFor(doc.key).shape;
    const parameters = Object.fromEntries(Object.entries(doc.parameters).map(([id, value]) => {
        if (doc.expressions?.[id]) return [id, doc.expressions[id]];
        const unit = doc.displayUnits?.[id] as CadParamUnit | undefined;
        if (!unit) return [id, value];
        const source = (fields as Record<string, z.ZodOptional<z.ZodNumber>>)[id].unwrap().meta()?.unit as CadParamUnit;
        return [id, { value: convertCadValue(value, source, unit), unit }];
    }));
    return { parameters, ...(doc.choices && { choices: doc.choices }) };
}

/** Replace construction inputs while retaining independent component and gameplay edits. */
export function replaceWorkshopInputs(doc: WorkshopDocument, input: unknown): WorkshopDocument {
    const data = recipeInput.pick({ parameters:true, choices:true }).parse(input);
    const next = workshopRecipe({ ...data, archetype: doc.key });
    const { parameters, choices, expressions, displayUnits, ...assembly } = doc;
    return parseWorkshop({
        ...assembly, parameters: next.parameters,
        ...(next.choices && { choices: next.choices }),
        ...(next.expressions && { expressions: next.expressions }),
        ...(next.displayUnits && { displayUnits: next.displayUnits }),
    });
}

function editedDocument(doc: WorkshopDocument, parameters: Record<string, number>, changed: string[]) {
    if (!doc.expressions) return parseWorkshop({ ...doc, parameters });
    const expressions = { ...doc.expressions };
    for (const id of Object.keys(expressions)) {
        if (changed.includes(id) || !Object.hasOwn(parameters, id)) delete expressions[id];
    }
    return parseWorkshop({ ...doc, parameters, expressions });
}

export function editWorkshopParameter(doc: WorkshopDocument, schema: WorkshopSchema, id:string, value:number) {
    if (doc.key !== schema.key) throw new RangeError("Wrong recipe for edit");
    const parameters = {...doc.parameters, ...workshopPatch(schema,id,value)};
    if (id === "wheelbaseMm") delete parameters.frontAxleZ;
    return editedDocument(doc, parameters, [id]);
}

type FitModel = Pick<ReturnType<typeof buildWorkshop>, "indexedHull" | "recipe">;

/** Resolve handles against the current drawing. Some handles disappear as its shape changes. */
export function workshopFitPoints({ indexedHull, recipe }: FitModel, view: FitProjection) {
    return indexedHull && recipe ? carFitPoints(indexedHull, recipe, view) : [];
}

export function workshopFitHandles(model: FitModel) {
    return FIT_VIEWS.flatMap(view => workshopFitPoints(model, view).map(({id,label,position}) =>
        ({view,id,label,positionMm:position.map(n => Math.round(n * 1000))})));
}

/** FitPoint.move returns a coupled patch in generator units, relative to the gesture start. */
export function applyWorkshopFit(doc: WorkshopDocument, values: Record<string, number>) {
    const parameters = { ...doc.parameters, ...values };
    if (values.frontAxleZ !== undefined || values.rearAxleZ !== undefined) delete parameters.wheelbaseMm;
    return editedDocument(doc, parameters, Object.keys(values));
}

export function triangleBudget(bundle: KolmoAssetBundle) {
    const wheels = new Set(bundle.wheels.map((w) => w.object));
    const counts = { exterior: 0, chassis: 0, interior: 0, wheels: 0, total: 0 };
    function visit(node: Object3D, isWheel = false) {
        isWheel ||= wheels.has(node);
        if (node instanceof Mesh && !node.userData.khrColliderOnly && !node.userData.kolmoColliderOnly) {
            const n = (node.geometry.index ?? node.geometry.attributes.position).count / 3;
            counts.total += n;
            const part = isWheel ? "wheels" : node.userData.cadInterior ? "interior"
                : node.userData.cadChassis ? "chassis" : "exterior";
            counts[part] += n;
        }
        for (const child of node.children) visit(child, isWheel);
    }
    visit(bundle.scene);
    return counts;
}

export function inspectWheel(wheel: KolmoAssetBundle["wheels"][number]) {
    return {
        ...wheel.object.userData,
        ecctrl: {
            ...wheel.object.userData.ecctrl,
            ...wheelExtras.parse(wheel),
            id: wheel.nodeName,
            driveWheel: wheel.drive,
            brakeWheel: wheel.brake,
        },
    };
}

export function inspectNodeExtras(bundle: KolmoAssetBundle, id: string) {
    const wheel = bundle.wheels.find((w) => w.nodeName === id);
    if (wheel) return structuredClone(inspectWheel(wheel));
    const node = bundle.scene.getObjectByName(id);
    const pose = bundle.socketPoses[id];
    if (!node || !pose) throw new Error("Unknown wheel or socket " + id);
    return structuredClone({ ...node.userData, ikSocketPose: { ...node.userData.ikSocketPose, ...pose } });
}

/** Keep generated dimensions and identities linked to the recipe. Store only controller edits and custom JSON. */
export function editNodeExtras(doc: WorkshopDocument, bundle: KolmoAssetBundle, id: string, input: unknown) {
    const raw = extrasObject.parse(input);
    const current = extrasObject.parse(JSON.parse(JSON.stringify(inspectNodeExtras(bundle, id))));
    const next = { ...doc, nodeExtras: { ...doc.nodeExtras, [id]: raw } };
    const wheel = bundle.wheels.find((w) => w.nodeName === id);
    const field = wheel ? "ecctrl" : "ikSocketPose";
    const data = extrasObject.parse(raw[field]);
    const previous = extrasObject.parse(current[field]);
    for (const key of new Set([...Object.keys(previous), ...Object.keys(data)])) {
        const managed = wheel
            ? Object.hasOwn(wheelExtras.shape, key) || ["id", "driveWheel", "brakeWheel"].includes(key)
            : ["name", "position", "quaternion", "parentPartName"].includes(key);
        if (!managed) continue;
        if (!Object.hasOwn(data, key)) throw new Error("Missing " + field + "." + key);
        if (JSON.stringify(data[key]) !== JSON.stringify(previous[key])) {
            if (wheel && Object.hasOwn(editableWheel.shape, key)) {
                next.wheels = { ...next.wheels, [id]: { ...next.wheels?.[id], [key]: data[key] } };
            } else if (!wheel && key === "position") {
                next.sockets = { ...next.sockets, [id]: z.tuple([finite, finite, finite]).parse(data[key]) };
            } else throw new Error(field + "." + key + " is determined by the recipe");
        }
        delete data[key];
    }
    raw[field] = data;
    return parseWorkshop(next);
}

export function buildWorkshop(input: WorkshopDocument) {
    const doc = parseWorkshop(input);
    const entry = getWorkshopArchetype(doc.key);
    const { recipe, bundle, indexedHull } = entry.construct(doc.parameters, doc.choices);
    try {
        const schema = constructionSchema(doc.key,bundle,doc.parameters,indexedHull);
        for (const [id, extra] of Object.entries(doc.nodeExtras ?? {})) {
            const node = bundle.scene.getObjectByName(id);
            const wheel = bundle.wheels.find((w) => w.nodeName === id);
            if (!node || (!wheel && !bundle.socketPoses[id]))
                throw new Error("Missing wheel or socket " + id);
            const field = wheel ? "ecctrl" : "ikSocketPose";
            const custom = extrasObject.parse(extra[field] ?? {});
            const keys = wheel
                ? [...Object.keys(wheelExtras.shape), "id", "driveWheel", "brakeWheel"]
                : Object.keys(bundle.socketPoses[id]);
            if (keys.some((k) => Object.hasOwn(custom, k)))
                throw new Error("Use typed fields for " + field + " edits");
            node.userData = { ...node.userData, ...extra, [field]: { ...node.userData[field], ...custom } };
        }
        for (const [id, edit] of Object.entries(doc.wheels ?? {})) {
            const wheel = bundle.wheels.find((w) => w.nodeName === id);
            if (!wheel) throw new Error("Missing wheel " + id);
            Object.assign(wheel, edit);
        }
        if (doc.sockets) placeAssemblySockets(bundle, doc.sockets);
        for (const id of Object.keys(doc.nodeExtras ?? {})) {
            const node = bundle.scene.getObjectByName(id)!;
            node.userData = inspectNodeExtras(bundle, id);
        }
        applyAssemblyEdits(bundle.bodies, doc);
        if (doc.wheels || Object.values(doc.materials ?? {}).some(edit => edit.density !== undefined))
            Object.assign(bundle, computeAssemblyMassAndCom(bundle.bodies, bundle.wheels));
        bundle.scene.userData.kolmoWorkshop = doc;
        return {
            bundle,
            indexedHull,
            indexedPanels: panelPartitions(bundle.scene),
            schema,
            landmarks: schema.parameters,
            recipe,
        };
    } catch (error) {
        disposeRigBundle(bundle);
        throw error;
    }
}
