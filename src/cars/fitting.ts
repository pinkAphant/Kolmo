import type { Vector3Tuple } from "three";
import { qMm } from "@khr3/cad/mesh";
import { RANGES, type CarNumericKey } from "./recipeRanges.ts";
import { crownSection, createHullSkinEvaluator, type IndexedHull } from "./garage/indexedHull.ts";
import { STATION_GAUGE, type CarRecipe } from "./garage/vehicleBlueprint.ts";

export const FIT_VIEWS = ["3D", "Side", "Front", "Top", "Rear", "Sculpt"] as const;
export type FitProjection = typeof FIT_VIEWS[number];
export type FitView = Exclude<FitProjection, "3D" | "Sculpt">;
type Edits = Partial<Record<CarNumericKey | "pillarFromCowlMm" | "frontAxleZ" | "rearAxleZ" | "crownSlope" | "waistBowM" | "roofCrownM" | "hoodCrownM", number>>;

export interface FitPoint {
    id: string;
    label: string;
    guide?: Vector3Tuple[];
    position: Vector3Tuple;
    /** Return one atomic recipe patch from total model-space motion since pointer down. */
    move: (delta: Vector3Tuple) => Edits;
}

const angle = (rise: number, run: number) => Math.atan2(rise, run) * 180 / Math.PI;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const bounded = (key: CarNumericKey, v: number) => clamp(v, ...RANGES[key]);

/** Invert the measured grid before meshing. No vertex indices survive a station resample. */
export function carFitPoints(hull: IndexedHull, recipe: CarRecipe, view: FitProjection): FitPoint[] {
    // 3D view exposes every car piece/station handle at once without forcing ortho switches.
    if (view === "3D") {
        const seen = new Set<string>();
        const merged: FitPoint[] = [];
        const face = carFitPoints(hull, recipe, "Front");
        const edge = face.find(h => h.id === "roofWidth")!;
        const add = (list: FitPoint[]) => {
            for (const h of list) {
                if (seen.has(h.id)) continue;
                seen.add(h.id);
                merged.push(h);
            }
        };
        add(carFitPoints(hull, recipe, "Side").map(h =>
            h.id === "roofFront" || h.id === "roofRear" ? {
                ...h, move: (d: Vector3Tuple) => ({ ...edge.move(d), ...h.move(d) }),
            } : h));
        add(carFitPoints(hull, recipe, "Top"));
        add(face);
        add(carFitPoints(hull, recipe, "Rear"));
        return merged;
    }
    // The spatial roof corners move the side profile and the transverse section together.
    if (view === "Sculpt") {
        const face = carFitPoints(hull, recipe, "Front");
        const edge = face.find(h => h.id === "roofWidth")!;
        return [...face.filter(h => h.guide), ...carFitPoints(hull, recipe, "Side").map(h =>
            h.id === "roofFront" || h.id === "roofRear" ? {
                ...h, move: (d: Vector3Tuple) => ({ ...edge.move(d), ...h.move(d) }),
            } : h)];
    }
    const { frame: f, planes: p, spec: s } = hull;
    const points: FitPoint[] = [];
    function pin(id: string, label: string, position: Vector3Tuple, move: FitPoint["move"]) {
        points.push({ id, label, position, move: delta => {
            const changes = move(delta);
            for (const key of Object.keys(changes) as (keyof Edits)[]) {
                if (/M$|[YZ]$|^tire(Radius|Width)$/.test(key))
                    {
                    const factor = key === "widthM" ? track : /LenM$|^lengthM$|AxleZ$/.test(key) ? scale : 1;
                    changes[key] = qMm(changes[key]!*factor)/factor;
                }
            }
            return changes;
        }});
    }
    const scale = recipe.wheelbaseScale ?? 1;
    const track = recipe.trackScale ?? 1;
    const half = s.widthM / 2;
    const origin = f.contactY + (recipe.rideHeightM ?? 0);
    const minGlass = STATION_GAUGE.greenhouseMinHeightU * s.panelThicknessM;
    const roof = (dy: number) => bounded("roofY", qMm(Math.max(f.beltY + minGlass, f.roofY + dy) - origin));
    const belt = (dy: number) => bounded("beltlineY", qMm(Math.min(f.roofY - minGlass, f.beltY + dy) - origin));
    const width = (dx: number) => bounded("widthM", qMm((s.widthM + 2 * dx) / track));
    const axles = { frontAxleZ: s.frontAxleZ / scale, rearAxleZ: s.rearAxleZ / scale };

    // Transfer length across an internal station. Hold total length and the opposite station.
    const hood = s.hoodLenM / scale, cab = s.cabLenM / scale, rear = s.bedLenM / scale;
    function shift(which: "hoodLenM" | "rearLenM", dz: number): Edits {
        if (!dz) return {};
        const old = which === "hoodLenM" ? hood : rear;
        const sum = old + cab;
        const [lo, hi] = RANGES[which];
        const part = clamp(old + (which === "hoodLenM" ? -dz : dz) / scale,
            Math.max(lo, sum - RANGES.cabLenM[1]), Math.min(hi, sum - RANGES.cabLenM[0]));
        return { hoodLenM: hood, rearLenM: rear, [which]: part, cabLenM: sum - part };
    }
    if (view === "Side" || view === "Top") {
        pin("cowl", "Cowl", [half, f.beltY, p.zCowl], ([, y, z]) => ({
            ...shift("hoodLenM", z), ...(y && { beltlineY: belt(y) }),
        }));
        pin("cabBack", "Cab end", [half, f.beltY, p.zCabBack], ([, , z]) => shift("rearLenM", z));
        if (s.bodyKind === "sedan") {
            pin("pillar", "Pillar", [half, f.beltY, p.zDoorRear], ([, , z]) => ({
                pillarFromCowlMm: Math.round(1000 * clamp(p.zCowl - p.zDoorRear - z, .34*s.cabLenM, .56*s.cabLenM)),
            }));
        }
    }
    if (view === "Side") {
        // Both ends solve the same roof height. Only the dragged end changes its glass angle.
        pin("roofFront", "Windshield", [f.xRoofOut, f.roofY, f.zRoofFront], ([, y, z]) => ({
            roofY: roof(y),
            windshieldDeg: bounded("windshieldDeg", angle(roof(y) + origin - f.beltY, p.zCowl - f.zRoofFront - z)),
        }));
        pin("roofRear", "Backlight", [f.xRoofOut, f.roofY, f.zRoofRear], ([, y, z]) => ({
            roofY: roof(y),
            backlightDeg: bounded("backlightDeg", angle(roof(y) + origin - f.beltY, f.zRoofRear + z - p.zCabBack)),
        }));
        pin("nose", "Nose", [0, f.yNoseBelt, p.zFront], ([, y, z]) => {
            // The body is centered. Extend both ends equally, retaining the cab and hub stations.
            const d = clamp(z / scale, Math.max((RANGES.lengthM[0] - hood - cab - rear) / 2,
                RANGES.hoodLenM[0] - hood, RANGES.rearLenM[0] - rear),
                Math.min((RANGES.lengthM[1] - hood - cab - rear) / 2, RANGES.hoodLenM[1] - hood, RANGES.rearLenM[1] - rear));
            return {
                ...(z && { ...axles, lengthM: hood + cab + rear + 2*d, hoodLenM: hood + d, cabLenM: cab, rearLenM: rear + d }),
                ...(y && { hoodSlopeDeg: bounded("hoodSlopeDeg", angle(f.beltY - f.yNoseBelt - y, (hood + d) * scale)) }),
            };
        });
        pin("deck", "Deck", [0, f.yRearBelt, f.zRearTop], ([, y, z]) => ({
            ...(y && { trunkSlopeDeg: bounded("trunkSlopeDeg", angle(f.beltY - f.yRearBelt - y, p.zCabBack - p.zRear)) }),
            ...(z && { tailRakeDeg: bounded("tailRakeDeg", angle(f.zRearTop + z - p.zRear, f.yRearBelt + y - f.ySill)) }),
        }));
        // Keep both arch envelopes on the body and leave room between tires.
        // Cab boundaries can cross an arch, particularly on vans.
        const radius = hull.arches[0]?.r ?? f.wheelRadius;
        const gap = 2 * radius + s.panelThicknessM;
        pin("frontHub", "Front hub", [half, f.hubY, s.frontAxleZ], ([, , z]) => ({ frontAxleZ: clamp(s.frontAxleZ + z, s.rearAxleZ + gap, p.zFront - radius) / scale }));
        pin("rearHub", "Rear hub", [half, f.hubY, s.rearAxleZ], ([, , z]) => ({ rearAxleZ: clamp(s.rearAxleZ + z, p.zRear + radius, s.frontAxleZ - gap) / scale }));
        pin("tire", "Tire", [half, f.contactY, s.frontAxleZ], ([, y]) => ({ tireRadius: bounded("tireRadius", qMm(f.wheelRadius - y / 2)) }));
        pin("sill", "Sill", [half - s.rockerTuckM, f.ySill, 0], ([, y]) => ({ chassisBottomY: bounded("chassisBottomY", qMm(f.floorY + y - origin)) }));
    } else if (view === "Top") {
        const skin = createHullSkinEvaluator(s, hull.shape, f, p, hull.arches);
        const mid = (p.zCowl + p.zCabBack) / 2;
        const plan = (z: number): Vector3Tuple => [-skin.xBeltAt(z), skin.beltAt(z), z];
        points.push({
            id: "waistBowM", label: "Side bow", position: plan(mid),
            guide: Array.from({length: 97}, (_, i) => plan(p.zRear + (p.zFront - p.zRear) * i / 96)),
            move: ([dx]) => ({waistBowM: clamp(qMm(hull.shape.waistBowM - dx), 0, .08)}),
        });
        pin("width", "Width", [-half, f.beltY, p.zCowl], ([x]) => ({ widthM: width(-x) }));
        pin("nosePlan", "Nose taper", [half * (1 - s.noseTaperRatio), f.yNoseBelt, p.zFront], ([x]) =>
            ({ noseTaperRatio: bounded("noseTaperRatio", s.noseTaperRatio - x / half) }));
        pin("tailPlan", "Tail taper", [half * (1 - s.tailTaperRatio), f.yRearBelt, p.zRear], ([x]) =>
            ({ tailTaperRatio: bounded("tailTaperRatio", s.tailTaperRatio - x / half) }));
    } else {
        const z = view === "Front" ? p.zCowl : p.zCabBack;
        pin("width", "Width", [half, f.beltY, z], ([x, y]) => ({ widthM: width(x), beltlineY: belt(y) }));
        pin("roofWidth", "Roof edge", [f.xRoofOut, f.roofY, z], ([x, y]) => ({
            roofY: roof(y), tumblehomeDeg: bounded("tumblehomeDeg", angle(half - f.xRoofOut - x, roof(y) + origin - f.beltY)),
        }));
        pin("rocker", "Rocker", [half - s.rockerTuckM, f.ySill, z], ([x, y]) => ({
            rockerTuckM: bounded("rockerTuckM", s.rockerTuckM - x), chassisBottomY: bounded("chassisBottomY", qMm(f.floorY + y - origin)),
        }));
        pin("tread", "Tire width", [s.trackM === undefined ? -(half - f.wheelWidth * 0.92) : (f.wheelWidth - s.trackM) / 2, f.hubY, z], ([x]) =>
            ({ tireWidth: bounded("tireWidth", qMm(f.wheelWidth + x / (s.trackM === undefined ? 0.92 : 0.5))) }));
    }
    if (view === "Front" || view === "Rear") {
        const roofSection = view === "Front";
        const z = roofSection ? (f.zRoofFront + f.zRoofRear) / 2 : (p.zFront + p.zCowl) / 2;
        const skin = createHullSkinEvaluator(s, hull.shape, f, p, hull.arches);
        const { width: w, height, edge, at, shoulder } = crownSection(skin, hull.shape, z);
        const arc = shoulder.getPoints(8).slice(0, -1);
        const slope = hull.shape.crownSlope;
        const key = roofSection ? "roofCrownM" : "hoodCrownM";
        const tip: Vector3Tuple = [-w, edge, z];
        points.push({
            id: key, label: roofSection ? "Roof crown" : "Hood crown", position: tip,
            guide: [
                ...arc.map(({x,y}): Vector3Tuple => [-x,y,z]),
                ...Array.from({length:49}, (_, i): Vector3Tuple => {
                    const x = w * (i / 24 - 1);
                    return [x, at(Math.abs(x)), z];
                }),
                ...arc.reverse().map(({x,y}): Vector3Tuple => [x,y,z]),
            ],
            move: ([,dy]) => ({ [key]: clamp(qMm(height - dy), 0, .08) }),
        });
        // Extend the tangent one section width for a usable lever at car scale.
        const lever: Vector3Tuple = [0, edge + slope * height, z];
        if (height > 0) points.push({
            id: "crownSlope", label: "Crown tangent", position: lever, guide: [tip, lever],
            move: ([,dy]) => ({ crownSlope: clamp(slope + dy / height, 0, 3) }),
        });
    }
    return points;
}
