import assert from "node:assert/strict";
import test from "node:test";
import { worldSockets, edgeSpan, latticePose, poseFromJSON, poseToJSON } from "@khr3/c12";
import {
    EMPTY_WORLD, ROADWAY_SOCKET, addPad, addProp, addRoad, bulldoze, propAt, commit, drawRoad, groundPose, nearestFreeSocket, padAt,
    parseWorld, redo, roadAt, roadOf, snapToModule, socketPoint, startHistory, undo, worldNetwork,
} from "../site/src/worldEditor.ts";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
/** A Street pad record at (x, z) meters on the 0.25 m lattice. */
const padRecord = (id, x, z, yaw = 0) => ({ id, pose: poseToJSON(latticePose(x * 4, z * 4, yaw)) });

test("a road drawn on open ground plants two Street pads and joins their facing sockets", () => {
    const edit = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    assert.ok(edit.ok, edit.reason);
    const { doc } = edit;
    assert.equal(doc.pads.length, 2);
    assert.equal(doc.roads.length, 1);
    const [road] = doc.roads;
    const spline = roadOf(doc, road);
    // The spline starts on the first pad's edge and ends on the second pad's edge, 27 m apart.
    near(spline.length, 27);
    const [sx, , sz] = socketPoint(doc, road.from), [ex, , ez] = socketPoint(doc, road.to);
    near(spline.at(0).pos[0], sx); near(spline.at(0).pos[2], sz);
    near(spline.at(spline.length).pos[0], ex); near(spline.at(spline.length).pos[2], ez);
    // Planted pads join through the roadway end (local +X), and the opposite end carries the road on.
    assert.equal(road.from.socket, ROADWAY_SOCKET);
    assert.equal(road.to.socket, ROADWAY_SOCKET);
    near(socketPoint(doc, { pad: road.to.pad, socket: (road.to.socket + 2) % 4 })[2], 31.5);
    // Pavement width matches the c12 module edge it plugs into.
    const span = edgeSpan(worldSockets("Street", poseFromJSON(doc.pads[0].pose))[road.from.socket]);
    near(spline.at(0).halfWidth * 2, Math.hypot(span[1][0] - span[0][0], span[1][2] - span[0][2]));
});

test("a road can curve into a side socket of an existing pad", () => {
    const base = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    const side = nearestFreeSocket(base.doc, 1.5, 0);
    assert.deepEqual(side, { pad: "pad1", socket: 2 }); // pad1 turned to yaw 9, so its socket 2 faces +X
    const edit = drawRoad(base.doc, { ground: [21, 12] }, { socket: side });
    assert.ok(edit.ok, edit.reason);
    assert.ok(roadOf(edit.doc, edit.doc.roads[1]).length > 15);
    assert.equal(nearestFreeSocket(edit.doc, 1.5, 0), null);
});

test("roads and pads refuse to overlap", () => {
    const { doc } = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    assert.equal(drawRoad(doc, { ground: [30, 15] }, { ground: [-30, 15] }).reason, "it crosses another road");
    assert.equal(addPad(doc, groundPose(0, 15)).reason, "a road already runs there");
    assert.equal(addPad(doc, groundPose(0, 0)).reason, "a Street already stands there");
    const used = { pad: "pad1", socket: ROADWAY_SOCKET };
    assert.equal(addRoad(doc, used, { pad: "pad2", socket: 2 }).reason, "that socket already has a road");
});

test("hit tests, bulldozing and the merged network", () => {
    const { doc } = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    assert.equal(roadAt(doc, 0, 15), "road3");
    assert.equal(padAt(doc, 0.5, 0.5), "pad1");
    assert.equal(padAt(doc, 9, 9), null);
    assert.deepEqual(worldNetwork(doc).heightsAt(0, 15), [0]);
    assert.equal(bulldoze(doc, { road: "road3" }).roads.length, 0);
    const cleared = bulldoze(doc, { pad: "pad2" });
    assert.equal(cleared.pads.length, 1);
    assert.equal(cleared.roads.length, 0);
});

test("ground pads snap to the 3 m grid and turn in 30° steps to face the other end", () => {
    const pose = groundPose(10.2, -4.4, [10.2 + 10, -4.4 + 10]);
    // The pad snaps to (9, -3); its target sits 52.5° off +Z, so the roadway socket faces 60° (yaw 2)
    // and the pad itself turns 3 steps less, to yaw 11.
    assert.equal(pose.yaw, 11);
    assert.equal(worldSockets("Street", pose)[ROADWAY_SOCKET].yaw, 2);
    assert.equal(snapToModule(10.2), 9);
    assert.equal(snapToModule(-4.4), -3);
});

test("undo, redo and the saved document round-trip", () => {
    const edit = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    let h = commit(startHistory(), edit.doc);
    h = undo(h);
    assert.equal(h.doc.roads.length, 0);
    h = redo(h);
    assert.equal(h.doc.roads.length, 1);
    const back = parseWorld(JSON.stringify(h.doc));
    assert.equal(roadOf(back, back.roads[0]).length, roadOf(h.doc, h.doc.roads[0]).length);
    assert.throws(() => parseWorld("{}"), TypeError);
});

test("parseWorld rejects documents that are only shaped like a world", () => {
    const { doc } = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    const saved = JSON.parse(JSON.stringify(doc));
    const broken = (change) => { const copy = structuredClone(saved); change(copy); return JSON.stringify(copy); };
    assert.deepEqual(parseWorld(JSON.stringify(saved)), saved);
    const cases = [
        ["{", /not JSON/],
        [broken(d => { delete d.pads[0].id; }), /a pad needs a string id/],
        [broken(d => { d.pads[1].id = d.pads[0].id; }), /duplicate id pad1/],
        [broken(d => { d.pads[0].pose = [[["x"]], 0]; }), /invalid pose/],
        [broken(d => { d.roads.push({ ...d.roads[0] }); }), /duplicate id road3/],
        [broken(d => { d.roads[0].to.pad = "pad99"; }), /missing pad/],
        [broken(d => { d.roads[0].from.socket = 4; }), /sockets 0 to 3/],
        [broken(d => { d.roads[0].from.socket = 0.5; }), /sockets 0 to 3/],
        [broken(d => { d.roads.push({ id: "road9", from: d.roads[0].from, to: { pad: "pad2", socket: 0 } }); d.next = 10; }), /has two roads/],
        [broken(d => { d.pads[1].pose = d.pads[0].pose; }), /can't be routed/],
        [broken(d => { d.next = 3; }), /next must be greater than 3/],
        [broken(d => { d.next = 4.5; }), /safe integer/],
    ];
    for (const [json, message] of cases) assert.throws(() => parseWorld(json), { name: "TypeError", message });
});

test("routing failures read as plain reasons", () => {
    const pads = (x, z) => ({ pads: [padRecord("pad1", 0, 0), padRecord("pad2", x, z)], roads: [], next: 3 });
    // Two pads sharing an edge: the socket centers coincide.
    assert.equal(addRoad(pads(3, 0), { pad: "pad1", socket: 1 }, { pad: "pad2", socket: 3 }).reason, "the ends are too close");
    // @khr3/roads finds no viable route for a U-turn into the far side of a pad 1 m away.
    assert.equal(addRoad(pads(4, 0), { pad: "pad1", socket: 1 }, { pad: "pad2", socket: 1 }).reason,
        "the turn is too tight, move the end further away");
    assert.ok(addRoad(pads(4, 0), { pad: "pad1", socket: 1 }, { pad: "pad2", socket: 3 }).ok);
});

test("a road too short to trim still refuses to cross roads on other pads", () => {
    const { doc } = drawRoad(EMPTY_WORLD, { ground: [2, 12] }, { ground: [2, -12] });
    const across = { ...doc, pads: [...doc.pads, padRecord("pad9", 0, 0), padRecord("pad10", 4, 0)], next: 11 };
    assert.equal(addRoad(across, { pad: "pad9", socket: 1 }, { pad: "pad10", socket: 3 }).reason, "it crosses another road");
    // A 1 m road beside a road on its own pad is fine.
    const base = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] }).doc;
    const beside = { ...base, pads: [...base.pads, padRecord("pad4", 0, -4, 9)], next: 5 };
    const edit = addRoad(beside, { pad: "pad1", socket: 3 }, { pad: "pad4", socket: 1 });
    assert.ok(edit.ok, edit.reason);
    near(roadOf(edit.doc, edit.doc.roads[1]).length, 1);
});

test("the merged network is cached per roads array", () => {
    const { doc } = drawRoad(EMPTY_WORLD, { ground: [0, 0] }, { ground: [0, 30] });
    assert.equal(worldNetwork(doc), worldNetwork({ ...doc, pads: [...doc.pads] }));
    assert.notEqual(worldNetwork(doc), worldNetwork({ ...doc, roads: [...doc.roads] }));
});

test("a vault prop is placed, found under the cursor, saved and bulldozed", () => {
    const doc = addProp(EMPTY_WORLD, "assets/glb/crate.glb", [4, -2], 3);
    assert.deepEqual(doc.props, [{ id: "prop1", key: "assets/glb/crate.glb", at: [4, -2], turn: 3 }]);
    assert.equal(doc.next, 2);
    assert.equal(propAt(doc, 4.5, -2), "prop1");
    assert.equal(propAt(doc, 10, 10), null);
    assert.deepEqual(parseWorld(JSON.stringify(doc)), doc);
    assert.deepEqual(bulldoze(doc, { prop: "prop1" }).props, []);
});

test("a world saved before props existed opens with none, and a bad prop is rejected", () => {
    assert.deepEqual(parseWorld(JSON.stringify({ pads: [], roads: [], next: 1 })).props, []);
    assert.throws(() => parseWorld(JSON.stringify({ pads: [], roads: [], props: [{ id: "prop1", key: "", at: [0, 0], turn: 0 }], next: 2 })), TypeError);
    assert.throws(() => parseWorld(JSON.stringify({ pads: [], roads: [], props: [{ id: "prop1", key: "a.glb", at: [0], turn: 0 }], next: 2 })), TypeError);
});
