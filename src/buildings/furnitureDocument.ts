// Kolmo's furniture as khr3 CAD schemas. One drawing covers the whole catalog: it reads an item's
// slot, name and stock envelope and writes every piece as an expression of widthM, heightM and depthM,
// so <KhrCad> redraws the item from its drag pins. Hinged doors and drawer fronts are jointed bodies.
import type { KhrCadBodySpec, KhrCadDocument, KhrCadParam, KhrCadSolid } from "@khr3/cad";
import type { Quat } from "@khr3/cad";
import { Euler, Quaternion } from "three";
import { Q, qmax, qmin, v2, v3, when } from "../cad/quantity.ts";
import { C12_SKIN_THEMES, type C12SkinPalette } from "./c12Themes.ts";
import type { GlbCatalogItem } from "./glbCatalog.ts";
import type { C12SkinThemeId } from "./houseSchema.ts";

type N = number | Q;
type Rot = { rx?: number; ry?: number; rz?: number };
const quat = (rot?: Rot): Quat | undefined => {
    if (!rot || !(rot.rx || rot.ry || rot.rz)) return undefined;
    const q = new Quaternion().setFromEuler(new Euler(rot.rx ?? 0, rot.ry ?? 0, rot.rz ?? 0, "YXZ"));
    return [q.x, q.y, q.z, q.w];
};

/** The solids of one body, in the palette's finish. */
class Pieces {
    readonly list: KhrCadSolid[] = [];
    constructor(readonly pal: C12SkinPalette) {}
    private look(color: string) { return { color, roughness: this.pal.roughness, metalness: this.pal.metalness }; }
    private push(solid: KhrCadSolid | undefined) { if (solid) this.list.push(solid); }
    box(w: N, h: N, d: N, cx: N, cy: N, cz: N, color: string, rot?: Rot, extra: { collider?: boolean; name?: string } = {}) {
        const q = quat(rot);
        return { kind: "box", size: v3(w, h, d), at: v3(cx, cy, cz), ...(q && { quat: q }), ...extra, ...this.look(color) } as KhrCadSolid;
    }
    addBox(...args: Parameters<Pieces["box"]>) { this.push(this.box(...args)); }
    lathe(profile: readonly (readonly [N, N])[], sides: number, cx: N, cy: N, cz: N, color: string): KhrCadSolid {
        return { kind: "revolve", profile: profile.map(([r, y]) => v2(r, y)), segments: sides, at: v3(cx, cy, cz), ...this.look(color) };
    }
    addLathe(...args: Parameters<Pieces["lathe"]>) { this.push(this.lathe(...args)); }
    /** A vertical tapered strut from `y0` to `y1`. */
    strut(x: N, y0: N, y1: N, z: N, rBottom: N, rTop: N, sides: number, color: string): KhrCadSolid {
        const Y0 = Q.of(y0), Y1 = Q.of(y1);
        return { kind: "cylinder", height: Y1.sub(Y0).x, radiusBottom: Q.of(rBottom).x, radiusTop: Q.of(rTop).x, segments: sides,
            at: v3(x, Y0.add(Y1).mul(0.5), z), ...this.look(color) };
    }
    addStrut(...args: Parameters<Pieces["strut"]>) { this.push(this.strut(...args)); }
    /** A flat ring lying in XZ, `depth` thick along Y. */
    ring(outer: N, inner: N, depth: N, sides: number, cx: N, cy: N, cz: N, color: string, standing = false): KhrCadSolid {
        const q = standing ? quat({ rx: Math.PI / 2 }) : undefined;
        return { kind: "profile", depth: Q.of(depth).x, at: v3(cx, cy, cz), ...(q && { quat: q }),
            profile: { kind: "annulus", diameterM: Q.of(outer).mul(2).x, boreM: Q.of(inner).mul(2).x, segments: sides }, ...this.look(color) };
    }
    cylinder(rTop: N, rBottom: N, height: N, sides: number, cx: N, cy: N, cz: N, color: string, rot?: Rot): KhrCadSolid {
        const q = quat(rot);
        return { kind: "cylinder", height: Q.of(height).x, radiusBottom: Q.of(rBottom).x, radiusTop: Q.of(rTop).x, segments: sides,
            at: v3(cx, cy, cz), ...(q && { quat: q }), ...this.look(color) };
    }
    add(solid: KhrCadSolid) { this.list.push(solid); }
    /** A piece that exists only while `condition` holds, so dragging a dimension can add or remove it. */
    addWhen(condition: Q, solid: KhrCadSolid) { this.push(when(condition, solid)); }
}

const atLeast = (v: N, min: number) => qmax(v, min);

/** The carcass of a catalog prop inside its envelope, grounded at `minY` and centred on `[cx, cz]`. */
function carcass(p: Pieces, item: GlbCatalogItem, w: Q, h: Q, d: Q) {
    const { pal } = p;
    const slug = item.slug.toLowerCase();
    const cx = item.centerXM, cz = item.centerZM, y0 = Q.of(item.minYM), yTop = y0.add(h);
    const jointed = item.jointCount > 0;
    const carcassD = jointed ? qmax(0.05, d.sub(0.044)) : d;
    const carcassZ = jointed ? cz - 0.022 : cz;
    const slot = item.slot;

    if (slot === "surface") {
        const island = /(island|counter|checkout|console|bar_counter)/.test(slug);
        const pedestal = /(pub|cocktail|bistro)/.test(slug) && Math.abs(item.widthM - item.depthM) < 0.25;
        const topT = qmin(0.068, qmax(0.026, h.mul(0.085)));
        const topCy = yTop.sub(topT.mul(0.5));
        p.addBox(w, topT, d, cx, topCy, cz, pal.stairTread);
        if (island) {
            const plinthH = qmin(0.09, h.mul(0.12));
            const bodyH = atLeast(h.sub(topT).sub(plinthH), 0.08);
            const bodyW = atLeast(w.sub(0.06), 0.08);
            const bodyD = atLeast(carcassD.sub(0.05), 0.06);
            p.addBox(bodyW.sub(0.04), plinthH, bodyD.sub(0.04), cx, y0.add(plinthH.mul(0.5)), carcassZ, pal.plinthBase);
            p.addBox(bodyW, bodyH, bodyD, cx, y0.add(plinthH).add(bodyH.mul(0.5)), carcassZ, pal.doorFrame);
            for (const sx of [-1, 1])
                p.addBox(0.036, bodyH.mul(0.88), atLeast(bodyD.mul(0.86), 0.04), bodyW.mul(0.5).sub(0.02).mul(sx).add(cx),
                    y0.add(plinthH).add(bodyH.mul(0.5)), carcassZ, pal.wallTrim);
        } else if (pedestal) {
            const baseR = qmin(w, d).mul(0.34);
            const baseH = qmin(0.048, h.mul(0.08));
            const colH = atLeast(h.sub(topT).sub(baseH), 0.12);
            const colR = qmin(0.065, baseR.mul(0.28));
            p.addLathe([[0, 0], [baseR, 0], [baseR.mul(0.94), baseH.mul(0.45)], [colR.mul(1.4), baseH], [colR, baseH.add(colH.mul(0.12))],
                [colR.mul(0.92), baseH.add(colH)], [0, baseH.add(colH)]], 12, cx, y0, cz, pal.hardwareMetal);
            p.addBox(w.mul(0.56), qmin(0.05, colH.mul(0.2)), d.mul(0.56), cx, yTop.sub(topT).sub(0.025), cz, pal.doorFrame);
        } else {
            const apronH = qmin(0.085, qmax(0.035, h.mul(0.11)));
            const legH = atLeast(h.sub(topT), 0.08);
            const insetX = qmin(0.075, w.mul(0.14)), insetZ = qmin(0.075, d.mul(0.14));
            const rTop = qmin(0.032, qmin(w, d).mul(0.065)), rBottom = rTop.mul(0.72);
            p.addBox(atLeast(w.sub(insetX.mul(1.4)), 0.06), apronH, atLeast(carcassD.sub(insetZ.mul(1.4)), 0.06), cx,
                yTop.sub(topT).sub(apronH.mul(0.5)), carcassZ, pal.doorFrame);
            for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
                const lx = w.mul(0.5).sub(insetX).mul(sx).add(cx), lz = d.mul(0.5).sub(insetZ).mul(sz).add(cz);
                p.addStrut(lx, y0, y0.add(legH), lz, rBottom, rTop, 8, pal.doorFrame);
            }
            // A lower stretcher on larger benches and trestle tables.
            p.addWhen(w.cmp(">=", 0.95).and(h.cmp(">=", 0.65)),
                p.box(atLeast(w.sub(insetX.mul(2.2)), 0.1), 0.036, 0.044, cx, y0.add(qmin(0.2, legH.mul(0.28))), cz, pal.roofSeam));
        }
        return;
    }

    if (slot === "seat") {
        if (/(stool|throne)/.test(slug)) {
            const seatH = qmin(0.095, qmax(0.045, h.mul(0.14)));
            const seatR = qmin(w, d).mul(0.46), baseR = seatR.mul(0.92);
            const stemH = atLeast(h.sub(seatH), 0.12);
            p.addLathe([[0, 0], [baseR, 0], [baseR.mul(0.9), 0.03], [0.038, 0.065], [0.032, stemH], [0, stemH]], 12, cx, y0, cz, pal.hardwareMetal);
            p.addWhen(stemH.cmp(">", 0.34), p.ring(baseR.mul(0.82), baseR.mul(0.68), 0.02, 14, cx, y0.add(stemH.mul(0.34)), cz, pal.roofSeam));
            p.addLathe([[0, 0], [seatR.mul(0.88), 0], [seatR, seatH.mul(0.35)], [seatR.mul(0.96), seatH.mul(0.82)], [seatR.mul(0.72), seatH],
                [0, seatH]], 14, cx, yTop.sub(seatH), cz, pal.doorPanel);
            return;
        }
        if (/(ottoman|beanbag)/.test(slug)) {
            const footH = qmin(0.08, h.mul(0.2));
            const cushionH = atLeast(h.sub(footH), 0.12);
            p.addBox(w, cushionH, d, cx, y0.add(footH).add(cushionH.mul(0.5)), cz, pal.doorPanel);
            for (const sx of [-1, 1]) for (const sz of [-1, 1])
                p.addStrut(w.mul(0.38 * sx).add(cx), y0, y0.add(footH), d.mul(0.38 * sz).add(cz), 0.022, 0.03, 8, pal.doorFrame);
            return;
        }
        const armchair = /(armchair|sofa|loveseat|recliner|club)/.test(slug);
        const seatY = y0.add(qmin(0.46, qmax(0.28, h.mul(0.48))));
        const seatT = qmin(0.11, qmax(0.055, h.mul(0.12)));
        const backT = qmin(0.11, qmax(0.055, d.mul(0.14)));
        const backH = atLeast(yTop.sub(seatY), 0.18);
        const armW = armchair ? qmin(0.12, w.mul(0.16)) : Q.of(0);
        const lxOff = qmax(0.04, w.mul(0.5).sub(0.055)), lzOff = qmax(0.04, d.mul(0.5).sub(0.055));
        for (const sx of [-1, 1]) for (const sz of [-1, 1])
            p.addStrut(lxOff.mul(sx).add(cx), y0, seatY.sub(seatT.mul(0.4)), lzOff.mul(sz).add(cz), 0.02, 0.028, 8, pal.doorFrame);
        p.addBox(atLeast(w.sub(armW.mul(1.4)), 0.2), seatT, d.mul(0.92), cx, seatY, d.mul(0.02).add(cz), pal.doorPanel);
        p.addBox(w.mul(0.94), backH, backT, cx, seatY.add(backH.mul(0.5)), backT.mul(0.5).sub(d.mul(0.5)).add(cz), pal.wallExteriorAccent);
        if (armchair) {
            const armH = qmin(0.24, backH.mul(0.55));
            for (const sx of [-1, 1])
                p.addWhen(armW.cmp(">", 0.03), p.box(armW, armH, d.mul(0.86), w.mul(0.5).sub(armW.mul(0.5)).mul(sx).add(cx),
                    seatY.add(armH.mul(0.5)), d.mul(0.04).add(cz), pal.doorFrame));
        }
        return;
    }

    if (slot === "floor") {
        const flat = h.cmp("<=", 0.08);
        // A woven rug with a contrasting inset border.
        const baseH = h.mul(0.65), trimH = h.sub(baseH), border = qmin(0.14, qmin(w, d).mul(0.14));
        p.addWhen(flat, p.box(w, baseH, d, cx, y0.add(baseH.mul(0.5)), cz, pal.wallExteriorAccent));
        p.addWhen(flat, p.box(atLeast(w.sub(border.mul(2)), 0.08), trimH, atLeast(d.sub(border.mul(2)), 0.08), cx,
            y0.add(baseH).add(trimH.mul(0.5)), cz, pal.deckPrimary));
        const tall = Q.of(1).sub(flat);
        if (/(lamp|torchiere)/.test(slug)) {
            const baseR = qmin(w, d).mul(0.44), shadeR = qmin(w, d).mul(0.46);
            const shadeH = qmin(0.38, h.mul(0.24)), poleH = atLeast(h.sub(shadeH), 0.4);
            p.addWhen(tall, p.lathe([[0, 0], [baseR, 0], [baseR.mul(0.9), 0.04], [0.032, 0.085], [0.022, poleH], [0, poleH]], 12, cx, y0, cz, pal.hardwareMetal));
            p.addWhen(tall, p.lathe([[0, 0], [shadeR, 0], [shadeR.mul(0.72), shadeH], [0, shadeH]], 14, cx, yTop.sub(shadeH), cz, pal.wallTrim));
            return;
        }
        // A tall freestanding fixture: jukebox or display kiosk.
        const plinthH = qmin(0.12, h.mul(0.1)), crownH = qmin(0.24, h.mul(0.18));
        const bodyH = atLeast(h.sub(plinthH).sub(crownH), 0.2);
        p.addWhen(tall, p.box(w, plinthH, d, cx, y0.add(plinthH.mul(0.5)), cz, pal.plinthBase));
        p.addWhen(tall, p.box(w.mul(0.94), bodyH, d.mul(0.92), cx, y0.add(plinthH).add(bodyH.mul(0.5)), cz, pal.doorPanel));
        p.addWhen(tall, p.box(w.mul(0.86), crownH, d.mul(0.82), cx, yTop.sub(crownH.mul(0.5)), cz, pal.hardwareMetal));
        p.addWhen(tall, p.box(w.mul(0.64), bodyH.mul(0.34), 0.03, cx, y0.add(plinthH).add(bodyH.mul(0.65)), d.mul(0.46).add(cz), pal.glassTint));
        return;
    }

    if (slot === "top") {
        if (/(kettle|bowl|planter|alembic|canister|lantern|bottle|mug)/.test(slug)) {
            const r = qmin(w, d).mul(0.46);
            const profile: [N, N][] = /bowl/.test(slug)
                ? [[0, 0], [r.mul(0.48), 0], [r.mul(0.84), h.mul(0.38)], [r, h.mul(0.86)], [r.mul(0.92), h], [0, h]]
                : [[0, 0], [r.mul(0.76), 0], [r, h.mul(0.32)], [r.mul(0.86), h.mul(0.72)], [r.mul(0.48), h.mul(0.88)], [r.mul(0.56), h], [0, h]];
            p.addLathe(profile, 12, cx, y0, cz, pal.wallExteriorAccent);
            return;
        }
        if (/lamp/.test(slug)) {
            const baseR = qmin(w, d).mul(0.42), shadeH = h.mul(0.38);
            p.addLathe([[0, 0], [baseR, 0], [baseR.mul(0.85), h.mul(0.09)], [0.02, h.mul(0.14)], [0.016, h.sub(shadeH)], [0, h.sub(shadeH)]], 10,
                cx, y0, cz, pal.hardwareMetal);
            p.addBox(w.mul(0.88), shadeH, d.mul(0.78), cx, yTop.sub(shadeH.mul(0.5)), cz, pal.wallExteriorAccent);
            return;
        }
        // A stepped desktop appliance: clock, turntable, register, espresso machine, vise or hopper.
        const baseH = qmax(0.024, h.mul(0.32)), topH = atLeast(h.sub(baseH), 0.024);
        p.addBox(w, baseH, carcassD, cx, y0.add(baseH.mul(0.5)), carcassZ, pal.plinthBase);
        p.addBox(w.mul(0.84), topH, atLeast(carcassD.mul(0.78), 0.03), cx, y0.add(baseH).add(topH.mul(0.5)),
            carcassD.mul(-0.06).add(carcassZ), pal.doorFrame);
        const dialR = qmin(w, topH).mul(0.22);
        p.addWhen(dialR.cmp(">=", 0.012), p.cylinder(dialR, dialR, 0.024, 10, cx, y0.add(baseH).add(topH.mul(0.52)),
            carcassD.mul(0.36).add(carcassZ), pal.hardwareMetal, { rx: Math.PI * 0.5 }));
        return;
    }

    if (slot === "mount") {
        // A framed wall mount: clock, sconce, framed landscape, sign, rack or dartboard cabinet.
        const frameW = qmin(0.055, qmin(w, h).mul(0.14));
        const backingD = qmax(0.018, carcassD.mul(0.45)), rimD = qmax(0.018, carcassD.sub(backingD));
        const rimZ = backingD.mul(0.5).add(carcassZ);
        p.addBox(w, h, backingD, cx, y0.add(h.mul(0.5)), rimD.mul(-0.5).add(carcassZ), pal.doorFrame);
        const framed = w.cmp(">", frameW.mul(2.4)).and(h.cmp(">", frameW.mul(2.4)));
        const innerW = w.sub(frameW.mul(2)), innerH = h.sub(frameW.mul(2));
        p.addWhen(framed, p.box(w, frameW, rimD, cx, yTop.sub(frameW.mul(0.5)), rimZ, pal.stairTread));
        p.addWhen(framed, p.box(w, frameW, rimD, cx, y0.add(frameW.mul(0.5)), rimZ, pal.stairTread));
        p.addWhen(framed, p.box(frameW, innerH, rimD, frameW.mul(0.5).sub(w.mul(0.5)).add(cx), y0.add(h.mul(0.5)), rimZ, pal.stairTread));
        p.addWhen(framed, p.box(frameW, innerH, rimD, w.mul(0.5).sub(frameW.mul(0.5)).add(cx), y0.add(h.mul(0.5)), rimZ, pal.stairTread));
        p.addWhen(framed, p.box(innerW.mul(0.92), innerH.mul(0.92), 0.012, cx, y0.add(h.mul(0.5)), backingD.mul(0.15).add(carcassZ), pal.glassTint));
        return;
    }

    // slot "wall": cabinets, credenzas, bookcases, fridges, lockers, arcade and pinball cabinets, amp stacks.
    if (/pinball|arcade/.test(slug)) {
        const pinball = /pinball/.test(slug);
        const legH = h.mul(pinball ? 0.42 : 0.08), bodyH = h.mul(pinball ? 0.26 : 0.62);
        const headH = atLeast(h.sub(legH).sub(bodyH), 0.2);
        if (pinball) {
            for (const sx of [-1, 1]) for (const sz of [-1, 1])
                p.addStrut(w.mul(0.42 * sx).add(cx), y0, y0.add(legH), carcassD.mul(0.42 * sz).add(carcassZ), 0.022, 0.028, 8, pal.hardwareMetal);
            p.addBox(w, bodyH, carcassD, cx, y0.add(legH).add(bodyH.mul(0.5)), carcassZ, pal.doorPanel);
            p.addBox(w.mul(0.94), headH, atLeast(carcassD.mul(0.26), 0.18), cx, yTop.sub(headH.mul(0.5)), carcassD.mul(-0.34).add(carcassZ),
                pal.wallExteriorAccent);
            p.addBox(w.mul(0.84), 0.024, carcassD.mul(0.72), cx, y0.add(legH).add(bodyH).add(0.012), carcassD.mul(0.08).add(carcassZ), pal.glassTint);
        } else {
            p.addBox(w, legH, carcassD, cx, y0.add(legH.mul(0.5)), carcassZ, pal.plinthBase);
            p.addBox(w.mul(0.96), bodyH, carcassD.mul(0.94), cx, y0.add(legH).add(bodyH.mul(0.5)), carcassZ, pal.doorPanel);
            p.addBox(w, headH, carcassD.mul(0.76), cx, yTop.sub(headH.mul(0.5)), carcassD.mul(-0.08).add(carcassZ), pal.wallExteriorAccent);
            // The angled screen bezel and control deck.
            p.addBox(w.mul(0.8), bodyH.mul(0.36), 0.04, cx, y0.add(legH).add(bodyH.mul(0.76)), carcassD.mul(0.44).add(carcassZ), pal.glassTint, { rx: -0.22 });
            p.addBox(w.mul(0.92), 0.07, 0.22, cx, y0.add(legH).add(bodyH.mul(0.5)), carcassD.mul(0.42).add(carcassZ), pal.hardwareMetal);
        }
        return;
    }

    if (/(bookcase|bookshelf|rack|shelving)/.test(slug)) {
        const plinthH = qmin(0.1, h.mul(0.08)), capH = qmin(0.06, h.mul(0.05));
        const sideT = qmin(0.048, w.mul(0.06)), backT = qmin(0.032, carcassD.mul(0.14));
        const midH = atLeast(h.sub(plinthH).sub(capH), 0.15);
        p.addBox(w, plinthH, carcassD, cx, y0.add(plinthH.mul(0.5)), carcassZ, pal.plinthBase);
        p.addBox(w, capH, carcassD.add(0.02), cx, yTop.sub(capH.mul(0.5)), carcassZ, pal.stairTread);
        p.addBox(w.sub(sideT.mul(2)), midH, backT, cx, y0.add(plinthH).add(midH.mul(0.5)), backT.mul(0.5).sub(carcassD.mul(0.5)).add(carcassZ), pal.plinthTrim);
        for (const sx of [-1, 1])
            p.addBox(sideT, midH, carcassD, w.mul(0.5).sub(sideT.mul(0.5)).mul(sx).add(cx), y0.add(plinthH).add(midH.mul(0.5)), carcassZ, pal.doorFrame);
        // One shelf per 0.36 m of height, from two to five bays, evenly spaced.
        const bays = `max(2,min(5,round((${midH.expr})/m(0.36))))`;
        const spacing = `(${midH.expr})/(${bays})`;
        p.add({ kind: "repeat", mode: "linear", count: `${bays}-1`, start: [0, spacing, 0], step: [0, spacing, 0],
            solid: p.box(w.sub(sideT.mul(2)), 0.028, carcassD.sub(backT), cx, y0.add(plinthH), backT.mul(0.5).add(carcassZ), pal.stairTread) });
        return;
    }

    // Casework: credenza, wardrobe, dresser, fridge, sink counter, locker, vanity or amp stack.
    const plinthH = qmin(0.1, qmax(0.045, h.mul(0.08))), capH = qmin(0.065, qmax(0.032, h.mul(0.055)));
    const bodyH = atLeast(h.sub(plinthH).sub(capH), 0.12);
    p.addBox(atLeast(w.sub(0.04), 0.06), plinthH, atLeast(carcassD.sub(0.04), 0.04), cx, y0.add(plinthH.mul(0.5)), carcassZ - 0.01, pal.plinthBase);
    p.addBox(w, bodyH, carcassD, cx, y0.add(plinthH).add(bodyH.mul(0.5)), carcassZ, pal.doorFrame);
    p.addBox(w.add(0.02), capH, carcassD.add(0.02), cx, yTop.sub(capH.mul(0.5)), carcassZ, pal.stairTread);
    if (/amp/.test(slug)) {
        const rOuter = qmin(w, bodyH.mul(0.45)).mul(0.36);
        for (const frac of [0.3, 0.72])
            p.addWhen(rOuter.cmp(">", 0.05), p.ring(rOuter, rOuter.mul(0.74), 0.024, 14, cx, y0.add(plinthH).add(bodyH.mul(frac)),
                carcassD.mul(0.5).add(carcassZ + 0.01), pal.hardwareMetal, true));
    } else if (/(sink|vanity)/.test(slug)) {
        p.add(p.cylinder(0.018, 0.022, 0.18, 8, cx, yTop.add(0.06), carcassD.mul(-0.28).add(carcassZ), pal.hardwareMetal));
        p.addBox(0.028, 0.028, 0.12, cx, yTop.add(0.14), carcassD.mul(-0.18).add(carcassZ), pal.hardwareMetal);
    }
}

/** A door or drawer front hinged on its left edge, in the leaf's own frame (`x` from 0 to its width). */
function leaf(p: Pieces, leafW: Q, leafH: Q, leafT: number) {
    const { pal } = p;
    const w = qmax(0.06, leafW.mul(0.96)), h = qmax(0.06, leafH), t = Math.max(0.024, leafT);
    p.addBox(w, h, t, w.mul(0.5), h.mul(0.5), 0, pal.doorPanel);
    p.addWhen(w.cmp(">", 0.14).and(h.cmp(">", 0.14)),
        p.box(w.sub(0.07), h.sub(0.08), 0.012, w.mul(0.5), h.mul(0.5), t * 0.5 + 0.004, pal.doorAccent, undefined, { collider: false }));
    const handleH = qmin(0.14, qmax(0.04, h.mul(0.22)));
    p.addBox(0.018, handleH, 0.028, qmax(0.02, w.sub(0.042)), h.mul(0.52), t * 0.5 + 0.016, pal.hardwareMetal, undefined, { collider: false });
}

const SURFACE = { friction: 0.68, restitution: 0.05 };

function envelope(id: "widthM" | "heightM" | "depthM" | "diameterM", label: string, stock: number, floor: number,
    handle: NonNullable<KhrCadParam["handle"]>): KhrCadParam {
    const value = Math.max(floor, stock);
    return { id, label, unit: "m", displayUnit: "mm", default: value, step: 0.001,
        min: Math.max(floor, Number((value * 0.75).toPrecision(15))), max: Number((value * 1.25).toPrecision(15)), handle };
}

/** Turned pieces (stools, vessels, floor lamps) fill a circle: their width and depth are one diameter. */
function turned(item: GlbCatalogItem) {
    const slug = item.slug.toLowerCase();
    return (item.slot === "seat" && /(stool|throne)/.test(slug))
        || (item.slot === "top" && /(kettle|bowl|planter|alembic|canister|lantern|bottle|mug)/.test(slug))
        || (item.slot === "floor" && item.heightM > 0.08 && /(lamp|torchiere)/.test(slug));
}

/** The schema of one catalog prop, finished in a C12 skin theme. */
export function furnitureDocument(item: GlbCatalogItem, theme: C12SkinThemeId = "rambler"): KhrCadDocument {
    if (item.skinPieceKind) throw new RangeError(item.slug + " is a C12 building piece, not furniture");
    const pal = C12_SKIN_THEMES[theme];
    const { centerXM: cx, centerZM: cz, minYM: minY } = item;
    const round = turned(item);
    const h = Q.param("heightM", Math.max(0.02, item.heightM));
    const w = round ? Q.param("diameterM", Math.max(0.08, Math.min(item.widthM, item.depthM))) : Q.param("widthM", Math.max(0.08, item.widthM));
    const d = round ? w : Q.param("depthM", Math.max(0.08, item.depthM));
    const midY = h.mul(0.5).add(minY);
    const params = [
        round
            ? envelope("diameterM", "Diameter", Math.min(item.widthM, item.depthM), 0.08, { position: v3(w.mul(0.5).add(cx), midY, cz), tangent: [0.5, 0, 0] })
            : envelope("widthM", "Width", item.widthM, 0.08, { position: v3(w.mul(0.5).add(cx), midY, cz), tangent: [0.5, 0, 0] }),
        envelope("heightM", "Height", item.heightM, 0.02, { position: v3(cx, h.add(minY), cz), tangent: [0, 1, 0] }),
        ...(round ? [] : [envelope("depthM", "Depth", item.depthM, 0.08, { position: v3(cx, midY, d.mul(0.5).add(cz)), tangent: [0, 0, 0.5] })]),
    ];
    const structure = new Pieces(pal);
    carcass(structure, item, w, h, d);
    const bodies: KhrCadBodySpec[] = [{
        id: "Structure_Static", motion: "kinematic", colliderMaterial: SURFACE, solids: structure.list,
        sockets: [
            { id: "Socket_Base", at: [cx, minY, cz] },
            ...(item.isSurfaceHost ? [{ id: "Socket_Surface", at: v3(cx, h.add(minY), cz) }] : []),
        ],
    }];
    if (item.jointCount > 0) {
        const n = item.jointCount;
        const leafW = qmax(0.08, w.sub(0.02).div(n)), leafH = qmax(0.08, h.mul(0.72)), leafT = 0.036;
        const stockW = Math.max(0.08, (item.widthM - 0.02) / n), stockH = Math.max(0.08, item.heightM * 0.72);
        const hingeZ = d.mul(0.5).add(cz - leafT * 0.5), hingeY = qmax(0.02, h.mul(0.14)).add(minY);
        for (let j = 0; j < n; j++) {
            const hingeX = w.mul(-0.5).add(leafW.mul(j)).add(cx + 0.01);
            const pieces = new Pieces(pal);
            leaf(pieces, leafW, leafH, leafT);
            bodies.push({
                id: `Prop_Leaf_${j}`, at: v3(hingeX, hingeY, hingeZ), colliderMaterial: SURFACE, solids: pieces.list,
                motion: { mass: `kg(2.5)*((${leafW.expr})/m(${stockW}))*((${leafH.expr})/m(${stockH}))` },
                joint: {
                    parent: "Structure_Static", kind: "revolute", range: [0, 1.5],
                    anchor: { worldPivot: v3(hingeX, hingeY, hingeZ), worldAxis: [0, 1, 0] },
                    drive: { mode: "force", stiffness: 80, damping: 10, positionTarget: 0, velocityTarget: 0 },
                },
                extras: { role: "prop_leaf" },
            });
        }
    }
    return {
        name: item.label, units: "m", params, bodies,
        extras: { catalog: { file: item.file, category: item.category, slot: item.slot, kind: null } },
    };
}
