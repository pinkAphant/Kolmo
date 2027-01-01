/**
 * Kolmo's six aircraft as khr3 CAD schemas.
 *
 * The airframe drawings record CAD solids, and `fitDocument` samples each drawing across its span
 * and fuselage length and turns every number that moves into the polynomial it follows. Orientations
 * and clamp branches come from the stock drawing.
 *
 * The chassis is one dynamic body. Doors, control surfaces, pods and rotor heads that the drawing
 * hinges are bodies of their own with the joint, drive, mass and breakaway the drawing gives them.
 * Each station hull is one document surface whose cut panels are shell panels of it. Landing gear
 * wheels are ecctrl wheel triggers, with the wheel drawn on the chassis; thrusters are sockets
 * carrying their ecctrl propeller fields. The hull panels, wings, skids and tanks the drawing marks
 * solid collide. Other pieces are drawn without colliding: boxes, cylinders and spheres have no
 * collider, and other solids keep a collider that collides with nothing, because khr3 CAD gives
 * only primitives the choice.
 */
import * as THREE from "three";
import type { KhrCadBodySpec, KhrCadDocument, KhrCadSocketSpec, KhrCadSolid, KhrCadSurfaceSpec, KhrCadTriggerSpec } from "@khr3/cad";
import { solveWheelLoads } from "@khr3/cad/mechanics";
import { fitDocument, type FitParam } from "../cad/fitDocument.ts";
import { StockFrames, fix, recordSolids, stockChoice } from "../cad/solidRecorder.ts";
import { v3, writeSolid } from "../cad/solidDocument.ts";
import { buildEcctrlSceneTune } from "./sceneTune.ts";
import { airframeDrawings } from "./drawings.ts";
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT, type VehicleArchetypeId } from "./vehicleSpecs.ts";
import { buildProceduralVehicle } from "./vehicleBuilder.ts";

export const AIRCRAFT_IDS = Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[];

const SURFACE = { friction: 0.6, staticFriction: 0.6, dynamicFriction: 0.6, restitution: 0.08 };
/** A collider in no collision system that collides with none: a drawn piece that nothing touches. */
const UNTOUCHED = { collisionSystems: ["kolmo-drawn"], collideWithSystems: [] as string[] };
const WHEEL_QUAT: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
const SOCKET_RE = /^(Socket|IK)_/;

/** The span and fuselage length of an airframe, in metres. */
export function aircraftAxes(id: keyof typeof airframeDrawings) {
    const plan = airframeDrawings[id];
    return [
        { id: "spanM", label: id === "helicopter" ? "Rotor span" : id === "quad-drone" ? "Arm span" : id === "starfighter" ? "Combined foil span" : "Span",
            legacy: "wingspanScale" as const, point: "spanScale", stock: 2 * plan.halfSpan },
        { id: "lengthM", label: "Fuselage", legacy: "fuselageScale" as const, point: "lengthScale", stock: Number((plan.nose - plan.tail).toPrecision(15)) },
    ];
}

function withMaterial(solid: KhrCadSolid, colliderMaterial: Record<string, unknown>): KhrCadSolid {
    return solid.kind === "repeat" || solid.kind === "mirror" ? { ...solid, solid: withMaterial(solid.solid, colliderMaterial) } : { ...solid, colliderMaterial } as KhrCadSolid;
}

function numericDocument(id: VehicleArchetypeId, scales: { wingspanScale: number; fuselageScale: number }): KhrCadDocument {
    const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: id, ...scales });
    try {
        const { root } = rig;
        root.updateMatrixWorld(true);
        const chassis = rig.chassisGroup;
        if (!chassis.matrixWorld.equals(new THREE.Matrix4())) throw new Error(`Aircraft "${id}" chassis must sit at the asset origin`);
        const bodyOf = new Map<THREE.Object3D, string>([[root, "Chassis"], [chassis, "Chassis"]]);
        for (const joint of rig.joints) {
            const node = rig.partsByName.get(joint.nodeName);
            if (!node) throw new Error(`Aircraft "${id}" joint "${joint.nodeName}" has no node`);
            bodyOf.set(node, joint.nodeName);
        }
        const thrusterNodes = new Set(rig.thrusters.map(t => rig.partsByName.get(t.name)).filter((n): n is THREE.Object3D => !!n));
        const under = (mesh: THREE.Object3D, set: ReadonlySet<THREE.Object3D>) => { for (let o: THREE.Object3D | null = mesh; o; o = o.parent) if (set.has(o)) return true; return false; };

        // A body's solids collide where the drawing marks pieces solid; a body with none marks every piece solid.
        const recorded = recordSolids(root, bodyOf);
        const marked = new Set(recorded.filter(r => r.mesh.userData.hullPanel !== undefined).map(r => r.body));
        const surfaces: Record<string, KhrCadSurfaceSpec> = {};
        for (const hull of rig.hulls ?? []) {
            if (!hull.triangles.length) continue;
            surfaces[hull.label] = { positions: hull.rings.flat().map(v3), triangles: hull.triangles.map(t => [...t] as [number, number, number]), faceTags: [...hull.faceTags] };
        }
        const solidsOf = new Map<string, KhrCadSolid[]>();
        for (const rec of recorded) {
            const solid = rec.mesh.userData.hullPanel !== undefined || (!marked.has(rec.body) && rec.mesh.userData.collider !== false && !under(rec.mesh, thrusterNodes));
            const primitive = rec.base.kind === "box" || rec.base.kind === "cylinder" || rec.base.kind === "sphere";
            const written = writeSolid(rec.base, rec.matrix, rec.style, rec.name, { surfaces, world: rec.world, ...(!solid && primitive && { collider: false }) });
            const list = solidsOf.get(rec.body) ?? [];
            list.push(solid ? withMaterial(written, SURFACE) : primitive ? written : withMaterial(written, { ...SURFACE, ...UNTOUCHED }));
            solidsOf.set(rec.body, list);
        }

        // Sockets hang on the body that holds them, as the drawing placed them.
        const socketsOf = new Map<string, KhrCadSocketSpec[]>();
        const seen = new Set<string>();
        root.traverse(o => {
            if ((o as THREE.Mesh).isMesh || !SOCKET_RE.test(o.name) || seen.has(o.name)) return;
            let owner: THREE.Object3D | null = o;
            while (owner && !bodyOf.has(owner)) owner = owner.parent;
            const body = bodyOf.get(owner!)!;
            const local = owner!.matrixWorld.clone().invert().multiply(o.matrixWorld);
            const p = new THREE.Vector3(), q = new THREE.Quaternion();
            local.decompose(p, q, new THREE.Vector3());
            seen.add(o.name);
            const list = socketsOf.get(body) ?? [];
            list.push({ id: o.name, at: v3(p.toArray()), ...(Math.abs(q.w) < 1 - 1e-9 && { quat: q.toArray().map(fix) as [number, number, number, number] }) });
            socketsOf.set(body, list);
        });
        // Riders look up the seat and exit by their short names too.
        for (const list of socketsOf.values()) for (const s of list) {
            if (s.id === "Socket_DriverSeat") s.extras = { socketId: "driverSeat" };
            if (s.id === "Socket_DriverExit") s.extras = { socketId: "driverExit" };
        }
        // Thrusters are sockets carrying the ecctrl propeller fields.
        for (const t of rig.thrusters) {
            const node = rig.partsByName.get(t.name)!;
            let owner: THREE.Object3D | null = node.parent;
            while (owner && !bodyOf.has(owner)) owner = owner.parent;
            const body = bodyOf.get(owner!)!;
            const local = owner!.matrixWorld.clone().invert().multiply(node.matrixWorld);
            const p = new THREE.Vector3(), q = new THREE.Quaternion();
            local.decompose(p, q, new THREE.Vector3());
            const list = socketsOf.get(body) ?? [];
            list.push({ id: t.name, at: v3(p.toArray()), quat: q.toArray().map(fix) as [number, number, number, number], extras: { ecctrl: {
                maxThrust: t.maxThrust, torqueRatio: t.torqueRatio, invertThrust: t.invertThrust, invertTorque: t.invertTorque, spinVisual: t.spinVisual,
                ...(t.boostMultiplier !== undefined && { boostMultiplier: t.boostMultiplier }), ...(t.idleSpin !== undefined && { idleSpin: t.idleSpin }) } } });
            socketsOf.set(body, list);
        }

        // Wheels are ecctrl shape-cast wheels: a trigger each, sprung for the stock airframe's weight.
        const sceneTune = buildEcctrlSceneTune(rig);
        const maxSteer = sceneTune.tune?.maxSteerAngle;
        const loads = solveWheelLoads(rig.wheels.map(w => ({ ...w, nodeName: w.name })), rig.mass.totalMassKg);
        const triggers: KhrCadTriggerSpec[] = loads.map(({ tag: w, cornerMassKg, springK, dampingC, wheelDensity }) => ({
            id: w.name,
            shape: { kind: "cylinder", height: fix(w.width), radiusBottom: fix(w.radius), radiusTop: fix(w.radius) },
            at: v3(w.position),
            quat: WHEEL_QUAT,
            extras: { ecctrl: {
                radius: fix(w.radius), width: fix(w.width), steer: w.steer, drive: w.drive, brake: w.brake, travel: fix(w.travel),
                driveTorqueWeight: w.driveTorqueWeight ?? 0, tireGripFactor: w.tireGripFactor ?? 1,
                rollingResistanceCoef: w.drive ? 0.004 : 0.0002,
                springK: Math.round(springK * 100) / 100, dampingC: Math.round(dampingC * 100) / 100, wheelDensity,
                ...(w.brake && { maxBrakeTorque: Math.round(cornerMassKg * 9.81 * w.radius * 100) / 100 }),
                ...(w.steer && maxSteer !== undefined && { maxSteeringAngle: maxSteer }),
            } },
        }));

        const bodies: KhrCadBodySpec[] = [{
            id: "Chassis",
            motion: { mass: fix(rig.mass.chassisMassKg), centerOfMass: v3(rig.mass.centerOfMass) },
            colliderMaterial: SURFACE,
            solids: solidsOf.get("Chassis") ?? [],
            sockets: socketsOf.get("Chassis") ?? [],
            triggers,
            extras: { role: "chassis" },
        }];
        for (const j of rig.joints) {
            const node = rig.partsByName.get(j.nodeName)!;
            const p = new THREE.Vector3(), q = new THREE.Quaternion();
            node.matrixWorld.decompose(p, q, new THREE.Vector3());
            // A joint axis is fixed in khr3 CAD: keep the stock drawing's hinge line.
            const axis = new THREE.Vector3(...stockChoice(new THREE.Vector3(...j.axis).normalize().applyQuaternion(q).toArray()));
            const fixed = j.kind === "fixed";
            bodies.push({
                id: j.nodeName,
                at: v3(p.toArray()),
                ...(Math.abs(q.w) < 1 - 1e-9 && { quat: q.toArray().map(fix) as [number, number, number, number] }),
                motion: { mass: fix(j.massKg) },
                colliderMaterial: SURFACE,
                solids: solidsOf.get(j.nodeName) ?? [],
                sockets: socketsOf.get(j.nodeName) ?? [],
                joint: {
                    parent: bodyOf.get(rig.partsByName.get(j.connectedNodeName) ?? chassis) ?? "Chassis",
                    kind: j.kind,
                    anchor: { worldPivot: v3(p.toArray()), worldAxis: axis.toArray().map(fix) as [number, number, number] },
                    ...(!fixed && { range: [fix(j.limits[0]), fix(j.limits[1])] as [number, number],
                        drive: { mode: j.driveMode ?? "acceleration", positionTarget: 0, velocityTarget: 0, stiffness: j.stiffness, damping: j.damping } }),
                    enableCollision: false,
                },
                extras: { role: j.role, ...(j.breakawayImpulseNs > 0 && { breakaway: { breakImpulseNs: j.breakawayImpulseNs,
                    ...(j.kind !== "fixed" && j.role.startsWith("door_") && { latchImpulseNs: Math.round(j.breakawayImpulseNs * 0.45) }) } }) },
            });
        }
        return {
            name: ARCHETYPE_SPECS[id].label,
            surfaces,
            bodies,
            extras: { ecctrl: { ...(sceneTune.tune && { tune: sceneTune.tune }), ...(sceneTune.droneTune && { droneTune: sceneTune.droneTune }),
                ...(sceneTune.flightTune && { flightTune: sceneTune.flightTune }) } },
        };
    } finally {
        rig.dispose();
    }
}

export function aircraftDocument(id: VehicleArchetypeId): KhrCadDocument {
    const axes = aircraftAxes(id);
    const stock = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: id });
    const points = stock.constructionPoints ?? {};
    stock.dispose();
    const params: FitParam[] = axes.map(axis => {
        const point = points[axis.point];
        return { id: axis.id, label: axis.label, default: axis.stock,
            min: Number((axis.stock * 0.75).toPrecision(15)), max: Number((axis.stock * 1.25).toPrecision(15)),
            ...(point && { handle: { position: point.position, tangent: point.tangent.map(t => t / axis.stock) as [number, number, number] } }) };
    });
    const frames = new StockFrames();
    return fitDocument(params, values => frames.run(() => numericDocument(id, {
        wingspanScale: values.spanM! / axes[0]!.stock, fuselageScale: values.lengthM! / axes[1]!.stock })),
    // khr3 CAD has no unit of area, so the wing area is a plain number of square metres.
    { extraUnits: { wingArea: "ratio", aeroCenterOffset: "m" } });
}

/** Every aircraft's document, drawn the first time it is read. */
export const AIRCRAFT_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.freeze(AIRCRAFT_IDS.reduce((out, id) => {
    let document: KhrCadDocument | undefined;
    return Object.defineProperty(out, id, { enumerable: true, get: () => document ??= aircraftDocument(id) });
}, {} as Record<string, KhrCadDocument>));
