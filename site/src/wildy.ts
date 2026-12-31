import { terrainWindow } from "../../src/terrainResidency.ts";
import { height, makeTerrain, type Heightfield } from "@khr3/world";
import { BRIDGE_START, BRIDGE_X, DECK_Y, TILE, WILDY_START, highwayX, highwayY, islandSeed, rowAt, stopFor } from "../../src/net/route.ts";

export const HALF_ROAD = 3.6;
export const CELLS = 64;
export type Point = [number, number, number];

export function smooth(t: number) {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
}

export function tileColumn(x: number) {
    return Math.floor(x / TILE + 0.5);
}

export function tileWindow(x: number, z: number) {
    return terrainWindow(tileColumn(x), rowAt(z), 1, 0);
}

/** All seams are evaluated in absolute coordinates, including the apron at the far abutment. */
export function wildField(i: number, j: number) {
    const field = makeTerrain(islandSeed, {
        originX: (i - 0.5) * TILE, originZ: WILDY_START + j * TILE,
        columns: CELLS + 1, rows: CELLS + 1, spacing: TILE / CELLS, amplitude: 27, wavelength: 92,
    });
    const stop = stopFor(j);
    for (let row = 0; row <= CELLS; row++) {
        const z = field.originZ + row * field.spacing;
        const center = highwayX(z), grade = highwayY(z);
        for (let col = 0; col <= CELLS; col++) {
            const x = field.originX + col * field.spacing;
            const d = Math.abs(x - center);
            const idx = row * field.columns + col;
            const raw = field.heights[idx]!;
            const beach = smooth((z - WILDY_START) / 26);
            const desert = (Math.max(-1.5, raw + 5) + 9 * smooth((d - 55) / 75)) * beach - 6 * (1 - beach);
            const verge = smooth((d - 10) / 27);
            const road = grade - 0.065;
            const graded = road + (desert - road) * verge;
            const pad = smooth((Math.hypot(x - stop.x - stop.side * 14, z - stop.z) - 8) / 7);
            field.heights[idx] = Math.abs(x - center) < 7
                ? road : stop.y - 0.065 + (graded - stop.y + 0.065) * pad;
        }
    }
    return field;
}

// Cache only recent fields for placement outside React. Mounted tiles own their references.
const recent = new Map<string, Heightfield>();
export function fieldFor(i: number, j: number) {
    const key = i + "/" + j;
    let field = recent.get(key);
    if (!field) {
        if (recent.size >= 16) recent.delete(recent.keys().next().value!);
        field = wildField(i, j);
        recent.set(key, field);
    }
    return field;
}

export function wildHeight(x: number, z: number) {
    if (Math.abs(x - highwayX(z)) <= HALF_ROAD) return highwayY(z);
    if (z < WILDY_START) return -6;
    return height(fieldFor(tileColumn(x), rowAt(z)), x, z);
}

/** Identical section at either end of consecutive ribbons. Local Z keeps the mesh precise. */
export function highwayRibbon(from: number, length: number) {
    // Maintain the 12 m texture repeat across tiles without large GPU coordinates.
    const phase = (from - BRIDGE_START) % 12;
    const count = length / 2 + 1;
    const positions = new Float32Array(count * 6);
    const uvs = new Float32Array(count * 4);
    const indices = new Uint32Array((count - 1) * 6);
    for (let i = 0; i < count; i++) {
        const z = from + i * 2;
        const x = z <= WILDY_START ? BRIDGE_X : highwayX(z);
        const y = z <= WILDY_START ? DECK_Y : highwayY(z);
        positions.set([x + HALF_ROAD, y, i * 2, x - HALF_ROAD, y, i * 2], i * 6);
        const v = (phase + i * 2) / 12;
        uvs.set([0, v, 1, v], i * 4);
        if (i > 0) {
            const a = (i - 1) * 2;
            indices.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], (i - 1) * 6);
        }
    }
    return { positions, uvs, indices };
}

/** Keep every edge sample and the road corridor at native resolution. Each
 * coarse perimeter cell fans out to the original grid, including at corners. */
function distantGrid() {
    const samples: number[] = [], indices: number[] = [];
    const ids = new Map<number, number>();
    function vertex(x: number, z: number) {
        const index = z * (CELLS + 1) + x;
        if (!ids.has(index)) ids.set(index, samples.push(index) - 1);
        return ids.get(index)!;
    }
    const step = 4;
    for (let z = 0; z < CELLS; z += step) for (let x = 0; x < CELLS; x += step) {
        const a = x + step, b = z + step;
        if (x > 0 && z > 0 && a < CELLS && b < CELLS) {
            indices.push(vertex(x, z), vertex(x, b), vertex(a, z), vertex(x, b), vertex(a, b), vertex(a, z));
            continue;
        }
        const ring: number[] = [];
        for (let n = z; n < b; n += x === 0 ? 1 : step) ring.push(vertex(x, n));
        for (let n = x; n < a; n += b === CELLS ? 1 : step) ring.push(vertex(n, b));
        for (let n = b; n > z; n -= a === CELLS ? 1 : step) ring.push(vertex(a, n));
        for (let n = a; n > x; n -= z === 0 ? 1 : step) ring.push(vertex(n, z));
        const center = vertex(x + step / 2, z + step / 2);
        for (let n = 0; n < ring.length; n++) indices.push(center, ring[n]!, ring[(n + 1) % ring.length]!);
    }
    const uv = new Float32Array(samples.length * 2);
    samples.forEach((k, n) => {
        uv[n * 2] = k % (CELLS + 1) / CELLS;
        uv[n * 2 + 1] = Math.floor(k / (CELLS + 1)) / CELLS;
    });
    return { samples, uv, indices: new Uint16Array(indices) };
}
export const distantLayout = distantGrid();

export function distantPositions(field: Heightfield) {
    const positions = new Float32Array(distantLayout.samples.length * 3);
    distantLayout.samples.forEach((k, n) => {
        positions[n * 3] = (distantLayout.uv[n * 2]! - 0.5) * TILE;
        positions[n * 3 + 1] = field.heights[k]!;
        positions[n * 3 + 2] = (distantLayout.uv[n * 2 + 1]! - 0.5) * TILE;
    });
    return positions;
}
