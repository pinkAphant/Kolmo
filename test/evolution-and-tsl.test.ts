import assert from "node:assert/strict";
import { test } from "node:test";
import {
    GENE_PAINT_PALETTE,
    packKolmogorovGene,
    unpackKolmogorovGene,
} from "../src/cars/index.ts";
import {
    applyRgbBayerPostNode,
    bayer4x4Node,
    createClipSpaceSnapNode,
    createCrispRetroNodeMaterial,
    createWebGpuRendererFactory,
    evaluateBayer4x4,
    quantizeRgbBayerNode,
} from "../src/tsl/index.ts";
import { vec3, vec4 } from "three/tsl";

test("vehicleBlueprint.ts 32-bit packKolmogorovGene/unpackKolmogorovGene bijection", () => {
    assert.equal(GENE_PAINT_PALETTE.length, 16);
    for (const gene of [0x00000000, 0xbfa4d5ac, 0x80000001, 0xffffffff]) {
        const loadout = unpackKolmogorovGene(gene);
        assert.ok((loadout.shape?.lengthM ?? 0) >= 3.6);
        assert.ok((loadout.shape?.widthM ?? 0) >= 1.5);
        assert.equal(packKolmogorovGene(loadout), gene >>> 0);
    }
});

test("@pinkaphant/kolmo/tsl builds valid Bayer 4x4 permutation, clip-space snap node, and NodeMaterials", () => {
    // All 16 positions in a 4x4 tile must yield a bijective permutation of 0..15 centered in [-15/32, +15/32]
    const seen = new Set<number>();
    for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
            const v = evaluateBayer4x4(x, y);
            assert.ok(v >= -0.5 && v <= 0.5);
            const idx = Math.round((v + 0.5) * 16 - 0.5);
            seen.add(idx);
        }
    }
    assert.equal(seen.size, 16, "4x4 Bayer matrix must contain all 16 distinct thresholds 0..15");
    assert.equal(evaluateBayer4x4(0, 0), 0.5 / 16 - 0.5);
    assert.equal(evaluateBayer4x4(1, 3), (7 + 0.5) / 16 - 0.5);

    assert.equal(typeof createWebGpuRendererFactory(), "function");
    assert.ok(bayer4x4Node());
    assert.ok(createClipSpaceSnapNode(320, 240));
    assert.ok(quantizeRgbBayerNode(vec3(0.4, 0.6, 0.8), { bitsPerChannel: 5 }));
    assert.ok(applyRgbBayerPostNode(vec4(0.4, 0.6, 0.8, 1.0), { bitsPerChannel: 3 }));

    const mat = createCrispRetroNodeMaterial({
        color: "#38bdf8",
        flatShading: true,
        snapGrid: [320, 240],
        bitsPerChannel: 5,
    });
    assert.equal(mat.flatShading, true);
    assert.ok(mat.vertexNode, "snapGrid must attach clip-space vertexNode");
    assert.ok(mat.outputNode, "bitsPerChannel must attach post-lighting quantized Bayer outputNode");
    mat.dispose();
});
