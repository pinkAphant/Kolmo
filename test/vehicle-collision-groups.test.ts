import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createRef } from "react";
import { act, create } from "@react-three/test-renderer";
import { CuboidCollider, RigidBody, useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { disposeKhrBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { Vehicle } from "../src/Vehicle.tsx";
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
    const tree = React.createElement(PhysicsWorld, {
        gravity: [0, -9.81, 0],
        children: [
            React.createElement(RapierBridge, { key: "bridge", out: rapierWorld }),
            React.createElement(
                RigidBody,
                { key: "ground", type: "fixed", colliders: false, position: [0, -0.5, 5] },
                React.createElement(CuboidCollider, { args: [100, 0.5, 100], friction: 0.9 }),
            ),
            React.createElement(Vehicle, { key: "vehA", bundle: bundleA, vehicleRef: refA, position: [0, spawnA, 0], canSleep: false }),
            React.createElement(Vehicle, { key: "vehB", bundle: bundleB, vehicleRef: refB, position: [0, spawnB, 4.2], canSleep: false }),
        ],
    });

    let renderer: Awaited<ReturnType<typeof create>> | undefined;
    try {
        await act(async () => {
            renderer = await create(tree);
        });
        assert.ok(renderer);
        const mountStarted = performance.now();
        let mountAttempts = 0;
        let ready = false;
        while (!ready && mountAttempts < 500 && performance.now() - mountStarted < 5000) {
            mountAttempts += 1;
            await act(async () => {
                await new Promise<void>((resolve) => setImmediate(resolve));
                await renderer!.update(tree);
                await renderer!.advanceFrames(1, DT);
            });
            ready = refA.current?.wheelsInfo.size === 4 && refB.current?.wheelsInfo.size === 4 && rapierWorld.current !== null;
        }
        assert.ok(ready, "two production trucks did not mount");
        const vehicleA = refA.current!;
        const vehicleB = refB.current!;
        const world = rapierWorld.current!;
        assert.ok(vehicleA.body.numColliders() > 0 && vehicleB.body.numColliders() > 0);
        const groupsA = vehicleA.body.collider(0).collisionGroups() >>> 0;
        const groupsB = vehicleB.body.collider(0).collisionGroups() >>> 0;
        const memberA = groupsA >>> 16;
        const filterA = groupsA & 0xffff;
        const memberB = groupsB >>> 16;
        const filterB = groupsB & 0xffff;
        assert.ok(
            (memberA & filterB) !== 0 && (memberB & filterA) !== 0,
            `chassis collision groups (0x${groupsA.toString(16)} vs 0x${groupsB.toString(16)}) must mutually collide`,
        );

        const bodiesOf = (vehicle: EcctrlVehicleHandle): Set<number> => {
            const handles = new Set<number>([vehicle.body.handle]);
            world.impulseJoints.forEach((joint) => {
                const h1 = joint.body1().handle;
                const h2 = joint.body2().handle;
                if (handles.has(h1)) handles.add(h2);
                else if (handles.has(h2)) handles.add(h1);
            });
            return handles;
        };
        const handlesA = bodiesOf(vehicleA);
        const handlesB = bodiesOf(vehicleB);

        let crossTruckContacts = 0;
        for (let tick = 0; tick < 240; tick += 1) {
            await act(async () => {
                vehicleA.setMovement({ forward: true, brake: false });
                await renderer!.advanceFrames(1, DT);
            });
            world.bodies.forEach((body) => {
                if (!handlesA.has(body.handle)) return;
                for (let index = 0; index < body.numColliders(); index += 1) {
                    world.contactPairsWith(body.collider(index), (other) => {
                        const parentHandle = other.parent()?.handle;
                        if (parentHandle !== undefined && handlesB.has(parentHandle)) {
                            crossTruckContacts += 1;
                        }
                    });
                }
            });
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

test("mounted chassis uses Rapier volume, rotated inertia and zero-mass sensors", async () => {
    const bundle = remix({ kind: "vehicle", body: "extended-cab-truck", paint: "#14532d" });
    const body = bundle.bodies.find(b => !b.joint && !b.isKinematic)!;
    body.mass = 400;
    body.localPosition = [0, 0, 0];
    body.localQuaternion = [0, 0, 0, 1];
    body.colliders = [
        { shape: { type: "box", size: [1, 1, 1] }, localPosition: [-3, 0, 0], localQuaternion: [0, 0, 0, 1] },
        { shape: { type: "box", size: [3, 1, 1] }, localPosition: [1, 0, 0],
          localQuaternion: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
    ];
    bundle.bodies = [body];
    bundle.triggers = [{
        nodeName: "Proximity", ownerBodyNodeName: body.nodeName, object: body.object,
        shape: { type: "sphere", radius: 5 }, localPosition: [20, 0, 0], localQuaternion: [0, 0, 0, 1],
    }];
    const ref = createRef<EcctrlVehicleHandle>();
    const tree = React.createElement(PhysicsWorld, {
        gravity: [0, 0, 0],
        children: React.createElement(Vehicle, { bundle, vehicleRef: ref }),
    });
    const renderer = await create(tree);
    try {
        const deadline = Date.now() + 10000;
        while (!ref.current?.body && Date.now() < deadline)
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
        const rb = ref.current!.body;
        const close = (actual: number, expected: number) =>
            assert.ok(Math.abs(actual - expected) < 0.01, `${actual} != ${expected}`);
        assert.equal(rb.numColliders(), 3);
        close(rb.mass(), 400);
        close(rb.collider(0).mass(), 100);
        close(rb.collider(1).mass(), 300);
        assert.ok(rb.collider(2).isSensor());
        close(rb.collider(2).mass(), 0);
        close(rb.localCom().x, 0);
        // The long box lies along Y. Parallel-axis terms add 1200 kg m² to Y and Z.
        const inertia = rb.principalInertia();
        const sorted = [inertia.x, inertia.y, inertia.z].sort((a,b) => a-b);
        close(sorted[0]!, 800 / 3);
        close(sorted[1]!, 3800 / 3);
        close(sorted[2]!, 4400 / 3);
    } finally {
        await renderer.unmount();
        disposeKhrBundle(bundle, { disposeTemplate: true });
    }
});
