import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, createRef, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber/legacy";
import { Physics } from "@pinkaphant/react-three-rapier";
import { Vehicle } from "@pinkaphant/kolmo";
import { disposeRigBundle } from "../dist/cars.js";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;
import { compileAssetRecipe, PlayContext, exportAssetGlb } from "@pinkaphant/kolmo";
import { createFlatSurface } from "@pinkaphant/kolmo/water";

async function mount(t, archetype, parameters = {}, glb = false) {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    extend(THREE);
    const canvas = { width: 640, height: 480 };
    const renderer = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
    const root = createRoot(canvas);
    await root.configure({ gl: renderer, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
    const recipe = { archetype, parameters };
    const source = glb
        ? { bytes: await exportAssetGlb(recipe) }
        : { bundle: compileAssetRecipe(recipe).bundle };
    t.after(async () => {
        await act(async () => root.unmount());
        if (source.bundle) disposeRigBundle(source.bundle);
    });
    const water = archetype.startsWith("watercraft/");
    const clock = { time: 0 },
        play = { waterRef: { current: { surface: createFlatSurface({ level: 0 }), clock } } };
    const vehicleRef = createRef();
    let store;
    await act(async () => {
        const v = h(Vehicle, { ...source, position: [0, water ? 0.15 : 30, 0], vehicleRef, buoyant: water });
        store = root.render(
            h(
                Suspense,
                { fallback: null },
                h(
                    Physics,
                    { timeStep: 1 / 60, interpolate: false },
                    h(PlayContext.Provider, { value: play }, v),
                ),
            ),
        );
    });
    for (let i = 0; !vehicleRef.current && i < 200; i++)
        await act(() => new Promise((r) => setTimeout(r, 20)));
    const handle = vehicleRef.current;
    assert.ok(handle, archetype);
    let ticks = 0;
    const step = async (count) => {
        for (let i = 0; i < count; i++)
            await act(async () => {
                clock.time = ++ticks / 60;
                store.getState().advance(clock.time * 1000);
            });
    };
    return { handle, step };
}

// Exercise the mounted controller and Rapier forces in both construction paths.
// Starting airborne isolates propulsion from runway and landing gear contact.
const powered = ["fishing", "speed", "tug", "classic", "pwc", "yacht", "sailboat"];
const aircraft = ["quad-drone", "helicopter", "prop-plane", "supersonic-jet", "starfighter", "jetpack"];
for (const glb of [false, true]) {
    for (const id of powered) {
        test(`${id} under power ${glb ? "astern from GLB" : "ahead from recipe"}`, async (t) => {
            const { handle, step } = await mount(t, "watercraft/" + id, {}, glb);
            await step(210);
            const start = handle.body.translation();
            handle.setMovement({ forward: !glb, backward: glb, brake: false });
            await step(90);
            const end = handle.body.translation();
            const sign = glb ? -1 : 1;
            assert.ok(handle.waterState.nozzleSubmerged > 0);
            assert.ok(Math.abs(end.y - start.y) < 0.5);
            assert.ok(sign * (end.z - start.z) > 0.05);
            assert.ok(sign * handle.body.linvel().z > 0.05);
            const radii = handle.asset.scene.userData.ecctrl.diskRadiiM;
            assert.equal(Object.keys(radii).length, handle.propellersInfo.size);
            for (const { current: p } of handle.propellersInfo.values()) {
                assert.ok(radii[p.name] > 0);
                if (sign * p.lz < 0) assert.equal(p.finalThrottle, 0);
            }
        });
    }
    for (const key of [...aircraft.map((id) => "aircraft/" + id), "space/spacecraft"]) {
        test(`${key} responds to throttle from ${glb ? "GLB" : "recipe"}`, async (t) => {
            const { handle, step } = await mount(t, key, {}, glb);
            await step(3);
            const start = handle.body.translation();
            handle.setMovement({ forward: true, throttleUp: true, brake: false });
            await step(90);
            const axis = ["aircraft/quad-drone", "aircraft/helicopter"].includes(key) ? "y" : "z";
            assert.ok(handle.body.translation()[axis] - start[axis] > 3);
            assert.ok(handle.body.linvel()[axis] > 5);
        });
    }
}
