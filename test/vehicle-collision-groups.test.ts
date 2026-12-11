import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createRef } from "react";
import { act, create } from "@react-three/test-renderer";
import { CuboidCollider, RigidBody, useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { disposeKhrBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import { KhrVehicle } from "@khr3/core/vehicle";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { remix } from "../src/remix.ts";
import { computeBundleLowestTireY } from "../src/world.ts";

const DT = 1 / 60;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function RapierBridge({ out }: { readonly out: React.MutableRefObject<RAPIER.World | null> }): null {
    const { world } = useRapier();
    out.current = world;
    return null;
}

test("two remixed trucks keep distinct runtime groups and make real cross-truck contact", async () => {
    const bundleA = remix({ kind: "vehicle", body: "extended-cab-truck", paint: "#14532d" });
    const bundleB = remix({ kind: "vehicle", body: "extended-cab-truck", paint: "#d8c3a5" });
    const refA = createRef<EcctrlVehicleHandle>();
    const refB = createRef<EcctrlVehicleHandle>();
    const rapierWorld: React.MutableRefObject<RAPIER.World | null> = { current: null };
    const spawnA = -computeBundleLowestTireY(bundleA) + 0.03;
    const spawnB = -computeBundleLowestTireY(bundleB) + 0.03;
    const tree = React.createElement(
        PhysicsWorld,
        { gravity: [0, -9.81, 0] },
        React.createElement(RapierBridge, { out: rapierWorld }),
        React.createElement(
            RigidBody,
            { type: "fixed", colliders: false, position: [0, -0.5, 5] },
            React.createElement(CuboidCollider, { args: [100, 0.5, 100], friction: 0.9 }),
        ),
        React.createElement(KhrVehicle, { bundle: bundleA, vehicleRef: refA, position: [0, spawnA, 0], canSleep: false }),
        React.createElement(KhrVehicle, { bundle: bundleB, vehicleRef: refB, position: [0, spawnB, 4.2], canSleep: false }),
    );

    let renderer: Awaited<ReturnType<typeof create>> | undefined;
    try {
        await act(async () => {
            renderer = await create(tree);
        });
        assert.ok(renderer);
        let ready = false;
        for (let attempt = 0; attempt < 120 && !ready; attempt += 1) {
            await act(async () => {
                await new Promise<void>((resolve) => setImmediate(resolve));
                await renderer!.advanceFrames(1, DT);
            });
            ready = refA.current?.wheelsInfo.size === 4 && refB.current?.wheelsInfo.size === 4 && rapierWorld.current !== null;
        }
        assert.ok(ready, "two production trucks did not mount");
        const vehicleA = refA.current!;
        const vehicleB = refB.current!;
        const world = rapierWorld.current!;
        assert.ok(vehicleA.body.numColliders() > 0 && vehicleB.body.numColliders() > 0);
        assert.notEqual(
            vehicleA.body.collider(0).collisionGroups(),
            vehicleB.body.collider(0).collisionGroups(),
            "different trucks must receive different runtime collision groups",
        );

        let crossTruckContacts = 0;
        for (let tick = 0; tick < 240; tick += 1) {
            await act(async () => {
                vehicleA.setMovement({ forward: true, brake: false });
                await renderer!.advanceFrames(1, DT);
            });
            for (let index = 0; index < vehicleA.body.numColliders(); index += 1) {
                world.contactPairsWith(vehicleA.body.collider(index), (other) => {
                    if (other.parent()?.handle === vehicleB.body.handle) crossTruckContacts += 1;
                });
            }
            if (crossTruckContacts > 0) break;
        }
        assert.ok(crossTruckContacts > 0, "the two trucks passed through each other without a Rapier contact pair");
        const position = vehicleA.body.translation();
        const velocity = vehicleA.body.linvel();
        assert.ok([position.x, position.y, position.z, velocity.x, velocity.y, velocity.z].every(Number.isFinite));
        const rotation = vehicleA.body.rotation();
        assert.ok(Math.abs(Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) - 1) < 1e-3);
    } finally {
        if (renderer) {
            await act(async () => {
                await renderer!.unmount();
            });
        }
        disposeKhrBundle(bundleA, { disposeTemplate: true });
        disposeKhrBundle(bundleB, { disposeTemplate: true });
    }
});
