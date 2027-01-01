/**
 * Kolmo's spacecraft as a khr3 CAD schema.
 *
 * The drawing is a station-rib fuselage loft, a swept delta wing and two canted fins cut as profile
 * slabs, an ellipsoid canopy and two closed-wall de Laval bells. `fitDocument` samples it across its
 * span and fuselage length and writes every number that moves as the expression it follows.
 *
 * The craft is one dynamic body whose mass and centre of mass come from the fuselage and wing
 * masses the drawing assigns. The fuselage, wing, fins and canopy collide; the bells are drawn
 * without colliding. The bells are ecctrl thrusters: sockets carrying their propeller fields.
 */
import * as THREE from "three";
import type { KhrCadDocument, KhrCadSocketSpec, KhrCadSolid } from "@khr3/cad";
import { fitDocument, type FitParam } from "../cad/fitDocument.ts";
import { makeLathe } from "../cad/meshSolids.ts";
import { SolidGeometry, StockFrames, fix, recordSolids, type Vec2, type Vec3 } from "../cad/solidRecorder.ts";
import { v3, writeSolid } from "../cad/solidDocument.ts";
import { airframeDrawings } from "./drawings.ts";
import { aircraftAxes } from "./aircraftDocument.ts";

const plan = airframeDrawings.spacecraft;
const SURFACE = { friction: 0.52, staticFriction: 0.52, dynamicFriction: 0.52, restitution: 0.15 };
/** The accent of the stock hull, seed 0x59ace01. */
const ACCENT = 0xf59e0b;

const hull = new THREE.MeshStandardMaterial({ color: 0xdbe4ee, roughness: 0.3, metalness: 0.48 });
const trim = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.44, metalness: 0.58 });
const accent = new THREE.MeshStandardMaterial({ color: ACCENT, roughness: 0.3, metalness: 0.48 });
const glass = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.08, metalness: 0.14, transparent: true, opacity: 0.7 });

/** Superellipse station rings from the tail to the nose. */
function fuselageRings(length: number): Vec3[][] {
    const stations = 24, radial = 20;
    return Array.from({ length: stations + 1 }, (_, i) => {
        const t = i / stations;
        const z = (plan.tail + t * (plan.nose - plan.tail)) * length;
        const noseTaper = t > 0.55 ? Math.pow(Math.max(0, 1 - (t - 0.55) / 0.45), 0.62) : 1;
        const aftTaper = t < 0.18 ? 0.72 + (t / 0.18) * 0.28 : 1;
        const halfW = Math.max(0.03, 0.64 * noseTaper * aftTaper);
        const halfH = Math.max(0.025, 0.36 * noseTaper * (0.82 + 0.18 * Math.sin(t * Math.PI)));
        const camberY = 0.54 - 0.08 * Math.pow(Math.max(0, t - 0.5) * 2, 1.8);
        return Array.from({ length: radial }, (_, j): Vec3 => {
            const theta = (j / radial) * Math.PI * 2;
            const ct = Math.cos(theta), st = Math.sin(theta);
            return [Math.sign(ct) * Math.pow(Math.abs(ct), 0.78) * halfW,
                camberY + Math.sign(st) * Math.pow(Math.abs(st), 0.86) * halfH * (st > 0 ? 1.12 : 0.76), z];
        });
    });
}

/** An ellipsoid as latitude rings along its long axis. */
function ellipsoidRings(rx: number, ry: number, rz: number, rings = 14, radial = 20): Vec3[][] {
    return Array.from({ length: rings - 1 }, (_, k) => {
        const theta = ((k + 1) / rings) * Math.PI;
        return Array.from({ length: radial }, (_, j): Vec3 => {
            const phi = (j / radial) * Math.PI * 2;
            return [rx * Math.sin(theta) * Math.cos(phi), ry * Math.sin(theta) * Math.sin(phi), -rz * Math.cos(theta)];
        });
    });
}

function mesh(name: string, geometry: SolidGeometry, material: THREE.Material) {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    return m;
}

function numericDocument(span: number, length: number): KhrCadDocument {
    const root = new THREE.Group();
    root.name = "Kolmo_Spacecraft";
    const chassis = new THREE.Group();
    chassis.name = "Chassis";
    root.add(chassis);

    chassis.add(mesh("FuselageLoft", SolidGeometry.of({ kind: "loft", rings: fuselageRings(length) }), hull));

    // The delta plan in X/Z with its point toward +Z, a slab the depth of the drawn wing and its bevels.
    const wingOutline: Vec2[] = [[0, 0.85], [plan.halfSpan * span, -0.78], [1.62 * span, -1.24], [0.45, -0.96],
        [-0.45, -0.96], [-1.62 * span, -1.24], [-plan.halfSpan * span, -0.78]];
    const wing = SolidGeometry.of({ kind: "profile", outline: wingOutline, holes: [], depth: 0.065 + 2 * 0.024 });
    wing.translate(0, 0, 0.0325).rotateX(Math.PI / 2).translate(0, 0.44 + 0.065, -0.15);
    chassis.add(mesh("DeltaWing", wing, trim));

    for (const sx of [-1.64, 1.64]) {
        const finGeo = SolidGeometry.of({ kind: "profile", outline: [[0, 0], [0.76, 0], [0.42, 0.56], [0.08, 0.52]], holes: [], depth: 0.032 + 2 * 0.012 });
        finGeo.translate(0, 0, 0.016).rotateY(Math.PI / 2);
        const fin = mesh(sx < 0 ? "PortFin" : "StarboardFin", finGeo, accent);
        fin.position.set(sx * span, 0.46, -0.52);
        fin.rotation.z = sx > 0 ? -0.22 : 0.22;
        chassis.add(fin);
    }

    const canopy = mesh("Canopy", SolidGeometry.of({ kind: "loft", rings: ellipsoidRings(0.42 * 0.86, 0.42 * 0.68, 0.42 * 1.65) }), glass);
    canopy.position.set(0, 0.78, 0.36 * length);
    chassis.add(canopy);

    // Closed-wall bells; ecctrl's propeller thrusts along local +Y, turned +90 deg about X to push forward.
    const bellProfile: [number, number][] = [[0, -0.18], [0.11, -0.18], [0.085, -0.06], [0.16, 0.06], [0.24, 0.2], [0.215, 0.2], [0.135, 0.06], [0.06, -0.06], [0, -0.12]];
    const qForward = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
    const sockets: KhrCadSocketSpec[] = [];
    for (const [idx, sx] of [[0, -0.34], [1, 0.34]] as const) {
        const bell = new THREE.Group();
        bell.name = `thruster_${idx}`;
        bell.position.set(sx, 0.52, -1.84 * length);
        bell.quaternion.copy(qForward);
        bell.add(mesh(`Bell_${idx}`, makeLathe(bellProfile, 20), accent));
        chassis.add(bell);
        sockets.push({ id: bell.name, at: v3([sx, 0.52, -1.84 * length]), quat: qForward.toArray().map(fix) as [number, number, number, number],
            extras: { ecctrl: { maxThrust: 4600, torqueRatio: 0, invertThrust: false, invertTorque: idx === 1, spinVisual: false, boostMultiplier: 2 } } });
    }
    const seat: Vec3 = [0, 0.72, 0.36 * length - 0.01];
    sockets.push({ id: "Socket_DriverSeat", at: v3(seat), extras: { socketId: "driverSeat" } },
        { id: "Socket_DriverExit", at: v3([-plan.halfSpan * span - 0.16, 0.55, seat[2] - 0.25]), extras: { socketId: "driverExit" } });

    root.updateMatrixWorld(true);
    const solids: KhrCadSolid[] = recordSolids(root, new Map([[root, "Chassis"], [chassis, "Chassis"]])).map(rec => {
        const drawn = writeSolid(rec.base, rec.matrix, rec.style, rec.name, { surfaces: {}, world: rec.world });
        return rec.name.startsWith("Bell_")
            ? { ...drawn, colliderMaterial: { ...SURFACE, collisionSystems: ["kolmo-drawn"], collideWithSystems: [] } } as KhrCadSolid
            : drawn;
    });

    // The fuselage and wing masses the drawing assigns, at their centres.
    const fuselageKg = 320 * length, wingKg = 120 * span, massKg = fuselageKg + wingKg;
    return {
        name: "Kolmo Spacecraft",
        bodies: [{
            id: "Chassis",
            motion: { mass: fix(massKg), centerOfMass: v3([0, (0.54 * fuselageKg + 0.46 * wingKg) / massKg, (-0.38 * wingKg) / massKg]) },
            colliderMaterial: SURFACE,
            solids,
            sockets,
            extras: { role: "chassis" },
        }],
        extras: { ecctrl: { flightTune: {
            controlMode: "6DOF", airDensity: 0, wingArea: 0, maxPitchRate: 2.2, maxRollRate: 2.8, maxYawRate: 2.0, rateP: 8.5,
            baseControlTorque: 2800, controlAuthorityTorque: 1800, throttleRate: 3.2, autoThrottleDecay: true, linearDamping6DOF: 0.24,
        } } },
    };
}

export function spacecraftDocument(): KhrCadDocument {
    const axes = aircraftAxes("spacecraft");
    const points: Record<string, { position: Vec3; tangent: Vec3 }> = {
        spanScale: { position: [plan.halfSpan, 0.44, -0.78 - 0.15], tangent: [plan.halfSpan, 0, 0] },
        lengthScale: { position: [0, 0.46, plan.nose], tangent: [0, 0, plan.nose] },
    };
    const params: FitParam[] = axes.map(axis => ({
        id: axis.id, label: axis.label, default: axis.stock,
        min: Number((axis.stock * 0.75).toPrecision(15)), max: Number((axis.stock * 1.25).toPrecision(15)),
        handle: { position: points[axis.point]!.position, tangent: points[axis.point]!.tangent.map(t => t / axis.stock) as Vec3 },
    }));
    const frames = new StockFrames();
    return fitDocument(params, values => frames.run(() => numericDocument(values.spanM! / axes[0]!.stock, values.lengthM! / axes[1]!.stock)));
}

let drawn: KhrCadDocument | undefined;
/** The spacecraft's document, drawn the first time it is read. */
export const SPACECRAFT_DOCUMENT = { get document() { return drawn ??= spacecraftDocument(); } };
