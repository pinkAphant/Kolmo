import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber/legacy";
import { Physics, useRapier, useAfterPhysicsStep } from "@pinkaphant/react-three-rapier";
import { createWorld } from "koota";
import { WorldProvider } from "koota/react";
import { PlayContext, Prop, ARCHETYPE_CATALOG, WORKSTATIONS, buildWorkshop, newWorkshop } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@pinkaphant/kolmo/cad";

globalThis.self ??= globalThis;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE);

test("workshop assemblies mount and step in Rapier", async t => {
    const canvas = { width: 640, height: 480 };
    const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
    const root = createRoot(canvas);
    await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
    t.after(async () => act(async () => root.unmount()));
    const ecs = createWorld();
    const play = {
        getKeys: () => ({}), playerRef: { current: null }, actorRef: { current: null },
        camRef: { current: null }, rapierWorldRef: { current: null }, waterRef: { current: null },
        cameraColliderMeshes: [], registerCameraCollider() {}, setActorOverrideBundle() {},
        getViewModelSocket: () => null, triggerWeaponRecoil() {},
    };
    t.after(() => ecs.destroy());
    let world, store, steps = 0;
    function Probe() {
        world = play.rapierWorldRef.current = useRapier().world;
        useAfterPhysicsStep(() => { steps++; });
        return null;
    }
    const render = async child => {
        await act(async () => {
            store = root.render(h(Suspense, { fallback: null },
                h(Physics, { timeStep: 1 / 60, interpolate: false }, h(Probe), h(WorldProvider, { world: ecs }, h(PlayContext.Provider, { value: play }, child)))));
        });
    };
    await render(null);
    for (let i = 0; !world && i < 200; i++) await act(() => new Promise(r => setTimeout(r, 20)));
    assert.ok(world);
    let clock = 0;
    const drawings = ARCHETYPE_CATALOG.filter(e => e.kind === "cad");
    for (const station of [...Object.values(WORKSTATIONS), {archetypes:drawings.map(e => e.key)}]) {
        for (const key of station.archetypes) {
            await t.test(key, async () => {
                const drawing = drawings.find(e => e.key === key);
                const { bundle } = drawing ? drawing.compile() : buildWorkshop(newWorkshop(station, key));
                try {
                    await render(h(Prop, { bundle, id: key }));
                    assert.ok(world.bodies.len() > 0);
                    assert.ok(world.colliders.len() > 0);
                    const expected = bundle.bodies.filter(b => !b.isKinematic && b.hasExplicitMotion !== false && b.mass > 0)
                        .map(b => b.mass).sort((a,b) => a-b);
                    const actual = [];
                    world.forEachRigidBody(body => { if (body.isDynamic()) actual.push(body.mass()); });
                    if (bundle.wheels.length || bundle.propellers.length) {
                        // Fixed parts and noncontact wheel masses share the chassis.
                        const total = actual.reduce((sum,mass)=>sum+mass,0);
                        assert.ok(Math.abs(total-bundle.totalDynamicMass) <= 1e-5 * Math.max(total,1),
                            key + " mounted " + total + " kg, authored " + bundle.totalDynamicMass);
                    } else for (const mass of expected) {
                        const found = actual.findIndex(value => Math.abs(value - mass) <= 1e-4 * Math.max(1,mass));
                        assert.notEqual(found,-1,key + " missing Rapier mass " + mass + " in " + actual.join(","));
                        actual.splice(found,1);
                    }
                    const before = steps;
                    for (let i = 0; i < 8; ++i) {
                        await act(async () => store.getState().advance(clock += 1000 / 60));
                    }
                    assert.ok(steps > before, "Rapier must advance");
                    if (key === "furniture/living_credenza_hinged") {
                        const leaves = [];
                        world.forEachRigidBody(body => { if (body.isDynamic()) leaves.push(body); });
                        assert.equal(leaves.length, 2);
                        const leaf = leaves[0];
                        const start = leaf.translation();
                        const initial = leaf.rotation().y;
                        leaf.applyTorqueImpulse({ x: 0, y: 1, z: 0 }, true);
                        let angle = 0;
                        for (let i = 0; i < 20; i++) {
                            await act(async () => store.getState().advance(clock += 1000 / 60));
                            angle = Math.max(angle, Math.abs(leaf.rotation().y - initial));
                        }
                        const end = leaf.translation();
                        assert.ok(angle > .001 && angle < .72, "hinged leaf responds within its stops: " + angle);
                        assert.ok(Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) < .01);
                    }
                    world.forEachRigidBody(body => {
                        const { x, y, z } = body.translation();
                        assert.ok([x, y, z, body.mass(), body.rotation().w].every(Number.isFinite));
                    });
                } finally {
                    await render(null);
                    disposeKhrBundle(bundle);
                }
                assert.equal(world.bodies.len(), 0);
            });
        }
    }
});
