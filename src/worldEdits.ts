export interface TerrainStroke {
    readonly mode: "add";
    readonly radius: number;
    readonly value: number;
    readonly x: number;
    readonly z: number;
}

export interface TerrainTileSample {
    readonly id: string;
    readonly position: readonly [number, number, number];
    readonly size: readonly [number, number];
    readonly segments: number;
    readonly heights: Float32Array;
}

export interface WorldChanges {
    readonly removed?: readonly string[];
    readonly strokes?: Readonly<Record<string, TerrainStroke | null>>;
}

export interface WorldEdits {
    readonly key: string;
    heights(tile: TerrainTileSample): Float32Array;
    terrainRevision(tile: TerrainTileSample): string;
    snapshot(): { readonly removed: readonly string[]; readonly strokes: Readonly<Record<string, TerrainStroke>> };
    sculpt(stroke: TerrainStroke): void;
    undoTerrain(): void;
    redoTerrain(): void;
    applyRemote(key: string, stroke: TerrainStroke | null): void;
    remove(id: string): void;
    onRemove(listener: (id: string) => void): () => void;
    onSculpt(listener: (stroke: TerrainStroke, active: boolean) => void): () => void;
    subscribe(listener: () => void): () => void;
}

function strokeFalloff(stroke: TerrainStroke, x: number, z: number): number {
    const dx = x - stroke.x;
    const dz = z - stroke.z;
    const dist = Math.hypot(dx, dz);
    if (!(stroke.radius > 0) || dist > stroke.radius) return 0;
    const t = 1 - dist / stroke.radius;
    return stroke.value * t * t;
}

/** Persistent terrain brush strokes and removed-object ids. KHR3 still generates the base heights. */
export function createWorldEdits(key: string, saved?: WorldChanges): WorldEdits {
    const strokes = new Map<string, TerrainStroke>();
    const archived = new Map<string, TerrainStroke>();
    const removed = new Set<string>(saved?.removed ?? []);
    if (saved?.strokes) {
        for (const [id, stroke] of Object.entries(saved.strokes)) {
            if (stroke) strokes.set(id, stroke);
        }
    }
    const undo: string[] = [];
    const redo: string[] = [];
    const listeners = new Set<() => void>();
    const removeListeners = new Set<(id: string) => void>();
    const sculptListeners = new Set<(stroke: TerrainStroke, active: boolean) => void>();
    let revision = 0;

    function emit(): void {
        revision += 1;
        for (const listener of listeners) listener();
    }

    return {
        key,
        heights(tile) {
            const columns = tile.segments + 1;
            const out = new Float32Array(tile.heights);
            if (strokes.size === 0) return out;
            const originX = tile.position[0] - tile.size[0] / 2;
            const originZ = tile.position[2] - tile.size[1] / 2;
            const spacingX = tile.size[0] / tile.segments;
            const spacingZ = tile.size[1] / tile.segments;
            for (let row = 0; row < columns; row += 1) {
                for (let column = 0; column < columns; column += 1) {
                    const x = originX + column * spacingX;
                    const z = originZ + row * spacingZ;
                    let delta = 0;
                    for (const stroke of strokes.values()) delta += strokeFalloff(stroke, x, z);
                    if (delta !== 0) out[row * columns + column] += delta;
                }
            }
            return out;
        },
        terrainRevision(tile) {
            return `${tile.id}:${revision}:${strokes.size}:${removed.size}`;
        },
        snapshot() {
            return { removed: [...removed], strokes: Object.fromEntries(strokes) };
        },
        sculpt(stroke) {
            const id = `sculpt:${undo.length}:${stroke.x.toFixed(3)}:${stroke.z.toFixed(3)}:${stroke.value}`;
            strokes.set(id, stroke);
            archived.set(id, stroke);
            undo.push(id);
            redo.length = 0;
            emit();
            for (const listener of sculptListeners) listener(stroke, true);
        },
        undoTerrain() {
            const id = undo.pop();
            if (!id) return;
            strokes.delete(id);
            redo.push(id);
            emit();
        },
        redoTerrain() {
            const id = redo.pop();
            const stroke = id ? archived.get(id) : undefined;
            if (!id || !stroke) return;
            strokes.set(id, stroke);
            undo.push(id);
            emit();
        },
        applyRemote(id, stroke) {
            if (stroke) strokes.set(id, stroke);
            else strokes.delete(id);
            emit();
            if (stroke) {
                for (const listener of sculptListeners) listener(stroke, true);
            }
        },
        remove(id) {
            if (removed.has(id)) return;
            removed.add(id);
            emit();
            for (const listener of removeListeners) listener(id);
        },
        onRemove(listener) {
            removeListeners.add(listener);
            return () => { removeListeners.delete(listener); };
        },
        onSculpt(listener) {
            sculptListeners.add(listener);
            return () => { sculptListeners.delete(listener); };
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}
