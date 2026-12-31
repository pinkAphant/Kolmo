import { islandSeed } from "../../src/net/workshop.ts";
import { height, makeTerrain, sampleRapierHeightfield, type Heightfield } from "@khr3/world";
import { roadFromPoints } from "@khr3/roads";

import { BRIDGE_START, BRIDGE_X, DECK_Y } from "../../src/net/route.ts";
import { HALF_ROAD as ROAD_HALF_WIDTH, smooth, wildHeight } from "./wildy.ts";
/** Every grid vertex whose cell can touch the carriageway: half width plus one cell diagonal. */
const ROADBED = ROAD_HALF_WIDTH + 4 * Math.SQRT2;
const SHOULDER = 10;
const ROADBED_DROP = 0.06;

export function roadX(z: number): number {
    const t = smooth((z - 68) / 24);
    return Math.sin(z * 0.015) * 8 * (1 - t) + BRIDGE_X * t;
}

/** Cuts and fills the hills along the road, so the grid under the carriageway follows its grade. */
function gradeForRoad(field: Heightfield, profile: (z: number) => number): Heightfield {
    const heights = field.heights.slice();
    for (let row = 0; row < field.rows; row += 1) {
        for (let column = 0; column < field.columns; column += 1) {
            const x = field.originX + column * field.spacing;
            const z = field.originZ + row * field.spacing;
            let nearest = Infinity, at = 0;
            for (let s = ROAD_START; s <= ROAD_END; s += 0.5) {
                const d = Math.hypot(roadX(s) - x, s - z);
                if (d < nearest) { nearest = d; at = s; }
            }
            if (nearest >= ROADBED + SHOULDER) continue;
            const t = Math.max(0, (nearest - ROADBED) / SHOULDER);
            const keep = t * t * (3 - 2 * t);
            const i = row * field.columns + column;
            heights[i] = heights[i]! * keep + (profile(at) - ROADBED_DROP) * (1 - keep);
        }
    }
    return { ...field, heights };
}

const ROAD_START = -36;
const ROAD_END = BRIDGE_START;

const WILD: Heightfield = makeTerrain(islandSeed, {
    columns: 65,
    rows: 65,
    originX: -128,
    originZ: -128,
    spacing: 4,
    amplitude: 7,
    wavelength: 46,
});

/** Road grade: the natural ground averaged along the route. */
function roadY(z: number): number {
    let sum = 0, weight = 0;
    for (let d = -20; d <= 20; d += 2) {
        const w = 1 - Math.abs(d) / 22;
        sum += height(WILD, roadX(z + d), z + d) * w;
        weight += w;
    }
    const t = smooth((z - 68) / 24);
    return (sum / weight) * (1 - t) + DECK_Y * t;
}

export const SEA_LEVEL_M = -3.8;

/** Tapers the outer perimeter below sea level so `OceanWater` rings the island without touching the road corridor. */
function shapeCoastline(field: Heightfield): Heightfield {
    const heights = field.heights.slice();
    const halfSpan = ((field.columns - 1) * field.spacing) * 0.5;
    const coastStart = halfSpan * 0.72;
    const coastEnd = halfSpan * 0.96;
    for (let row = 0; row < field.rows; row += 1) {
        for (let column = 0; column < field.columns; column += 1) {
            const x = field.originX + column * field.spacing;
            const z = field.originZ + row * field.spacing;
            const radial = Math.max(Math.abs(x), Math.abs(z - 12) * 0.92);
            if (radial <= coastStart) continue;
            const t = Math.min(1, (radial - coastStart) / (coastEnd - coastStart));
            const smooth = t * t * (3 - 2 * t);
            const i = row * field.columns + column;
            heights[i] = heights[i]! * (1 - smooth) + (SEA_LEVEL_M - 2.6) * smooth;
        }
    }
    return { ...field, heights };
}

/** One heightfield. The menu mesh, the Rapier heightfield, and the road all read this. */
export const ISLAND: Heightfield = shapeCoastline(gradeForRoad(WILD, roadY));

export const ISLAND_SIZE: readonly [number, number] = [
    (ISLAND.columns - 1) * ISLAND.spacing,
    (ISLAND.rows - 1) * ISLAND.spacing,
];

export const ISLAND_CENTER: readonly [number, number, number] = [
    ISLAND.originX + ISLAND_SIZE[0] / 2,
    0,
    ISLAND.originZ + ISLAND_SIZE[1] / 2,
];

export function islandHeightsForRapier(): Float32Array {
    return sampleRapierHeightfield(ISLAND);
}

export function surfaceAt(x: number, z: number, lift = 0): [number, number, number] {
    return [x, (z >= BRIDGE_START ? wildHeight(x, z) : height(ISLAND, x, z)) + lift, z];
}

/** Level carriageway on the graded roadbed. */
export function roadOnIsland(): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
    const controls: [number, number, number][] = [];
    for (let z = ROAD_START; z <= ROAD_END; z += 8) controls.push([roadX(z), roadY(z), z]);
    const road = roadFromPoints(controls, ROAD_HALF_WIDTH, 3);
    const samples = road.samples;
    const positions = new Float32Array(samples.length * 6);
    const uvs = new Float32Array(samples.length * 4);
    const indices: number[] = [];
    let dist = 0;
    for (let i = 0; i < samples.length; i += 1) {
        const sample = samples[i]!;
        if (i > 0) {
            const prev = samples[i - 1]!;
            dist += Math.hypot(sample.pos[0] - prev.pos[0], sample.pos[2] - prev.pos[2]);
        }
        const leftX = sample.pos[0] + sample.left[0] * road.halfWidth;
        const leftZ = sample.pos[2] + sample.left[2] * road.halfWidth;
        const rightX = sample.pos[0] - sample.left[0] * road.halfWidth;
        const rightZ = sample.pos[2] - sample.left[2] * road.halfWidth;
        const o = i * 6;
        positions[o] = leftX;
        positions[o + 1] = roadY(sample.pos[2]);
        positions[o + 2] = leftZ;
        positions[o + 3] = rightX;
        positions[o + 4] = roadY(sample.pos[2]);
        positions[o + 5] = rightZ;
        const v = dist / 8;
        const t = i * 4;
        uvs[t] = 0;
        uvs[t + 1] = v;
        uvs[t + 2] = 1;
        uvs[t + 3] = v;
        if (i > 0) {
            const a = (i - 1) * 2;
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
    }
    positions.set([BRIDGE_X + ROAD_HALF_WIDTH, DECK_Y, BRIDGE_START, BRIDGE_X - ROAD_HALF_WIDTH, DECK_Y, BRIDGE_START], positions.length - 6);
    // End at the bridge texture origin while preserving the island dash spacing.
    const phase = uvs[uvs.length - 1]! % 1;
    for (let i = 1; i < uvs.length; i += 2) uvs[i] -= phase;
    return { positions, uvs, indices: new Uint32Array(indices) };
}
