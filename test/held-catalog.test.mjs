import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber/legacy";
import { Physics, useRapier, useAfterPhysicsStep } from "@pinkaphant/react-three-rapier";
import { createWorld } from "koota";
import { WorldProvider } from "koota/react";
import { PlayContext, Firearm, HandheldSlotTrait, ARCHETYPE_CATALOG } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@pinkaphant/kolmo/cad";

globalThis.self ??= globalThis;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE);

test("held catalog items respond to game input and move a Rapier target", async t => {
    const canvas = { width: 640, height: 480 };
    const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
    const root = createRoot(canvas);
    await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
    t.after(async () => act(async () => root.unmount()));
    const ecs = createWorld();
    const hand = new THREE.Group();
    let shots = 0;
    ecs.add(HandheldSlotTrait());
    const play = {
        getKeys: () => ({}), playerRef: { current: null }, actorRef: { current: null },
        camRef: { current: null }, rapierWorldRef: { current: null }, waterRef: { current: null },
        cameraColliderMeshes: [], registerCameraCollider() {}, setActorOverrideBundle() {},
        getViewModelSocket: () => hand, triggerWeaponRecoil() { shots++; },
    };
    t.after(() => ecs.destroy());
    let rapier, world, store, steps = 0;
    function Probe() {
        rapier = useRapier().rapier;
        world = play.rapierWorldRef.current = useRapier().world;
        useAfterPhysicsStep(() => { steps++; });
        return null;
    }
    const render = async child => {
        await act(async () => {
            store = root.render(h(Suspense, { fallback: null },
                h(Physics, { gravity:[0,0,0], timeStep: 1 / 60, interpolate: false }, h(Probe), h(WorldProvider, { world: ecs }, h(PlayContext.Provider, { value: play }, child)))));
        });
    };
    await render(null);
    for (let i = 0; !world && i < 200; i++) await act(() => new Promise(r => setTimeout(r, 20)));
    assert.ok(world);
    let clock = 0;
    globalThis.window = new EventTarget();
    globalThis.document = Object.assign(new EventTarget(), {
        documentElement: {dataset:{}}, pointerLockElement: canvas,
    });
    t.after(() => { delete globalThis.document; delete globalThis.window; });
    const frame = () => act(async () => store.getState().advance(clock += 1000/60));
    const click = () => {
        document.dispatchEvent(Object.assign(new Event("pointerdown"), {button:0, pointerType:"mouse"}));
        document.dispatchEvent(new Event("pointerup"));
    };
    await render(h(Firearm));
    const camera = store.getState().camera;
    camera.position.set(0,0,0);
    camera.lookAt(0,0,-1);
    camera.updateMatrixWorld();
    for (const item of ARCHETYPE_CATALOG.filter(e=>e.group==="firearms")) {
        await t.test(item.id, async () => {
            await act(async () => ecs.set(HandheldSlotTrait, {active:"firearm",armory:item.id}));
            await frame();
            const rig = hand.children[0].children[0];
            const expected = item.build();
            try {
                const names = root => {
                    const result = [];
                    root.traverse(node=>{ if(node.isMesh) result.push(node.name); });
                    return result;
                };
                assert.deepEqual(names(rig),names(expected.scene));
            } finally { disposeKhrBundle(expected); }
            const target = world.createRigidBody(rapier.RigidBodyDesc.dynamic().setTranslation(0,0,-4));
            world.createCollider(rapier.ColliderDesc.cuboid(1,1,.1),target);
            try {
                const initialSteps = steps;
                await frame(); await frame();
                assert.ok(steps > initialSteps);
                const before = shots;
                document.documentElement.dataset.kolmoMenuOpen = "true";
                click();
                assert.equal(shots,before);
                document.documentElement.dataset.kolmoMenuOpen = "false";
                click();
                assert.equal(shots,before+1);
                for(let i=0;i<30 && target.linvel().z===0;i++) await frame();
                assert.ok(target.linvel().z<0,JSON.stringify(target.linvel()));
            } finally { world.removeRigidBody(target); }
        });
    }
    await render(null);
    assert.equal(hand.children.length,0);
});
