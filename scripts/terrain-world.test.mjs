import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement as h, StrictMode, Suspense } from "react";
import { createRoot, extend } from "@react-three/fiber";
import { Physics, useRapier } from "@react-three/rapier";
import * as THREE from "three";
import { createTerrainWorld, StreamedTerrain, PlayContext } from "@pinkaphant/kolmo";

const settings = { seed: 314159, tileSize: 32, segments: 8, radius: 1 };
const tileAt = (world, x, z) => world.getSnapshot().find(t => t.position[0] === x && t.position[2] === z);

test("terrain focus keeps a bounded active window, reuses neighbours and generates deterministic seams", () => {
  const world = createTerrainWorld(settings);
  const twin = createTerrainWorld(settings);
  const other = createTerrainWorld({ ...settings, seed: 314160 });
  const initial = world.getSnapshot();
  assert.equal(initial.length, 9);
  assert.deepEqual(initial, twin.getSnapshot());
  assert.notDeepEqual(initial[4].heights, other.getSnapshot()[4].heights);
  const left = tileAt(world, -16, 16), right = tileAt(world, 16, 16);
  const top = tileAt(world, 16, 48);
  for (let j = 0; j <= 8; j++) {
    assert.equal(left.heights[8 * 9 + j], right.heights[j]);
    assert.equal(right.heights[j * 9 + 8], top.heights[j * 9]);
  }
  world.setFocus(4, 8);
  assert.equal(world.getSnapshot(), initial);
  world.setFocus(32, 0);
  assert.equal(world.getSnapshot().length, 9);
  assert.equal(tileAt(world, 16, 16), right);
  assert.equal(tileAt(world, -16, 16), undefined);
  world.setFocus(-0.01, -0.01);
  assert.ok(tileAt(world, -48, -48));
  world.setFocus(0, 0);
  assert.deepEqual(world.getSnapshot(), initial);
  world.dispose(); twin.dispose(); other.dispose();
  assert.equal(world.getSnapshot().length, 0);
  assert.throws(() => world.setFocus(0, 0), /disposed/);
});

test("cross-tile edits update only affected tiles, undo/redo and persist through eviction and reload", () => {
  const world = createTerrainWorld(settings);
  const base = tileAt(world, 16, 16);
  const untouched = tileAt(world, 48, 48);
  let updates = 0;
  const stop = world.subscribe(() => updates++);
  world.edits.sculpt({ x: 32, z: 16, radius: 8, value: 4, mode: "add" });
  const left = tileAt(world, 16, 16), right = tileAt(world, 48, 16);
  assert.equal(updates, 1);
  assert.equal(tileAt(world, 48, 48), untouched);
  assert.notEqual(left, base);
  assert.equal(left.heights[8 * 9 + 4], Math.fround(base.heights[8 * 9 + 4] + 4));
  for (let j = 0; j <= 8; j++) assert.equal(left.heights[8 * 9 + j], right.heights[j]);
  world.edits.undoTerrain();
  assert.deepEqual(tileAt(world, 16, 16).heights, base.heights);
  world.edits.redoTerrain();
  assert.deepEqual(tileAt(world, 16, 16).heights, left.heights);
  const saved = JSON.parse(JSON.stringify(world.edits.snapshot()));
  world.setFocus(1000, 1000);
  world.setFocus(0, 0);
  assert.deepEqual(tileAt(world, 16, 16).heights, left.heights);
  const reloaded = createTerrainWorld(settings, saved);
  assert.deepEqual(reloaded.getSnapshot(), world.getSnapshot());
  assert.throws(() => createTerrainWorld({ ...settings, seed: 0 }, saved), /World recipe mismatch/);
  stop(); world.dispose(); reloaded.dispose();
});

test("StreamedTerrain mounts real Rapier colliders and updates them on edit and eviction", async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  extend(THREE);
  const canvas = { width: 640, height: 480 };
  const gl = { domElement: canvas, render() {}, setPixelRatio() {}, setSize() {}, shadowMap: {} };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { ...canvas, left: 0, top: 0 }, dpr: 1, frameloop: "never" });
  const world = createTerrainWorld({ ...settings, radius: 0, amplitude: 0 });
  const cameraMeshes = new Set();
  const play = { registerCameraCollider(mesh) { if (mesh) { cameraMeshes.add(mesh); return () => cameraMeshes.delete(mesh); } } };
  let physics;
  function Probe() { physics = useRapier(); return null; }
  t.after(async () => { await act(async () => root.unmount()); world.dispose(); });
  await act(async () => root.render(h(StrictMode, null, h(Suspense, { fallback: null },
    h(PlayContext.Provider, { value: play }, h(Physics, { paused: true, colliders: false },
      h(StreamedTerrain, { world }), h(Probe)))))));
  for (let i = 0; !physics && i < 100; i++) await act(async () => new Promise(r => setTimeout(r, 20)));
  assert.ok(physics, "Rapier did not mount");
  const rayHeight = (x, z) => {
    physics.world.step();
    const ray = new physics.rapier.Ray({ x, y: 100, z }, { x: 0, y: -1, z: 0 });
    const hit = physics.world.castRay(ray, 200, true);
    return hit ? 100 - hit.timeOfImpact : null;
  };
  assert.equal(physics.world.colliders.len(), 1);
  assert.equal(cameraMeshes.size, 1);
  assert.equal(rayHeight(16, 16), 0);
  await act(async () => world.edits.sculpt({ x: 16, z: 16, radius: 10, value: 5, mode: "add" }));
  assert.equal(physics.world.colliders.len(), 1);
  assert.ok(Math.abs(rayHeight(16, 16) - 5) < 1e-4);
  const mesh = [...cameraMeshes][0];
  assert.equal(mesh.geometry.attributes.position.getY(4 * 9 + 4), 5);
  await act(async () => world.setFocus(64, 0));
  assert.equal(physics.world.colliders.len(), 1);
  assert.equal(cameraMeshes.size, 1);
  assert.equal(rayHeight(16, 16), null);
  assert.equal(rayHeight(80, 16), 0);
  await act(async () => world.setFocus(0, 0));
  assert.ok(Math.abs(rayHeight(16, 16) - 5) < 1e-4);
});
