import assert from "node:assert/strict";
import { test } from "node:test";
import {
    compileKolmogorovCarBundle,
    exportKolmogorovCarGlb,
    loadKhrGlb,
} from "../src/cars/index.js";

test("Kolmogorov GLB round-trip preserves breakaway, car tune, and flight tune metadata", async () => {
    const gene = 0xbfa4d5ac | 0x80000000;
    const options = { engineHpOverride: 303 };
    const source = compileKolmogorovCarBundle(gene, options);
    const sourceBreakaways = source.bodies.filter((body) => body.breakaway !== undefined);

    assert.equal(sourceBreakaways.length, 6, "fixture must contain all six breakaway panels");
    assert.equal(source.tune?.engineHorsepower, 303);
    assert.ok(source.flightTune, "thruster fixture must contain flightTune");

    const bytes = await exportKolmogorovCarGlb(gene, options);
    const reloaded = await loadKhrGlb(bytes);

    for (const sourceBody of source.bodies) {
        const reloadedBody = reloaded.bodies.find((body) => body.nodeName === sourceBody.nodeName);
        assert.ok(reloadedBody, `missing reloaded body ${sourceBody.nodeName}`);
        assert.deepEqual(
            reloadedBody.breakaway,
            sourceBody.breakaway,
            `breakaway metadata must survive for ${sourceBody.nodeName}`,
        );
    }
    assert.deepEqual(reloaded.tune, source.tune);
    assert.deepEqual(reloaded.flightTune, source.flightTune);
});
