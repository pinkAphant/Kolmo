import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  analyzeGeometry,
  collectCanonicalSockets, disposeMaterialResources, mergeOwnedGeometries,
  applyRgb555ShaderToScene,
  attachRgb555CadShader,
  buildCamberedSailGeometry,
  buildLoftedSolid,
  buildWheelPuckGroup,
  clipGeometryBelowPlane,
  clipSceneBelowY,
  computeCompositeMass,
  computeSignedGeometryVolume,
  countObjectTriangles,
  createCadMaterial,
  DEFAULT_WHEEL_PUCK,
  disposeObjectTree,
  ellipseProfile,
  ensureOutwardWinding,
  evaluateNaca4,
  extrudeProfile,
  extrudeProfileGeometry,
  finalizeCadGeometry,
  getRgb555SurfaceTextures,
  integrateObjectMassProperties,
  isSharedCachedTexture,
  makeChamferBox,
  makeHelmWheelGeometry,
  makeLathe,
  makeNacaFoil,
  makePlaneBasis3D,
  makeRing,
  makeSweptTube,
  makeTaperedStrut,
  naca00Profile,
  prepareRootForGltfExport,
  resolveCadOptions,
  restoreUnclippedScene,
  roundedRectProfile,
  syncRgb555DitherStyle,
  volumeCentroid,
  WHEEL_LIBRARY_PRESETS,
  type Vec2,
  type Vec3,
} from '../src/cad/index.ts';

test('analyzeGeometry and ensureOutwardWinding detect inverted winding and repair to closed 2-manifold', () => {
  const box = new THREE.BoxGeometry(0.4, 0.2, 0.3).toNonIndexed();
  const pos = box.getAttribute('position');
  // Invert every triangle (swap v1 <-> v2)
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const x = pos.getX(i + 1),
      y = pos.getY(i + 1),
      z = pos.getZ(i + 1);
    pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
    pos.setXYZ(i + 2, x, y, z);
  }
  pos.needsUpdate = true;

  const invertedDiag = analyzeGeometry(box);
  assert.equal(invertedDiag.finite, true);
  assert.equal(invertedDiag.triangleCount, 12);
  assert.ok(invertedDiag.signedVolume < -0.02, `expected negative signedVolume, got ${invertedDiag.signedVolume}`);

  ensureOutwardWinding(box);
  const repairedDiag = analyzeGeometry(box);
  assert.ok(Math.abs(repairedDiag.signedVolume - 0.024) < 1e-5, `expected +0.024 m^3, got ${repairedDiag.signedVolume}`);
  assert.equal(repairedDiag.boundaryEdgeKeys.length, 0);
  assert.equal(repairedDiag.nonManifoldEdgeKeys.length, 0);
  assert.equal(repairedDiag.inconsistentOrientationEdgeCount, 0);
  assert.equal(repairedDiag.degenerateTriangleCount, 0);
  box.dispose();
});

test('roundedRectProfile, ellipseProfile, naca00Profile, and extrudeProfileGeometry build watertight outward solids', () => {
  const outer = roundedRectProfile(0.5, 0.3, 0.05, [0, 0], 3);
  assert.ok(outer.length >= 16);
  const hole = ellipseProfile(0.08, 0.05, [0, 0], 16);
  assert.equal(hole.length, 16);

  const plateWithHole = extrudeProfileGeometry(outer, [hole], 0.04, 'XY', 0, {
    flatShading: true,
  });
  const plateDiag = analyzeGeometry(plateWithHole);
  assert.equal(plateDiag.finite, true);
  assert.ok(plateDiag.signedVolume > 0, `expected positive volume, got ${plateDiag.signedVolume}`);
  assert.equal(plateDiag.boundaryEdgeKeys.length, 0);
  assert.equal(plateDiag.inconsistentOrientationEdgeCount, 0);
  assert.ok(plateWithHole.getAttribute('uv'));
  assert.ok(plateWithHole.getAttribute('_cadBary'));
  assert.ok(plateWithHole.getAttribute('_cadEdge'));
  plateWithHole.dispose();

  const foil2D = naca00Profile(0.4, 0.14, 10);
  assert.ok(foil2D.length >= 18);
  const beveledFoil = extrudeProfileGeometry(foil2D, [], 0.06, 'XZ', 0.1, { bevelM: 0.008 });
  const foilDiag = analyzeGeometry(beveledFoil);
  assert.equal(foilDiag.finite, true);
  assert.ok(foilDiag.signedVolume > 0);
  assert.equal(foilDiag.inconsistentOrientationEdgeCount, 0);
  beveledFoil.dispose();

  // Backwards compatibility check: 7-arg ops.ts extrudeProfile returning THREE.Mesh
  const mat = createCadMaterial('TestMat', 0x64748b);
  const legacyMesh = extrudeProfile(
    'LegacyBracket',
    [
      [-0.1, -0.1],
      [0.1, -0.1],
      [0.1, 0.1],
      [-0.1, 0.1],
    ] as Vec2[],
    [],
    makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 1, 0]),
    0.03,
    mat,
    { cornerRadiusM: 0.02 },
  );
  assert.ok(legacyMesh instanceof THREE.Mesh);
  assert.equal(legacyMesh.name, 'LegacyBracket');
  assert.ok(analyzeGeometry(legacyMesh.geometry).signedVolume > 0);
  legacyMesh.geometry.dispose();
  mat.dispose();
});

test('buildLoftedSolid, buildCamberedSailGeometry, makeChamferBox, makeLathe, and CAD hardware helpers are outward-oriented', () => {
  const opts = resolveCadOptions({ flatShading: true });
  assert.equal(opts.flatShading, true);

  const rings: Vec3[][] = [
    [
      [-0.2, -0.1, -0.3],
      [0.2, -0.1, -0.3],
      [0.16, 0.12, -0.3],
      [-0.16, 0.12, -0.3],
    ],
    [
      [-0.12, -0.06, 0.3],
      [0.12, -0.06, 0.3],
      [0.1, 0.08, 0.3],
      [-0.1, 0.08, 0.3],
    ],
  ];
  const loft = buildLoftedSolid(rings);
  const loftDiag = analyzeGeometry(loft);
  assert.equal(loftDiag.finite, true);
  assert.ok(loftDiag.signedVolume > 0);
  assert.equal(loftDiag.boundaryEdgeKeys.length, 0);
  assert.equal(loftDiag.inconsistentOrientationEdgeCount, 0);
  loft.dispose();

  const chamfer = makeChamferBox([0.3, 0.2, 0.4], 0.02);
  const chamferDiag = analyzeGeometry(chamfer);
  assert.equal(chamferDiag.finite, true);
  assert.ok(chamferDiag.signedVolume > 0.015 && chamferDiag.signedVolume < 0.024);
  assert.equal(chamferDiag.boundaryEdgeKeys.length, 0);
  assert.equal(chamferDiag.inconsistentOrientationEdgeCount, 0);
  chamfer.dispose();

  const lathe = makeLathe(
    [
      [0, 0],
      [0.12, 0.02],
      [0.14, 0.25],
      [0.06, 0.32],
      [0, 0.35],
    ],
    12,
  );
  const latheDiag = analyzeGeometry(lathe);
  assert.equal(latheDiag.finite, true);
  assert.ok(latheDiag.signedVolume > 0);
  assert.equal(latheDiag.boundaryEdgeKeys.length, 0);
  assert.equal(latheDiag.inconsistentOrientationEdgeCount, 0);
  lathe.dispose();

  const foil = makeNacaFoil({ rootChord: 0.32, tipChord: 0.18, span: 0.45, sweepM: 0.08 });
  const ring = makeRing(0.18, 0.11, 0.04, 16);
  const tube = makeSweptTube(
    [
      [0, 0, 0],
      [0, 0.2, 0.1],
      [0.1, 0.35, 0.25],
    ],
    0.02,
  );
  const strut = makeTaperedStrut([0, 0, 0], [0, 0.4, 0.1], 0.03, 0.02, 8);
  const helm = makeHelmWheelGeometry(0.22, 5, true);
  const sail = buildCamberedSailGeometry({
    tack: [0, 0, 0.5],
    clew: [0, 0.1, -0.8],
    head: [0, 1.8, 0.35],
    camberM: 0.14,
  });

  for (const [label, geo] of [
    ['foil', foil],
    ['ring', ring],
    ['tube', tube],
    ['strut', strut],
    ['helm', helm],
    ['sail', sail],
  ] as const) {
    const diag = analyzeGeometry(geo);
    assert.equal(diag.finite, true, `${label} non-finite`);
    assert.ok(diag.triangleCount > 0, `${label} empty`);
    assert.ok(diag.signedVolume > 0, `${label} non-positive signedVolume ${diag.signedVolume}`);
    geo.dispose();
  }
});

test('computeSignedGeometryVolume and prepareRootForGltfExport compute exact volume and strip internal attributes', () => {
  const root = new THREE.Group();
  // Exact dyadic dimensions (0.25 * 0.5 * 0.125 = 0.015625 m^3) sit on the 1/1024 m lattice without rounding loss
  const boxGeo = finalizeCadGeometry(new THREE.BoxGeometry(0.25, 0.5, 0.125));
  const mesh = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({ flatShading: true }));
  mesh.name = 'SteelBar';
  mesh.position.set(0, 0.25, 0);
  root.add(mesh);

  const vol = computeSignedGeometryVolume(boxGeo);
  assert.ok(Math.abs(vol - 0.015625) < 1e-6, `expected 0.015625 m^3, got ${vol}`);

  const integrated = integrateObjectMassProperties(mesh, root, { densityKgPerM3: 7850 });
  assert.ok(integrated && Math.abs(integrated.volumeM3 - 0.015625) < 1e-6);
  assert.ok(Math.abs(integrated.massKg - 122.6563) < 1e-2, `expected 122.6563 kg, got ${integrated.massKg}`);
  assert.ok(Math.abs(integrated.center[1] - 0.25) < 1e-3);

  assert.ok(mesh.geometry.getAttribute('_cadBary'));
  const temps = prepareRootForGltfExport(root);
  assert.equal(temps.length, 1);
  assert.equal(mesh.geometry.getAttribute('_cadBary'), undefined);
  assert.equal(mesh.geometry.getAttribute('_cadEdge'), undefined);
  assert.ok(mesh.geometry.index, 'exported GLB geometry must use indexed shared vertices');
  assert.ok(
    mesh.geometry.getAttribute('position').count < mesh.geometry.index.count,
    'indexed shared vertices must deduplicate face corners',
  );
  temps.forEach((g) => g.dispose());
  boxGeo.dispose();

  const sharedBox = finalizeCadGeometry(new THREE.BoxGeometry(0.25, 0.5, 0.125), { sharedVertices: true });
  assert.ok(sharedBox.index, 'sharedVertices: true must emit an indexed BufferGeometry');
  assert.equal(sharedBox.getAttribute('_cadBary'), undefined);
  assert.ok(sharedBox.getAttribute('position').count <= 24);
  assert.ok(Math.abs(computeSignedGeometryVolume(sharedBox) - 0.015625) < 1e-6);
  sharedBox.dispose();
});

test('clipGeometryBelowPlane and clipSceneBelowY perform exact attribute-preserving Sutherland-Hodgman half-space clipping', () => {
  const box = new THREE.BoxGeometry(0.2, 1.0, 0.2, 1, 8, 1);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.1); // y >= 0.1
  const clipped = clipGeometryBelowPlane(box, plane);

  const pos = clipped.getAttribute('position');
  const uv = clipped.getAttribute('uv');
  const norm = clipped.getAttribute('normal');
  assert.ok(pos.count > 0);
  assert.equal(uv.count, pos.count);
  assert.equal(norm.count, pos.count);
  for (let i = 0; i < pos.count; i++) {
    assert.ok(pos.getY(i) >= 0.1 - 1e-5, `vertex below clip plane: y=${pos.getY(i)}`);
  }

  // Non-destructive scene guillotine + restore
  const scene = new THREE.Group();
  const swordMesh = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  scene.add(swordMesh);
  const report = clipSceneBelowY(scene, 0.15, { offset: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1 });
  assert.ok(report.after > 0 && report.after < report.before);
  assert.equal(report.clippedMeshes, 1);

  restoreUnclippedScene(scene);
  assert.equal(swordMesh.geometry, box);

  clipped.dispose();
  box.dispose();
});

test('shared CAD extensions: sub-mm snapToLattice=false, micro chamfer box, open-ended loft, NACA4, massInertia, wheelMaker, disposeObjectTree, and RGB555 scene shader', () => {
  // 1. Sub-mm mechanical precision with snapToLattice: false + micro makeChamferBox (< 4.4 mm)
  const micro = makeChamferBox([0.002, 0.003, 0.01], undefined, { snapToLattice: false });
  const microDiag = analyzeGeometry(micro);
  assert.equal(microDiag.finite, true);
  assert.ok(microDiag.signedVolume > 0, `micro chamfer box must not invert, got ${microDiag.signedVolume}`);
  assert.equal(microDiag.boundaryEdgeKeys.length, 0);
  assert.equal(microDiag.inconsistentOrientationEdgeCount, 0);
  micro.computeBoundingBox();
  const microSize = micro.boundingBox!.getSize(new THREE.Vector3());
  assert.ok(Math.abs(microSize.x - 0.002) < 1e-5, `expected unsnapped 0.002m X width, got ${microSize.x}`);
  micro.dispose();

  // 2. buildLoftedSolid capStart/capEnd omission (multi-bay contiguous wing/tail sections)
  const bayRings: Vec3[][] = [
    [[-0.2, -0.1, 0], [0.2, -0.1, 0], [0.2, 0.1, 0], [-0.2, 0.1, 0]],
    [[-0.15, -0.08, 0.4], [0.15, -0.08, 0.4], [0.15, 0.08, 0.4], [-0.15, 0.08, 0.4]],
  ];
  const closedBay = buildLoftedSolid(bayRings);
  const openBay = buildLoftedSolid(bayRings, { capStart: false, capEnd: false });
  assert.equal(analyzeGeometry(closedBay).triangleCount, 16); // 8 side + 4 start + 4 end
  assert.equal(analyzeGeometry(openBay).triangleCount, 8); // side strips only
  assert.equal(analyzeGeometry(openBay).inconsistentOrientationEdgeCount, 0);
  closedBay.dispose();
  openBay.dispose();

  // 3. evaluateNaca4 symmetric & cambered
  const sym = evaluateNaca4(0, 0, 0.12, 0.3);
  assert.equal(sym.yc, 0);
  assert.equal(sym.dyc, 0);
  assert.ok(sym.yt > 0.055 && sym.yt < 0.065);
  const cam = evaluateNaca4(0.02, 0.4, 0.12, 0.25);
  assert.ok(cam.yc > 0.015 && cam.dyc > 0 && cam.yt > 0.05);

  // 4. Shared massInertia, compound colliders, wheelMaker, countObjectTriangles, disposeObjectTree
  const root = new THREE.Group();
  const bodyMesh = new THREE.Mesh(makeChamferBox([0.5, 0.25, 0.8]), createCadMaterial('Body', 0x64748b));
  bodyMesh.name = 'Hull';
  bodyMesh.position.set(0, 0.4, 0.1);
  const hiddenMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshStandardMaterial());
  hiddenMesh.visible = false;
  root.add(bodyMesh, hiddenMesh);

  const visibleTris = countObjectTriangles(root);
  assert.equal(visibleTris, analyzeGeometry(bodyMesh.geometry).triangleCount);

  const integrated = integrateObjectMassProperties(bodyMesh, root, { densityKgPerM3: 1000 });
  assert.ok(integrated && integrated.volumeM3 > 0.08 && integrated.massKg > 80);
  const centroid = volumeCentroid(bodyMesh, root);
  assert.ok(centroid && Math.abs(centroid[1] - 0.4) < 1e-3 && Math.abs(centroid[2] - 0.1) < 1e-3);

  const summary = computeCompositeMass([
    { name: 'Hull', massKg: 120, center: [0, 0.4, 0] },
    { name: 'Door', massKg: 10, center: [0.5, 0.4, 0], articulated: true },
  ]);
  assert.equal(summary.totalMassKg, 130);
  assert.equal(summary.chassisMassKg, 120);
  assert.ok(Math.abs(summary.centerOfMass[0]) < 1e-6);

  // Wheel puck presets & headless build
  assert.equal(WHEEL_LIBRARY_PRESETS.length, 6);
  assert.equal(WHEEL_LIBRARY_PRESETS.find((p) => p.id === 'lunar-mesh')?.label, 'Woven Wire Mesh');
  const closedWheel = buildWheelPuckGroup(DEFAULT_WHEEL_PUCK, 1, 'Wheel_FL');
  const openWheel = buildWheelPuckGroup({ ...DEFAULT_WHEEL_PUCK, cullInnerBackface: true }, -1, 'Wheel_FR');
  assert.equal(countObjectTriangles(closedWheel), 48);
  assert.equal(countObjectTriangles(openWheel), 36);

  // Shared RGB555 surface textures + attachRgb555CadShader options + scene helper
  const sharedTex = getRgb555SurfaceTextures();
  assert.equal(isSharedCachedTexture(sharedTex.grainMap), true);
  assert.equal(isSharedCachedTexture(sharedTex.roughnessMap), true);

  const plainMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  attachRgb555CadShader(plainMat, { attachSurfaceTextures: false, steppedDiffuse: false, ditherMix: 0.65 });
  assert.equal(plainMat.map, null, 'attachSurfaceTextures: false must not assign shared grain map');
  assert.equal(plainMat.userData.cadBaseDiffuseBlend, 0);

  const importRoot = new THREE.Group();
  const importMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial({ color: 0xd97706 }));
  importRoot.add(importMesh);
  applyRgb555ShaderToScene(importRoot, true);
  assert.ok(importMesh.geometry.getAttribute('_cadBary'));
  assert.ok(importMesh.geometry.getAttribute('_cadEdge'));
  syncRgb555DitherStyle(importRoot, false);
  assert.equal((importMesh.material as THREE.MeshStandardMaterial).userData.cadDitherMix, 0);

  // disposeObjectTree must not throw and must protect shared textures
  let disposedOwnedTex = false;
  const ownedTex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
  ownedTex.dispose = () => {
    disposedOwnedTex = true;
  };
  (hiddenMesh.material as THREE.MeshStandardMaterial).map = ownedTex;
  disposeObjectTree(root);
  disposeObjectTree(closedWheel);
  disposeObjectTree(openWheel);
  disposeObjectTree(importRoot);
  plainMat.dispose();
  assert.equal(disposedOwnedTex, true, 'disposeObjectTree must dispose owned non-shared textures');
});

test('CAD merges retain custom attributes and material groups and release inputs on failure', () => {
  const a = makeChamferBox([1, 2, 3]);
  a.setAttribute('weight', new THREE.Float32BufferAttribute(new Float32Array(a.attributes.position!.count).fill(2), 1));
  const b = a.clone();
  const released = new Map<THREE.BufferGeometry, number>();
  const watch = (g: THREE.BufferGeometry) => {
    g.addEventListener('dispose', () => released.set(g, (released.get(g) ?? 0) + 1));
    return g;
  };
  const merged = mergeOwnedGeometries([watch(a), watch(b)], { groups: true });
  assert.deepEqual(merged.groups.map(g => g.materialIndex), [0, 1]);
  assert.equal(merged.attributes.weight!.count, 2 * a.attributes.position!.count);
  const c = watch(a.clone()), d = watch(b.clone()), tmp = watch(c.clone());
  assert.throws(() => mergeOwnedGeometries([c, d, c], { prepare(_, i) {
    if (i) throw new Error('conversion failed');
    return tmp;
  } }), /conversion failed/);
  for (const g of [a, b, c, d, tmp]) assert.equal(released.get(g), 1);
  merged.dispose();
});

test('socket aliases retain the nearest body and root-local pose through nested transforms', () => {
  const root = new THREE.Group(), body = new THREE.Group(), trim = new THREE.Group();
  const socket = new THREE.Object3D();
  root.position.set(10, 4, 8);
  root.rotation.x = 1;
  body.name = 'Hatch';
  body.rotation.y = Math.PI / 2;
  trim.position.x = 3;
  socket.name = 'Socket_Grab';
  socket.userData.socketId = 'handle';
  socket.position.z = 2;
  root.add(body); body.add(trim); trim.add(socket);
  const { socketPoses } = collectCanonicalSockets(root, 'Hull', new Set([root, body]));
  for (const name of ['Socket_Grab', 'Grab', 'handle']) {
    const pose = socketPoses[name]!;
    assert.equal(pose.parentPartName, 'Hatch');
    assert.ok(new THREE.Vector3(...pose.position).distanceTo(new THREE.Vector3(2, 0, -3)) < 1e-8);
    assert.ok(new THREE.Quaternion(...pose.quaternion).angleTo(body.quaternion) < 1e-7);
  }
});

test('two materials release a shared owned texture once and leave cache maps alive', () => {
  const owned = new THREE.Texture(), shared = new THREE.Texture();
  shared.userData.sharedCadCache = true;
  const a = new THREE.MeshStandardMaterial({ map: owned, normalMap: shared });
  const b = new THREE.ShaderMaterial({ uniforms: { maps: { value: [owned, shared] } } });
  const counts = [0, 0, 0, 0];
  [owned, shared, a, b].forEach((item, i) => item.addEventListener('dispose', () => counts[i]++));
  disposeMaterialResources([a, b, a]);
  assert.deepEqual(counts, [1, 0, 1, 1]);
  shared.dispose();
});
