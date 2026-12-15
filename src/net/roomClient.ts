import PartySocket from "partysocket";
import type { World } from "koota";
import type { WireRule } from "../authoring/index.ts";
import {
    removePersistentPart,
    restorePersistentParts,
    serializePersistentParts,
    type PersistentPartRecord,
} from "../ecs/headless.ts";
import {
    KolmoRoomCommandSchema,
    type C12RoomPiece,
    type KolmoRoomCommand,
    type KolmoRoomServerMessage,
    type KolmoRoomSnapshot,
    type PeerPose,
} from "./protocol.ts";

export type KolmoRoomMode = "solo" | "coop";

export interface KolmoRoomClientOptions {
    readonly roomId: string;
    readonly mode?: KolmoRoomMode;
    /**
     * Explicit PartyServer host (e.g. `"localhost:8787"` or `"my-game.workers.dev"`).
     * In `"coop"` mode, resolved from `host`, `VITE_KOLMO_ROOM_HOST`, `KOLMO_ROOM_HOST`, or browser `window.location.host`.
     * Fails loud if `"coop"` is requested without a configured or same-origin host.
     */
    readonly host?: string;
    readonly party?: string;
    readonly protocol?: "ws" | "wss";
    readonly WebSocket?: typeof globalThis.WebSocket;
    readonly world?: World;
}

export type KolmoRoomListener = (event: KolmoRoomServerMessage, state: KolmoRoomSnapshot) => void;

function resolveCoopHost(explicitHost?: string): string {
    if (explicitHost && explicitHost.trim()) return explicitHost.trim();
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
    const envHost =
        (procEnv?.KOLMO_ROOM_HOST?.trim() || undefined) ??
        (metaEnv?.VITE_KOLMO_ROOM_HOST?.trim() || undefined);
    if (envHost) return envHost;
    if (typeof window !== "undefined" && window.location?.host) {
        return window.location.host;
    }
    throw new Error(
        "Missing required PartyServer host for co-op mode: pass `host` or configure VITE_KOLMO_ROOM_HOST / KOLMO_ROOM_HOST.",
    );
}

/**
 * Unified typed room command bus running identical state transitions in `"solo"` (zero-latency in-memory loopback)
 * and `"coop"` (`PartySocket` over Cloudflare Durable Objects SQLite `KolmoRoom`).
 */
export class KolmoRoomClient {
    readonly roomId: string;
    readonly mode: KolmoRoomMode;
    private readonly party: string;
    private readonly world?: World;
    private readonly listeners = new Set<KolmoRoomListener>();
    private socket: PartySocket | null = null;
    private reqSeq = 0;

    private revision = 0;
    // Peer poses arrive independently of persistent edits. Reuse their immutable snapshot.
    private snapshot?: KolmoRoomSnapshot;
    private readonly c12Map = new Map<string, C12RoomPiece>();
    private readonly partMap = new Map<string, PersistentPartRecord>();
    private readonly wireMap = new Map<string, WireRule>();
    private readonly metaMap = new Map<string, string>();
    private readonly peers = new Map<string, PeerPose>();

    constructor(options: KolmoRoomClientOptions) {
        const cleanRoom = options.roomId.trim();
        if (!cleanRoom) {
            throw new Error("KolmoRoomClient requires a non-empty roomId");
        }
        this.roomId = cleanRoom;
        this.mode = options.mode ?? "solo";
        this.party = options.party ?? "kolmo-room";
        this.world = options.world;

        if (this.mode === "coop") {
            const host = resolveCoopHost(options.host);
            this.socket = new PartySocket({
                host,
                party: this.party,
                room: this.roomId,
                ...(options.protocol ? { protocol: options.protocol } : {}),
                ...(options.WebSocket ? { WebSocket: options.WebSocket } : {}),
            });
            this.socket.addEventListener("message", (ev) => {
                if (typeof ev.data !== "string") return;
                let msg: KolmoRoomServerMessage;
                try {
                    msg = JSON.parse(ev.data) as KolmoRoomServerMessage;
                } catch {
                    return;
                }
                this.handleServerMessage(msg);
            });
        }
    }

    getSnapshot(): KolmoRoomSnapshot {
        if (this.snapshot) return this.snapshot;
        const meta: Record<string, string> = {};
        for (const [k, v] of [...this.metaMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            meta[k] = v;
        }
        return this.snapshot = {
            roomId: this.roomId,
            revision: this.revision,
            c12Pieces: [...this.c12Map.values()].sort((a, b) => a.id.localeCompare(b.id)),
            persistentParts: [...this.partMap.values()].sort((a, b) => a.partId.localeCompare(b.partId)),
            wireRules: [...this.wireMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
            meta,
        };
    }

    /** Consume the latest pose per peer for the simulation tick. */
    *drainPeerPoses() {
        for (const [id, pose] of this.pendingPoses) {
            this.pendingPoses.delete(id);
            yield [id, pose] as const;
        }
    }

    private readonly pendingPoses = new Map<string, PeerPose>();

    getPeers(): ReadonlyMap<string, PeerPose> {
        return this.peers;
    }

    subscribe(listener: KolmoRoomListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private applyCommandLocally(command: KolmoRoomCommand, nextRevision: number): void {
        this.snapshot = undefined;
        switch (command.kind) {
            case "c12:place":
                this.c12Map.set(command.piece.id, command.piece);
                break;
            case "c12:remove":
                this.c12Map.delete(command.id);
                break;
            case "part:upsert":
                this.partMap.set(command.part.partId, command.part);
                if (this.world) restorePersistentParts(this.world, [command.part]);
                break;
            case "part:remove":
                this.partMap.delete(command.partId);
                if (this.world) removePersistentPart(this.world, command.partId);
                break;
            case "wire:upsert":
                this.wireMap.set(command.rule.id, command.rule);
                break;
            case "wire:remove":
                this.wireMap.delete(command.id);
                break;
            case "meta:set":
                this.metaMap.set(command.key, command.value);
                break;
        }
        this.revision = nextRevision;
    }

    private handleServerMessage(msg: KolmoRoomServerMessage): void {
        if (msg.type === "room:snapshot") {
            this.snapshot = undefined;
            this.c12Map.clear();
            this.partMap.clear();
            this.wireMap.clear();
            this.metaMap.clear();
            for (const p of msg.snapshot.c12Pieces) this.c12Map.set(p.id, p);
            for (const pt of msg.snapshot.persistentParts) this.partMap.set(pt.partId, pt);
            for (const w of msg.snapshot.wireRules) this.wireMap.set(w.id, w);
            for (const [k, v] of Object.entries(msg.snapshot.meta)) this.metaMap.set(k, v);
            this.revision = msg.snapshot.revision;
            if (this.world) {
                const incomingIds = new Set(msg.snapshot.persistentParts.map((pt) => pt.partId));
                for (const existing of serializePersistentParts(this.world)) {
                    if (!incomingIds.has(existing.partId)) {
                        removePersistentPart(this.world, existing.partId);
                    }
                }
                if (msg.snapshot.persistentParts.length > 0) {
                    restorePersistentParts(this.world, msg.snapshot.persistentParts);
                }
            }
        } else if (msg.type === "room:applied") {
            if (msg.revision > this.revision) {
                this.applyCommandLocally(msg.command, msg.revision);
            }
        } else if (msg.type === "peer:pose") {
            this.peers.set(msg.pose.peerId, msg.pose);
            this.pendingPoses.set(msg.pose.peerId, msg.pose);
        }

        const snap = this.getSnapshot();
        for (const listener of this.listeners) {
            listener(msg, snap);
        }
    }

    dispatch(rawCommand: KolmoRoomCommand): string {
        const command = KolmoRoomCommandSchema.parse(rawCommand);
        const reqId = `req_${++this.reqSeq}`;
        if (this.mode === "solo") {
            const nextRev = this.revision + 1;
            this.applyCommandLocally(command, nextRev);
            const applied: KolmoRoomServerMessage = {
                type: "room:applied",
                revision: nextRev,
                actorId: "local",
                reqId,
                command,
            };
            const snap = this.getSnapshot();
            for (const listener of this.listeners) {
                listener(applied, snap);
            }
            return reqId;
        }
        if (!this.socket) {
            throw new Error("KolmoRoomClient socket is closed");
        }
        this.socket.send(JSON.stringify({ type: "room:command", reqId, command }));
        return reqId;
    }

    placeC12Piece(piece: C12RoomPiece): string {
        return this.dispatch({ kind: "c12:place", piece });
    }

    removeC12Piece(id: string): string {
        return this.dispatch({ kind: "c12:remove", id });
    }

    upsertPersistentPart(part: PersistentPartRecord): string {
        return this.dispatch({ kind: "part:upsert", part });
    }

    removePersistentPart(partId: string): string {
        return this.dispatch({ kind: "part:remove", partId });
    }

    upsertWireRule(rule: WireRule): string {
        return this.dispatch({ kind: "wire:upsert", rule });
    }

    removeWireRule(id: string): string {
        return this.dispatch({ kind: "wire:remove", id });
    }

    setRoomMeta(key: string, value: string): string {
        return this.dispatch({ kind: "meta:set", key, value });
    }

    sendPeerPose(pose: PeerPose): void {
        if (this.mode === "coop" && this.socket) {
            this.socket.send(JSON.stringify({ type: "peer:pose", pose }));
        }
    }

    requestSync(): void {
        if (this.mode === "coop" && this.socket) {
            this.socket.send(JSON.stringify({ type: "room:sync" }));
        }
    }

    applySnapshotToWorld(targetWorld: World): void {
        const incomingIds = new Set(this.partMap.keys());
        for (const existing of serializePersistentParts(targetWorld)) {
            if (!incomingIds.has(existing.partId)) {
                removePersistentPart(targetWorld, existing.partId);
            }
        }
        const parts = [...this.partMap.values()];
        if (parts.length > 0) {
            restorePersistentParts(targetWorld, parts);
        }
    }

    close(): void {
        if (this.socket) {
            this.socket.close();
            this.socket = null;
        }
        this.listeners.clear();
    }
}
