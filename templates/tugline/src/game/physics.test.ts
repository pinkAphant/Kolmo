import assert from "node:assert/strict";
import test from "node:test";
import { driveBoat, planeHeading, rotateByQuat, type DrivableBody, type Vec3 } from "./boat-control.js";
import { BOAT, FIXED_DT, LINE, SEA_STATE_IDS } from "./constants.js";
import { createSea } from "./sea.js";
import { createTestWorld, initRapier, planarSpeed, tilt } from "./test-world.js";

// These run the game's own numbers against a real Rapier world: the boat, the line and the crates float on the same
// buoyancy controllers the scene uses, the helm is the same `driveBoat`, and the sea is the same `createSea`.

await initRapier();

const heading = { fx: 0, fz: -1, rx: 1, rz: 0 };

/** The bow's heading in radians: 0 is -Z and positive turns toward +X, to starboard. */
function yawOf(body: { rotation(): { x: number; y: number; z: number; w: number } }): number {
    planeHeading(body.rotation(), heading);
    return Math.atan2(heading.fx, -heading.fz);
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

test("a boat at rest in still water draws half its height: that is its density against the water's", () => {
    const w = createTestWorld({ withLine: false });
    w.run(6);
    assert.ok(Math.abs(w.boat.translation().y) < 1e-3, `y ${w.boat.translation().y}`);
    assert.ok(Math.abs(w.boatController.stats.submergedFraction - 0.5) < 1e-3, `submerged ${w.boatController.stats.submergedFraction}`);
    assert.ok(Math.abs(w.boat.mass() - 1440) < 0.01, `3.6 x 1.6 x 0.5 m at 500 kg/m3 is 1440 kg, not ${w.boat.mass()}`);
    assert.ok(tilt(w.boat) < 1e-3, "and it sits level");
});

test("full ahead takes the boat to about 7.3 m/s; with the line in tow it is a little slower", () => {
    const bare = createTestWorld({ withLine: false });
    bare.run(15, { throttle: 1, steer: 0 });
    const free = planarSpeed(bare.boat);
    assert.ok(free > 7.0 && free < 7.6, `free speed ${free}`);
    assert.ok(bare.boat.translation().z < -80, "and it went forward, which is -Z");

    const towing = createTestWorld({ withLine: true });
    towing.run(20, { throttle: 1, steer: 0 });
    const towed = planarSpeed(towing.boat);
    assert.ok(towed > 6.4 && towed < free, `towing speed ${towed}`);
});

test("the water stops the boat once the throttle is closed", () => {
    const w = createTestWorld({ withLine: false });
    w.run(15, { throttle: 1, steer: 0 });
    w.run(10);
    assert.ok(planarSpeed(w.boat) < 1.2, `coasting at ${planarSpeed(w.boat)}`);
});

test("astern backs the boat up, slower than ahead", () => {
    const w = createTestWorld({ withLine: false });
    w.run(5, { throttle: -1, steer: 0 });
    assert.ok(w.boat.translation().z > 8, `z ${w.boat.translation().z}`);
    const ahead = createTestWorld({ withLine: false });
    ahead.run(5, { throttle: 1, steer: 0 });
    assert.ok(planarSpeed(w.boat) < planarSpeed(ahead.boat));
});

test("the helm turns the bow the way it is told, at speed and from a stand", () => {
    const right = createTestWorld({ withLine: true });
    right.run(15, { throttle: 1, steer: 0 });
    const y0 = yawOf(right.boat);
    right.run(3, { throttle: 1, steer: 1 });
    const turned = wrap(yawOf(right.boat) - y0);
    assert.ok(turned > 1.2 && turned < 2.4, `hard to starboard turned ${turned} rad in 3 s`);
    assert.ok(right.boat.angvel().y < 0, "turning to starboard is a negative spin about +Y");
    assert.ok(planarSpeed(right.boat) > 5, "it keeps its way in the turn");

    const left = createTestWorld({ withLine: true });
    left.run(15, { throttle: 1, steer: 0 });
    const l0 = yawOf(left.boat);
    left.run(3, { throttle: 1, steer: -1 });
    const turnedLeft = wrap(yawOf(left.boat) - l0);
    assert.ok(turnedLeft < -1.2 && turnedLeft > -2.4, `hard to port turned ${turnedLeft} rad`);

    // from a stand the helm asks for the full yaw rate, which is what makes the boat easy to point at a crate
    const still = createTestWorld({ withLine: false });
    still.run(2, { throttle: 0, steer: 1 });
    const spin = -still.boat.angvel().y;
    assert.ok(spin > 0.9 && spin < 1.3, `standing turn at ${spin} rad/s`);
});

test("the keel takes the sideways speed out of the hull", () => {
    const w = createTestWorld({ withLine: false });
    w.run(3);
    w.boat.setLinvel({ x: 3, y: 0, z: 0 }, true);
    w.run(2);
    assert.ok(Math.abs(w.boat.linvel().x) < 0.05, `still sliding at ${w.boat.linvel().x}`);
});

test("a hull clear of the water gets no push, no rudder and no grip", () => {
    const impulses: Vec3[] = [];
    const torques: Vec3[] = [];
    const body: DrivableBody = {
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 4, y: 0, z: 0 }),
        angvel: () => ({ x: 0, y: 0, z: 0 }),
        mass: () => 1440,
        principalInertia: () => ({ x: 1585, y: 1862, z: 337 }),
        applyImpulse: (i) => void impulses.push({ ...i }),
        applyTorqueImpulse: (t) => void torques.push({ ...t }),
    };
    driveBoat(body, { throttle: 1, steer: 1 }, 0, FIXED_DT);
    assert.ok(impulses.length > 0 && torques.length > 0, "the helm still calls the body, it just asks for nothing");
    // -0 is as good as 0 here, which deepEqual would not say
    for (const v of [...impulses, ...torques]) assert.equal(Math.abs(v.x) + Math.abs(v.y) + Math.abs(v.z), 0, `asked for ${v.x}, ${v.y}, ${v.z}`);
    // and the same call in the water pushes forward (-Z) and turns to starboard
    impulses.length = 0;
    torques.length = 0;
    driveBoat(body, { throttle: 1, steer: 1 }, 1, FIXED_DT);
    assert.ok(impulses[0]!.z < 0 && Math.abs(impulses[0]!.z - -BOAT.thrust * FIXED_DT) < 20, `push ${impulses[0]!.z}`);
    assert.ok(torques[0]!.y < 0);
});

test("the controls are clamped: asking for more than full does not push harder", () => {
    const full: Vec3[] = [];
    const over: Vec3[] = [];
    const make = (log: Vec3[]): DrivableBody => ({
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        angvel: () => ({ x: 0, y: 0, z: 0 }),
        mass: () => 1440,
        principalInertia: () => ({ x: 1585, y: 1862, z: 337 }),
        applyImpulse: (i) => void log.push({ ...i }),
        applyTorqueImpulse: () => {},
    });
    driveBoat(make(full), { throttle: 1, steer: 0 }, 1, FIXED_DT);
    driveBoat(make(over), { throttle: 50, steer: 0 }, 5, FIXED_DT);
    assert.deepEqual(over[0], full[0]);
});

test("planeHeading follows the hull's yaw and survives a hull on its end", () => {
    const h = { fx: 0, fz: 0, rx: 0, rz: 0 };
    planeHeading({ x: 0, y: 0, z: 0, w: 1 }, h);
    assert.deepEqual([h.fx, h.fz, h.rx, h.rz].map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, -1, 1, 0], "unrotated: bow to -Z, starboard +X");
    // a quarter turn about +Y (counter-clockwise from above) points the bow at -X
    const s = Math.SQRT1_2;
    planeHeading({ x: 0, y: s, z: 0, w: s }, h);
    assert.ok(Math.abs(h.fx + 1) < 1e-9 && Math.abs(h.fz) < 1e-9, `bow ${h.fx}, ${h.fz}`);
    assert.ok(Math.abs(h.rx) < 1e-9 && Math.abs(h.rz + 1) < 1e-9, `starboard ${h.rx}, ${h.rz}`);
    // bow straight up: nothing to take a heading from
    planeHeading({ x: -s, y: 0, z: 0, w: s }, h);
    assert.deepEqual([h.fx, h.fz], [0, -1]);
});

for (const id of SEA_STATE_IDS) {
    test(`${id} sea: the boat follows the water, the line holds and nothing blows up under forty seconds of weaving`, () => {
        const sea = createSea(id);
        const w = createTestWorld({ sea, withLine: true });
        let maxStretch = 0;
        let maxTilt = 0;
        let sum = 0;
        let n = 0;
        const tow = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 40 * 60; i++) {
            w.step({ throttle: 1, steer: Math.sin(w.time * 0.9) });
            maxTilt = Math.max(maxTilt, tilt(w.boat));
            // the first rope is made fast to the stern, not to the middle of the hull
            const b = w.boat.translation();
            rotateByQuat(w.boat.rotation(), { x: BOAT.tow[0], y: BOAT.tow[1], z: BOAT.tow[2] }, false, tow);
            let prev = { x: b.x + tow.x, y: b.y + tow.y, z: b.z + tow.z };
            for (const f of w.floats) {
                const p = f.translation();
                assert.ok(Number.isFinite(p.x + p.y + p.z), "a float went to NaN");
                maxStretch = Math.max(maxStretch, Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) - LINE.spacing);
                prev = p;
            }
            sum += Math.abs(b.y - sea.field.heightAt(b.x, b.z, w.time));
            n++;
        }
        assert.ok(maxStretch < 0.02, `a rope stretched ${maxStretch} m`);
        assert.ok(sum / n < 0.08, `the hull rode ${sum / n} m from the surface on average`);
        assert.ok(maxTilt < 0.5, `the hull rolled ${(maxTilt * 57.3).toFixed(0)} degrees`);
        const speed = planarSpeed(w.boat);
        assert.ok(speed > 5.5 && speed < 8.2, `speed ${speed}`);
        const last = w.floats[w.floats.length - 1]!.translation();
        const b = w.boat.translation();
        const behind = Math.hypot(last.x - b.x, last.z - b.z);
        assert.ok(behind > 8 && behind < 17, `the last float is ${behind} m from the boat`);
    });
}

test("crates float at their draft and the current carries them, harder in a rougher sea", () => {
    const drift: number[] = [];
    for (const id of SEA_STATE_IDS) {
        const sea = createSea(id);
        const w = createTestWorld({ sea, withLine: false, withCrates: true });
        const x0 = w.crates.map((c) => c.translation().x);
        w.run(40);
        const dx = w.crates.map((c, i) => c.translation().x - x0[i]!);
        const meanDx = dx.reduce((a, b) => a + b, 0) / dx.length;
        drift.push(meanDx);
        assert.ok(meanDx > 0.8 * 40 * sea.state.current * 0.8, `${id}: drifted ${meanDx} m at ${sea.state.current} m/s`);
        assert.ok(meanDx < 40 * sea.state.current * 1.1, `${id}: drifted ${meanDx} m, faster than the current`);
        for (const c of w.crates) {
            const p = c.translation();
            assert.ok(Math.abs(p.y - sea.field.heightAt(p.x, p.z, w.time) - 0.075) < 0.15, `${id}: a crate rides ${p.y}`);
            assert.equal(c.isSleeping(), false);
        }
    }
    assert.ok(drift[0]! < drift[1]! && drift[1]! < drift[2]!, `drift by sea ${drift.join(", ")}`);
});

test("crates at rest in still water sit at the draft their density gives", () => {
    const w = createTestWorld({ withLine: false, withCrates: true });
    w.run(8);
    // 350 kg/m3 in a 0.5 m crate: 0.175 m below the surface, so the centre is 0.075 m above it
    for (const c of w.crates) assert.ok(Math.abs(c.translation().y - 0.075) < 0.005, `y ${c.translation().y}`);
});
