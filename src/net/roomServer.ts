import { Server, routePartykitRequest, type Connection, type ConnectionContext, type WSMessage } from "partyserver";
import {
    KolmoRoomClientMessageSchema,
    type KolmoRoomServerMessage,
} from "./protocol.ts";
import { SqlRoomStore } from "./roomStore.ts";

/**
 * Hibernating Cloudflare Durable Object (`PartyServer` + synchronous DO SQLite)
 * persisting C12 world edits, `PersistentPart` donor parts, `WireRule` connections, and room metadata.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class KolmoRoom extends Server<any> {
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
    }

    override onConnect(connection: Connection, _ctx: ConnectionContext): void {
        if (this.name.startsWith("w1-") && Array.from(this.getConnections()).length > 8) {
            connection.send(JSON.stringify({ type: "room:error", error: "Crew full" }));
            connection.close(4008, "Crew full");
            return;
        }
        const snapshot = this.store.readSnapshot(this.name);
        const msg: KolmoRoomServerMessage = {
            type: "room:snapshot",
            snapshot,
        };
        connection.send(JSON.stringify(msg));
    }

    override onMessage(connection: Connection, message: WSMessage): void {
        const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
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
                parsedJson && typeof parsedJson === "object" && "reqId" in parsedJson && typeof parsedJson.reqId === "string"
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
        if (msg.type === "room:sync") {
            const snapshot = this.store.readSnapshot(this.name);
            const reply: KolmoRoomServerMessage = { type: "room:snapshot", snapshot };
            connection.send(JSON.stringify(reply));
            return;
        }

        if (msg.type === "peer:pose") {
            const relay: KolmoRoomServerMessage = {
                type: "peer:pose",
                pose: { ...msg.pose, peerId: connection.id },
            };
            this.broadcast(JSON.stringify(relay), [connection.id]);
            return;
        }

        try {
            // Persist synchronously to Durable Object SQLite FIRST, then broadcast
            const { revision, command } = this.store.applyCommand(msg.command);
            const applied: KolmoRoomServerMessage = {
                type: "room:applied",
                revision,
                actorId: connection.id,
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

export async function routeKolmoPartyRequest(request: Request, env: Record<string, unknown>): Promise<Response | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return await routePartykitRequest(request, env as any, { cors: true });
}
