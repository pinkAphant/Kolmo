import { z } from "zod";
import type { WorldEdits, TerrainStroke } from "../worldEdits.ts";
import type { KolmoRoomClient } from "./roomClient.ts";

/**
 * One tombstone per generated object, including scenery outside the active window.
 * The existing c12:remove command deletes placed objects and cannot represent
 * a deleted procedural object in a late joiner's snapshot.
 */
export function syncWorldEdits(client: KolmoRoomClient, edits: WorldEdits) {
    const brush = z.strictObject({
        mode: z.literal("add"),
        radius: z.number().positive().max(256),
        value: z.number().min(-512).max(512),
        x: z.number().finite(),
        z: z.number().finite(),
    });
    const strokePrefix = "brush:" + edits.key + ".";
    const local = new WeakMap<TerrainStroke, string>();
    const prefix = "removed:" + edits.key + ".";
    const known = new Set<string>();
    function receive(key: string, value: string) {
        if (key.startsWith(strokePrefix)) {
            if (known.has(key)) return;
            if (value === "off") {
                edits.applyRemote(key, null);
                return;
            }
            let raw: unknown;
            try {
                raw = JSON.parse(value);
            } catch {
                return;
            }
            const result = brush.safeParse(raw);
            if (result.success) edits.applyRemote(key, result.data);
            return;
        }
        if (value !== "1" || !key.startsWith(prefix)) return;
        const id = key.slice("removed:".length);
        known.add(id);
        edits.remove(id);
    }
    function publish(id: string) {
        if (known.has(id)) return;
        known.add(id);
        client.setRoomMeta("removed:" + id, "1");
    }
    const stop = client.subscribe((event) => {
        if (event.type === "room:snapshot") {
            for (const [k, v] of Object.entries(event.snapshot.meta)) receive(k, v);
        } else if (event.type === "room:applied" && event.command.kind === "meta:set") {
            receive(event.command.key, event.command.value);
        }
    });
    for (const [k, v] of Object.entries(client.getSnapshot().meta)) receive(k, v);
    for (const id of edits.snapshot().removed) publish(id);
    const unsubscribe = edits.onRemove(publish);
    const stopBrush = edits.onSculpt((stroke, active) => {
        if (stroke.mode !== "add") return;
        let id = local.get(stroke);
        if (!id && !active) return;
        if (!id) {
            id = strokePrefix + crypto.randomUUID();
            local.set(stroke, id);
            known.add(id);
        }
        client.setRoomMeta(id, active ? JSON.stringify(stroke) : "off");
    });
    return () => {
        stop();
        unsubscribe();
        stopBrush();
    };
}
