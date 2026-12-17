import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { extractAndDecimateMeshes } from "../site/stations/tracing/meshDecimator.ts";
import { buildHighPolyGuideBvh } from "../site/stations/tracing/bvhSurfaceSnap.ts";
import { sampleSurfaceIntersection } from "../site/stations/tracing/traceMath.ts";

test("Garage keeps wheel paths and Flight uses leaf names on identical geometry", () => {
  const root = new THREE.Group();
  const wheel = new THREE.Group();
  wheel.name = "Wheel_FL";
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3));
  mesh.name = "Rim";
  root.add(wheel);
  wheel.add(mesh);
  wheel.position.x = 3;
  root.updateMatrixWorld(true);
  for (const naming of ["path", "leaf"]) {
    const batch = extractAndDecimateMeshes(root, new THREE.Matrix4(), 100, { naming });
    assert.equal(batch.partStats[0].rawName, naming === "path" ? "Wheel_FL/Rim" : "Rim");
    assert.equal(batch.triCount, 12);
    assert.equal(Math.min(...batch.positions.filter((_, i) => i % 3 === 0)), 2.5);
    batch.materials.forEach(m => m.dispose());
  }
  const guide = buildHighPolyGuideBvh(root, { rotDeg: [0, 0, 0], targetLengthM: 6 });
  assert.deepEqual(guide.boundsSizeM, [2, 4, 6]);
  guide.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test("trace normals face the ray after nonuniform scaling", () => {
  const sample = sampleSurfaceIntersection(new THREE.Vector3(1, 2, 3), new THREE.Vector3(1, 1, 0),
    new THREE.Vector3(0, 1, 0), new THREE.Matrix4().makeScale(2, 1, 1));
  assert.deepEqual(sample.point, [1, 2, 3]);
  assert.ok(new THREE.Vector3(...sample.normal).distanceTo(new THREE.Vector3(-1, -2, 0).normalize()) < 1e-6);
});
