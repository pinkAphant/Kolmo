import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, createRef, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber";
import { HeightfieldCollider, Physics, RigidBody } from "@react-three/rapier";
import { TimeControl } from "@pinkaphant/ecctrl/time";
import { Vehicle } from "@pinkaphant/kolmo";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "../src/cars/index.ts";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE);

// A 4 m grid, like the island. Wheel casts lose precision against one huge box.
const CELLS = 150;
const GROUND = new Array((CELLS + 1) ** 2).fill(0);

/** Mounts one garage car on flat asphalt with the same physics setup as `Game`. */
async function onRoad(t, preset, slope = 0) {
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  t.after(() => act(async () => root.unmount()));
  const bundle = compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS[preset].recipe);
  const vehicleRef = createRef();
  let store;
  await act(async () => {
    store = root.render(h(Suspense, { fallback: null }, h(Physics, { paused: true, timeStep: "vary" },
      h(TimeControl),
      h(RigidBody, { type: "fixed", colliders: false, rotation: [0, 0, slope] }, h(HeightfieldCollider, { args: [CELLS, CELLS, GROUND, { x: 600, y: 1, z: 600 }], friction: 0.8 })),
      h(Vehicle, { bundle, vehicleRef, position: [0, 1.05, 0] }))));
  });
  for (let i = 0; !vehicleRef.current && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  const car = vehicleRef.current;
  assert.ok(car, "car did not mount");
  let clock = 0;
  const run = seconds => act(async () => { for (let i = 0; i < seconds * 60; i++) store.getState().advance(clock += 1 / 60); });
  const read = () => {
    const p = car.body.translation(), q = car.body.rotation(), v = car.body.linvel();
    return {
      x: p.x, z: p.z, speed: Math.hypot(v.x, v.z),
      yaw: THREE.MathUtils.radToDeg(Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y))),
      upright: 1 - 2 * (q.x * q.x + q.z * q.z),
    };
  };
  /** Holds keys the way `usePilotDriver` does: fresh input every frame. */
  const hold = async (keys, seconds) => {
    for (let i = 0; i < seconds * 60; i++) {
      car.setMovement({ forward: false, backward: false, steerLeft: false, steerRight: false, brake: false, ...keys });
      await run(1 / 60);
    }
  };
  await hold({ brake: true }, 2);
  return { hold, read };
}

for (const preset of ["stock-pickup", "street-sedan"]) {
  test(`${preset} launches straight, turns with the gas down and stops`, async t => {
    const { hold, read } = await onRoad(t, preset);
    await hold({ forward: true }, 4);
    const launched = read();
    t.diagnostic(`4 s flat out: ${launched.speed.toFixed(1)} m/s, yaw ${launched.yaw.toFixed(1)} deg`);
    assert.ok(Math.abs(launched.yaw) < 3, `spun ${launched.yaw.toFixed(1)} deg with no steering`);
    assert.ok(launched.speed > 10, `only reached ${launched.speed.toFixed(1)} m/s`);

    await hold({ forward: true, steerLeft: true }, 1);
    await hold({ forward: true }, 1.5);
    const turned = read();
    t.diagnostic(`after a left with the gas down: yaw ${turned.yaw.toFixed(1)} deg`);
    assert.ok(turned.yaw > 5 && turned.yaw < 60, `turn ended at ${turned.yaw.toFixed(1)} deg`);
    assert.ok(turned.upright > 0.95, "rolled over");

    await hold({ brake: true }, 4);
    assert.ok(read().speed < 0.2, `still moving at ${read().speed.toFixed(2)} m/s`);
  });

  test(`${preset} stays put on a hill with the parking brake`, async t => {
    const { hold, read } = await onRoad(t, preset, 0.1);
    const parked = read();
    await hold({ brake: true }, 10);
    const after = read();
    const drift = Math.hypot(after.x - parked.x, after.z - parked.z);
    t.diagnostic(`drifted ${drift.toFixed(2)} m in 10 s`);
    assert.ok(drift < 0.5, `drifted ${drift.toFixed(2)} m`);
  });
}
