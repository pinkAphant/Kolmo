import { segmentField } from "./cad/roundProp.ts";
import { panelPartitions } from "./cad/panelSource.ts";
import { roundHullMassProperties, type KhrBodySpec } from "@khr3/core";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import { Mesh, Vector3, type Object3D } from "three";
import { wheelExtras } from "./cad/vehicleGlb.ts";
import {
    computeSignedGeometryVolume,
    drivenAxis,
    implicitCollider,
    workstationSchema,

    type WorkstationSchema,
} from "@khr3/cad";
import { z } from "zod";
import { dimensions, constructionSchema, carInputs, carStations, surfaceFields, workshopPatch, type WorkshopSchema } from "./workshopDimensions.ts";
import { carFitPoints, FIT_VIEWS, type FitProjection } from "./cars/fitting.ts";
import { KOLMO_ARCHETYPES, getArchetype } from "./archetypes.ts";
import {
    compileKolmogorovRecipeBundle,
    disposeRigBundle,
    type CarRecipe,
    type VehicleArchetypeId,
} from "./cars/index.ts";
import { RANGES, defaultValue, type CarNumericKey } from "./cars/recipeRanges.ts";
import { computeAssemblyMassAndCom, type KolmoAssetBundle } from "./cad/bundle.ts";

export { workshopEditSchema, workshopPatch, workshopControls, type WorkshopParam, type WorkshopSetting, type WorkshopSchema } from "./workshopDimensions.ts";
export { carFitPoints, FIT_VIEWS, type FitPoint, type FitView, type FitProjection } from "./cars/fitting.ts";

const keys = KOLMO_ARCHETYPES.map((a) => a.key);
function domain(name: string, groups: string[], initial?: string) {
    const entries = KOLMO_ARCHETYPES.filter((a) => groups.includes(a.group)).map((a) => a.key);
    return workstationSchema(
        { domain: name, archetypes: initial ? [initial, ...entries.filter((k) => k !== initial)] : entries },
        keys,
    );
}
const stations = {
    garage: domain("Automotive", ["chassis"], "chassis/car-4door-trunk"),
    aviation: domain("Aerial", ["aircraft", "space"]),
    marine: domain("Marina", ["watercraft"], "watercraft/tug"),
    architecture: domain("Architecture", ["buildings"]),
    equipment: domain("Equipment", ["firearms", "blades"]),
    props: domain("Props", ["props"]),
    screens: domain("Screens", ["screens"]),
    people: domain("People", ["people"]),
};

export type WorkshopId = keyof typeof stations;
export const WORKSTATIONS: Record<string, WorkstationSchema> = stations;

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
const carHandles = new Set(["roofY", "beltlineY"]);
/** Every numeric recipe field, so a car document is complete without any lookup. */
function carParameters(type: VehicleArchetypeId) {
    const fields: Record<string, z.ZodOptional<z.ZodNumber>> = {};
    for (const key of Object.keys(RANGES) as CarNumericKey[]) {
        if (key === "wheelbaseScale") continue;
        const [min, max] = RANGES[key];
        const unit = key.endsWith("Deg") ? "deg" : key.endsWith("Kg") ? "kg" : key === "engineHp" ? "hp"
            : key === "wheelSides" ? "count" : key.endsWith("Scale") || key.endsWith("Ratio") ? "ratio" : "m";
        fields[key] = (key === "wheelSides" ? finite.int() : finite).min(min).max(max)
            .meta({ ...(carHandles.has(key) && { handle: key }), unit, default: defaultValue(type, key) }).optional();
    }
    for (const {id,unit,min,max,stock,label} of surfaceFields) {
        fields[id] = (unit === "count" ? finite.int() : finite).min(min).max(max)
            .meta({unit, default:stock, title:label}).optional();
    }
    fields.frontAxleZ = finite.meta({ unit: "m" }).optional();
    fields.rearAxleZ = finite.meta({ unit: "m" }).optional();
    fields.bodyScaleZ = finite.min(RANGES.wheelbaseScale[0]).max(RANGES.wheelbaseScale[1]).meta({unit:"ratio"}).optional();
    fields.wheelbaseMm = finite.int().positive().meta({unit:"mm",handle:"wheelbaseMm"}).optional();
    if (type === "car-4door-trunk") fields.pillarFromCowlMm = finite.int().positive()
        .meta({unit:"mm",handle:"pillarFromCowlMm"}).optional();
    fields.glassDensity = finite.positive().max(30000).meta({ unit: "kg/m³", default: 2500 }).optional();
    return z.object(fields).strict();
}
const carChoices = z.object({
    finish: z.enum(["cad-harlequin", "factory-gloss", "matte-primer", "kolmo-flat"]),
    bodyColorHex: z.string().regex(/^#[0-9a-f]{6}$/i),
    drivetrain: z.enum(["rwd", "fwd", "awd"]),
    wheelPreset: z.enum(["steelie", "rally", "five-spoke", "turbofan", "beadlock", "lunar-mesh"]),
    seatStyle: z.enum(["bucket", "bench"]),
    mirrorStyle: z.enum(["stock", "aero", "tow"]),
    fourDoor: z.boolean(),
    fenderFlares: z.boolean(),
    moonroof: z.boolean(),
    dualExhaust: z.boolean(),
    addThrusters: z.boolean(),
}).partial().strict();
function parametersFor(key: string) {
    const entry = getArchetype(key);
    const fields = dimensions(entry);
    if (entry.group === "chassis") return carParameters(entry.id as VehicleArchetypeId);
    const segments = segmentField(key);
    return z.object({ ...Object.fromEntries(fields.map(d => [
        d.id, (d.unit === "mm" ? finite.int() : finite).min(d.min).max(d.max).meta({ title: d.label, unit: d.unit, default: d.stock,
            description: d.unit === "ratio" ? d.label + " relative to stock" : d.label, handle: d.id }).optional(),
    ])), ...(segments && { segments: finite.int().min(segments.min).max(segments.max)
        .meta({ title: "Segments", unit: "count", default: segments.stock }).optional() }) }).strict();
}
const docSchema = z.object({
    version: z.literal(1),
    key: z.string(),
    domain: z.string(),
    extras: z.record(z.string(), z.json()),
    parameters: z.record(z.string(), finite),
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
                parameters: entries.length === 1 ? parametersFor(entries[0]) : docSchema.shape.parameters,
            })
            .strict(),
    );
    if (entries.length > 1) {
        result.allOf = entries.map(id => ({
            if: { properties: { key: { const: id } } },
            then: { properties: { parameters: z.toJSONSchema(parametersFor(id)) } },
        }));
    }
    return result;
}

export function parseWorkshop(value: unknown): WorkshopDocument {
    const doc = docSchema.parse(value);
    // Normalize version-one ratio fields once, before a document enters history.
    for (const field of dimensions(getArchetype(doc.key))) {
        const alias = field.legacy;
        if (!alias || !Object.hasOwn(doc.parameters, alias)) continue;
        if (Object.hasOwn(doc.parameters, field.id)) throw new RangeError("Duplicate dimension " + alias);
        doc.parameters[field.id] = doc.parameters[alias] * field.stock;
        delete doc.parameters[alias];
    }
    const entry = getArchetype(doc.key);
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
    parametersFor(doc.key).parse(doc.parameters);
    if (entry.group === "chassis") carChoices.parse(doc.choices ?? {});
    else if (doc.choices && Object.keys(doc.choices).length) throw new RangeError(doc.key + " takes no choices");
    const station = Object.values(WORKSTATIONS).find((s) => s.domain === doc.domain);
    if (station && !station.archetypes.includes(doc.key)) throw new RangeError("Archetype outside station");
    return doc;
}
/** Initial values supplied by the consuming game. The selected entry constrains the allowed subset. */
export type WorkshopParameters = Partial<Record<
    | CarNumericKey | "pillarFromCowlMm" | "bodyScaleZ" | "wheelbaseMm" | "frontAxleZ" | "rearAxleZ" | "pillarFraction" | "glassDensity" | "crownSlope" | "waistBowM" | "roofCrownM" | "hoodCrownM" | "hullLod" | "panelSmoothing"
    | "bayWidthM" | "foundationDepthM" | "storyHeightM" | "rimWidthM"
    | "lengthScale" | "spanScale" | "beamScale" | "widthScale" | "depthScale" | "heightScale"
    | "diameterM" | "boreM" | "segments" | "widthM" | "depthM" | "openingWidthM" | "openingHeightM"
    | "gripLengthM" | "gripRakeDeg" | "heightM" | "sizeScale", number>>;
export type WorkshopChoices = z.infer<typeof carChoices>;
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


export function editWorkshopParameter(doc: WorkshopDocument, schema: WorkshopSchema, id:string, value:number) {
    if (doc.key !== schema.key) throw new RangeError("Wrong recipe for edit");
    const parameters = {...doc.parameters, ...workshopPatch(schema,id,value)};
    if (id === "wheelbaseMm") delete parameters.frontAxleZ;
    return parseWorkshop({...doc,parameters});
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
    return parseWorkshop({ ...doc, parameters });
}

/** Sum the solid volumes used by the physics adapter. Open surfaces have no density control. */
export function solidVolume(body: KhrBodySpec) {
    let total = 0;
    for (const { shape: s } of body.colliders) {
        if (s.type === "plane" || s.type === "trimesh") return 0;
        if (s.type === "box") total += s.size[0] * s.size[1] * s.size[2];
        else if (s.type === "convexHull") {
            const points = [];
            for (let i = 0; i < s.vertices.length; i += 3)
                points.push(new Vector3().fromArray(s.vertices, i));
            const hull = new ConvexGeometry(points);
            try {
                total += Math.abs(computeSignedGeometryVolume(hull));
            } finally {
                hull.dispose();
            }
        } else total += roundHullMassProperties(s).volume;
    }
    return Number.isFinite(total) ? total : 0;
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
    const entry = getArchetype(doc.key);
    const recipe: CarRecipe | undefined = entry.group === "chassis"
        ? { ...doc.choices, ...carInputs(entry.id as VehicleArchetypeId, doc.parameters) }
        : undefined;
    const car = recipe && compileKolmogorovRecipeBundle(recipe);
    const bundle = car ?? entry.build(doc.parameters);
    try {
        const schema = constructionSchema(doc.key,bundle,doc.parameters,car?.indexedHull);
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
        for (const [id, position] of Object.entries(doc.sockets ?? {})) {
            const pose = bundle.socketPoses[id],
                node = bundle.scene.getObjectByName(id);
            if (!pose || !node?.parent) throw new Error("Missing socket " + id);
            node.position.copy(node.parent.worldToLocal(bundle.scene.localToWorld(new Vector3(...position))));
            const short = id.replace(/^(Socket|IK)_/i, "");
            const aliases = [short, short[0]?.toLowerCase() + short.slice(1), id];
            for (const alias of new Set(aliases)) {
                const target = bundle.socketPoses[alias];
                if (!target || (alias !== id && bundle.scene.getObjectByName(alias))) continue;
                target.position.splice(0, 3, ...position);
                bundle.sockets[alias] = target.position;
            }
            node.userData.ikSocketPose = { ...node.userData.ikSocketPose, ...pose };
        }
        for (const id of Object.keys(doc.nodeExtras ?? {})) {
            const node = bundle.scene.getObjectByName(id)!;
            node.userData = inspectNodeExtras(bundle, id);
        }
        const materials = new Set(Object.keys(doc.materials ?? {}));
        const targets = new Set(Object.keys(doc.joints));
        for (const body of bundle.bodies) {
            if (recipe) body.colliders = body.colliders.map(implicitCollider);
            if (materials.delete(body.nodeName)) {
                const { density, friction, restitution } = doc.materials![body.nodeName];
                if (!body.colliders.length) throw new Error("No collider on " + body.nodeName);
                if (density !== undefined) {
                    const volume = solidVolume(body);
                    if (!volume || !body.mass) throw new Error("Density needs a dynamic solid");
                    const mass = volume * density;
                    if (body.inertiaDiagonal)
                        body.inertiaDiagonal = body.inertiaDiagonal.map((x) => (x * mass) / body.mass!) as [
                            number,
                            number,
                            number,
                        ];
                    body.mass = mass;
                }
                for (const c of body.colliders) {
                    if (density !== undefined) c.density = density;
                    if (friction !== undefined)
                        Object.assign(c, { friction, staticFriction: friction, dynamicFriction: friction });
                    if (restitution !== undefined) c.restitution = restitution;
                }
            }
            const j = body.joint;
            if (!j?.limits || (j.kind !== "prismatic" && j.kind !== "revolute")) continue;
            if (!Object.hasOwn(doc.joints, body.nodeName)) continue;
            targets.delete(body.nodeName);
            const edit = doc.joints[body.nodeName];
            const [lo, hi] = j.limits;
            const travel = edit.travel ?? 1;
            const end = Math.abs(lo) > Math.abs(hi) ? lo : hi;
            const drive = j.drive ?? j.drives[0];
            Object.assign(
                j,
                drivenAxis({
                    kind: j.kind,
                    axis: j.axis,
                    limits: [lo * travel, hi * travel],
                    stiffness: edit.stiffness ?? drive?.stiffness ?? 120,
                    damping: edit.damping ?? drive?.damping ?? 22,
                    positionTarget:
                        edit.fraction === undefined ? drive?.positionTarget : end * travel * edit.fraction,
                    velocityTarget: edit.velocity ?? drive?.velocityTarget,
                }),
            );
        }
        if (materials.size) throw new Error("Missing material body " + [...materials].join(", "));
        if (targets.size) throw new Error("Missing driven joint " + [...targets].join(", "));
        if (doc.wheels || Object.values(doc.materials ?? {}).some(edit => edit.density !== undefined))
            Object.assign(bundle, computeAssemblyMassAndCom(bundle.bodies, bundle.wheels));
        bundle.scene.userData.kolmoWorkshop = doc;
        return {
            bundle,
            indexedHull: car?.indexedHull,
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
