import { createAdded, createChanged, createRemoved, relation, trait, type Entity, type World } from "koota";
import type { C12RoomPiece } from "../net/protocol.ts";
import { foundationOf, type Item } from "../net/workshop.ts";
import { PilotLink } from "./traits.ts";
export const MountedOn = relation({ exclusive: true });
export const StoredIn = relation({ exclusive: true });
export const SnappedTo = relation({ exclusive: true });
export const SeatedIn = PilotLink;
export const FieldItem = trait({ id: "", version: 0, fuel: 0 });
export const FieldVitals = trait({ health: 100, stamina: 100 });
export const Powertrain = trait({ powered: true });

/** Keep entity identity across snapshots and change only edges affected by a room edit. */
export function fieldGraph(world: World) {
    const nodes = new Map<string, Entity>();
    const parts = new Map<string, Entity>();
    const Added = createAdded(),
        Changed = createChanged(),
        Removed = createRemoved();
    const read = () => ({
        added: world.query(Added(FieldItem)),
        removed: world.query(Removed(FieldItem)),
        changed: world.query(Changed(FieldItem)),
    });
    read();
    function node(key: string) {
        let e = nodes.get(key);
        if (!e?.isAlive()) {
            e = world.spawn();
            nodes.set(key, e);
        }
        return e;
    }
    return {
        sync(items: Map<string, Item>, pieces: readonly C12RoomPiece[]) {
            const keep = new Set(["terrain", "sedan", "pickup"]);
            for (const p of pieces) {
                keep.add(p.id);
                const parent = node(foundationOf(p.id) === p.id ? "terrain" : foundationOf(p.id));
                const entity = node(p.id);
                if (!entity.has(SnappedTo(parent))) entity.add(SnappedTo(parent));
            }
            for (const [id, entity] of nodes)
                if (!keep.has(id)) {
                    entity.destroy();
                    nodes.delete(id);
                }
            for (const [id, entity] of parts)
                if (!items.has(id)) {
                    entity.destroy();
                    parts.delete(id);
                }
            for (const [id, item] of items) {
                const { version, fuel, location: l } = item;
                let e = parts.get(id);
                if (!e) {
                    e = world.spawn(FieldItem({ id, version, fuel }));
                    parts.set(id, e);
                } else {
                    if (e.get(FieldItem)?.version === version) continue;
                    e.set(FieldItem, { id, version, fuel });
                    for (const rel of [MountedOn, StoredIn]) {
                        const target = e.targetFor(rel);
                        if (target !== undefined) e.remove(rel(target));
                    }
                }
                if (l.at === "mounted") e.add(MountedOn(node(l.car)));
                if (l.at === "stored") e.add(StoredIn(node(l.container)));
            }
            return read();
        },
        parts,
        nodes,
        dispose() {
            for (const map of [parts, nodes]) {
                for (const e of map.values()) if (e.isAlive()) e.destroy();
                map.clear();
            }
        },
    };
}
