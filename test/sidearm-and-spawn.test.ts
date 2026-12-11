import assert from "node:assert/strict";
import { test } from "node:test";
import { registerJunkStrike, strikeBreakableJunk } from "../src/BreakableJunk.tsx";
import { VEHICLE_SPAWN_DAMAGE_GRACE_S, contactImpulseNs, vehicleDamageGraceOpen } from "../src/Vehicle.tsx";
import { sidearmShotReady } from "../src/Firearm.tsx";

test("spawn contact inside the grace window is not allowed to crumple a factory body", () => {
    assert.equal(vehicleDamageGraceOpen(0, VEHICLE_SPAWN_DAMAGE_GRACE_S), false);
    assert.equal(vehicleDamageGraceOpen(VEHICLE_SPAWN_DAMAGE_GRACE_S - 0.01, VEHICLE_SPAWN_DAMAGE_GRACE_S), false);
    assert.equal(vehicleDamageGraceOpen(VEHICLE_SPAWN_DAMAGE_GRACE_S, VEHICLE_SPAWN_DAMAGE_GRACE_S), true);
    assert.equal(vehicleDamageGraceOpen(0, 0), true);
});

test("a parked car's weight on a hitch frame stays under the crumple yield", () => {
    const weightN = 1400 * 9.81;
    assert.ok(contactImpulseNs(weightN, 0.1) < 950);
    assert.ok(contactImpulseNs(weightN, 1 / 60) < 950);
    assert.ok(contactImpulseNs(180_000, 1 / 60) > 950);
});

test("sidearm is semi-auto", () => {
    assert.equal(sidearmShotReady(1, Number.NEGATIVE_INFINITY), true);
    assert.equal(sidearmShotReady(1.1, 1), false);
    assert.equal(sidearmShotReady(1.28, 1), true);
});

test("a shot fractures a registered junk body and ignores everything else", () => {
    const calls: Array<readonly [number, number, number]> = [];
    const release = registerJunkStrike(42, (impulse) => {
        calls.push(impulse);
    });
    assert.equal(strikeBreakableJunk(7, [1, 0, 0]), false);
    assert.equal(strikeBreakableJunk(42, [0, 0, 16]), true);
    assert.deepEqual(calls, [[0, 0, 16]]);
    release();
    assert.equal(strikeBreakableJunk(42, [0, 0, 16]), false);
});
