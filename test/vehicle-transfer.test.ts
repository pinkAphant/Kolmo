import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createElement as h } from "react";
import { createWorld } from "koota";
import { act, create } from "@react-three/test-renderer";
import { disposeKhrBundle, loadKhrGlb, patchGlbJsonChunk } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import { Vehicle } from "../src/Vehicle.tsx";
import { exportKolmogorovCarGlb } from "../src/cars/compiler.ts";
import { bakeGateAssetGlb } from "../src/gate.ts";
import { KolmoSceneReplay } from "../src/replay/index.ts";
import { kolmoActions, VehicleTrait, WorldProvider } from "../src/ecs/index.ts";
import { PlayContext, SkyTrait, type PlayContextValue } from "../src/playContext.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("Asset Gate preserves compound colliders, driver sockets and independent mounted lights after GLB reload", async () => {
    const bytes = await exportKolmogorovCarGlb(0xbfa4d5ac);
    const original = await loadKhrGlb(bytes);
    const baked = await bakeGateAssetGlb(bytes, { kind: "vehicle", targetMetres: 5.2 });
    const bundle = await loadKhrGlb(baked.glb);
    const world = createWorld(SkyTrait);
    const workLight = new THREE.SpotLight();
    workLight.name = "CargoLamp";
    bundle.scene.add(workLight);
    const play = { waterRef: { current: null } } as unknown as PlayContextValue;
    const tree = h(WorldProvider, { world, children: h(PlayContext.Provider, {
        value: play, children: h(PhysicsWorld, {
            children: [0, 1].map(i => h(Vehicle, { key: i, id: "car" + i, bundle, position: [10*i, 0, 0] })),
        }),
    }) });
    const renderer = await create(tree);
    try {
        assert.ok(original.bodies[0]!.colliders.length > 1);
        for (const b of original.bodies) {
            const after = bundle.bodies.find(body => body.nodeName === b.nodeName)!;
            assert.deepEqual(after.colliders.map(c => c.shape.type), b.colliders.map(c => c.shape.type));
            assert.deepEqual(after.breakaway, b.breakaway);
            assert.equal(after.hasExplicitCom, false);
            assert.equal(after.hasExplicitInertia, false);
        }
        assert.equal(bundle.wheels.length, 4);
        assert.deepEqual(bundle.flightTune, original.flightTune);
        assert.ok(Math.abs(bundle.wheels[0]!.radius - original.wheels[0]!.radius * baked.scaleApplied) < 1e-6);
        for (const [name, alias] of [["Socket_DriverSeat", "driverSeat"], ["Socket_DriverExit", "driverExit"]]) {
            const a = new THREE.Vector3(...bundle.sockets[name]!);
            assert.ok(a.distanceTo(new THREE.Vector3(...bundle.sockets[alias]!)) < 1e-6);
        }
        const deadline = Date.now() + 10000;
        while (world.query(VehicleTrait).length < 2 && Date.now() < deadline)
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
        const [first, second] = world.query(VehicleTrait);
        const a = first!.get(VehicleTrait)!, b = second!.get(VehicleTrait)!;
        for (const car of [a,b]) {
            assert.equal(car.lights!.length, 2);
            assert.ok(car.lensMaterials!.length);
            for (const lamp of car.lights!) {
                assert.equal(lamp.target.parent, lamp);
                const beam = lamp.target.position.clone().normalize().applyQuaternion(lamp.quaternion);
                assert.ok(beam.z > 0.99 && beam.y < 0);
                assert.equal(lamp.intensity, 240);
            }
        }
        assert.notEqual(a.lensMaterials![0], b.lensMaterials![0]);
        kolmoActions(world).setVehicleHeadlights(first, false);
        assert.ok(a.lights!.every(lamp => !lamp.visible));
        assert.ok(b.lights!.every(lamp => lamp.visible));
        assert.ok(a.lensMaterials!.every(mat => mat.emissiveIntensity === 0));
        assert.ok(b.lensMaterials!.every(mat => mat.emissiveIntensity > 0));
        assert.equal(a.bundle!.scene.getObjectByName("CargoLamp")!.visible, true);
        await act(() => { world.set(SkyTrait, { sky: "dusk" }); });
        assert.equal(b.lights![0]!.intensity, 1080);
        await act(() => { world.set(SkyTrait, { sky: "night" }); });
        assert.equal(b.lights![0]!.intensity, 2400);
        assert.equal(a.lights![0]!.visible, false);
    } finally {
        await renderer.unmount();
        world.destroy();
        for (const asset of [original, baked.bundle, bundle]) disposeKhrBundle(asset);
    }
});

test("replay GLB preserves clip samples, respects subarray boundaries and rejects invalid KHR motion", async () => {
    const track = new THREE.VectorKeyframeTrack("Car.position", [0, 1], [0, 1, 2, 4, 5, 6]);
    const replay = KolmoSceneReplay.fromAnimationClip(new THREE.AnimationClip("Run", 1, [track]));
    const bytes = await replay.exportGlb(undefined, "Run");
    const padded = new Uint8Array(bytes.length + 12);
    padded.set(bytes, 4);
    const parsed = await KolmoSceneReplay.parseGlb(padded.subarray(4, -8));
    assert.equal(parsed.clips[0]!.name, "Run");
    assert.deepEqual(parsed.replay.toAnimationClip().tracks[0]!.values, track.values);
    const corrupt = patchGlbJsonChunk(bytes.slice().buffer, json => {
        json.nodes![0]!.extensions = { KHR_physics_rigid_bodies: { motion: { mass: -1 } } };
    });
    await assert.rejects(KolmoSceneReplay.parseGlb(corrupt), /mass/);
    await assert.rejects(KolmoSceneReplay.parseGlb(bytes.subarray(1)));
});
