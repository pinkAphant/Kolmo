import assert from "node:assert/strict";
import test from "node:test";
import { planeHeading, type DriveInput, type Quat, type Vec3 } from "./boat-control.js";
import { ARENA, BOAT, CRATE, FIXED_DT, LINE, ROUND, SEA_STATE_IDS, type SeaStateId } from "./constants.js";
import { LOSS_MARGIN } from "./logic.js";
import { createSea } from "./sea.js";
import { Simulation, type BoatBody, type CrateBody, type Fleet } from "./simulation.js";
import { Game } from "./store.js";
import { createTestWorld, initRapier, planarSpeed, type TestWorld } from "./test-world.js";

await initRapier();

const FULL: DriveInput = { throttle: 1, steer: 0 };
const IDLE: DriveInput = { throttle: 0, steer: 0 };
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

// ---------------------------------------------------------------------------------------------------------------------
// The rules on their own, against bodies that only remember what they were asked. No physics, so every number is exact.
// ---------------------------------------------------------------------------------------------------------------------

class Fake implements BoatBody, CrateBody {
    rot: Quat = { ...IDENTITY };
    vel: Vec3 = { ...ZERO };
    spin: Vec3 = { ...ZERO };
    readonly impulses: Vec3[] = [];
    readonly torques: Vec3[] = [];

    constructor(public pos: Vec3) {}

    translation(): Vec3 {
        return this.pos;
    }
    rotation(): Quat {
        return this.rot;
    }
    linvel(): Vec3 {
        return this.vel;
    }
    angvel(): Vec3 {
        return this.spin;
    }
    mass(): number {
        return 1440;
    }
    principalInertia(): Vec3 {
        return { x: 1585, y: 1862, z: 337 };
    }
    applyImpulse(impulse: Vec3): void {
        this.impulses.push({ ...impulse });
    }
    applyTorqueImpulse(torque: Vec3): void {
        this.torques.push({ ...torque });
    }
    setTranslation(v: Vec3): void {
        this.pos = { ...v };
    }
    setRotation(q: Quat): void {
        this.rot = { ...q };
    }
    setLinvel(v: Vec3): void {
        this.vel = { ...v };
    }
    setAngvel(v: Vec3): void {
        this.spin = { ...v };
    }
}

const total = (list: readonly Vec3[]): Vec3 => list.reduce((a, v) => ({ x: a.x + v.x, y: a.y + v.y, z: a.z + v.z }), { ...ZERO });
const size = (v: Vec3): number => Math.abs(v.x) + Math.abs(v.y) + Math.abs(v.z);

function near(actual: Vec3, expected: Vec3, eps = 1e-9): void {
    assert.ok(
        Math.abs(actual.x - expected.x) < eps && Math.abs(actual.y - expected.y) < eps && Math.abs(actual.z - expected.z) < eps,
        `${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`,
    );
}

/** A boat at the origin with its line streamed out astern, and the crates waiting out on the water clear of the line. */
function rules(playing = true) {
    const sea = createSea("calm");
    const game = new Game(null);
    if (playing) game.start("calm");
    const simulation = new Simulation(game, sea.field, 5);
    const boat = new Fake({ x: 0, y: 0, z: 0 });
    const floats = Array.from({ length: LINE.floats }, (_, i) => new Fake({ x: 0, y: 0, z: BOAT.tow[2] + (i + 1) * LINE.spacing }));
    const crates = Array.from({ length: CRATE.count }, (_, i) => new Fake({ x: -60 + i * 3, y: 0, z: -55 }));
    const fleet: Fleet = { boat, floats, crates };
    return { sea, game, simulation, boat, floats, crates, fleet };
}

test("a crate on the line is hauled for 100 and replaced upstream, afloat and at rest", () => {
    const r = rules();
    const crate = r.crates[0]!;
    crate.setTranslation({ x: 0.5, y: 0.3, z: 6 });
    crate.vel = { x: 1, y: 2, z: 3 };
    crate.spin = { x: 1, y: 2, z: 3 };
    crate.rot = { x: 0.5, y: 0.5, z: 0.5, w: 0.5 };
    r.simulation.afterStep(r.fleet, 2.5, FIXED_DT);
    const s = r.game.getSnapshot();
    assert.deepEqual([s.score, s.hauled, s.combo, s.lost], [100, 1, 1, 0]);
    const p = crate.translation();
    const d = Math.hypot(p.x, p.z);
    assert.ok(p.x < 0, `upstream is -X, but the crate is at x ${p.x}`);
    assert.ok(d > ARENA.radius - 3 - ARENA.spawnBand - 1e-9 && d <= ARENA.radius - 3 + 1e-9, `${d} m from the middle`);
    assert.equal(p.y, r.sea.field.heightAt(p.x, p.z, 2.5), "on the water as it is at that moment");
    assert.deepEqual(crate.vel, ZERO);
    assert.deepEqual(crate.spin, ZERO);
    assert.deepEqual(crate.rot, IDENTITY);
    // it moved off the line, so the next step does not haul it again
    r.simulation.afterStep(r.fleet, 2.5, FIXED_DT);
    assert.equal(r.game.getSnapshot().score, 100);
});

test("crates hauled in one step are worth 100, 200 and 300 in turn", () => {
    const r = rules();
    [5, 8, 11].forEach((z, i) => r.crates[i]!.setTranslation({ x: 0.2, y: 0, z }));
    r.simulation.afterStep(r.fleet, 0, FIXED_DT);
    const s = r.game.getSnapshot();
    assert.deepEqual([s.score, s.hauled, s.combo, s.lost], [600, 3, 3, 0]);
    assert.equal(s.lastHaul?.points, 300);
});

test("the line catches within the catch radius of any of its segments, and the hull's own middle does not count", () => {
    const r = rules();
    const R = CRATE.catchRadius;
    r.crates[0]!.setTranslation({ x: R - 0.01, y: 0, z: 6 }); // just inside, beside a rope
    r.crates[1]!.setTranslation({ x: R + 0.01, y: 0, z: 9 }); // just outside
    r.crates[2]!.setTranslation({ x: 0, y: 0, z: 0 }); // under the middle of the hull: 1.85 m from the tow point
    r.crates[3]!.setTranslation({ x: 0, y: 0, z: BOAT.tow[2] - R + 0.01 }); // just inside, on the hull side of the tow point
    const stay = [r.crates[1]!, r.crates[2]!].map((c) => ({ ...c.translation() }));
    r.simulation.afterStep(r.fleet, 0, FIXED_DT);
    assert.equal(r.game.getSnapshot().hauled, 2, "the two inside the radius and no more");
    assert.deepEqual(r.crates[1]!.translation(), stay[0]);
    assert.deepEqual(r.crates[2]!.translation(), stay[1]);
});

test("a crate carried past the edge and the margin is lost and replaced; one still inside the margin stays", () => {
    const r = rules();
    const gone = r.crates[0]!;
    const held = r.crates[1]!;
    gone.setTranslation({ x: ARENA.radius + LOSS_MARGIN + 0.5, y: 0, z: 0 });
    held.setTranslation({ x: ARENA.radius + LOSS_MARGIN - 0.5, y: 0, z: 0 });
    r.simulation.afterStep(r.fleet, 0, FIXED_DT);
    const s = r.game.getSnapshot();
    assert.deepEqual([s.lost, s.score, s.hauled], [1, 0, 0]);
    const p = gone.translation();
    assert.ok(p.x < 0 && Math.hypot(p.x, p.z) < ARENA.radius, `the replacement is at ${p.x}, ${p.z}`);
    assert.equal(held.translation().x, ARENA.radius + LOSS_MARGIN - 0.5);
});

test("nothing is scored, moved or steered outside a round", () => {
    const r = rules(false); // the title screen
    r.crates[0]!.setTranslation({ x: 0.2, y: 0, z: 6 }); // on the line
    r.crates[1]!.setTranslation({ x: ARENA.radius + 20, y: 0, z: 0 }); // far out
    const before = r.crates.map((c) => ({ ...c.translation() }));
    r.simulation.afterStep(r.fleet, 0, FIXED_DT);
    assert.deepEqual(
        r.crates.map((c) => c.translation()),
        before,
    );
    const quiet = r.game.getSnapshot();
    assert.deepEqual([quiet.score, quiet.hauled, quiet.lost], [0, 0, 0]);

    // the helm answers no one
    r.simulation.beforeStep(r.fleet, { throttle: 1, steer: 1 }, 1, FIXED_DT);
    assert.equal(size(total([...r.boat.impulses, ...r.boat.torques])), 0);

    // and the very same call, once the round is on, pushes the bow ahead (-Z) with the thrust of one step
    r.game.start("calm");
    r.boat.impulses.length = 0;
    r.simulation.beforeStep(r.fleet, FULL, 1, FIXED_DT);
    near(total(r.boat.impulses), { x: 0, y: 0, z: -BOAT.thrust * FIXED_DT });
});

test("the round is ninety seconds of physics steps, and the helm is dead once it is over", () => {
    const r = rules();
    let steps = 0;
    while (r.game.phase === "playing" && steps < 10_000) {
        r.simulation.afterStep(r.fleet, steps * FIXED_DT, FIXED_DT);
        steps++;
    }
    assert.equal(r.game.phase, "over");
    assert.ok(Math.abs(steps - ROUND.seconds / FIXED_DT) <= 2, `${steps} steps for ${ROUND.seconds} s`);
    r.simulation.beforeStep(r.fleet, FULL, 1, FIXED_DT);
    assert.equal(size(total(r.boat.impulses)), 0);
});

test("the edge of the arena pushes a boat back toward the middle, harder the further out it is", () => {
    const r = rules(false); // no helm in the way: only the edge acts
    const pushOn = (x: number, z: number): Vec3 => {
        const boat = new Fake({ x, y: 0, z });
        r.simulation.beforeStep({ ...r.fleet, boat }, FULL, 1, FIXED_DT);
        return total(boat.impulses);
    };
    assert.equal(size(pushOn(ARENA.radius - 0.1, 0)), 0, "nothing inside the edge");
    near(pushOn(ARENA.radius + 10, 0), { x: -ARENA.push * 10 * 1440 * FIXED_DT, y: 0, z: 0 });
    near(pushOn(0, -(ARENA.radius + 15)), { x: 0, y: 0, z: ARENA.push * 15 * 1440 * FIXED_DT });
    // diagonally out: the same push, still aimed at the middle
    const d = (ARENA.radius + 10) * Math.SQRT1_2;
    const diagonal = pushOn(d, d);
    assert.ok(diagonal.x < 0 && Math.abs(diagonal.x - diagonal.z) < 1e-9);
    assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.z) - ARENA.push * 10 * 1440 * FIXED_DT) < 1e-9);
});

test("the line is made fast at the hull's tow point, wherever the hull points", () => {
    const r = rules(false);
    const [tx, ty, tz] = BOAT.tow;
    const boat = new Fake({ x: 10, y: 2, z: -5 });
    near(r.simulation.towPoint(boat, { ...ZERO }), { x: 10 + tx, y: 2 + ty, z: -5 + tz });
    // a quarter turn about +Y (counter-clockwise from above) swings the stern, which was at +Z, round to +X
    const s = Math.SQRT1_2;
    boat.rot = { x: 0, y: s, z: 0, w: s };
    near(r.simulation.towPoint(boat, { ...ZERO }), { x: 10 + tz, y: 2 + ty, z: -5 - tx });
});

test("the crates start spread out inside the arena, and the same seed gives the same layout", () => {
    const field = createSea("calm").field;
    const make = (seed: number) => new Simulation(new Game(null), field, seed).initialCrates;
    assert.deepEqual(make(1001), make(1001));
    assert.notDeepEqual(make(1001), make(1002));
    for (let seed = 1001; seed < 1041; seed++) {
        const crates = make(seed);
        assert.equal(crates.length, CRATE.count);
        crates.forEach((p, i) => {
            const d = Math.hypot(p.x, p.z);
            assert.ok(d >= 14 - 1e-9 && d <= ARENA.radius * 0.7 + 1e-9, `seed ${seed}: crate ${i} starts ${d} m out`);
            for (const q of crates.slice(i + 1)) {
                assert.ok(Math.hypot(p.x - q.x, p.z - q.z) >= 12 - 1e-9, `seed ${seed}: two crates start too close`);
            }
        });
    }
});

// ---------------------------------------------------------------------------------------------------------------------
// The same rules in a real Rapier world: the boat, the line and the crates float, and the helm is the real one.
// ---------------------------------------------------------------------------------------------------------------------

const heading = { fx: 0, fz: -1, rx: 1, rz: 0 };

/** A spot `metres` ahead of the boat along its heading, on the water plane. */
function ahead(w: TestWorld, metres: number): Vec3 {
    const b = w.boat.translation();
    planeHeading(w.boat.rotation(), heading);
    return { x: b.x + heading.fx * metres, y: 0, z: b.z + heading.fz * metres };
}

/** Parks every crate but the ones named upstream and well off to one side, where the boat has no reason to go. */
function park(w: TestWorld, keep: readonly number[] = []): void {
    w.crates.forEach((c, i) => {
        if (!keep.includes(i)) c.setTranslation({ x: -50 + i * 4, y: 0, z: 50 }, true);
    });
}

function round(id: SeaStateId, seed: number) {
    const game = new Game(null);
    game.start(id);
    const sea = createSea(id);
    const simulation = new Simulation(game, sea.field, seed);
    const w = createTestWorld({ sea, simulation, game, withLine: true, withCrates: true });
    return { game, sea, simulation, w };
}

/**
 * A pilot for the tests: steers for the crate that is cheapest to reach, and closes the throttle to turn tighter when
 * the crate is well off the bow, the way a person would. A boat at 7 m/s turns in about 11 m; at a crawl, in three.
 */
function pilot(w: TestWorld): DriveInput {
    const b = w.boat.translation();
    planeHeading(w.boat.rotation(), heading);
    let cost = Infinity;
    let error = 0;
    for (const c of w.crates) {
        const p = c.translation();
        const dx = p.x - b.x;
        const dz = p.z - b.z;
        const d = Math.hypot(dx, dz) || 1e-9;
        // the angle from the bow to the crate, positive to starboard
        const e = Math.atan2((dx * heading.rx + dz * heading.rz) / d, (dx * heading.fx + dz * heading.fz) / d);
        if (d + 8 * Math.abs(e) < cost) {
            cost = d + 8 * Math.abs(e);
            error = e;
        }
    }
    const off = Math.abs(error);
    return { throttle: off > 1.2 ? 0.25 : off > 0.6 ? 0.6 : 1, steer: Math.max(-1, Math.min(1, error * 3)) };
}

test("sweeping the line over a crate scores it, and a replacement floats in upstream", () => {
    const { game, w } = round("calm", 42);
    park(w, [0]);
    w.run(4, FULL);
    assert.equal(game.getSnapshot().hauled, 0, "the line has nothing to catch yet");
    w.crates[0]!.setTranslation(ahead(w, 12), true);
    w.run(3, FULL);
    const s = game.getSnapshot();
    assert.deepEqual([s.score, s.hauled, s.combo, s.lost], [100, 1, 1, 0]);
    const p = w.crates[0]!.translation();
    assert.ok(p.x < -20 && Math.hypot(p.x, p.z) < ARENA.radius, `the replacement is at ${p.x}, ${p.z}`);
});

test("crates swept one after another build the combo: 100, 200, 300", () => {
    const { game, w } = round("calm", 42);
    park(w, [0, 1, 2]);
    w.run(4, FULL);
    for (let k = 0; k < 3; k++) {
        w.crates[k]!.setTranslation(ahead(w, 12), true);
        for (let i = 0; i < 5 * 60 && game.getSnapshot().hauled === k; i++) w.step(FULL);
        assert.equal(game.getSnapshot().hauled, k + 1, `crate ${k} was not hauled`);
    }
    const s = game.getSnapshot();
    assert.deepEqual([s.score, s.combo, s.lost], [600, 3, 0]);
});

test("a crate the current carries out of the arena is lost and replaced, and does not score", () => {
    const { game, w } = round("choppy", 42);
    park(w, [0]);
    w.crates[0]!.setTranslation({ x: ARENA.radius + 5, y: 0, z: 0 }, true);
    w.run(8, IDLE);
    const s = game.getSnapshot();
    assert.deepEqual([s.lost, s.score, s.hauled], [1, 0, 0]);
    const p = w.crates[0]!.translation();
    assert.ok(p.x < 0 && Math.hypot(p.x, p.z) < ARENA.radius, `the replacement is at ${p.x}, ${p.z}`);
});

test("the helm does nothing before the round starts", () => {
    const sea = createSea("calm");
    const game = new Game(null); // still on the title screen
    const simulation = new Simulation(game, sea.field, 42);
    const w = createTestWorld({ sea, simulation, game, withLine: true, withCrates: true });
    w.run(3, FULL);
    const p = w.boat.translation();
    assert.ok(Math.abs(p.z) < 1, `the boat made way: z ${p.z}`);
    assert.ok(planarSpeed(w.boat) < 1, `speed ${planarSpeed(w.boat)}`);
});

test("a boat driven flat out at the edge of the arena is stopped a few metres past it and held there", () => {
    const sea = createSea("choppy");
    const game = new Game(null);
    game.start("choppy");
    const simulation = new Simulation(game, sea.field, 42);
    const w = createTestWorld({ sea, simulation, game, withLine: false });
    w.boat.setTranslation({ x: 0, y: 0, z: -60 }, true);
    let farthest = 0;
    for (let i = 0; i < 40 * 60; i++) {
        w.step(FULL);
        const p = w.boat.translation();
        farthest = Math.max(farthest, Math.hypot(p.x, p.z));
    }
    const p = w.boat.translation();
    const r = Math.hypot(p.x, p.z);
    assert.ok(farthest < ARENA.radius + 13, `overshot to ${farthest} m`);
    assert.ok(r > ARENA.radius && r < ARENA.radius + 10, `held ${r} m from the middle`);
    assert.ok(planarSpeed(w.boat) < 2, `still making ${planarSpeed(w.boat)} m/s`);
});

for (const id of SEA_STATE_IDS) {
    test(`${id} sea: a pilot who closes the throttle to turn can win it, and the round ends on time`, () => {
        const { game, w } = round(id, 1001);
        let steps = 0;
        let farthest = 0;
        while (game.phase === "playing" && steps < 6000) {
            w.step(pilot(w));
            steps++;
            const p = w.boat.translation();
            assert.ok(Number.isFinite(p.x + p.y + p.z), `the boat went to NaN at step ${steps}`);
            farthest = Math.max(farthest, Math.hypot(p.x, p.z));
        }
        const s = game.getSnapshot();
        assert.equal(s.phase, "over");
        assert.equal(s.secondsLeft, 0);
        assert.ok(Math.abs(steps - ROUND.seconds / FIXED_DT) <= 2, `${steps} steps for ${ROUND.seconds} s`);
        assert.ok(s.hauled >= 6, `only ${s.hauled} crates hauled in ${ROUND.seconds} s`);
        assert.ok(
            s.score >= CRATE.points * s.hauled && s.score <= CRATE.points * ROUND.maxCombo * s.hauled,
            `a score of ${s.score} for ${s.hauled} crates`,
        );
        assert.equal(s.newBest, true, "the first score in a sea is the best so far");
        assert.ok(farthest < ARENA.radius + 15, `strayed ${farthest} m from the middle`);
    });
}

test("the same seed and the same helm give the same round, to the last bit", () => {
    const play = (): number[] => {
        const { game, w } = round("choppy", 1001);
        for (let i = 0; i < 20 * 60; i++) w.step({ throttle: 1, steer: Math.sin(i / 60) });
        const p = w.boat.translation();
        const q = w.floats[LINE.floats - 1]!.translation();
        const c = w.crates[0]!.translation();
        return [p.x, p.y, p.z, q.x, q.y, q.z, c.x, c.y, c.z, game.getSnapshot().score];
    };
    assert.deepEqual(play(), play());
});
