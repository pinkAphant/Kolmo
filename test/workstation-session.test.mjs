import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeSession } from "../site/src/lineupStorage.ts";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const snap = id => ({ id, label: id, at: 0, compiler: "c", revision: { kind: "cad", document: {} } });
const entry = (id, ...log) => ({ id, name: id, decision: "unreviewed", rank: 0, log: log.map(snap), head: log.at(-1) });
const session = (...items) => ({ items, selected: items[0].id, compared: [], tool: "Edit" });

test("a stale tab cannot erase candidates or revisions saved by another", () => {
    const saved = session({ ...entry("a", "one", "two"), decision: "keep" }, entry("b", "one"));
    const merged = mergeSession(saved, session(entry("a", "one", "three")));
    assert.deepEqual(merged.items.map(i => i.id), ["a", "b"]);
    assert.deepEqual(merged.items[0].log.map(s => s.id), ["one", "two", "three"]);
    assert.equal(merged.items[0].head, "three", "the writing tab chooses its own current revision");
});

test("the first save needs nothing stored", () => {
    const first = session(entry("a", "one"));
    assert.deepEqual(mergeSession(undefined, first), first);
});
