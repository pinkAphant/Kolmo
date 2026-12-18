import { height, makeTerrain, sampleRapierHeightfield, type Heightfield } from "@khr3/world";
import { roadFromPoints } from "@khr3/roads";

/** One heightfield. The menu mesh, the Rapier heightfield, and the road all read this. */
export const ISLAND: Heightfield = makeTerrain(0x31415926, {
    columns: 65,
    rows: 65,
    originX: -128,
    originZ: -128,
    spacing: 4,
    amplitude: 7,
    wavelength: 46,
});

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
    return [x, height(ISLAND, x, z) + lift, z];
}

/** Carriageway on `height(ISLAND, x, z)`. Each edge is sampled where it sits, not at the centerline. */
export function roadOnIsland(): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
    const controls: [number, number, number][] = [];
    for (let z = -36; z <= 96; z += 8) {
        const x = Math.sin(z * 0.015) * 8;
        controls.push([x, height(ISLAND, x, z), z]);
    }
    const road = roadFromPoints(controls, 3.6, 3);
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
        positions[o + 1] = height(ISLAND, leftX, leftZ) + 0.02;
        positions[o + 2] = leftZ;
        positions[o + 3] = rightX;
        positions[o + 4] = height(ISLAND, rightX, rightZ) + 0.02;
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
    return { positions, uvs, indices: new Uint32Array(indices) };
}
