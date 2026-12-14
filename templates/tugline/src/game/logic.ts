import { ROUND } from "./constants.js";

/** Small deterministic generator (mulberry32): the same seed always gives the same crates. */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Distance on the water plane from the point (px, pz) to the segment (ax, az)-(bx, bz). */
export function distanceToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/**
 * The crates a line passes within `radius` of. The line is `lineCount` points as (x, z) pairs and the crates are
 * `crateCount` (x, z) pairs. Writes the indices of the hauled crates into `out` and returns how many.
 */
export function cratesOnLine(
    line: ArrayLike<number>,
    lineCount: number,
    crates: ArrayLike<number>,
    crateCount: number,
    radius: number,
    out: number[],
): number {
    let found = 0;
    for (let c = 0; c < crateCount; c++) {
        const px = crates[c * 2]!;
        const pz = crates[c * 2 + 1]!;
        for (let i = 0; i + 1 < lineCount; i++) {
            if (distanceToSegment(px, pz, line[i * 2]!, line[i * 2 + 1]!, line[i * 2 + 2]!, line[i * 2 + 3]!) <= radius) {
                out[found++] = c;
                break;
            }
        }
    }
    return found;
}

/** The combo after a haul: it grows while hauls come within the window of each other and starts again at 1 after a gap. */
export function nextCombo(combo: number, secondsSinceLastHaul: number): number {
    if (combo <= 0 || secondsSinceLastHaul > ROUND.comboWindow) return 1;
    return Math.min(combo + 1, ROUND.maxCombo);
}

/** Acceleration that pushes a body back into the arena, on the water plane, written into `out`. Zero inside the radius. */
export function boundaryAcceleration(x: number, z: number, radius: number, push: number, out: { x: number; z: number }): void {
    const d = Math.hypot(x, z);
    if (d <= radius) {
        out.x = 0;
        out.z = 0;
        return;
    }
    const a = push * (d - radius);
    out.x = (-x / d) * a;
    out.z = (-z / d) * a;
}

/** A crate that has drifted this far past the arena's edge is lost to the current. */
export const LOSS_MARGIN = 6;

export function isLost(x: number, z: number, radius: number): boolean {
    return Math.hypot(x, z) > radius + LOSS_MARGIN;
}

/**
 * Where a new crate comes in: on the upstream arc of the arena, the side the current runs from (the current runs
 * along +X, so that is the -X side), inside the edge by up to `band` metres.
 */
export function upstreamSpawn(rand: () => number, radius: number, band: number, out: { x: number; z: number }): void {
    const angle = Math.PI + (rand() * 2 - 1) * 1.1;
    const r = radius - 3 - rand() * band;
    out.x = Math.cos(angle) * r;
    out.z = Math.sin(angle) * r;
}

/**
 * `count` points in the ring rMin..rMax around the origin, at least `minSeparation` apart. Rejection sampling with a
 * fixed budget: if the ring is too crowded for it, the separation relaxes instead of the call failing.
 */
export function scatter(rand: () => number, count: number, rMin: number, rMax: number, minSeparation: number): Array<{ x: number; z: number }> {
    const points: Array<{ x: number; z: number }> = [];
    let separation = minSeparation;
    let tries = 0;
    while (points.length < count) {
        const angle = rand() * Math.PI * 2;
        const r = Math.sqrt(rMin * rMin + rand() * (rMax * rMax - rMin * rMin));
        const p = { x: Math.cos(angle) * r, z: Math.sin(angle) * r };
        if (points.every((q) => Math.hypot(q.x - p.x, q.z - p.z) >= separation)) {
            points.push(p);
            tries = 0;
        } else if (++tries > 200) {
            separation *= 0.9;
            tries = 0;
        }
    }
    return points;
}
