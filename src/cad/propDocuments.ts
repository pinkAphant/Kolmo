// Kolmo's props as khr3 CAD schemas. Each prop is a KhrCadDocument whose solids are written in
// terms of its own parameters, so <KhrCad> redraws it from the drag pins with no builder in between.
import type { KhrCadDocument, KhrCadExpr, KhrCadParam, KhrCadSolid, KhrCadVec2Expr, KhrCadVec3Expr } from "@khr3/cad";
import type { Quat, Vec3 } from "@khr3/cad";

type E = KhrCadExpr & (number | string);
const wrap = (e: E) => typeof e === "number" ? (e < 0 ? `(${e})` : String(e)) : /^[A-Za-z_][\w]*$/.test(e) ? e : `(${e})`;
const mul = (a: E, k: number) => `${wrap(a)}*${wrap(k)}`;
const add = (...terms: E[]) => terms.map(wrap).join("+");
const sub = (a: E, b: E) => `${wrap(a)}-${wrap(b)}`;
const neg = (a: E) => typeof a === "number" ? -a : `-${wrap(a)}`;
const max = (...terms: E[]) => `max(${terms.join(",")})`;
const min = (...terms: E[]) => `min(${terms.join(",")})`;
const yaw = (rad: number): Quat | undefined => rad ? [0, Math.sin(rad / 2), 0, Math.cos(rad / 2)] : undefined;

interface Finish { color: string; roughness: number; metalness?: number }
const finish = (hex: number, roughness = 0.82, metalness = 0.02): Finish =>
    ({ color: "#" + hex.toString(16).padStart(6, "0"), roughness, metalness });

/** The pieces of one body. Every measurement is an expression of the document's parameters. */
class Solids {
    readonly list: KhrCadSolid[] = [];
    /** A box with its exact box collider. */
    box(name: string, size: [E, E, E], at: [E, E, E], look: Finish, rotY = 0) {
        const quat = yaw(rotY);
        this.list.push({ kind: "box", name, size, at, ...(quat && { quat }), ...look });
    }
    /** A closed `[radius, y]` profile revolved around +Y from `at`. */
    lathe(name: string, profile: readonly [E, E][], segments: number, at: [E, E, E], look: Finish) {
        this.list.push({ kind: "revolve", name, profile: profile.map(([r, y]) => [r, y] as KhrCadVec2Expr),
            segments, at, ...look });
    }
}

type Handle = { position: KhrCadVec3Expr; tangent: Vec3 };
function param(id: string, label: string, unit: KhrCadParam["unit"], stock: number, lo: number, hi: number,
    handle?: Handle, step?: number): KhrCadParam {
    return { id, label, unit, default: stock, min: lo, max: hi, ...(step !== undefined && { step }), ...(handle && { handle }) };
}

// ---- Profile stock: disks, collars, arches, door openings and perforated plates ----

export const profileStocks = {
    disk: { diameterM: 0.48, boreM: 0.2, heightM: 0.08, segments: 32 },
    "pipe-collar": { diameterM: 0.36, boreM: 0.2, heightM: 0.18, segments: 12 },
    arch: { diameterM: 2.4, boreM: 1.32, heightM: 0.24, segments: 6 },
    "door-opening": { widthM: 1.8, heightM: 2.6, openingWidthM: 0.96, openingHeightM: 2.1, depthM: 0.2 },
    "perforated-plate": { widthM: 1.2, heightM: 0.6, boreM: 0.2, depthM: 0.06 },
} as const;
export type ProfileProp = keyof typeof profileStocks;
const PROFILE_NAMES: Record<ProfileProp, string> = {
    disk: "Disk", "pipe-collar": "Pipe collar", arch: "Arch", "door-opening": "Door opening", "perforated-plate": "Perforated plate",
};

const profileLook = { color: "#10978c", roughness: 0.45 };
const span = (stock: number) => [Number((stock * 0.75).toPrecision(15)), Number((stock * 1.25).toPrecision(15))] as const;
const length = (id: string, label: string, stock: number, handle: Handle, lo = span(stock)[0], hi = span(stock)[1]) =>
    ({ ...param(id, label, "m", stock, lo, hi, handle, 0.001), displayUnit: "mm" as const });

function profileDocument(id: ProfileProp): KhrCadDocument {
    const stock = profileStocks[id];
    const body = (name: string, solid: KhrCadSolid) =>
        ({ id: name, motion: "dynamic" as const, density: 950, ...profileLook, solids: [{ ...solid, name: name + "Surface" }] });
    if ("diameterM" in stock) {
        const arch = id === "arch";
        const name = arch ? "Arch" : id === "disk" ? "Disk" : "Collar";
        // Arches stand up and extrude along Z. Disks and collars lie flat and extrude along Y.
        const at = (radial: E, across: E): KhrCadVec3Expr => arch ? [radial, 0, across] : [radial, across, 0];
        return {
            name: PROFILE_NAMES[id], units: "m",
            params: [
                length("diameterM", "Diameter", stock.diameterM, { position: at(mul("diameterM", 0.5), mul("heightM", 0.5)), tangent: [0.5, 0, 0] }),
                length("boreM", "Bore", stock.boreM, { position: at(mul("boreM", -0.5), mul("heightM", 0.5)), tangent: [-0.5, 0, 0] },
                    arch ? 0.6 : 0),
                length("heightM", "Thickness", stock.heightM, arch
                    ? { position: [0, mul("diameterM", 0.5), mul("heightM", 0.5)], tangent: [0, 0, 0.5] }
                    : { position: [0, mul("heightM", 0.5), mul("diameterM", 0.5)], tangent: [0, 0.5, 0] }),
                param("segments", "Segments", "count", stock.segments, 3, 120, undefined, 1),
            ],
            bodies: [body(name, { kind: "profile", depth: "heightM",
                profile: { kind: arch ? "arch" : "annulus", diameterM: "diameterM", boreM: "boreM", segments: "segments" } })],
        };
    }
    const w = mul("widthM", 0.5), h = mul("heightM", 0.5), t = mul("depthM", 0.5);
    const frame = [
        length("widthM", "Width", stock.widthM, { position: [w, 0, t], tangent: [0.5, 0, 0] }),
        length("heightM", "Height", stock.heightM, { position: [0, h, t], tangent: [0, 0.5, 0] }),
        length("depthM", "Thickness", stock.depthM, { position: [neg(w), h, t], tangent: [0, 0, 0.5] }),
    ];
    if ("openingWidthM" in stock) {
        frame[1] = { ...frame[1]!, min: 2.4 };
        return {
            name: PROFILE_NAMES[id], units: "m",
            params: [...frame,
                length("openingWidthM", "Opening width", stock.openingWidthM,
                    { position: [mul("openingWidthM", -0.5), neg(h), t], tangent: [-0.5, 0, 0] }),
                length("openingHeightM", "Opening height", stock.openingHeightM,
                    { position: [mul("openingWidthM", 0.5), sub("openingHeightM", h), t], tangent: [0, 1, 0] }, undefined, 2.32)],
            bodies: [body("DoorFrame", { kind: "profile", depth: "depthM", profile: { kind: "door",
                widthM: "widthM", heightM: "heightM", openingWidthM: "openingWidthM", openingHeightM: "openingHeightM" } })],
        };
    }
    // Two octagonal bores, centred a quarter width either side.
    const r = mul("boreM", 0.5), d = mul("boreM", 0.5 * Math.SQRT1_2);
    const bore = (x: E): KhrCadVec2Expr[] => [
        [add(x, r), 0], [add(x, d), d], [x, r], [sub(x, d), d],
        [sub(x, r), 0], [sub(x, d), neg(d)], [x, neg(r)], [add(x, d), neg(d)],
    ];
    return {
        name: PROFILE_NAMES[id], units: "m",
        params: [frame[0]!, frame[1]!,
            length("boreM", "Bore", stock.boreM, { position: [sub(mul("widthM", -0.25), r), 0, t], tangent: [-0.5, 0, 0] }),
            frame[2]!],
        bodies: [body("Plate", { kind: "profile", depth: "depthM", profile: { kind: "perforated",
            outline: [[neg(w), neg(h)], [w, neg(h)], [w, h], [neg(w), h]],
            holes: [bore(mul("widthM", -0.25)), bore(mul("widthM", 0.25))] } })],
    };
}

// ---- Garden and island props, drawn in millimetres ----

export type IslandPropId =
    | "round-tree" | "pine-tree" | "stout-palm" | "bamboo-grove" | "shrub-cluster" | "flower-bed" | "mushroom-cluster"
    | "wood-lantern" | "stone-lantern" | "planter-box" | "water-bucket" | "stepping-stones" | "garden-rock"
    | "park-bench" | "picnic-table" | "timber-fence" | "torii-gate" | "footbridge" | "storage-barrel";

interface Dim { id: string; label: string; stockMm: number; minMm: number; maxMm: number }
function dim(id: string, label: string, stockMm: number, minFrac = 0.72, maxFrac = 1.35): Dim {
    return { id, label, stockMm, minMm: Math.round((stockMm * minFrac) / 10) * 10, maxMm: Math.round((stockMm * maxFrac) / 10) * 10 };
}

const ISLAND: Record<IslandPropId, { label: string; densityKgM3: number; dims: readonly Dim[] }> = {
    "round-tree": { label: "Round tree", densityKgM3: 620, dims: [dim("heightMm", "Height", 3200), dim("canopyMm", "Canopy", 2200), dim("trunkMm", "Trunk", 420)] },
    "pine-tree": { label: "Fir tree", densityKgM3: 580, dims: [dim("heightMm", "Height", 3600), dim("canopyMm", "Canopy", 1900), dim("trunkMm", "Trunk", 360)] },
    "stout-palm": { label: "Stout palm", densityKgM3: 610, dims: [dim("heightMm", "Height", 3100), dim("canopyMm", "Fronds", 2500), dim("trunkMm", "Trunk", 440)] },
    "bamboo-grove": { label: "Bamboo grove", densityKgM3: 540, dims: [dim("heightMm", "Height", 3000), dim("widthMm", "Spread", 920), dim("culmMm", "Culm", 110)] },
    "shrub-cluster": { label: "Grass tuft", densityKgM3: 420, dims: [dim("widthMm", "Spread", 960), dim("heightMm", "Height", 680), dim("depthMm", "Depth", 880)] },
    "flower-bed": { label: "Flower bed", densityKgM3: 480, dims: [dim("widthMm", "Width", 1100), dim("heightMm", "Height", 520), dim("depthMm", "Depth", 760)] },
    "mushroom-cluster": { label: "Mushrooms", densityKgM3: 460, dims: [dim("widthMm", "Spread", 640), dim("heightMm", "Height", 460), dim("capMm", "Main cap", 340)] },
    "wood-lantern": { label: "Wood lantern", densityKgM3: 640, dims: [dim("heightMm", "Height", 1080), dim("widthMm", "Width", 420), dim("depthMm", "Depth", 420)] },
    "stone-lantern": { label: "Stone lantern", densityKgM3: 2200, dims: [dim("heightMm", "Height", 1560), dim("roofMm", "Roof", 780), dim("baseMm", "Pedestal", 620)] },
    "planter-box": { label: "Planter box", densityKgM3: 760, dims: [dim("widthMm", "Width", 920), dim("heightMm", "Height", 740), dim("depthMm", "Depth", 920)] },
    "water-bucket": { label: "Wooden tub", densityKgM3: 740, dims: [dim("diameterMm", "Diameter", 580), dim("heightMm", "Height", 460)] },
    "stepping-stones": { label: "Stepping slab", densityKgM3: 2350, dims: [dim("widthMm", "Width", 1200), dim("heightMm", "Thickness", 140), dim("depthMm", "Depth", 740)] },
    "garden-rock": { label: "Garden boulder", densityKgM3: 2400, dims: [dim("widthMm", "Width", 940), dim("heightMm", "Height", 780), dim("depthMm", "Depth", 820)] },
    "park-bench": { label: "Park bench", densityKgM3: 680, dims: [dim("widthMm", "Length", 1560), dim("heightMm", "Height", 840), dim("depthMm", "Depth", 620)] },
    "picnic-table": { label: "Garden table", densityKgM3: 700, dims: [dim("widthMm", "Length", 1680), dim("heightMm", "Height", 760), dim("depthMm", "Width", 1440)] },
    "storage-barrel": { label: "Cask barrel", densityKgM3: 720, dims: [dim("diameterMm", "Belly", 660), dim("heightMm", "Height", 880)] },
    "timber-fence": { label: "Timber fence", densityKgM3: 640, dims: [dim("widthMm", "Span", 1800), dim("heightMm", "Height", 960), dim("postMm", "Post", 130)] },
    "torii-gate": { label: "Torii gate", densityKgM3: 690, dims: [dim("widthMm", "Span", 2800), dim("heightMm", "Height", 2700), dim("columnMm", "Pillar", 240)] },
    footbridge: { label: "Wood footbridge", densityKgM3: 710, dims: [dim("widthMm", "Walkway", 1600), dim("heightMm", "Rail height", 980), dim("depthMm", "Span", 2800)] },
};
export const ISLAND_PROP_IDS = Object.keys(ISLAND) as IslandPropId[];

const bark = finish(0x6b4428, 0.88), darkWood = finish(0x5c3a22, 0.84), warmWood = finish(0xb87b46, 0.78),
    cedarRed = finish(0xc8432e, 0.66), leafRich = finish(0x4ba639, 0.78), leafBright = finish(0x6ac443, 0.75),
    pineDeep = finish(0x287d4b, 0.82), stoneWarm = finish(0x8f949e, 0.9), stoneDark = finish(0x686e78, 0.92),
    paperGlow = finish(0xfff0c2, 0.55, 0), iron = finish(0x353b42, 0.52, 0.55), soil = finish(0x4d3423, 0.95),
    water = finish(0x38a3d1, 0.25, 0.05);

/** Pin positions and tangents in millimetres of the drawing per millimetre of the parameter. */
type Pins = Record<string, Handle>;
const up = (id: string, x: E = 0, z: E = 0): Handle => ({ position: [x, id, z], tangent: [0, 1, 0] });
const across = (id: string, y: E, z: E = 0): Handle => ({ position: [mul(id, 0.5), y, z], tangent: [0.5, 0, 0] });
const deep = (id: string, y: E, x: E = 0): Handle => ({ position: [x, y, mul(id, 0.5)], tangent: [0, 0, 0.5] });

function islandSolids(id: IslandPropId, s: Solids): Pins {
    switch (id) {
        case "round-tree": {
            const H = "heightMm", C = "canopyMm", T = "trunkMm";
            const trunkTop = mul(H, 0.48);
            s.lathe("Trunk", [[0, 0], [mul(T, 0.68), 0], [mul(T, 0.48), mul(trunkTop, 0.28)], [mul(T, 0.36), trunkTop], [0, trunkTop]], 12, [0, 0, 0], bark);
            const cBase = mul(H, 0.38), cH = sub(H, cBase), rC = mul(C, 0.5);
            s.lathe("CanopyMain", [[0, 0], [mul(rC, 0.68), mul(cH, 0.12)], [rC, mul(cH, 0.44)], [mul(rC, 0.88), mul(cH, 0.76)],
                [mul(rC, 0.46), mul(cH, 0.94)], [0, cH]], 14, [0, cBase, 0], leafRich);
            s.lathe("CanopyCrown", [[0, 0], [mul(rC, 0.62), mul(cH, 0.16)], [mul(rC, 0.72), mul(cH, 0.36)], [0, mul(cH, 0.52)]], 12,
                [0, add(cBase, mul(cH, 0.48)), 0], leafBright);
            return { heightMm: up(H), canopyMm: across(C, 1500), trunkMm: deep(T, 500) };
        }
        case "pine-tree": {
            const H = "heightMm", C = "canopyMm", T = "trunkMm";
            const trunkH = mul(H, 0.32);
            s.lathe("Trunk", [[0, 0], [mul(T, 0.58), 0], [mul(T, 0.38), trunkH], [0, trunkH]], 12, [0, 0, 0], bark);
            ([[0.2, 0.58, 1.0], [0.44, 0.8, 0.76], [0.66, 1.0, 0.5]] as const).forEach(([y0, y1, wFrac], i) => {
                const th = mul(H, y1 - y0), tr = mul(C, 0.5 * wFrac);
                s.lathe(`Tier_${i + 1}`, [[0, 0], [tr, mul(th, 0.08)], [mul(tr, 0.55), mul(th, 0.58)], [0, th]], 12,
                    [0, mul(H, y0), 0], i === 2 ? leafRich : pineDeep);
            });
            return { heightMm: up(H), canopyMm: across(C, 1000), trunkMm: deep(T, 400) };
        }
        case "stout-palm": {
            const H = "heightMm", C = "canopyMm", T = "trunkMm";
            const crownY = mul(H, 0.76);
            s.lathe("PalmTrunk", [[0, 0], [mul(T, 0.62), 0], [mul(T, 0.48), mul(crownY, 0.25)], [mul(T, 0.38), mul(crownY, 0.65)],
                [mul(T, 0.44), crownY], [0, crownY]], 12, [0, 0, 0], bark);
            const frondLen = mul(C, 0.46), frondW = mul(C, 0.16), frondT = max(60, mul(H, 0.04)), reach = mul(frondLen, 0.46);
            for (let i = 0; i < 6; i++) {
                const a = (i * Math.PI) / 3;
                s.box(`Frond_${i + 1}`, [frondLen, frondT, frondW],
                    [mul(reach, Math.cos(a)), add(crownY, mul(frondT, 0.6)), mul(reach, -Math.sin(a))], i % 2 === 0 ? leafBright : leafRich, a);
            }
            s.lathe("PalmCrown", [[0, 0], [mul(T, 0.56), mul(sub(H, crownY), 0.4)], [0, sub(H, crownY)]], 10, [0, crownY, 0], leafBright);
            return { heightMm: up(H), canopyMm: across(C, 2200), trunkMm: deep(T, 1000) };
        }
        case "bamboo-grove": {
            const H = "heightMm", W = "widthMm", C = "culmMm";
            const culm = finish(0x6ea83b, 0.64);
            s.box("RootMound", [W, 70, W], [0, 35, 0], soil);
            ([[0, 0, 1.0], [-0.28, -0.2, 0.88], [0.27, -0.18, 0.94], [-0.18, 0.26, 0.82], [0.24, 0.22, 0.76]] as const)
                .forEach(([ox, oz, hFrac], i) => {
                    const ch = mul(H, hFrac), r = mul(C, 0.5), cx = mul(W, ox), cz = mul(W, oz);
                    s.lathe(`Culm_${i + 1}`, [[0, 0], [r, 0], [mul(r, 0.86), sub(ch, 50)], [0, sub(ch, 50)]], 12, [cx, 50, cz], culm);
                    s.box(`LeafTuft_${i + 1}`, [mul(C, 2.8), 90, mul(C, 1.8)], [cx, sub(ch, 60), cz], leafBright, i * 0.6);
                });
            return { heightMm: up(H), widthMm: across(W, 35), culmMm: deep(C, 1200) };
        }
        case "shrub-cluster": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const rMain = mul(min(W, D), 0.42);
            s.lathe("ShrubCore", [[0, 0], [mul(rMain, 0.85), 0], [rMain, mul(H, 0.46)], [mul(rMain, 0.68), mul(H, 0.86)], [0, H]], 12, [0, 0, 0], leafRich);
            s.box("ShrubLobeL", [mul(W, 0.46), mul(H, 0.66), mul(D, 0.52)], [mul(W, -0.22), mul(H, 0.33), 0], leafBright, 0.3);
            s.box("ShrubLobeR", [mul(W, 0.44), mul(H, 0.62), mul(D, 0.48)], [mul(W, 0.22), mul(H, 0.31), mul(D, 0.08)], leafBright, -0.35);
            return { widthMm: across(W, 250), heightMm: up(H), depthMm: deep(D, 250) };
        }
        case "flower-bed": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const bedH = max(110, mul(H, 0.28));
            s.box("SoilBed", [W, bedH, D], [0, mul(bedH, 0.5), 0], soil);
            s.box("FoliageMat", [mul(W, 0.9), mul(H, 0.36), mul(D, 0.86)], [0, add(bedH, mul(H, 0.14)), 0], leafRich);
            const bloomH = max(100, sub(H, bedH));
            ([[-0.28, -0.18, 0xff6b8b], [0, 0.16, 0xffd24c], [0.28, -0.14, 0x8b7bff], [-0.14, 0.2, 0xffffff], [0.18, 0.2, 0xff8552]] as const)
                .forEach(([bx, bz, hex], i) => s.lathe(`Bloom_${i + 1}`, [[0, 0], [34, 0], [34, mul(bloomH, 0.55)], [88, mul(bloomH, 0.72)],
                    [72, bloomH], [0, bloomH]], 10, [mul(W, bx), sub(bedH, 10), mul(D, bz)], finish(hex, 0.65)));
            return { widthMm: across(W, 80), heightMm: up(H), depthMm: deep(D, 80) };
        }
        case "mushroom-cluster": {
            const W = "widthMm", H = "heightMm", C = "capMm";
            const stem = finish(0xf5ecd8, 0.8), cap = finish(0xd94132, 0.68);
            s.box("MossPad", [W, 44, W], [0, 22, 0], leafRich);
            ([[0, 0, H, C], [mul(W, -0.24), mul(W, 0.16), mul(H, 0.64), mul(C, 0.66)], [mul(W, 0.23), mul(W, -0.14), mul(H, 0.54), mul(C, 0.56)]] as const)
                .forEach(([mx, mz, mh, mc], i) => {
                    const stemH = mul(mh, 0.62), stemR = max(24, mul(mc, 0.22)), capH = sub(mh, stemH);
                    s.lathe(`Stem_${i + 1}`, [[0, 0], [mul(stemR, 1.2), 0], [stemR, stemH], [0, stemH]], 12, [mx, 30, mz], stem);
                    s.lathe(`Cap_${i + 1}`, [[0, 0], [mul(mc, 0.5), 0], [mul(mc, 0.44), mul(capH, 0.58)], [0, capH]], 12,
                        [mx, add(18, stemH), mz], cap);
                });
            return { widthMm: across(W, 22), heightMm: up(H), capMm: deep(C, 280) };
        }
        case "wood-lantern": {
            const H = "heightMm", W = "widthMm", D = "depthMm";
            const baseH = mul(H, 0.12), roofH = mul(H, 0.16), bodyH = sub(H, add(baseH, roofH)), mid = add(baseH, mul(bodyH, 0.5));
            s.box("BasePlinth", [W, baseH, D], [0, mul(baseH, 0.5), 0], darkWood);
            s.box("PaperCore", [mul(W, 0.74), add(bodyH, 16), mul(D, 0.74)], [0, mid, 0], paperGlow);
            const postW = max(28, mul(W, 0.1));
            for (const sx of [-1, 1]) for (const sz of [-1, 1])
                s.box(`CornerPost_${sx > 0 ? "R" : "L"}${sz > 0 ? "F" : "B"}`, [postW, add(bodyH, 16), postW],
                    [mul(W, 0.4 * sx), mid, mul(D, 0.4 * sz)], darkWood);
            s.box("RoofCap", [mul(W, 1.12), roofH, mul(D, 1.12)], [0, sub(H, mul(roofH, 0.5)), 0], darkWood);
            return { heightMm: up(H), widthMm: across(W, 500), depthMm: deep(D, 500) };
        }
        case "stone-lantern": {
            const H = "heightMm", R = "roofMm", B = "baseMm";
            const pedH = mul(H, 0.14), colH = mul(H, 0.36), lampH = mul(H, 0.22), lampY = add(pedH, colH);
            const roofH = sub(H, add(pedH, colH, lampH));
            s.lathe("Pedestal", [[0, 0], [mul(B, 0.5), 0], [mul(B, 0.42), pedH], [0, pedH]], 12, [0, 0, 0], stoneDark);
            s.lathe("Column", [[0, 0], [mul(B, 0.22), 0], [mul(B, 0.19), add(colH, 16)], [0, add(colH, 16)]], 12, [0, sub(pedH, 8), 0], stoneWarm);
            s.box("FireboxPlatform", [mul(R, 0.68), 64, mul(R, 0.68)], [0, add(lampY, 24), 0], stoneDark);
            s.box("FireboxGlow", [mul(R, 0.46), lampH, mul(R, 0.46)], [0, add(lampY, mul(lampH, 0.5), 20), 0], paperGlow);
            s.lathe("PagodaRoof", [[0, 0], [mul(R, 0.5), 0], [mul(R, 0.26), mul(roofH, 0.68)], [mul(R, 0.12), roofH], [0, roofH]], 12,
                [0, add(lampY, lampH), 0], stoneDark);
            return { heightMm: up(H), roofMm: across(R, 1100), baseMm: deep(B, 100) };
        }
        case "planter-box": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const tubH = mul(H, 0.54), bushH = add(sub(H, tubH), 30), bush = min(W, D);
            s.box("PlanterTub", [W, tubH, D], [0, mul(tubH, 0.5), 0], stoneWarm);
            s.box("PlanterRim", [mul(W, 1.06), 64, mul(D, 1.06)], [0, sub(tubH, 24), 0], stoneDark);
            s.box("PlanterSoil", [mul(W, 0.86), 50, mul(D, 0.86)], [0, sub(tubH, 12), 0], soil);
            s.lathe("TopiaryBall", [[0, 0], [mul(bush, 0.34), mul(bushH, 0.35)], [mul(bush, 0.38), mul(bushH, 0.62)], [0, bushH]], 12,
                [0, sub(tubH, 20), 0], leafRich);
            return { widthMm: across(W, 200), heightMm: up(H), depthMm: deep(D, 200) };
        }
        case "water-bucket": {
            const D = "diameterMm", H = "heightMm";
            const rTop = mul(D, 0.5), rBot = mul(D, 0.43);
            s.lathe("WoodenTub", [[0, 0], [rBot, 0], [rTop, H], [sub(rTop, 36), H], [sub(rTop, 36), sub(H, 70)], [0, sub(H, 70)]], 14, [0, 0, 0], warmWood);
            s.lathe("HoopBand", [[0, 0], [add(rTop, 8), 0], [add(rTop, 8), 36], [0, 36]], 14, [0, mul(H, 0.62), 0], iron);
            s.lathe("WaterSurface", [[0, 0], [sub(rTop, 38), 0], [sub(rTop, 38), 28], [0, 28]], 14, [0, sub(H, 82), 0], water);
            return { diameterMm: across(D, 230), heightMm: up(H) };
        }
        case "stepping-stones": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            s.box("MainSlab", [mul(W, 0.62), H, mul(D, 0.78)], [mul(W, -0.14), mul(H, 0.5), 0], stoneWarm);
            s.box("SideSlab", [mul(W, 0.44), mul(H, 0.86), mul(D, 0.64)], [mul(W, 0.26), mul(H, 0.43), mul(D, 0.1)], stoneDark, 0.22);
            return { widthMm: across(W, 70), heightMm: up(H), depthMm: deep(D, 70) };
        }
        case "garden-rock": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const r = mul(min(W, D), 0.48);
            s.lathe("BoulderMain", [[0, 0], [mul(r, 0.92), 0], [r, mul(H, 0.34)], [mul(r, 0.74), mul(H, 0.76)], [mul(r, 0.3), H], [0, H]], 7,
                [0, 0, 0], stoneWarm);
            s.box("BoulderShoulder", [mul(W, 0.52), mul(H, 0.52), mul(D, 0.5)], [mul(W, 0.2), mul(H, 0.26), mul(D, 0.12)], stoneDark, 0.4);
            return { widthMm: across(W, 250), heightMm: up(H), depthMm: deep(D, 250) };
        }
        case "park-bench": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const seatY = mul(H, 0.52), legW = 74;
            for (const sx of [-1, 1]) {
                const lx = mul(W, 0.4 * sx), side = sx > 0 ? "R" : "L";
                s.box(`LegFront_${side}`, [legW, seatY, legW], [lx, mul(seatY, 0.5), mul(D, 0.34)], darkWood);
                s.box(`LegRear_${side}`, [legW, H, legW], [lx, mul(H, 0.5), mul(D, -0.36)], darkWood);
                s.box(`ArmRest_${side}`, [legW + 16, 48, mul(D, 0.82)], [lx, add(seatY, 160), -10], warmWood);
                s.box(`ArmPost_${side}`, [legW, 170, legW], [lx, add(seatY, 80), mul(D, 0.34)], darkWood);
            }
            s.box("SeatPlankFront", [W, 48, mul(D, 0.38)], [0, add(seatY, 12), mul(D, 0.18)], warmWood);
            s.box("SeatPlankRear", [W, 48, mul(D, 0.38)], [0, add(seatY, 12), mul(D, -0.16)], warmWood);
            s.box("BackSlatTop", [W, mul(H, 0.2), 44], [0, mul(H, 0.88), mul(D, -0.36)], warmWood);
            s.box("BackSlatMid", [W, mul(H, 0.16), 44], [0, add(seatY, mul(sub(H, seatY), 0.45)), mul(D, -0.36)], warmWood);
            return { widthMm: across(W, 440), heightMm: up(H, 0, -220), depthMm: deep(D, 440) };
        }
        case "picnic-table": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const topT = 56, benchY = mul(H, 0.56), trestleH = sub(H, topT - 16);
            s.box("TableTop", [W, topT, mul(D, 0.54)], [0, sub(H, topT / 2), 0], warmWood);
            for (const sx of [-1, 1]) {
                const lx = mul(W, 0.34 * sx), side = sx > 0 ? "R" : "L";
                s.box(`Trestle_${side}`, [84, trestleH, mul(D, 0.44)], [lx, mul(trestleH, 0.5), 0], darkWood);
                s.box(`SeatBeam_${side}`, [88, 64, D], [lx, sub(benchY, 24), 0], darkWood);
            }
            for (const sz of [-1, 1])
                s.box(`BenchPlank_${sz > 0 ? "F" : "B"}`, [W, 48, mul(D, 0.18)], [0, add(benchY, 18), mul(D, 0.41 * sz)], warmWood);
            return { widthMm: across(W, 720), heightMm: up(H), depthMm: deep(D, 420) };
        }
        case "storage-barrel": {
            const D = "diameterMm", H = "heightMm";
            const rBelly = mul(D, 0.5), rEnd = mul(D, 0.41);
            s.lathe("BarrelStaves", [[0, 0], [rEnd, 0], [rBelly, mul(H, 0.35)], [rBelly, mul(H, 0.65)], [rEnd, H], [0, H]], 14, [0, 0, 0], warmWood);
            const bandR = add(mul(D, 0.41 + 0.09 * 0.55), 6);
            for (const frac of [0.18, 0.82])
                s.lathe(`IronHoop_${Math.round(frac * 100)}`, [[0, 0], [bandR, 0], [bandR, 38], [0, 38]], 14, [0, mul(H, frac), 0], iron);
            return { diameterMm: across(D, 440), heightMm: up(H) };
        }
        case "timber-fence": {
            const W = "widthMm", H = "heightMm", P = "postMm";
            for (const sx of [-1, 0, 1]) s.box(`FencePost_${sx + 1}`, [P, H, P], [mul(sub(W, P), 0.5 * sx), mul(H, 0.5), 0], darkWood);
            const railD = max(46, mul(P, 0.45));
            s.box("RailTop", [W, 76, railD], [0, mul(H, 0.76), 0], warmWood);
            s.box("RailBottom", [W, 76, railD], [0, mul(H, 0.36), 0], warmWood);
            return { widthMm: across(W, 520), heightMm: up(H), postMm: deep(P, 480) };
        }
        case "torii-gate": {
            const W = "widthMm", H = "heightMm", C = "columnMm";
            const colX = mul(W, 0.34), lintelH = mul(C, 0.85);
            for (const sx of [-1, 1]) {
                const x = sx > 0 ? colX : neg(colX), side = sx > 0 ? "R" : "L";
                s.box(`BaseShoe_${side}`, [mul(C, 1.45), 140, mul(C, 1.45)], [x, 70, 0], stoneDark);
                s.lathe(`Pillar_${side}`, [[0, 0], [mul(C, 0.5), 0], [mul(C, 0.45), add(sub(H, lintelH), 20)], [0, add(sub(H, lintelH), 20)]], 12,
                    [x, 120, 0], cedarRed);
            }
            s.box("NukiTieBeam", [mul(W, 0.86), mul(C, 0.62), mul(C, 0.7)], [0, mul(H, 0.78), 0], cedarRed);
            s.box("KasagiTopBeam", [W, lintelH, mul(C, 1.25)], [0, sub(H, mul(lintelH, 0.5)), 0], darkWood);
            s.box("ShimakiSubBeam", [mul(W, 0.94), mul(lintelH, 0.65), C], [0, sub(H, mul(lintelH, 1.28)), 0], cedarRed);
            s.box("GakuTablet", [mul(C, 1.1), mul(H, 0.14), mul(C, 0.75)], [0, mul(H, 0.85), 0], darkWood);
            return { widthMm: across(W, 2550), heightMm: up(H), columnMm: deep(C, 1200, 950) };
        }
        case "footbridge": {
            const W = "widthMm", H = "heightMm", D = "depthMm";
            const deckH = 140, postW = 96, railH = sub(H, deckH);
            s.box("BridgeDeck", [W, deckH, D], [0, deckH / 2, 0], warmWood);
            for (const sx of [-1, 1]) {
                const rx = mul(sub(W, postW), 0.5 * sx), side = sx > 0 ? "R" : "L";
                for (const sz of [-1, 0, 1])
                    s.box(`BridgePost_${side}_${sz + 1}`, [postW, add(railH, 24), postW],
                        [rx, add(deckH - 12, mul(railH, 0.5)), mul(sub(D, postW * 2), 0.5 * sz)], darkWood);
                s.box(`Handrail_${side}`, [postW + 16, 68, D], [rx, sub(H, 34), 0], warmWood);
                s.box(`Midrail_${side}`, [64, 56, sub(D, postW)], [rx, add(deckH, mul(railH, 0.48)), 0], darkWood);
            }
            return { widthMm: across(W, 70), heightMm: up(H, 800), depthMm: deep(D, 70) };
        }
    }
}

function islandDocument(id: IslandPropId): KhrCadDocument {
    const spec = ISLAND[id];
    const solids = new Solids();
    const pins = islandSolids(id, solids);
    return {
        name: spec.label, units: "mm",
        params: spec.dims.map(d => param(d.id, d.label, "mm", d.stockMm, d.minMm, d.maxMm, pins[d.id], 1)),
        bodies: [{
            id: id.split("-").map(w => w[0]!.toUpperCase() + w.slice(1)).join(""),
            motion: "dynamic", density: spec.densityKgM3, solids: solids.list,
        }],
    };
}

/** Every prop, keyed by its catalog id. A document's name is the prop's display name. */
export const PROP_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.fromEntries([
    ...(Object.keys(profileStocks) as ProfileProp[]).map(id => [id, profileDocument(id)] as const),
    ...ISLAND_PROP_IDS.map(id => [id, islandDocument(id)] as const),
]);
