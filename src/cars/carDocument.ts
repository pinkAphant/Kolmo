/**
 * Kolmo's cars as khr3 CAD documents.
 *
 * `carDrawing` draws one loadout: the car's parts are recorded CAD solids, its hull is one document
 * surface whose tagged faces are shell panels, and the opening panels, windows and serviceable parts
 * are bodies of their own, jointed to the chassis as the drawing hinges, slides or bolts them.
 * Wheels are ecctrl shape-cast wheels (triggers) and boost thrusters are sockets carrying their
 * ecctrl propeller fields.
 *
 * `carDocument` fits one archetype's drawing over its length, width and roof height with `fitDocument`,
 * so the catalog edits those three as schema parameters.
 */
import * as THREE from "three";
import type { KhrCadBodySpec, KhrCadDocument, KhrCadSocketSpec, KhrCadSolid, KhrCadTriggerSpec } from "@khr3/cad";
import { boxMassProperties } from "@khr3/cad/mass";
import { DEFAULT_SI_WHEEL_DENSITY, roadSuspension, wheelMassKg } from "@khr3/cad/mechanics";
import type { CarConfigType } from "@pinkaphant/ecctrl/vehicle";
import { buildEcctrlVehicleTune } from "../cad/index.ts";
import { fitDocument, type FitParam } from "../cad/fitDocument.ts";
import { StockFrames, fix, recordSolids, stockChoice, stockMax, stockMin } from "../cad/solidRecorder.ts";
import { v3, writeSolid } from "../cad/solidDocument.ts";
import type { FlightConfig } from "../cad/bundle.ts";
import { BODY_SI, bodyRestCenterY } from "../people/bodySi.ts";
import { HULL_SURFACE } from "./garage/indexedHull.ts";
import { buildProceduralVehicle, resolveArchetypeSpec } from "./garage/vehicleBuilder.ts";
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT, type KhrJointSpec, type VehicleArchetypeId, type VehicleLoadout } from "./garage/vehicleSpecs.ts";
import { applyCarRecipe, type CarRecipe } from "./garage/vehicleBlueprint.ts";

export interface CarDrawingOptions {
    /** Multiplier on breakaway latch and sever impulses (default 1; 0.65 for an explosive derby). */
    readonly armorScale?: number;
    /** Horsepower in place of the archetype's. */
    readonly engineHpOverride?: number;
    /** Maximum RPM in place of the tune's. */
    readonly maxRpmOverride?: number;
    /** Name of the document. */
    readonly label?: string;
}

const SURFACE = { friction: 0.6, staticFriction: 0.6, dynamicFriction: 0.6, restitution: 0.08 };
/** A collider in no collision system that collides with none: trim that nothing touches. */
const UNTOUCHED = { collisionSystems: ["kolmo-drawn"], collideWithSystems: [] as string[] };
const WHEEL_QUAT: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
const SOCKET_RE = /^(Socket|IK)_/;
/** The serviceable parts a car bolts to its chassis as bodies of their own. */
const SERVICE_PARTS = new Set(["engine", "radiator", "dashboard", "pedals", "steering_wheel", "shifter", "mirror_rearview"]);
/** The rear opening panel keeps one name on every body style. */
const REAR_GATE = new Set(["tailgate", "trunk", "liftgate"]);

type V3 = [number, number, number];
const worldPose = (o: THREE.Object3D) => {
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    o.matrixWorld.decompose(p, q, new THREE.Vector3());
    return { p, q };
};
const quatOf = (q: THREE.Quaternion) => (Math.abs(q.w) < 1 - 1e-9 ? { quat: q.toArray().map(fix) as [number, number, number, number] } : {});

function withMaterial(solid: KhrCadSolid, colliderMaterial: Record<string, unknown>): KhrCadSolid {
    return solid.kind === "repeat" || solid.kind === "mirror" ? { ...solid, solid: withMaterial(solid.solid, colliderMaterial) } : { ...solid, colliderMaterial } as KhrCadSolid;
}

/** One loadout drawn as a CAD document with fixed numbers. */
export function carDrawing(loadout: VehicleLoadout, options: CarDrawingOptions = {}): KhrCadDocument {
    const rig = buildProceduralVehicle(loadout);
    try {
        const { root } = rig;
        root.updateMatrixWorld(true);
        const chassis = rig.chassisGroup;
        if (!chassis.matrixWorld.equals(new THREE.Matrix4())) throw new Error("A car's chassis must sit at the asset origin");
        const bodyName = (name: string) => (REAR_GATE.has(name) ? "rear_gate" : name);

        // Serviceable parts carry their own mass and come out of the chassis budget.
        const joints: KhrJointSpec[] = [...rig.joints];
        for (const part of chassis.children) {
            const massKg = part.userData.cadPartMassKg;
            if (!(massKg > 0) || !(SERVICE_PARTS.has(part.name) || part.name.startsWith("seat_"))) continue;
            joints.push({ nodeName: part.name, connectedNodeName: "Chassis", kind: "fixed",
                role: part.name === "engine" || part.name === "radiator" ? part.name : part.name.startsWith("seat_") ? "seat" : "static_part",
                massKg, axis: [0, 1, 0], limits: [0, 0], stiffness: 0, damping: 0, breakawayImpulseNs: 0 });
        }
        const split = new Set(joints.filter(j => j.kind === "fixed" && !rig.joints.includes(j)).map(j => j.nodeName));
        const bodyOf = new Map<THREE.Object3D, string>([[root, "Chassis"], [chassis, "Chassis"]]);
        for (const j of joints) {
            const node = rig.partsByName.get(j.nodeName);
            if (!node) throw new Error(`Car joint "${j.nodeName}" has no node`);
            bodyOf.set(node, bodyName(j.nodeName));
        }
        const thrusterNodes = new Set(rig.thrusters.map(t => rig.partsByName.get(t.name)).filter((n): n is THREE.Object3D => !!n));
        const under = (o: THREE.Object3D | null, set: ReadonlySet<THREE.Object3D>) => { for (; o; o = o.parent) if (set.has(o)) return true; return false; };

        // The chassis: every non-articulated part the drawing weighs, less the parts bolted on as bodies.
        let chassisKg = 0;
        const com = new THREE.Vector3();
        for (const { item } of rig.massBuckets) {
            if (item.articulated || split.has(item.name ?? "")) continue;
            chassisKg += item.massKg;
            com.addScaledVector(new THREE.Vector3(...item.center), item.massKg);
        }
        com.divideScalar(chassisKg);

        // A body's solids collide where the drawing cut colliders or hull panels; a body with none collides everywhere.
        const recorded = recordSolids(root, bodyOf);
        const cut = (mesh: THREE.Object3D) => mesh.userData.hullPanel !== undefined || rig.solidMeshes.has(mesh.name);
        const marked = new Set(recorded.filter(r => cut(r.mesh)).map(r => r.body));
        const solidsOf = new Map<string, KhrCadSolid[]>();
        const surfaces = { [HULL_SURFACE]: {
            positions: rig.indexedHull.positions.map(v3),
            triangles: rig.indexedHull.triangles.map(t => [...t] as V3),
            faceTags: [...rig.indexedHull.faceTags],
        } };
        for (const rec of recorded) {
            const solid = rig.solidMeshes.get(rec.mesh.name) ?? (cut(rec.mesh) || (!marked.has(rec.body) && rec.mesh.userData.collider !== false && !under(rec.mesh, thrusterNodes)));
            const primitive = rec.base.kind === "box" || rec.base.kind === "cylinder" || rec.base.kind === "sphere";
            const written = writeSolid(rec.base, rec.matrix, rec.style, rec.name, { surfaces, world: rec.world, ...(!solid && primitive && { collider: false }) });
            const list = solidsOf.get(rec.body) ?? [];
            list.push(solid ? withMaterial(written, SURFACE) : primitive ? written : withMaterial(written, { ...SURFACE, ...UNTOUCHED }));
            solidsOf.set(rec.body, list);
        }

        // Sockets hang on the body that holds them, as the drawing placed them.
        const socketsOf = new Map<string, KhrCadSocketSpec[]>();
        const world = new Map<string, V3>();
        const ownerOf = (o: THREE.Object3D) => { let owner: THREE.Object3D | null = o.parent; while (owner && !bodyOf.has(owner)) owner = owner.parent; return owner!; };
        const addSocket = (body: string, socket: KhrCadSocketSpec) => {
            const list = socketsOf.get(body) ?? [];
            list.push(socket);
            socketsOf.set(body, list);
        };
        root.traverse(o => {
            if ((o as THREE.Mesh).isMesh || !SOCKET_RE.test(o.name) || world.has(o.name)) return;
            const owner = ownerOf(o);
            const local = owner.matrixWorld.clone().invert().multiply(o.matrixWorld);
            const p = new THREE.Vector3(), q = new THREE.Quaternion();
            local.decompose(p, q, new THREE.Vector3());
            world.set(o.name, worldPose(o).p.toArray() as V3);
            world.set(o.name.replace(SOCKET_RE, ""), worldPose(o).p.toArray() as V3);
            addSocket(bodyOf.get(owner)!, { id: o.name, at: v3(p.toArray()), ...quatOf(q) });
        });

        // Wheels: one trigger each, sprung for the whole car on its authored ride height.
        const massKg = chassisKg + joints.reduce((sum, j) => sum + j.massKg, 0)
            + rig.wheels.reduce((sum, w) => sum + wheelMassKg({ radius: w.radius, width: w.width, wheelDensity: DEFAULT_SI_WHEEL_DENSITY }), 0);
        const pan = root.getObjectByName("chassis_pan");
        if (!pan) throw new Error("A car needs its chassis pan");
        const bottom = new THREE.Box3().setFromObject(pan).min.y;
        const tune = carTune(rig.engineHp, rig.carConfig, options);
        const meanZ = rig.wheels.reduce((sum, w) => sum + w.position[2], 0) / Math.max(1, rig.wheels.length);
        const frontWeight = loadout.drivetrain === "rwd" ? 0 : 1, rearWeight = loadout.drivetrain === "rwd" ? 1 : loadout.drivetrain === "fwd" ? 0 : 2;
        const triggers: KhrCadTriggerSpec[] = rig.wheels.map(w => {
            const node = rig.partsByName.get(w.name)!;
            const at = worldPose(node).p.toArray() as V3;
            const front = stockChoice(w.steer || at[2] >= meanZ);
            const weight = front ? frontWeight : rearWeight;
            const clearance = bottom - at[1] + w.radius;
            const spring = roadSuspension(massKg, rig.wheels.length, w.travel, clearance);
            // The stroke stops short of the floor on the branch the stock drawing took.
            const travel = stockMin(w.travel, stockMax(0, clearance - 0.025) + spring.staticSag);
            return {
                id: w.name,
                shape: { kind: "cylinder", height: fix(w.width), radiusBottom: fix(w.radius), radiusTop: fix(w.radius) },
                at: v3(at),
                quat: WHEEL_QUAT,
                extras: { ecctrl: {
                    radius: fix(w.radius), width: fix(w.width), steer: w.steer, drive: weight > 0, brake: w.brake, travel: fix(travel),
                    driveTorqueWeight: weight, tireGripFactor: w.tireGripFactor ?? 1.3,
                    springK: fix(spring.springK), dampingC: fix(spring.dampingC), staticSag: fix(spring.staticSag), wheelDensity: DEFAULT_SI_WHEEL_DENSITY,
                    ...(w.brake && { maxBrakeTorque: front ? 2600 : 1800 }),
                    ...(w.steer && tune.maxSteerAngle !== undefined && { maxSteeringAngle: tune.maxSteerAngle }),
                } },
            };
        });

        // Boost thrusters push through the centre of mass.
        let flightTune: Partial<FlightConfig> | undefined;
        for (const t of rig.thrusters) {
            const node = rig.partsByName.get(t.name)!;
            const owner = ownerOf(node);
            const { p, q } = worldPose(node);
            if (Math.abs(p.y - com.y) >= 0.05) p.y = com.y;
            const local = p.clone().applyMatrix4(owner.matrixWorld.clone().invert());
            addSocket(bodyOf.get(owner)!, { id: t.name, at: v3(local.toArray()), quat: q.toArray().map(fix) as [number, number, number, number], extras: { ecctrl: {
                maxThrust: t.maxThrust, torqueRatio: t.torqueRatio, invertThrust: t.invertThrust, invertTorque: t.invertTorque,
                ...(t.spinVisual !== undefined && { spinVisual: t.spinVisual }), ...(t.boostMultiplier !== undefined && { boostMultiplier: t.boostMultiplier }),
                ...(t.idleSpin !== undefined && { idleSpin: t.idleSpin }) } } });
            flightTune ??= { controlMode: "6DOF", rateP: 0, baseControlTorque: 0, linearDamping6DOF: 0 };
        }

        // The rider's seat, exit and the handles and lamps the drawing places.
        const seat = world.get("Hips_Driver") ?? world.get("DriverSeat") ?? com.toArray() as V3;
        const hull = new THREE.Box3().setFromObject(root);
        const side = seat[0] >= 0 ? 1 : -1;
        const tyreY = Math.min(...rig.wheels.map(w => worldPose(rig.partsByName.get(w.name)!).p.y - w.radius));
        const exit = world.get("DriverExit") ?? [(side > 0 ? hull.max.x : hull.min.x) + side * BODY_SI.capsuleRadius * 2,
            tyreY + bodyRestCenterY(BODY_SI), Math.min(seat[2], (world.get("DoorHandle_FL")?.[2] ?? -0.25) - 0.45)];
        addSocket("Chassis", { id: "Socket_DriverSeat", at: v3(seat), extras: { socketId: "driverSeat" } });
        addSocket("Chassis", { id: "Socket_Seat_Driver", at: v3(seat) });
        addSocket("Chassis", { id: "Socket_DriverExit", at: v3(exit), extras: { socketId: "driverExit" } });
        const handle = world.get("DoorHandle_FL");
        if (handle) {
            addSocket("Chassis", { id: "Socket_Handle_FL", at: v3(handle) });
            addSocket("Chassis", { id: "Socket_Step_FL", at: v3([handle[0], seat[1], handle[2]]) });
        }

        const armor = Math.max(0.2, options.armorScale ?? 1);
        const bodies: KhrCadBodySpec[] = [{
            id: "Chassis",
            motion: { mass: fix(chassisKg), centerOfMass: v3(com.toArray()) },
            colliderMaterial: SURFACE,
            solids: solidsOf.get("Chassis") ?? [],
            sockets: socketsOf.get("Chassis") ?? [],
            triggers,
            extras: { role: "chassis" },
        }];
        for (const j of joints) {
            const node = rig.partsByName.get(j.nodeName)!;
            const id = bodyName(j.nodeName);
            const { p, q } = worldPose(node);
            // A joint axis is fixed in khr3 CAD: keep the stock drawing's line.
            const axis = new THREE.Vector3(...stockChoice(new THREE.Vector3(...j.axis).normalize().applyQuaternion(q).toArray()));
            const pane = j.role === "glass" && j.colliderSize && j.density ? boxMassProperties(j.colliderSize, j.density) : undefined;
            // An extra carries no expression: the breakaway impulses are the stock drawing's.
            const breakImpulseNs = stockChoice(Math.max(1, Math.round(j.breakawayImpulseNs * armor)));
            const latchImpulseNs = stockChoice(Math.max(1, Math.round(Math.round(j.breakawayImpulseNs * 0.45) * armor)));
            bodies.push({
                id,
                at: v3(p.toArray()),
                ...quatOf(q),
                motion: pane
                    ? { mass: fix(pane.mass), centerOfMass: [0, 0, 0], inertiaDiagonal: v3(pane.inertiaDiagonal), gravityFactor: 0 }
                    : { mass: fix(j.massKg) },
                colliderMaterial: SURFACE,
                solids: solidsOf.get(id) ?? [],
                sockets: socketsOf.get(id) ?? [],
                joint: {
                    parent: bodyName(j.connectedNodeName),
                    kind: j.kind,
                    anchor: { worldPivot: v3(p.toArray()), worldAxis: axis.toArray().map(fix) as V3 },
                    ...(j.kind !== "fixed" && { range: [fix(j.limits[0]), fix(j.limits[1])] as [number, number],
                        drive: { mode: "acceleration" as const, positionTarget: 0, velocityTarget: 0, stiffness: j.stiffness, damping: j.damping } }),
                    enableCollision: false,
                },
                extras: { role: REAR_GATE.has(j.role) ? "rear_gate" : j.role, ...(j.breakawayImpulseNs > 0 && { breakaway: { breakImpulseNs,
                    ...(j.kind !== "fixed" && j.role.startsWith("door_") && { latchImpulseNs }) } }) },
            });
        }
        return {
            name: options.label ?? ARCHETYPE_SPECS[loadout.archetype].label,
            surfaces,
            bodies,
            extras: { ecctrl: { tune, ...(flightTune && { flightTune }) }, kolmogorovArchetype: loadout.archetype },
        };
    } finally {
        rig.dispose();
    }
}

/** The ecctrl drivetrain tune: the archetype's engine, the shift points it implies and the stock gearbox. */
function carTune(engineHp: number, carConfig: Partial<CarConfigType> | undefined, options: CarDrawingOptions): Partial<CarConfigType> {
    const base = { ...buildEcctrlVehicleTune(engineHp, {}), ...carConfig };
    for (const [name, value] of [["horsepower", options.engineHpOverride], ["max RPM", options.maxRpmOverride]] as const)
        if (value !== undefined && !(Number.isFinite(value) && value > 0)) throw new RangeError(`Invalid ${name} override ${value}`);
    const engineMaxRPM = options.maxRpmOverride ?? base.engineMaxRPM;
    const engineHorsepower = options.engineHpOverride === undefined ? base.engineHorsepower : Math.round(options.engineHpOverride);
    if (engineMaxRPM === undefined || engineHorsepower === undefined) throw new Error("Vehicle rig has no engine tune");
    return {
        ...base, engineHorsepower, engineMaxRPM,
        shiftUpRPM: Math.round(engineMaxRPM * (5200 / 6000)),
        shiftDownRPM: Math.round(engineMaxRPM * (2200 / 6000)),
        shiftCooldown: 0.35,
        gearRatios: base.gearRatios ?? [3.2, 2.1, 1.45, 1.0, 0.82],
        finalDriveRatio: base.finalDriveRatio ?? 3.4,
        transmissionMode: "auto",
        reverseTorqueScale: 1,
        reverseRPMScale: 0.5,
    };
}

export const CAR_IDS = Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[];

/** How far each dimension moves from stock before hull seams cross, or a part leaves the wheel arch it follows (measured per archetype). */
const AXIS_SPANS: Record<VehicleArchetypeId, { lengthM: number; widthM: number; roofY: number }> = {
    "pickup": { lengthM: 0.08, widthM: 0.1, roofY: 0.1 },
    "pickup-ext": { lengthM: 0.1, widthM: 0.1, roofY: 0.1 },
    "car-2door-trunk": { lengthM: 0.015, widthM: 0.1, roofY: 0.03 },
    "car-4door-trunk": { lengthM: 0.06, widthM: 0.1, roofY: 0.05 },
    "minivan": { lengthM: 0.04, widthM: 0.1, roofY: 0.02 },
    "suv-4door": { lengthM: 0.1, widthM: 0.1, roofY: 0.1 },
};

/** The dimensions a car's schema edits, at the archetype's stock values. */
export function carAxes(id: VehicleArchetypeId) {
    const spec = resolveArchetypeSpec({ ...DEFAULT_LOADOUT, archetype: id });
    const span = AXIS_SPANS[id];
    return [
        { id: "lengthM", label: "Length", stock: spec.lengthM, span: span.lengthM },
        { id: "widthM", label: "Width", stock: spec.widthM, span: span.widthM },
        { id: "roofY", label: "Roof height", stock: spec.roofY, span: span.roofY },
    ];
}

/** A recipe for one archetype at the schema's dimensions. The axles stay where the length puts them. */
function axesRecipe(id: VehicleArchetypeId, values: Record<string, number>): CarRecipe {
    return { archetype: id, lengthM: values.lengthM, widthM: values.widthM, roofY: values.roofY };
}

export function carDocument(id: VehicleArchetypeId): KhrCadDocument {
    const axes = carAxes(id);
    const stock = carDrawingHandles(id);
    const params: FitParam[] = axes.map(axis => ({
        id: axis.id, label: axis.label, default: axis.stock,
        min: Number((axis.stock * (1 - axis.span)).toPrecision(12)), max: Number((axis.stock * (1 + axis.span)).toPrecision(12)),
        handle: stock[axis.id]!,
    }));
    const frames = new StockFrames();
    return fitDocument(params, values => frames.run(() => carDrawing(applyCarRecipe(DEFAULT_LOADOUT, axesRecipe(id, values)))),
        // khr3 CAD has no unit for a spring or damper rate, so those are plain numbers in N/m and N·s/m.
        { extraUnits: { radius: "m", width: "m", travel: "m", staticSag: "m", springK: "ratio", dampingC: "ratio" } });
}

/** Where each dimension's pin sits on the stock car, and how it moves per metre. */
function carDrawingHandles(id: VehicleArchetypeId): Record<string, { position: V3; tangent: V3 }> {
    const rig = buildProceduralVehicle(applyCarRecipe(DEFAULT_LOADOUT, { archetype: id }));
    try {
        const s = rig.root.userData.cadStations as { side: number; roof: number; roofZ: number; roofX: number; front: number; hub: number; belt: number };
        const spec = resolveArchetypeSpec({ ...DEFAULT_LOADOUT, archetype: id });
        return {
            lengthM: { position: [0, s.belt, spec.lengthM / 2], tangent: [0, 0, 0.5] },
            widthM: { position: [s.side, s.belt, 0], tangent: [0.5, 0, 0] },
            roofY: { position: [0, s.roof, s.roofZ], tangent: [0, 1, 0] },
        };
    } finally {
        rig.dispose();
    }
}

/** Every car archetype's document, drawn the first time it is read. */
export const CAR_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.freeze(CAR_IDS.reduce((out, id) => {
    let document: KhrCadDocument | undefined;
    return Object.defineProperty(out, id, { enumerable: true, get: () => document ??= carDocument(id) });
}, {} as Record<string, KhrCadDocument>));
