import assert from "node:assert/strict";
import { test } from "node:test";
import { heightWithHousePads, type HousePad } from "../src/world.js";

const pad: HousePad = {
    cx: 0,
    cz: 0,
    y: 4,
    yaw: 0,
    halfWidth: 10,
    halfDepth: 6,
};

test("house pad is flat at foundation Y and the hill meets it outside", () => {
    const hill = () => 10;
    const height = heightWithHousePads(() => hill(), [pad], { maxSlope: 0.52, minBlend: 8 });

    assert.equal(height(0, 0), 4);
    assert.equal(height(9.5, 0), 4);
    assert.equal(height(0, 5.5), 4);

    const edge = 10;
    const justOut = height(edge + 0.5, 0);
    const wild = hill(edge + 0.5);
    assert.ok(justOut > 4 && justOut < wild, `blend should sit between pad and hill, got ${justOut} vs ${wild}`);

    const far = 80;
    assert.ok(Math.abs(height(far, 0) - hill()) < 1e-6);
});

test("a second pad does not tilt the first pad", () => {
    const other: HousePad = { cx: 40, cz: 0, y: 12, yaw: Math.PI / 2, halfWidth: 4, halfDepth: 4 };
    const height = heightWithHousePads(() => 0, [pad, other], { maxSlope: 0.52, minBlend: 8 });
    assert.equal(height(0, 0), 4);
    assert.equal(height(40, 0), 12);
});
