/**
 * Every watercraft as one khr3 CAD schema.
 *
 * The vessel drawings record CAD solids. Each drawing is sampled at its stock dimensions and at
 * edited ones, and `fitDocument` turns the samples into one document whose solids, sockets,
 * thrusters, mass and centre of mass are expressions of the length, beam and depth parameters.
 *
 * A vessel is one dynamic body. Hull zones are panels of one shared hull surface, so seams keep
 * their shared offsets. Buoyancy reads the body's colliders, so the hold inside each hull is a
 * transparent loft that fills the shell to its inner skin, split along the hull the way the
 * drawing splits its displacement. Walking ramps are transparent solids too.
 */
import * as THREE from "three";
import type { KhrCadDocument, KhrCadSocketSpec, KhrCadSolid, KhrCadSurfaceSpec } from "@khr3/cad";
import type { HullDimensions } from "@khr3/cad/hull";
import { fitDocument, type FitParam } from "../cad/fitDocument.ts";
import { StockFrames, fix, recordSolids } from "../cad/solidRecorder.ts";
import { v3, writeSolid } from "../cad/solidDocument.ts";
import { vesselDimensions } from "./vessels/drawings.ts";
import { VESSEL_IDS, createVesselRig, disposeVesselRig } from "./vessels/registry.ts";
import type { VesselId, VesselRig } from "./vessels/types.ts";

const HULL = { friction: 0.42, staticFriction: 0.42, dynamicFriction: 0.35, restitution: 0.08 };
const FITTING = { friction: 0.55, staticFriction: 0.55, dynamicFriction: 0.48, restitution: 0.06 };
const RAMP = { friction: 0.65, staticFriction: 0.65, dynamicFriction: 0.55, restitution: 0.05 };
const HIDDEN = { color: "#000000", opacity: 0 };

interface Axis { id: string; label: string; legacy: keyof HullDimensions & string; stock: number }

/** The three drawing axes of a vessel, in metres. */
export function vesselAxes(id: VesselId): Axis[] {
    const [length, beam, depth] = vesselDimensions(id);
    const tube = id === "tube", board = id.endsWith("board");
    return [
        { id: "lengthM", label: tube ? "Ring length (centerline)" : "Length", legacy: "lengthScale", stock: length },
        { id: "beamM", label: tube ? "Ring beam (centerline)" : "Beam", legacy: "beamScale", stock: beam },
        { id: tube ? "tubeRadiusM" : board ? "thicknessM" : "hullDepthM", label: tube ? "Tube radius" : board ? "Thickness" : "Hull depth",
            legacy: "heightScale", stock: depth },
    ];
}

/** Friction on the solid's own colliders. A repeat passes it to the solid it repeats. */
function withMaterial(solid: KhrCadSolid, colliderMaterial: typeof HULL): KhrCadSolid {
    return solid.kind === "repeat" || solid.kind === "mirror" ? { ...solid, solid: withMaterial(solid.solid, colliderMaterial) } : { ...solid, colliderMaterial };
}

const socketName = (id: string) => id.startsWith("Socket_") || id.startsWith("IK_") ? id : `Socket_${id}`;

/** The seat and exit poses that riders look up, from the helm socket or the drawing's anchors. */
function driverPoses(rig: VesselRig) {
    const helm = rig.sockets.find(s => s.id === "Socket_DriverSeat" || s.id === "driverSeat" || s.id === "IK_Hips_Helm")
        ?? rig.sockets.find(s => s.kind === "helm" || s.kind === "rider" || s.kind === "seat");
    const seat = helm?.position ?? rig.anchors.helm ?? rig.anchors.rider ?? rig.anchors.helmStanding
        ?? [0, rig.mass.centerOfMass[1] + 0.35, 0];
    const exit = rig.sockets.find(s => s.id === "Socket_DriverExit" || s.id === "driverExit")?.position ?? rig.anchors.exit ?? rig.anchors.board
        ?? [-(rig.spec.dimensions.width * 0.5 + 0.65), Math.max(0.25, seat[1] + 0.15), seat[2]];
    return { seat, exit };
}

function numericDocument(id: VesselId, dims: HullDimensions): KhrCadDocument {
    const rig = createVesselRig(id, {}, dims);
    try {
        const body = `Vessel_${id}`;
        const surfaces: Record<string, KhrCadSurfaceSpec> = Object.fromEntries([...rig.surfaces].map(([name, s]) => [name, {
            positions: s.positions.map(v3), triangles: s.triangles.map(t => [...t] as [number, number, number]), faceTags: [...s.faceTags],
        }]));
        const parts = new Map(rig.parts.map(part => [part.mesh, part]));
        const solids: KhrCadSolid[] = recordSolids(rig.root, new Map([[rig.root, body]])).map(rec => {
            const part = parts.get(rec.mesh)!;
            const solid = writeSolid(rec.base, rec.matrix, rec.style, rec.name, { collider: part.collider, surfaces, world: rec.world });
            return withMaterial(solid, part.role === "hull" ? HULL : FITTING);
        });
        for (const volume of rig.volumes) {
            volume.geometry.leaves.forEach((leaf, i) => solids.push(withMaterial(
                writeSolid(leaf.base, leaf.matrix, HIDDEN, `${volume.id}_${i}`, { surfaces, world: leaf.matrix }),
                volume.kind === "collision" ? RAMP : HULL)));
        }

        const sockets: KhrCadSocketSpec[] = [];
        const names = new Set<string>();
        const socket = (name: string, at: readonly number[], extras: Record<string, unknown>, quat?: THREE.Quaternion) => {
            if (names.has(name)) throw new Error(`Vessel "${id}" has two sockets named "${name}"`);
            names.add(name);
            sockets.push({ id: name, at: v3(at), ...(quat && Math.abs(quat.w - 1) > 1e-9 && { quat: quat.toArray().map(fix) as [number, number, number, number] }), extras });
        };
        for (const s of rig.sockets) {
            socket(socketName(s.id), s.position, { ...(socketName(s.id) !== s.id && !socketName(s.id).endsWith(`_${s.id}`) && { socketId: s.id }),
                kind: s.kind, normal: v3(s.normal), clearanceM: fix(s.clearanceM) });
        }
        const { seat, exit } = driverPoses(rig);
        if (!names.has("Socket_DriverSeat")) socket("Socket_DriverSeat", seat, { socketId: "driverSeat" });
        if (!names.has("Socket_DriverExit")) socket("Socket_DriverExit", exit, { socketId: "driverExit" });
        const maxGimbalAngle = rig.rudders[0]?.maxDeflectionRad ?? 0.35;
        for (const t of rig.thrusters) {
            socket(`Thruster_${t.id}`, t.position, { ecctrl: { maxThrust: t.maxThrust, torqueRatio: 0, invertThrust: false, invertTorque: false,
                spinVisual: false, boostMultiplier: t.boostMultiplier ?? 1.4, maxGimbalAngle } },
            new THREE.Quaternion().setFromEuler(new THREE.Euler(...t.rotation)));
        }

        return {
            name: rig.spec.label,
            surfaces,
            bodies: [{
                id: body,
                motion: { mass: fix(rig.mass.massKg), centerOfMass: v3(rig.mass.centerOfMass) },
                colliderMaterial: FITTING,
                solids,
                sockets,
                extras: { marinaArchetype: id, marinaFamily: rig.spec.family, designMassKg: rig.spec.designMassKg },
            }],
            extras: {
                ecctrl: { water: {}, diskRadiiM: Object.fromEntries(rig.thrusters.map(t => [`Thruster_${t.id}`, t.diskRadiusM ?? null])) },
                marina: { boardable: rig.spec.boardable, features: [...rig.features] },
            },
        };
    } finally {
        disposeVesselRig(rig);
    }
}

export function vesselDocument(id: VesselId): KhrCadDocument {
    const axes = vesselAxes(id);
    const stockRig = createVesselRig(id);
    const points = stockRig.constructionPoints ?? {};
    disposeVesselRig(stockRig);
    const params: FitParam[] = axes.map(axis => {
        const point = points[axis.legacy];
        return {
            id: axis.id, label: axis.label, default: axis.stock,
            min: Number((axis.stock * 0.75).toPrecision(15)), max: Number((axis.stock * 1.25).toPrecision(15)),
            ...(point && { handle: { position: point.position, tangent: point.tangent.map(t => t / axis.stock) as [number, number, number] } }),
        };
    });
    const frames = new StockFrames();
    return fitDocument(params, values => frames.run(() => numericDocument(id, Object.fromEntries(axes.map(axis => [axis.legacy, values[axis.id]! / axis.stock])))));
}

/** Every vessel's document, drawn the first time it is read: fitting one takes a few hundred milliseconds. */
export const VESSEL_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.freeze(VESSEL_IDS.reduce((out, id) => {
    let document: KhrCadDocument | undefined;
    return Object.defineProperty(out, id, { enumerable: true, get: () => document ??= vesselDocument(id) });
}, {} as Record<string, KhrCadDocument>));
