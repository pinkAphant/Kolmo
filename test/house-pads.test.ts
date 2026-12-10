import assert from "node:assert/strict";
import { test } from "node:test";
import { heightWithHousePads, type HousePad, type KolmoRoadLike } from "../src/world.js";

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

test("an overlapping house pad cannot overwrite the protected road or its shoulder", () => {
    const road: KolmoRoadLike = {
        halfWidth: 2,
        length: 40,
        samples: [
            { pos: [-20, 1, 0], tangent: [1, 0, 0], left: [0, 0, -1] },
            { pos: [20, 5, 0], tangent: [1, 0, 0], left: [0, 0, -1] },
        ],
        at: (s) => ({ pos: [-20 + s, 1 + s * 0.1, 0], tangent: [1, 0, 0], left: [0, 0, -1] }),
    };
    const base = (x: number, z: number) => 10 + x * 0.1 + z * 0.2;
    const height = heightWithHousePads(base, [pad], { road });

    assert.equal(height(0, 0), base(0, 0));
    assert.equal(height(2.6, 0), base(2.6, 0));
    assert.equal(height(0, 5.5), 4);
    assert.equal(height(12, 0), base(12, 0));
});
