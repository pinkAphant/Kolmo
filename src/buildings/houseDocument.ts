// A C12 house as one khr3 CAD schema. Each piece is drawn by the same drawing as its catalog stock,
// placed at its lattice pose, so the house redraws from its bay, foundation, rim and story pins.
// Doors, windows, hatches, cabinet doors and crates are bodies of their own; placed catalog props
// are their furniture schemas, set down where the recipe puts them.
import { poseToFloat, SIDE_METERS, STORY_METERS, type PieceKind } from "@khr3/c12";
import type { KhrCadBodySpec, KhrCadDocument, KhrCadExpr, KhrCadParam, KhrCadSolid, Quat } from "@khr3/cad";
import { Euler, Quaternion, Vector3 } from "three";
import { Q, v3 } from "../cad/quantity.ts";
import {
    clampOpening, drawLeaf, drawOpening, drawStatic, move, place, Sketch, yawQuat,
    type Metrics, type Opening, type OpeningDrawing, type PieceOut, type Pose,
} from "./c12Document.ts";
import { C12_SKIN_THEMES, type C12SkinPalette } from "./c12Themes.ts";
import { planC12Interiors, type InteriorArticulatedChild, type InteriorModuleKind } from "./c12Interiors.ts";
import { furnitureDocument } from "./furnitureDocument.ts";
import { getGlbCatalogItem } from "./glbCatalog.ts";
import { sameEdgePose, serializeHouseRecipe } from "./houseRecipes.ts";
import {
    DEFAULT_WALL_OPENING, type C12SkinThemeId, type HousePiece, type InteriorStyleId, type PlacedGlbProp, type WallOpeningSpec,
} from "./houseSchema.ts";
import { hosts, stockOpening } from "./pieceDrawings.ts";

const q = Q.of;
const SURFACE = { friction: 0.68, restitution: 0.05 } as const;
const FRAMED = new Set<PieceKind>(["Doorway", "WindowWall", "WallFrame"]);

export interface HouseDocumentOptions {
    readonly name: string;
    readonly pieces: readonly HousePiece[];
    readonly skinTheme?: C12SkinThemeId;
    readonly interiorStyle?: InteriorStyleId;
    readonly props?: readonly PlacedGlbProp[];
}

/** A recipe's opening, in the house's own clamp, with `clampWallOpening`'s panel modes. */
function openingOf(S: Q, H: Q, raw?: Partial<WallOpeningSpec> & { panelMode?: string }): Opening {
    const base = { ...DEFAULT_WALL_OPENING, ...raw };
    const mode = String(base.panelMode);
    const panelMode: WallOpeningSpec["panelMode"] = mode === "sliding-up" ? (base.sillM > 0.25 ? "sash" : "overhead")
        : mode === "overhead" || mode === "sash" || mode === "casement" || mode === "open" ? mode : "hinged";
    return clampOpening(S, H, { widthM: q(base.widthM), heightM: q(base.heightM), sillM: q(base.sillM), panelMode });
}

function look(pal: C12SkinPalette) {
    return { roughness: Math.min(0.95, Math.max(0.32, pal.roughness - 0.06)), metalness: Math.min(0.65, Math.max(0.02, pal.metalness + 0.04)) };
}
const euler = (rx = 0, ry = 0, rz = 0): Quat => {
    const r = new Quaternion().setFromEuler(new Euler(rx, ry, rz, "YXZ"));
    return [r.x, r.y, r.z, r.w];
};
type Rot = { rx?: number; ry?: number; rz?: number };
/** `bevelBlock`: a block whose chamfer the schema does not draw. */
function block(k: Sketch, w: number, h: number, d: number, x: number, y: number, z: number, color: string, rot?: Rot) {
    k.box(w, h, d, x, y, z, color, rot && euler(rot.rx, rot.ry, rot.rz));
}
function post(k: Sketch, rTop: number, rBottom: number, h: number, segments: number, x: number, y: number, z: number, color: string, rot?: Rot) {
    k.cylinder(rTop, rBottom, h, segments, x, y, z, color, rot && euler(rot.rx, rot.ry, rot.rz));
}
const mm = (n: number) => n / 1000;

/** `makeHelmWheelGeometry(0.22, 5, true)` turned by `rotate` and set at `translate`: rim, hub and five handled spokes. */
function helmWheel(k: Sketch, color: string) {
    const r = 0.22, tilt = new Quaternion().setFromEuler(new Euler(-0.62, 0, 0)), at = new Vector3(-0.24, 0.96, -0.52);
    const quat = (local: Quaternion): Quat => { const t = tilt.clone().multiply(local); return [t.x, t.y, t.z, t.w]; };
    const spot = (p: Vector3) => p.applyQuaternion(tilt).add(at).toArray();
    k.push({ kind: "sweep", section: { kind: "circle", radius: Math.max(0.011, r * 0.075), segments: 8 }, path: { kind: "circle", radius: r, segments: 22, axis: "z" },
        at: v3(...spot(new Vector3())), quat: quat(new Quaternion()), ...k.style(color) });
    k.cylinder(r * 0.17, r * 0.2, r * 0.22, 12, ...spot(new Vector3()) as [number, number, number], color, quat(new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0))));
    for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2, dir = new Vector3(Math.cos(a), Math.sin(a), 0);
        const inner = r * 0.14, outer = r * 1.24;
        const centre = dir.clone().multiplyScalar((inner + outer) / 2);
        k.cylinder(r * 0.055, r * 0.045, outer - inner, 8, ...spot(centre) as [number, number, number], color,
            quat(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir)));
    }
}

/** `buildInteriorModuleStaticGeo`: one room's fitted furniture in its cell's frame, backed against -Z. */
function interiorModule(k: Sketch, kind: InteriorModuleKind) {
    const { pal } = k;
    if (kind === "triBerth") {
        const tri = (yB: number, yT: number, top: number, bottom: number, color: string) => {
            const corner = (inset: number) => [[0, Math.sqrt(3)], [1.5, -Math.sqrt(3) / 2], [-1.5, -Math.sqrt(3) / 2]]
                .map(([x, z]) => [x! * (1 - inset * Math.sqrt(12) / SIDE_METERS), z! * (1 - inset * Math.sqrt(12) / SIDE_METERS)] as const);
            k.loft([corner(bottom).map(([x, z]) => [x, yB, z] as const), corner(top).map(([x, z]) => [x, yT, z] as const)], color);
        };
        tri(mm(2), mm(280), mm(260), mm(310), pal.doorFrame);
        tri(mm(280), mm(410), mm(235), mm(250), pal.wallExteriorAccent);
        post(k, mm(140), mm(160), mm(44), 6, 0, mm(432), 0, pal.stairTread);
        post(k, mm(46), mm(58), mm(140), 6, 0, mm(524), 0, pal.hardwareMetal);
        return;
    }
    if (kind === "helm") {
        block(k, 1.54, 0.768, 0.62, 0, 0.386, -0.98, pal.plinthBase);
        block(k, 1.6, 0.06, 0.68, 0, 0.8, -0.96, pal.stairTread);
        block(k, 1.42, 0.26, 0.34, 0, 0.96, -1.06, pal.roofSeam, { rx: 0.26 });
        block(k, 0.46, 0.2, 0.03, -0.34, 0.995, -0.875, pal.glassTint, { rx: 0.26 });
        block(k, 0.46, 0.2, 0.03, 0.34, 0.995, -0.875, pal.glassTint, { rx: 0.26 });
        block(k, 0.14, 0.09, 0.18, 0.56, 0.875, -0.78, pal.hardwareMetal);
        post(k, 0.014, 0.014, 0.16, 6, 0.56, 0.98, -0.76, pal.doorPanel, { rx: 0.35 });
        post(k, 0.055, 0.07, 0.24, 6, -0.24, 0.88, -0.64, pal.hardwareMetal, { rx: 0.95 });
        helmWheel(k, pal.doorFrame);
        post(k, 0.05, 0.05, 0.04, 6, -0.24, 0.985, -0.49, pal.hardwareMetal, { rx: 0.95 });
        post(k, 0.22, 0.26, 0.048, 8, -0.2, 0.026, -0.06, pal.roofSeam);
        post(k, 0.05, 0.05, 0.405, 6, -0.2, 0.2525, -0.06, pal.hardwareMetal);
        block(k, 0.52, 0.09, 0.5, -0.2, 0.5, -0.06, pal.doorPanel);
        block(k, 0.5, 0.44, 0.09, -0.2, 0.77, 0.16, pal.doorPanel, { rx: -0.12 });
        return;
    }
    if (kind === "galley") {
        block(k, 1.24, 0.818, 0.58, 0.32, 0.411, -1.06, pal.wallTrim);
        block(k, 0.64, 0.818, 0.46, -0.62, 0.411, -1.12, pal.plinthBase);
        block(k, 0.06, 0.818, 0.58, -0.91, 0.411, -1.06, pal.wallTrim);
        block(k, 1.96, 0.06, 0.66, 0, 0.85, -1.04, pal.stairTread);
        block(k, 1.96, 0.14, 0.04, 0, 0.95, -1.35, pal.wallExteriorAccent);
        block(k, 0.52, 0.024, 0.4, -0.46, 0.892, -1.04, pal.roofSeam);
        k.decor(() => {
            post(k, 0.018, 0.022, 0.2, 6, -0.46, 0.98, -1.24, pal.hardwareMetal);
            block(k, 0.03, 0.03, 0.14, -0.46, 1.095, -1.18, pal.hardwareMetal);
        });
        block(k, 0.58, 0.022, 0.42, 0.46, 0.891, -1.04, pal.plinthBase);
        post(k, 0.1, 0.1, 0.018, 8, 0.31, 0.911, -1.04, pal.hardwareMetal);
        post(k, 0.1, 0.1, 0.018, 8, 0.61, 0.911, -1.04, pal.hardwareMetal);
        for (const dy of [0.24, 0.56]) {
            block(k, 0.54, 0.26, 0.028, 0.08, dy, -0.754, pal.doorPanel);
            k.decor(() => block(k, 0.14, 0.024, 0.024, 0.08, dy, -0.728, pal.hardwareMetal));
        }
        block(k, 0.52, 0.66, 0.028, 0.66, 0.42, -0.754, pal.doorPanel);
        block(k, 1.76, 0.044, 0.32, 0, 1.72, -1.2, pal.stairTread);
        post(k, 0.07, 0.06, 0.15, 6, -0.52, 1.817, -1.18, pal.wallExteriorAccent);
        post(k, 0.07, 0.06, 0.15, 6, -0.32, 1.817, -1.18, pal.doorPanel);
        return;
    }
    if (kind === "dinette") {
        for (const sx of [-1, 1]) {
            const bx = sx * 0.92;
            block(k, 0.52, 0.408, 1.06, bx, 0.206, -0.82, pal.doorFrame);
            block(k, 0.4, 0.09, 1.04, bx - sx * 0.05, 0.455, -0.82, pal.doorPanel);
            block(k, 0.1, 0.48, 1.04, bx + sx * 0.21, 0.65, -0.82, pal.doorPanel);
        }
        post(k, 0.24, 0.28, 0.04, 8, 0, 0.022, -0.82, pal.hardwareMetal);
        post(k, 0.055, 0.055, 0.65, 6, 0, 0.367, -0.82, pal.hardwareMetal);
        block(k, 1.04, 0.056, 0.92, 0, 0.72, -0.82, pal.stairTread);
        post(k, 0.07, 0.09, 0.15, 6, 0, 0.823, -1.04, pal.hardwareMetal);
        return;
    }
    if (kind === "workbench") {
        for (const sx of [-0.84, 0.84]) for (const sz of [-1.28, -0.74]) block(k, 0.09, 0.81, 0.09, sx, 0.407, sz, pal.roofSeam);
        block(k, 1.58, 0.048, 0.44, 0, 0.24, -1.01, pal.plinthBase);
        block(k, 1.94, 0.076, 0.68, 0, 0.85, -1.01, pal.stairTread);
        block(k, 0.22, 0.13, 0.26, -0.68, 0.953, -0.76, pal.wallExteriorAccent);
        k.decor(() => post(k, 0.015, 0.015, 0.2, 6, -0.68, 0.953, -0.59, pal.hardwareMetal, { rz: Math.PI * 0.5 }));
        block(k, 1.82, 0.68, 0.036, 0, 1.32, -1.33, pal.plinthBase);
        block(k, 0.42, 0.08, 0.026, -0.45, 1.38, -1.298, pal.plinthTrim);
        block(k, 0.32, 0.12, 0.026, 0.38, 1.32, -1.298, pal.hardwareMetal);
        return;
    }
    block(k, 1.86, 0.298, 1.0, -0.24, 0.151, -0.86, pal.doorFrame);
    block(k, 0.08, 0.718, 1.04, -1.21, 0.361, -0.86, pal.doorFrame);
    block(k, 0.08, 0.498, 1.04, 0.73, 0.251, -0.86, pal.doorFrame);
    block(k, 0.68, 0.14, 0.92, -0.82, 0.37, -0.86, pal.wallInterior);
    block(k, 1.16, 0.154, 0.94, 0.1, 0.377, -0.86, pal.wallExteriorAccent);
    block(k, 0.34, 0.1, 0.68, -0.92, 0.49, -0.86, pal.wallTrim, { rz: -0.12 });
    block(k, 0.5, 0.568, 0.5, 1.04, 0.286, -1.08, pal.doorFrame);
    block(k, 0.54, 0.046, 0.54, 1.04, 0.593, -1.08, pal.stairTread);
    block(k, 0.4, 0.42, 0.026, 1.04, 0.3, -0.816, pal.doorPanel);
    post(k, 0.075, 0.1, 0.18, 6, 1.04, 0.706, -1.08, pal.hardwareMetal);
}

/** `buildInteriorDynamicChildGeo`: a cabinet door from its hinge, or a banded supply crate about its centre. */
function interiorChild(k: Sketch, kind: InteriorArticulatedChild["kind"], [w, h, d]: readonly [number, number, number]) {
    const { pal } = k;
    if (kind === "cabinetDoor") {
        block(k, w, h, d, w / 2, h / 2, 0, pal.doorPanel);
        k.decor(() => {
            block(k, w - 0.1, h - 0.12, 0.008, w / 2, h / 2, d / 2 + 0.004, pal.doorAccent);
            block(k, 0.024, 0.12, 0.036, w - 0.05, h * 0.55, d / 2 + 0.026, pal.hardwareMetal);
        });
        return;
    }
    const coreW = w - 0.044, coreH = h - 0.044, coreD = d - 0.044, band = 0.052, midH = Math.max(0.04, h - band * 2);
    block(k, coreW, coreH, coreD, 0, 0, 0, pal.stairTread);
    for (const sy of [-1, 1]) block(k, w, band, d, 0, sy * (h / 2 - band / 2), 0, pal.doorFrame);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) block(k, band, midH, band, sx * (w / 2 - band / 2), 0, sz * (d / 2 - band / 2), pal.roofSeam);
    k.decor(() => {
        block(k, coreW * 0.6, 0.058, 0.012, 0, 0.02, coreD / 2 + 0.006, pal.plinthTrim);
        block(k, coreW * 0.6, 0.058, 0.012, 0, 0.02, -coreD / 2 - 0.006, pal.plinthTrim);
    });
}

/** Every formula in a furniture schema with its own parameters written as their stock lengths. */
function atStock<T>(value: T, stock: ReadonlyMap<string, number>): T {
    if (typeof value === "string") {
        return value.replace(/\b[A-Za-z_]\w*\b/g, id => stock.has(id) ? `m(${stock.get(id)})` : id) as T;
    }
    if (Array.isArray(value)) return value.map(v => atStock(v, stock)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, atStock(v, stock)])) as T;
    return value;
}

/** A catalog prop's furniture schema set down at the recipe's place: its carcass joins the structure. */
function placeProp(out: PieceOut, prop: PlacedGlbProp, index: number, theme: C12SkinThemeId, metric: (p: readonly number[]) => [Q, Q, Q]) {
    const item = getGlbCatalogItem(prop.file);
    if (!item || item.skinPieceKind) throw new RangeError(`Placed prop ${prop.file} is not a catalog furniture schema`);
    if ((prop.scale ?? 1) !== 1) throw new RangeError(`Placed prop ${prop.id} is scaled; a furniture schema takes its size from its own dimensions`);
    const document = furnitureDocument(item, theme);
    const stock = new Map((document.params ?? []).map(p => [p.id, p.default]));
    const [x, y, z] = metric(prop.position);
    const pose: Pose = { at: [x, y.add(0.002 - item.minYM), z], yaw: prop.yawRad };
    for (const body of document.bodies) {
        const solids = (atStock(body.solids, stock) as KhrCadSolid[]).map(s => move(s, pose));
        if (body.id === "Structure_Static") { out.structure.push(...solids); continue; }
        const at = v3(...place(atStock(body.at!, stock) as KhrCadExpr[], pose));
        const joint = body.joint && atStock(body.joint, stock);
        out.bodies.push({
            ...(atStock(body, stock) as KhrCadBodySpec), id: `Prop_${index}_${body.id}`, at, quat: yawQuat(pose.yaw, body.quat), solids,
            ...(joint && { joint: { ...joint, parent: "Structure_Static",
                ...(joint.anchor && "worldPivot" in joint.anchor && { anchor: { worldPivot: v3(...place(joint.anchor.worldPivot, pose)),
                    worldAxis: new Vector3(...joint.anchor.worldAxis).applyAxisAngle(new Vector3(0, 1, 0), pose.yaw).toArray() as [number, number, number] } }) } }),
        });
    }
}

/** The house's parameters: every dimension its pieces use, with pins at the first slab. */
function houseParams(pieces: readonly HousePiece[]) {
    const kinds = new Set(pieces.map(p => p.kind));
    const foundation = [...kinds].some(k => k.startsWith("Foundation"));
    const raised = pieces.some(p => poseToFloat(p.pose).position[1] > 0) ||
        [...kinds].some(k => !["FoundationSquare", "FoundationTriangle", "Street", "Floor", "FloorTriangle", "FloorFrame", "FloorTriangleFrame",
            "LadderHatch", "LadderHatchTriangle"].includes(k));
    const S = Q.param("bayWidthM", SIDE_METERS), H = raised ? Q.param("storyHeightM", STORY_METERS) : q(STORY_METERS);
    const slab = pieces.find(p => p.kind === "FoundationSquare") ?? pieces[0]!;
    const [lx, ly, lz] = poseToFloat(slab.pose).position;
    const x = lx! / SIDE_METERS, y = ly! / STORY_METERS, z = lz! / SIDE_METERS;
    const cx = S.mul(x), cy = H.mul(y), cz = S.mul(z);
    const field = (id: string, label: string, stock: number, position: [Q, Q, Q], tangent: [number, number, number]): KhrCadParam => ({
        id, label, unit: "m", displayUnit: "mm", default: stock, min: Number((stock * 0.75).toPrecision(15)),
        max: Number((stock * 1.25).toPrecision(15)), step: 0.001, handle: { position: v3(...position), tangent },
    });
    const half = S.mul(0.5);
    return [
        field("bayWidthM", "Bay", SIDE_METERS, [cx.add(half), cy, cz], [x + 0.5, 0, z]),
        ...(foundation ? [field("foundationDepthM", "Foundation", 0.22, [cx, cy.sub(Q.param("foundationDepthM", 0.22)), cz.add(half)], [0, -1, 0])] : []),
        ...(kinds.has("FoundationSquare") ? [field("rimWidthM", "Rim", 0.11, [cx, cy, cz.sub(half).add(Q.param("rimWidthM", 0.11))], [0, 0, 1])] : []),
        ...(raised ? [field("storyHeightM", "Story", STORY_METERS, [cx, cy.add(H), cz], [0, 1 + y, 0])] : []),
    ];
}

/** One C12 house recipe as a khr3 CAD schema. */
export function houseDocument({ name, pieces, skinTheme = "rambler", interiorStyle = "none", props = [] }: HouseDocumentOptions): KhrCadDocument {
    if (!pieces.length) throw new RangeError("A house needs at least one C12 piece");
    const pal = C12_SKIN_THEMES[skinTheme];
    const params = houseParams(pieces);
    const has = (id: string) => params.some(p => p.id === id);
    const S = Q.param("bayWidthM", SIDE_METERS);
    const H = has("storyHeightM") ? Q.param("storyHeightM", STORY_METERS) : q(STORY_METERS);
    const metrics: Metrics = { S, H, depth: has("foundationDepthM") ? Q.param("foundationDepthM", 0.22) : q(0.22),
        rim: has("rimWidthM") ? Q.param("rimWidthM", 0.11) : q(0.11), floor: q(0.14), curb: q(0.18) };
    const metric = ([x, y, z]: readonly number[]): [Q, Q, Q] => [S.mul(x! / SIDE_METERS), H.mul(y! / STORY_METERS), S.mul(z! / SIDE_METERS)];
    const poseOf = (p: HousePiece): Pose => { const f = poseToFloat(p.pose); return { at: metric(f.position), yaw: f.yaw }; };
    const out: PieceOut = { pal, metrics, structure: [], bodies: [], surfaces: {} };

    // A wall and the leaf hung in it share one opening drawing.
    const openings = new Map<HousePiece, { opening: Opening; drawing?: OpeningDrawing }>();
    for (const wall of pieces) {
        if (!FRAMED.has(wall.kind)) continue;
        const candidates = pieces.filter(p => hosts[p.kind] === wall.kind && !openings.has(p) && sameEdgePose(wall.pose, p.pose));
        const leaf = candidates.find(p => p.pose.yaw === wall.pose.yaw) ?? candidates[0];
        const opening = openingOf(S, H, wall.opening ?? leaf?.opening ?? (leaf ? stockOpening(leaf.kind) : stockOpening(wall.kind)));
        const drawing = leaf && opening.panelMode !== "open" ? drawOpening(opening) : undefined;
        openings.set(wall, { opening, drawing });
        if (leaf) openings.set(leaf, { opening, drawing });
    }

    pieces.forEach((p, i) => {
        const pose = poseOf(p);
        if (hosts[p.kind]) {
            const paired = openings.get(p);
            const host = pieces.find(w => w.kind === hosts[p.kind] && sameEdgePose(w.pose, p.pose));
            const opening = paired?.opening ?? (p.kind.startsWith("LadderHatch") ? undefined : openingOf(S, H, host?.opening ?? p.opening ?? stockOpening(p.kind)));
            drawLeaf(out, p.kind, i, pose, opening, paired?.drawing);
            return;
        }
        const paired = openings.get(p);
        drawStatic(out, p.kind, i, pose, { opening: paired?.opening ?? (FRAMED.has(p.kind) ? openingOf(S, H, p.opening ?? stockOpening(p.kind)) : undefined),
            drawing: paired?.drawing, roofStyle: p.roofStyle ?? "flat" });
    });

    const cells = planC12Interiors(pieces, props.length ? "none" : interiorStyle, skinTheme);
    cells.forEach((cell, idx) => {
        const pose: Pose = { at: metric(cell.position), yaw: cell.yaw };
        interiorModule(new Sketch(pal, look(pal), pose, out.structure), cell.moduleKind);
        for (const child of cell.dynamicChildren) {
            const k = new Sketch(pal, look(pal));
            interiorChild(k, child.kind, child.size);
            const at = v3(...place(child.localPos, pose));
            out.bodies.push({
                id: `Interior_${idx}_${child.suffix}`, at, quat: yawQuat(cell.yaw), colliderMaterial: SURFACE, solids: k.solids,
                motion: { mass: child.mass }, extras: { role: child.kind === "cabinetDoor" ? "cabinet" : "crate" },
                ...(child.kind === "cabinetDoor" && child.revoluteLimits && { joint: {
                    parent: "Structure_Static", kind: "revolute" as const, anchor: { worldPivot: at, worldAxis: [0, 1, 0] as [number, number, number] },
                    range: child.revoluteLimits, drive: { mode: "force" as const, stiffness: 120, damping: 14, positionTarget: 0, velocityTarget: 0 },
                } }),
            });
        }
    });
    props.forEach((prop, i) => placeProp(out, prop, i, skinTheme, metric));

    const structure: KhrCadBodySpec = { id: "Structure_Static", motion: "kinematic", colliderMaterial: SURFACE, solids: out.structure,
        extras: { role: "structure", c12Recipe: serializeHouseRecipe(name, pieces, props) } };
    return { name, units: "m", params, ...(Object.keys(out.surfaces).length && { surfaces: out.surfaces }),
        bodies: [structure, ...out.bodies], extras: { c12: { skinTheme, interiorStyle } } };
}
