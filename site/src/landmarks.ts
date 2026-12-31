import { randomStream, stopFor } from "../../src/net/route.ts";
import { roadX, surfaceAt, SEA_LEVEL_M } from "./island.ts";
import { HALF_ROAD, type Point } from "./wildy.ts";

export type Resource = { kind: "Pine" | "Boulder" | "Pantry"; at: Point; scale: number };
export const cabins: Point[] = [[-16, -0.61, 12], [16, 0.48, 74], [-16, 1.12, 48]];
export const supplies: Resource[] = cabins.map(([x, y, z]) => ({ at: [x, y, z], kind: "Pantry", scale: 1 }));
export const forest: Resource[] = [
    { at: surfaceAt(11, 14), kind: "Pine", scale: 1.05 },
    { at: surfaceAt(11, 11), kind: "Boulder", scale: 0.8 },
];
const random = randomStream(73, 41);
for (let n = 0; n < 540; n++) {
    const x = random() * 204 - 102, z = random() * 202 - 96;
    if (Math.abs(x - roadX(z)) < 9 || (Math.abs(x) < 13 && z > -25 && z < 72)) continue;
    if (cabins.some(([a, , b]) => Math.hypot(x - a, z - b) < 7)) continue;
    const at = surfaceAt(x, z);
    if (at[1] > -2.7) forest.push({ at, scale: 0.55 + random() * 0.96, kind: random() < 0.21 ? "Boulder" : "Pine" });
}

export function stopCabin(row: number): Point {
    const { x, y, z, side } = stopFor(row);
    return [x + side * 14, y + 0.12, z];
}

export function nearestResource(x: number, y: number, z: number, row: number) {
    if (row >= 0) {
        const at = stopCabin(row);
        if (Math.abs(x - at[0]) < 2.9 && Math.abs(z - at[2]) < 2.9 && Math.abs(y - at[1]) < 2.5)
            return { at, kind: "Pantry", scale: 1 } as const;
        return;
    }
    for (const resource of supplies) {
        const [a, b, c] = resource.at;
        if (Math.abs(x - a) < 2.9 && Math.abs(z - c) < 2.9 && Math.abs(y - b) < 2.5) return resource;
    }
    let best = 3.2, target: Resource | undefined;
    for (const resource of forest) {
        const [a, b, c] = resource.at;
        const distance = Math.hypot(x - a, y - b - 1, z - c);
        if (distance < best) { best = distance; target = resource; }
    }
    return target;
}

/** A foundation occupies the full three-meter square, even when its center is clear. */
export function clearPlot([x, , z]: Point) {
    let low = Infinity, high = -Infinity;
    for (const dz of [-1.5, 0, 1.5]) {
        if (z + dz >= -36 && Math.abs(x - roadX(z + dz)) <= HALF_ROAD + 1.5) return false;
        for (const dx of [-1.5, 0, 1.5]) {
            const y = surfaceAt(x + dx, z + dz)[1];
            low = Math.min(low, y);
            high = Math.max(high, y);
        }
    }
    if (low < SEA_LEVEL_M + 0.4 || high - low > 0.6) return false;
    if (cabins.some(([a, , c]) => Math.abs(x - a) < 4.6 && Math.abs(z - c) < 4.6)) return false;
    return !forest.some(({ kind, at, scale }) => {
        const extent = 1.5 + (kind === "Pine" ? 0.24 : 1.16) * scale;
        return Math.abs(at[0] - x) < extent && Math.abs(at[2] - z) < extent;
    });
}
