import assert from "node:assert/strict";
import test from "node:test";
import { ARENA, CRATE, ROUND } from "./constants.js";
import { LOSS_MARGIN, boundaryAcceleration, cratesOnLine, distanceToSegment, isLost, mulberry32, nextCombo, scatter, upstreamSpawn } from "./logic.js";

const near = (a: number, b: number, eps = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} vs ${b}`);

test("mulberry32 repeats for a seed, differs between seeds and stays in [0, 1)", () => {
    const a = mulberry32(5);
    const b = mulberry32(5);
    const c = mulberry32(6);
    const xs = Array.from({ length: 50 }, () => a());
    assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
    assert.notDeepEqual(xs, Array.from({ length: 50 }, () => c()));
    for (const x of xs) assert.ok(x >= 0 && x < 1);
});

test("distanceToSegment: on the segment, beside it, past either end, and for a segment that is a point", () => {
    near(distanceToSegment(2, 0, 0, 0, 4, 0), 0);
    near(distanceToSegment(2, 3, 0, 0, 4, 0), 3);
    near(distanceToSegment(-3, 4, 0, 0, 4, 0), 5);
    near(distanceToSegment(7, 4, 0, 0, 4, 0), 5);
    near(distanceToSegment(3, 4, 0, 0, 0, 0), 5);
    // a slanted segment: the distance from (0, 2) to the line y = x is sqrt(2)
    near(distanceToSegment(0, 2, -5, -5, 5, 5), Math.SQRT2);
});

test("cratesOnLine finds exactly the crates within the radius of any span, and nothing for a line of one point", () => {
    // an L: (0,0) -> (10,0) -> (10,10)
    const line = [0, 0, 10, 0, 10, 10];
    const crates = [
        5, 0.5, // on the first span
        10.4, 6, // beside the second span
        4, 4, // inside the corner, 4 m from both spans
        -1.0, 0, // just past the start, 1 m from its end
        12.5, 12.5, // beyond the far end
    ];
    const out: number[] = [];
    const n = cratesOnLine(line, 3, crates, 5, 1.1, out);
    assert.equal(n, 3);
    assert.deepEqual(out.slice(0, n), [0, 1, 3]);
    assert.equal(cratesOnLine([0, 0], 1, crates, 5, 1.1, out), 0, "one point is not a line");
    assert.equal(cratesOnLine(line, 3, crates, 0, 1.1, out), 0, "no crates");
});

test("a crate right at the radius is hauled and one past it is not", () => {
    const line = [0, 0, 10, 0];
    const out: number[] = [];
    assert.equal(cratesOnLine(line, 2, [5, CRATE.catchRadius], 1, CRATE.catchRadius, out), 1);
    assert.equal(cratesOnLine(line, 2, [5, CRATE.catchRadius + 1e-6], 1, CRATE.catchRadius, out), 0);
});

test("the combo starts at 1, grows inside the window, stops at the cap and starts again after a gap", () => {
    assert.equal(nextCombo(0, Infinity), 1);
    assert.equal(nextCombo(1, 2), 2);
    assert.equal(nextCombo(2, ROUND.comboWindow), 3, "exactly the window still counts");
    assert.equal(nextCombo(ROUND.maxCombo, 1), ROUND.maxCombo);
    assert.equal(nextCombo(3, ROUND.comboWindow + 0.01), 1);
    assert.equal(nextCombo(3, Infinity), 1);
});

test("boundaryAcceleration is zero inside the radius and pushes toward the centre in proportion to the overshoot", () => {
    const out = { x: 9, z: 9 };
    boundaryAcceleration(30, 40, 50, 0.9, out);
    assert.deepEqual(out, { x: 0, z: 0 }, "exactly on the edge is inside");
    boundaryAcceleration(60, 80, 50, 0.9, out);
    // 100 m out, 50 over: a = 45 toward the centre, along (-0.6, -0.8)
    near(out.x, -0.6 * 45, 1e-9, "x");
    near(out.z, -0.8 * 45, 1e-9, "z");
    boundaryAcceleration(-70, 0, 50, 1, out);
    near(out.x, 20, 1e-9, "x from the west");
    near(Math.abs(out.z), 0, 1e-12, "z");
});

test("a crate is lost only past the edge plus the margin", () => {
    assert.equal(isLost(ARENA.radius, 0, ARENA.radius), false);
    assert.equal(isLost(ARENA.radius + LOSS_MARGIN, 0, ARENA.radius), false);
    assert.equal(isLost(ARENA.radius + LOSS_MARGIN + 0.01, 0, ARENA.radius), true);
    assert.equal(isLost(0, -(ARENA.radius + LOSS_MARGIN + 1), ARENA.radius), true);
});

test("upstreamSpawn always lands inside the arena, on the side the current comes from", () => {
    const rand = mulberry32(99);
    const p = { x: 0, z: 0 };
    for (let i = 0; i < 500; i++) {
        upstreamSpawn(rand, ARENA.radius, ARENA.spawnBand, p);
        const d = Math.hypot(p.x, p.z);
        assert.ok(d <= ARENA.radius - 3 + 1e-9 && d >= ARENA.radius - 3 - ARENA.spawnBand - 1e-9, `distance ${d}`);
        assert.ok(p.x < 0, `x ${p.x}: upstream is -X`);
    }
});

test("scatter gives the count inside the ring, apart from each other, and the same for a seed", () => {
    const pts = scatter(mulberry32(3), 9, 14, 56, 12);
    assert.equal(pts.length, 9);
    for (const p of pts) {
        const d = Math.hypot(p.x, p.z);
        assert.ok(d >= 14 - 1e-9 && d <= 56 + 1e-9, `ring ${d}`);
    }
    for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) assert.ok(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.z - pts[j]!.z) >= 12 - 1e-9, "apart");
    }
    assert.deepEqual(scatter(mulberry32(3), 9, 14, 56, 12), pts);
    assert.notDeepEqual(scatter(mulberry32(4), 9, 14, 56, 12), pts);
});

test("scatter relaxes the separation when the ring is too crowded for it, and still returns", () => {
    const pts = scatter(mulberry32(1), 30, 5, 10, 50);
    assert.equal(pts.length, 30);
});
