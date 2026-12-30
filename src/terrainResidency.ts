import { createStore } from "zustand/vanilla";

export type TerrainCell = { i: number; j: number };
export type ResidentCell = TerrainCell & { distant: boolean };

export function terrainWindow(i: number, j: number, radius: number, firstRow = -Infinity) {
    const cells: TerrainCell[] = [];
    for (let z = Math.max(firstRow, j - radius); z <= j + radius; z++)
        for (let x = i - radius; x <= i + radius; x++) cells.push({ i: x, j: z });
    return cells;
}

/** Simulation and line of sight have independent ranges. Retained bodies always get full terrain. */
export function createTerrainResidency(focus: TerrainCell, radius: number, firstRow = -Infinity) {
    if (!Number.isSafeInteger(radius) || radius < 1 || radius > 32) throw RangeError("Invalid view radius");
    const store = createStore<readonly ResidentCell[]>(() => []);
    let key = "";
    function update({ i, j }: TerrainCell, retained: TerrainCell[] = []) {
        if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || !Number.isSafeInteger(i + radius)
            || !Number.isSafeInteger(j + radius)) throw RangeError("Invalid terrain focus");
        const pins = new Map<string, TerrainCell>();
        for (const pin of retained) {
            if (pin.j < firstRow || (Math.abs(pin.i - i) <= 1 && Math.abs(pin.j - j) <= 1)) continue;
            pins.set(pin.i + "/" + pin.j, pin);
        }
        const nextKey = [i, j, ...Array.from(pins.keys()).sort()].join(",");
        if (key === nextKey) return;
        const cells: ResidentCell[] = [];
        for (const cell of terrainWindow(i, j, radius, firstRow)) {
            const pinned = pins.delete(cell.i + "/" + cell.j);
            const distant = !pinned && (Math.abs(cell.i - i) > 1 || Math.abs(cell.j - j) > 1);
            cells.push({ ...cell, distant });
        }
        for (const pin of pins.values()) cells.push({ ...pin, distant: false });
        key = nextKey;
        store.setState(cells, true);
    }
    update(focus);
    return { store, update };
}
