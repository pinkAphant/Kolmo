/**
 * khr3's mesh and fitting builders, recorded as CAD solids.
 *
 * Each function keeps the signature of the `@khr3/cad/mesh` or `@khr3/cad/fittings` builder that a
 * drawing was written against and returns what that builder meshed as solids: a chamfer box is a
 * rounded box, a strut a two-ring loft, a lathe a revolve, a swept tube a swept wire, a lofted solid or
 * foil a loft, a profile a profile solid and a quad shell a shell panel. The fittings are built
 * from the same recorded pieces the khr3 builders merge.
 */
import * as THREE from "three";
import { ellipseProfile, filletPolygon2D, makePlaneBasis3D, naca00Profile, makeSocket, type LoftSection, type PlaneBasis3D, type SharedCadOptions } from "@khr3/cad/mesh";
import { SolidGeometry, mergeSolids, stockChoice, stockFrame, stockMax, stockMin, type Vec2, type Vec3 } from "./solidRecorder.ts";

/** khr3 passes points as readonly tuples. */
type P2 = readonly [number, number];
type P3 = readonly [number, number, number];

type Hole = readonly P2[] | { kind: "circle"; cx: number; cy: number; r: number; segments?: number } | { kind: "poly"; points: readonly P2[] };

/** `finalizeCadGeometry`'s `rotate` then `translate`. */
function placed(geometry: SolidGeometry, options?: SharedCadOptions) {
    const r = options?.rotate;
    if (r) {
        if (r[0]) geometry.rotateX(r[0]);
        if (r[1]) geometry.rotateY(r[1]);
        if (r[2]) geometry.rotateZ(r[2]);
    }
    const t = options?.translate;
    if (t && (t[0] || t[1] || t[2])) geometry.translate(t[0], t[1], t[2]);
    return geometry;
}

function holeLoop(h: Hole): Vec2[] {
    if (Array.isArray(h)) return (h as readonly P2[]).map(p => [p[0], p[1]] as Vec2);
    const spec = h as Exclude<Hole, readonly P2[]>;
    if (spec.kind === "circle") return ellipseProfile(spec.r, spec.r, [spec.cx, spec.cy], Math.min(14, Math.max(6, spec.segments ?? 12))) as Vec2[];
    return spec.points.map(p => [p[0], p[1]] as Vec2);
}

export function makeChamferBox(size: P3, bevelM?: number, options?: SharedCadOptions) {
    const [w, h, d] = size;
    const minDim = Math.min(w, h, d);
    const bevel = THREE.MathUtils.clamp(bevelM ?? options?.bevelM ?? minDim * 0.11, Math.min(0.0015, minDim * 0.12), minDim * 0.34);
    // The edge round is cosmetic: keep the stock drawing's round as the box changes size.
    return placed(SolidGeometry.of({ kind: "box", size: [w, h, d], borderRadius: stockChoice(bevel) }), options);
}

/**
 * A round strut from `start` to `end`. Its end rings lie across the strut as drawn at the stock
 * dimensions, so both ends stay on their points when the dimensions move them.
 */
export function makeTaperedStrut(start: P3, end: P3, startRadius: number, endRadius = startRadius, sides = 10, options?: SharedCadOptions) {
    const a = new THREE.Vector3(...start), b = new THREE.Vector3(...end);
    const axis = b.clone().sub(a);
    if (axis.lengthSq() < 1e-12) throw new Error("Strut endpoints must be distinct");
    const frame = stockFrame(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
    const ring = (center: THREE.Vector3, radius: number): Vec3[] => Array.from({ length: sides }, (_, k) => {
        const u = (k / sides) * Math.PI * 2;
        return new THREE.Vector3(Math.cos(u) * radius, 0, -Math.sin(u) * radius).applyQuaternion(frame).add(center).toArray() as Vec3;
    });
    return placed(SolidGeometry.of({ kind: "loft", rings: [ring(a, startRadius), ring(b, endRadius)] }), options);
}

/** A lathe closed onto its axis, or back onto itself where it never reaches the axis. */
function closedLathe(profile: readonly P2[]): Vec2[] {
    const out = profile.map(([r, y]) => [Math.max(0, r), y] as Vec2);
    const head = out[0]!, tail = out.at(-1)!;
    if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) <= 1e-9) return out;
    if (head[0] <= 1e-9 && tail[0] <= 1e-9) return out;
    if (head[0] <= 1e-9) return [...out, [0, tail[1]]];
    if (tail[0] <= 1e-9) return [[0, head[1]], ...out];
    return [...out, [head[0], head[1]]];
}

export function makeLathe(profile: readonly P2[], sides = 16, options?: SharedCadOptions) {
    return placed(SolidGeometry.of({ kind: "revolve", profile: closedLathe(profile), segments: sides }), options);
}

export function makeSweptTube(points: readonly P3[], radius: number, opts?: { tubularSegments?: number; radialSegments?: number; closed?: boolean }) {
    const segments = Math.max(points.length * 3, Math.round(opts?.tubularSegments ?? Math.max(12, points.length * 5)));
    return SolidGeometry.of({ kind: "sweep", radius, points: points.map(p => [...p] as Vec3), segments,
        radial: Math.max(5, Math.round(opts?.radialSegments ?? 8)), closed: opts?.closed ?? false, collider: "segments" });
}

/** `extrudeProfileGeometry`: a contour extruded `depthM` across a principal plane, centred on `offsetM`. */
export function extrudeProfileGeometry(contour: readonly P2[], holes: readonly (readonly P2[])[] = [], depthM = 0.05,
    plane: "XY" | "XZ" | "YZ" = "XY", offsetM = 0, options?: SharedCadOptions) {
    const outline = options?.cornerRadiusM && options.cornerRadiusM > 1e-4
        ? filletPolygon2D(contour, options.cornerRadiusM, options.cornerSegs ?? 3) as Vec2[] : contour.map(p => [p[0], p[1]] as Vec2);
    const frame = plane === "XZ" ? new THREE.Matrix4().makeRotationX(-Math.PI / 2)
        : plane === "YZ" ? new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))
            : new THREE.Matrix4();
    const shifted = new THREE.Matrix4().multiplyMatrices(frame, new THREE.Matrix4().makeTranslation(0, 0, offsetM));
    return placed(SolidGeometry.of({ kind: "profile", outline, holes: holes.map(h => h.map(p => [p[0], p[1]] as Vec2)), depth: depthM }, shifted), options);
}

export function makeRing(outerRadius: number, innerRadius: number, depth: number, sides = 18, options?: SharedCadOptions) {
    const circle = (r: number) => Array.from({ length: sides }, (_, i): Vec2 => [Math.cos(i / sides * Math.PI * 2) * r, Math.sin(i / sides * Math.PI * 2) * r]);
    return extrudeProfileGeometry(circle(outerRadius), [circle(innerRadius)], depth, "XY", 0, options);
}

/** The basis matrix `extrudeShapeOnPlane3D` applies. */
const basisMatrix = (plane: PlaneBasis3D) => new THREE.Matrix4().set(
    plane.uAxis[0], plane.vAxis[0], plane.normal[0], plane.origin[0],
    plane.uAxis[1], plane.vAxis[1], plane.normal[1], plane.origin[1],
    plane.uAxis[2], plane.vAxis[2], plane.normal[2], plane.origin[2],
    0, 0, 0, 1);

/** `extrudeProfile`: an outline extruded behind a plane basis (`offsetMode: "inward"`), as a mesh. */
export function extrudeProfile(name: string, outer: readonly P2[], holes: readonly Hole[], basis: PlaneBasis3D, depthM: number,
    material: THREE.Material, opts?: { cornerRadiusM?: number; cornerSegs?: number; offsetMode?: "inward" | "centered" | "outward"; flatShading?: boolean }) {
    const outline = opts?.cornerRadiusM && opts.cornerRadiusM > 1e-4
        ? filletPolygon2D(outer, opts.cornerRadiusM, opts.cornerSegs ?? 2) as Vec2[] : outer.map(p => [p[0], p[1]] as Vec2);
    const depth = stockMax(0.002, depthM);
    const mode = opts?.offsetMode ?? "inward";
    const centre = mode === "inward" ? -depth / 2 : mode === "centered" ? 0 : depth / 2;
    const geometry = SolidGeometry.of({ kind: "profile", outline, holes: holes.map(holeLoop), depth },
        basisMatrix(basis).multiply(new THREE.Matrix4().makeTranslation(0, 0, centre)));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    return mesh;
}

/** `filletedPlate`: a plate in the XY plane at `pos`, its corners rounded by a fraction of its half size. */
export function filletedPlate(name: string, size: readonly [number, number, number], pos: readonly [number, number, number], material: THREE.Material,
    filletFrac = 0.18, _flatShading = true) {
    const [w, h, d] = size;
    const hw = w * 0.5, hh = h * 0.5;
    const r = stockMin(hw, hh) * THREE.MathUtils.clamp(filletFrac, 0.02, 0.45);
    return extrudeProfile(name, [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]], [], makePlaneBasis3D([pos[0], pos[1], pos[2]], [1, 0, 0], [0, 1, 0]), d, material,
        { offsetMode: "centered", cornerRadiusM: r, cornerSegs: 2 });
}

/** `loftSections`: a solid lofted between two trapezoid sections across Z. */
export function loftSections(name: string, rear: LoftSection, front: LoftSection, material: THREE.Material, _flatShading = true) {
    const [a, b] = stockChoice(front.z >= rear.z) ? [rear, front] : [front, rear];
    const ring = (s: LoftSection): Vec3[] => [[s.halfWBot, s.yBot, s.z], [-s.halfWBot, s.yBot, s.z], [-s.halfWTop, s.yTop, s.z], [s.halfWTop, s.yTop, s.z]];
    const mesh = new THREE.Mesh(SolidGeometry.of({ kind: "loft", rings: [ring(a), ring(b)] }), material);
    mesh.name = name;
    return mesh;
}

/** `quadShellPart`: faces thickened inward as one shell panel. */
export function quadShellPart(name: string, faces: readonly (readonly P3[])[], thicknessM: number, material: THREE.Material, _role = "static_part", _flatShading = true) {
    const mesh = new THREE.Mesh(buildQuadShellGeometry(faces, thicknessM), material);
    mesh.name = name;
    return mesh;
}

export interface LoftedSolidOptions extends SharedCadOptions { capStart?: boolean; capEnd?: boolean }

export function buildLoftedSolid(rings: readonly (readonly P3[])[], options?: LoftedSolidOptions) {
    if (options?.capStart === false || options?.capEnd === false) throw new RangeError("CAD lofts are always capped");
    return placed(SolidGeometry.of({ kind: "loft", rings: rings.map(r => r.map(p => [...p] as Vec3)) }), options);
}

export interface NacaFoilOptions {
    rootChord: number; tipChord: number; span: number; thicknessRatio?: number; sweepM?: number; cantM?: number;
    spanSteps?: number; chordSamples?: number; upward?: boolean; cad?: SharedCadOptions;
}

export function makeNacaFoil(opts: NacaFoilOptions) {
    const steps = Math.max(2, Math.round(opts.spanSteps ?? 5));
    const samples = Math.max(6, Math.round(opts.chordSamples ?? 9));
    const tRatio = opts.thicknessRatio ?? 0.12, sweep = opts.sweepM ?? 0, cant = opts.cantM ?? 0, dirY = opts.upward ? 1 : -1;
    const rings: Vec3[][] = [];
    for (let s = 0; s <= steps; s += 1) {
        const v = s / steps;
        const tipEase = v > 0.85 ? 1 - 0.32 * ((v - 0.85) / 0.15) ** 2 : 1;
        const chord = THREE.MathUtils.lerp(opts.rootChord, opts.tipChord, v) * tipEase;
        const section = naca00Profile(chord, tRatio * (1 - 0.2 * v), samples, -chord * 0.5);
        rings.push(section.map(([z, x]) => [cant * v + x, dirY * opts.span * v, -sweep * (v * (0.65 + 0.35 * v)) + z] as Vec3));
    }
    return buildLoftedSolid(rings, opts.cad);
}

/** Quad or triangle faces thickened inward by `thicknessM`, as one shell panel. */
export function buildQuadShellGeometry(faces: readonly (readonly P3[])[], thicknessM: number, _offsets?: unknown, _origin?: unknown, _options?: unknown) {
    // Corners that meet in the stock drawing stay one vertex in every drawing of the session.
    const index = new Map<string, number>();
    let count = 0;
    const welded = stockChoice(faces.map(face => face.map(p => {
        const key = p.map(v => v.toFixed(7)).join(",");
        let i = index.get(key);
        if (i === undefined) { i = count++; index.set(key, i); }
        return i;
    })));
    const positions: Vec3[] = [], triangles: [number, number, number][] = [];
    faces.forEach((face, f) => face.forEach((p, k) => { positions[welded[f]![k]!] ??= [p[0]!, p[1]!, p[2]!]; }));
    for (const ids of welded) {
        for (let k = 1; k + 1 < ids.length; k++) {
            const tri: [number, number, number] = [ids[0]!, ids[k]!, ids[k + 1]!];
            if (new Set(tri).size === 3) triangles.push(tri);
        }
    }
    return SolidGeometry.of({ kind: "shell", positions, triangles, thickness: thicknessM });
}

export interface CamberedSailOptions {
    tack: P3; clew: P3; head: P3; peak?: P3; camberM: number; billowDir?: P3; roachM?: number;
    cols?: number; rows?: number; thicknessM?: number; cad?: SharedCadOptions;
}

export function buildCamberedSailGeometry(opts: CamberedSailOptions) {
    const cols = Math.max(3, Math.round(opts.cols ?? 7)), rows = Math.max(4, Math.round(opts.rows ?? 9));
    const thickness = opts.thicknessM ?? 0.008, roach = opts.roachM ?? 0.06;
    const tack = new THREE.Vector3(...opts.tack), clew = new THREE.Vector3(...opts.clew), head = new THREE.Vector3(...opts.head);
    const peak = opts.peak ? new THREE.Vector3(...opts.peak) : null;
    const normal = new THREE.Vector3().subVectors(clew, tack).cross(new THREE.Vector3().subVectors(head, tack));
    if (normal.lengthSq() < 1e-10) normal.set(1, 0, 0);
    normal.normalize();
    const billow = opts.billowDir ? new THREE.Vector3(...opts.billowDir).normalize() : normal;
    const point = (u: number, v: number): Vec3 => {
        const luff = new THREE.Vector3().lerpVectors(tack, head, v);
        const leech = peak ? new THREE.Vector3().lerpVectors(clew, peak, v) : new THREE.Vector3().lerpVectors(clew, head, v);
        const chord = new THREE.Vector3().subVectors(leech, luff);
        const length = chord.length();
        const p = new THREE.Vector3().lerpVectors(luff, leech, u);
        if (roach !== 0 && length > 1e-3 && u > 0.5) p.addScaledVector(chord.normalize(), roach * Math.sin(Math.PI * v) * Math.max(0, (u - 0.5) * 2));
        const draft = u <= 0.38 ? Math.sin(((u / 0.38) * Math.PI) / 2) : Math.cos((((u - 0.38) / 0.62) * Math.PI) / 2);
        const envelope = peak ? 0.35 + 0.65 * Math.sin(Math.PI * v) : Math.pow(Math.sin(Math.PI * Math.min(0.98, v * 0.92 + 0.04)), 0.72) * (1 - 0.55 * v);
        p.addScaledVector(billow, opts.camberM * draft * envelope);
        return [p.x, p.y, p.z];
    };
    const grid: Vec3[][] = [];
    for (let r = 0; r <= rows; r += 1) {
        if (!peak && r === rows) { grid.push([point(0, 1)]); continue; }
        grid.push(Array.from({ length: cols + 1 }, (_, c) => point(c / cols, r / rows)));
    }
    const faces: P3[][] = [];
    for (let r = 0; r < rows; r += 1) {
        const lower = grid[r]!, upper = grid[r + 1]!;
        for (let c = 0; c < cols; c += 1) faces.push(upper.length === 1 ? [lower[c]!, lower[c + 1]!, upper[0]!] : [lower[c]!, lower[c + 1]!, upper[c + 1]!, upper[c]!]);
    }
    return buildQuadShellGeometry(faces, thickness);
}

/** `THREE.TorusGeometry` about local Z: a circle revolved about the axis. */
export function torusSolid(radius: number, tube: number, radialSegments = 8, tubularSegments = 24) {
    const profile: Vec2[] = Array.from({ length: radialSegments + 1 }, (_, i) => {
        const a = (i / radialSegments) * Math.PI * 2;
        return [radius + Math.cos(a) * tube, Math.sin(a) * tube];
    });
    profile[radialSegments] = [...profile[0]!];
    return SolidGeometry.of({ kind: "revolve", profile, segments: tubularSegments }, new THREE.Matrix4().makeRotationX(Math.PI / 2));
}

// ---------------------------------------------------------------------------------------------
// Fittings

export function makeCleatGeometry(lengthM = 0.18) {
    const s = lengthM / 0.18;
    return mergeSolids([
        makeChamferBox([0.042 * s, 0.012 * s, 0.078 * s], 0.003 * s, { translate: [0, 0.006 * s, 0] }),
        makeTaperedStrut([0, 0.011 * s, 0.023 * s], [0, 0.034 * s, 0.027 * s], 0.0095 * s, 0.0085 * s, 8),
        makeTaperedStrut([0, 0.011 * s, -0.023 * s], [0, 0.034 * s, -0.027 * s], 0.0095 * s, 0.0085 * s, 8),
        makeTaperedStrut([0, 0.036 * s, -0.09 * s], [0, 0.036 * s, -0.001 * s], 0.006 * s, 0.0125 * s, 8),
        makeTaperedStrut([0, 0.036 * s, 0.001 * s], [0, 0.036 * s, 0.09 * s], 0.0125 * s, 0.006 * s, 8),
    ]);
}

export function makeHelmWheelGeometry(radiusM = 0.22, spokes = 5, woodenHandles = false) {
    const hub = new SolidGeometry([{ base: { kind: "cylinder", radiusTop: radiusM * 0.17, radiusBottom: radiusM * 0.2, height: radiusM * 0.22, segments: 12 },
        matrix: new THREE.Matrix4().makeRotationX(Math.PI / 2) }]);
    const pieces = [torusSolid(radiusM, Math.max(0.011, radiusM * 0.075), 8, 22), hub];
    for (let i = 0; i < spokes; i += 1) {
        const a = (i / spokes) * Math.PI * 2, outer = woodenHandles ? radiusM * 1.24 : radiusM * 0.96;
        pieces.push(makeTaperedStrut([Math.cos(a) * radiusM * 0.14, Math.sin(a) * radiusM * 0.14, 0], [Math.cos(a) * outer, Math.sin(a) * outer, 0],
            radiusM * 0.045, woodenHandles ? radiusM * 0.055 : radiusM * 0.034, 8));
    }
    return mergeSolids(pieces);
}

export function buildCadPropellerGeometry(opts: { blades: number; radiusM: number; hubRadiusM?: number; rootChordM?: number; tipChordM?: number; pitchRad?: number; sweepM?: number }) {
    const blades = Math.max(2, Math.round(opts.blades));
    const radius = opts.radiusM, hubRadius = opts.hubRadiusM ?? radius * 0.28, hubLen = Math.max(0.08, radius * 0.46);
    const hub = makeLathe([[0, -hubLen * 0.55], [hubRadius, -hubLen * 0.48], [hubRadius, hubLen * 0.36], [hubRadius * 0.45, hubLen * 0.62], [0, hubLen * 0.68]], 12);
    hub.rotateX(Math.PI / 2);
    const pieces = [hub];
    const span = Math.max(0.06, radius - hubRadius * 0.55);
    for (let i = 0; i < blades; i += 1) {
        const blade = makeNacaFoil({ rootChord: opts.rootChordM ?? radius * (blades >= 4 ? 0.54 : 0.46), tipChord: opts.tipChordM ?? radius * (blades >= 4 ? 0.36 : 0.28),
            span, thicknessRatio: 0.11, sweepM: opts.sweepM ?? radius * 0.15, spanSteps: 3, chordSamples: 6, upward: true });
        blade.rotateY(opts.pitchRad ?? 0.47);
        blade.translate(0, hubRadius * 0.62, 0);
        blade.rotateZ((i / blades) * Math.PI * 2);
        pieces.push(blade);
    }
    return mergeSolids(pieces);
}

function seatMesh(name: string, geometry: SolidGeometry, material: THREE.Material, pos?: P3, rot?: P3) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    if (pos) mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
    return mesh;
}

const planeBasis = (origin: P3, u: P3, vHint: P3): PlaneBasis3D => {
    const uu = new THREE.Vector3(...u).normalize();
    const n = uu.clone().cross(new THREE.Vector3(...vHint)).normalize();
    const v = n.clone().cross(uu);
    return { origin, uAxis: uu.toArray() as Vec3, vAxis: v.toArray() as Vec3, normal: n.toArray() as Vec3 };
};

export interface CadSeatOptions {
    kind: "bucket" | "bench" | "saddle" | "chair"; material: THREE.Material; frameMaterial?: THREE.Material; bolsterMaterial?: THREE.Material;
    name?: string; width?: number; depth?: number; backHeight?: number; legs?: number; headrest?: boolean; bolster?: boolean; socketName?: string;
}

export function buildCadSeat(opts: CadSeatOptions) {
    const { kind, material } = opts;
    const frameMat = opts.frameMaterial ?? material, bolsterMat = opts.bolsterMaterial ?? material;
    const name = opts.name ?? `seat_${kind}`;
    const group = new THREE.Group();
    group.name = name;
    const width = opts.width ?? (kind === "bench" ? 1.1 : kind === "saddle" ? 0.34 : 0.44);
    const depth = opts.depth ?? (kind === "saddle" ? 0.62 : 0.44);
    const backHeight = opts.backHeight ?? (kind === "saddle" ? 0.14 : kind === "chair" ? 0.46 : 0.54);
    const panThick = kind === "saddle" ? 0.1 : 0.08;
    const legH = opts.legs && opts.legs > 0 ? opts.legs : 0;
    const panY = legH + panThick * 0.5 + 0.01;
    if (legH > 0.02) {
        const lx = width * 0.4, lz = depth * 0.38;
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
            group.add(seatMesh(`${name}_leg_${sx > 0 ? "l" : "r"}_${sz > 0 ? "f" : "b"}`, makeTaperedStrut([sx * lx, 0, sz * lz], [sx * lx * 0.9, legH, sz * lz * 0.9], 0.018, 0.015, 6), frameMat));
        }
    }
    group.add(extrudeProfile(`${name}_pan`, [[-depth * 0.5, -panThick * 0.5], [depth * 0.5, -panThick * 0.42], [depth * 0.5, panThick * 0.52], [-depth * 0.5, panThick * 0.42]], [],
        planeBasis([-width * 0.5, panY, kind === "saddle" ? 0 : 0.02], [0, 0, 1], [0, 1, 0]), width, material, { cornerRadiusM: Math.min(0.022, panThick * 0.35), cornerSegs: 2 }));
    if (kind !== "saddle" && backHeight > 0.05) {
        const backY = panY + panThick * 0.4, backZ = -depth * 0.38;
        group.add(extrudeProfile(`${name}_back`, [[-0.046, 0], [0.052, 0], [0.012, backHeight * 0.58], [-0.014, backHeight], [-0.072, backHeight * 0.96], [-0.064, backHeight * 0.42]], [],
            planeBasis([-(width * 0.94) * 0.5, backY, backZ], [0, 0, 1], [0, 1, 0]), width * 0.94, material, { cornerRadiusM: 0.022, cornerSegs: 2 }));
    } else if (kind === "saddle" && backHeight > 0.05) {
        group.add(seatMesh(`${name}_lumbar`, makeChamferBox([width * 0.88, backHeight, 0.12], 0.02), bolsterMat, [0, panY + panThick * 0.45, -depth * 0.36], [-0.22, 0, 0]));
    }
    if (opts.headrest && kind !== "saddle") {
        const yBackTop = panY + panThick * 0.4 + backHeight, zBackTop = -depth * 0.38 - 0.04;
        const hw = Math.min(0.22, width * 0.54), postGap = 0.022;
        for (const ps of [-1, 1]) {
            group.add(seatMesh(`${name}_headrest_post_${ps > 0 ? "l" : "r"}`,
                SolidGeometry.of({ kind: "cylinder", radiusTop: 0.006, radiusBottom: 0.006, height: postGap + 0.028, segments: 6 }), frameMat,
                [ps * hw * 0.28, yBackTop + postGap * 0.5, zBackTop], [-0.14, 0, 0]));
        }
        group.add(extrudeProfile(`${name}_headrest`, [[-0.034, 0], [0.038, 0.006], [0.03, 0.11], [-0.038, 0.1]], [],
            planeBasis([-hw * 0.5, yBackTop + postGap, zBackTop], [0, 0, 1], [0, 1, 0]), hw, bolsterMat, { cornerRadiusM: 0.018, cornerSegs: 2 }));
    }
    if ((opts.bolster ?? kind === "bucket") && kind !== "saddle") {
        for (const bs of [1, -1]) {
            group.add(seatMesh(`${name}_bolster_${bs > 0 ? "l" : "r"}`, makeChamferBox([0.055, 0.12, depth * 0.9], 0.014), bolsterMat, [bs * (width * 0.5 - 0.01), panY + 0.05, 0.02]));
        }
    }
    const seatSocketLocal: Vec3 = [0, panY + panThick * 0.5 + 0.03, 0];
    group.add(makeSocket(opts.socketName ?? (opts.name ? `Socket_Seat_${opts.name}` : "Socket_Seat"), seatSocketLocal));
    return { group, seatSocketLocal };
}

export interface CadHelmControlsOptions {
    kind: "wheel" | "yoke" | "handlebar" | "tiller" | "stick"; material: THREE.Material; accentMaterial?: THREE.Material; gripMaterial?: THREE.Material;
    name?: string; radius?: number; columnLength?: number; span?: number; pedals?: boolean;
}

export function buildCadHelmControls(opts: CadHelmControlsOptions) {
    const { kind, material } = opts;
    const accentMat = opts.accentMaterial ?? material, gripMat = opts.gripMaterial ?? material;
    const name = opts.name ?? `helm_${kind}`;
    const group = new THREE.Group();
    group.name = name;
    let handLLocal: Vec3 = [0.16, 0, 0], handRLocal: Vec3 = [-0.16, 0, 0];
    if (kind === "wheel" || kind === "yoke") {
        const r = opts.radius ?? 0.16, colLen = opts.columnLength ?? 0.22;
        group.add(seatMesh(`${name}_rim`, torusSolid(r, 0.022, 6, kind === "yoke" ? 8 : 14), gripMat),
            seatMesh(`${name}_hub`, makeChamferBox([r * 0.55, r * 0.34, 0.04], 0.008), accentMat),
            seatMesh(`${name}_column`, makeTaperedStrut([0, 0, 0], [0, 0, colLen], 0.02, 0.024, 6), material));
        handLLocal = [r * 0.92, 0, 0];
        handRLocal = [-r * 0.92, 0, 0];
    } else if (kind === "handlebar") {
        const half = (opts.span ?? 0.92) * 0.5;
        group.add(seatMesh(name, makeSweptTube([[-half, 0.03, -0.08], [-half * 0.54, 0.02, 0.01], [0, 0, 0.03], [half * 0.54, 0.02, 0.01], [half, 0.03, -0.08]], 0.02, { tubularSegments: 16, radialSegments: 8 }), material),
            seatMesh(`${name}_clamp`, makeChamferBox([0.16, 0.07, 0.09], 0.014), accentMat, [0, 0.02, 0.03]));
        for (const side of [-1, 1]) {
            group.add(seatMesh(`${name}_grip_${side > 0 ? "l" : "r"}`, makeTaperedStrut([side * half * 0.67, 0.024, -0.015], [side * (half + 0.02), 0.032, -0.09], 0.029, 0.031, 8), gripMat));
        }
        handLLocal = [half * 0.85, 0.03, -0.06];
        handRLocal = [-half * 0.85, 0.03, -0.06];
    } else {
        const colLen = opts.columnLength ?? 0.31;
        group.add(seatMesh(`${name}_boot`, makeChamferBox([0.1, 0.05, 0.1], 0.015), material),
            seatMesh(`${name}_column`, makeSweptTube([[0, 0.02, 0], [0, colLen * 0.56, -0.02], [0, colLen, 0.015]], 0.018, { tubularSegments: 6, radialSegments: 7 }), accentMat),
            seatMesh(`${name}_grip`, makeChamferBox([0.055, 0.075, 0.065], 0.014), gripMat, [0, colLen + 0.02, 0.02], [0.18, 0, 0]));
        handRLocal = [0, colLen + 0.02, 0.02];
        handLLocal = [0.24, colLen * 0.65, -0.14];
    }
    if (opts.pedals) {
        for (const side of [-1, 1]) {
            group.add(seatMesh(`${name}_pedal_${side > 0 ? "l" : "r"}`, makeChamferBox([0.07, 0.09, 0.02], 0.004), material, [side * 0.11, -0.28, 0.12], [-0.35, 0, 0]));
        }
    }
    group.add(makeSocket("Socket_Hand_L", handLLocal), makeSocket("Socket_Hand_R", handRLocal));
    return { group, handLLocal, handRLocal };
}
