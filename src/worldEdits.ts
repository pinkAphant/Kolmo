import { instanceBatches, type PieceKind, type PlacedPiece } from "@khr3/c12";
import type { WorldTile } from "./world.ts";
import type { WorldDistrict } from "./worldRules.ts";

/** The C12 batcher preserves first appearance within each kind. */
export function addressableBatches(pieces: readonly PlacedPiece[]) {
    const ids = new Map<PieceKind, string[]>();
    for (const p of pieces) {
        if (!ids.has(p.kind)) ids.set(p.kind, []);
        ids.get(p.kind)!.push(p.id);
    }
    return instanceBatches(pieces).map((batch) => ({ ...batch, pieceIds: ids.get(batch.kind)! }));
}

export interface TerrainStroke {
    readonly x: number;
    readonly z: number;
    readonly radius: number;
    /** Add metres, or target an absolute elevation with level. */
    readonly value: number;
    readonly mode: "add" | "level";
}

function overlaps(tile: WorldTile, stroke: TerrainStroke) {
    return (
        Math.abs(stroke.x - tile.position[0]) <= tile.size[0] / 2 + stroke.radius &&
        Math.abs(stroke.z - tile.position[2]) <= tile.size[1] / 2 + stroke.radius
    );
}

/** Replay only the affected grid rectangles, in world coordinates, including shared edges. */
export function sculptHeightfield(tile: WorldTile, strokes: readonly TerrainStroke[]) {
    const n = tile.segments,
        dx = tile.size[0] / n,
        dz = tile.size[1] / n;
    const x0 = tile.position[0] - tile.size[0] / 2,
        z0 = tile.position[2] - tile.size[1] / 2;
    let out = tile.heights;
    for (const s of strokes) {
        if (!overlaps(tile, s)) continue;
        if (out === tile.heights) out = tile.heights.slice();
        const maxX = Math.min(n, Math.floor((s.x + s.radius - x0) / dx));
        const maxZ = Math.min(n, Math.floor((s.z + s.radius - z0) / dz));
        for (let i = Math.max(0, Math.ceil((s.x - s.radius - x0) / dx)); i <= maxX; i++) {
            for (let j = Math.max(0, Math.ceil((s.z - s.radius - z0) / dz)); j <= maxZ; j++) {
                const r = Math.hypot(x0 + i * dx - s.x, z0 + j * dz - s.z) / s.radius;
                if (r >= 1) continue;
                const u = Math.min(1, (1 - r) * 1.5);
                const k = i * (n + 1) + j;
                out[k] += (s.mode === "level" ? s.value - out[k]! : s.value) * u * u * (3 - 2 * u);
            }
        }
    }
    return out;
}

export interface WorldChanges {
    readonly terrain?: readonly TerrainStroke[];
    readonly world: string;
    readonly removed: readonly string[];
}

/** Only changed IDs survive eviction. No generated geometry is held here. */
export function createWorldEdits(key: string, saved?: WorldChanges) {
    if (saved && saved.world !== key) throw new Error("World recipe mismatch");
    const strokeIds = new WeakMap<TerrainStroke, number>();
    let serial = 0;
    function copyStroke(s: TerrainStroke) {
        validate(s);
        const stroke = { ...s };
        strokeIds.set(stroke, ++serial);
        return stroke;
    }
    const terrain: TerrainStroke[] = [];
    const redo: TerrainStroke[] = [];
    const remote = new Map<string, TerrainStroke>();
    const publishers = new Set<(stroke: TerrainStroke, active: boolean) => void>();
    const removed = new Set<string>();
    const removals = new Set<(id: string) => void>();
    const listeners = new Set<() => void>();
    const revisions = new Map<string, number>();
    function remove(id: string) {
        if (!id.startsWith(key + ".")) throw new Error("Piece belongs to another world");
        if (removed.has(id)) return false;
        const district = id.split(".", 2).join(".");
        removed.add(id);
        revisions.set(district, (revisions.get(district) ?? 0) + 1);
        for (const notify of listeners) notify();
        for (const publish of removals) publish(id);
        return true;
    }
    function validate(s: TerrainStroke) {
        if (
            ![s.x, s.z, s.radius, s.value].every(Number.isFinite) ||
            s.radius <= 0 ||
            s.radius > 256 ||
            Math.abs(s.value) > 512 ||
            (s.mode !== "level" && s.mode !== "add")
        )
            throw new RangeError("Invalid terrain stroke");
    }
    function sculpt(s: TerrainStroke) {
        const stroke = copyStroke(s);
        terrain.push(stroke);
        for (const fn of publishers) fn(stroke, true);
        redo.length = 0;
        for (const notify of listeners) notify();
    }
    function transfer(from: TerrainStroke[], to: TerrainStroke[]) {
        const s = from.pop();
        if (!s) return;
        to.push(s);
        for (const fn of publishers) fn(s, to === terrain);
        for (const notify of listeners) notify();
    }
    for (const stroke of saved?.terrain ?? []) sculpt(stroke);
    for (const id of saved?.removed ?? []) remove(id);
    const keep = (p: PlacedPiece) => !removed.has(p.id);
    function project(source: WorldDistrict): WorldDistrict {
        if (!revisions.has(source.id)) return source;
        const pieces = source.pieces.filter(keep);
        const buildings = source.buildings
            .map((b) => ({ ...b, pieces: b.pieces.filter(keep) }))
            .filter((b) => b.pieces.length > 0);
        return {
            ...source,
            pieces,
            buildings,
            streets: source.streets.filter(keep),
            batches: addressableBatches(pieces),
        };
    }
    return {
        key,
        remove,
        project,
        sculpt,
        isRemoved: (id: string) => removed.has(id),
        undoTerrain: () => transfer(terrain, redo),
        redoTerrain: () => transfer(redo, terrain),
        applyRemote(id: string, stroke: TerrainStroke | null) {
            if (stroke) {
                if (remote.has(id)) return;
                remote.set(id, copyStroke(stroke));
            } else if (!remote.delete(id)) return;
            for (const notify of listeners) notify();
        },
        onSculpt(fn: (stroke: TerrainStroke, active: boolean) => void) {
            publishers.add(fn);
            return () => {
                publishers.delete(fn);
            };
        },
        terrainRevision(tile: WorldTile) {
            // A batched undo and replacement can have the same length but different geometry.
            let signature = "";
            for (const s of terrain) if (overlaps(tile, s)) signature += "." + strokeIds.get(s);
            for (const s of remote.values()) if (overlaps(tile, s)) signature += "." + strokeIds.get(s);
            return signature;
        },
        heights: (tile: WorldTile) => sculptHeightfield(tile, [...terrain, ...remote.values()]),
        revision: (district: string) => revisions.get(district) ?? 0,
        snapshot: (): WorldChanges => ({
            world: key,
            terrain: [...terrain, ...remote.values()].map((s) => ({ ...s })),
            removed: [...removed].sort(),
        }),
        onRemove(publish: (id: string) => void) {
            removals.add(publish);
            return () => {
                removals.delete(publish);
            };
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
export type WorldEdits = ReturnType<typeof createWorldEdits>;

/** Sample the same diagonal split as the visual and physics heightfield cells. */
export function terrainDisplacement(tile: WorldTile, heights: Float32Array) {
    const n = tile.segments;
    const delta = (i: number) => heights[i]! - tile.heights[i]!;
    return (x: number, z: number) => {
        const u = Math.max(0, Math.min(n, ((x - tile.position[0]) / tile.size[0] + 0.5) * n));
        const v = Math.max(0, Math.min(n, ((z - tile.position[2]) / tile.size[1] + 0.5) * n));
        const i = Math.min(n - 1, Math.floor(u)),
            j = Math.min(n - 1, Math.floor(v));
        const a = u - i,
            b = v - j,
            k = i * (n + 1) + j;
        const right = delta(k + n + 1),
            top = delta(k + 1);
        return a + b <= 1
            ? (1 - a - b) * delta(k) + a * right + b * top
            : (a + b - 1) * delta(k + n + 2) + (1 - b) * right + (1 - a) * top;
    };
}
