import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTACHED_PANEL_INTERACTION_GROUPS, disposeKhrBundle } from "@khr3/core";
import {
    CAR_RECIPE_PRESETS,
    DERBY_PANEL_ROLES,
    GENE_WORD,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    exportKolmogorovCarGlb,
    loadKhrGlb,
} from "../src/cars/index.ts";

test("Kolmogorov GLB round-trip preserves breakaway, car tune, and flight tune metadata", async () => {
    const gene = 0xbfa4d5ac | 0x80000000;
    const options = { engineHpOverride: 303 };
    const source = compileKolmogorovCarBundle(gene, options);
    const sourceBreakaways = source.bodies.filter((body) => body.breakaway !== undefined);

    assert.ok(sourceBreakaways.length >= DERBY_PANEL_ROLES.length, "fixture must contain all six breakaway panels");
    for (const role of DERBY_PANEL_ROLES) {
        assert.ok(
            sourceBreakaways.some((body) => body.nodeName === role),
            `fixture breakaways missing ${role}`,
        );
    }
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

test("Garage CAD archetypes, recipes, ATTACHED_PANEL_INTERACTION_GROUPS, and canonical sockets compile cleanly", () => {
    const archetypeGenes = [
        0x3e91a4c2, // pickup
        0x3e91a4c3, // car-2door-trunk
        1 * GENE_WORD + 0xbfa4d5ac, // pickup-ext
        3 * GENE_WORD + 0x4e81c2b9, // car-4door-trunk
        4 * GENE_WORD + 0x5281c404, // minivan
        5 * GENE_WORD + 0x7c2d8f11, // suv-4door
    ];

    for (const gene of archetypeGenes) {
        const bundle = compileKolmogorovCarBundle(gene);
        for (const role of DERBY_PANEL_ROLES) {
            const panel = bundle.bodies.find((b) => b.nodeName === role);
            assert.ok(panel?.joint, `Gene 0x${gene.toString(16)} missing joint panel ${role}`);
        }
        for (const body of bundle.bodies) {
            if (!body.joint) continue;
            for (const col of body.colliders) {
                assert.equal(
                    col.collisionGroups,
                    ATTACHED_PANEL_INTERACTION_GROUPS,
                    `Jointed body ${body.nodeName} must carry ATTACHED_PANEL_INTERACTION_GROUPS`,
                );
            }
        }
        for (const sock of [
            "driverSeat",
            "Socket_DriverSeat",
            "driverExit",
            "Socket_DriverExit",
            "Socket_Headlight_L",
            "Socket_Headlight_R",
        ] as const) {
            assert.ok(bundle.sockets[sock], `Missing socket ${sock}`);
            assert.ok(bundle.socketPoses[sock], `Missing socketPose ${sock}`);
        }
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }

    for (const slug of Object.keys(CAR_RECIPE_PRESETS)) {
        const bundle = compileKolmogorovRecipeBundle(slug);
        assert.equal(bundle.wheels.length, 4, `Recipe "${slug}" must have 4 wheels`);
        for (const role of DERBY_PANEL_ROLES) {
            assert.ok(
                bundle.bodies.some((b) => b.nodeName === role),
                `Recipe "${slug}" missing panel ${role}`,
            );
        }
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }
});
