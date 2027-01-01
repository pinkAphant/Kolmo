// Kolmo's eleven screens as khr3 CAD schemas. Each archetype is drawn once, with every measurement an
// expression of its width, height and depth, so <KhrCad> redraws it from its pins. Fascias, bezels and
// glass are control-surface panels on planes written as expressions, so a raked screen stays raked.
// Each `Socket_Screen*` carries its display technology and its glass size, which follows the pins.
import type { KhrCadBodySpec, KhrCadDocument, KhrCadParam, KhrCadSocketSpec, KhrCadSolid, KhrCadSurfaceSpec, Quat } from "@khr3/cad";
import { Color, Euler, Matrix4, Quaternion, ShapeUtils, Vector2, Vector3 } from "three";
import { Q, qmin, v2, v3 } from "../cad/quantity.ts";
import { screenProfiles } from "./profiles.ts";
import type { ScreenDisplayTech } from "./meta.ts";
import { SCREEN_ARCHETYPE_IDS, screenMassKg, type ScreenArchetypeId } from "./screenIds.ts";

type N = number | Q;
type P2 = readonly [N, N];
type P3 = readonly [N, N, N];
const q = Q.of;
const L = (n: N) => n instanceof Q && !n.literal ? n : Q.m(Q.of(n).value);
const quatOf = (r: Quaternion): Quat => [r.x, r.y, r.z, r.w];
const euler = (rot?: readonly [number, number, number]) => new Quaternion().setFromEuler(new Euler(...(rot ?? [0, 0, 0])));

interface Finish { color: string; roughness: number; metalness: number }
const hex = (c: number) => "#" + new Color(c).getHexString();
const finish = (c: number, roughness: number, metalness = 0): Finish => ({ color: hex(c), roughness, metalness });
const MAT = {
    chassis: finish(0x262b36, 0.58, 0.22), bezel: finish(0x151820, 0.44, 0.28), metal: finish(0x64748b, 0.34, 0.78),
    accent: finish(0x38bdf8, 0.32, 0.15), glass: finish(0x06090f, 0.14, 0.12),
};

/** A plane: origin and unit axes, each component an expression. */
interface Plane { o: [Q, Q, Q]; u: [Q, Q, Q]; v: [Q, Q, Q]; n: [Q, Q, Q] }
const add3 = (a: readonly Q[], b: readonly Q[]): [Q, Q, Q] => [a[0]!.add(b[0]!), a[1]!.add(b[1]!), a[2]!.add(b[2]!)];
const scale3 = (a: readonly Q[], s: N): [Q, Q, Q] => [a[0]!.mul(s), a[1]!.mul(s), a[2]!.mul(s)];
const cross = (a: readonly Q[], b: readonly Q[]): [Q, Q, Q] =>
    [a[1]!.mul(b[2]!).sub(a[2]!.mul(b[1]!)), a[2]!.mul(b[0]!).sub(a[0]!.mul(b[2]!)), a[0]!.mul(b[1]!).sub(a[1]!.mul(b[0]!))];
/** A unit vector. A direction mixing fixed and drawn components keeps its fixed ones as lengths. */
const unit = (raw: readonly Q[]): [Q, Q, Q] => {
    const a = raw.every(c => c.literal) ? raw : raw.map(c => c.literal ? L(c.value) : c);
    const len = Q.call("hypot", Math.hypot, [a[0]!, a[1]!, a[2]!]);
    return [a[0]!.div(len), a[1]!.div(len), a[2]!.div(len)];
};
/** `makePlaneBasis3D`: `u` along `uDir`, the normal `u × vHint`, and `v = n × u`. */
function plane(origin: P3, uDir: P3, vHint: P3): Plane {
    const u = unit(uDir.map(q)), n = unit(cross(u, vHint.map(q))), v = cross(n, u);
    return { o: origin.map(q) as [Q, Q, Q], u, v, n };
}
const onPlane = (p: Plane, x: N, y: N, z: N = 0): [Q, Q, Q] =>
    add3(add3(add3(p.o, scale3(p.u, L(x))), scale3(p.v, L(y))), scale3(p.n, L(z)));
/** The plane's frame as a quaternion, at the stock parameters. */
const frame = (p: Plane): Quat => {
    const val = (a: readonly Q[]) => new Vector3(a[0]!.value, a[1]!.value, a[2]!.value);
    return quatOf(new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(val(p.u), val(p.v), val(p.n))));
};

/** `roundedRectProfile`, with the corner arcs fixed in size and the corners following the pins. */
const rect = (w: N, h: N, cx: N = 0, cy: N = 0): [Q, Q][] => {
    const hw = q(w).mul(0.5), hh = q(h).mul(0.5), x = q(cx), y = q(cy);
    return [[x.sub(hw), y.sub(hh)], [x.add(hw), y.sub(hh)], [x.add(hw), y.add(hh)], [x.sub(hw), y.add(hh)]];
};
/** `filletPolygon2D`'s arc points for each corner of a stock polygon. */
function filletArcs(pts: readonly (readonly [number, number])[], radius: number, arcSegs: number): [number, number][][] {
    const n = pts.length, segs = Math.max(2, Math.min(12, Math.round(arcSegs)));
    return pts.map((curr, i) => {
        const prev = pts[(i - 1 + n) % n]!, next = pts[(i + 1) % n]!;
        const keep: [number, number][] = [[curr[0], curr[1]]];
        const vpx = prev[0] - curr[0], vpy = prev[1] - curr[1], vnx = next[0] - curr[0], vny = next[1] - curr[1];
        const lp = Math.hypot(vpx, vpy), ln = Math.hypot(vnx, vny);
        if (lp < 1e-5 || ln < 1e-5) return keep;
        const dpx = vpx / lp, dpy = vpy / lp, dnx = vnx / ln, dny = vny / ln;
        const alpha = Math.acos(Math.max(-1, Math.min(1, dpx * dnx + dpy * dny)));
        if (alpha < 1e-2 || Math.PI - alpha < 1e-2) return keep;
        const tanHalf = Math.tan(alpha / 2), sinHalf = Math.sin(alpha / 2);
        if (tanHalf < 1e-5 || sinHalf < 1e-5) return keep;
        const tanDist = Math.min(radius / tanHalf, 0.42 * Math.min(lp, ln)), rEff = tanDist * tanHalf;
        if (rEff <= 1e-4) return keep;
        const t1x = curr[0] + dpx * tanDist, t1y = curr[1] + dpy * tanDist, t2x = curr[0] + dnx * tanDist, t2y = curr[1] + dny * tanDist;
        const bx = dpx + dnx, by = dpy + dny, bl = Math.hypot(bx, by);
        if (bl < 1e-6) return keep;
        const cx = curr[0] + (bx / bl) * (rEff / sinHalf), cy = curr[1] + (by / bl) * (rEff / sinHalf);
        const a1 = Math.atan2(t1y - cy, t1x - cx);
        let delta = Math.atan2(t2y - cy, t2x - cx) - a1;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        return Array.from({ length: segs + 1 }, (_, k) => [cx + Math.cos(a1 + delta * k / segs) * rEff, cy + Math.sin(a1 + delta * k / segs) * rEff] as [number, number]);
    });
}
/** A filleted outline: each arc point is its corner, which follows the pins, plus its offset at stock. */
function fillet(points: readonly P2[], radius: number, segs: number): [Q, Q][] {
    if (!(radius > 1e-4)) return points.map(([x, y]) => [q(x), q(y)]);
    const stock = points.map(([x, y]) => [q(x).value, q(y).value] as [number, number]);
    return filletArcs(stock, radius, segs).flatMap((arc, i) =>
        arc.map(([x, y]) => [q(points[i]![0]).add(x - stock[i]![0]), q(points[i]![1]).add(y - stock[i]![1])] as [Q, Q]));
}
const roundRect = (w: N, h: N, r: number, segs: number) => fillet(rect(w, h), r, segs);

const ccw = (pts: readonly P2[]) => {
    let a = 0;
    pts.forEach(([x, y], i) => { const [u, w] = pts[(i + 1) % pts.length]!; a += q(x).value * q(w).value - q(u).value * q(y).value; });
    return a >= 0 ? [...pts] : [...pts].reverse();
};

class Screen {
    readonly solids: KhrCadSolid[] = [];
    readonly sockets: KhrCadSocketSpec[] = [];
    private seq = 0;
    /** A body's panels are written at their places in the asset: the compiler offsets them to the body. */
    constructor(readonly surfaces: Record<string, KhrCadSurfaceSpec>) {}
    private style(m: Finish) { return { color: m.color, roughness: m.roughness, metalness: m.metalness }; }
    box(name: string, size: P3, pos: P3, m: Finish, rot?: readonly [number, number, number]) {
        this.solids.push({ kind: "box", name, size: v3(...size), at: v3(...pos), ...(rot && { quat: quatOf(euler(rot)) }), ...this.style(m) });
    }
    lathe(name: string, profile: readonly P2[], sides: number, pos: P3, m: Finish, rot?: readonly [number, number, number]) {
        this.solids.push({ kind: "revolve", name, profile: profile.map(([r, y]) => v2(r, y)), segments: sides, at: v3(...pos),
            ...(rot && { quat: quatOf(euler(rot)) }), ...this.style(m) });
    }
    /** `makeRing`: a ring in its XY plane, `depth` along Z. */
    ring(name: string, outer: number, inner: number, depth: number, sides: number, pos: P3, m: Finish, rot?: readonly [number, number, number]) {
        this.solids.push({ kind: "profile", name, depth, at: v3(...pos), quat: quatOf(euler(rot).multiply(new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0)))),
            profile: { kind: "annulus", diameterM: outer * 2, boreM: inner * 2, segments: sides }, ...this.style(m) });
    }
    /** `makeTaperedStrut` between two fixed points. */
    strut(name: string, start: readonly number[], end: readonly number[], r0: number, r1: number, sides: number, m: Finish) {
        const a = new Vector3(...start), b = new Vector3(...end), dir = b.clone().sub(a);
        this.solids.push({ kind: "cylinder", name, height: dir.length(), radiusBottom: r0, radiusTop: r1, segments: sides,
            at: a.clone().add(b).multiplyScalar(0.5).toArray(), quat: quatOf(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.normalize())), ...this.style(m) });
    }
    /** A flat plate with holes, as a control-surface panel on `p`. `mode` says which side of the plane it fills. */
    plate(name: string, outline: readonly P2[], holes: readonly (readonly P2[])[], p: Plane, depth: N, m: Finish,
        opts: { mode?: "inward" | "centered" | "outward"; corner?: number; segs?: number } = {}) {
        const contour = ccw(opts.corner ? fillet(outline, opts.corner, opts.segs ?? 2) : outline);
        const cuts = holes.map(h => ccw(h).reverse());
        const flat = (pts: readonly P2[]) => pts.map(([x, y]) => new Vector2(q(x).value, q(y).value));
        const tris = ShapeUtils.triangulateShape(flat(contour), cuts.map(flat));
        const all = [...contour, ...cuts.flat()];
        const mode = opts.mode ?? "inward", d = q(depth);
        const top = mode === "inward" ? q(0) : mode === "centered" ? d.mul(0.5) : d;
        const positions = all.map(([x, y]) => v3(...onPlane(p, x, y, top)));
        // Wind each face about the plane's normal, so the panel fills toward -n.
        const triangles = tris.map(([a, b, c]) => {
            const [pa, pb, pc] = [a, b, c].map(i => new Vector2(q(all[i!]![0]).value, q(all[i!]![1]).value));
            return (pb!.x - pa!.x) * (pc!.y - pa!.y) - (pb!.y - pa!.y) * (pc!.x - pa!.x) >= 0 ? [a!, b!, c!] : [a!, c!, b!];
        }) as [number, number, number][];
        this.panelOf(name, positions, triangles, d, m);
    }
    panelOf(name: string, positions: KhrCadSurfaceSpec["positions"], triangles: [number, number, number][], thickness: N, m: Finish) {
        const id = `${name}_${this.seq++}`;
        this.surfaces[id] = { positions, triangles, faceTags: triangles.map(() => name) };
        this.solids.push({ kind: "panel", name, surface: id, tag: name, thickness: q(thickness).x, ...this.style(m) });
    }
    /** `loftSections`: a block between two rectangular stations along Z. */
    block(name: string, rear: Station, front: Station, m: Finish) {
        const ring = (s: Station) => [[s.halfWBot, s.yBot, s.z], [q(s.halfWBot).neg(), s.yBot, s.z], [q(s.halfWTop).neg(), s.yTop, s.z], [s.halfWTop, s.yTop, s.z]] as P3[];
        this.solids.push({ kind: "loft", name, rings: [ring(rear), ring(front)].map(r => r.map(pt => v3(...pt))), ...this.style(m) });
    }
    loft(name: string, rings: readonly (readonly P3[])[], m: Finish) {
        this.solids.push({ kind: "loft", name, rings: rings.map(r => r.map(pt => v3(...pt))), ...this.style(m) });
    }
    /** `sweepPipe`: a round pipe along a spline through `points`. */
    pipe(name: string, points: readonly P3[], radius: number, m: Finish, tubular: number, radial: number) {
        this.solids.push({ kind: "sweep", name, section: { kind: "circle", radius, segments: Math.max(5, radial) },
            path: { kind: "spline", controlPoints: points.map(pt => v3(...pt)), segments: Math.max(points.length * 3, tubular) }, ...this.style(m) });
    }
    /** `buildSlopedAperture`: the bezel throat and the glass recessed `recess` behind the plane, and its screen socket. */
    aperture(outerW: N, outerH: N, innerW: N, innerH: N, recess: number, p: Plane, glassName = "ScreenGlass", bezelName = "ScreenBezel") {
        const ox = q(outerW).mul(0.5), oy = q(outerH).mul(0.5), ix = q(innerW).mul(0.5), iy = q(innerH).mul(0.5);
        const pts = [[ox.neg(), oy.neg(), 0], [ox, oy.neg(), 0], [ox, oy, 0], [ox.neg(), oy, 0],
            [ix.neg(), iy.neg(), -recess], [ix, iy.neg(), -recess], [ix, iy, -recess], [ix.neg(), iy, -recess]] as const;
        const positions = pts.map(([x, y, z]) => v3(...onPlane(p, x, y, z)));
        this.panelOf(bezelName, positions, [[0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]], 0.001, MAT.bezel);
        this.panelOf(glassName, positions, [[4, 5, 6], [4, 6, 7]], 0.001, MAT.glass);
        return { center: onPlane(p, 0, 0, -recess), quat: frame(p), size: [L(innerW), L(innerH)] as const };
    }
    screen(ap: ReturnType<Screen["aperture"]>, name: string, tech: ScreenDisplayTech) {
        const [w, h] = ap.size;
        this.sockets.push({ id: name, at: v3(...ap.center), quat: ap.quat, extras: {
            socketId: name, screenSizeM: [{ $cad: w.x, unit: "m" }, { $cad: h.x, unit: "m" }],
            screenAspect: { $cad: w.div(h).x, unit: "ratio" }, screenTech: tech } });
    }
    socket(name: string, pos: P3, quat: Quat = [0, 0, 0, 1]) {
        this.sockets.push({ id: name, at: v3(...pos), quat, extras: { socketId: name } });
    }
}
interface Station { z: N; yBot: N; yTop: N; halfWBot: N; halfWTop: N }

const hole = (cx: N, cy: N, w: N, h: N) => rect(w, h, cx, cy);
const panelSource = (positions: readonly P3[]) => positions.map(p => v3(...p));

interface Drawn { secondary: KhrCadBodySpec[]; kinematic: boolean; pins: { width: P3; height: P3; depth: P3; tangents: [number, number, number] } }

function draw(id: ScreenArchetypeId, s: Screen, W: Q, H: Q, D: Q, surfaces: Record<string, KhrCadSurfaceSpec>): Drawn {
    const [w0, h0, d0] = screenProfiles[id];
    const wS = W.div(w0), hS = H.div(h0), dS = D.div(d0);
    const secondary: KhrCadBodySpec[] = [];
    let kinematic = false;
    let pins!: Drawn["pins"];
    /** `profile(width, height, depth, bottom, front, centerZ)`: the three pins. */
    const profile = (width: Q, height: Q, depth: Q, bottom: N = 0, front: N = depth.mul(0.5), centerZ: N = 0) => {
        pins = { width: [width.mul(0.5), q(bottom).add(height.mul(0.5)), centerZ], height: [0, q(bottom).add(height), centerZ],
            depth: [0, q(bottom).add(height.mul(0.5)), front], tangents: [width.value / (2 * w0), height.value / h0, depth.value / (2 * d0)] };
    };
    const xy = (o: P3) => plane(o, [1, 0, 0], [0, 1, 0]);

    if (id === "crt-tv") {
        const w = W, h = H, frontD = D.mul(0.5), footH = 0.022;
        const screenW = w.sub(0.2), screenH = h.sub(0.18);
        const outerApW = screenW.add(0.036), outerApH = screenH.add(0.036);
        const screenCy = h.mul(0.5).add(footH + 0.022);
        profile(w, h, frontD.mul(2), footH);
        const foot: P2[] = [[0, 0], [0.028, 0], [0.032, footH * 0.55], [0.026, footH], [0, footH]];
        for (const fx of [-0.25, 0.25]) for (const fz of [-0.07, 0.09]) s.lathe(`Foot_${fx}_${fz}`, foot, 10, [wS.mul(fx), 0, fz], MAT.bezel);
        const apOffY = screenCy.sub(h.mul(0.5).add(footH));
        s.plate("CRTFrontFascia", roundRect(w, h, 0.012, 3), [hole(0, apOffY, outerApW, outerApH)], xy([0, h.mul(0.5).add(footH), frontD]), 0.065, MAT.chassis);
        for (const side of [-1, 1]) for (let r = 0; r < 5; r++) {
            s.box(`SpeakerRib_${side}_${r}`, [0.005, screenH.sub(0.08), 0.01], [outerApW.mul(0.5).add(0.018 + r * 0.011).mul(side), screenCy, frontD.add(0.001)], MAT.bezel);
        }
        const screenPlane = xy([0, screenCy, frontD]);
        s.screen(s.aperture(outerApW, outerApH, screenW, screenH, 0.016, screenPlane), "Socket_Screen", "rgb-crt");
        const st = (z: N, inset: number, hw: Q): Station => ({ z, yBot: footH + inset, yTop: h.add(footH - inset), halfWBot: hw, halfWTop: hw });
        s.block("CRTMidCabinet", { ...st(-0.02, 0.015, w.mul(0.46)), yTop: h.add(footH - 0.018) }, st(frontD.sub(0.065), 0.004, w.mul(0.495)), MAT.chassis);
        s.block("CRTRearYoke", st(-0.14, 0.085, w.mul(0.29)), { ...st(-0.02, 0.015, w.mul(0.46)), yTop: h.add(footH - 0.018) }, MAT.chassis);
        s.block("CRTCathodeBell", st(-0.25, 0.165, q(0.095)), st(-0.14, 0.085, w.mul(0.29)), MAT.bezel);
        s.lathe("CRTAnodeNeck", [[0, 0], [0.056, 0], [0.056, 0.032], [0.044, 0.042], [0, 0.042]], 12, [0, h.mul(0.5).add(footH), -0.25], MAT.bezel, [-Math.PI / 2, 0, 0]);
        [0xfacc15, 0xf8fafc, 0xef4444].forEach((c, i) => s.lathe(`RCAJack_${i}`, [[0, 0], [0.007, 0], [0.007, 0.008], [0.0045, 0.011], [0, 0.011]], 10,
            [-0.21 + i * 0.026, footH + 0.042, frontD.sub(0.002)], finish(c, 0.35, 0.4), [Math.PI / 2, 0, 0]));
        s.box("PowerRocker", [0.026, 0.018, 0.012], [0.19, footH + 0.042, frontD.add(0.001)], MAT.metal);
        s.lathe("StandbyLed", [[0, 0], [0.005, 0], [0.005, 0.004], [0.003, 0.007], [0, 0.007]], 8, [0.23, footH + 0.042, frontD], finish(0xf59e0b, 0.2), [Math.PI / 2, 0, 0]);
        s.pipe("ACPowerCord", [[-0.08, footH + 0.14, -0.22], [-0.14, 0.04, -0.28], [-0.22, 0.005, -0.34], [-0.06, 0.005, -0.39]], 0.0045, MAT.bezel, 14, 6);
    } else if (id === "flat-monitor") {
        const panelW = W, panelH = H, panelD = D, standBaseH = 0.012, neckH = 0.155;
        const panelCy = panelH.mul(0.5).add(standBaseH + neckH - 0.08);
        profile(panelW, panelH, panelD, standBaseH + neckH - 0.08);
        s.plate("StandBase", [[-0.145, 0.085], [0.145, 0.085], [0.11, -0.095], [-0.11, -0.095]], [], plane([0, 0, 0], [1, 0, 0], [0, 0, -1]),
            standBaseH, MAT.metal, { mode: "outward", corner: 0.01, segs: 2 });
        s.plate("StandSpine", [[-0.032, 0], [0.032, 0], [0.026, neckH + 0.06], [-0.026, neckH + 0.06]], [hole(0, 0.065, 0.022, 0.06)],
            plane([0, standBaseH, -0.068], [1, 0, 0], [0, Math.cos(0.21), Math.sin(0.21)]), 0.022, MAT.metal, { mode: "centered", corner: 0.004 });
        s.box("VesaBoss", [0.1, 0.1, 0.018], [0, panelCy, panelD.mul(-0.5).sub(0.007)], MAT.bezel);
        s.box("MonitorBack", [panelW, panelH, panelD], [0, panelCy, 0], MAT.chassis);
        const openingW = panelW.sub(0.016), openingH = panelH.sub(0.014);
        s.plate("MicroBezelFrame", roundRect(panelW, panelH, 0.006, 2), [hole(0, 0, openingW, openingH)], xy([0, panelCy, panelD.mul(0.5)]), 0.005, MAT.bezel, { mode: "outward" });
        s.lathe("OsdJogNib", [[0, 0], [0.004, 0], [0.0035, 0.006], [0, 0.006]], 8, [0.22, panelCy.sub(panelH.mul(0.5)).sub(0.006), 0.002], MAT.metal);
        s.box("PowerPip", [0.01, 0.004, 0.004], [panelW.mul(0.5).sub(0.053), panelCy.sub(panelH.mul(0.5)).add(0.006), panelD.mul(0.5).add(0.005)], MAT.accent);
        const ap = s.aperture(openingW, openingH, openingW.sub(0.012), openingH.sub(0.012), 0.004, xy([0, panelCy, panelD.mul(0.5).add(0.005)]));
        s.screen(ap, "Socket_Screen", "rgb-lcd");
    } else if (id === "arcade-cabinet") {
        const cabW = W, cabH = H, cabD = D;
        profile(cabW, cabH, cabD.neg(), 0, cabD.mul(-0.5));
        const side = ([[-0.39, 0], [0.31, 0], [0.31, 0.1], [0.35, 0.12], [0.35, 0.86], [0.43, 0.95], [0.24, 1.03], [0.1, 1.5], [0.38, 1.6], [0.38, 1.84], [-0.39, 1.84]] as const)
            .map(([z, y]) => [dS.mul(z), hS.mul(y)] as [Q, Q]);
        s.plate("ArcadeBody", side, [], plane([0, 0, 0], [0, 0, 1], [0, 1, 0]), cabW, MAT.chassis, { mode: "centered" });
        for (const x of [cabW.mul(-0.5).sub(0.003), cabW.mul(0.5).add(0.003)]) {
            s.pipe(`TMolding_${x.value > 0 ? "R" : "L"}`, [[x, 0.02, side[1]![0]], ...side.slice(4, 9).map(([z, y]) => [x, y, z] as P3), [x, cabH.sub(0.01), side[9]![0]]],
                0.006, MAT.accent, 18, 6);
        }
        const doorY = hS.mul(0.52), doorZ = side[4]![0];
        s.box("CoinDoorPlate", [0.28, 0.34, 0.016], [0, doorY, doorZ.add(0.005)], MAT.bezel);
        for (const cx of [-0.065, 0.065]) {
            s.box(`CoinSlot_${cx > 0 ? "R" : "L"}`, [0.055, 0.095, 0.012], [cx, doorY.add(0.06), doorZ.add(0.016)], MAT.metal);
            s.box(`RejectBtn_${cx > 0 ? "R" : "L"}`, [0.024, 0.028, 0.01], [cx, doorY.add(0.07), doorZ.add(0.024)], MAT.accent);
        }
        const deckY = hS.mul(0.975);
        s.box("ControlDeck", [cabW.sub(0.04), 0.036, dS.mul(0.23)], [0, deckY, dS.mul(0.32)], MAT.bezel, [0.14, 0, 0]);
        const stick: P2[] = [[0, 0], [0.024, 0], [0.022, 0.006], [0.006, 0.008], [0.006, 0.052], [0.012, 0.058], [0.018, 0.068], [0.018, 0.078], [0.012, 0.086], [0, 0.09]];
        const plunger: P2[] = [[0, 0], [0.015, 0], [0.015, 0.008], [0.012, 0.013], [0.009, 0.011], [0, 0.01]];
        [-0.22, 0.06].forEach((baseX, p) => {
            const jx = wS.mul(baseX);
            s.lathe(`Joystick_P${p + 1}`, stick, 12, [jx, deckY.add(0.017), dS.mul(0.325)], MAT.accent);
            for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) {
                s.lathe(`Plunger_P${p + 1}_${row}_${col}`, plunger, 10, [jx.add(0.065 + col * 0.036), deckY.add(0.017 + (1 - row) * 0.004), dS.mul(0.295).add(row * 0.036)],
                    col === 0 ? MAT.accent : MAT.metal);
            }
        });
        // The CRT sits proud of the cabinet's bay slope, which follows the height and depth pins.
        const [lowerZ, lowerY] = side[6]!, [upperZ, upperY] = side[7]!;
        const bay = unit([q(0), upperY.sub(lowerY), upperZ.sub(lowerZ)]);
        const bayLen = Q.call("hypot", Math.hypot, [upperZ.sub(lowerZ), upperY.sub(lowerY)]);
        const normal: [Q, Q, Q] = [q(0), bay[2].neg(), bay[1]];
        const crtRecess = 0.022, crtProud = crtRecess + 0.004;
        const midY = upperY.add(lowerY).mul(0.5), midZ = upperZ.add(lowerZ).mul(0.5);
        const bayH = bayLen.sub(Math.hypot(0.14, 0.47) - 0.425), bayW = cabW.sub(0.12);
        const screenPlane = plane([0, midY.add(normal[1].mul(L(crtProud))), midZ.add(normal[2].mul(L(crtProud)))], [1, 0, 0], bay);
        s.plate("CrtBezelShroud", fillet(rect(bayW.add(0.024), bayH.add(0.023)), 0.012, 2), [hole(0, 0, bayW, bayH)], screenPlane, crtProud + 0.002, MAT.bezel);
        s.screen(s.aperture(bayW, bayH, bayW.sub(0.1), bayH.sub(0.08), crtRecess, screenPlane), "Socket_Screen", "rgb-crt");
        const mqRecess = 0.01, mqZ = side[8]![0].add(mqRecess + 0.003);
        const marquee = xy([0, hS.mul(1.715), mqZ]);
        s.plate("MarqueeBezelCollar", fillet(rect(cabW.sub(0.02), hS.mul(0.186)), 0.008, 2), [hole(0, 0, cabW.sub(0.04), hS.mul(0.17))], marquee, mqRecess + 0.005, MAT.bezel);
        s.screen(s.aperture(cabW.sub(0.04), hS.mul(0.17), cabW.sub(0.08), hS.mul(0.17).sub(0.04), mqRecess, marquee, "MarqueeGlass", "MarqueeBezel"), "Socket_Screen_1", "rgb-lcd");
    } else if (id === "jumbotron") {
        kinematic = true;
        const wallW = W, wallH = H, wallD = D, pylonH = 5.1;
        const screenCy = wallH.mul(0.5).add(pylonH + 0.18);
        const concrete = finish(0x94a3b8, 0.88, 0.05);
        for (const px of [-3.4, 3.4]) {
            s.box(`BallastFooting_${px > 0 ? "R" : "L"}`, [1.5, 0.65, 1.8], [px, 0.325, -0.25], concrete);
            for (const [cx, cz] of [[-0.45, -0.55], [0.45, -0.55], [0.45, 0.15], [-0.45, 0.15]] as const) {
                s.strut(`PylonChord_${px}_${cx}_${cz}`, [px + cx, 0.65, cz], [px + cx, pylonH + 0.25, cz], 0.065, 0.065, 8, MAT.metal);
            }
            for (let b = 0; b < 4; b++) {
                const y0 = 0.65 + b * 1.1, y1 = y0 + 1.1;
                s.strut(`BraceF_${px}_${b}`, [px - 0.45, y0, 0.15], [px + 0.45, y1, 0.15], 0.032, 0.032, 6, MAT.metal);
                s.strut(`BraceB_${px}_${b}`, [px + 0.45, y0, -0.55], [px - 0.45, y1, -0.55], 0.032, 0.032, 6, MAT.metal);
                s.strut(`BraceS_${px}_${b}`, [px - 0.45, y0, -0.55], [px - 0.45, y1, 0.15], 0.032, 0.032, 6, MAT.metal);
            }
        }
        const fasciaDepth = 0.1, frontZ = wallD.mul(0.5).sub(0.1);
        profile(wallW, wallH, wallD, pylonH + 0.18, frontZ);
        const backDepth = wallD.sub(fasciaDepth);
        s.box("JumbotronCabinet", [wallW.add(0.48), wallH.add(0.48), backDepth], [0, screenCy, frontZ.sub(fasciaDepth).sub(backDepth.mul(0.5))], MAT.chassis);
        s.plate("JumbotronFrontFascia", roundRect(wallW.add(0.48), wallH.add(0.48), 0.05, 2), [hole(0, 0, wallW.add(0.32), wallH.add(0.32))],
            xy([0, screenCy, frontZ]), fasciaDepth, MAT.chassis);
        s.plate("RainHoodVisor", [[0, 0], [0.38, -0.06], [0.38, -0.12], [0, -0.08]], [], plane([0, screenCy.add(wallH.mul(0.5)).add(0.24), frontZ], [0, 0, 1], [0, 1, 0]),
            wallW.add(0.54), MAT.bezel, { mode: "centered" });
        for (const side of [-1, 1]) {
            const wx = wallW.mul(0.5).add(0.78).mul(side);
            s.box(`PAWing_${side}`, [0.95, 3.6, 0.72], [wx, screenCy, -0.02], MAT.bezel, [0.14, 0, 0]);
            for (let l = 0; l < 6; l++) s.box(`PALouver_${side}_${l}`, [0.78, 0.14, 0.08], [wx, screenCy.sub(1.3 - l * 0.52), 0.34], MAT.metal, [0.22, 0, 0]);
        }
        const catY = pylonH + 0.15;
        s.box("CatwalkGrate", [wallW.add(0.4), 0.1, 0.85], [0, catY, -1.05], MAT.metal);
        s.pipe("CatwalkHandrail", [[wallW.mul(-0.5), catY + 0.05, -1.42], [wallW.mul(-0.5), catY + 1.05, -1.42], [wallW.mul(0.5), catY + 1.05, -1.42], [wallW.mul(0.5), catY + 0.05, -1.42]],
            0.025, MAT.metal, 16, 6);
        s.screen(s.aperture(wallW.add(0.32), wallH.add(0.32), wallW, wallH, 0.08, xy([0, screenCy, wallD.mul(0.5).sub(0.1)])), "Socket_Screen", "led-marquee");
    } else if (id === "smart-phone") {
        const w = W, h = H, d = D;
        profile(w, h, d);
        const body = roundRect(w, h, 0.0065, 3);
        s.plate("SmartPhoneBody", body, [], xy([0, h.mul(0.5), 0]), d, MAT.chassis, { mode: "centered" });
        s.plate("CameraPlateau", roundRect(0.029, 0.029, 0.006, 2), [], xy([w.mul(-0.5).add(0.021), h.sub(0.025), d.mul(-0.5)]), 0.0024, MAT.metal);
        [h.sub(0.018), h.sub(0.032)].forEach((ly, i) => {
            s.ring(`SapphireLens_${i}`, 0.0058, 0.0038, 0.0022, 14, [w.mul(-0.5).add(0.015), ly, d.mul(-0.5).sub(0.0032)], MAT.metal);
            s.lathe(`LensGlass_${i}`, [[0, 0], [0.0038, 0], [0.0038, 0.0012], [0, 0.0014]], 10, [w.mul(-0.5).add(0.015), ly, d.mul(-0.5).sub(0.0028)], MAT.glass, [-Math.PI / 2, 0, 0]);
        });
        s.box("UsbCPortRim", [0.011, 0.0025, 0.004], [0, 0.0012, 0], MAT.bezel);
        s.box("SidePowerBtn", [0.0022, 0.016, 0.003], [w.mul(0.5).add(0.0008), h.mul(0.62), 0], MAT.metal);
        s.box("VolumeUpBtn", [0.0022, 0.013, 0.003], [w.mul(-0.5).sub(0.0008), h.mul(0.7), 0], MAT.metal);
        s.box("VolumeDnBtn", [0.0022, 0.013, 0.003], [w.mul(-0.5).sub(0.0008), h.mul(0.58), 0], MAT.metal);
        const lip = 0.002;
        s.plate("SmartPhoneBezelLip", body, [hole(0, 0, w.sub(0.006), h.sub(0.008))], xy([0, h.mul(0.5), d.mul(0.5)]), lip, MAT.bezel, { mode: "outward" });
        s.screen(s.aperture(w.sub(0.006), h.sub(0.008), w.sub(0.008), h.sub(0.014), 0.0008, xy([0, h.mul(0.5), d.mul(0.5).add(lip)])), "Socket_Screen", "rgb-lcd");
        s.socket("Socket_Hand_R", [0, h.mul(0.36), d.mul(-0.5).sub(0.008)], [0, 1, 0, 0]);
    } else if (id === "y2k-phone") {
        const w = W, h = H, d = D;
        profile(w, h, d);
        const stations = [{ y: 0, rx: 0.018, rz: 0.008 }, { y: 0.018, rx: 0.023, rz: 0.011 }, { y: 0.056, rx: 0.021, rz: 0.011 },
            { y: 0.096, rx: 0.024, rz: 0.011 }, { y: 0.118, rx: 0.019, rz: 0.0085 }];
        s.loft("Y2kHourglassShell", stations.map(({ y, rx, rz }) =>
            fillet(rect(wS.mul(rx * 2), dS.mul(rz * 2)), Math.min(rx, rz) * 0.45, 2).map(([px, pz]) => [px, hS.mul(y), pz] as P3)), MAT.chassis);
        s.lathe("HelicalAntenna", [[0, 0], [0.0048, 0], [0.0044, 0.008], [0.0036, 0.02], [0.0044, 0.024], [0.0032, 0.027], [0, 0.027]], 10, [w.mul(0.5).sub(0.01), h.sub(0.003), -0.002], MAT.bezel);
        s.box("EarpieceBezel", [0.026, 0.01, 0.003], [0, h.sub(0.011), d.mul(0.5).sub(0.001)], MAT.metal);
        for (const ex of [-0.006, 0, 0.006]) s.box(`EarSlot_${ex}`, [0.003, 0.003, 0.002], [ex, h.sub(0.011), d.mul(0.5).add(0.0005)], MAT.bezel);
        s.box("NaviRocker", [wS.mul(0.018), 0.007, 0.0025], [0, hS.mul(0.06), d.mul(0.5).add(0.0006)], MAT.metal);
        s.box("ClearKey", [wS.mul(0.009), 0.005, 0.0022], [wS.mul(-0.014), hS.mul(0.06), d.mul(0.5).add(0.0005)], MAT.accent);
        for (let row = 0; row < 4; row++) for (let col = 0; col < 3; col++) {
            s.box(`Key_${row}_${col}`, [wS.mul(0.01), 0.0065, 0.0025], [wS.mul((col - 1) * 0.013), hS.mul(0.014 + row * 0.0105), d.mul(0.5).add(0.0006)], MAT.metal);
        }
        const recess = 0.0018, frontZ = d.mul(0.5).add(recess + 0.0012);
        const screenPlane = xy([0, hS.mul(0.084), frontZ]);
        s.plate("Y2kScreenBezelSurround", fillet(rect(w.sub(0.004), hS.mul(0.036)), 0.004, 2), [hole(0, 0, w.sub(0.008), hS.mul(0.032))], screenPlane, recess + 0.0024, MAT.bezel);
        s.screen(s.aperture(w.sub(0.008), hS.mul(0.032), w.sub(0.014), hS.mul(0.032).sub(0.006), recess, screenPlane), "Socket_Screen", "mono-lcd");
        s.socket("Socket_Hand_R", [0, hS.mul(0.042), d.mul(-0.5).sub(0.006)], [0, 1, 0, 0]);
    } else if (id === "car-headunit") {
        const w = W, h = H, d = D;
        s.box("DinSleeve", [w.sub(0.008), h.sub(0.006), d.sub(0.016)], [0, h.mul(0.5), 0.008], MAT.metal);
        profile(w, h, d.neg());
        s.plate("DetachableFaceplate", roundRect(w, h, 0.004, 2), [hole(-0.01, 0.002, w.sub(0.066), h.sub(0.026))], xy([0, h.mul(0.5), d.mul(-0.5).add(0.016)]), 0.016, MAT.chassis);
        const knobX = w.mul(0.5).sub(0.026);
        s.lathe("VolumeEncoder", [[0, 0], [0.013, 0], [0.013, 0.005], [0.0115, 0.007], [0.0115, 0.015], [0.0095, 0.017], [0, 0.017]], 16, [knobX, h.mul(0.5), d.mul(-0.5)], MAT.metal, [-Math.PI / 2, 0, 0]);
        s.ring("VolumeLightRing", 0.0155, 0.0132, 0.003, 16, [knobX, h.mul(0.5), d.mul(-0.5).sub(0.0015)], MAT.accent);
        s.box("CdSlotLip", [w.sub(0.06), 0.005, 0.004], [-0.014, h.sub(0.007), d.mul(-0.5).sub(0.0005)], MAT.bezel);
        for (let i = 0; i < 6; i++) s.box(`PresetKey_${i + 1}`, [wS.mul(0.016), 0.007, 0.005], [wS.mul(0.036 - i * 0.019), 0.008, d.mul(-0.5).sub(0.002)], MAT.bezel, [-0.15, 0, 0]);
        [0.042, 0.029, 0.016].forEach((ry, i) => s.box(`ModeRocker_${i}`, [0.012, 0.008, 0.005], [w.mul(-0.5).add(0.014), hS.mul(ry), d.mul(-0.5).sub(0.002)], MAT.metal));
        s.box("FaceReleaseLatch", [0.009, 0.009, 0.005], [w.mul(0.5).sub(0.01), 0.012, d.mul(-0.5).sub(0.002)], finish(0xdc2626, 0.35, 0.15));
        s.screen(s.aperture(w.sub(0.066), h.sub(0.026), w.sub(0.076), h.sub(0.032), 0.0022, plane([-0.01, h.mul(0.5).add(0.002), d.mul(-0.5)], [-1, 0, 0], [0, 1, 0])), "Socket_Screen", "vfd");
    } else if (id === "appliance-vfd") {
        const w = W, h = H, d = D, footH = 0.014;
        profile(w, h, d, footH);
        const doorW = wS.mul(0.365), panelW = w.sub(doorW);
        for (const fx of [-0.21, 0.21]) for (const fz of [-0.14, 0.14]) s.lathe(`Foot_${fx}_${fz}`, [[0, 0], [0.018, 0], [0.02, footH], [0, footH]], 10, [wS.mul(fx), 0, dS.mul(fz)], MAT.bezel);
        const wrapper = roundRect(w, h, 0.006, 3), rearWall = 0.045, cavityDepth = d.sub(0.03 + rearWall);
        s.plate("ApplianceRearWall", wrapper, [], xy([0, h.mul(0.5).add(footH), d.mul(-0.5)]), rearWall, MAT.chassis, { mode: "outward" });
        const cavMinX = w.mul(-0.5).add(0.024), cavMaxX = w.mul(-0.5).add(doorW).sub(0.02), cavMinY = h.mul(-0.5).add(0.032), cavMaxY = h.mul(0.5).sub(0.032);
        s.plate("ApplianceCavityShell", wrapper, [[[cavMinX, cavMinY], [cavMaxX, cavMinY], [cavMaxX, cavMaxY], [cavMinX, cavMaxY]]],
            xy([0, h.mul(0.5).add(footH), d.mul(-0.5).add(rearWall)]), cavityDepth, MAT.chassis, { mode: "outward" });
        const cavCX = cavMinX.add(cavMaxX).mul(0.5), cavCZ = d.mul(-0.5).add(rearWall).add(cavityDepth.mul(0.5)), floorY = h.mul(0.5).add(footH).add(cavMinY);
        const platterR = qmin(0.122, qmin(cavityDepth, cavMaxX.sub(cavMinX)).mul(0.5).sub(0.005));
        s.lathe("TurntablePlatter", [[0, 0], [0.022, 0], [0.022, 0.008], [platterR.sub(0.007), 0.01], [platterR, 0.016], [platterR.sub(0.006), 0.017], [0, 0.012]], 16,
            [cavCX, floorY.add(0.001), cavCZ], finish(0x94a3b8, 0.18, 0.12));
        s.ring("TurntableRollerRing", 0.072, 0.062, 0.007, 14, [cavCX, floorY.add(0.004), cavCZ], MAT.bezel, [Math.PI / 2, 0, 0]);
        const ctrlCx = w.mul(0.5).sub(panelW.mul(0.5)), ctrlCy = h.mul(0.5).add(footH), fasciaD = 0.008, backD = 0.03 - fasciaD;
        s.box("ControlColumnBack", [panelW, h.sub(0.004), backD], [ctrlCx, ctrlCy, d.mul(0.5).sub(fasciaD + backD / 2)], MAT.bezel);
        // The column and door share the full-height edge [1, 2] in the front drawing.
        const x0 = w.mul(-0.5), x1 = x0.add(doorW), x2 = w.mul(0.5), y0 = q(footH), y1 = h.add(footH), z = d.mul(0.5);
        const fascia: P3[] = [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [x2, y0, z], [x2, y1, z],
            [x0.add(0.036), y0.add(0.044), z], [x1.sub(0.046), y0.add(0.044), z], [x1.sub(0.046), y1.sub(0.044), z], [x0.add(0.036), y1.sub(0.044), z],
            [x1.add(0.0215), y1.sub(0.078), z], [x2.sub(0.0215), y1.sub(0.078), z], [x2.sub(0.0215), y1.sub(0.034), z], [x1.add(0.0215), y1.sub(0.034), z]];
        s.panelOf("ControlColumnFascia", panelSource(fascia), [[1, 4, 11], [1, 11, 10], [4, 5, 12], [4, 12, 11], [5, 2, 13], [5, 13, 12], [2, 1, 10], [2, 10, 13]], fasciaD, MAT.bezel);
        for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
            s.box(`Pad_${r}_${c}`, [0.028, 0.016, 0.0035], [ctrlCx.add((c - 1) * 0.036), hS.mul(0.088).add(hS.mul(r * 0.026)).add(footH), d.mul(0.5).add(0.001)], MAT.metal);
        }
        s.box("DoorPopReleaseBar", [panelW.sub(0.036), 0.026, 0.014], [ctrlCx, footH + 0.032, d.mul(0.5).add(0.005)], MAT.metal);
        s.screen(s.aperture(panelW.sub(0.043), 0.044, panelW.sub(0.063), 0.028, 0.002, xy([ctrlCx, h.add(footH - 0.056), d.mul(0.5)])), "Socket_Screen", "vfd");
        // The left-swing door hangs at its hinge and opens outward, 0 to 95 degrees.
        const pivot: P3 = [w.mul(-0.5), footH, d.mul(0.5).sub(0.015)];
        const door = new Screen(surfaces);
        const rel = (pts: P3[]) => panelSource(pts);
        door.panelOf("DoorFrame", rel(fascia), [[0, 1, 7], [0, 7, 6], [1, 2, 8], [1, 8, 7], [2, 3, 9], [2, 9, 8], [3, 0, 6], [3, 6, 9]], 0.03, MAT.chassis);
        door.panelOf("DoorEmiWindow", rel(fascia), [[6, 7, 8], [6, 8, 9]], 0.006, MAT.glass);
        door.pipe("DoorPullHandle", [[doorW.sub(0.022), h.mul(0.5).sub(0.085), 0.013], [doorW.sub(0.022), h.mul(0.5).sub(0.075), 0.044],
            [doorW.sub(0.022), h.mul(0.5).add(0.075), 0.044], [doorW.sub(0.022), h.mul(0.5).add(0.085), 0.013]], 0.0085, MAT.metal, 14, 8);
        const at = v3(...pivot);
        secondary.push({ id: "door_fl", at, solids: door.solids, colliderMaterial: { friction: 0.65, restitution: 0.08 },
            motion: { mass: `kg(2.1)*(widthM/m(${w0}))*(heightM/m(${h0}))` }, extras: { role: "door_fl" },
            joint: { parent: "", kind: "revolute", anchor: { worldPivot: at, worldAxis: [0, 1, 0] }, range: [-Number((95 * Math.PI / 180).toFixed(4)), 0],
                enableCollision: false, drive: { mode: "force", stiffness: 18, damping: 3.5, positionTarget: 0, velocityTarget: 0 } } });
    } else if (id === "led-marquee") {
        kinematic = true;
        const w = W, h = H, d = D, cavityDepth = 0.024;
        profile(w, h, d);
        const channel: P2[] = [[d.mul(-0.5), 0], [d.mul(0.5).sub(cavityDepth), 0], [d.mul(0.5).sub(cavityDepth), h.sub(0.035)], [d.mul(0.5).add(0.055), h.sub(0.025)],
            [d.mul(0.5).add(0.055), h], [d.mul(-0.5), h]];
        s.plate("MarqueeChannelHousing", channel, [], plane([0, 0, 0], [0, 0, 1], [0, 1, 0]), w, MAT.chassis, { mode: "centered", corner: 0.004 });
        const fasciaH = h.sub(0.035), screenCy = h.mul(0.5).sub(0.01);
        s.plate("MarqueeFrontFascia", fillet(rect(w, fasciaH), 0.004, 2), [hole(0, screenCy.sub(fasciaH.mul(0.5)), w.sub(0.08), h.sub(0.09))],
            xy([0, fasciaH.mul(0.5), d.mul(0.5)]), cavityDepth, MAT.chassis);
        for (const side of [-1, 1]) s.box(`EndCap_${side > 0 ? "R" : "L"}`, [0.016, h.add(0.008), d.add(0.008)], [w.mul(0.5).add(0.008).mul(side), h.mul(0.5), 0], MAT.bezel);
        s.lathe("ConduitGland", [[0, 0], [0.014, 0], [0.014, 0.016], [0.01, 0.024], [0, 0.024]], 8, [w.mul(0.5).add(0.016), 0.12, -0.02], MAT.metal, [0, 0, -Math.PI / 2]);
        s.pipe("ConduitWhip", [[w.mul(0.5).add(0.036), 0.12, -0.02], [w.mul(0.5).add(0.12), 0.09, -0.04], [w.mul(0.5).add(0.14), -0.04, -0.08]], 0.007, MAT.bezel, 10, 6);
        for (const mx of [-0.74, 0.74]) s.ring(`EyeBolt_${mx}`, 0.024, 0.014, 0.01, 12, [wS.mul(mx), h.add(0.022), -0.015], MAT.metal);
        s.screen(s.aperture(w.sub(0.08), h.sub(0.09), w.sub(0.16), h.sub(0.16), 0.018, xy([0, screenCy, d.mul(0.5)])), "Socket_Screen", "led-marquee");
    } else if (id === "fuel-totem") {
        kinematic = true;
        const w = W, h = H, d = D;
        s.box("BaseFlangePlate", [w.add(0.24), 0.065, d.add(0.24)], [0, 0.0325, 0], MAT.metal);
        profile(w, h, d);
        for (const nx of [-0.72, -0.26, 0.26, 0.72]) for (const nz of [-0.26, 0.26]) {
            s.lathe(`AnchorNut_${nx}_${nz}`, [[0, 0], [0.028, 0], [0.028, 0.028], [0.016, 0.042], [0, 0.042]], 6, [wS.mul(nx), 0.065, dS.mul(nz)], MAT.metal);
        }
        const beam: P2[] = [[-0.11, -0.17], [0.11, -0.17], [0.11, -0.13], [0.032, -0.13], [0.032, 0.13], [0.11, 0.13], [0.11, 0.17], [-0.11, 0.17],
            [-0.11, 0.13], [-0.032, 0.13], [-0.032, -0.13], [-0.11, -0.13]];
        for (const cx of [-0.62, 0.62]) s.plate(`IBeamColumn_${cx > 0 ? "R" : "L"}`, beam, [], plane([wS.mul(cx), 0.065, 0], [1, 0, 0], [0, 0, -1]), h.sub(0.8), MAT.metal, { mode: "outward" });
        const cabinetY = h.sub(2.25), slots = [0.87, 0.11, -0.65].map(dy => cabinetY.add(dy));
        const coreD = d.sub(0.04), fasciaD = 0.032, frontZ = coreD.mul(0.5), backD = coreD.sub(fasciaD);
        s.box("PriceCabinetCore", [w.sub(0.12), 2.75, backD], [0, cabinetY, frontZ.sub(fasciaD).sub(backD.mul(0.5))], MAT.chassis);
        s.plate("PriceCabinetFascia", roundRect(w.sub(0.12), 2.75, 0.025, 2), slots.map(sy => hole(0, sy.sub(cabinetY), w.sub(0.34), 0.42)), xy([0, cabinetY, frontZ]), fasciaD, MAT.chassis);
        s.box("CanopyHeaderCabinet", [w.add(0.12), 0.84, d.add(0.08)], [0, h.sub(0.42), 0.01], MAT.accent);
        slots.forEach((sy, i) => {
            const ap = s.aperture(w.sub(0.34), 0.42, w.sub(0.44), 0.34, 0.024, xy([0, sy, frontZ]), `ScreenGlass_${i}`, `ScreenBezel_${i}`);
            s.box(`SunLouver_${i}`, [w.sub(0.3), 0.022, 0.095], [0, sy.add(0.22), frontZ.add(0.045)], MAT.metal, [0.16, 0, 0]);
            s.screen(ap, `Socket_Screen_${i}`, "vfd");
            if (i === 0) s.screen(ap, "Socket_Screen", "vfd");
        });
    } else {
        const baseW = W, baseH = H, baseD = D;
        profile(baseW, baseH, baseD);
        const rail = 0.02, lid = 0.018;
        const x = baseW.mul(0.5), inner = x.sub(rail), under = baseH.sub(lid), front = baseD.mul(0.5);
        const cabinet: P3[] = [[x.neg(), 0, front], [inner.neg(), 0, front], [inner, 0, front], [x, 0, front],
            [x.neg(), under, front], [inner.neg(), under, front], [inner, under, front], [x, under, front], [x.neg(), baseH, front], [x, baseH, front]];
        const faces: Record<string, [number, number, number][]> = {
            RegisterBaseL: [[0, 1, 5], [0, 5, 4]], RegisterBaseR: [[2, 3, 7], [2, 7, 6]],
            RegisterBaseTop: [[4, 5, 8], [5, 6, 8], [6, 7, 9], [6, 9, 8]],
        };
        for (const [tag, tris] of Object.entries(faces)) s.panelOf(tag, panelSource(cabinet), tris, baseD, MAT.chassis);
        s.box("RegisterBaseBack", [inner.mul(2), under, rail], [0, under.mul(0.5), front.neg().add(rail / 2)], MAT.chassis);
        s.plate("PosConsoleWedge", ([[-0.17, 0], [0.14, 0], [0.14, 0.045], [-0.04, 0.145], [-0.17, 0.145]] as const).map(([z, y]) => [dS.mul(z), y] as P2), [],
            plane([0, baseH, -0.02], [0, 0, 1], [0, 1, 0]), baseW.sub(0.04), MAT.chassis, { mode: "centered", corner: 0.006 });
        for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) {
            s.box(`Keycap_${r}_${c}`, [0.018, 0.009, 0.016], [-0.088 + c * 0.022, baseH.add(0.048 + r * 0.018), dS.mul(0.085 - r * 0.032)], c >= 6 ? MAT.accent : MAT.metal, [0.42, 0, 0]);
        }
        s.box("ReceiptPrinterHood", [0.095, 0.062, 0.11], [baseW.mul(-0.5).add(0.075), baseH.add(0.145), -0.105], MAT.bezel);
        s.box("ReceiptTearBar", [0.068, 0.004, 0.006], [baseW.mul(-0.5).add(0.075), baseH.add(0.178), -0.058], MAT.metal);
        const poleX = baseW.mul(0.5).sub(0.075);
        s.pipe("CustomerGooseneck", [[poleX, baseH.add(0.125), -0.04], [poleX, baseH.add(0.22), -0.01], [poleX, baseH.add(0.295), 0.045]], 0.011, MAT.metal, 12, 8);
        const turretZ = 0.055 + 0.022, turretFasciaD = 0.01, turretBackD = 0.044 - turretFasciaD;
        s.box("CustomerVfdTurretBack", [0.182, 0.064, turretBackD], [poleX, baseH.add(0.315), turretZ - turretFasciaD - turretBackD / 2], MAT.bezel);
        const turret = xy([poleX, baseH.add(0.315), turretZ]);
        s.plate("CustomerVfdTurretFascia", roundRect(0.182, 0.064, 0.005, 2), [hole(0, 0, 0.172, 0.054)], turret, turretFasciaD, MAT.bezel);
        const rake = 36 * Math.PI / 180;
        const n = new Vector3(0, Math.sin(rake), -Math.cos(rake)).normalize(), u = new Vector3(-1, 0, 0), vv = new Vector3().crossVectors(n, u).normalize();
        const op = plane([0.028, baseH.add(0.168), dS.mul(-0.168).sub(0.02)], u.toArray(), vv.toArray());
        s.plate("OperatorScreenCowl", roundRect(0.194, 0.074, 0.006, 2), [hole(0, 0, 0.18, 0.062)], op, 0.012, MAT.bezel);
        s.screen(s.aperture(0.18, 0.062, 0.16, 0.042, 0.006, op), "Socket_Screen", "vfd");
        const cust = s.aperture(0.172, 0.054, 0.16, 0.042, 0.005, turret, "CustomerScreenGlass", "CustomerScreenBezel");
        s.screen(cust, "Socket_Screen_Customer", "vfd");
        s.screen(cust, "Socket_Screen_1", "vfd");
        // The cash drawer slides out along +Z, 0 to 22/38.2 of its tray.
        const origin: P3 = [0, 0, (rail - lid) / 2];
        const drawer = new Screen(surfaces);
        const trayW = baseW.sub(0.048), trayH = under, trayD = baseD.sub(rail + lid);
        drawer.box("DrawerFloor", [trayW, 0.01, trayD], [0, 0.005, 0], MAT.metal);
        for (let div = -1; div <= 1; div++) drawer.box(`BillDivider_${div}`, [0.006, trayH.mul(0.72), trayD.mul(0.52)], [trayW.mul(div * 0.078 / 0.332), trayH.mul(0.38), -0.06], MAT.bezel);
        drawer.box("CoinDividerCross", [trayW.sub(0.012), trayH.mul(0.65), 0.006], [0, trayH.mul(0.34), 0.055], MAT.bezel);
        drawer.panelOf("DrawerFront", panelSource(cabinet), [[1, 2, 6], [1, 6, 5]], lid, MAT.bezel);
        drawer.lathe("DrawerKeyhole", [[0, 0], [0.009, 0], [0.009, 0.006], [0.007, 0.008], [0, 0.008]], 10, [0, under.mul(0.5), front.sub(origin[2])], MAT.accent, [Math.PI / 2, 0, 0]);
        const at = v3(...origin);
        const volume = (...xs: Q[]) => xs.map(v => `(${v.expr})/m(1)`).join("*");
        secondary.push({ id: "CashDrawer", at, solids: drawer.solids, colliderMaterial: { friction: 0.65, restitution: 0.08 },
            motion: { mass: `kg(${1.8 / (0.332 * 0.08 * 0.382)})*${volume(trayW, trayH, trayD)}` }, extras: { role: "drawer" },
            joint: { parent: "", kind: "prismatic", anchor: { worldPivot: at, worldAxis: [0, 0, 1] }, range: [0, trayD.mul(0.22 / 0.382).x],
                enableCollision: false, drive: { mode: "force", stiffness: 45, damping: 8, positionTarget: 0, velocityTarget: 0 } } });
    }
    return { secondary, kinematic, pins };
}

/** One screen archetype as a khr3 CAD schema. */
export function screenDocument(id: ScreenArchetypeId): KhrCadDocument {
    const [w0, h0, d0] = screenProfiles[id];
    const W = Q.param("widthM", w0), H = Q.param("heightM", h0), D = Q.param("depthM", d0);
    const surfaces: Record<string, KhrCadSurfaceSpec> = {};
    const s = new Screen(surfaces);
    const { secondary, kinematic, pins } = draw(id, s, W, H, D, surfaces);
    const body = `Screen_${id}_Body`;
    const mass = screenMassKg[id] / (w0 * h0 * d0);
    const param = (pid: string, label: string, stock: number, position: P3, tangent: [number, number, number]): KhrCadParam => ({
        id: pid, label, unit: "m", displayUnit: "mm", default: stock, min: Number((stock * 0.75).toPrecision(15)), max: Number((stock * 1.25).toPrecision(15)),
        step: 0.001, handle: { position: v3(...position), tangent },
    });
    const [tw, th, td] = pins.tangents;
    return {
        name: `Screen_${id}`, units: "m",
        params: [param("widthM", "Width", w0, pins.width, [tw, 0, 0]), param("heightM", "Height", h0, pins.height, [0, th, 0]),
            param("depthM", "Depth", d0, pins.depth, [0, 0, td])],
        surfaces,
        bodies: [
            { id: body, motion: { isKinematic: kinematic, mass: `max(kg(0.05), kg(${mass})*widthM/m(1)*heightM/m(1)*depthM/m(1))` },
                colliderMaterial: { friction: 0.65, restitution: 0.08 }, solids: s.solids, sockets: s.sockets, extras: { role: "screen" } },
            ...secondary.map(b => ({ ...b, joint: { ...b.joint!, parent: body } })),
        ],
        extras: { kolmoScreenVersion: 2, screenArchetype: id },
    };
}

export const SCREEN_DOCUMENTS: Readonly<Record<ScreenArchetypeId, KhrCadDocument>> =
    Object.fromEntries(SCREEN_ARCHETYPE_IDS.map(id => [id, screenDocument(id)])) as Record<ScreenArchetypeId, KhrCadDocument>;
