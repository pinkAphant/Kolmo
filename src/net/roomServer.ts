import { nearPump } from "./route.ts";
import { itemsFor, cars, parkedSchema, decode, fieldPosition } from "./workshop.ts";
import { Server, routePartykitRequest, type Connection, type ConnectionContext, type WSMessage } from "partyserver";
import {
    KolmoRoomClientMessageSchema,
    PeerPoseSchema,
    type KolmoRoomServerMessage,
    type PeerPose,
} from "./protocol.ts";
import { SqlRoomStore } from "./roomStore.ts";

export const DEFAULT_ALLOWED_ROOMS: readonly string[] = Object.freeze(["world"]);
const VERIFIED_OWNER_HEADER = "x-kolmo-verified-owner";

export interface RouteKolmoPartyOptions {
    /** Allowed room names (`default: world and valid w1- crew codes`) checked via PartyServer `onBeforeConnect`/`onBeforeRequest` before waking any DO. */
    readonly allowedRooms?: readonly string[] | "*";
    /** Optional host Worker auth hook (e.g. Clerk, Better Auth, Cloudflare Access) returning a verified user ID. */
    readonly authenticate?: (request: Request) => string | null | undefined | Promise<string | null | undefined>;
}

interface ConnectionOwnerState {
    readonly ownerId: string;
    readonly mayResume?: boolean;
    readonly peerId?: string;
    readonly pose?: PeerPose;
}

/**
 * Hibernating Cloudflare Durable Object (`PartyServer` + synchronous DO SQLite)
 * persisting C12 world edits, `PersistentPart` donor parts, `WireRule` connections, and room metadata.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class KolmoRoom extends Server<any> {
    // Preserve the PartyServer constructor's state type in the Node library build.
    declare protected readonly ctx: ConstructorParameters<typeof Server>[0];
    static override options = {
        hibernate: true,
    };

    private _store: SqlRoomStore | null = null;

    private get store(): SqlRoomStore {
        if (!this._store) {
            this._store = new SqlRoomStore(this.sql.bind(this));
        }
        return this._store;
    }

    override onStart(): void {
        this.store.initSchema();
        // A cold Durable Object can outlive a browser crash. Hibernated sockets keep
        // their attachments, so only reclaim claims whose connection is really gone.
        const live = new Set<string>();
        for (const c of this.getConnections<ConnectionOwnerState>()) if (c.state?.peerId) live.add(c.state.peerId);
        const snapshot = this.store.readSnapshot(this.name);
        for (const car of cars) {
            const key = "shop/park/" + car;
            const saved = decode(parkedSchema, snapshot.meta[key]);
            if (saved?.driver && !live.has(saved.driver))
                this.store.applyCommand({ kind: "meta:set", key, value: JSON.stringify({ ...saved, driver: null }) });
        }
        for (const [id, i] of itemsFor(snapshot.meta)) {
            const l = i.location;
            if (l.at === "held" && !live.has(l.by))
                this.store.applyCommand(
                    { kind: "workshop", action: { op: "drop", id, version: i.version, position: l.position } },
                    l.by,
                );
        }
    }

    override onConnect(connection: Connection, ctx: ConnectionContext): void {
        if (this.name.startsWith("w1-") && Array.from(this.getConnections()).length > 8) {
            connection.send(JSON.stringify({ type: "room:error", error: "Crew full" }));
            connection.close(4008, "Crew full");
            return;
        }
        // Never use client-controlled `connection.id` (`?_pk=`) for ownership; use host-verified identity or a server UUID
        const verified = ctx?.request?.headers.get(VERIFIED_OWNER_HEADER)?.trim();
        const ownerId = verified && verified.length > 0 ? verified : `peer_${crypto.randomUUID()}`;
        const peerId = `peer_${crypto.randomUUID()}`;
        connection.setState({ ownerId, peerId, mayResume: !verified } satisfies ConnectionOwnerState);

        const snapshot = this.store.readSnapshot(this.name);
        const msg: KolmoRoomServerMessage = {
            type: "room:snapshot",
            snapshot,
            selfId: peerId,
        };
        connection.send(JSON.stringify(msg));
        // Replay the latest poses so a new arrival can see stationary peers.
        for (const peer of this.getConnections<ConnectionOwnerState>()) {
            if (peer.id === connection.id) continue;
            const pose = PeerPoseSchema.safeParse(peer.state?.pose);
            if (pose.success)
                connection.send(
                    JSON.stringify({ type: "peer:pose", pose: pose.data } satisfies KolmoRoomServerMessage),
                );
        }
    }

    private saveVehicle(pose: PeerPose, driver: string | null) {
        if (!cars.some((id) => pose.vehicleId === id) || !fieldPosition.safeParse(pose.position).success) return;
        const applied = this.store.applyCommand({
            kind: "meta:set",
            key: "shop/park/" + pose.vehicleId,
            value: JSON.stringify({ position: pose.position, quaternion: pose.quaternion, driver }),
        });
        this.broadcast(JSON.stringify({ type: "room:applied", actorId: "world", ...applied }));
    }

    override onClose(connection: Connection): void {
        const state = connection.state as ConnectionOwnerState | null;
        const peerId = state?.peerId ?? state?.ownerId;
        if (state?.pose?.vehicleId) this.saveVehicle(state.pose, null);
        if (peerId) {
            for (const [id, part] of itemsFor(this.store.readSnapshot(this.name).meta)) {
                const l = part.location;
                if (l.at !== "held" || l.by !== peerId) continue;
                const at = state?.pose && !state.pose.vehicleId && fieldPosition.safeParse(state.pose.position).success
                    ? state.pose.position : l.position;
                const applied = this.store.applyCommand(
                    { kind: "workshop", action: { op: "drop", id, version: part.version, position: at } },
                    peerId,
                );
                this.broadcast(JSON.stringify({ type: "room:applied", actorId: peerId, ...applied }));
            }
        }
        if (peerId)
            this.broadcast(JSON.stringify({ type: "peer:left", peerId } satisfies KolmoRoomServerMessage), [
                connection.id,
            ]);
    }

    private resolveOwnerId(connection: Connection): string {
        const st = connection.state as Partial<ConnectionOwnerState> | null | undefined;
        if (st && typeof st.ownerId === "string" && st.ownerId.length > 0) {
            return st.ownerId;
        }
        const fallback = `peer_${crypto.randomUUID()}`;
        connection.setState({ ownerId: fallback } satisfies ConnectionOwnerState);
        return fallback;
    }

    override async onMessage(connection: Connection, message: WSMessage): Promise<void> {
        const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
        if (raw.length > 100000) {
            connection.close(1009, "Room message too large");
            return;
        }
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(raw);
        } catch {
            const errMsg: KolmoRoomServerMessage = {
                type: "room:error",
                error: "Invalid JSON room message",
            };
            connection.send(JSON.stringify(errMsg));
            return;
        }

        const checked = KolmoRoomClientMessageSchema.safeParse(parsedJson);
        if (!checked.success) {
            const reqId =
                parsedJson &&
                typeof parsedJson === "object" &&
                "reqId" in parsedJson &&
                typeof parsedJson.reqId === "string"
                    ? parsedJson.reqId
                    : undefined;
            const errMsg: KolmoRoomServerMessage = {
                type: "room:error",
                ...(reqId ? { reqId } : {}),
                error: checked.error.issues.map((i) => i.message).join("; "),
            };
            connection.send(JSON.stringify(errMsg));
            return;
        }

        const msg = checked.data;
        const initial = connection.state as ConnectionOwnerState | null;
        if (initial?.mayResume) {
            connection.setState({ ...initial, mayResume: false });
            if (msg.type === "room:resume") {
                // The public owner ID cannot be reused as a resume key. Keep the
                // private UUID out of URLs, attachments, snapshots and broadcasts.
                await this.ctx.blockConcurrencyWhile(async () => {
                    const bytes = new TextEncoder().encode(JSON.stringify([this.name, msg.key]));
                    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
                    const ownerId = "builder_" + Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
                    connection.setState({ ownerId, peerId: initial.peerId });
                });
            }
        }
        // A verified host identity always takes precedence. Older clients can
        // continue with their connection-scoped owner by skipping this frame.
        if (msg.type === "room:resume") return;
        if (msg.type === "room:sync") {
            const snapshot = this.store.readSnapshot(this.name);
            const reply: KolmoRoomServerMessage = { type: "room:snapshot", snapshot };
            connection.send(JSON.stringify(reply));
            return;
        }

        const ownerId = this.resolveOwnerId(connection);

        if (msg.type === "peer:pose") {
            const state = connection.state as ConnectionOwnerState | null;
            const peerId = state?.peerId ?? ownerId;
            const pose = { ...msg.pose, peerId };
            if (
                cars.some((id) => id === pose.vehicleId) &&
                ((pose.templateId && pose.vehicleId !== pose.templateId) ||
                    !fieldPosition.safeParse(pose.position).success)
            ) {
                connection.send(JSON.stringify({ type: "room:error", error: "Invalid vehicle pose" }));
                return;
            }
            if (pose.vehicleId && state?.pose?.vehicleId !== pose.vehicleId) {
                for (const other of this.getConnections<ConnectionOwnerState>()) {
                    if (other.state?.peerId !== peerId && other.state?.pose?.vehicleId === pose.vehicleId) {
                        connection.send(JSON.stringify({ type: "room:error", error: "Driver seat occupied" }));
                        return;
                    }
                }
            }
            if (state?.pose?.vehicleId !== pose.vehicleId) {
                if (state?.pose?.vehicleId) this.saveVehicle(state.pose, null);
                if (pose.vehicleId) this.saveVehicle(pose, peerId);
            }
            // Keep the hibernation attachment bounded, including PartyServer metadata.
            const cached =
                new TextEncoder().encode(JSON.stringify(pose)).length < 1400 ? pose : { ...pose, wheels: undefined };
            connection.setState({ ownerId, peerId, pose: cached } satisfies ConnectionOwnerState);
            const relay: KolmoRoomServerMessage = {
                type: "peer:pose",
                pose,
            };
            this.broadcast(JSON.stringify(relay), [connection.id]);
            return;
        }

        try {
            // Persist synchronously to Durable Object SQLite FIRST with server-enforced ownerId, then broadcast
            const state = connection.state as ConnectionOwnerState;
            if (msg.command.kind === "workshop") {
                const action = msg.command.action;
                if (action.op === "burn" && !state.pose?.vehicleId) throw Error("Driver required");
                if (action.op === "refuel" && (!state.pose?.vehicleId || !nearPump(state.pose.position)))
                    throw Error("Pull up beside a fuel pump");
                if (action.op === "drop" || action.op === "grab") {
                    const at = state.pose?.position;
                    if (
                        !at ||
                        state.pose?.vehicleId ||
                        Math.hypot(at[0] - action.position[0], at[1] - action.position[1], at[2] - action.position[2]) >
                            6
                    )
                        throw Error("Out of reach");
                }
            }
            if (msg.command.kind === "c12:place" && msg.command.piece.id.startsWith("plot/")) {
                const at = state.pose?.position,
                    [x, y, z] = msg.command.piece.position;
                if (!at || state.pose?.vehicleId || Math.hypot(at[0] - x, at[1] - y, at[2] - z) > 12)
                    throw Error("Out of reach");
            }
            const author = msg.command.kind === "workshop" ? (state.peerId ?? ownerId) : ownerId;
            const { revision, command } = this.store.applyCommand(msg.command, author);
            const applied: KolmoRoomServerMessage = {
                type: "room:applied",
                revision,
                actorId: state.peerId ?? author,
                ...(msg.reqId ? { reqId: msg.reqId } : {}),
                command,
            };
            this.broadcast(JSON.stringify(applied));
        } catch (err) {
            const errMsg: KolmoRoomServerMessage = {
                type: "room:error",
                ...(msg.reqId ? { reqId: msg.reqId } : {}),
                error: err instanceof Error ? err.message : String(err),
            };
            connection.send(JSON.stringify(errMsg));
        }
    }

    override onRequest(_request: Request): Response {
        const snapshot = this.store.readSnapshot(this.name);
        return new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
            },
        });
    }
}

export async function routeKolmoPartyRequest(
    request: Request,
    env: Record<string, unknown>,
    options: RouteKolmoPartyOptions = {},
): Promise<Response | null> {
    const allowed = options.allowedRooms ?? DEFAULT_ALLOWED_ROOMS;
    const gate = async (req: Request, lobby: { name: string }): Promise<Request | Response> => {
        const isCrewRoom = /^w1-[a-z0-9]{4,48}$/.test(lobby.name);
        const permitted =
            allowed === DEFAULT_ALLOWED_ROOMS
                ? allowed.includes(lobby.name) || isCrewRoom
                : allowed === "*" || allowed.includes(lobby.name);
        if (!permitted) {
            return new Response(JSON.stringify({ ok: false, error: "not_found" }), {
                status: 404,
                headers: { "content-type": "application/json; charset=utf-8" },
            });
        }
        const headers = new Headers(req.headers);
        headers.delete(VERIFIED_OWNER_HEADER);
        if (options.authenticate) {
            const userId = (await options.authenticate(req))?.trim();
            if (userId) headers.set(VERIFIED_OWNER_HEADER, userId);
        }
        const url = new URL(req.url);
        if (headers.get("upgrade")?.toLowerCase() === "websocket") url.searchParams.set("_pk", crypto.randomUUID());
        return new Request(url, new Request(req, { headers }));
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return await routePartykitRequest(request, env as any, {
        cors: true,
        onBeforeConnect: gate,
        onBeforeRequest: gate,
    });
}
