/**
 * The firearm drawings' fabrication vocabulary, recorded as khr3 CAD solids.
 *
 * Each function keeps the signature of the `@khr3/cad/fabrication` helper the drawings were written
 * against and returns the solid that helper meshed: a machined block is a box with a rounded edge,
 * a side or front extrusion is a profile solid, a lathe or tube is a revolve, a strut a cylinder and
 * a spring a swept wire. UV trim bands no longer exist, because solids carry their own colour.
 */
import * as THREE from "three";
import { ellipseProfile } from "@khr3/cad/mesh";
import { SolidGeometry, mergeSolids, type Vec2, type Vec3 } from "../cad/solidRecorder.ts";

export type UvTrimBand = 0 | 1 | 2 | 3;
type Hole2D = { kind: "circle"; cx: number; cy: number; r: number; segments?: number } | { kind: "poly"; points: Vec2[] };

export function projectPrimitive(geometry: THREE.BufferGeometry, _band?: UvTrimBand, _uvScale?: number) {
    return geometry as SolidGeometry;
}

export function mergeClean(geometries: THREE.BufferGeometry[], _band?: UvTrimBand, _uvScale?: number) {
    return mergeSolids(geometries);
}

/** The chamfer `makeChamferBox` cut, kept as the box's rounded edge. */
export function buildMachinedBlock(widthX: number, heightY: number, depthZ: number, bevelM?: number, _band?: UvTrimBand) {
    const minDim = Math.min(widthX, heightY, depthZ);
    const asked = bevelM ?? Math.min(0.0006, minDim * 0.14);
    const bevel = THREE.MathUtils.clamp(asked, Math.min(0.0015, minDim * 0.12), minDim * 0.34);
    return SolidGeometry.of({ kind: "box", size: [widthX, heightY, depthZ], borderRadius: bevel });
}

/** A `[z, y]` outline extruded `widthX` across the bore axis. */
export function extrudeSideProfile(pointsZY: Vec2[], widthX: number, _bevel = 0, holesZY: Vec2[][] = [], _band?: UvTrimBand) {
    return SolidGeometry.of(
        { kind: "profile", outline: pointsZY, holes: holesZY.filter(h => h.length >= 3), depth: Math.max(0.0008, widthX) },
        new THREE.Matrix4().makeRotationY(-Math.PI / 2),
    );
}

/** An `[x, y]` outline extruded `lengthZ` along the bore axis. */
export function extrudeFrontProfile(pointsXY: Vec2[], lengthZ: number, _bevel = 0, holesXY: Hole2D[] = [], _band?: UvTrimBand) {
    const holes = holesXY.map(h => h.kind === "circle"
        ? ellipseProfile(h.r, h.r, [h.cx, h.cy], Math.min(14, Math.max(6, h.segments ?? 12))) as Vec2[]
        : h.points);
    return SolidGeometry.of({ kind: "profile", outline: pointsXY, holes, depth: Math.max(0.0008, lengthZ) });
}

/** `closeLatheProfileForSolid`: a lathe outline closed onto its axis or back onto itself. */
function closeLathe(pointsRY: Vec2[]): Vec2[] {
    if (pointsRY.length < 2) return pointsRY.map(([r, y]) => [Math.max(0, r), y]);
    const first = pointsRY[0]!, last = pointsRY.at(-1)!;
    const descending = pointsRY.every((p, i) => i === 0 || p[1] <= pointsRY[i - 1]![1] + 1e-6);
    const ordered: Vec2[] = (descending && first[1] > last[1] ? [...pointsRY].reverse() : pointsRY)
        .map(([r, y]) => [r <= 0.00015 ? 0 : r, y]);
    const head = ordered[0]!, tail = ordered.at(-1)!;
    if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) <= 1e-5 || (head[0] <= 1e-5 && tail[0] <= 1e-5)) return ordered;
    if (head[0] > 1e-5 && tail[0] <= 1e-5) return [[0, head[1]], ...ordered];
    if (head[0] <= 1e-5 && tail[0] > 1e-5) return [...ordered, [0, tail[1]]];
    return [...ordered, [head[0], head[1]]];
}

export function buildSafeLathe(pointsRY: Vec2[], radialSegments = 12, alignZ = false, _band?: UvTrimBand, _uvScale?: number) {
    return SolidGeometry.of({ kind: "revolve", profile: closeLathe(pointsRY), segments: Math.max(3, Math.round(radialSegments)) },
        alignZ ? new THREE.Matrix4().makeRotationX(Math.PI / 2) : new THREE.Matrix4());
}

export function buildHollowTubeZ(outerRadius: number, innerRadius: number, zStart: number, zEnd: number,
    radialSegments = 12, frontCrownBevel = 0, _band?: UvTrimBand) {
    const segments = Math.min(18, Math.max(6, radialSegments));
    const ir = Math.min(innerRadius, outerRadius - 0.0006);
    const dir = Math.sign(zEnd - zStart) || 1;
    const cb = frontCrownBevel > 0.0003 ? Math.min(frontCrownBevel, (outerRadius - ir) * 0.45, Math.abs(zEnd - zStart) * 0.15) : 0;
    const profile: Vec2[] = cb > 0
        ? [[ir, zStart], [outerRadius, zStart], [outerRadius, zEnd - dir * cb], [outerRadius - cb, zEnd], [ir, zEnd], [ir, zStart]]
        : [[ir, zStart], [outerRadius, zStart], [outerRadius, zEnd], [ir, zEnd], [ir, zStart]];
    return SolidGeometry.of({ kind: "revolve", profile, segments }, new THREE.Matrix4().makeRotationX(Math.PI / 2));
}

/** A tapered cylinder from `p0` (radius `r0`) to `p1` (radius `r1`). */
export function buildStrutBetween(p0: Vec3, p1: Vec3, r0: number, r1: number, radialSegments = 12, _band?: UvTrimBand) {
    const a = new THREE.Vector3(...p0), b = new THREE.Vector3(...p1);
    const axis = b.clone().sub(a);
    const length = axis.length();
    if (length < 1e-9) throw new RangeError("Strut endpoints must be distinct");
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize());
    const matrix = new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), quat, new THREE.Vector3(1, 1, 1));
    return SolidGeometry.of({ kind: "cylinder", height: length, radiusBottom: r0, radiusTop: r1, segments: radialSegments }, matrix);
}

/** `buildTurnedKnobAt`: a turned bolt knob whose lathe axis points from `rootPos` to `tipPos`. */
export function buildTurnedKnobAt(rootPos: Vec3, tipPos: Vec3, radius: number, neckRadius: number, radialSegments = 12, _band?: UvTrimBand) {
    const root = new THREE.Vector3(...rootPos), tip = new THREE.Vector3(...tipPos);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tip.clone().sub(root).normalize());
    const profile: Vec2[] = [
        [0, -radius * 1.35], [neckRadius * 1.12, -radius * 1.35], [neckRadius * 1.18, -radius * 0.82],
        [radius * 0.76, -radius * 0.52], [radius * 0.98, -radius * 0.14], [radius, radius * 0.22],
        [radius * 0.84, radius * 0.62], [radius * 0.48, radius * 0.88], [0, radius * 0.96],
    ];
    return SolidGeometry.of({ kind: "revolve", profile, segments: radialSegments },
        new THREE.Matrix4().compose(tip, quat, new THREE.Vector3(1, 1, 1)));
}

export function buildHelicalSpringZ(coilRadius: number, wireRadius: number, lengthZ: number, turns = 12) {
    const safeTurns = Math.max(2, Math.min(18, Math.round(turns)));
    const coil = Math.max(0.001, coilRadius);
    const wire = Math.max(0.0002, Math.min(wireRadius, coil * 0.48, Math.abs(lengthZ) / (safeTurns * 2.2)));
    const mean = Math.max(wire * 1.1, coil - wire);
    const steps = safeTurns * 4;
    const points = Array.from({ length: steps + 1 }, (_, i): Vec3 => {
        const u = i / steps, angle = u * safeTurns * Math.PI * 2;
        return [Math.cos(angle) * mean, Math.sin(angle) * mean, u * lengthZ];
    });
    return SolidGeometry.of({ kind: "sweep", radius: wire, points, segments: steps, radial: 5, collider: "convexHull" });
}
