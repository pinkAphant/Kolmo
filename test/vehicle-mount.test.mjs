import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, createRef, Suspense } from "react";
import * as THREE from "three";
import { createRoot, extend } from "@react-three/fiber/legacy";
import { Physics } from "@pinkaphant/react-three-rapier";
import { Vehicle } from "@pinkaphant/kolmo";
import { compileKolmogorovRecipeBundle, disposeRigBundle, exportKolmogorovCarGlb } from "../dist/cars.js";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;

function namedMeshCenter(root, name) {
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

test("mounted sedan keeps wheel tuning and positions as its driver door swings", async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  const bundle = compileKolmogorovRecipeBundle({ archetype: "car-4door-trunk" });
  t.after(async () => {
    await act(async () => root.unmount());
    disposeRigBundle(bundle);
  });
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
  const assemblyBodies = () => new Set([handle.body, ...handle.asset.bodies.map(part => part.ref.current).filter(Boolean)]);
  const assemblyMass = () => [...assemblyBodies()].reduce((sum, body) => sum + body.mass(), 0);
  const colliderMasses = () => [...assemblyBodies()].flatMap(body =>
    Array.from({ length: body.numColliders() }, (_, i) => body.collider(i).mass()));
  const engine = bundle.bodies.find(b => b.nodeName === "engine");
  assert.ok(engine?.mass > 0);
  const originalBody = handle.body;
  const originalMasses = colliderMasses().sort((a, b) => a - b);
  // Each collider mass is one f32 value, so their f64 sum must match the recipe at f32 precision.
  // A body total is Rapier's running f32 sum over its colliders, which can round once per collider.
  const float32Epsilon = 2 ** -23;
  for (const removed of [false, true, false]) {
    const missingParts = new Set(removed ? ["engine"] : []);
    await act(async () => {
      const vehicle = h(Vehicle, { bundle, vehicleRef, missingParts });
      const physics = h(Physics, { timeStep: 1 / 60, interpolate: false }, vehicle);
      root.render(h(Suspense, { fallback: null }, physics));
    });
    assert.equal(vehicleRef.current.body, originalBody);
    const expected = bundle.totalDynamicMass - (removed ? engine.mass : 0);
    const actual = assemblyMass();
    const masses = colliderMasses();
    const total = masses.reduce((sum, mass) => sum + mass, 0);
    assert.ok(Math.abs(total - expected) <= float32Epsilon * expected, `collider masses total ${total} kg, expected ${expected} kg`);
    assert.ok(Math.abs(actual - expected) <= float32Epsilon / 2 * masses.length * expected, `Rapier assembly mass ${actual} kg, expected ${expected} kg`);
    if (!removed) assert.deepEqual(masses.sort((a, b) => a - b), originalMasses, "Reinstalling the engine must restore the original mass exactly");
  }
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
  const step = () => act(async () => { state.advance(clock += 1000 / 60); });
  for (let i = 0; i < 5; i++) await step();

  // Teleport the chassis: every visible tire has to go with it.
  const at = handle.body.translation();
  handle.body.setTranslation({ x: at.x + 20, y: at.y, z: at.z }, true);
  for (let i = 0; i < 5; i++) await step();
  const chassis = handle.body.translation();
  state.scene.updateMatrixWorld(true);
  for (const name of wheelNames) {
    const shown = namedMeshCenter(state.scene, name);
    assert.ok(shown.length > 0, `${name} is not drawn`);
    for (const center of shown) {
      assert.ok(Math.hypot(center.x - chassis.x, center.z - chassis.z) < 4, `${name} stayed behind at x=${center.x.toFixed(1)}`);
    }
  }

  handle.setDriverDoor(1.1, false);
  for (let i = 0; i < 90; i++) await step();
  const swung = handle.driverDoorAngle();
  assert.ok(swung > 0.3, `door swung only ${swung.toFixed(2)} rad`);
});

test("generated car.glb mounts with four ShapeCastWheels, settles at ride height and drives forward", async t => {
  const bytes = await exportKolmogorovCarGlb({ archetype: "car-4door-trunk" });
  const { CuboidCollider, RigidBody } = await import("@pinkaphant/react-three-rapier");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  const vehicleRef = createRef();
  let store;
  await act(async () => {
    const floor = h(RigidBody, { type: "fixed", colliders: false }, h(CuboidCollider, { args: [60, 0.5, 60], position: [0, -0.5, 0] }));
    const veh = h(Vehicle, { bytes, position: [0, 1.0, 0], vehicleRef });
    const physics = h(Physics, { timeStep: 1 / 60, interpolate: false }, floor, veh);
    store = root.render(h(Suspense, { fallback: null }, physics));
  });
  for (let i = 0; !vehicleRef.current && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  const handle = vehicleRef.current;
  assert.ok(handle, "car.glb Vehicle did not mount");
  assert.equal(handle.wheelsInfo.size, 4, "car.glb registered 4 ShapeCastWheels");
  const state = store.getState();
  let clock = 0;
  const step = () => act(async () => { state.advance(clock += 1000 / 60); });
  for (let i = 0; i < 60; i++) await step();
  const settled = handle.body.translation();
  assert.ok(Number.isFinite(settled.y) && settled.y > 0.2 && settled.y < 1.3, `car.glb settled cleanly at y=${settled.y}`);
  const wheels = [...handle.wheelsInfo.values()].map(ref => ref.current);
  assert.deepEqual(wheels.map(w => w.name).sort(), ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"]);
  for (const live of wheels) {
    const anchor = handle.asset.scene.getObjectByName(live.name);
    assert.ok(anchor, `missing ${live.name} anchor`);
    assert.ok(!handle.asset.bodies.some(part => part.object.name === live.name), `${live.name} has a duplicate rigid body`);
    assert.ok(live.rayHit, `${live.name} lost contact`);
    const rideHeight = live.rayShapeR - anchor.userData.ecctrl.position[1];
    assert.ok(Math.abs(settled.y - rideHeight) < 0.015, `${live.name} expected ride height ${rideHeight}, got ${settled.y}`);
  }

  handle.setMovement({ forward: true, brake: false });
  for (let i = 0; i < 90; i++) await step();
  const driven = handle.body.translation();
  t.diagnostic(`4 wheels grounded, ride height ${settled.y.toFixed(4)} m, forward travel ${(driven.z - settled.z).toFixed(4)} m`);
  assert.ok(driven.z > settled.z + 1.0, `car.glb accelerated forward from z=${settled.z.toFixed(2)} to z=${driven.z.toFixed(2)}`);
});

test("two cars collide solidly door-to-door and door-to-fender while window panes still drop cleanly inside their frames", async t => {
  const { CuboidCollider, RigidBody, useRapier } = await import("@pinkaphant/react-three-rapier");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  const b1 = compileKolmogorovRecipeBundle({ archetype: "suv-4door" });
  const b2 = compileKolmogorovRecipeBundle({ archetype: "suv-4door" });
  t.after(async () => {
    await act(async () => root.unmount());
    disposeRigBundle(b1);
    disposeRigBundle(b2);
  });
  const ref1 = createRef();
  const ref2 = createRef();
  let world, store;
  function Scene() {
    world = useRapier().world;
    return h("group", null,
      h(RigidBody, { type: "fixed", colliders: false }, h(CuboidCollider, { args: [60, 0.5, 60], position: [0, -0.5, 0] })),
      h(Vehicle, { bundle: b1, position: [0, 0.85, 0], vehicleRef: ref1 }),
      h(Vehicle, { bundle: b2, position: [2.85, 0.85, 0.7], rotation: [0, Math.PI, 0], vehicleRef: ref2 }),
    );
  }
  await act(async () => {
    store = root.render(h(Suspense, { fallback: null }, h(Physics, { timeStep: 1 / 60, interpolate: false }, h(Scene))));
  });
  for (let i = 0; (!ref1.current || !ref2.current) && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
  }
  assert.ok(ref1.current && ref2.current, "Both SUVs mounted");
  const state = store.getState();
  let clock = 0;
  const step = () => act(async () => { state.advance(clock += 1000 / 60); });
  for (let i = 0; i < 45; i++) await step();

  for (const j of ref1.current.asset.joints) {
    if ((j.first.object.name.startsWith("window_") || j.second.object.name.startsWith("window_")) && j.bounds) {
      if (typeof j.ref.current.configureMotorPosition === "function") {
        j.ref.current.configureMotorPosition(j.bounds[1], 400, 40);
      } else {
        world.impulseJoints.raw.jointConfigureMotorPosition(j.ref.current.handle, j.axis, j.bounds[1], 400, 40);
      }
    }
  }
  ref1.current.setDriverDoor(1.15, false);
  ref2.current.setDriverDoor(1.15, false);
  for (let i = 0; i < 75; i++) await step();

  const d1 = ref1.current.driverDoorAngle();
  const d2 = ref2.current.driverDoorAngle();
  assert.ok(d1 > 0.3 && d1 < 0.8 && d2 > 0.3 && d2 < 0.8, `opposing driver doors collided solidly at d1=${d1.toFixed(3)}, d2=${d2.toFixed(3)}`);
  for (const j of ref1.current.asset.joints) {
    if ((j.first.object.name.startsWith("window_") || j.second.object.name.startsWith("window_")) && j.bounds) {
      const restDy = j.second.position.y - j.first.position.y;
      const liveDy = j.ref.current.body2().translation().y - j.ref.current.body1().translation().y;
      assert.ok(Math.abs((restDy - liveDy) - j.bounds[1]) < 0.025, `${j.second.object.name} dropped cleanly to full travel`);
    }
  }
});

for (const hz of [30, 60, 120]) test(`roll an inverted sedan through Rapier at ${hz} Hz without snapping the chassis`, async t => {
  const { createWorld } = await import("koota");
  const { VehicleTrait, kolmoActions } = await import("../dist/ecs.js");
  const { CuboidCollider, RigidBody, useRapier } = await import("@pinkaphant/react-three-rapier");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  const bundle = compileKolmogorovRecipeBundle({ archetype: "car-4door-trunk" });
  const world = createWorld();
  t.after(async () => {
    await act(async () => root.unmount());
    disposeRigBundle(bundle);
    world.destroy();
  });
  const vehicleRef = createRef();
  let store, physics;
  function Scene() {
    physics = useRapier().world;
    return h("group", null,
      h(RigidBody, { type: "fixed", colliders: false }, h(CuboidCollider, { args: [60, .5, 60], position: [0, -.5, 0] })),
      h(Vehicle, { bundle, vehicleRef, position: [0, 1, 0], rotation: [0, 0, Math.PI] }));
  }
  await act(async () => {
    store = root.render(h(Suspense, {fallback: null}, h(Physics, {timeStep: "vary"}, h(Scene))));
  });
  for (let i = 0; !vehicleRef.current && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
  }
  const handle = vehicleRef.current;
  assert.ok(handle);
  const car = world.spawn(VehicleTrait({handle}));
  const flip = () => kolmoActions(world).flipVehicleUpright(physics, car);
  let clock = 0;
  const advance = async n => {
    for (let i = 0; i < n; i++) await act(async () => store.getState().advance(clock += 1000/hz));
  };
  await advance(1);
  assert.equal(flip(), false, "no airborne recovery");
  await advance(2 * hz - 1);
  const body = handle.body;
  const up = () => new THREE.Vector3(0,1,0).applyQuaternion(body.rotation()).y;
  assert.ok(up() < -.9, "starts on roof");
  const attached = () => handle.asset.joints.filter(j => j.ref.current?.isValid()).map(j => j.second.object.name);
  const before = attached();
  const pos = body.translation(), rot = body.rotation();
  assert.equal(flip(), true);
  assert.deepEqual(body.translation(), pos);
  assert.deepEqual(body.rotation(), rot);
  assert.equal(flip(), false, "cannot stack impulses during a roll");
  await advance(4 * hz);
  assert.deepEqual(attached(), before);
  assert.ok(up() > .95, "final chassis up " + up());
  assert.equal([...handle.wheelsInfo.values()].filter(w => w.current.rayHit).length, 4);
  assert.equal(flip(), false, "upright cars cannot jump");
});

async function mountCars(t, cars) {
  const { CuboidCollider, RigidBody, useRapier } = await import("@pinkaphant/react-three-rapier");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  const mounted = cars.map(({ archetype, ...props }) => ({ props, bundle: compileKolmogorovRecipeBundle({ archetype }), ref: createRef() }));
  t.after(async () => {
    await act(async () => root.unmount());
    for (const car of mounted) disposeRigBundle(car.bundle);
  });
  let world, store;
  function Scene() {
    world = useRapier().world;
    return h("group", null,
      h(RigidBody, { type: "fixed", colliders: false }, h(CuboidCollider, { args: [60, .5, 60], position: [0, -.5, 0] })),
      ...mounted.map((car, i) => h(Vehicle, { key: i, bundle: car.bundle, vehicleRef: car.ref, ...car.props })));
  }
  await act(async () => {
    store = root.render(h(Suspense, { fallback: null }, h(Physics, { timeStep: 1 / 60, interpolate: false }, h(Scene))));
  });
  for (let i = 0; mounted.some(car => !car.ref.current) && i < 200; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
  }
  let clock = 0;
  const advance = async n => { for (let i = 0; i < n; i++) await act(async () => store.getState().advance(clock += 1000 / 60)); };
  const partsOf = handle => new Map([[handle.body.handle, "Chassis"],
    ...handle.asset.bodies.filter(b => b.ref.current).map(b => [b.ref.current.handle, b.object.name])]);
  /** Solver contacts between two sets of bodies, as "a x b" names. */
  const touching = (first, second) => {
    const found = new Set();
    world.forEachCollider(a => world.contactPairsWith(a, b => {
      const from = a.parent()?.handle, to = b.parent()?.handle;
      if (from === to || !first.has(from) || !second.has(to)) return;
      world.contactPair(a, b, manifold => { if (manifold.numSolverContacts()) found.add([first.get(from), second.get(to)].sort().join(" x ")); });
    }));
    return [...found];
  };
  return { cars: mounted.map(car => car.ref.current), world, advance, partsOf, touching };
}

for (const archetype of ["pickup", "pickup-ext", "car-2door-trunk", "car-4door-trunk", "minivan", "suv-4door"]) {
  test(`${archetype} opens its door without a contact hook or fighting its own panels, then lands on its roof`, async t => {
    const { cars: [car, flipped], world, advance, partsOf, touching } = await mountCars(t, [
      { archetype, position: [0, .85, 0] },
      { archetype, position: [12, 2.4, 0], rotation: [0, 0, Math.PI] },
    ]);
    const parts = partsOf(car);
    const attached = () => car.asset.joints.filter(j => j.ref.current?.isValid()).length;
    const before = attached();
    world.forEachCollider(collider => assert.equal(collider.activeHooks(), 0, "no collider may run a contact hook"));
    await advance(45);
    assert.deepEqual(touching(parts, parts), []);
    car.setDriverDoor(1.05, false);
    await advance(75);
    assert.ok(car.driverDoorAngle() > .95, `door stopped at ${car.driverDoorAngle().toFixed(3)} rad`);
    assert.deepEqual(touching(parts, parts), []);
    assert.equal(attached(), before, "opening a door must not break anything off");
    assert.ok(flipped.body.translation().y > .3, `flipped car fell to y=${flipped.body.translation().y.toFixed(2)}`);
  });
}

test("cars crash into each other, and a panel that breaks off collides with its own car again", async t => {
  const { cars: [left, right], world, advance, partsOf, touching } = await mountCars(t, [
    { archetype: "car-4door-trunk", position: [0, .85, -5] },
    { archetype: "car-4door-trunk", position: [0, .85, 5], rotation: [0, Math.PI, 0] },
  ]);
  await advance(75);
  const joints = [left, right].flatMap(car => car.asset.joints.filter(j => j.ref.current?.isValid()));
  const launch = (car, speed) => {
    for (const handle of partsOf(car).keys()) world.getRigidBody(handle).setLinvel({ x: 0, y: 0, z: speed }, true);
  };
  launch(left, 14);
  launch(right, -14);
  const hits = new Set(), selfHits = new Set();
  let closest = Infinity;
  for (let i = 0; i < 90; i++) {
    await advance(1);
    for (const pair of touching(partsOf(left), partsOf(right))) hits.add(pair);
    for (const car of [left, right]) for (const pair of touching(partsOf(car), partsOf(car))) selfHits.add(pair);
    closest = Math.min(closest, right.body.translation().z - left.body.translation().z);
  }
  const broken = joints.filter(j => !j.ref.current?.isValid()).map(j => j.second.object.name);
  assert.ok(hits.size > 0, "the cars must touch");
  assert.ok(closest > 2, `cars passed into each other: centers ${closest.toFixed(2)} m apart`);
  assert.ok(broken.length > 0, "a 28 m/s head-on must break something off");
  assert.ok(selfHits.size > 0, "a broken-off panel must collide with its own car");
  t.diagnostic(`centers ${closest.toFixed(2)} m; broke ${broken.join(", ")}; loose panels hit ${[...selfHits].join(", ")}`);
});
