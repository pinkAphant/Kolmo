import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createRef } from "react";
import { act, create } from "@react-three/test-renderer";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { disposeKhrBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import { KhrVehicle } from "@khr3/core/vehicle";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { remix } from "../src/remix.ts";
import { computeBundleLowestTireY } from "../src/world.ts";

const DT = 1 / 60;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("a remixed hunter-green extended-cab truck drives forward on the production physics stack", async () => {
    const bundle = remix({ kind: "vehicle", body: "extended-cab-truck", paint: "#14532d" });
    const vehicleRef = createRef<EcctrlVehicleHandle>();
    const lowestTireY = computeBundleLowestTireY(bundle);
    const tree = React.createElement(PhysicsWorld, {
        gravity: [0, -9.81, 0],
        children: [
            React.createElement(
                RigidBody,
                { key: "ground", type: "fixed", colliders: false, position: [0, -0.5, 0] },
                React.createElement(CuboidCollider, { args: [100, 0.5, 100], friction: 0.9 }),
            ),
            React.createElement(KhrVehicle, {
                key: "truck",
                bundle,
                vehicleRef,
                position: [0, -lowestTireY + 0.03, 0],
                canSleep: false,
            }),
        ],
    });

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
            ready = vehicleRef.current?.wheelsInfo.size === 4;
        }
        assert.ok(ready, "remixed truck did not mount all four production wheels");

        const vehicle = vehicleRef.current!;
        const start = vehicle.body.translation();
        for (let tick = 0; tick < 180; tick += 1) {
            await act(async () => {
                vehicle.setMovement({ forward: true, brake: false });
                await renderer!.advanceFrames(1, DT);
            });
            if ((tick + 1) % 30 === 0) {
                const point = vehicle.body.translation();
                const speed = vehicle.body.linvel();
                const rotation = vehicle.body.rotation();
                console.log("remix-drive", tick + 1, point, speed, rotation);
            }
        }

        const end = vehicle.body.translation();
        const velocity = vehicle.body.linvel();
        assert.ok(
            end.z - start.z > 3,
            `expected remixed truck to drive more than 3 m, actual ${(end.z - start.z).toFixed(3)} m`,
        );
        assert.ok(velocity.z > 0.5, `expected continued forward speed, actual ${velocity.z.toFixed(3)} m/s`);
        assert.ok([end.x, end.y, end.z, velocity.x, velocity.y, velocity.z].every(Number.isFinite));
    } finally {
        if (renderer) {
            await act(async () => {
                await renderer!.unmount();
            });
        }
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }
});
