import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, createRef, StrictMode, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber";
import { Physics } from "@react-three/rapier";
import { createGamepadSnapshot } from "@pinkaphant/ecctrl/input";
import { buildCarVehicleInput, PlayContext, usePlay, Vehicle } from "@pinkaphant/kolmo";
import { readKolmoBundle } from "../src/cad/vehicleGlb.ts";

test("usePlay reads the public provider and explains a missing host", () => {
  function Reader() { return usePlay().label; }
  assert.throws(() => renderToStaticMarkup(h(Reader)), /PlayContext.Provider/);
  const tree = h(PlayContext.Provider, { value: { label: "host" } }, h(Reader));
  assert.equal(renderToStaticMarkup(tree), "host");
});

test("gamepad triggers drive, reverse and release without leaving stale input", () => {
  const gamepad = createGamepadSnapshot();
  gamepad.connected = true;
  const out = {};
  for (const t of [0.67, -0.55, 0.01, 0]) {
    gamepad.rt = Math.max(t, 0);
    gamepad.lt = Math.max(-t, 0);
    gamepad.throttle = t;
    buildCarVehicleInput({ keys: {}, gamepad }, out);
    assert.equal(out.forward, t > 0.02);
    assert.equal(out.backward, t < -0.02);
    assert.equal(out.throttle, Math.abs(t) > 0.02 ? t : undefined);
  }
});

function vehicleFixture(mass) {
  const scene = new THREE.Group();
  const object = new THREE.Group();
  object.name = "Chassis";
  const wheel = new THREE.Group();
  wheel.name = "Wheel";
  wheel.position.z = 1;
  scene.add(object, wheel);
  scene.userData.OMI_vehicle_wheel = [{ radius: 0.25, width: 0.15, propulsion: true }];
  wheel.userData.gltfExtensions = { OMI_vehicle_wheel: { wheel: 0 } };
  const pose = { localPosition: [0, 0, 0], localQuaternion: [0, 0, 0, 1] };
  const body = {
    ...pose, object, nodeName: object.name, isKinematic: false, joint: null, mass,
    colliders: [{ ...pose, shape: { type: "box", size: [2, 1, 2] } }],
  };
  return { scene, bodies: [body] };
}

test("reading the same GLB scene twice preserves its wheel and thruster tables", () => {
  const source = vehicleFixture();
  const rotor = new THREE.Group();
  rotor.name = "Rotor";
  source.scene.add(rotor);
  source.scene.userData.OMI_vehicle_thruster = [{ maxForce: 450 }];
  rotor.userData.gltfExtensions = { OMI_vehicle_thruster: { thruster: 0 } };
  for (let i = 0; i < 2; ++i) {
    const bundle = readKolmoBundle(source);
    assert.equal(bundle.wheels[0].radius, 0.25);
    assert.equal(bundle.propellers[0].maxThrust, 450);
  }
});

test("Rapier applies live density changes on the same chassis and restores authored budgets", async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  // No draw calls. Fiber mounts the real Physics, Vehicle, collider and wheel components.
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  t.after(() => act(async () => root.unmount()));
  const vehicleRef = createRef();
  async function mount(bundle, density, expectedKg) {
    await act(async () => {
      const vehicle = h(Vehicle, { bundle, density, vehicleRef });
      const physics = h(Physics, { paused: true, timeStep: "vary" }, vehicle);
      root.render(h(StrictMode, null, h(Suspense, { fallback: null }, physics)));
    });
    // Physics suspends during WASM initialization.
    for (let i = 0; !vehicleRef.current && i < 100; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    }
    assert.ok(vehicleRef.current, "Vehicle did not mount");
    assert.equal(vehicleRef.current.body.mass(), expectedKg);
    assert.equal(vehicleRef.current.wheelsInfo.size, 1);
    return vehicleRef.current.body;
  }
  const defaults = readKolmoBundle(vehicleFixture());
  const body = await mount(defaults, 100, 400);
  const handle = body.collider(0).handle;
  assert.equal(await mount(defaults, 200, 800), body);
  assert.equal(body.collider(0).handle, handle);
  await mount(defaults, undefined, 4);
  const authored = readKolmoBundle(vehicleFixture(650));
  await mount(authored, undefined, 650);
  await mount(authored, 150, 600);
  await mount(authored, undefined, 650);
});

test("Game's bound ControlLeft descends while Ctrl shortcuts do not drive the player", async () => {
  const { applyDriverKey } = await import("../src/driverKeys.ts");
  const keys = { descend: false, forward: false };
  const press = (code, type, ctrlKey) => applyDriverKey(keys, { code, type, ctrlKey });
  press("ControlLeft", "keydown", true);
  assert.equal(keys.descend, true);
  press("KeyW", "keydown", true);
  assert.equal(keys.forward, false);
  press("ControlLeft", "keyup", false);
  assert.equal(keys.descend, false);
  press("KeyW", "keydown", false);
  assert.equal(keys.forward, true);
  press("KeyW", "keyup", true);
  assert.equal(keys.forward, false);
});
