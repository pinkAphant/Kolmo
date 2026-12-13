import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { ensureHeadlessFileReader, loadKhrGlb } from '@khr3/core';
import {
  buildAttachmentSockets,
  buildGlbWrapperMatrix,
  buildMeleeWeapon,
  buildReplacementGrip,
  clipSceneBelowY,
  computeMeleeMassProperties,
  countGeometryTriangles,
  defaultOffHand,
  defaultPrimaryHand,
  disposeObjectTree,
  enumerateMeshes,
  exportMeleeKhrGlb,
  extractBladeSegmentLocal,
  getMeleeSwingWindow,
  inspectImportedGlb,
  isWithinMeleeSwingWindow,
  MELEE_FINGER_SOCKET_NAMES,
  MELEE_PRESETS,
  restoreOriginalScene,
  stepChainsawContact,
  stepMeleeSwingContact,
  validateMeleeSiBounds,
} from '../src/melee/index.ts';

function computeChildWorldBox(node: THREE.Object3D): THREE.Box3 {
  node.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(node);
}

test('all 13 MELEE_PRESETS pass SI Box3 bounds, [1,1,1] node scales, flatShading, flush tang collars, and canonical IK_Pinky_* sockets', () => {
  assert.equal(MELEE_PRESETS.length, 13);

  for (const preset of MELEE_PRESETS) {
    const primary = defaultPrimaryHand(preset.params.gripRadius);
    const offhand = defaultOffHand(preset.params.gripRadius);
    const root = buildMeleeWeapon(preset.params, primary, offhand);

    // 1. SI Box3 bounds gate (0.15 m – 2.20 m)
    const si = validateMeleeSiBounds(root, 0.15, 2.2);
    assert.equal(si.passed, true, `${preset.id} failed SI bounds: ${si.message}`);

    // 2. Unit [1,1,1] scale across every node + flatShading: true on all procedural materials
    root.traverse((obj) => {
      assert.equal(obj.scale.x, 1, `${preset.id} node ${obj.name} non-unit scale.x=${obj.scale.x}`);
      assert.equal(obj.scale.y, 1, `${preset.id} node ${obj.name} non-unit scale.y=${obj.scale.y}`);
      assert.equal(obj.scale.z, 1, `${preset.id} node ${obj.name} non-unit scale.z=${obj.scale.z}`);
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          assert.equal(
            'flatShading' in mat && (mat as THREE.MeshStandardMaterial).flatShading,
            true,
            `${preset.id} mesh ${obj.name} material must use flatShading: true`,
          );
        }
      }
    });

    // 3. Canonical palm, structural, and all 10 finger sockets (including IK_Pinky_Primary/Secondary)
    for (const name of [
      'IK_Palm_Primary',
      'IK_Palm_Secondary',
      'Socket_Grip_R',
      'Socket_Grip_Offhand_L',
      'Socket_Guard',
      'Socket_Blade',
      'Socket_Pommel',
      ...MELEE_FINGER_SOCKET_NAMES,
    ]) {
      const sock = root.getObjectByName(name);
      assert.ok(sock, `${preset.id} missing canonical socket ${name}`);
    }
    assert.equal(root.getObjectByName('IK_Pinky_Primary')?.userData.socketId, 'finger_pinky_primary');
    assert.equal(root.getObjectByName('IK_Pinky_Secondary')?.userData.socketId, 'finger_pinky_secondary');
    assert.equal(root.getObjectByName('IK_Little_Primary'), undefined);
    assert.equal(root.getObjectByName('IK_Little_Secondary'), undefined);

    // 4. Flush tang collars: zero air-gaps between Grip, Pommel, Guard/Collar, and Blade/Head
    const grip = root.getObjectByName('Grip');
    assert.ok(grip, `${preset.id} missing Grip`);
    const gripBox = computeChildWorldBox(grip);

    const pommel = root.getObjectByName('Pommel') ?? root.getObjectByName('Pommel_Butt_Cap');
    assert.ok(pommel, `${preset.id} missing Pommel/ButtCap`);
    const pommelBox = computeChildWorldBox(pommel);
    assert.ok(
      pommelBox.max.y >= gripBox.min.y - 0.002,
      `${preset.id} has pommel air-gap: pommelMaxY=${pommelBox.max.y} < gripMinY=${gripBox.min.y}`,
    );

    const guard = root.getObjectByName('Guard') ?? root.getObjectByName('Guard_Tang_Collar');
    assert.ok(guard, `${preset.id} missing Guard/Guard_Tang_Collar`);
    const guardBox = computeChildWorldBox(guard);
    assert.ok(
      guardBox.min.y <= gripBox.max.y + 0.002,
      `${preset.id} has guard air-gap: guardMinY=${guardBox.min.y} > gripMaxY=${gripBox.max.y}`,
    );

    disposeObjectTree(root);
  }
});

test('stepMeleeSwingContact detects physical longsword hit at z=0.46 and misses out-of-range dagger or distant dummy at z=2.0', () => {
  const longSword = MELEE_PRESETS.find((p) => p.id === 'long_sword')!;
  const dagger = MELEE_PRESETS.find((p) => p.id === 'dagger')!;

  const makeDummyMatrix = (z: number) => {
    const dummyPivot = new THREE.Group();
    dummyPivot.position.set(0, -0.22, z);
    dummyPivot.updateMatrixWorld(true);
    return dummyPivot.matrixWorld.clone();
  };

  const sweepWeapon = (preset: typeof longSword, dummyZ: number) => {
    const root = buildMeleeWeapon(
      preset.params,
      defaultPrimaryHand(preset.params.gripRadius),
      defaultOffHand(preset.params.gripRadius),
    );
    const bladeSeg = extractBladeSegmentLocal(root);
    const pivot = new THREE.Group();
    pivot.add(root);

    const dummyMat = makeDummyMatrix(dummyZ);
    const prevBase = new THREE.Vector3();
    const prevTip = new THREE.Vector3();
    const currBase = new THREE.Vector3();
    const currTip = new THREE.Vector3();

    pivot.rotation.set(-0.35, 0.14, 0.18);
    pivot.position.set(-0.03, 0.04, -0.04);
    pivot.updateMatrixWorld(true);
    prevBase.copy(bladeSeg.baseLocal).applyMatrix4(root.matrixWorld);
    prevTip.copy(bladeSeg.tipLocal).applyMatrix4(root.matrixWorld);

    pivot.rotation.set(1.18, -0.1, -0.12);
    pivot.position.set(0.0, 0.02, 0.04);
    pivot.updateMatrixWorld(true);
    currBase.copy(bladeSeg.baseLocal).applyMatrix4(root.matrixWorld);
    currTip.copy(bladeSeg.tipLocal).applyMatrix4(root.matrixWorld);

    const result = stepMeleeSwingContact({
      prevBase,
      prevTip,
      currBase,
      currTip,
      dt: 0.02,
      dummyWorldMatrix: dummyMat,
      dummyTorsoHalfExtents: [0.1, 0.17, 0.055],
      dummyTorsoCenterLocal: [0, 0.52, 0],
      dummyPostRadius: 0.03,
      dummyPostHeight: 0.44,
      weaponMassKg: bladeSeg.estimatedMassKg,
    });
    disposeObjectTree(root);
    return result;
  };

  const hitResult = sweepWeapon(longSword, 0.46);
  assert.equal(hitResult.hit, true);
  assert.ok(hitResult.hitPointWorld !== null);
  assert.ok(hitResult.tipSpeedMps > 5, `expected positive tipSpeedMps, got ${hitResult.tipSpeedMps}`);
  assert.ok(hitResult.impulseNs > 1, `expected positive impulseNs, got ${hitResult.impulseNs}`);
  assert.ok(hitResult.signedTiltTorque > 0, `expected positive +X tilt torque, got ${hitResult.signedTiltTorque}`);

  const daggerMiss = sweepWeapon(dagger, 0.46);
  assert.equal(daggerMiss.hit, false, 'short out-of-range dagger should not hit dummy at z=0.46');
  assert.equal(daggerMiss.impulseNs, 0);

  const farDummyMiss = sweepWeapon(longSword, 2.0);
  assert.equal(farDummyMiss.hit, false, 'longsword should not hit distant dummy at z=2.0');
  assert.equal(farDummyMiss.impulseNs, 0);
});

test('KHR melee physics GLB export -> loadKhrGlb round-trip preserves rigid body, collider, and canonical sockets', async () => {
  ensureHeadlessFileReader();
  const preset = MELEE_PRESETS.find((p) => p.id === 'long_sword')!;
  const root = buildMeleeWeapon(
    preset.params,
    defaultPrimaryHand(preset.params.gripRadius),
    defaultOffHand(preset.params.gripRadius),
  );
  const glbBuffer = await exportMeleeKhrGlb(root, preset.params);
  assert.ok(glbBuffer.byteLength > 1000);

  const bundle = await loadKhrGlb(glbBuffer);
  assert.equal(bundle.bodies.length, 1);
  assert.equal(bundle.bodies[0]!.nodeName, `KHR_Melee_${preset.params.kind}`);
  assert.ok(bundle.bodies[0]!.mass > 0.3);
  assert.equal(bundle.bodies[0]!.colliders.length, 1);
  assert.equal(bundle.bodies[0]!.colliders[0]!.shape.type, 'box');

  assert.ok(bundle.sockets.grip_primary, 'expected grip_primary socket in loaded bundle');
  assert.ok(bundle.sockets.grip_secondary, 'expected grip_secondary socket in loaded bundle');
  assert.ok(bundle.sockets.finger_pinky_primary, 'expected finger_pinky_primary socket in loaded bundle');
  assert.ok(bundle.sockets.finger_pinky_secondary, 'expected finger_pinky_secondary socket in loaded bundle');
  assert.ok(bundle.scene.getObjectByName('IK_Pinky_Primary'), 'expected IK_Pinky_Primary node');
  assert.ok(bundle.scene.getObjectByName('Socket_Grip_R'), 'expected Socket_Grip_R node');
  assert.ok(bundle.scene.getObjectByName('Socket_Guard'), 'expected Socket_Guard node');
  assert.ok(bundle.scene.getObjectByName('Socket_Blade'), 'expected Socket_Blade node');

  disposeObjectTree(root);
});

test('stepChainsawContact detects spinning chain-link cuts at z=0.4 and misses distant or stopped targets', () => {
  const chainsaw = MELEE_PRESETS.find((p) => p.id === 'chainsaw')!;
  const root = buildMeleeWeapon(
    chainsaw.params,
    defaultPrimaryHand(chainsaw.params.gripRadius),
    defaultOffHand(chainsaw.params.gripRadius),
  );
  const pivot = new THREE.Group();
  pivot.add(root);
  pivot.rotation.set(1.18, 0, 0);
  pivot.updateMatrixWorld(true);

  const barLen = THREE.MathUtils.clamp(chainsaw.params.bladeLength, 0.3, 1.0);
  const barCenterY = chainsaw.params.gripLength * 0.5 + 0.12 + barLen * 0.5;

  const makeDummyMat = (z: number) => {
    const g = new THREE.Group();
    g.position.set(0, -0.22, z);
    g.updateMatrixWorld(true);
    return g.matrixWorld.clone();
  };

  const hitAtClose = stepChainsawContact({
    weaponWorldMatrix: root.matrixWorld,
    barCenterLocalY: barCenterY,
    barStraightLength: barLen,
    linkCount: chainsaw.params.chainsawLinks,
    chainSpeedMps: 8.5,
    dt: 0.02,
    dummyWorldMatrix: makeDummyMat(0.4),
    dummyTorsoHalfExtents: [0.1, 0.17, 0.055],
    dummyTorsoCenterLocal: [0, 0.52, 0],
    dummyPostRadius: 0.03,
    dummyPostHeight: 0.44,
  });
  assert.equal(hitAtClose.hit, true);
  assert.ok(hitAtClose.hitPart === 'torso' || hitAtClose.hitPart === 'post');
  assert.ok(hitAtClose.impulseNs > 0);
  assert.ok(hitAtClose.damage > 0);

  const missAtFar = stepChainsawContact({
    weaponWorldMatrix: root.matrixWorld,
    barCenterLocalY: barCenterY,
    barStraightLength: barLen,
    linkCount: chainsaw.params.chainsawLinks,
    chainSpeedMps: 8.5,
    dt: 0.02,
    dummyWorldMatrix: makeDummyMat(3.0),
    dummyTorsoHalfExtents: [0.1, 0.17, 0.055],
    dummyTorsoCenterLocal: [0, 0.52, 0],
    dummyPostRadius: 0.03,
    dummyPostHeight: 0.44,
  });
  assert.equal(missAtFar.hit, false);
  assert.equal(missAtFar.impulseNs, 0);

  const idleChainNoCut = stepChainsawContact({
    weaponWorldMatrix: root.matrixWorld,
    barCenterLocalY: barCenterY,
    barStraightLength: barLen,
    linkCount: chainsaw.params.chainsawLinks,
    chainSpeedMps: 0,
    dt: 0.02,
    dummyWorldMatrix: makeDummyMat(0.4),
    dummyTorsoHalfExtents: [0.1, 0.17, 0.055],
    dummyTorsoCenterLocal: [0, 0.52, 0],
    dummyPostRadius: 0.03,
    dummyPostHeight: 0.44,
  });
  assert.equal(idleChainNoCut.hit, false);

  disposeObjectTree(root);
});

test('getMeleeSwingWindow and isWithinMeleeSwingWindow scale linearly with animation duration', () => {
  const fast = getMeleeSwingWindow(0.5);
  assert.ok(Math.abs(fast.startSec - 0.07) < 1e-9);
  assert.ok(Math.abs(fast.endSec - 0.19) < 1e-9);
  assert.equal(isWithinMeleeSwingWindow(0.01, 0.5), false);
  assert.equal(isWithinMeleeSwingWindow(0.12, 0.5), true);
  assert.equal(isWithinMeleeSwingWindow(0.2, 0.5), false);

  const standard = getMeleeSwingWindow(1.0);
  assert.ok(Math.abs(standard.startSec - 0.14) < 1e-9);
  assert.ok(Math.abs(standard.endSec - 0.38) < 1e-9);
  assert.equal(isWithinMeleeSwingWindow(0.01, 1.0), false);
  assert.equal(isWithinMeleeSwingWindow(0.2, 1.0), true);
});

test('all 13 MELEE_PRESETS have positive signed volume, FrontSide solid materials, UVs, and valid polyhedral principal inertia', () => {
  for (const preset of MELEE_PRESETS) {
    const root = buildMeleeWeapon(
      preset.params,
      defaultPrimaryHand(preset.params.gripRadius),
      defaultOffHand(preset.params.gripRadius),
    );
    const props = computeMeleeMassProperties(root);
    assert.ok(props.volumeM3 > 0, `${preset.id}: expected positive total volume`);
    assert.ok(props.massKg > 0.05, `${preset.id}: expected positive polyhedral mass, got ${props.massKg}`);

    for (const entry of props.meshVolumes) {
      if (entry.name === 'Chainsaw_Front_Handle') continue;
      assert.ok(
        entry.signedVolumeM3 > 0,
        `${preset.id} mesh "${entry.name}" has non-positive signed volume ${entry.signedVolumeM3}`,
      );
    }

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.name === 'Saber_Glow' || obj.name === 'Saber_Core') return;
      const mat = obj.material as THREE.Material;
      assert.notEqual(mat.side, THREE.DoubleSide, `${preset.id} solid mesh "${obj.name}" must not use DoubleSide`);
      const uv = obj.geometry.getAttribute('uv');
      assert.ok(uv && uv.count > 0, `${preset.id} mesh "${obj.name}" missing UV attribute`);
    });

    const [ix, iy, iz] = props.inertiaDiagonal;
    assert.ok(ix > 0 && iy > 0 && iz > 0, `${preset.id}: non-positive principal inertia ${props.inertiaDiagonal}`);
    assert.ok(ix + iy >= iz - 1e-5, `${preset.id}: inertia triangle inequality failed (${ix} + ${iy} < ${iz})`);
    assert.ok(iy + iz >= ix - 1e-5, `${preset.id}: inertia triangle inequality failed (${iy} + ${iz} < ${ix})`);
    assert.ok(iz + ix >= iy - 1e-5, `${preset.id}: inertia triangle inequality failed (${iz} + ${ix} < ${iy})`);

    const [qx, qy, qz, qw] = props.inertiaOrientation;
    const qNorm = Math.hypot(qx, qy, qz, qw);
    assert.ok(Math.abs(qNorm - 1) < 1e-4, `${preset.id}: non-unit inertiaOrientation norm=${qNorm}`);

    disposeObjectTree(root);
  }
});

test('enumerateMeshes computes world-space Box3 bounds under parent transforms', () => {
  const parent = new THREE.Group();
  parent.scale.set(2, 3, 4);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.3), new THREE.MeshStandardMaterial({ flatShading: true }));
  mesh.name = 'ScaledBox';
  parent.add(mesh);

  const parts = enumerateMeshes(parent);
  assert.equal(parts.length, 1);
  assert.ok(Math.abs(parts[0]!.size[0] - 0.2) < 1e-5);
  assert.ok(Math.abs(parts[0]!.size[1] - 0.6) < 1e-5);
  assert.ok(Math.abs(parts[0]!.size[2] - 1.2) < 1e-5);
  disposeObjectTree(parent);
});

test('inspectImportedGlb reports single fused mesh, texture count, longest axis, and +Y alignment snap', () => {
  const root = new THREE.Group();
  const texA = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const texB = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  const mat = new THREE.MeshStandardMaterial({ map: texA, normalMap: texB, flatShading: true });
  const swordX = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.12, 0.03), mat);
  swordX.name = 'FusedSwordX';
  root.add(swordX);

  const diag = inspectImportedGlb(root, 12_500_000);
  assert.equal(diag.meshCount, 1);
  assert.equal(diag.isSingleMesh, true);
  assert.equal(diag.textureCount, 2);
  assert.equal(diag.fileBytes, 12_500_000);
  assert.equal(diag.longestAxis, 'X');
  assert.deepEqual(diag.recommendedRotationDeg, [0, 0, 90]);
  assert.equal(diag.siPassed, true);

  texA.dispose();
  texB.dispose();
  disposeObjectTree(root);
});

test('clipSceneBelowY cleanly guillotines a rotated single-mesh sword, preserves UVs/normals, and restores non-destructively', () => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1.0, 0.06, 0.02, 10, 2, 1),
    new THREE.MeshStandardMaterial({ flatShading: true }),
  );
  mesh.name = 'SingleMeshSword';
  root.add(mesh);

  const originalTris = countGeometryTriangles(mesh.geometry);
  const transform = { offset: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 90] as [number, number, number], scale: 1 };
  const cutY = 0.12;
  const report = clipSceneBelowY(root, cutY, transform);

  assert.equal(report.before, originalTris);
  assert.ok(report.after > 0 && report.after < originalTris, `expected partial clip: ${report.after} / ${originalTris}`);
  assert.equal(report.clippedMeshes, 1);

  const pos = mesh.geometry.getAttribute('position');
  const uv = mesh.geometry.getAttribute('uv');
  const norm = mesh.geometry.getAttribute('normal');
  assert.ok(uv && uv.count === pos.count, 'clipped geometry must preserve UV count');
  assert.ok(norm && norm.count === pos.count, 'clipped geometry must preserve normal count');

  const wrapper = buildGlbWrapperMatrix(transform);
  const pt = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    pt.fromBufferAttribute(pos, i).applyMatrix4(wrapper);
    assert.ok(pt.y >= cutY - 1e-4, `vertex ${i} slipped below cutY: y=${pt.y} < ${cutY}`);
    const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    assert.ok(Math.abs(nLen - 1) < 1e-3, `vertex ${i} normal not unit length: ${nLen}`);
  }

  restoreOriginalScene(root);
  assert.equal(countGeometryTriangles(mesh.geometry), originalTris);
  disposeObjectTree(root);
});

test('Franken-sword (clipped blade + buildReplacementGrip with guard + sockets) exports cleanly through exportMeleeKhrGlb', async () => {
  ensureHeadlessFileReader();
  const preset = MELEE_PRESETS.find((p) => p.id === 'long_sword')!;
  const assembly = new THREE.Group();
  assembly.name = 'Franken_Sword';

  const blade = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.72, 0.015),
    new THREE.MeshStandardMaterial({ flatShading: true }),
  );
  blade.name = 'Imported_Blade';
  blade.position.y = preset.params.gripLength * 0.5 + preset.params.guardHeight + 0.36;
  assembly.add(blade);

  const hilt = buildReplacementGrip(preset.params, true);
  assert.ok(hilt.getObjectByName('Guard'), 'expected Guard on replacement hilt');
  assert.ok(hilt.getObjectByName('Grip'), 'expected Grip on replacement hilt');
  assembly.add(hilt);

  const sockets = buildAttachmentSockets(
    defaultPrimaryHand(preset.params.gripRadius),
    defaultOffHand(preset.params.gripRadius),
  );
  assembly.add(sockets);

  const glbBuffer = await exportMeleeKhrGlb(assembly, preset.params);
  assert.ok(glbBuffer.byteLength > 1000);
  const bundle = await loadKhrGlb(glbBuffer);
  assert.equal(bundle.bodies.length, 1);
  assert.ok(bundle.bodies[0]!.mass > 0.2);
  assert.ok(bundle.sockets.grip_primary);
  assert.ok(bundle.scene.getObjectByName('Guard'));
  assert.ok(bundle.scene.getObjectByName('Imported_Blade'));

  disposeObjectTree(assembly);
});
