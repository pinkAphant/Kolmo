import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, createRef, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber";
import { Physics } from "@react-three/rapier";
import { Vehicle } from "@pinkaphant/kolmo";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "../src/cars/index.ts";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;

function namedMeshCentre(root, name) {
  const found = [];
  root.traverse(object => {
    if (object.name !== name) return;
    let shown = true;
    for (let node = object; node; node = node.parent) shown &&= node.visible;
    const box = new THREE.Box3().setFromObject(object);
    if (shown && !box.isEmpty()) found.push(box.getCenter(new THREE.Vector3()));
  });
  return found;
}

test("a mounted car keeps its wheels on the chassis and hinges a door, not the chassis", async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  t.after(() => act(async () => root.unmount()));
  const recipe = CAR_RECIPE_PRESETS[Object.keys(CAR_RECIPE_PRESETS)[0]];
  const bundle = compileKolmogorovRecipeBundle(recipe.recipe);
  const vehicleRef = createRef();
  let store;
  await act(async () => {
    const physics = h(Physics, { timeStep: 1 / 60, interpolate: false }, h(Vehicle, { bundle, vehicleRef }));
    store = root.render(h(Suspense, { fallback: null }, physics));
  });
  for (let i = 0; !vehicleRef.current && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  const handle = vehicleRef.current;
  assert.ok(handle, "Vehicle did not mount");
  for (const authored of bundle.wheels) {
    const live = [...handle.wheelsInfo.values()].find(wheel => wheel.current.name === authored.nodeName)?.current;
    assert.ok(live, `${authored.nodeName} is not registered`);
    for (const key of ["maxBrakeTorque", "tireGripFactor", "driveTorqueWeight", "springK", "dampingC"]) {
      if (authored[key] !== undefined) assert.ok(Math.abs(live[key] - authored[key]) < 1e-3, `${authored.nodeName} ${key}: ${live[key]}, authored ${authored[key]}`);
    }
    assert.ok(Math.abs(live.rayShapeH - authored.width / 2) < 1e-6, `${authored.nodeName} width`);
  }
  const wheelNames = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"];
  const state = store.getState();
  let clock = 0;
  const step = () => act(async () => { state.advance(clock += 1 / 60); });
  for (let i = 0; i < 5; i++) await step();

  // Teleport the chassis: every visible tire has to go with it.
  const at = handle.body.translation();
  handle.body.setTranslation({ x: at.x + 20, y: at.y, z: at.z }, true);
  for (let i = 0; i < 5; i++) await step();
  const chassis = handle.body.translation();
  state.scene.updateMatrixWorld(true);
  for (const name of wheelNames) {
    const shown = namedMeshCentre(state.scene, name);
    assert.ok(shown.length > 0, `${name} is not drawn`);
    for (const centre of shown) {
      assert.ok(Math.hypot(centre.x - chassis.x, centre.z - chassis.z) < 4, `${name} stayed behind at x=${centre.x.toFixed(1)}`);
    }
  }

  assert.match(handle.doorName, /door/i);
  handle.setDoorOpen(handle.doorName, true);
  for (let i = 0; i < 90; i++) await step();
  const swung = Math.abs(handle.hingeAngle());
  assert.ok(swung > 0.3, `door swung only ${swung.toFixed(2)} rad`);
});
