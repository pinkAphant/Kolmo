import { childSeed, fbm2, mulberry32, roadFromPoints, seedFrom, type Road, type V3 } from "@khr3/roads";
import { addressableBatches } from "./worldEdits.ts";
import { buildFootprint, floatToSteps, latticePose, nearestYaw, planSettlement, TIER_RULES, type SettlementTier } from "@khr3/c12";

import { WorldRecipeSchema, type SeededWorldOptions } from "./worldRecipe.ts";

export const WORLD_SECTOR_M = 288;
const HALF = WORLD_SECTOR_M / 2;
const GRADE = 9;
const FLOOR = -12;
const BIOMES = [
    { name: "grassland", color: "#729448", relief: 8 },
    { name: "uplands", color: "#486c43", relief: 38 },
    { name: "scrub", color: "#a3995d", relief: 16 },
] as const;
const NOISE = { wavelength: 260, octaves: 4, gain: 0.48, lacunarity: 2 };
const smooth = (u: number) => {
    const t = Math.max(0, Math.min(1, u));
    return t * t * (3 - 2 * t);
};

// C12 numbers lots locally. Prefix both references to each piece before instancing.
function district(id: string, road: Road, tier: SettlementTier, seed: number) {
    const plan = planSettlement(road, tier, seed, { setback: 3 });
    for (const building of plan.buildings) building.id = id + "." + building.id;
    for (const piece of plan.pieces) piece.id = id + "." + piece.id.replaceAll("/", ".");
    return { ...plan, id, center: road.at(road.length / 2).pos, batches: addressableBatches(plan.pieces) };
}

export type WorldDistrict = ReturnType<typeof district>;

export function planWorldRules(options: SeededWorldOptions) {
    const recipe = WorldRecipeSchema.parse(options);
    const seed = seedFrom(recipe.seed);
    const { islandDiameterM: diameter, channelM: channel, coastWidthM: width, coastAxis: axis, zoning } = recipe;
    const coastal = recipe.layout === "coastal";
    // Separate the new road addresses from saves made with the former shore-parallel grid.
    const key = "w1-" + childSeed(seed, "inland/" + JSON.stringify(recipe)).toString(36);
    const radius = diameter / 2;
    const ringRadius = radius * 0.72;
    const coast = radius + channel;
    const origin = coastal ? coast - 48 : 0;
    const highway = coastal ? coast + 120 : 0;
    const point = (across: number, along: number, y = GRADE): V3 =>
        axis === "x" ? [across, y, along] : [along, y, across];
    const across = (x: number, z: number) => (axis === "x" ? x : z);
    const along = (x: number, z: number) => (axis === "x" ? z : x);
    const sectorAt = (x: number, z: number) => {
        const i = Math.floor((across(x, z) - origin) / WORLD_SECTOR_M);
        return coastal ? Math.max(0, i) : i;
    };
    const laneAt = (x: number, z: number) => Math.floor((along(x,z) + HALF) / WORLD_SECTOR_M);
    const sectorStart = (index: number) => origin + index * WORLD_SECTOR_M;

    const lateralSeed = childSeed(seed, "highway-x");
    const elevationSeed = childSeed(seed, "highway-y");
    const driftNoise = { wavelength: 420, octaves: 3, gain: 0.5, lacunarity: 2 };
    const crestNoise = { ...driftNoise, wavelength: 520 };
    function offset(u: number) {
        return coastal ? 0 : 22 * Math.sin(u * 0.00145) + 9.5 * Math.cos(u * 0.0034)
            + 14 * fbm2(lateralSeed, u * 0.15, 0, driftNoise);
    }
    function grade(u: number) {
        return coastal ? GRADE : 4 + 9.5 * Math.sin(u * 0.0021) + 4.2 * Math.cos(u * 0.0053)
            + 11 * fbm2(elevationSeed, 0, u * 0.18, crestNoise);
    }
    const centerAt = (u: number) => point(u, offset(u), grade(u));
    function run(start: number, end: number) {
        const points: V3[] = [centerAt(start)];
        if (!coastal) {
            for (let u = start + 18; u < end; u += 18) points.push(centerAt(u));
        }
        points.push(centerAt(end));
        const road = roadFromPoints(points, coastal ? 5 : 4.5, 3);
        // Open splines use one-sided tangents. Give both ribbons the same frame at a join.
        if (!coastal) {
            for (const sample of [road.samples[0]!, road.samples[road.samples.length-1]!]) {
                const u = across(sample.pos[0], sample.pos[2]);
                const slope = (offset(u+18)-offset(u-18))/36;
                const norm = Math.hypot(1, slope);
                sample.tangent = point(1/norm, slope/norm, 0);
                sample.left = [sample.tangent[2], 0, -sample.tangent[0]];
            }
        }
        return road;
    }
    function roadAt(index: number, count = 1) {
        if (!Number.isSafeInteger(index) || (coastal && index < 0) || !Number.isSafeInteger(count) || count < 1)
            throw new RangeError("Invalid road sector");
        return run(coastal && index === 0 ? highway : sectorStart(index), sectorStart(index+count));
    }
    const islandSeed = childSeed(seed, "island");
    const landSeed = childSeed(seed, "mainland");
    const desert = { name: "desert", relief: 16, color: "#6e5842" } as const;
    const biomeAt = (index: number) => !coastal ? desert : BIOMES[childSeed(seed, "biome/" + Math.floor(index / 3)) % BIOMES.length]!;
    const zoneAt = (index: number) => {
        // Reserve the landing sector. A district spans three inland sectors.
        if (!coastal || index <= 0) return "wild";
        const group = Math.ceil(index / 3);
        const draw = mulberry32(childSeed(seed, "zone/" + group))();
        return zoning[Math.floor(draw * zoning.length)]!;
    };

    function islandHeight(x: number, z: number) {
        const r = Math.hypot(x, z);
        const envelope = smooth((ringRadius - 42 - r) / (radius * 0.38));
        const hills = envelope * (48 + 42 * fbm2(islandSeed, x, z, NOISE));
        // Both coasts pass through sea level at their advertised coordinates.
        const d = r - radius;
        const edge = d < 0 ? GRADE * smooth(-d / 100) : FLOOR * smooth(d / 54);
        return edge + hills;
    }

    function mainlandHeight(x: number, z: number) {
        const u = across(x, z),
            v = along(x, z);
        const d = u - coast;
        if (coastal && d <= 0) return d === 0 ? 0 : FLOOR * smooth((-2 * d) / width);
        if (coastal && d < width / 2) return GRADE * smooth((2 * d) / width);
        const progress = (u - origin) / WORLD_SECTOR_M;
        const k = Math.floor(progress);
        const a = biomeAt(k).relief, b = biomeAt(k + 1).relief;
        const relief = a + (b - a) * smooth(progress - k);
        const fromCenter = Math.abs(u - sectorStart(k) - HALF);
        const town = zoneAt(k) === "wild" ? 0 : 1 - smooth((fromCenter - 104) / 40);
        const verge = smooth((Math.abs(v - offset(u)) - 16 - 98 * town) / 88);
        const shore = coastal ? smooth((d - width / 2) / 40) : 1;
        const noise = fbm2(landSeed, x, z, NOISE);
        return grade(u) + verge * shore * relief * (coastal ? 1 + noise : noise);
    }

    function serviceStop(index: number, road: Road) {
        if (coastal || index < 0 || index % 3 !== 1) return;
        const { pos, left } = road.at(road.length/2);
        const pad = road.halfWidth + 8.5;
        const center: V3 = [pos[0] - left[0]*pad, pos[1], pos[2] - left[2]*pad];
        const pose = latticePose(Math.round(floatToSteps(center[0])), Math.round(floatToSteps(center[2])),
            nearestYaw(left[0], left[2]), Math.round(floatToSteps(center[1])));
        const id = key + ".s" + index;
        const building = buildFootprint(id + ".station", pose, 2, 1, 1);
        const pieces = building.pieces;
        for (const piece of pieces) piece.id = id + "." + piece.id.replaceAll("/", ".");
        const district: WorldDistrict = { id, center, buildings: [building], pieces, streets: [],
            seed: childSeed(seed, "stop/" + index), tier: "village", batches: addressableBatches(pieces) };
        return district;
    }

    // Short, independent frontage spans bound C12 compilation even for the tallest tiers.
    function planSector(index: number) {
        if (!Number.isSafeInteger(index)) throw new RangeError("Expected an integer sector");
        const mid = sectorStart(index) + HALF;
        const road = roadAt(index);
        const tier = zoneAt(index);
        const id = key + ".s" + index;
        if (tier === "wild") return { id, road, tier, settlement: serviceStop(index, road) ?? null };
        const rule = TIER_RULES[tier];
        const lots = Math.max(1, Math.floor(12 / (rule.rows * Math.sqrt(rule.storeys[1]))));
        const span = rule.spacing * lots;
        const frontage = run(mid - span / 2, mid + span / 2);
        return { id, road, tier, settlement: district(id, frontage, tier, childSeed(seed, "lots/" + index)) };
    }

    // Place trunks on height samples. Replaying a terrain stroke can then move their roots exactly.
    function trees(id: string, origin: V3, size: number, segments: number, index?: number) {
        const rng = mulberry32(childSeed(seed, "trees/" + id));
        const biome = index === undefined ? "grassland" : biomeAt(index).name;
        const spacing = biome === "scrub" ? 64 : biome === "uplands" ? 29 : 44;
        const count = Math.ceil((size * size) / (spacing * spacing));
        const used = new Set<number>();
        const result = [];
        for (let i = 0; i < count; i++) {
            const col = 1 + Math.floor(rng() * (segments - 1));
            const row = 1 + Math.floor(rng() * (segments - 1));
            const scale = (0.68 + rng() * 0.85) * (biome === "scrub" ? 0.55 : 1);
            const sample = col * (segments + 1) + row;
            if (used.has(sample)) continue;
            const x = origin[0] + (col / segments - 0.5) * size;
            const z = origin[2] + (row / segments - 0.5) * size;
            const u = across(x, z),
                v = along(x, z);
            if (index === undefined) {
                const r = Math.hypot(x, z);
                if (r > radius - 30 || Math.abs(r - ringRadius) < 36) continue;
            } else {
                if ((coastal && u < coast + 18) || Math.abs(v - offset(u)) < (zoneAt(index) === "wild" ? 14 : 114)) continue;
            }
            if (coastal && Math.abs(v) < 12 && u >= ringRadius && u <= highway) continue;
            used.add(sample);
            result.push({ id: id + ".tree" + sample, sample, x, z, scale });
        }
        return result;
    }

    const rules = {
        trees,
        recipe,
        key,
        seed,
        diameter,
        channel,
        coast,
        highway,
        axis,
        point,
        sectorStart,
        roadAt,
        sectorAt,
        laneAt,
        zoneAt,
        biomeAt,
        planSector,
        islandHeight,
        mainlandHeight,
    };
    if (!coastal) {
        return { ...rules, coastal: false as const, ports: [] as WorldDistrict[], ring: undefined, bridge: undefined };
    }
    const knots = Array.from({ length: 96 }, (_, i) => {
        const angle = (i * Math.PI) / 48;
        return point(ringRadius * Math.cos(angle), ringRadius * Math.sin(angle));
    });
    knots.push(knots[0]!);
    const ring = roadFromPoints(knots, 5, 3);
    const bridge = roadFromPoints([knots[0]!, point(highway, 0)], 5, 3);
    const ports = Array.from({ length: 4 }, (_, i) => {
        const s = (ring.length * (i + 0.5)) / 4;
        const points = Array.from({ length: 31 }, (_, j) => ring.at(s + (j - 15) * 8).pos);
        return district(
            key + ".p" + i,
            roadFromPoints(points, ring.halfWidth, 2),
            "village",
            childSeed(seed, "port/" + i),
        );
    });
    return { ...rules, coastal: true as const, ring, bridge, ports };
}
