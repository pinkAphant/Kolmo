// Run against a local site preview. This creates an isolated room in the local SQLite store.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { compileSeededWorld, createWorldEdits } from "../src/world.ts";
import { KolmoRoomClient, syncWorldEdits } from "../src/net/index.ts";

const plan = compileSeededWorld({ seed: "crew", islandDiameterM: 1500 });
const roomId = plan.key + "-" + crypto.randomUUID();
const host = "127.0.0.1:" + (process.env.PORT || "4173");
const peers = [];

async function waitFor(predicate, label) {
    const deadline = Date.now() + 8000;
    while (!predicate()) {
        if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label);
        await delay(20);
    }
}

async function join() {
    const client = new KolmoRoomClient({ roomId, mode: "coop", host, protocol: "ws" });
    const edits = createWorldEdits(plan.key);
    const peer = { client, edits, stop: syncWorldEdits(client, edits) };
    peers.push(peer);
    let reply;
    const off = client.subscribe(event => {
        if (event.type === "room:snapshot" || event.type === "room:error") reply = event;
    });
    await waitFor(() => reply, "room admission on " + host);
    off();
    return reply;
}

try {
    for (let i = 0; i < 8; i++) assert.equal((await join()).type, "room:snapshot");
    assert.deepEqual(await join(), { type: "room:error", error: "Crew full" });
    const extra = peers.pop();
    extra.stop();
    extra.client.close();
    for (const [i, { client }] of peers.entries()) {
        client.sendPeerPose({ peerId: "local", position: [i, 1, 0], quaternion: [0, 0, 0, 1], vehicleId: null });
    }
    await waitFor(() => peers.every(p => p.client.getPeers().size === 7), "seven unique remote poses per client");
    for (const [i, { client }] of peers.entries()) {
        const positions = [...client.drainPeerPoses()].map(([, pose]) => pose.position[0]).sort();
        assert.deepEqual(positions, peers.map((_, j) => j).filter(j => j !== i));
    }
    const span = plan.deck.spans[0].id;
    peers[0].edits.remove(span);
    peers[1].edits.sculpt({ mode: "add", x: plan.highway, z: 0, radius: 14, value: 2 });
    await waitFor(() => peers.every(p => p.client.getSnapshot().revision === 2), "two committed edits");
    const expected = peers[0].edits.snapshot();
    assert.deepEqual(expected.removed, [span]);
    assert.equal(expected.terrain.length, 1);
    for (const peer of peers) assert.deepEqual(peer.edits.snapshot(), expected);
    for (const peer of peers) {
        peer.stop();
        peer.client.close();
    }
    peers.length = 0;
    assert.equal((await join()).type, "room:snapshot");
    assert.deepEqual(peers[0].edits.snapshot(), expected);
    console.log("Eight clients exchanged poses and edits, the ninth was refused, and a new client recovered both edits.");
} finally {
    for (const peer of peers) {
        peer.stop();
        peer.client.close();
    }
}
