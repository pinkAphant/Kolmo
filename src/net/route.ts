/** Coordinates in meters. Both the room and the renderer locate the same pumps. */
export const BRIDGE_START = 100;
export const WILDY_START = 212;
export const BRIDGE_X = 8;
export const DECK_Y = 0.4;
export const TILE = 256;
export const islandSeed = 0x31415926;

export function randomStream(i: number, j: number) {
    let seed = islandSeed ^ Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca77);
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

export function highwayX(z: number) {
    const d = Math.max(0, z - WILDY_START - 100);
    return BRIDGE_X + 18 * (1 - Math.cos(d / 142)) - 12 * (1 - Math.cos(d / 83));
}

export function highwayY(z: number) {
    const d = Math.max(0, z - WILDY_START - 100);
    return DECK_Y + 3 * (1 - Math.cos(d / 116)) + 1.8 * (1 - Math.cos(d / 59));
}

export function stopFor(row: number) {
    const random = randomStream(104, row);
    const z = WILDY_START + row * TILE + (row === 0 ? 68 : 80 + Math.floor(random() * 96));
    const side = random() < 0.5 ? -1 : 1;
    const x = highwayX(z);
    return { row, x, z, y: highwayY(z), side, pump: row % 2 === 0, name: [
        "Dry Creek", "Split Rock", "Juniper", "Salt Flat", "Blue Mesa", "Last Light", "Coyote", "Red Clay",
    ][row % 8]! };
}

export function rowAt(z: number) {
    return Math.floor((z - WILDY_START) / TILE);
}

export function nearPump([x, y, z]: readonly [number, number, number]) {
    const row = rowAt(z);
    if (row < 0 || row % 2 !== 0) return false;
    const stop = stopFor(row);
    return Math.hypot(x - stop.x - stop.side * 5.6, y - stop.y, z - stop.z) <= 8;
}
