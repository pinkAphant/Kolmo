// Kolmo's C12 construction stock as khr3 CAD schemas. Each piece is drawn once, with every measurement
// an expression of the piece's parameters (bay, story, foundation depth, rim, opening), so <KhrCad>
// redraws it as its pins move. A piece that carries a leaf (door, window, garage door, hatch) puts the
// wall or floor that hosts it in the static body and the leaf in a jointed body of its own.
import { latticePose, PIECE_KINDS, SIDE_METERS, STORY_METERS, toFloat, yawToFloat, type PieceKind } from "@khr3/c12";
import type { KhrCadBodySpec, KhrCadDocument, KhrCadParam, KhrCadSolid, KhrCadSurfaceSpec, KhrCadVec3Expr, Quat } from "@khr3/cad";
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { Q, qmax, qmin, v2, v3, when } from "../cad/quantity.ts";
import { C12_SKIN_THEMES, type C12SkinPalette } from "./c12Themes.ts";
import { CONSTRUCTION_STOCK } from "./glbCatalog.ts";
import { paperWorldSockets } from "./houseRecipes.ts";
import type { C12SkinThemeId, RoofStyle, WallOpeningSpec } from "./houseSchema.ts";
import { hosts, stockOpening, wallHeight } from "./pieceDrawings.ts";

type N = number | Q;
type P3 = readonly [N, N, N];
const q = Q.of;
/** A length that stays a length where a ratio scales it (a bare literal there reads as a plain number). */
const L = (n: N) => n instanceof Q ? n : Q.m(n);
const mm = (n: number) => n / 1000;
const sum = (...xs: N[]) => xs.slice(1).reduce<Q>((a, b) => a.add(b), q(xs[0]!));
const quatOf = (e: Euler): Quat => { const r = new Quaternion().setFromEuler(e); return [r.x, r.y, r.z, r.w]; };
const RX = (a: number) => quatOf(new Euler(a, 0, 0));
const RY = (a: number) => quatOf(new Euler(0, a, 0));
const basis = (x: Vector3, y: Vector3, z: Vector3): Quat => {
    const r = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
    return [r.x, r.y, r.z, r.w];
};
/** A profile's outline in world XZ (outline `[x, -z]`), extruded along +Y. */
const FLAT = RX(-Math.PI / 2);
/** A profile's outline in world ZY, extruded along X. */
const END = basis(new Vector3(0, 0, 1), new Vector3(0, 1, 0), new Vector3(-1, 0, 0));
const SURFACE = { friction: 0.68, restitution: 0.05 } as const;

/** Vertex-coloured finish of the house exporter's material for one piece kind. */
function finish(pal: C12SkinPalette, kind: PieceKind) {
    const deltas: Partial<Record<PieceKind, readonly [number, number]>> = {
        FoundationSquare: [0.04, 0], FoundationTriangle: [0.04, 0], Street: [0.08, 0], Wall: [0.02, 0], Doorway: [0.02, 0],
        DoorLeaf: [-0.12, 0.04], Floor: [0.02, 0], FloorTriangle: [0.02, 0], Roof: [-0.08, 0.12], RoofTriangle: [-0.08, 0.12],
        RoofSlope: [-0.08, 0.12], RoofTriangleSlope: [-0.08, 0.12], RoofGable: [-0.08, 0.12], Stairs: [0, 0.02],
    };
    const [r, m] = deltas[kind] ?? [0.02, 0];
    return { roughness: Math.min(0.95, Math.max(0.32, pal.roughness + r)), metalness: Math.min(0.65, Math.max(0.02, pal.metalness + m)) };
}

/** Where a piece stands: its lattice position in metres (expressions of bay and story) and its yaw. */
export interface Pose { readonly at: readonly [Q, Q, Q]; readonly yaw: number }
const exact = (v: number) => Math.abs(v) < 1e-12 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-12 ? Math.sign(v) : v;
/** `a * u + b * w`, leaving out the zero terms. */
function mix(a: number, u: Q, b: number, w: Q): Q {
    const terms = [[a, u], [b, w]].filter(([c]) => c !== 0) as [number, Q][];
    if (!terms.length) return q(0);
    return terms.map(([c, t]) => c === 1 ? t : c === -1 ? t.neg() : t.mul(c)).reduce((x, y) => x.add(y));
}
/** Turns a vector by the pose's yaw, as three.js turns about +Y. */
export function turn([x, y, z]: readonly (N | KhrCadVec3Expr[number])[], yaw: number): [Q, Q, Q] {
    const c = exact(Math.cos(yaw)), sn = exact(Math.sin(yaw));
    const X = x instanceof Q ? x : Q.raw(x as number), Y = y instanceof Q ? y : Q.raw(y as number), Z = z instanceof Q ? z : Q.raw(z as number);
    return [mix(c, X, sn, Z), Y, mix(-sn, X, c, Z)];
}
export function place(v: readonly (N | KhrCadVec3Expr[number])[], pose: Pose): [Q, Q, Q] {
    const [x, y, z] = turn(v, pose.yaw);
    return [x.add(pose.at[0]), y.add(pose.at[1]), z.add(pose.at[2])];
}
export const yawQuat = (yaw: number, local: Quat = [0, 0, 0, 1]): Quat => {
    const r = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw).multiply(new Quaternion(...local));
    return [r.x, r.y, r.z, r.w];
};
/** A solid drawn in a piece's own frame, moved to where the piece stands. */
export function move(solid: KhrCadSolid, pose: Pose): KhrCadSolid {
    const at = (v?: KhrCadVec3Expr) => v3(...place(v ?? [0, 0, 0], pose));
    switch (solid.kind) {
        case "repeat":
            if (solid.mode !== "linear") throw new RangeError("Only linear repeats move between frames");
            return { ...solid, solid: move(solid.solid, pose), ...(solid.step && { step: v3(...turn(solid.step, pose.yaw)) }),
                ...(solid.start && { start: v3(...turn(solid.start, pose.yaw)) }) };
        case "mirror": throw new RangeError("Mirrors do not move between frames");
        case "panel": return solid;
        case "loft": {
            if (solid.at || solid.quat) throw new RangeError("A moved loft carries its pose in its rings");
            return { ...solid, rings: solid.rings.map(ring => ring.map(p => at(p))) };
        }
        default: return { ...solid, at: at(solid.at), quat: yawQuat(pose.yaw, solid.quat) };
    }
}

/** The solids of one body. Pieces drawn inside `when` exist only while its condition holds. */
export class Sketch {
    private guard?: Q;
    private ornament = false;
    constructor(readonly pal: C12SkinPalette, private readonly look: { roughness: number; metalness: number },
        readonly pose?: Pose, readonly solids: KhrCadSolid[] = []) {}
    when(condition: Q, draw: () => void) {
        if (condition.literal) { if (condition.value) draw(); return; }
        const outer = this.guard;
        this.guard = outer ? outer.and(condition) : condition;
        try { draw(); } finally { this.guard = outer; }
    }
    /** Trim, cladding and hardware: drawn, but the body's structural solids are its colliders. */
    decor(draw: () => void) {
        const outer = this.ornament;
        this.ornament = true;
        try { draw(); } finally { this.ornament = outer; }
    }
    private get collides() { return this.ornament ? { collider: false } : {}; }
    push(solid: KhrCadSolid) {
        const placed = this.guard ? when(this.guard, solid) : solid;
        if (placed) this.solids.push(this.pose ? move(placed, this.pose) : placed);
    }
    style(color: string) { return { color, ...this.look }; }
    box(w: N, h: N, d: N, x: N, y: N, z: N, color: string, quat?: Quat) {
        this.push({ kind: "box", size: v3(w, h, d), at: v3(x, y, z), ...(quat && { quat }), ...this.collides, ...this.style(color) });
    }
    cylinder(rTop: N, rBottom: N, h: N, segments: number, x: N, y: N, z: N, color: string, quat?: Quat) {
        this.push({ kind: "cylinder", height: q(h).x, radiusBottom: q(rBottom).x, radiusTop: q(rTop).x, segments,
            at: v3(x, y, z), ...(quat && { quat }), ...this.collides, ...this.style(color) });
    }
    /** A polygon extruded `depth` thick, centred on `at`, in the frame `quat` turns it into. */
    prism(outline: readonly (readonly [N, N])[], depth: N, at: P3, quat: Quat, color: string, holes: readonly (readonly (readonly [N, N])[])[] = []) {
        const loop = ccw(outline);
        const profile = holes.length
            ? { kind: "perforated" as const, outline: loop.map(([u, v]) => v2(u, v)), holes: holes.map(h => ccw(h).reverse().map(([u, v]) => v2(u, v))) }
            : { kind: "polygon" as const, outline: loop.map(([u, v]) => v2(u, v)) };
        this.push({ kind: "profile", depth: q(depth).x, at: v3(...at), quat, profile, ...this.style(color) });
    }
    /** A plate on `corners`, `thickness` thick, centred on their plane along the unit normal `n`. */
    plate(corners: readonly P3[], n: P3, thickness: N, color: string) {
        const half = L(thickness).mul(0.5);
        const ring = (s: number) => corners.map(c => v3(...c.map((v, i) => q(v).add(q(n[i]!).mul(half).mul(s))) as [Q, Q, Q]));
        this.push({ kind: "loft", rings: [ring(-1), ring(1)], ...this.style(color) });
    }
    loft(rings: readonly (readonly P3[])[], color: string) {
        this.push({ kind: "loft", rings: rings.map(r => r.map(p => v3(...p))), ...this.style(color) });
    }
    panel(surface: string, tag: string, thickness: N, color: string) {
        this.push({ kind: "panel", surface, tag, thickness: q(thickness).x, ...this.style(color) });
    }
}

/** Orders a stock outline counter-clockwise, as a profile wants it. */
function ccw<T extends readonly [N, N]>(points: readonly T[]): T[] {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
        const [x0, y0] = points[i]!.map(v => q(v).value), [x1, y1] = points[(i + 1) % points.length]!.map(v => q(v).value);
        area += x0! * y1! - x1! * y0!;
    }
    return area >= 0 ? [...points] : [...points].reverse();
}

/** One piece's parameters, as khr3 expressions where the piece has the parameter. */
export interface Metrics { S: Q; H: Q; depth: Q; rim: Q; floor: Q; curb: Q }

/** Unit corners of the C12 triangle for a 3 m side, in XZ. */
const UNIT_TRIANGLE = [[0, Math.sqrt(3)], [1.5, -Math.sqrt(3) / 2], [-1.5, -Math.sqrt(3) / 2]] as const;
/** `orderedC12TriangleXZ(inset, S)` as expressions. */
function triangle(S: Q, inset: N): [Q, Q][] {
    const scale = S.div(3).mul(qmax(0.05, q(1).sub(L(inset).mul(Math.sqrt(12)).div(S))));
    return UNIT_TRIANGLE.map(([x, z]) => [scale.mul(x), scale.mul(z)]);
}

function triRing(k: Sketch, S: Q, yBottom: N, yTop: N, outerInset: N, innerInset: N, color: string) {
    const depth = qmax(mm(4), q(yTop).sub(yBottom));
    const flat = (pts: [Q, Q][]) => pts.map(([x, z]) => [x, z.neg()] as const);
    k.prism(flat(triangle(S, outerInset)), depth, [0, q(yBottom).add(depth.mul(0.5)), 0], FLAT, color, [flat(triangle(S, innerInset))]);
}

function triFrustum(k: Sketch, S: Q, yBottom: N, yTop: N, topInset: N, bottomInset: N, color: string) {
    k.loft([triangle(S, bottomInset).map(([x, z]) => [x, yBottom, z] as const), triangle(S, topInset).map(([x, z]) => [x, yTop, z] as const)], color);
}

/** A box-section beam of width `w` across X whose `length` runs along the unit direction `(dy, dz)`. */
function beam(k: Sketch, w: N, thickness: N, length: N, x: N, y: N, z: N, dy: Q, dz: Q, color: string) {
    const t = L(thickness).mul(0.5), l = L(length).mul(0.5);
    const Y = q(y), Z = q(z);
    // Normal (dz, -dy) and direction (dy, dz) span the beam's end section in YZ.
    const corner = (a: number, b: number): [Q, Q, Q] =>
        [q(x), Y.add(dz.mul(t).mul(a)).add(dy.mul(l).mul(b)), Z.sub(dy.mul(t).mul(a)).add(dz.mul(l).mul(b))];
    const half = q(w).mul(0.5);
    const section = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    k.loft([section.map(([, y0, z0]) => [half.neg().add(x), y0, z0] as const), section.map(([, y0, z0]) => [half.add(x), y0, z0] as const)], color);
}

function foundationSquare(k: Sketch, { S, depth, rim }: Metrics) {
    const { pal } = k;
    const plankH = mm(16), subBottom = -mm(52);
    const half = S.mul(0.5);
    k.box(S, plankH, rim, 0, -plankH / 2, half.sub(rim.mul(0.5)), pal.plinthTrim);
    k.box(S, plankH, rim, 0, -plankH / 2, half.neg().add(rim.mul(0.5)), pal.plinthTrim);
    k.box(rim, plankH, S.sub(rim.mul(2)), half.neg().add(rim.mul(0.5)), -plankH / 2, 0, pal.plinthTrim);
    k.box(rim, plankH, S.sub(rim.mul(2)), half.sub(rim.mul(0.5)), -plankH / 2, 0, pal.plinthTrim);
    const innerSpan = S.sub(rim.mul(2));
    const pitch = innerSpan.div(8);
    for (let i = 0; i < 8; i++) {
        k.box(pitch.sub(mm(12)), plankH, innerSpan.sub(mm(12)), innerSpan.mul(-0.5).add(pitch.mul(i + 0.5)), -plankH / 2, 0, pal.deckPrimary);
    }
    k.box(S.sub(mm(6)), mm(36), S.sub(mm(6)), 0, -mm(34), 0, pal.deckSeam);
    if (pal.hullRaked) {
        k.box(S.sub(mm(24)), mm(60), S.sub(mm(24)), 0, -mm(82), 0, pal.plinthBase);
        k.box(S.sub(mm(56)), mm(40), S.sub(mm(56)), 0, -mm(132), 0, pal.plinthTrim);
        k.box(S.sub(mm(150)), depth.sub(mm(152)), S.sub(mm(120)), 0, depth.add(mm(152)).mul(-0.5), 0, pal.plinthBase);
    } else {
        const pierH = depth.sub(mm(84));
        const pierCy = pierH.mul(-0.5).add(subBottom);
        const pierOff = half.sub(mm(130));
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(mm(240), pierH, mm(240), pierOff.mul(sx), pierCy, pierOff.mul(sz), pal.plinthTrim);
        const coreSpan = S.sub(mm(500));
        k.box(coreSpan, pierH, S.sub(mm(80)), 0, pierCy, 0, pal.plinthBase);
        k.box(mm(210), pierH, coreSpan, half.sub(mm(145)).neg(), pierCy, 0, pal.plinthBase);
        k.box(mm(210), pierH, coreSpan, half.sub(mm(145)), pierCy, 0, pal.plinthBase);
        k.box(S.sub(mm(16)), mm(32), S.sub(mm(16)), 0, depth.neg().add(mm(16)), 0, pal.plinthTrim);
    }
}

function foundationTriangle(k: Sketch, { S, depth }: Metrics) {
    const { pal } = k;
    triRing(k, S, -mm(14), 0, 0, mm(92), pal.plinthTrim);
    triRing(k, S, -mm(14), 0, mm(108), mm(292), pal.deckPrimary);
    triFrustum(k, S, -mm(14), 0, mm(308), mm(308), pal.deckPrimary);
    triFrustum(k, S, -mm(52), -mm(14), mm(4), mm(8), pal.deckSeam);
    if (pal.hullRaked) {
        triFrustum(k, S, -mm(112), -mm(52), mm(12), mm(96), pal.plinthBase);
        triFrustum(k, S, -mm(152), -mm(112), mm(96), mm(148), pal.plinthTrim);
        triFrustum(k, S, depth.neg(), -mm(152), mm(148), mm(265), pal.plinthBase);
    } else {
        triFrustum(k, S, depth.neg().add(mm(32)), -mm(52), mm(28), mm(28), pal.plinthBase);
        triFrustum(k, S, depth.neg(), depth.neg().add(mm(32)), mm(10), mm(10), pal.plinthTrim);
    }
}

const PILASTER_INSET = mm(78);

function pilasters(k: Sketch, S: Q, height: N) {
    const xInner = S.mul(0.5).sub(PILASTER_INSET), xTip = S.mul(0.5), zHalf = mm(42);
    const y = q(height).mul(0.5);
    k.prism([[xInner, -zHalf], [xTip, 0], [xInner, zHalf]], height, [0, y, 0], FLAT, k.pal.wallTrim);
    k.prism([[xInner.neg(), zHalf], [xTip.neg(), 0], [xInner.neg(), -zHalf]], height, [0, y, 0], FLAT, k.pal.wallTrim);
}

/** The cladded span of wall between `x0..x1` and `y0..y1`, clipped to the story. */
function wallSpan(k: Sketch, H: Q, x0: N, x1: N, y0Raw: N, y1Raw: N) {
    const { pal } = k;
    const y0 = qmax(0, y0Raw), y1 = qmin(H, y1Raw);
    const w = q(x1).sub(x0), h = y1.sub(y0);
    k.when(w.cmp(">=", mm(24)).and(h.cmp(">=", mm(24))), () => {
        const cx = q(x0).add(x1).mul(0.5), cy = y0.add(y1).mul(0.5);
        k.box(w, h, mm(60), cx, cy, -mm(6), pal.wallInterior);
        const skirt = y0.cmp("<=", mm(12)).and(h.cmp(">", mm(240)));
        k.when(skirt, () => k.decor(() => {
            k.box(w, mm(132), mm(22), cx, y0.add(mm(66)), mm(35), pal.plinthTrim);
            k.box(w, mm(120), mm(12), cx, y0.add(mm(60)), -mm(42), pal.wallTrim);
        }));
        const extY0 = skirt.pick(y0.add(mm(132)), y0);
        const frieze = y1.cmp(">=", H.sub(mm(12))).and(y1.sub(extY0).cmp(">", mm(220)));
        k.when(frieze, () => k.decor(() => {
            k.box(w, mm(124), mm(22), cx, y1.sub(mm(62)), mm(35), pal.wallTrim);
            k.box(w, mm(96), mm(12), cx, y1.sub(mm(48)), -mm(42), pal.wallTrim);
        }));
        const extY1 = frieze.pick(y1.sub(mm(124)), y1);
        const span = extY1.sub(extY0);
        k.when(span.cmp(">", mm(24)), () => {
            const count = qmax(1, Q.call("round", Math.round, [span.div(Q.m(0.33))]));
            const step = span.div(count);
            const batten = qmin(mm(16), step.mul(0.25));
            const strake = step.sub(batten);
            const first = extY0.add(batten).add(strake.mul(0.5));
            // Courses whose centre sits below 880 mm take the accent tone.
            const low = qmin(count, qmax(0, Q.call("ceil", Math.ceil, [q(0.88).sub(extY0).sub(batten.mul(0.5)).div(step).sub(0.5)])));
            const course = (n: Q, start: Q, d: N, zc: N, hh: Q, color: string) => k.push({
                kind: "repeat", mode: "linear", count: n.x, step: v3(0, step, 0),
                solid: { kind: "box", size: v3(w, hh, d), at: v3(cx, start, zc), collider: false, ...k.style(color) },
            });
            course(count, extY0.add(batten.mul(0.5)), mm(21), mm(34.5), batten, pal.wallTrim);
            course(low, first, mm(16), mm(32), strake, pal.wallExteriorAccent);
            course(count.sub(low), first.add(low.mul(step)), mm(16), mm(32), strake, pal.wallExterior);
        });
        k.when(y0.cmp("<", mm(840)).and(y1.cmp(">", mm(960))), () => k.decor(() => k.box(w, mm(46), mm(10), cx, mm(900), -mm(41), pal.wallTrim)));
    });
}

function solidWall(k: Sketch, S: Q, H: Q, height: N) {
    pilasters(k, S, height);
    const inner = S.mul(0.5).sub(PILASTER_INSET);
    wallSpan(k, H, inner.neg(), inner, 0, height);
}

type Mode = WallOpeningSpec["panelMode"];
interface Opening { widthM: Q; heightM: Q; sillM: Q; panelMode: Mode }

/** `clampWallOpening` as expressions. */
function clampOpening(S: Q, H: Q, o: Opening): Opening {
    const widthM = qmin(S.sub(0.36), qmax(0.35, o.widthM));
    const sillM = qmin(H.sub(0.65), qmax(0, o.sillM));
    const heightM = qmin(H.sub(0.14).sub(sillM), qmax(0.35, o.heightM));
    return { widthM, heightM, sillM, panelMode: o.panelMode };
}
/** Whether an opening with this stock sill is a window. The sill's range never crosses 250 mm. */
const high = (o: Opening) => o.sillM.value > 0.25;

/** `drawOpening`: the jamb and stile faces shared by the wall and its leaf, in edge coordinates. */
function drawOpening(spec: Opening) {
    const sash = spec.panelMode === "sash", overhead = spec.panelMode === "overhead", casement = spec.panelMode === "casement";
    const window = sash || (!overhead && high(spec));
    const jamb = 0.028;
    const outer = spec.widthM.mul(0.5), inner = outer.sub(jamb);
    const bottom = qmax(0.002, spec.sillM).add(spec.sillM.cmp(">", 0.025).pick(0.032, 0.014));
    const top = spec.sillM.add(spec.heightM).sub(jamb);
    const leafW = inner.mul(2), leafH = top.sub(bottom);
    const stile = overhead ? q(0.06) : window ? q(0.046) : qmin(0.094, leafW.mul(0.16));
    const leafTop = sash ? bottom.add(leafH.mul(0.56)) : top;
    const depth = window ? 0.034 : 0.044;
    const z = depth / 2 - (sash ? 0.01 : 0);
    const pivot: [Q, Q, Q] = [sash || overhead ? q(0) : casement ? inner : inner.neg(),
        sash ? bottom.add(leafH.mul(0.5)) : overhead ? top : bottom, q(0)];
    const xs = [outer.neg(), inner.neg(), inner.neg().add(stile), inner.sub(stile), inner, outer];
    const positions = [bottom, leafTop, top.add(jamb)].flatMap(y => xs.map(x => [x, y, q(z)] as [Q, Q, Q]));
    const faces = {
        jambs: [[0, 1, 7], [0, 7, 6], [4, 5, 11], [4, 11, 10], [6, 7, 13], [6, 13, 12], [10, 11, 17], [10, 17, 16]],
        stiles: [[1, 2, 8], [1, 8, 7], [3, 4, 10], [3, 10, 9]],
    } as const;
    return { spec, positions, faces, pivot, leafW, leafH, depth, bottom, top };
}
type OpeningDrawing = ReturnType<typeof drawOpening>;

/** A control surface of a drawing's faces, offset by `origin`, for a body placed at `origin`. */
function drawingSurface(d: OpeningDrawing, tag: keyof OpeningDrawing["faces"], shift: P3 = [0, 0, 0]): KhrCadSurfaceSpec {
    return {
        positions: d.positions.map(p => v3(...p.map((v, i) => v.add(shift[i]!)) as [Q, Q, Q])),
        triangles: d.faces[tag].map(f => [...f] as [number, number, number]),
        faceTags: d.faces[tag].map(() => tag),
    };
}

/** `createParametricCutoutWallGeo`: the wall around an opening, with jambs, casing, sill and transom. */
function cutoutWall(k: Sketch, S: Q, H: Q, spec: Opening, jambs?: string) {
    const { pal } = k;
    const { widthM, heightM, sillM, panelMode } = spec;
    pilasters(k, S, H);
    const innerHalf = S.mul(0.5).sub(PILASTER_INSET);
    const x0 = qmax(innerHalf.neg().add(mm(24)), widthM.mul(-0.5));
    const x1 = qmin(innerHalf.sub(mm(24)), widthM.mul(0.5));
    const effW = x1.sub(x0);
    const y0 = qmax(mm(2), sillM);
    const y1 = qmin(H.sub(mm(24)), sillM.add(heightM));
    const effH = y1.sub(y0);
    const casingOutW = mm(64), jambThick = mm(28);
    k.when(x0.add(innerHalf).cmp(">", mm(24)), () => wallSpan(k, H, innerHalf.neg(), x0, 0, H));
    k.when(innerHalf.sub(x1).cmp(">", mm(24)), () => wallSpan(k, H, x1, innerHalf, 0, H));
    k.when(H.sub(y1).cmp(">", mm(24)), () => wallSpan(k, H, x0, x1, y1, H));
    k.when(y0.sub(mm(2)).cmp(">", mm(24)), () => wallSpan(k, H, x0, x1, 0, y0));

    const sillUp = sillM.cmp(">", mm(25));
    const sillPlateH = sillUp.pick(mm(32), mm(14));
    const jambY0 = y0.add(sillPlateH);
    const sideJambH = qmax(mm(40), y1.sub(jambY0));
    if (jambs) k.panel(jambs, "jambs", 0.094, pal.doorFrame);
    else {
        k.box(jambThick, sideJambH, mm(94), x0.add(jambThick / 2), jambY0.add(sideJambH.mul(0.5)), -mm(1), pal.doorFrame);
        k.box(jambThick, sideJambH, mm(94), x1.sub(jambThick / 2), jambY0.add(sideJambH.mul(0.5)), -mm(1), pal.doorFrame);
    }
    const cx = x0.add(x1).mul(0.5);
    k.box(qmax(mm(40), effW.sub(jambThick * 2)), jambThick, mm(94), cx, y1.sub(jambThick / 2), -mm(1), pal.doorFrame);

    const headerH = mm(68);
    const maxCasingSpan = qmin(S.sub(mm(160)), effW.add(casingOutW * 2));
    const sideCasingW = qmax(mm(24), maxCasingSpan.sub(effW).mul(0.5));
    for (const ext of [true, false]) k.decor(() => {
        const cz = ext ? mm(55) : -mm(55), cd = ext ? mm(18) : mm(14);
        k.box(sideCasingW, effH, cd, x0.sub(sideCasingW.mul(0.5)), y0.add(effH.mul(0.5)), cz, pal.wallTrim);
        k.box(sideCasingW, effH, cd, x1.add(sideCasingW.mul(0.5)), y0.add(effH.mul(0.5)), cz, pal.wallTrim);
        k.when(y1.add(headerH).cmp("<=", H.sub(mm(4))), () => k.box(effW.add(sideCasingW.mul(2)).add(ext ? mm(24) : 0), headerH,
            ext ? mm(24) : mm(14), cx, y1.add(headerH / 2), ext ? mm(58) : -mm(55), pal.wallTrim));
    });
    k.when(sillUp, () => k.box(effW.add(sideCasingW.mul(2)).add(mm(20)), sillPlateH, mm(142), cx, y0.add(sillPlateH.mul(0.5)), mm(4), pal.doorFrame));
    k.when(q(1).sub(sillUp), () => k.box(effW, sillPlateH, mm(112), cx, y0.add(sillPlateH.mul(0.5)), -mm(1), pal.hardwareMetal));

    if (panelMode === "sash") {
        const innerTop = y1.sub(jambThick);
        const upperH = qmax(mm(120), innerTop.sub(jambY0).mul(0.48));
        const upperY0 = innerTop.sub(upperH), upperCy = upperY0.add(upperH.mul(0.5));
        const frameW = qmax(mm(120), effW.sub(jambThick * 2).sub(mm(4)));
        const rail = mm(34);
        k.box(rail, upperH, mm(24), cx.sub(frameW.mul(0.5)).add(rail / 2), upperCy, mm(18), pal.doorFrame);
        k.box(rail, upperH, mm(24), cx.add(frameW.mul(0.5)).sub(rail / 2), upperCy, mm(18), pal.doorFrame);
        k.box(frameW.sub(rail * 2), rail, mm(24), cx, innerTop.sub(rail / 2), mm(18), pal.doorFrame);
        k.box(frameW.sub(rail * 2), rail, mm(24), cx, upperY0.add(rail / 2), mm(18), pal.doorFrame);
        const paneW = qmax(mm(40), frameW.sub(rail * 2)), paneH = qmax(mm(40), upperH.sub(rail * 2));
        k.box(mm(18), paneH, mm(20), cx, upperCy, mm(18), pal.doorFrame);
        const halfPaneW = qmax(mm(16), paneW.sub(mm(18)).mul(0.5));
        k.box(halfPaneW, paneH, mm(10), cx.sub(mm(9)).sub(halfPaneW.mul(0.5)), upperCy, mm(18), pal.glassTint);
        k.box(halfPaneW, paneH, mm(10), cx.add(mm(9)).add(halfPaneW.mul(0.5)), upperCy, mm(18), pal.glassTint);
    }
}

/** `buildFramedLeafBox`: a door, casement, sash or overhead leaf inside `xMin..xMax`, `yMin..yMax`. */
function framedLeaf(k: Sketch, xMin: Q, xMax: Q, yMin: Q, yMax: Q, spec: Opening, stiles?: string, stileDepth?: number) {
    const { pal } = k;
    if (stiles) k.panel(stiles, "stiles", stileDepth!, spec.panelMode === "overhead" || high(spec) ? pal.doorFrame : pal.doorPanel);
    const w = xMax.sub(xMin), h = yMax.sub(yMin);
    const cx = xMin.add(xMax).mul(0.5), cy = yMin.add(yMax).mul(0.5);
    const thick = mm(44);

    if (spec.panelMode === "overhead") {
        const secH = h.div(5), stileW = mm(60);
        const innerW = qmax(mm(80), w.sub(stileW * 2));
        if (!stiles) {
            k.box(stileW, h, thick, xMin.add(stileW / 2), cy, 0, pal.doorFrame);
            k.box(stileW, h, thick, xMax.sub(stileW / 2), cy, 0, pal.doorFrame);
        }
        for (let i = 0; i < 5; i++) {
            const sy0 = yMin.add(secH.mul(i));
            const railH = mm(30);
            const bodyH = qmax(mm(24), secH.sub(railH));
            const bodyCy = sy0.add(railH).add(bodyH.mul(0.5));
            k.box(innerW, railH, thick, cx, sy0.add(railH / 2), 0, pal.doorFrame);
            const glazed = i === 3 ? h.cmp(">", 1.2) : q(0);
            k.when(glazed, () => {
                const mW = mm(24);
                const bayW = innerW.sub(mW * 2).div(3);
                for (let b = 0; b < 3; b++) {
                    const bx = xMin.add(stileW).add(bayW.add(mW).mul(b)).add(bayW.mul(0.5));
                    k.box(qmax(mm(20), bayW), bodyH, mm(14), bx, bodyCy, 0, pal.glassTint);
                    if (b < 2) k.box(mW, bodyH, mm(32), bx.add(bayW.mul(0.5)).add(mW / 2), bodyCy, 0, pal.doorFrame);
                }
            });
            k.when(q(1).sub(glazed), () => {
                k.box(innerW, bodyH, mm(26), cx, bodyCy, 0, pal.doorPanel);
                k.when(innerW.cmp(">", mm(120)).and(bodyH.cmp(">", mm(60))), () => k.decor(() => {
                    k.box(innerW.sub(mm(64)), bodyH.mul(0.52), mm(8), cx, bodyCy, mm(17), pal.doorAccent);
                    k.box(innerW.sub(mm(64)), bodyH.mul(0.52), mm(8), cx, bodyCy, -mm(17), pal.doorAccent);
                }));
            });
        }
        k.decor(() => k.box(mm(220), mm(24), mm(22), cx, yMin.add(mm(70)), mm(33), pal.hardwareMetal));
        return;
    }

    if (spec.panelMode === "sash" || high(spec)) {
        const sash = spec.panelMode === "sash";
        const effYMax = sash ? yMin.add(h.mul(0.56)) : yMax;
        const effH = effYMax.sub(yMin), effCy = yMin.add(effYMax).mul(0.5);
        const zOff = sash ? -mm(10) : 0;
        const stile = mm(46);
        const innerW = qmax(mm(60), w.sub(stile * 2)), innerH = qmax(mm(60), effH.sub(stile * 2));
        if (!stiles) {
            k.box(stile, effH, mm(34), xMin.add(stile / 2), effCy, zOff, pal.doorFrame);
            k.box(stile, effH, mm(34), xMax.sub(stile / 2), effCy, zOff, pal.doorFrame);
        }
        k.box(innerW, stile, mm(34), cx, yMin.add(stile / 2), zOff, pal.doorFrame);
        k.box(innerW, stile, mm(34), cx, effYMax.sub(stile / 2), zOff, pal.doorFrame);
        const mT = mm(20);
        k.box(mT, innerH, mm(24), cx, effCy, zOff, pal.doorFrame);
        const qW = qmax(mm(16), innerW.sub(mT).mul(0.5)), qH = qmax(mm(16), innerH.sub(mT).mul(0.5));
        for (const sx of [-1, 1]) {
            const qx = cx.add(qW.mul(0.5).add(mT / 2).mul(sx));
            k.box(qW, mT, mm(22), qx, effCy, zOff, pal.doorFrame);
            for (const sy of [-1, 1]) k.box(qW, qH, mm(10), qx, effCy.add(qH.mul(0.5).add(mT / 2).mul(sy)), zOff, pal.glassTint);
        }
        const latchX = spec.panelMode === "casement" ? xMin.add(stile * 0.55) : xMax.sub(stile * 0.55);
        k.decor(() => sash ? k.box(mm(110), mm(20), mm(18), cx, yMin.add(stile * 0.55), zOff - mm(26), pal.hardwareMetal)
            : k.box(mm(22), mm(82), mm(18), latchX, effCy, zOff - mm(26), pal.hardwareMetal));
        return;
    }

    const stileW = qmin(mm(94), w.mul(0.16));
    const topRailH = mm(104), botRailH = mm(172), midRailH = mm(108);
    const innerW = qmax(mm(70), w.sub(stileW.mul(2)));
    const midY = yMin.add(h.mul(0.46));
    if (!stiles) {
        k.box(stileW, h, thick, xMin.add(stileW.mul(0.5)), cy, 0, pal.doorPanel);
        k.box(stileW, h, thick, xMax.sub(stileW.mul(0.5)), cy, 0, pal.doorPanel);
    }
    k.box(innerW, botRailH, thick, cx, yMin.add(botRailH / 2), 0, pal.doorPanel);
    k.box(innerW, topRailH, thick, cx, yMax.sub(topRailH / 2), 0, pal.doorPanel);
    k.box(innerW, midRailH, thick, cx, midY, 0, pal.doorPanel);

    const lowY0 = yMin.add(botRailH), lowY1 = midY.sub(midRailH / 2);
    const lh = lowY1.sub(lowY0), lcy = lowY0.add(lowY1).mul(0.5);
    k.when(lh.cmp(">", mm(60)), () => {
        k.box(innerW, lh, mm(22), cx, lcy, 0, pal.doorAccent);
        k.when(innerW.cmp(">", mm(90)).and(lh.cmp(">", mm(90))), () => k.decor(() => {
            k.box(innerW.sub(mm(68)), lh.sub(mm(68)), mm(8), cx, lcy, mm(15), pal.doorPanel);
            k.box(innerW.sub(mm(68)), lh.sub(mm(68)), mm(8), cx, lcy, -mm(15), pal.doorPanel);
        }));
    });
    const upY0 = midY.add(midRailH / 2), upY1 = yMax.sub(topRailH);
    const uh = upY1.sub(upY0), ucy = upY0.add(upY1).mul(0.5);
    k.when(uh.cmp(">", mm(60)), () => {
        const mT = mm(20);
        k.box(mT, uh, mm(26), cx, ucy, 0, pal.doorFrame);
        const qW = qmax(mm(16), innerW.sub(mT).mul(0.5)), qH = qmax(mm(16), uh.sub(mT).mul(0.5));
        for (const sx of [-1, 1]) {
            const qx = cx.add(qW.mul(0.5).add(mT / 2).mul(sx));
            k.box(qW, mT, mm(24), qx, ucy, 0, pal.doorFrame);
            for (const sy of [-1, 1]) k.box(qW, qH, mm(12), qx, ucy.add(qH.mul(0.5).add(mT / 2).mul(sy)), 0, pal.glassTint);
        }
    });
    const right = spec.panelMode === "casement";
    const handleX = right ? xMin.add(stileW.mul(0.55)) : xMax.sub(stileW.mul(0.55));
    const handleY = qmin(yMax.sub(mm(140)), qmax(yMin.add(mm(140)), midY));
    const lever = right ? 1 : -1;
    for (const sz of [-1, 1]) k.decor(() => {
        k.box(mm(34), mm(130), mm(8), handleX, handleY, sz * (thick / 2 + mm(4)), pal.hardwareMetal);
        k.cylinder(mm(9), mm(9), mm(32), 6, handleX, handleY, sz * (thick / 2 + mm(24)), pal.hardwareMetal, RX(Math.PI / 2));
        k.box(mm(94), mm(18), mm(18), handleX.add(lever * mm(38)), handleY, sz * (thick / 2 + mm(44)), pal.hardwareMetal);
    });
}

function squareFloor(k: Sketch, S: Q, floor: Q) {
    const { pal } = k;
    const plankH = mm(14), subH = mm(34), joistH = floor.sub(mm(48));
    const span = S.sub(mm(8)), pitch = span.div(8);
    for (let i = 0; i < 8; i++) k.box(pitch.sub(mm(10)), plankH, span, span.mul(-0.5).add(pitch.mul(i + 0.5)), -plankH / 2, 0, pal.floorPrimary);
    k.box(S.sub(mm(12)), subH, S.sub(mm(12)), 0, -plankH - subH / 2, 0, pal.deckSeam);
    const jOuter = S.sub(mm(112)), rimT = mm(68), jCy = joistH.mul(-0.5).sub(mm(48));
    k.box(jOuter, joistH, rimT, 0, jCy, jOuter.mul(0.5).sub(rimT / 2), pal.floorJoist);
    k.box(jOuter, joistH, rimT, 0, jCy, jOuter.mul(-0.5).add(rimT / 2), pal.floorJoist);
    k.box(rimT, joistH, jOuter.sub(rimT * 2), jOuter.mul(-0.5).add(rimT / 2), jCy, 0, pal.floorJoist);
    k.box(rimT, joistH, jOuter.sub(rimT * 2), jOuter.mul(0.5).sub(rimT / 2), jCy, 0, pal.floorJoist);
    for (const jz of [-0.68, 0, 0.68]) k.box(jOuter.sub(rimT * 2).sub(mm(4)), joistH, mm(54), 0, jCy, jz, pal.floorJoist);
}

function triangleFloor(k: Sketch, S: Q, floor: Q) {
    const { pal } = k;
    triRing(k, S, -mm(14), 0, mm(4), mm(96), pal.floorPrimary);
    triFrustum(k, S, -mm(14), 0, mm(112), mm(112), pal.floorPrimary);
    triFrustum(k, S, -mm(48), -mm(14), mm(8), mm(12), pal.deckSeam);
    triFrustum(k, S, floor.neg(), -mm(48), mm(58), mm(64), pal.floorJoist);
}

/** `C12_PHYSICS_SPEC.stairs` as expressions. */
function stairPlan(S: Q, H: Q) {
    const widthM = S.mul(0.45), runM = S.sub(0.3);
    return { steps: 12, widthM, runM, offsetXM: S.mul(-0.68 / 3), landingWidthM: S.sub(widthM).sub(0.2), landingOffsetXM: S.mul(0.72 / 3),
        slope: Q.call("hypot", Math.hypot, [runM, H]) };
}

function stairs(k: Sketch, S: Q, H: Q) {
    const { pal } = k;
    const { steps, widthM, offsetXM, runM, landingWidthM, landingOffsetXM, slope } = stairPlan(S, H);
    const stepH = H.div(steps), stepD = runM.div(steps);
    const zStart = S.mul(-0.5).add(0.15);
    k.box(landingWidthM, mm(48), S.sub(mm(12)), landingOffsetXM, -mm(24), 0, pal.floorPrimary);
    k.box(landingWidthM.sub(mm(40)), mm(92), S.sub(mm(112)), landingOffsetXM, -mm(94), 0, pal.floorJoist);
    // The flight climbs toward +Z: it runs along (H, run) / slope.
    const dy = H.div(slope), dz = runM.div(slope);
    const strT = mm(52);
    const strX0 = offsetXM.sub(widthM.mul(0.5)).add(strT / 2), strX1 = offsetXM.add(widthM.mul(0.5)).sub(strT / 2);
    const midZ = zStart.add(runM.mul(0.5));
    beam(k, strT, mm(170), slope, strX0, H.mul(0.5).sub(mm(76)), midZ, dy, dz, pal.stairStringer);
    beam(k, strT, mm(170), slope, strX1, H.mul(0.5).sub(mm(76)), midZ, dy, dz, pal.stairStringer);
    const treadW = widthM.sub(strT * 2).sub(mm(4));
    for (let i = 0; i < steps; i++) {
        const z0 = zStart.add(stepD.mul(i));
        const treadH = mm(36), riserH = stepH.sub(treadH);
        k.box(treadW, riserH, mm(22), offsetXM, stepH.mul(i).add(riserH.mul(0.5)), z0.add(mm(16)), pal.stairStringer);
        k.box(treadW, treadH, stepD.add(mm(16)), offsetXM, stepH.mul(i + 1).sub(treadH / 2), z0.add(stepD.mul(0.5)), pal.stairTread);
    }
    const railH = mm(860);
    k.box(mm(58), railH, mm(58), strX1, mm(20) + railH / 2, zStart.add(mm(40)), pal.wallTrim);
    k.box(mm(58), railH - mm(40), mm(58), strX1, H.add((railH - mm(80)) / 2), zStart.add(runM).sub(mm(30)), pal.wallTrim);
    for (let b = 2; b < steps; b += 2) {
        k.box(mm(24), railH - mm(44), mm(24), strX1, stepH.mul(b + 1).add((railH - mm(44)) / 2), zStart.add(stepD.mul(b + 0.5)), pal.stairStringer);
    }
    beam(k, mm(48), mm(42), slope, strX1, H.mul(0.5).add(railH), midZ, dy, dz, pal.doorPanel);
}

function street(k: Sketch, S: Q, curbW: Q) {
    const { pal } = k;
    k.box(S.sub(mm(16)), mm(172), S.sub(mm(16)), 0, -mm(134), 0, pal.plinthBase);
    k.box(S, mm(48), S.sub(curbW.mul(2)), 0, -mm(24), 0, pal.streetSurface);
    k.box(S, mm(84), curbW, 0, -mm(6), S.mul(0.5).sub(curbW.mul(0.5)), pal.streetCurb);
    k.box(S, mm(84), curbW, 0, -mm(6), S.mul(-0.5).add(curbW.mul(0.5)), pal.streetCurb);
    k.decor(() => {
        k.box(mm(860), mm(10), mm(110), -mm(680), mm(5), 0, pal.streetMark);
        k.box(mm(860), mm(10), mm(110), mm(680), mm(5), 0, pal.streetMark);
    });
}

/** The square roof: a flat deck inside parapets, or pitched decks with standing seams and end walls. */
function roof(k: Sketch, S: Q, H: Q, style: RoofStyle) {
    const { pal } = k;
    const half = S.mul(0.5);
    if (style === "flat") {
        const pW = mm(120), pH = mm(150), pCy = mm(86) + pH / 2;
        k.box(S, mm(84), S, 0, mm(44), 0, pal.roofFascia);
        k.box(S, pH, pW, 0, pCy, half.sub(pW / 2), pal.roofFascia);
        k.box(S, pH, pW, 0, pCy, half.neg().add(pW / 2), pal.roofFascia);
        k.box(pW, pH, S.sub(pW * 2), half.neg().add(pW / 2), pCy, 0, pal.roofFascia);
        k.box(pW, pH, S.sub(pW * 2), half.sub(pW / 2), pCy, 0, pal.roofFascia);
        k.box(S.sub(pW * 2), mm(22), S.sub(pW * 2), 0, mm(97), 0, pal.roofPrimary);
        return;
    }
    const gable = style === "gable";
    const ridge = gable ? q(0) : half.neg();
    const rise = H.mul(0.5), run = half.sub(ridge);
    const slope = Q.call("hypot", Math.hypot, [run, rise]);
    const thickness = gable ? mm(84) : mm(88), overhang = mm(60), extension = gable ? overhang / 2 : 0;
    for (const side of gable ? [1, -1] : [1]) {
        // The deck's normal (ny, nz) and its run down the slope (dy, dz).
        const ny = run.div(slope), nz = rise.div(slope).mul(side);
        const length = slope.add(gable ? overhang : 2 * overhang);
        const y = rise.mul(0.5).add(ny.mul(L(thickness / 2))).sub(rise.div(slope).mul(L(extension)));
        const z = ridge.add(half).mul(0.5).add(ny.mul(L(extension))).mul(side).add(nz.mul(L(thickness / 2)));
        const dy = nz.neg(), dz = ny;
        beam(k, S.add(mm(80)), thickness, length, 0, y, z, dy, dz, pal.roofPrimary);
        const ribHeight = gable ? mm(30) : mm(32), offset = (thickness + ribHeight) / 2;
        for (let i = 0; i < 7; i++) {
            beam(k, gable ? mm(28) : mm(30), ribHeight, length.sub(mm(16)), S.mul(0.88 * (i / 6 - 0.5)),
                y.add(ny.mul(L(offset))), z.add(nz.mul(L(offset))), dy, dz, pal.roofSeam);
        }
    }
    if (gable) k.box(S.add(mm(96)), mm(96), mm(136), 0, rise.add(mm(74)), 0, pal.roofSeam);
    for (const side of [-1, 1]) {
        const wallX = half.sub(gable ? mm(56) : mm(54)).mul(side);
        k.prism([[half.neg(), 0], [half, 0], [ridge, rise]], mm(72), [wallX, 0, 0], END, pal.wallExterior);
        if (gable) k.box(mm(24), mm(320), mm(260), wallX.add(side * mm(48)), rise.mul(0.44), 0, pal.roofFascia);
    }
}

function triangleRoof(k: Sketch, S: Q, H: Q, style: RoofStyle) {
    const { pal } = k;
    const ridge = H.mul(0.5);
    if (style === "flat") {
        triFrustum(k, S, mm(2), mm(76), 0, 0, pal.roofFascia);
        triRing(k, S, mm(76), mm(156), 0, mm(104), pal.roofFascia);
        triFrustum(k, S, mm(76), mm(104), mm(104), mm(104), pal.roofPrimary);
    } else if (style === "shed") {
        triFrustum(k, S, mm(2), mm(86), -mm(16), 0, pal.roofFascia);
        triFrustum(k, S, mm(86), ridge.mul(0.62), mm(340), mm(6), pal.roofPrimary);
        triFrustum(k, S, ridge.mul(0.62), ridge.mul(0.72), mm(390), mm(340), pal.roofSeam);
    } else {
        triFrustum(k, S, mm(2), mm(88), -mm(18), 0, pal.roofFascia);
        triFrustum(k, S, mm(88), ridge, S.div(Math.sqrt(12)).sub(mm(36)), -mm(10), pal.roofPrimary);
        k.cylinder(mm(44), mm(112), mm(180), 6, 0, ridge.add(mm(90)), 0, pal.roofSeam);
    }
}

/** `slopedDeck`: a deck rising `story` across the bay toward +Z, or the vertical gable end of a pair. */
function slopedDeck(k: Sketch, kind: PieceKind, S: Q, H: Q) {
    const { pal } = k;
    const half = S.mul(0.5);
    if (kind === "RoofGable") {
        k.prism([[half.neg(), 0], [half, 0], [half, H]], 0.08, [0, 0, 0], [0, 0, 0, 1], pal.wallExterior);
        return;
    }
    const triangular = kind === "RoofTriangleSlope";
    const corners: [Q, Q][] = triangular ? triangle(S, 0) : [[half.neg(), half.neg()], [half, half.neg()], [half, half], [half.neg(), half]];
    const low = triangular ? S.div(3).mul(-Math.sqrt(3) / 2) : half.neg();
    const top = triangular ? S.div(3).mul(Math.sqrt(3)) : half;
    const rise = H.div(top.sub(low));
    const lift = (z: N) => q(z).sub(low).mul(rise);
    const normalLength = Q.call("hypot", Math.hypot, [1, rise]);
    const n: P3 = [0, q(1).div(normalLength), rise.neg().div(normalLength)];
    k.plate(corners.map(([x, z]) => [x, lift(z), z] as const), n, 0.09, pal.roofPrimary);
    for (let i = -3; i <= 3; i++) {
        const x = S.mul(i / 8);
        const end = triangular ? top.sub(S.mul(Math.abs(i) / 8).add(0.015).mul(Math.sqrt(3))) : top;
        const xs = [x.sub(0.014), x.add(0.014)];
        k.plate([[xs[0]!, lift(low), low], [xs[1]!, lift(low), low], [xs[1]!, lift(end), end], [xs[0]!, lift(end), end]], n, 0.128, pal.roofSeam);
    }
}

/** `hatchPlan`: the opening, hinge datum and clearances shared by the floor, leaf and joint. */
function hatchPlan(S: Q, triangular: boolean) {
    const width = S.mul(0.3), length = S.mul(0.36);
    const z = triangular ? S.mul(-0.046) : q(0);
    const clearance = 0.006;
    return { width, length, z, hingeZ: z.sub(length.mul(0.5)).add(clearance),
        leafWidth: width.sub(2 * clearance), leafLength: length.sub(2 * clearance), thickness: 0.06 };
}

function floorFrame(k: Sketch, S: Q, triangular: boolean, thickness: Q) {
    const { pal } = k;
    const { width, length, z } = hatchPlan(S, triangular);
    const half = S.mul(0.5);
    const corners: [Q, Q][] = triangular ? triangle(S, 0) : [[half.neg(), half.neg()], [half, half.neg()], [half, half], [half.neg(), half]];
    const rect = (w: Q, l: Q): [Q, Q][] => [[w.mul(-0.5), z.sub(l.mul(0.5))], [w.mul(0.5), z.sub(l.mul(0.5))], [w.mul(0.5), z.add(l.mul(0.5))], [w.mul(-0.5), z.add(l.mul(0.5))]];
    const flat = (pts: [Q, Q][]) => pts.map(([x, zz]) => [x, zz.neg()] as const);
    const rim = rect(width.add(0.08), length.add(0.08));
    k.prism(flat(corners), thickness, [0, thickness.mul(-0.5), 0], FLAT, pal.floorPrimary, [flat(rim)]);
    k.prism(flat(rim), thickness, [0, thickness.mul(-0.5), 0], FLAT, pal.floorJoist, [flat(rect(width, length))]);
}

/** `hatchPanel` in the hatch body's frame, whose origin is the hinge. */
function hatchPanel(k: Sketch, plan: ReturnType<typeof hatchPlan>) {
    const { pal } = k;
    const { leafWidth: w, leafLength: l, thickness: h } = plan;
    const plank = w.div(5);
    for (let i = 0; i < 5; i++) k.box(plank, h - 0.012, l, plank.mul(i - 2), -(h - 0.012) / 2, l.mul(0.5), i % 2 ? pal.floorPrimary : pal.floorJoist);
    for (const side of [-1, 1]) k.decor(() => {
        const x = w.mul(side * 0.32);
        k.box(0.055, 0.012, l, x, -h + 0.006, l.mul(0.5), pal.hardwareMetal);
        for (const t of [0.12, 0.88]) k.box(0.022, 0.004, 0.022, x, 0.002, l.mul(t), pal.hardwareMetal);
    });
}

/** `foldingLadder`: rails and treads folded under the lid. Returns the ladder's mass. */
function foldingLadder(k: Sketch, plan: ReturnType<typeof hatchPlan>) {
    const { pal } = k;
    const span = plan.leafWidth.mul(0.48), length = plan.leafLength.sub(0.08), rail = 0.032;
    const rungs = qmax(3, Q.call("ceil", Math.ceil, [length.div(Q.m(0.225))]));
    for (const side of [-1, 1]) k.box(rail, 0.032, length, span.mul(side / 2), 0, length.mul(0.5), pal.hardwareMetal);
    const pitch = length.div(rungs);
    k.push({ kind: "repeat", mode: "linear", count: rungs.x, step: v3(0, 0, pitch),
        solid: { kind: "box", size: v3(span.sub(rail), 0.018, 0.036), at: v3(0, 0, pitch.mul(0.5)), ...k.style(pal.floorPrimary) } });
    const volume = (...size: N[]) => size.map(s => `(${L(s).expr})/m(1)`).join("*");
    return `kg(2700)*2*${volume(rail, 0.032, length)} + kg(680)*(${rungs.expr})*${volume(span.sub(rail), 0.018, 0.036)}`;
}

/** What the drawn pieces of one asset add up to: the static structure's solids, the jointed bodies and their panels. */
export interface PieceOut {
    readonly pal: C12SkinPalette;
    readonly metrics: Metrics;
    readonly structure: KhrCadSolid[];
    readonly bodies: KhrCadBodySpec[];
    readonly surfaces: Record<string, KhrCadSurfaceSpec>;
}
export type { Opening, OpeningDrawing };
export { clampOpening, drawOpening };

/** A surface's control points moved to where the piece stands. */
function placedSurface(surface: KhrCadSurfaceSpec, pose?: Pose): KhrCadSurfaceSpec {
    return pose ? { ...surface, positions: surface.positions.map(p => v3(...place(p, pose))) } : surface;
}

/** Draws a static piece into the structure. A framed wall takes the drawing it shares with its leaf, if it has one. */
export function drawStatic(out: PieceOut, kind: PieceKind, index: number, pose: Pose | undefined,
    { opening, drawing, roofStyle = "flat" }: { opening?: Opening; drawing?: OpeningDrawing; roofStyle?: RoofStyle }) {
    const { S, H, floor, curb } = out.metrics;
    const k = new Sketch(out.pal, finish(out.pal, kind), pose, out.structure);
    const jambs = drawing && `Jambs_${index}`;
    if (drawing) out.surfaces[jambs!] = placedSurface(drawingSurface(drawing, "jambs"), pose);
    switch (kind) {
        case "FoundationSquare": foundationSquare(k, out.metrics); break;
        case "FoundationTriangle": foundationTriangle(k, out.metrics); break;
        case "Street": street(k, S, curb); break;
        case "Wall": case "HalfWall": case "LowWall": solidWall(k, S, H, H.mul(wallHeight(kind, 1))); break;
        case "Doorway": case "WindowWall": case "WallFrame": cutoutWall(k, S, H, opening!, jambs); break;
        case "Floor": squareFloor(k, S, floor); break;
        case "FloorTriangle": triangleFloor(k, S, floor); break;
        case "FloorFrame": case "FloorTriangleFrame": floorFrame(k, S, kind === "FloorTriangleFrame", floor); break;
        case "Roof": roof(k, S, H, roofStyle); break;
        case "RoofTriangle": triangleRoof(k, S, H, roofStyle); break;
        case "RoofSlope": case "RoofGable": case "RoofTriangleSlope": slopedDeck(k, kind, S, H); break;
        case "Stairs": stairs(k, S, H); break;
        default: throw new RangeError("C12 piece without a static drawing: " + kind);
    }
}

const DRIVE = (stiffness: number, damping: number) => ({ mode: "force" as const, stiffness, damping, positionTarget: 0, velocityTarget: 0 });
const axisTurned = (axis: [number, number, number], yaw: number): [number, number, number] =>
    new Vector3(...axis).applyAxisAngle(new Vector3(0, 1, 0), yaw).toArray().map(exact) as [number, number, number];

/** Draws a leaf piece's jointed bodies: a door, sash, garage door or pair of doors, or a hatch lid and its ladder. */
export function drawLeaf(out: PieceOut, kind: PieceKind, index: number, pose: Pose | undefined, opening?: Opening, drawing?: OpeningDrawing) {
    const { pal, metrics: { S, H }, bodies, surfaces } = out;
    const yaw = pose?.yaw ?? 0;
    const at = (v: readonly [N, N, N]) => pose ? v3(...place(v, pose)) : v3(...v);
    const turned = (extra = 0) => yaw + extra ? { quat: yawQuat(yaw + extra) } : {};
    if (kind === "LadderHatch" || kind === "LadderHatchTriangle") {
        const plan = hatchPlan(S, kind === "LadderHatchTriangle");
        const lid = new Sketch(pal, finish(pal, kind)), ladder = new Sketch(pal, finish(pal, kind));
        hatchPanel(lid, plan);
        const ladderMass = foldingLadder(ladder, plan);
        const hatch = `Hatch_${index}`, hinge = at([0, 0, plan.hingeZ]), axis = axisTurned([1, 0, 0], yaw);
        bodies.push({ id: hatch, at: hinge, ...turned(), colliderMaterial: SURFACE, solids: lid.solids, extras: { role: "hatch" },
            motion: { mass: `kg(24)*(${plan.leafWidth.expr})/m(1)*(${plan.leafLength.expr})/m(1)` },
            joint: { parent: "Structure_Static", kind: "revolute", anchor: { worldPivot: hinge, worldAxis: axis },
                range: [-Math.PI * 0.48, 0], drive: DRIVE(85, 16) } });
        const fold = at([0, -plan.thickness - 0.018, plan.hingeZ.add(0.04)]);
        bodies.push({ id: `Ladder_${index}`, at: fold, ...turned(), colliderMaterial: SURFACE, solids: ladder.solids, extras: { role: "ladder" },
            motion: { mass: ladderMass },
            joint: { parent: hatch, kind: "revolute", anchor: { worldPivot: fold, worldAxis: axis }, range: [0, Math.PI * 0.96], drive: DRIVE(120, 18) } });
        return;
    }
    const spec = opening!;
    if (spec.panelMode === "open") return;
    const double = kind === "DoubleDoor";
    const d = double ? drawOpening({ ...spec, widthM: spec.widthM.mul(0.5), panelMode: "hinged" }) : drawing;
    const mode = (d?.spec ?? spec).panelMode;
    const sash = mode === "sash", overhead = mode === "overhead", casement = mode === "casement";
    // Without a drawing shared with its wall, a leaf hangs 15 mm inside the opening.
    const leafW = d?.leafW ?? qmax(0.24, spec.widthM.sub(0.03)), leafH = d?.leafH ?? qmax(0.24, spec.heightM.sub(0.03));
    for (const right of double ? [false, true] : [false]) {
        const id = `PanelLeaf_${index}` + (right ? "_R" : "");
        // The leaf's frame: its hinge, turned a half turn for the right leaf of a pair.
        let pivot: [Q, Q, Q];
        if (d) {
            const px = double ? d.pivot[0].sub(spec.widthM.mul(0.25)) : d.pivot[0];
            pivot = [right ? px.neg() : px, d.pivot[1], q(0)];
        } else if (sash) pivot = [q(0), spec.sillM.add(0.015).add(leafH.mul(0.5)), q(0)];
        else if (overhead) pivot = [q(0), spec.sillM.add(spec.heightM).sub(0.015), q(0)];
        else pivot = [casement ? spec.widthM.mul(0.5).sub(0.015) : spec.widthM.mul(-0.5).add(0.015), spec.sillM.add(0.015), q(0)];
        const bodyAt = at(pivot);
        let stiles: string | undefined;
        if (d) {
            stiles = `Stiles_${index}` + (right ? "_R" : "");
            // A panel's control points are in the body's own axes, offset by the body's position.
            const origin = bodyAt.map(Q.raw);
            surfaces[stiles] = drawingSurface(d, "stiles", [origin[0]!.sub(d.pivot[0]), origin[1]!.sub(d.pivot[1]), origin[2]!.sub(d.pivot[2])]);
        }
        const k = new Sketch(pal, finish(pal, kind));
        const zero = q(0), leafSpec = d?.spec ?? spec;
        if (sash) framedLeaf(k, leafW.mul(-0.5), leafW.mul(0.5), leafH.mul(-0.5), leafH.mul(0.5), leafSpec, stiles, d?.depth);
        else if (overhead) framedLeaf(k, leafW.mul(-0.5), leafW.mul(0.5), leafH.neg(), zero, leafSpec, stiles, d?.depth);
        else if (casement) framedLeaf(k, leafW.neg(), zero, zero, leafH, leafSpec, stiles, d?.depth);
        else framedLeaf(k, zero, leafW, zero, leafH, leafSpec, stiles, d?.depth);
        const effH = sash ? leafH.mul(0.56) : leafH;
        const headroom = qmax(0.08, H.sub(spec.sillM.add(spec.heightM.mul(0.56))).sub(0.06));
        const travel = sash ? qmin(leafH.mul(0.44), headroom) : q(Number((Math.PI * 0.48).toFixed(4)));
        const range: [Q, Q] = casement || right ? [travel.neg(), q(0)] : [q(0), travel];
        bodies.push({
            id, at: bodyAt, ...turned(right ? Math.PI : 0), colliderMaterial: SURFACE, solids: k.solids,
            motion: { mass: `max(kg(4), kg(12)*(${leafW.expr})/m(1)*(${effH.expr})/m(1))`, gravityFactor: sash || overhead ? 0 : 1 },
            joint: { parent: "Structure_Static", kind: sash ? "prismatic" : "revolute",
                anchor: { worldPivot: bodyAt, worldAxis: axisTurned(overhead ? [1, 0, 0] : [0, 1, 0], yaw) }, range: [range[0].x, range[1].x],
                drive: DRIVE(sash ? 220 : overhead ? 260 : 160, sash ? 24 : overhead ? 28 : 18) },
            extras: { role: high(spec) ? "window" : "door" },
        });
    }
}

export const C12_SLUGS = PIECE_KINDS.map(kind => {
    const skin = [...CONSTRUCTION_STOCK.values()].find(item => item.skinPieceKind === kind);
    return { kind, slug: skin?.slug ?? kind.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase(), item: skin };
});

const STORY_KINDS = new Set<PieceKind>(["DoorLeaf", "Doorway", "Stairs", "Wall", "HalfWall", "LowWall", "WindowLeaf", "WindowWall",
    "WallFrame", "DoubleDoor", "GarageDoor", "RoofGable", "RoofSlope", "RoofTriangleSlope", "Roof", "RoofTriangle"]);
const FRAMED = new Set<PieceKind>(["Doorway", "WindowWall", "WallFrame"]);

function param(id: string, label: string, stock: number, handle?: KhrCadParam["handle"]): KhrCadParam {
    return { id, label, unit: "m", displayUnit: "mm", default: stock, min: Number((stock * 0.75).toPrecision(15)),
        max: Number((stock * 1.25).toPrecision(15)), step: 0.001, ...(handle && { handle }) };
}

/** One C12 piece as a khr3 CAD schema. A leaf piece carries the wall or floor it hangs in. */
export function c12Document(kind: PieceKind, theme: C12SkinThemeId = "rambler"): KhrCadDocument {
    const pal = C12_SKIN_THEMES[theme];
    const { slug, item } = C12_SLUGS.find(s => s.kind === kind)!;
    const host = hosts[kind];
    const frame = host ?? kind;
    const params: KhrCadParam[] = [];
    const use = (id: string, label: string, stock: number, handle?: KhrCadParam["handle"]) => {
        params.push(param(id, label, stock, handle));
        return Q.param(id, stock);
    };
    const S = use("bayWidthM", "Bay", SIDE_METERS, { position: ["bayWidthM / 2", 0, 0], tangent: [0.5, 0, 0] });
    const depth = kind.startsWith("Foundation")
        ? use("foundationDepthM", "Depth", 0.22, { position: [0, "-foundationDepthM", "bayWidthM / 2"], tangent: [0, -1, 0] }) : q(0.22);
    const rim = kind === "FoundationSquare"
        ? use("rimWidthM", "Rim", 0.11, { position: [0, 0, "rimWidthM - bayWidthM / 2"], tangent: [0, 0, 1] }) : q(0.11);
    const H = STORY_KINDS.has(kind) ? use("storyHeightM", "Story", STORY_METERS, { position: [0, "storyHeightM", 0], tangent: [0, 1, 0] }) : q(STORY_METERS);
    const decked = ["Floor", "FloorTriangle", "FloorFrame", "FloorTriangleFrame"].includes(frame);
    const floor = decked ? use("floorDepthM", "Floor depth", 0.14, { position: [0, "-floorDepthM", "bayWidthM / 2"], tangent: [0, -1, 0] }) : q(0.14);
    const curb = kind === "Street" ? use("curbWidthM", "Curb", 0.18, { position: [0, 0.036, "bayWidthM / 2 - curbWidthM"], tangent: [0, 0, -1] }) : q(0.18);
    const metrics: Metrics = { S, H, depth, rim, floor, curb };

    let opening: Opening | undefined;
    if (FRAMED.has(frame)) {
        const spec = stockOpening(kind);
        const raw = { widthM: Q.param("openingWidthM", spec.widthM), heightM: Q.param("openingHeightM", spec.heightM),
            sillM: spec.sillM ? Q.param("sillM", spec.sillM) : q(0), panelMode: spec.panelMode };
        opening = clampOpening(S, H, raw);
        // The pins sit on the opening as drawn. An opening never outgrows the stock bay's jambs.
        const clear = clampOpening(q(SIDE_METERS), q(STORY_METERS), { ...raw, widthM: q(Infinity), heightM: q(Infinity) });
        const { widthM, heightM, sillM } = opening;
        const top = sillM.add(heightM);
        const limit = (p: KhrCadParam, max: number) => params.push({ ...p, max: Math.min(p.max, max) });
        limit(param("openingWidthM", "Opening width", spec.widthM,
            { position: [widthM.mul(0.5).x, sillM.add(heightM.mul(0.5)).x, 0], tangent: [0.5, 0, 0] }), clear.widthM.value);
        limit(param("openingHeightM", "Opening height", spec.heightM, { position: [0, top.x, 0], tangent: [0, 1, 0] }), clear.heightM.value);
        if (spec.sillM) use("sillM", "Sill", spec.sillM, { position: [0, sillM.x, 0], tangent: [0, 1, 0] });
    }

    const out: PieceOut = { pal, metrics, structure: [], bodies: [], surfaces: {} };
    const leaf = host && opening && kind !== "LadderHatch" && kind !== "LadderHatchTriangle";
    const drawing = leaf ? drawOpening(opening!) : undefined;
    drawStatic(out, frame, 0, undefined, { opening, drawing, roofStyle: "gable" });
    const sockets = paperWorldSockets(frame, latticePose(0, 0, 0)).map((socket, i) => ({
        id: `Socket_${socket.kind}_${i}`,
        at: v3(S.mul(toFloat(socket.mid.x) / SIDE_METERS), H.mul(toFloat(socket.mid.y) / STORY_METERS), S.mul(toFloat(socket.mid.z) / SIDE_METERS)),
        ...(yawToFloat(socket.yaw) && { quat: RY(yawToFloat(socket.yaw)) }),
    }));
    out.bodies.unshift({ id: "Structure_Static", motion: "kinematic", colliderMaterial: SURFACE, solids: out.structure, sockets,
        extras: { role: "structure" } });
    if (host) drawLeaf(out, kind, 1, undefined, opening, drawing);
    const { bodies, surfaces } = out;

    const catalog = item ? { file: item.file, category: item.category, slot: item.slot, kind: item.skinPieceKind } : { category: "c12", slot: "c12", kind };
    return { name: item?.label ?? slug, units: "m", params, ...(Object.keys(surfaces).length && { surfaces }), bodies, extras: { catalog } };
}

export const C12_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.fromEntries(C12_SLUGS.map(({ kind, slug }) => [slug, c12Document(kind)]));
