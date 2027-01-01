// Kolmo's melee weapons as khr3 CAD schemas. A preset's dimensions are the document's parameters, and
// every solid is written from them, so <KhrCad> redraws the weapon as they change. The convention is the
// one Kolmo melee weapons always had: origin at the primary palm, tip +Y, handle -Y, edge +Z, flats ±X.
import type { KhrCadBodySpec, KhrCadDocument, KhrCadParam, KhrCadSocketSpec, KhrCadSolid, KhrCadTriggerSpec, KhrCadVec3Expr } from "@khr3/cad";
import type { Quat } from "@khr3/cad";
import { Euler, IcosahedronGeometry, Matrix4, Quaternion, Vector3 } from "three";
import { Q, qmax, qmin, v2, v3 } from "../cad/quantity.ts";
import { sampleChainPath } from "./chainPath.ts";
import { MELEE_PRESETS, type MeleePreset } from "./presets.ts";
import type { KolmoParams } from "./types.ts";

type N = number | Q;
type V = readonly [N, N, N];
const STEEL = 7850, WOOD = 680, ENGINE = 1850;

/** The measurements a preset exposes, with the unit-suffixed ids Kolmo's editors use. */
const LENGTHS = [
    ["gripLength", "gripLengthM", "Grip length"], ["gripRadius", "gripRadiusM", "Grip radius"],
    ["pommelSize", "pommelSizeM", "Pommel size"], ["guardWidth", "guardWidthM", "Guard width"],
    ["guardHeight", "guardHeightM", "Guard height"], ["guardDepth", "guardDepthM", "Guard depth"],
    ["bladeLength", "bladeLengthM", "Blade length"], ["bladeWidth", "bladeWidthM", "Blade width"],
    ["bladeThickness", "bladeThicknessM", "Blade thickness"], ["bladeBevel", "bladeBevelM", "Edge bevel"],
    ["bladeCurve", "bladeCurveM", "Blade curve"], ["tipLength", "tipLengthM", "Tip length"],
    ["shaftLength", "shaftLengthM", "Shaft length"], ["maceRadius", "maceRadiusM", "Head radius"],
    ["spikeLength", "spikeLengthM", "Spike length"],
] as const;
type Length = (typeof LENGTHS)[number][0];
/** The Workshop's bounds for each measurement, in metres. */
const RANGES: Record<Exclude<Length, "gripLength">, readonly [number, number]> = {
    pommelSize: [.001, .25], gripRadius: [.005, .08], guardWidth: [.001, .6], guardHeight: [.001, .2], guardDepth: [.001, .2],
    bladeLength: [.01, 3], bladeWidth: [.001, .5], bladeThickness: [.001, .15], bladeBevel: [0, .1], bladeCurve: [-.5, .5],
    tipLength: [0, .6], shaftLength: [.01, 3], maceRadius: [.01, .5], spikeLength: [0, .5],
};
type Dims = Record<Length, Q> & { bladeTaper: Q; gripSides: Q; gripRibs: Q };

const quat = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w];
const euler = (x = 0, y = 0, z = 0) => new Quaternion().setFromEuler(new Euler(x, y, z));
const same = (q?: Quaternion) => !q || Math.abs(q.w) > 1 - 1e-12;

interface Look { color: string; roughness: number; metalness: number; density: number; opacity?: number }
const metal = (color: string): Look => ({ color, roughness: 0.34, metalness: 0.62, density: STEEL });
const grip = (color: string): Look => ({ color, roughness: 0.88, metalness: 0.04, density: WOOD });
const accent = (color: string): Look => ({ color, roughness: 0.42, metalness: 0.55, density: ENGINE });

class Weapon {
    readonly solids: KhrCadSolid[] = [];
    readonly sockets: KhrCadSocketSpec[] = [];
    readonly triggers: KhrCadTriggerSpec[] = [];
    /** Drag pins: where each measurement's pin sits and how far it moves per metre of the measurement. */
    readonly pins: Record<string, { position: V; tangent: [number, number, number] }> = {};
    private at(p: V): KhrCadVec3Expr { return v3(p[0], p[1], p[2]); }
    private pose(q?: Quaternion) { return same(q) ? {} : { quat: quat(q!) }; }
    /** A solid of revolution around +Y, placed at `p`. */
    lathe(name: string, profile: readonly (readonly [N, N])[], sides: N, p: V, look: Look, q?: Quaternion) {
        this.solids.push({ kind: "revolve", name, profile: profile.map(([r, y]) => v2(r, y)), segments: Q.of(sides).x,
            at: this.at(p), ...this.pose(q), ...look });
    }
    /** A collar centred on its own height, chamfered at both rims. */
    collar(name: string, topR: N, botR: N, height: N, sides: N, p: V, look: Look, chamferFrac = 0.18, q?: Quaternion) {
        const h = Q.of(height), half = h.mul(0.5);
        const ch = qmin(h.mul(chamferFrac), qmin(topR, botR).mul(0.25), 0.004);
        const topIn = qmax(0.002, Q.of(topR).sub(ch)), botIn = qmax(0.002, Q.of(botR).sub(ch));
        this.lathe(name, [[0, half.neg()], [botIn, half.neg()], [botR, half.neg().add(ch)], [topR, half.sub(ch)], [topIn, half], [0, half]],
            sides, p, look, q);
    }
    /** A box. Steel unless the body's density says otherwise. */
    box(name: string, size: V, p: V, look: Look, q?: Quaternion) {
        const { density: _, ...finish } = look;
        this.solids.push({ kind: "box", name, size: this.at(size), at: this.at(p), ...this.pose(q), ...finish });
    }
    /** A rectangular block in a material of its own, drawn as a profile so it carries its density. */
    block(name: string, size: V, p: V, look: Look) {
        const [x, y, z] = size.map(Q.of);
        const hx = x!.mul(0.5), hy = y!.mul(0.5);
        this.solids.push({ kind: "profile", name, depth: z!.x, at: this.at(p), ...look,
            profile: { kind: "polygon", outline: [v2(hx.neg(), hy.neg()), v2(hx, hy.neg()), v2(hx, hy), v2(hx.neg(), hy)] } });
    }
    loft(name: string, rings: readonly (readonly V[])[], p: V, look: Look) {
        this.solids.push({ kind: "loft", name, rings: rings.map(ring => ring.map(pt => this.at(pt))), at: this.at(p), ...look });
    }
    /** A round tube swept along a centripetal spline through `points`. */
    tube(name: string, points: readonly V[], radius: N, sides: N, segments: number, closed: boolean, p: V, look: Look) {
        this.solids.push({ kind: "sweep", name, section: { kind: "circle", radius: Q.of(radius).x, segments: Q.of(sides).x },
            path: { kind: "spline", controlPoints: points.map(pt => this.at(pt)), segments, closed }, at: this.at(p), ...look });
    }
    socket(id: string, p: V, socketId = id) { this.sockets.push({ id, at: this.at(p), extras: { socketId } }); }
}

/** A blade lofted from its base at Y=0 to its tip, edge toward +Z, flats ±X. */
function bladeRings(k: KolmoParams, d: Dims): V[][] {
    if (k.kind === "hatchet" || k.bladeStyle === "hatchet") return hatchetRings(d);
    const segments = Math.min(16, Math.max(2, Math.round(k.bladeSegments)));
    const bladeLength = qmax(0.02, d.bladeLength);
    const tipLength = qmin(qmax(0.005, d.tipLength), bladeLength.mul(0.45));
    const bodyLength = qmax(0.01, bladeLength.sub(tipLength));
    const singleEdged = k.kind === "scimitar" || k.bladeStyle === "scimitar";
    const diamond = k.kind === "dagger" || k.bladeStyle === "dagger";
    const chisel = k.bladeStyle === "crowbar";
    const ring = (t: number, y: N): V[] => {
        const width = qmax(0.006, d.bladeWidth.mul(Q.of(1).sub(Q.of(1).sub(d.bladeTaper).mul(t))));
        const hw = width.mul(0.5);
        const bevel = qmin(d.bladeBevel, hw.mul(0.85));
        const ht = qmax(0.001, d.bladeThickness.mul(0.5 * (1 - 0.35 * t)));
        const c = d.bladeCurve.mul(t * t);
        const z = (e: N) => Q.of(e).add(c);
        if (singleEdged) return [[0, y, z(hw)], [ht, y, z(hw.sub(bevel))], [ht, y, z(hw.neg())], [ht.neg(), y, z(hw.neg())], [ht.neg(), y, z(hw.sub(bevel))]];
        if (diamond) return [[0, y, z(hw)], [ht, y, c], [0, y, z(hw.neg())], [ht.neg(), y, c]];
        if (chisel) {
            const flat = qmax(0.001, hw.sub(bevel.mul(0.5)));
            return [[ht.mul(0.45), y, z(hw)], [ht, y, z(flat)], [ht, y, z(hw.neg())], [ht.neg(), y, z(hw.neg())], [ht.neg(), y, z(flat)], [ht.mul(-0.45), y, z(hw)]];
        }
        return [[0, y, z(hw)], [ht, y, z(hw.sub(bevel))], [ht, y, z(bevel.sub(hw))], [0, y, z(hw.neg())], [ht.neg(), y, z(bevel.sub(hw))], [ht.neg(), y, z(hw.sub(bevel))]];
    };
    const rings = Array.from({ length: segments + 1 }, (_, i) => ring(i / segments, bodyLength.mul(i / segments)));
    const tip: V = [0, bladeLength, d.bladeCurve.mul(1.15).add(singleEdged ? d.bladeWidth.mul(0.25) : 0)];
    return [...rings, rings[0]!.map(() => tip)];
}

/** A forged hatchet head lofted from poll (-Z) through the eye to its bevelled bit (+Z). */
function hatchetRings(d: Dims): V[][] {
    const height = qmax(0.08, d.bladeLength), width = qmax(0.06, d.bladeWidth);
    const halfT = qmax(0.008, d.bladeThickness.mul(0.5)), edgeHalfT = qmax(0.0025, halfT.mul(0.16));
    const station = (z: N, rx: Q, yBot: N, yTop: N): V[] => {
        const chY = qmin(rx.mul(0.55), Q.of(yTop).sub(yBot).mul(0.12));
        const xIn = qmax(0.001, rx.mul(0.62));
        const b = Q.of(yBot), t = Q.of(yTop);
        return [[xIn.neg(), b, z], [xIn, b, z], [rx, b.add(chY), z], [rx, t.sub(chY), z], [xIn, t, z], [xIn.neg(), t, z], [rx.neg(), t.sub(chY), z], [rx.neg(), b.add(chY), z]];
    };
    return [
        station(width.mul(-0.24), halfT.mul(0.72), height.mul(0.08), height.mul(0.7)),
        station(0, halfT.mul(1.12), 0, height.mul(0.78)),
        station(width.mul(0.34), halfT.mul(0.88), height.mul(-0.08), height.mul(0.85)),
        station(width.mul(0.72), qmax(0.004, halfT.mul(0.42)), height.mul(-0.2), height.mul(0.92)),
        station(width.mul(0.94), edgeHalfT, height.mul(-0.24), height.mul(0.96)),
    ];
}

/** An icosahedron of radius `r` about `center`, as twenty tetrahedra on its centre. */
function icosahedron(w: Weapon, name: string, r: Q, center: V, look: Look, spikeLength?: Q, spikeLook?: Look) {
    const raw = new IcosahedronGeometry(1, 0).toNonIndexed();
    const pos = raw.getAttribute("position");
    for (let f = 0; f < pos.count / 3; f++) {
        const [a, b, c] = [0, 1, 2].map(i => new Vector3().fromBufferAttribute(pos, f * 3 + i));
        // Wind each face so its loft toward the centre encloses positive volume.
        const outward = new Vector3().crossVectors(b!.clone().sub(a!), c!.clone().sub(a!)).dot(a!) > 0;
        const face = (outward ? [a, c, b] : [a, b, c]).map(p => [r.mul(p!.x), r.mul(p!.y), r.mul(p!.z)] as V);
        w.loft(`${name}_${String(f).padStart(2, "0")}`, [face, face.map(() => [0, 0, 0] as V)], center, look);
        if (spikeLength && spikeLook) {
            const centroid = a!.clone().add(b!).add(c!).divideScalar(3);
            const normal = new Vector3().crossVectors(b!.clone().sub(a!), c!.clone().sub(a!)).normalize();
            if (normal.dot(centroid) < 0) normal.negate();
            const apex: V = [r.mul(centroid.x).add(spikeLength.mul(normal.x)), r.mul(centroid.y).add(spikeLength.mul(normal.y)),
                r.mul(centroid.z).add(spikeLength.mul(normal.z))];
            const base = (outward ? [a, b, c] : [a, c, b]).map(p => [r.mul(p!.x), r.mul(p!.y), r.mul(p!.z)] as V);
            w.loft(`Mace_Spike_${String(f).padStart(2, "0")}`, [base, base.map(() => apex)], center, spikeLook);
        }
    }
    raw.dispose();
}

function weapon(k: KolmoParams, d: Dims): Weapon {
    const w = new Weapon();
    const steel = metal(k.kind === "crowbar" ? "#a54f3f" : "#b8c2cc"), dark = metal("#3f4b59");
    const gripLook = grip(k.kind === "bright_saber" ? "#252c35" : "#503527"), wrap = grip(k.kind === "bright_saber" ? "#111820" : "#2f2019");
    const engine = accent(k.kind === "chainsaw" ? "#d59a27" : "#8291a2");
    const sides = Q.call("round", Math.round, [qmin(20, qmax(5, d.gripSides))]);
    const shaftSides = Q.call("round", Math.round, [qmax(6, d.gripSides)]);
    const R = d.gripRadius, L = d.gripLength, halfL = L.mul(0.5);

    // Grip
    const ch = qmin(0.004, L.mul(0.06), R.mul(0.2));
    w.lathe("Grip_Core", [[0, halfL.neg()], [R.mul(1.06 * 0.92), halfL.neg()], [R.mul(1.06), halfL.neg().add(ch)], [R.mul(1.05), 0],
        [R, halfL.sub(ch)], [R.mul(0.92), halfL], [0, halfL]], sides, [0, 0, 0], k.kind === "bright_saber" ? { ...dark, density: WOOD } : gripLook);
    // Wrap ribs spread over 82% of the grip, one at its middle when there is only one.
    const ribs = Q.call("round", Math.round, [qmin(14, qmax(0, d.gripRibs))]);
    const spread = `(${ribs.expr})>1`;
    const rib = new Weapon();
    rib.collar("Grip_Wrap", R.mul(1.11), R.mul(1.11), 0.009, sides, [0, 0, 0], wrap, 0.22);
    w.solids.push({ kind: "repeat", mode: "linear", count: ribs.expr, solid: rib.solids[0]!,
        start: [0, `${spread} ? -(${L.mul(0.41).expr}) : 0`, 0], step: [0, `${spread} ? (${L.mul(0.82).expr})/((${ribs.expr})-1) : 0`, 0] });
    w.pins.gripRadiusM = { position: [R.mul(1.05), 0, 0], tangent: [1.05, 0, 0] };
    w.socket("Socket_Guard", [0, halfL, 0]);
    w.socket("Socket_Pommel", [0, halfL.neg(), 0]);

    // Guard
    let bladeBase: Q;
    if (k.guardStyle === "none") {
        w.collar("Guard_Tang_Collar", R.mul(1.04), R.mul(1.12), 0.014, sides, [0, halfL.add(0.003), 0], dark);
        bladeBase = halfL.add(0.008);
    } else {
        const gy = halfL.add(d.guardHeight.mul(0.5));
        w.collar("Guard_Tang_Collar", R.mul(1.1), R.mul(1.16), 0.008, sides, [0, gy.sub(d.guardHeight.mul(0.5)).add(0.002), 0], dark);
        if (k.guardStyle === "disk") w.collar("Guard_Disk", d.guardWidth.mul(0.5), d.guardWidth.mul(0.45), d.guardHeight, 12, [0, gy, 0], dark, 0.2);
        else {
            w.box("Guard_Cross", [d.guardDepth, d.guardHeight, d.guardWidth], [0, gy, 0], dark);
            if (k.guardStyle === "cross") for (const sign of [-1, 1])
                w.box(`Guard_Quillon_${sign}`, [d.guardDepth.mul(0.78), d.guardHeight.mul(0.8), d.guardWidth.mul(0.28)],
                    [0, gy.add(d.guardHeight.mul(0.3)), d.guardWidth.mul(sign * 0.45)], dark, euler(sign * 0.42));
        }
        bladeBase = halfL.add(d.guardHeight);
    }
    w.socket("Socket_Blade", [0, bladeBase, 0]);

    // Pommel
    const bottom = halfL.neg();
    if (k.pommelStyle === "none") {
        w.collar("Pommel_Butt_Cap", R.mul(1.07), R.mul(0.92), 0.008, sides, [0, bottom.sub(0.003), 0], dark);
    } else {
        const P = d.pommelSize;
        const collarH = qmax(0.008, P.mul(0.28));
        w.collar("Pommel_Tang_Collar", R.mul(1.09), qmax(R.mul(1.04), P.mul(0.52)), collarH, sides,
            [0, bottom.sub(collarH.mul(0.5)).add(0.002), 0], dark);
        const collarBottom = bottom.sub(collarH).add(0.002);
        if (k.pommelStyle === "ring") {
            const major = P.mul(0.68), tube = qmax(0.004, P.mul(0.23));
            const loop = Array.from({ length: 12 }, (_, i) => {
                const a = (i / 12) * Math.PI * 2;
                return [0, major.mul(Math.sin(a)), major.mul(Math.cos(a))] as V;
            });
            w.tube("Pommel_Main", loop, tube, 6, 16, true, [0, collarBottom.sub(major.add(tube).mul(0.82)), 0], dark);
        } else if (k.pommelStyle === "ball") {
            const ball = P.mul(0.8);
            icosahedron(w, "Pommel_Main", ball, [0, collarBottom.sub(ball.mul(0.72)), 0], dark);
        } else if (k.pommelStyle === "hook") {
            const hx = R.mul(1.45), hz = P.mul(1.2);
            w.box("Pommel_Main", [hx, P, hz], [0, collarBottom.sub(P.mul(0.5)).add(0.002), 0], dark);
        } else {
            const diskH = P.mul(0.6);
            w.collar("Pommel_Main", P, P.mul(0.85), diskH, 10, [0, collarBottom.sub(diskH.mul(0.5)).add(0.002), 0], dark, 0.22);
        }
    }

    const shaft = (base: Q) => {
        w.collar("Shaft_Main", R.mul(0.82), R.mul(0.9), d.shaftLength.add(0.004), qmax(6, d.gripSides),
            [0, base.add(d.shaftLength.mul(0.5)).sub(0.002), 0], k.kind === "cane" ? gripLook : dark, 0.04);
        return base.add(d.shaftLength);
    };

    if (["short_sword", "long_sword", "heavy_sword", "scimitar", "dagger", "hatchet"].includes(k.kind)) {
        const head = k.kind === "hatchet" ? shaft(bladeBase) : bladeBase;
        if (k.kind === "hatchet") w.collar("Hatchet_Tang_Collar", R.mul(0.98), R.mul(0.92), 0.022, 8, [0, head.sub(0.008), 0], dark);
        else w.box("Blade_Tang_Collar", [qmax(0.012, d.bladeThickness.mul(1.38)), 0.016, d.bladeWidth.mul(1.06)], [0, head.add(0.006), 0], dark);
        w.loft("Blade_Main", bladeRings(k, d), [0, k.kind === "hatchet" ? head.sub(0.012) : head, 0], steel);
        w.pins.bladeLengthM = k.kind === "hatchet"
            ? { position: [0, head.sub(0.012).add(d.bladeLength.mul(0.96)), d.bladeWidth.mul(0.94)], tangent: [0, 0.96, 0] }
            : { position: [0, head.add(d.bladeLength), d.bladeCurve.mul(1.15).add(k.kind === "scimitar" || k.bladeStyle === "scimitar" ? d.bladeWidth.mul(0.25) : 0)], tangent: [0, 1, 0] };
    } else if (k.kind === "spear") {
        const head = shaft(bladeBase);
        w.collar("Spear_Tang_Collar", R.mul(0.96), R.mul(0.88), 0.024, 8, [0, head.sub(0.004), 0], dark);
        const spear = { ...k, kind: "short_sword" as const, bladeStyle: "slab_broadsword" as const, bladeSegments: Math.min(k.bladeSegments, 5) };
        w.loft("Spear_Head", bladeRings(spear, { ...d, bladeCurve: Q.of(0), bladeTaper: qmin(d.bladeTaper, 0.35) }), [0, head, 0], steel);
        w.pins.bladeLengthM = { position: [0, head.add(d.bladeLength), 0], tangent: [0, 1, 0] };
    } else if (k.kind === "mace") {
        const head = shaft(bladeBase);
        w.collar("Mace_Tang_Collar", R.mul(1.15), R.mul(0.92), 0.024, 8, [0, head.sub(0.004), 0], dark);
        icosahedron(w, "Mace_Core", d.maceRadius, [0, head.add(d.maceRadius.mul(0.82)), 0], dark, d.spikeLength, steel);
        w.pins.maceRadiusM = { position: [d.maceRadius, head.add(d.maceRadius.mul(0.82)), 0], tangent: [1, 0.82, 0] };
    } else if (k.kind === "bright_saber") {
        w.lathe("Saber_Emitter", [[0, -0.0275], [R.mul(1.12), -0.0275], [R.mul(1.18), -0.015], [R.mul(1.02), 0], [R.mul(1.38), 0.014],
            [R.mul(1.35), 0.024], [R.mul(1.2), 0.0275], [0, 0.0275]], 12, [0, bladeBase.add(0.0275), 0], dark);
        if (k.saberIgnited) {
            // The energy blade is light, not matter: it carries no mass and senses hits as a trigger volume.
            const length = qmax(0.2, d.bladeLength), radius = qmax(0.008, d.bladeWidth.mul(0.22));
            const y = bladeBase.add(0.05).add(length.mul(0.5));
            const capsule = (r: Q) => ({ height: qmax(0.01, length.sub(qmax(0.002, r).mul(2))).x, radiusBottom: qmax(0.002, r).x });
            w.solids.push({ kind: "capsule", name: "Saber_Core", ...capsule(radius.mul(0.55)), segments: 12, capSegments: 3,
                at: v3(0, y, 0), collider: false, color: "#f4fbff", roughness: 0.2, metalness: 0 });
            w.solids.push({ kind: "capsule", name: "Saber_Glow", ...capsule(radius), segments: 12, capSegments: 3,
                at: v3(0, y, 0), collider: false, color: k.saberColor, roughness: 0.2, metalness: 0, opacity: 0.32 });
            w.triggers.push({ id: "Saber_Energy", shape: { kind: "capsule", ...capsule(radius) }, at: v3(0, y, 0) });
            w.pins.bladeLengthM = { position: [0, bladeBase.add(0.05).add(d.bladeLength), 0], tangent: [0, 1, 0] };
        }
    } else if (k.kind === "chainsaw") {
        chainsaw(w, k, bladeBase, steel, dark, gripLook, engine);
    } else {
        toolBody(w, k, d, bladeBase, steel, dark, gripLook);
    }
    return w;
}

function chainsaw(w: Weapon, k: KolmoParams, base: Q, steel: Look, dark: Look, gripLook: Look, engine: Look) {
    const chassis = base.add(0.075);
    w.block("Chainsaw_Engine", [0.13, 0.16, 0.19], [0, chassis, 0], engine);
    w.collar("Chainsaw_Cover", 0.073, 0.073, 0.018, 12, [0.074, chassis, 0], dark, 0.2, euler(0, 0, Math.PI / 2));
    w.block("Chainsaw_Recoil", [0.04, 0.035, 0.075], [0, chassis.add(0.095), -0.03], gripLook);
    const handle = Array.from({ length: 10 }, (_, i) => {
        const a = -Math.PI * 0.22 + (i / 9) * Math.PI * 1.45;
        return [Math.cos(a) * 0.085, 0, Math.sin(a) * 0.085] as V;
    });
    w.tube("Chainsaw_Front_Handle", handle, 0.012, 8, 18, false, [0, base.add(0.16), 0.06], gripLook);
    // The bar's chain is sampled along the bar at its stock length, so the bar keeps that length.
    const barLength = Math.max(0.3, k.bladeLength), barBase = base.add(0.12), centerY = barBase.add(barLength / 2);
    const bar = roundedRect(barLength, 0.068, 0.026, 3);
    const toYZ = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0)));
    w.solids.push({ kind: "profile", name: "Chainsaw_Guide_Bar", depth: 0.026, at: v3(0, centerY, 0), quat: quat(toYZ), ...dark,
        profile: { kind: "polygon", outline: bar.map(([u, v]) => v2(u, v)) } });
    for (const [label, y] of [["Drive", barBase], ["Nose", barBase.add(barLength)]] as const)
        w.collar(`Chainsaw_${label}_Sprocket`, 0.047, 0.047, 0.038, 12, [0, y, 0], steel, 0.14, euler(0, 0, Math.PI / 2));
    const count = Math.min(48, Math.max(16, Math.round(k.chainsawLinks)));
    sampleChainPath(count, barLength, 0.047).forEach((s, i) => {
        const turn = euler(s.angleX);
        const link: V = [s.position[0], centerY.add(s.position[1]), s.position[2]];
        w.box(`Chain_Plate_${i}`, [0.043, 0.028, 0.012], link, steel, turn);
        if (i % 2 === 0) {
            const off = new Vector3(0, 0, 0.016).applyQuaternion(turn);
            w.lathe(`Chain_Tooth_${i}`, [[0, -0.013], [0.012, -0.013], [0, 0.013]], 3,
                [s.position[0] + off.x, centerY.add(s.position[1] + off.y), s.position[2] + off.z], dark, turn.clone().multiply(euler(Math.PI / 2)));
        }
    });
}

/** A rounded rectangle centred on the origin, as Kolmo's guide bar outline. */
function roundedRect(width: number, height: number, radius: number, steps: number): [number, number][] {
    const out: [number, number][] = [], hw = width / 2, hh = height / 2, r = Math.min(radius, hw, hh);
    const corners: [number, number, number][] = [[hw - r, hh - r, 0], [-hw + r, hh - r, Math.PI / 2], [-hw + r, -hh + r, Math.PI], [hw - r, -hh + r, 1.5 * Math.PI]];
    for (const [cx, cy, start] of corners) for (let i = 0; i <= steps; i++) {
        const a = start + (i / steps) * (Math.PI / 2);
        out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return out;
}

function toolBody(w: Weapon, k: KolmoParams, d: Dims, base: Q, steel: Look, dark: Look, gripLook: Look) {
    const B = d.bladeLength, pts: V[] = [];
    if (k.kind === "crowbar") {
        pts.push([0, base.sub(0.04), -0.035], [0, base, 0]);
        for (let i = 1; i <= 6; i++) pts.push([0, base.add(B.mul(i / 6)), 0]);
        pts.push([0, base.add(B).add(0.035), 0.025], [0, base.add(B).add(0.055), 0.075]);
    } else if (k.kind === "tire_iron") {
        pts.push([0, base, 0], [0, base.add(B.mul(0.72)), 0], [0, base.add(B.mul(0.86)), 0.035], [0, base.add(B), 0.085]);
    } else {
        pts.push([0, base, 0], [0, base.add(B.mul(0.82)), 0]);
        const hook = k.bladeCurve ? qmax(0.045, d.bladeCurve) : Q.of(0.07);
        for (let i = 0; i <= 7; i++) {
            const a = (i / 7) * Math.PI * 1.18;
            pts.push([0, base.add(B.mul(0.82)).add(hook.mul(Math.sin(a))).add(0.02), hook.sub(hook.mul(Math.cos(a)))]);
        }
    }
    w.pins.bladeLengthM = k.kind === "crowbar" ? { position: [0, base.add(B).add(0.055), 0.075], tangent: [0, 1, 0] }
        : k.kind === "tire_iron" ? { position: [0, base.add(B), 0.085], tangent: [0, 1, 0] }
        : { position: [0, base.add(B.mul(0.82)), 0], tangent: [0, 0.82, 0] };
    const name = k.kind === "cane" ? "Cane_Shaft_And_Hook" : `${k.kind === "crowbar" ? "Crowbar" : "TireIron"}_Body`;
    w.tube(name, pts, d.gripRadius.mul(k.kind === "tire_iron" ? 0.72 : 0.8), Q.call("round", Math.round, [qmax(6, d.gripSides)]), Math.max(12, pts.length * 4),
        false, [0, 0, 0], k.kind === "cane" ? gripLook : steel);
    if (k.kind === "tire_iron")
        w.collar("TireIron_Lug_Socket", 0.027, 0.027, 0.045, 6, [0, base.add(B), 0.09], dark, 0.14, euler(Math.PI / 2));
}

/** Palm and finger sockets for both hands, seated on the grip as Kolmo's presets always seated them. */
function hands(w: Weapon, k: KolmoParams, d: Dims) {
    const r = d.gripRadius;
    const put = (label: "Primary" | "Secondary", palm: V, fingers: Record<string, V>) => {
        const prefix = label === "Primary" ? "primary" : "secondary";
        w.socket(`IK_Palm_${label}`, palm, label === "Primary" ? "grip_primary" : "grip_secondary");
        w.socket(label === "Primary" ? "Socket_Grip_R" : "Socket_Grip_Offhand_L", palm);
        for (const [finger, p] of Object.entries(fingers))
            w.socket(`IK_${finger[0]!.toUpperCase() + finger.slice(1)}_${label}`, p, `finger_${finger}_${prefix}`);
    };
    const hand = (y: N, s: 1 | -1) => ({
        palm: [0, y, r.neg()] as V,
        fingers: {
            thumb: [r.mul(0.9 * s), Q.of(y).add(0.028), r.mul(0.6)], index: [r.mul(-0.85 * s), Q.of(y).add(0.026), r.mul(0.75)],
            middle: [r.mul(-0.85 * s), Q.of(y).add(0.008), r.mul(0.8)], ring: [r.mul(-0.85 * s), Q.of(y).sub(0.01), r.mul(0.75)],
            pinky: [r.mul(-0.85 * s), Q.of(y).sub(0.028), r.mul(0.65)],
        } as Record<string, V>,
    });
    const primary = hand(0, 1);
    put("Primary", primary.palm, primary.fingers);
    if (k.kind === "chainsaw") {
        // The off hand holds the front bail handle.
        const y = d.gripLength.mul(0.5).add(0.168), z = 0.145, t = 0.012;
        put("Secondary", [0, y, z], {
            thumb: [-0.024, y.add(t), z - t], index: [-0.026, y.sub(t), z + t], middle: [-0.008, y.sub(t), z + t],
            ring: [0.01, y.sub(t), z + t], pinky: [0.028, y.sub(t), z + t],
        });
    } else {
        const off = hand(qmin(0.11, d.gripLength.mul(0.42)).neg(), -1);
        put("Secondary", off.palm, off.fingers);
    }
    w.socket("Socket_Hand_R", primary.palm);
}

/** The schema of one melee preset. */
export function meleeDocument(preset: MeleePreset): KhrCadDocument {
    const k = preset.params;
    const params: KhrCadParam[] = [];
    const d = { bladeTaper: Q.param("bladeTaper", k.bladeTaper), gripSides: Q.param("gripSides", k.gripSides),
        gripRibs: Q.param("gripRibs", k.gripRibs) } as Dims;
    for (const [key, id, label] of LENGTHS) {
        const stock = k[key];
        d[key] = Q.param(id, stock);
        const [min, max] = key === "gripLength" ? [stock * 0.75, stock * 1.25] : RANGES[key];
        params.push({ id, label, unit: "m", displayUnit: "mm", default: stock, step: 0.001, min: Number(min.toPrecision(15)), max: Number(max.toPrecision(15)),
            ...(id === "gripLengthM" && { handle: { position: [0, "gripLengthM/2", 0], tangent: [0, 0.5, 0] } as const }) });
    }
    params.push({ id: "bladeTaper", label: "Blade taper", unit: "ratio", default: k.bladeTaper, min: 0, max: 1, step: 0.01 },
        { id: "gripSides", label: "Grip sides", unit: "count", default: k.gripSides, min: 3, max: 64, step: 1 },
        { id: "gripRibs", label: "Grip ribs", unit: "count", default: k.gripRibs, min: 0, max: 64, step: 1 });
    const w = weapon(k, d);
    hands(w, k, d);
    for (const p of params) {
        const pin = w.pins[p.id];
        if (pin) p.handle = { position: v3(pin.position[0], pin.position[1], pin.position[2]), tangent: pin.tangent };
    }
    const body: KhrCadBodySpec = {
        id: `Kolmo_Melee_${k.kind}`, motion: "dynamic", density: STEEL, colliderMaterial: { friction: 0.65, restitution: 0.15 },
        solids: w.solids, sockets: w.sockets, ...(w.triggers.length && { triggers: w.triggers }), extras: { role: "melee_root" },
    };
    // A weapon shows only the measurements its own drawing uses: a mace has no guard, a chainsaw no pommel.
    const drawn = JSON.stringify(body);
    const used = params.filter(p => new RegExp(`\\b${p.id}\\b`).test(drawn));
    return {
        name: preset.label, units: "m", params: used, bodies: [body],
        extras: { khrMelee: { convention: { origin: "primary_palm", tip: "+Y", handle: "-Y", edge: "+Z", flats: "+-X" }, preset: preset.id, handedness: preset.handedness } },
    };
}

export const MELEE_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> =
    Object.fromEntries(MELEE_PRESETS.map(p => [p.id, meleeDocument(p)]));
