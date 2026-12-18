import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";

if (typeof globalThis.self === "undefined") globalThis.self = globalThis;
const { bakeGateAssetGlb } = await import("../src/gate.ts");
const { exportKhrGlb } = await import("../src/cad/khr/index.ts");

/** A 1 m two-bone character, the size a normalised export arrives at. */
function smallCharacter() {
  const geometry = new THREE.BoxGeometry(0.2, 1, 0.1, 1, 2, 1).translate(0, 0.5, 0);
  const count = geometry.attributes.position.count;
  const index = [], weight = [];
  for (let i = 0; i < count; i++) {
    index.push(geometry.attributes.position.getY(i) > 0.5 ? 1 : 0, 0, 0, 0);
    weight.push(1, 0, 0, 0);
  }
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(index, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weight, 4));
  const hips = new THREE.Bone(), chest = new THREE.Bone();
  hips.name = "hips";
  chest.name = "chest";
  chest.position.y = 0.75;
  hips.add(chest);
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  const scene = new THREE.Group();
  scene.add(mesh, hips);
  scene.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([hips, chest]));
  return scene;
}

test("resizing a skinned character keeps the posed mesh at the target height", async () => {
  const glb = await exportKhrGlb(smallCharacter(), []);
  const baked = await bakeGateAssetGlb(glb, { kind: "character" });
  assert.ok(Math.abs(baked.sizeM[1] - 1.75) < 0.01, `reported ${baked.sizeM[1]}`);
  baked.bundle.scene.updateMatrixWorld(true);
  const posed = new THREE.Box3();
  baked.bundle.scene.traverse(object => {
    if (!object.isSkinnedMesh) return;
    object.skeleton.update();
    const point = new THREE.Vector3();
    for (let i = 0; i < object.geometry.attributes.position.count; i++) {
      posed.expandByPoint(object.getVertexPosition(i, point).applyMatrix4(object.matrixWorld));
    }
  });
  assert.ok(Math.abs(posed.max.y - posed.min.y - 1.75) < 0.01, `posed ${posed.max.y - posed.min.y}`);
});
