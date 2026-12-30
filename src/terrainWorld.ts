import { makeTerrain, sampleRapierHeightfield } from "@khr3/world";
import { createWorldEdits, type WorldChanges, type WorldEdits } from "./worldEdits.ts";

export interface TerrainWorldOptions {
    /** Unsigned 32-bit seed passed directly to the KHR3 terrain kernel. */
    seed: number;
    tileSize?: number;
    /** Power-of-two cells per side, 1 through 256. */
    segments?: number;
    amplitude?: number;
    wavelength?: number;
    /** Number of tiles to keep on either side of the focus tile. */
    radius?: number;
}

export interface TerrainWorldTile {
    readonly id: string;
    readonly position: [number, number, number];
    readonly size: [number, number];
    readonly segments: number;
    /** Column-major heights shared by Three's Terrain and Rapier. */
    readonly heights: Float32Array;
}

export interface TerrainWorld {
    readonly key: string;
    readonly edits: WorldEdits;
    setFocus(x: number, z: number): void;
    getSnapshot(): readonly TerrainWorldTile[];
    subscribe(listener: () => void): () => void;
    dispose(): void;
}

/** Kolmo owns the active tile window and edit lifecycle; KHR3 owns height generation. */
export function createTerrainWorld(options: TerrainWorldOptions, saved?: WorldChanges): TerrainWorld {
    const { seed, tileSize = 128, segments = 64, amplitude = 10, wavelength = 64, radius = 1 } = options;
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
        !Number.isInteger(tileSize) || tileSize <= 0 || tileSize > 4096 ||
        !Number.isInteger(segments) || segments < 1 || segments > 256 || (segments & (segments - 1)) !== 0 ||
        !Number.isInteger(radius) || radius < 0 || radius > 4 ||
        !Number.isFinite(amplitude) || amplitude < 0 || !Number.isFinite(wavelength) || wavelength <= 0) {
        throw new RangeError("Invalid terrain world options");
    }
    const key = `terrain-v1:${seed}:${tileSize}:${segments}:${amplitude}:${wavelength}`;
    const edits = createWorldEdits(key, saved);
    type Entry = { base: TerrainWorldTile; tile: TerrainWorldTile; revision: string };
    const active = new Map<string, Entry>();
    const listeners = new Set<() => void>();
    let snapshot: readonly TerrainWorldTile[] = [];
    let centerX = NaN, centerZ = NaN;
    let disposed = false;

    function publish() {
        snapshot = Array.from(active.values(), entry => entry.tile);
        for (const listener of listeners) listener();
    }
    function refreshEdits() {
        let changed = false;
        for (const entry of active.values()) {
            const revision = edits.terrainRevision(entry.base);
            if (revision === entry.revision) continue;
            entry.revision = revision;
            entry.tile = { ...entry.base, heights: edits.heights(entry.base) };
            changed = true;
        }
        if (changed) publish();
    }
    const unsubscribe = edits.subscribe(refreshEdits);
    function setFocus(x: number, z: number) {
        if (disposed) throw new Error("Terrain world is disposed");
        if (![x, z].every(Number.isFinite)) throw new RangeError("Invalid terrain focus");
        const cx = Math.floor(x / tileSize), cz = Math.floor(z / tileSize);
        if (![cx, cz].every(n => Number.isSafeInteger(n) && Number.isSafeInteger((Math.abs(n) + radius + 1) * tileSize * segments))) {
            throw new RangeError("Terrain focus is outside the supported grid");
        }
        if (cx === centerX && cz === centerZ) return;
        const next = new Map<string, Entry>();
        for (let j = cz - radius; j <= cz + radius; j++) {
            for (let i = cx - radius; i <= cx + radius; i++) {
                const id = `${key}/${i},${j}`;
                const existing = active.get(id);
                if (existing) { next.set(id, existing); continue; }
                const map = makeTerrain(seed, { columns: segments + 1, rows: segments + 1,
                    originX: i * tileSize, originZ: j * tileSize, spacing: tileSize / segments, amplitude, wavelength });
                const base: TerrainWorldTile = { id, position: [(i + 0.5) * tileSize, 0, (j + 0.5) * tileSize],
                    size: [tileSize, tileSize], segments, heights: sampleRapierHeightfield(map) };
                next.set(id, { base, tile: { ...base, heights: edits.heights(base) }, revision: edits.terrainRevision(base) });
            }
        }
        active.clear();
        for (const [id, entry] of next) active.set(id, entry);
        centerX = cx; centerZ = cz;
        publish();
    }
    setFocus(0, 0);
    return {
        key, edits, setFocus,
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            if (disposed) throw new Error("Terrain world is disposed");
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            unsubscribe();
            active.clear();
            publish();
            listeners.clear();
        },
    };
}
