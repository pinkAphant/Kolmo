/**
 * khr3's airframe builders (`@khr3/cad/aero`) and the mesh helpers they are written against,
 * recorded as CAD solids.
 *
 * Each function keeps the signature of the `@khr3/cad` builder that an airframe drawing calls and
 * returns the same groups and names, with each mesh a recorded solid: a chamfer box is a rounded
 * box, a profile revolve a revolve, a swept tube a sweep, section rings a loft. Nothing snaps to the
 * millimetre grid, so a drawing stays a smooth function of its dimensions.
 *
 * The nested-flap wing is lofted span by span. Its flap and the spar ahead of it are lofts of the
 * aft and forward parts of the airfoil, closed along the hinge line, where khr3 cut one indexed
 * skin into tagged panels.
 */
import * as THREE from "three";
import { evaluateNaca4 } from "@khr3/cad/mesh";
import { buildCadHelmControls, buildCadSeat, buildLoftedSolid, makeChamferBox, makeLathe, makeSweptTube } from "./meshSolids.ts";
import { stockMax, stockMin, type Vec3 } from "./solidRecorder.ts";

type P3 = readonly [number, number, number];
interface TransformOpts { pos?: P3; rot?: P3 }

function wrap(name: string, geometry: THREE.BufferGeometry, mat: THREE.Material, opts?: TransformOpts) {
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    if (opts?.pos) mesh.position.set(opts.pos[0], opts.pos[1], opts.pos[2]);
    if (opts?.rot) mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
    return mesh;
}

export function buildChamferBox(name: string, size: P3, chamfer: number, mat: THREE.Material, opts?: TransformOpts) {
    return wrap(name, makeChamferBox([stockMax(0.01, size[0]), stockMax(0.01, size[1]), stockMax(0.01, size[2])], Math.max(0.001, chamfer)), mat, opts);
}

export function revolveProfile(name: string, profileRY: readonly (readonly [number, number])[], segments: number, mat: THREE.Material,
    opts?: TransformOpts & { rotateX?: number; rotateZ?: number }) {
    const profile = profileRY.map(([r, y]) => [Math.max(0, r), y] as [number, number]);
    const rotate = opts?.rotateX || opts?.rotateZ ? [opts.rotateX ?? 0, 0, opts.rotateZ ?? 0] as [number, number, number] : undefined;
    return wrap(name, makeLathe(profile, Math.max(6, Math.round(segments)), rotate ? { rotate } : undefined), mat, opts);
}

export function sweepTube(name: string, pathPts: readonly P3[], radius: number, tubularSegments: number, radialSegments: number, mat: THREE.Material, opts?: TransformOpts) {
    return wrap(name, makeSweptTube(pathPts, stockMax(0.004, radius), {
        tubularSegments: Math.max(2, Math.round(tubularSegments)), radialSegments: Math.max(5, Math.round(radialSegments)) }), mat, opts);
}

export function loftClosedSectionRings(name: string, rings: readonly (readonly P3[])[], mat: THREE.Material, opts?: TransformOpts) {
    return wrap(name, buildLoftedSolid(rings), mat, opts);
}

export interface AirfoilStationSpec { x: number; y: number; zLead: number; zTrail: number; thicknessRatio: number }

/** A closed NACA section at one span station: upper surface nose to tail, then lower back to the nose. */
export function sampleAirfoilLoop(st: AirfoilStationSpec, m: number, p: number, uCoords: readonly number[]): Vec3[] {
    const chord = stockMax(0.06, st.zLead - st.zTrail);
    const upper: Vec3[] = [], lower: Vec3[] = [];
    uCoords.forEach((u, i) => {
        const { yc, yt } = evaluateNaca4(m, p, st.thicknessRatio, u);
        const z = st.zLead - u * chord, yC = st.y + yc * chord, yT = yt * chord;
        if (i === 0 && u <= 1e-4) upper.push([st.x, yC, z]);
        else if (i === uCoords.length - 1 && u >= 0.999) {
            const te = stockMax(0.002, chord * 0.004);
            upper.push([st.x, yC + te, z]);
            lower.push([st.x, yC - te, z]);
        } else {
            upper.push([st.x, yC + yT, z]);
            lower.push([st.x, yC - yT, z]);
        }
    });
    return [...upper, ...lower.reverse()];
}

/** A loft in two materials: the main span, then the tip from the ring they share. */
function twoToneLoft(name: string, mainRings: readonly (readonly P3[])[], tipRings: readonly (readonly P3[])[], mainMat: THREE.Material, tipMat: THREE.Material) {
    if (mainMat === tipMat) return loftClosedSectionRings(name, [...mainRings, ...tipRings.slice(1)], mainMat);
    const group = new THREE.Group();
    group.name = name;
    group.add(loftClosedSectionRings(`${name}_main`, mainRings, mainMat), loftClosedSectionRings(`${name}_tip`, tipRings, tipMat));
    return group;
}

const WING_FULL_U = [0, 0.06, 0.16, 0.32, 0.52, 0.7, 0.86, 1.0];

export interface NestedFlapWingOptions {
    wingName: string; flapName: string; side: 1 | -1; rootOriginWorld: P3;
    stationsLocal: readonly AirfoilStationSpec[]; camberM?: number; camberP?: number;
    mats: { wing: THREE.Material; wingTip: THREE.Material; flap: THREE.Material; strut: THREE.Material; navPort: THREE.Material; navStbd: THREE.Material };
}

export function buildNacaWingWithNestedFlap(opts: NestedFlapWingOptions) {
    const { wingName, flapName, side, rootOriginWorld, stationsLocal, mats } = opts;
    const m = opts.camberM ?? 0.024, p = opts.camberP ?? 0.4;
    const wingGroup = new THREE.Group();
    wingGroup.name = wingName;
    wingGroup.position.set(rootOriginWorld[0], rootOriginWorld[1], rootOriginWorld[2]);
    const s3 = stationsLocal[3]!;
    const tipCapStation = { x: s3.x + side * 0.09, y: s3.y + 0.035, zLead: s3.zLead - 0.06, zTrail: s3.zTrail + 0.05, thicknessRatio: s3.thicknessRatio * 0.65 };
    const rings = [...stationsLocal, tipCapStation].map((st, i) => sampleAirfoilLoop(st, i === 4 ? m * 0.5 : m, p, WING_FULL_U));
    const n = rings[0]!.length, hinge = WING_FULL_U.indexOf(0.7);
    // The spar keeps the section ahead of the two hinge points, the flap the section behind them.
    const fore = (ring: Vec3[]) => [...ring.slice(0, hinge + 1), ...ring.slice(n - hinge)];
    const aft = (ring: Vec3[]) => ring.slice(hinge, n - hinge + 1);
    const loft = (name: string, sections: Vec3[][], mat: THREE.Material) => wingGroup.add(loftClosedSectionRings(name, sections, mat));
    loft(`${wingName}_root`, [rings[0]!, rings[1]!], mats.wing);
    loft(`${wingName}_spar`, [fore(rings[1]!), fore(rings[2]!)], mats.wing);
    loft(`${wingName}_outboard`, [rings[2]!, rings[3]!], mats.wing);
    loft(`${wingName}_tip`, [rings[3]!, rings[4]!], mats.wingTip);
    const navZ = tipCapStation.zLead - (tipCapStation.zLead - tipCapStation.zTrail) * 0.22;
    wingGroup.add(buildChamferBox(`${wingName}_nav_light`, [0.036, 0.028, 0.09], 0.008, side > 0 ? mats.navPort : mats.navStbd,
        { pos: [tipCapStation.x + side * 0.022, tipCapStation.y + 0.006, navZ] }));
    const hingePointLocal = (st: AirfoilStationSpec) => {
        const chord = st.zLead - st.zTrail;
        const { yc } = evaluateNaca4(m, p, st.thicknessRatio, 0.7);
        return new THREE.Vector3(st.x, st.y + yc * chord, st.zLead - 0.7 * chord);
    };
    const h1 = hingePointLocal(stationsLocal[1]!), h2 = hingePointLocal(stationsLocal[2]!);
    const hMid = new THREE.Vector3().addVectors(h1, h2).multiplyScalar(0.5);
    const flapPivotWorld: Vec3 = [rootOriginWorld[0] + hMid.x, rootOriginWorld[1] + hMid.y, rootOriginWorld[2] + hMid.z];
    const axisVec = new THREE.Vector3().subVectors(h2, h1);
    if (axisVec.x < 0) axisVec.negate();
    axisVec.normalize();
    const flapHingeAxis: Vec3 = [Math.round(axisVec.x * 10000) / 10000, Math.round(axisVec.y * 10000) / 10000, Math.round(axisVec.z * 10000) / 10000];
    const flapGroup = new THREE.Group();
    flapGroup.name = flapName;
    flapGroup.position.set(...flapPivotWorld);
    const pivot = flapGroup.position.clone().sub(wingGroup.position);
    const local = (ring: Vec3[]) => ring.map(([x, y, z]): Vec3 => [x - pivot.x, y - pivot.y, z - pivot.z]);
    flapGroup.add(loftClosedSectionRings(`${flapName}_surface`, [local(aft(rings[1]!)), local(aft(rings[2]!))], mats.flap));
    for (const frac of [0.26, 0.74]) {
        const fx = THREE.MathUtils.lerp(h1.x, h2.x, frac) + rootOriginWorld[0] - flapPivotWorld[0];
        const fy = THREE.MathUtils.lerp(h1.y, h2.y, frac) + rootOriginWorld[1] - flapPivotWorld[1] - 0.028;
        const fz = THREE.MathUtils.lerp(h1.z, h2.z, frac) + rootOriginWorld[2] - flapPivotWorld[2] - 0.03;
        flapGroup.add(buildChamferBox(`${flapName}_hinge_${Math.round(frac * 100)}`, [0.028, 0.048, 0.14], 0.008, mats.strut, { pos: [fx, fy, fz] }));
    }
    const s1 = stationsLocal[1]!, s2 = stationsLocal[2]!;
    const spanW = stockMax(0.18, Math.abs(s2.x - s1.x));
    const avgChord = 0.3 * 0.5 * (s1.zLead - s1.zTrail + (s2.zLead - s2.zTrail));
    return { wingGroup, flapGroup, flapPivotWorld, flapHingeAxis, flapApproxSize: [spanW, 0.07, stockMax(0.16, avgChord)] as Vec3 };
}

export interface AirfoilTailOptions {
    name: string; span: number; rootChord: number; tipChord: number; sweepBack: number; thicknessRatio?: number;
    vertical?: boolean; cantAngleRad?: number; mat: THREE.Material; tipMat?: THREE.Material;
}

export function buildAirfoilTailSurface(opts: AirfoilTailOptions) {
    const grp = new THREE.Group();
    grp.name = opts.name;
    const tRatio = opts.thicknessRatio ?? 0.11, cant = opts.cantAngleRad ?? 0;
    const ring = (sFrac: number, chordScale = 1, tScale = 1) => {
        const chord = THREE.MathUtils.lerp(opts.rootChord, opts.tipChord, Math.min(1, sFrac)) * chordScale;
        const zLead = opts.rootChord * 0.5 - opts.sweepBack * sFrac;
        const base = sampleAirfoilLoop({ x: opts.span * sFrac, y: 0, zLead, zTrail: zLead - chord, thicknessRatio: tRatio * tScale }, 0, 0.3, WING_FULL_U);
        if (!opts.vertical) return base;
        const sinC = Math.sin(cant), cosC = Math.cos(cant);
        return base.map(([sx, sy, sz]): Vec3 => [-sy * cosC + sx * sinC, sx * cosC + sy * sinC, sz]);
    };
    const r0 = ring(0), r1 = ring(0.55), r2 = ring(0.93), r3 = ring(1.0, 0.72, 0.65);
    grp.add(twoToneLoft(`${opts.name}_foil`, [r0, r1, r2], [r2, r3], opts.mat, opts.tipMat ?? opts.mat));
    return grp;
}

export interface RotorOptions {
    name: string; radius: number; chord: number; bladeCount: number; spinnerHeight?: number; hasSwashplate?: boolean;
    mats: { hub: THREE.Material; cuff: THREE.Material; chrome: THREE.Material; blade: THREE.Material; wingTip: THREE.Material };
}

export function buildArticulatedRotorAssembly(opts: RotorOptions) {
    const { name, radius, chord, mats } = opts;
    const blades = Math.max(2, Math.min(8, Math.round(opts.bladeCount)));
    const g = new THREE.Group();
    g.name = name;
    const hubR = stockMax(0.055, stockMin(0.19, radius * 0.085));
    const spinH = opts.spinnerHeight ?? hubR * 1.45;
    g.add(revolveProfile(`${name}_spinner`, [[0, spinH], [hubR * 0.46, spinH * 0.76], [hubR * 0.82, spinH * 0.42], [hubR, spinH * 0.08],
        [hubR * 1.04, -hubR * 0.35], [hubR * 0.78, -hubR * 0.55], [0, -hubR * 0.55]], 12, mats.hub));
    if (opts.hasSwashplate) {
        g.add(revolveProfile(`${name}_swashplate`, [[hubR * 0.42, -hubR * 0.78], [hubR * 1.28, -hubR * 0.82], [hubR * 1.34, -hubR * 0.98], [hubR * 0.42, -hubR * 1.04]], 12, mats.cuff));
    }
    const bladeGroup = new THREE.Group();
    bladeGroup.name = `${name}_blades`;
    g.add(bladeGroup);
    const bladeU = [0, 0.12, 0.3, 0.56, 0.82, 1.0];
    for (let i = 0; i < blades; i++) {
        const arm = new THREE.Group();
        arm.name = `${name}_arm_${i}`;
        arm.rotation.y = (i / blades) * Math.PI * 2;
        const cuffStart = hubR * 0.88, cuffEnd = stockMin(radius * 0.24, hubR + 0.24);
        arm.add(buildChamferBox(`${name}_cuff_${i}`, [chord * 0.58, stockMax(0.03, chord * 0.24), stockMax(0.06, cuffEnd - cuffStart)], 0.008, mats.cuff,
            { pos: [0, 0, (cuffStart + cuffEnd) * 0.5] }));
        if (opts.hasSwashplate) {
            arm.add(sweepTube(`${name}_pitchlink_${i}`, [[chord * 0.24, -hubR * 0.9, hubR * 1.12], [chord * 0.24, -0.005, cuffStart + 0.04]], 0.009, 2, 6, mats.chrome));
        }
        const rootChord = chord * 1.06, tipChord = chord * 0.76, tipSplit = radius * 0.88;
        const bladeRing = (rSpan: number, chordVal: number, pitch: number) => {
            const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
            const upper: Vec3[] = [], lower: Vec3[] = [];
            bladeU.forEach((u, k) => {
                const { yt } = evaluateNaca4(0, 0.3, 0.12, u);
                const cx = (0.32 - u) * chordVal;
                if (k === 0) upper.push([cx * cosP, cx * sinP, rSpan]);
                else if (k === bladeU.length - 1) {
                    upper.push([cx * cosP - 0.0015 * sinP, cx * sinP + 0.0015 * cosP, rSpan]);
                    lower.push([cx * cosP + 0.0015 * sinP, cx * sinP - 0.0015 * cosP, rSpan]);
                } else {
                    const yT = yt * chordVal;
                    upper.push([cx * cosP - yT * sinP, cx * sinP + yT * cosP, rSpan]);
                    lower.push([cx * cosP + yT * sinP, cx * sinP - yT * cosP, rSpan]);
                }
            });
            return [...upper, ...lower.reverse()];
        };
        const b0 = bladeRing(cuffEnd + 0.004, rootChord, 0.24);
        const b1 = bladeRing(radius * 0.54, THREE.MathUtils.lerp(rootChord, tipChord, 0.48), 0.15);
        const b2 = bladeRing(tipSplit, THREE.MathUtils.lerp(rootChord, tipChord, 0.88), 0.09);
        const b3 = bladeRing(radius, tipChord * 0.78, 0.06);
        arm.add(twoToneLoft(`${name}_blade_${i}`, [b0, b1, b2], [b2, b3], mats.blade, mats.wingTip));
        bladeGroup.add(arm);
    }
    return g;
}

export interface NozzleOptions {
    name: string; exitRadius: number; length: number; isRcs?: boolean;
    mats: { collar: THREE.Material; bell: THREE.Material; rcs: THREE.Material; core: THREE.Material };
}

export function buildDeLavalBellNozzle(opts: NozzleOptions) {
    const { name, exitRadius, length, mats, isRcs } = opts;
    const g = new THREE.Group();
    g.name = name;
    const segs = isRcs ? 8 : 16;
    const L = stockMax(0.08, length), R = stockMax(0.03, exitRadius);
    const rThroat = R * 0.52, wall = stockMax(0.006, R * 0.085);
    g.add(revolveProfile(`${name}_collar`, [[0, L * 0.16], [rThroat * 1.18, L * 0.16], [rThroat * 1.24, L * 0.02], [rThroat * 1.06, -L * 0.12],
        [rThroat * 1.14, -L * 0.2], [rThroat * 1.02, -L * 0.26], [rThroat * 0.82, -L * 0.26], [0, -L * 0.26]], segs, mats.collar));
    g.add(revolveProfile(`${name}_bell`, [[0, -L * 0.265], [rThroat * 1.01, -L * 0.265], [R * 0.72, -L * 0.46], [R * 0.88, -L * 0.68], [R * 0.97, -L * 0.86],
        [R, -L], [stockMax(0.01, R - wall), -L], [stockMax(0.01, R * 0.84 - wall), -L * 0.68], [stockMax(0.01, rThroat * 0.88), -L * 0.32], [0, -L * 0.32]],
    segs, isRcs ? mats.rcs : mats.bell));
    g.add(revolveProfile(`${name}_core`, [[0, -L * 0.325], [stockMax(0.008, rThroat * 0.74), -L * 0.33], [stockMax(0.008, rThroat * 0.58), -L * 0.44], [0, -L * 0.46]],
        Math.max(8, segs - 4), mats.core));
    return g;
}

export interface SkidGearOptions {
    name: string; side: 1 | -1; length: number; strutHeight: number; inwardCant: number; tubeRadius?: number;
    mats: { strut: THREE.Material; cuff: THREE.Material; chassis: THREE.Material };
}

export function buildTubularSkidGear(opts: SkidGearOptions) {
    const { name, side, length, strutHeight, inwardCant, mats } = opts;
    const r = opts.tubeRadius ?? 0.036, halfL = length * 0.5;
    const grp = new THREE.Group();
    grp.name = name;
    grp.add(sweepTube(`${name}_runner`, [[0, r + 0.17, halfL], [0, r + 0.05, halfL * 0.82], [0, r, halfL * 0.58], [0, r, 0], [0, r, -halfL * 0.68], [0, r + 0.07, -halfL * 0.95]],
        r, 14, 8, mats.strut));
    for (const zFrac of [0.38, -0.36]) {
        const zStrut = halfL * zFrac, tag = zFrac > 0 ? "f" : "r";
        grp.add(sweepTube(`${name}_leg_${tag}`, [[0, r * 1.2, zStrut], [-side * inwardCant * 0.42, strutHeight * 0.55, zStrut], [-side * inwardCant, strutHeight, zStrut]],
            r * 0.82, 6, 8, mats.strut));
        grp.add(buildChamferBox(`${name}_collar_${tag}`, [r * 2.7, r * 2.2, r * 3.1], 0.008, mats.cuff, { pos: [0, r * 1.25, zStrut] }));
    }
    grp.add(buildChamferBox(`${name}_step`, [0.14, 0.022, 0.38], 0.005, mats.chassis, { pos: [side * 0.05, 0.05, halfL * 0.12] }));
    return grp;
}

export interface SkidCasterOptions {
    name: string; side: 1 | -1; runnerX: number; runnerY: number; runnerRadius: number;
    wheelX: number; wheelY: number; wheelZ: number; wheelWidth: number;
    mats: { cuff: THREE.Material; strut: THREE.Material; chrome: THREE.Material };
}

export function buildSkidCasterBracket(opts: SkidCasterOptions) {
    const { name, side, runnerX, runnerY, runnerRadius, wheelX, wheelY, wheelZ, wheelWidth, mats } = opts;
    const grp = new THREE.Group();
    grp.name = name;
    const rX = side * Math.abs(runnerX), wX = side * Math.abs(wheelX), z = wheelZ;
    const axleTipX = wX - side * wheelWidth * 0.25;
    const elbowX = side * stockMin(Math.abs(wX) - wheelWidth * 0.5 - 0.003, Math.abs(rX) + runnerRadius * 1.25 + 0.004);
    grp.add(buildChamferBox(`${name}_cuff`, [runnerRadius * 2.24, runnerRadius * 2.24, runnerRadius * 2.5], 0.005, mats.cuff, { pos: [rX, runnerY, z] }));
    grp.add(sweepTube(`${name}_arm`, [[rX, runnerY, z], [elbowX, wheelY, z]], stockMax(0.011, runnerRadius * 0.42), 3, 6, mats.strut));
    grp.add(sweepTube(`${name}_axle`, [[elbowX - side * 0.004, wheelY, z], [axleTipX, wheelY, z]], stockMax(0.009, runnerRadius * 0.34), 2, 6, mats.chrome));
    return grp;
}

export interface OleoStrutOptions { name: string; topWorld: P3; axleWorld: P3; mats: { strut: THREE.Material; chrome: THREE.Material; cuff: THREE.Material } }

export function buildOleoGearStrut(opts: OleoStrutOptions) {
    const { name, topWorld, axleWorld, mats } = opts;
    const grp = new THREE.Group();
    grp.name = name;
    grp.position.set(topWorld[0], topWorld[1], topWorld[2]);
    const dx = axleWorld[0] - topWorld[0], dy = axleWorld[1] - topWorld[1], dz = axleWorld[2] - topWorld[2];
    const midPt: Vec3 = [dx * 0.58, dy * 0.58, dz * 0.58];
    grp.add(sweepTube(`${name}_upper`, [[0, 0, 0], midPt], 0.044, 5, 8, mats.strut));
    grp.add(sweepTube(`${name}_piston`, [midPt, [dx, dy, dz]], 0.028, 4, 8, mats.chrome));
    grp.add(sweepTube(`${name}_scissor`, [midPt, [dx * 0.78, dy * 0.78, dz * 0.78 - 0.11], [dx * 0.95, dy * 0.95, dz * 0.95]], 0.015, 6, 6, mats.cuff));
    return grp;
}

export interface CockpitOptions {
    chassisGroup: THREE.Object3D; xSeat: number; ySeat: number; zSeat: number; dual: boolean; seatStyle: "bucket" | "bench";
    mats: { tub: THREE.Material; chassis: THREE.Material; strut: THREE.Material; dash: THREE.Material; mfd: THREE.Material; seat: THREE.Material; bolster: THREE.Material; stick: THREE.Material };
    registerPart: (obj: THREE.Object3D, massKg: number, center: [number, number, number]) => void;
    addSocket: (name: string, pos: [number, number, number], color: number) => void;
    seatRiserHeight?: number; floorLength?: number; floorZOffset?: number; dashYOffset?: number; dashZOffset?: number; omitAftBulkhead?: boolean;
}

export function buildDetailedCockpit(opts: CockpitOptions) {
    const { chassisGroup, xSeat, ySeat, zSeat, dual, seatStyle, mats, registerPart, addSocket, seatRiserHeight = 0, floorLength = 0.84,
        floorZOffset = 0.09, dashYOffset = 0, dashZOffset = 0, omitAftBulkhead = false } = opts;
    const tubW = dual ? Math.abs(xSeat) * 2 + 0.34 : 0.5;
    const floorY = ySeat - seatRiserHeight - 0.025, floorZ = zSeat + floorZOffset;
    const floorGrp = new THREE.Group();
    floorGrp.name = "chassis_floorplate";
    floorGrp.position.set(0, floorY, floorZ);
    floorGrp.add(buildChamferBox("cockpit_floor_pan", [tubW, 0.036, floorLength], 0.008, mats.tub));
    if (seatRiserHeight >= 0.06) {
        const rH = seatRiserHeight, localSeatZ = zSeat - floorZ, riserW = tubW * 0.94;
        const step1H = rH * 0.5, step2H = rH - step1H;
        floorGrp.add(buildChamferBox("cockpit_riser_step_1", [riserW, step1H + 0.004, 0.56], 0.01, mats.chassis, { pos: [0, 0.014 + (step1H + 0.004) * 0.5, localSeatZ + 0.05] }));
        floorGrp.add(buildChamferBox("cockpit_riser_step_2", [riserW * 0.96, step2H + 0.004, 0.44], 0.01, mats.tub,
            { pos: [0, 0.018 + step1H - 0.004 + (step2H + 0.004) * 0.5, localSeatZ - 0.01] }));
        for (const s of [1, -1]) {
            floorGrp.add(sweepTube(`cockpit_riser_rail_${s > 0 ? "l" : "r"}`, [[s * riserW * 0.42, 0.012, localSeatZ + 0.38], [s * riserW * 0.42, 0.018 + rH - 0.004, localSeatZ + 0.22]],
                0.014, 3, 6, mats.strut));
        }
        floorGrp.add(buildChamferBox("cockpit_riser_tread_low", [riserW * 0.78, 0.022, 0.075], 0.004, mats.strut, { pos: [0, 0.018 + rH * 0.32, localSeatZ + 0.34] }),
            buildChamferBox("cockpit_riser_tread_mid", [riserW * 0.78, 0.022, 0.075], 0.004, mats.strut, { pos: [0, 0.018 + rH * 0.68, localSeatZ + 0.28] }));
    }
    if (!omitAftBulkhead) {
        floorGrp.add(buildChamferBox("cockpit_aft_bulkhead", [tubW * 0.94, 0.52, 0.045], 0.01, mats.tub, { pos: [0, seatRiserHeight + 0.27, zSeat - floorZ - 0.3] }));
    }
    chassisGroup.add(floorGrp);
    registerPart(floorGrp, 22, [0, floorY + seatRiserHeight * 0.5, floorZ]);
    const dashY = ySeat + 0.34 + dashYOffset, dashZ = zSeat + 0.58 + dashZOffset;
    const pedestalH = stockMax(0.24, dashY - 0.1 - (floorY + 0.012));
    const dashGrp = new THREE.Group();
    dashGrp.name = "dashboard";
    dashGrp.position.set(0, dashY, dashZ);
    dashGrp.add(buildChamferBox("dash_glareshield", [tubW * 0.88, 0.095, 0.24], 0.02, mats.dash, { pos: [0, 0.075, 0] }));
    dashGrp.add(buildChamferBox("dash_panel", [tubW * 0.84, 0.21, 0.14], 0.015, mats.dash, { pos: [0, -0.04, -0.02], rot: [-0.24, 0, 0] }));
    dashGrp.add(buildChamferBox("dash_pedestal", [dual ? 0.18 : 0.22, pedestalH, 0.22], 0.014, mats.tub, { pos: [0, -0.1 - pedestalH * 0.5, -0.08] }));
    (dual ? [-0.2, 0.2] : [-0.1, 0.1]).forEach((mx, idx) => {
        dashGrp.add(buildChamferBox(`dash_mfd_${idx}`, [0.15, 0.11, 0.02], 0.004, mats.mfd, { pos: [mx, -0.02, -0.095], rot: [-0.24, 0, 0] }));
    });
    chassisGroup.add(dashGrp);
    registerPart(dashGrp, 16, [0, dashY, dashZ]);
    const seatXs = dual && seatStyle !== "bench" ? [xSeat, -xSeat] : [dual ? 0 : xSeat];
    const seatWidth = dual && seatStyle === "bench" ? Math.abs(xSeat) * 2 + 0.42 : 0.44;
    seatXs.forEach((sx, idx) => {
        const { group: sGrp } = buildCadSeat({ kind: seatStyle, name: idx === 0 ? "seat_pilot" : "seat_copilot", width: seatWidth, depth: 0.44, backHeight: 0.54,
            bolster: seatStyle === "bucket", headrest: true, material: mats.seat, bolsterMaterial: mats.bolster });
        sGrp.position.set(sx, ySeat, zSeat);
        chassisGroup.add(sGrp);
        registerPart(sGrp, 18, [sx, ySeat + 0.22, zSeat]);
    });
    const pilotX = dual ? Math.abs(xSeat) : xSeat;
    const stickBaseY = seatRiserHeight >= 0.06 ? floorY + 0.036 : ySeat + 0.04;
    const { group: stickGrp } = buildCadHelmControls({ kind: "stick", name: "flight_stick", columnLength: ySeat + 0.35 - stickBaseY,
        material: mats.dash, accentMaterial: mats.stick, gripMaterial: mats.bolster });
    stickGrp.position.set(pilotX, stickBaseY, zSeat + 0.39);
    chassisGroup.add(stickGrp);
    registerPart(stickGrp, 4, [pilotX, ySeat + 0.2, zSeat + 0.36]);
    addSocket("Socket_Seat", [pilotX, ySeat + 0.12, zSeat], 0xe879f9);
    addSocket("IK_Hips_Pilot", [pilotX, ySeat + 0.12, zSeat], 0xe879f9);
    addSocket("IK_Hand_Yoke_R", [pilotX, ySeat + 0.36, zSeat + 0.38], 0x38bdf8);
    addSocket("IK_Hand_Throttle_L", [pilotX + 0.24, ySeat + 0.24, zSeat + 0.22], 0x38bdf8);
    addSocket("Socket_Exit", [pilotX + 1.35, stockMax(0.25, ySeat - 0.15), zSeat], 0x4ade80);
}

export interface AeroPodOptions { name: string; radius: number; length: number; strutHeight: number; mats: { pylon: THREE.Material; radomeTip: THREE.Material; strut: THREE.Material } }

export function buildAeroPodAssembly(opts: AeroPodOptions) {
    const { name, radius, length, strutHeight, mats } = opts;
    const grp = new THREE.Group();
    grp.name = name;
    const halfL = length * 0.5, splitY = halfL * 0.62;
    grp.add(revolveProfile(`${name}_body`, [[0, splitY], [radius * 0.85, splitY], [radius, halfL * 0.28], [radius, -halfL * 0.32], [radius * 0.76, -halfL * 0.72],
        [radius * 0.32, -halfL * 0.94], [0, -halfL]], 12, mats.pylon, { rotateX: Math.PI / 2 }),
    revolveProfile(`${name}_dome`, [[0, halfL * 1.02], [radius * 0.55, halfL * 0.88], [radius * 0.85, splitY + 0.003], [0, splitY + 0.003]], 12, mats.radomeTip, { rotateX: Math.PI / 2 }));
    if (strutHeight > 0.02) {
        grp.add(buildChamferBox(`${name}_pylon`, [stockMax(0.035, radius * 0.34), strutHeight, length * 0.36], 0.008, mats.strut, { pos: [0, radius * 0.85 + strutHeight * 0.48, 0] }));
    }
    return grp;
}
