import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { disposeKhrBundle, loadKhrGlb } from "@khr3/core";
import { remix, remixGlb, RemixRecipeSchema } from "../src/remix.ts";

const RECIPE = {
    kind: "vehicle",
    body: "extended-cab-truck",
    paint: "#14532D",
} as const;

test("remix recipe rejects unsupported assets, malformed paint, and unknown fields", () => {
    assert.equal(RemixRecipeSchema.safeParse({ ...RECIPE, kind: "handheld" }).success, false);
    assert.equal(RemixRecipeSchema.safeParse({ ...RECIPE, paint: "hunter green" }).success, false);
    assert.equal(RemixRecipeSchema.safeParse({ ...RECIPE, drivable: true }).success, false);
});

test("remix compiles an extended-cab pickup with exact paint and production vehicle metadata", () => {
    const bundle = remix(RECIPE);
    try {
        assert.equal(bundle.scene.userData.kolmogorovArchetype, "pickup-ext");
        assert.equal(bundle.wheels.length, 4);
        assert.ok(bundle.totalDynamicMass > 500);
        assert.ok(bundle.bodies.some((body) => body.joint?.role === "door_fl"));
        assert.ok(bundle.sockets.driverSeat);
        assert.ok(bundle.sockets.driverExit);

        let foundExactBodyPaint = false;
        bundle.scene.traverse((object) => {
            if (!(object instanceof THREE.Mesh)) return;
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            foundExactBodyPaint ||= materials.some(
                (material) => material instanceof THREE.MeshStandardMaterial && material.color.getHex() === 0x14532d,
            );
        });
        assert.equal(foundExactBodyPaint, true, "expected at least one body material with the exact requested hex paint");
    } finally {
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }
});

test("remixGlb round-trips the same pickup through loadKhrGlb", async () => {
    const bytes = await remixGlb(RECIPE);
    const loaded = await loadKhrGlb(bytes);
    try {
        assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), 0x46546c67);
        assert.equal(loaded.scene.userData.kolmogorovArchetype, "pickup-ext");
        assert.equal(loaded.wheels.length, 4);
        assert.ok(loaded.totalDynamicMass > 500);
        assert.ok(loaded.bodies.some((body) => body.joint?.role === "door_fl"));
        assert.ok(loaded.sockets.driverSeat);
        for (const body of loaded.bodies) {
            for (const collider of body.colliders) {
                assert.equal(collider.collisionGroups, undefined, `${body.nodeName} baked a vehicle-local interaction group into the GLB`);
            }
        }
    } finally {
        disposeKhrBundle(loaded);
    }
});
