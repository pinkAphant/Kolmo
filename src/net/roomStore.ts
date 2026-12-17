import { parseWireRule, serializeWireRule, type WireRule } from "../authoring/index.ts";
import type { PersistentPartRecord } from "../ecs/headless.ts";
import {
    KolmoRoomCommandSchema,
    type C12RoomPiece,
    type KolmoRoomCommand,
    type KolmoRoomSnapshot,
} from "./protocol.ts";

export type SqlPrimitive = string | number | boolean | null;

/**
 * Tagged-template SQLite executor matching `PartyServer` `Server#sql` identically.
 */
export type SqlTaggedFn = <T = Record<string, SqlPrimitive>>(
    strings: TemplateStringsArray,
    ...values: SqlPrimitive[]
) => T[];

export interface NodeSqliteDatabaseLike {
    exec(sql: string): void;
    prepare(sql: string): {
        all(...params: Array<string | number | null>): unknown[];
        run(...params: Array<string | number | null>): unknown;
    };
}

/**
 * Adapts Node 22+ built-in `node:sqlite` (`DatabaseSync`) to `PartyServer`'s `this.sql` tagged template
 * so unit tests execute the exact same SQLite DDL and parameterized DML statements as Cloudflare Durable Objects.
 */
export function createNodeSqliteTag(db: NodeSqliteDatabaseLike): SqlTaggedFn {
    return <T = Record<string, SqlPrimitive>>(strings: TemplateStringsArray, ...values: SqlPrimitive[]): T[] => {
        let query = strings[0] ?? "";
        const params: Array<string | number | null> = [];
        for (let i = 0; i < values.length; i++) {
            query += `?${strings[i + 1] ?? ""}`;
            const v = values[i];
            params.push(typeof v === "boolean" ? (v ? 1 : 0) : (v ?? null));
        }
        const trimmed = query.trim();
        if (/^(?:SELECT|PRAGMA)\b/i.test(trimmed)) {
            return db.prepare(trimmed).all(...params) as T[];
        }
        if (params.length === 0 && trimmed.includes(";")) {
            db.exec(trimmed);
            return [];
        }
        db.prepare(trimmed).run(...params);
        return [];
    };
}

const REVISION_META_KEY = "__revision";

/**
 * Synchronous SQLite state store shared by `KolmoRoom` (Cloudflare Durable Objects SQLite)
 * and `node:sqlite` (`DatabaseSync`) deterministic tests.
 */
export class SqlRoomStore {
    private readonly sql: SqlTaggedFn;
    private initialized = false;

    constructor(sql: SqlTaggedFn) {
        this.sql = sql;
    }

    initSchema(): void {
        if (this.initialized) return;
        this.sql`
            CREATE TABLE IF NOT EXISTS room_meta (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
            )
        `;
        this.sql`
            CREATE TABLE IF NOT EXISTS c12_pieces (
                id TEXT PRIMARY KEY NOT NULL,
                kind TEXT NOT NULL,
                px REAL NOT NULL,
                py REAL NOT NULL,
                pz REAL NOT NULL,
                yaw_step INTEGER NOT NULL,
                owner_id TEXT,
                updated_at_ms INTEGER NOT NULL
            )
        `;
        this.sql`
            CREATE TABLE IF NOT EXISTS persistent_parts (
                part_id TEXT PRIMARY KEY NOT NULL,
                donor_vehicle_id TEXT NOT NULL,
                socket_name TEXT NOT NULL,
                damage_revision INTEGER NOT NULL,
                owner_id TEXT NOT NULL,
                glb_key TEXT NOT NULL,
                w0 INTEGER NOT NULL,
                w1 INTEGER NOT NULL,
                w2 INTEGER NOT NULL,
                w3 INTEGER NOT NULL,
                w4 INTEGER NOT NULL
            )
        `;
        this.sql`
            CREATE TABLE IF NOT EXISTS wire_rules (
                id TEXT PRIMARY KEY NOT NULL,
                json TEXT NOT NULL
            )
        `;
        this.sql`
            INSERT OR IGNORE INTO room_meta (key, value) VALUES (${REVISION_META_KEY}, ${"0"})
        `;
        this.initialized = true;
    }

    readRevision(): number {
        this.initSchema();
        const rows = this.sql<{ value: string }>`
            SELECT value FROM room_meta WHERE key = ${REVISION_META_KEY}
        `;
        const parsed = Number(rows[0]?.value ?? "0");
        return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
    }

    private bumpRevision(): number {
        const next = this.readRevision() + 1;
        this.sql`
            INSERT INTO room_meta (key, value) VALUES (${REVISION_META_KEY}, ${String(next)})
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `;
        return next;
    }

    /**
     * Validates and persists a room command synchronously to SQLite first,
     * advancing and returning the monotonic room `revision`.
     */
    applyCommand(rawCommand: KolmoRoomCommand): { readonly revision: number; readonly command: KolmoRoomCommand } {
        this.initSchema();
        const command = KolmoRoomCommandSchema.parse(rawCommand);

        switch (command.kind) {
            case "c12:place": {
                const p = command.piece;
                this.sql`
                    INSERT INTO c12_pieces (id, kind, px, py, pz, yaw_step, owner_id, updated_at_ms)
                    VALUES (
                        ${p.id},
                        ${p.kind},
                        ${p.position[0]},
                        ${p.position[1]},
                        ${p.position[2]},
                        ${p.yawStep},
                        ${p.ownerId ?? null},
                        ${p.updatedAtMs}
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        kind = excluded.kind,
                        px = excluded.px,
                        py = excluded.py,
                        pz = excluded.pz,
                        yaw_step = excluded.yaw_step,
                        owner_id = excluded.owner_id,
                        updated_at_ms = excluded.updated_at_ms
                `;
                break;
            }
            case "c12:remove": {
                this.sql`DELETE FROM c12_pieces WHERE id = ${command.id}`;
                break;
            }
            case "part:upsert": {
                const pt = command.part;
                const w = pt.damageWords;
                this.sql`
                    INSERT INTO persistent_parts (
                        part_id, donor_vehicle_id, socket_name, damage_revision, owner_id, glb_key,
                        w0, w1, w2, w3, w4
                    ) VALUES (
                        ${pt.partId},
                        ${pt.donorVehicleId},
                        ${pt.socketName},
                        ${pt.damageRevision},
                        ${pt.ownerId},
                        ${pt.glbKey},
                        ${w[0] >>> 0},
                        ${w[1] >>> 0},
                        ${w[2] >>> 0},
                        ${w[3] >>> 0},
                        ${w[4] >>> 0}
                    )
                    ON CONFLICT(part_id) DO UPDATE SET
                        donor_vehicle_id = excluded.donor_vehicle_id,
                        socket_name = excluded.socket_name,
                        damage_revision = excluded.damage_revision,
                        owner_id = excluded.owner_id,
                        glb_key = excluded.glb_key,
                        w0 = excluded.w0,
                        w1 = excluded.w1,
                        w2 = excluded.w2,
                        w3 = excluded.w3,
                        w4 = excluded.w4
                `;
                break;
            }
            case "part:remove": {
                this.sql`DELETE FROM persistent_parts WHERE part_id = ${command.partId}`;
                break;
            }
            case "wire:upsert": {
                const json = serializeWireRule(command.rule);
                this.sql`
                    INSERT INTO wire_rules (id, json) VALUES (${command.rule.id}, ${json})
                    ON CONFLICT(id) DO UPDATE SET json = excluded.json
                `;
                break;
            }
            case "wire:remove": {
                this.sql`DELETE FROM wire_rules WHERE id = ${command.id}`;
                break;
            }
            case "meta:set": {
                if (command.key === REVISION_META_KEY) {
                    throw new Error(`Reserved room_meta key: ${REVISION_META_KEY}`);
                }
                this.sql`
                    INSERT INTO room_meta (key, value) VALUES (${command.key}, ${command.value})
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                `;
                break;
            }
        }

        const revision = this.bumpRevision();
        return { revision, command };
    }

    readSnapshot(roomId: string): KolmoRoomSnapshot {
        this.initSchema();
        const revision = this.readRevision();

        const pieceRows = this.sql<{
            id: string;
            kind: string;
            px: number;
            py: number;
            pz: number;
            yaw_step: number;
            owner_id: string | null;
            updated_at_ms: number;
        }>`SELECT id, kind, px, py, pz, yaw_step, owner_id, updated_at_ms FROM c12_pieces ORDER BY id ASC`;

        const c12Pieces: C12RoomPiece[] = pieceRows.map((r) => ({
            id: r.id,
            kind: r.kind,
            position: [Number(r.px), Number(r.py), Number(r.pz)],
            yawStep: Number(r.yaw_step),
            ...(r.owner_id ? { ownerId: r.owner_id } : {}),
            updatedAtMs: Number(r.updated_at_ms),
        }));

        const partRows = this.sql<{
            part_id: string;
            donor_vehicle_id: string;
            socket_name: string;
            damage_revision: number;
            owner_id: string;
            glb_key: string;
            w0: number;
            w1: number;
            w2: number;
            w3: number;
            w4: number;
        }>`
            SELECT part_id, donor_vehicle_id, socket_name, damage_revision, owner_id, glb_key,
                   w0, w1, w2, w3, w4
            FROM persistent_parts
            ORDER BY part_id ASC
        `;

        const persistentParts: PersistentPartRecord[] = partRows.map((r) => ({
            partId: r.part_id,
            donorVehicleId: r.donor_vehicle_id,
            socketName: r.socket_name,
            damageRevision: Number(r.damage_revision),
            ownerId: r.owner_id,
            glbKey: r.glb_key,
            damageWords: [
                Number(r.w0) >>> 0,
                Number(r.w1) >>> 0,
                Number(r.w2) >>> 0,
                Number(r.w3) >>> 0,
                Number(r.w4) >>> 0,
            ],
        }));

        const wireRows = this.sql<{ id: string; json: string }>`
            SELECT id, json FROM wire_rules ORDER BY id ASC
        `;
        const wireRules: WireRule[] = wireRows.map((r) => parseWireRule(JSON.parse(r.json)));

        const metaRows = this.sql<{ key: string; value: string }>`
            SELECT key, value FROM room_meta ORDER BY key ASC
        `;
        const meta: Record<string, string> = {};
        for (const r of metaRows) {
            if (r.key !== REVISION_META_KEY) {
                meta[r.key] = r.value;
            }
        }

        return {
            roomId,
            revision,
            c12Pieces,
            persistentParts,
            wireRules,
            meta,
        };
    }
}
