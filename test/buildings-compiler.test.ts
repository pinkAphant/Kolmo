import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { assertSceneIdentityWorldScale, disposeKhrBundle, exportKhrGlb } from '@khr3/core';
import {
  analyzeGeometry,
  applyBoxUVs as sharedApplyBoxUVs,
  applyCadCreaseAttributes as sharedApplyCadCreaseAttributes,
  disposeObjectTree as sharedDisposeObjectTree,
  getRgb555SurfaceTextures,
} from '../src/cad/index.ts';
import {
  BUILTIN_GLB_CATALOG_TUPLES,
  C12_SKIN_THEMES,
  DEFAULT_NODE_PHYSICS_TAG,
  HOUSE_PRESET_RECIPES,
  analyzeFloorplanRooms,
  applyBoxUVs,
  applyCadCreaseAttributes,
  autoFurnishFloorplan,
  buildInteriorModuleStaticGeo,
  buildPropObb2D,
  canonicalPhysicsManifest,
  classifyGlbCategory,
  classifyGlbSlot,
  compileBuildingBundle,
  createC12GeometryLibrary,
  deserializeHouseRecipe,
  disposeObjectTree,
  ensureGlbCatalogLoaded,
  exportBuildingGlb,
  exportC12HouseGlb,
  exportImportedHouseGlb,
  getGlbCatalogItem,
  getPieceStoreyIndex,
  getSharedRgb555Textures,
  indexGlbBufferToCatalogTuple,
  inferC12SkinKind,
  inferDefaultNodeTag,
  inspectGlbKhrMetadata,
  isFlatFloorRug,
  listCompatibleSockets,
  normalizeImportedHouseScene,
  obbOverlap2D,
  parseHouseRecipeJson,
  queryGlbCatalog,
  recipeToJsonFile,
  selectFurnishCandidatePool,
  serializeHouseRecipe,
  synthesizeCatalogPropBundle,
  validateHouseRecipe,
  type NodePhysicsTag,
  type PlacedGlbProp,
} from '../src/buildings/index.ts';

test('normalizing a plain glTF door keeps its edge pivot when fitting a 3 m module', async () => {
  const source = new THREE.Group();
  const panel = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.05).translate(0.5, 1, 0));
  panel.name = 'HingedDoor';
  source.add(panel);

  const result = normalizeImportedHouseScene(source, { rot90: [0, 0, 0], targetModules: 1 });
  const door = result.root.children[0] as THREE.Mesh;
  assert.deepEqual(result.sizeM, [3, 6, 0.15]);
  assert.ok(door.position.distanceTo(new THREE.Vector3(-1.5, 0, 0)) < 1e-6);
  assert.ok(Math.abs(door.geometry.boundingBox!.min.x) < 1e-6);

  // Verify opaque material enforces flatShading: true and [1,1,1] SI world scale
  assertSceneIdentityWorldScale(result.root);
  assert.equal((door.material as THREE.MeshStandardMaterial).flatShading, true);

  // Add a static frame mesh to the normalized scene and verify exportImportedHouseGlb round-trip
  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 6, 0.2).translate(0, 3, 0),
    new THREE.MeshStandardMaterial({ color: 0x64748b, flatShading: true }),
  );
  frame.name = 'DoorFramePost';
  frame.position.set(-1.6, 0, 0);
  result.root.add(frame);

  const tags: Record<string, NodePhysicsTag> = {
    DoorFramePost: { ...DEFAULT_NODE_PHYSICS_TAG, bodyMode: 'static', colliderKind: 'box' },
    HingedDoor: {
      ...DEFAULT_NODE_PHYSICS_TAG,
      bodyMode: 'dynamic',
      mass: 18,
      colliderKind: 'box',
      jointKind: 'revolute',
      connectedNodeName: 'Structure_Static',
      axis: [0, 1, 0],
      hasLimits: true,
      limits: [0, 1.5708],
      driveMode: 'position',
      positionTarget: 0,
      stiffness: 160,
      damping: 18,
      role: 'door',
    },
  };

  const exported = await exportImportedHouseGlb(result.root, tags);
  try {
    assert.equal(exported.summary.valid, true);
    assert.equal(exported.summary.jointCount, 1);
    const doorBody = exported.bundle.bodies.find((b) => b.nodeName === 'HingedDoor');
    assert.ok(doorBody && doorBody.joint, 'expected HingedDoor dynamic body with revolute joint');
    assert.ok(
      Math.abs(doorBody.localPosition[0] - -1.5) < 1e-5,
      `expected exported door pivot at x = -1.5, got ${doorBody.localPosition[0]}`,
    );
  } finally {
    disposeKhrBundle(exported.bundle);
    disposeObjectTree(result.root);
    disposeObjectTree(source);
  }
});

test('glbCatalog loads headless built-in catalog and filters by text, category, KHR joints, and C12 skins', async () => {
  const catalog = await ensureGlbCatalogLoaded();
  assert.ok(catalog.length >= 60, `expected built-in headless catalog >= 60 items, got ${catalog.length}`);

  const pinball = queryGlbCatalog(catalog, { query: 'pinball' });
  assert.ok(pinball.totalMatches >= 1, 'expected pinball search hits');
  assert.ok(pinball.results.some((it) => it.file === 'arcade_pinball_cabinet.glb'));

  const khrJointed = queryGlbCatalog(catalog, { slot: 'khr', limit: 200 });
  assert.ok(khrJointed.totalMatches >= 15, 'expected articulated KHR physics props');
  assert.ok(khrJointed.results.every((it) => it.jointCount > 0));

  const c12Skins = queryGlbCatalog(catalog, { slot: 'c12', limit: 50 });
  assert.ok(c12Skins.totalMatches >= 10, 'expected C12 3m structural skins');
  assert.ok(c12Skins.results.every((it) => it.skinPieceKind !== null));
});

test('autoFurnishFloorplan solves non-overlapping 2D OBB room ensembles, tabletop stacking, seed variation, and pinned preservation', async () => {
  const catalog = await ensureGlbCatalogLoaded();

  for (const preset of HOUSE_PRESET_RECIPES) {
    const pieces = preset.build();
    const { rooms } = analyzeFloorplanRooms(pieces, preset.recommendedSkin);
    assert.ok(rooms.length >= 1, `expected rooms analyzed for ${preset.name}`);

    const solvedA = autoFurnishFloorplan(pieces, catalog, {
      seed: 404,
      theme: 'auto',
      skinTheme: preset.recommendedSkin,
    });
    const minExpected = pieces.length <= 2 ? 1 : 6;
    assert.ok(
      solvedA.props.length >= minExpected,
      `expected >= ${minExpected} furnished props in ${preset.name}, got ${solvedA.props.length}`,
    );

    const floorItems = solvedA.props.filter((p) => {
      const meta = getGlbCatalogItem(p.file);
      if (!meta) return false;
      if (p.hostId) return false;
      if (meta.slot === 'mount') return false;
      if (isFlatFloorRug(meta)) return false;
      return true;
    });

    for (let i = 0; i < floorItems.length; i++) {
      const a = floorItems[i]!;
      const metaA = getGlbCatalogItem(a.file)!;
      const storeyA = Math.round(a.position[1] / 3);
      const obbA = buildPropObb2D(a.position[0], a.position[2], a.yawRad, metaA, a.scale ?? 1);
      for (let j = i + 1; j < floorItems.length; j++) {
        const b = floorItems[j]!;
        const storeyB = Math.round(b.position[1] / 3);
        if (storeyA !== storeyB) continue;
        const metaB = getGlbCatalogItem(b.file)!;
        const obbB = buildPropObb2D(b.position[0], b.position[2], b.yawRad, metaB, b.scale ?? 1);
        assert.equal(
          obbOverlap2D(obbA, obbB, -0.005),
          false,
          `unexpected 2D OBB collision in ${preset.name} between ${a.file} and ${b.file}`,
        );
      }
    }

    const byId = new Map(solvedA.props.map((p) => [p.id, p]));
    for (const p of solvedA.props) {
      if (!p.hostId) continue;
      const host = byId.get(p.hostId);
      assert.ok(host, `expected supporting host ${p.hostId} to exist`);
      const hostMeta = getGlbCatalogItem(host.file)!;
      assert.ok(
        Math.abs(p.position[1] - (host.position[1] + hostMeta.heightM)) < 0.02,
        `expected tabletop item ${p.file} at y=${p.position[1]} to sit on top of ${host.file} (topY=${
          host.position[1] + hostMeta.heightM
        })`,
      );
    }
  }

  const villaPieces = HOUSE_PRESET_RECIPES[2]!.build();
  const pinnedProp: PlacedGlbProp = {
    id: 'prop_user_pinned_1',
    file: 'arcade_pinball_cabinet.glb',
    position: [0, 0.22, 0],
    yawRad: 0,
    pinned: true,
  };

  const scramble1 = autoFurnishFloorplan(villaPieces, catalog, {
    seed: 111,
    theme: 'arcade',
    existingProps: [pinnedProp],
  });
  const scramble2 = autoFurnishFloorplan(villaPieces, catalog, {
    seed: 999,
    theme: 'alchemy',
    existingProps: [pinnedProp],
  });

  assert.equal(scramble1.preservedPinnedCount, 1);
  assert.ok(scramble1.props.some((p) => p.id === 'prop_user_pinned_1' && p.pinned));
  assert.ok(scramble2.props.some((p) => p.id === 'prop_user_pinned_1' && p.pinned));

  const files1 = scramble1.props.map((p) => p.file).join(',');
  const files2 = scramble2.props.map((p) => p.file).join(',');
  assert.notEqual(files1, files2, 'expected distinct GLB ensembles across seeds/themes');
});

test('recipe serialization and exportC12HouseGlb preserve placed GLB props and KHR_physics_rigid_bodies joints', async () => {
  assert.equal(exportBuildingGlb, exportC12HouseGlb);
  const catalog = await ensureGlbCatalogLoaded();
  const basePieces = HOUSE_PRESET_RECIPES[0]!.build();
  const surfaceItem = queryGlbCatalog(catalog, { slot: 'surface', limit: 5 }).results[0];
  const jointedItem = queryGlbCatalog(catalog, { slot: 'khr', limit: 5 }).results[0];
  assert.ok(surfaceItem, 'expected at least one surface host catalog item');
  assert.ok(jointedItem, 'expected at least one articulated KHR catalog item');

  const placedProps: PlacedGlbProp[] = [
    {
      id: 'prop_host_table',
      file: surfaceItem.file,
      position: [0.4, 0.22, 0.2],
      yawRad: 0,
      pinned: true,
    },
    {
      id: 'prop_clock_top',
      file: 'alarm_clock_split_flip.glb',
      position: [0.4, Number((0.22 + surfaceItem.heightM).toFixed(4)), 0.2],
      yawRad: 0.5,
      hostId: 'prop_host_table',
    },
    {
      id: 'prop_jointed',
      file: jointedItem.file,
      position: [-0.8, 0.22, -0.5],
      yawRad: 1.5708,
    },
  ];

  // JSON Recipe & file round-trip
  const recipeJson = serializeHouseRecipe('Furnished Test Cabin', basePieces, placedProps);
  const parsedRecipe = deserializeHouseRecipe(recipeJson);
  assert.equal(parsedRecipe.props.length, 3);
  assert.equal(parsedRecipe.props[0]!.pinned, true);
  assert.equal(parsedRecipe.props[1]!.hostId, 'prop_host_table');
  assert.equal(parsedRecipe.props[2]!.file, jointedItem.file);

  const filePayload = recipeToJsonFile('Furnished Test Cabin', basePieces, placedProps);
  assert.equal(filePayload.fileName, 'Furnished_Test_Cabin.c12.json');
  const fromFileText = parseHouseRecipeJson(filePayload.json);
  assert.equal(fromFileText.props.length, 3);

  const baseExport = await exportC12HouseGlb('Unfurnished', basePieces);
  const furnishedExport = await exportC12HouseGlb('Furnished Test Cabin', basePieces, {}, {
    props: placedProps,
  });

  try {
    assert.equal(baseExport.summary.valid, true, baseExport.summary.reasons.join('; '));
    assert.equal(furnishedExport.summary.valid, true, furnishedExport.summary.reasons.join('; '));
    assert.ok(
      furnishedExport.summary.colliderCount > baseExport.summary.colliderCount,
      'expected placed GLB props to contribute KHR physics colliders',
    );
    assert.ok(
      furnishedExport.summary.jointCount >= baseExport.summary.jointCount + jointedItem.jointCount,
      'expected articulated GLB prop joints merged into exported house GLB',
    );

    const inspected = await inspectGlbKhrMetadata(furnishedExport.buffer.slice(0), () => ({
      enabled: true,
      bodyMode: 'static',
      mass: 10,
      colliderKind: 'box',
      jointKind: 'none',
      connectedNodeName: 'Structure_Static',
      axis: [0, 1, 0],
      hasLimits: false,
      limits: [0, 0],
      driveMode: 'none',
      positionTarget: 0,
      velocityTarget: 0,
      stiffness: 0,
      damping: 0,
      role: '',
    }));
    try {
      const embedded = deserializeHouseRecipe(inspected.khr.c12Recipe);
      assert.equal(embedded.props.length, 3);
      assert.equal(embedded.props[2]!.file, jointedItem.file);
    } finally {
      disposeObjectTree(inspected.scene);
    }
  } finally {
    disposeKhrBundle(baseExport.bundle);
    disposeKhrBundle(furnishedExport.bundle);
  }
});

test('compileBuildingBundle builds synchronous [1,1,1] SI KhrAssetBundles matching exported GLB physics manifests across all C12 presets', async () => {
  const defaultBundle = compileBuildingBundle();
  assertSceneIdentityWorldScale(defaultBundle.scene);
  assert.ok(defaultBundle.bodies.some((b) => b.nodeName === 'Structure_Static' && b.isKinematic));
  disposeKhrBundle(defaultBundle);

  for (const preset of HOUSE_PRESET_RECIPES) {
    const pieces = preset.build();
    const syncBundle = compileBuildingBundle(preset.id, {
      skinTheme: preset.recommendedSkin,
      interiorStyle: preset.recommendedInterior,
    });
    const glbExport = await exportC12HouseGlb(
      preset.name,
      pieces,
      undefined,
      {
        skinTheme: preset.recommendedSkin,
        interiorStyle: preset.recommendedInterior,
      },
    );

    try {
      assertSceneIdentityWorldScale(syncBundle.scene);
      assertSceneIdentityWorldScale(glbExport.bundle.scene);
      assert.equal(glbExport.summary.valid, true);

      // Verify flatShading: true on all non-glass opaque materials
      let opaqueCount = 0;
      syncBundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat || mat.transparent) continue;
          if ('flatShading' in mat) {
            opaqueCount++;
            assert.equal(
              (mat as THREE.MeshStandardMaterial).flatShading,
              true,
              `${preset.id}/${obj.name} opaque material must have flatShading: true`,
            );
          }
        }
      });
      assert.ok(opaqueCount > 0, `${preset.id} expected opaque materials`);

      // Verify exact 1e-4 canonical physics equivalence between synchronous bundle and exported/reloaded GLB
      const syncManifest = canonicalPhysicsManifest(syncBundle);
      const glbManifest = canonicalPhysicsManifest(glbExport.bundle);
      assert.deepEqual(syncManifest, glbManifest, `${preset.id} sync bundle manifest must match exported GLB`);
    } finally {
      disposeKhrBundle(syncBundle);
      disposeKhrBundle(glbExport.bundle);
    }
  }
});

test('buildings CAD deduplicates against src/cad and synthesizes watertight multi-part outward props with zero box-slop', async () => {
  // Shared CAD deduplication identity checks
  assert.equal(applyBoxUVs, sharedApplyBoxUVs);
  assert.equal(applyCadCreaseAttributes, sharedApplyCadCreaseAttributes);
  assert.equal(disposeObjectTree, sharedDisposeObjectTree);
  const sharedTex = getRgb555SurfaceTextures();
  const buildingTex = getSharedRgb555Textures();
  assert.equal(buildingTex.albedoMap, sharedTex.grainMap);
  assert.equal(buildingTex.roughnessMap, sharedTex.roughnessMap);

  // Every built-in catalog prop synthesizes watertight, outward-facing multi-part CAD (>= 24 tris)
  const catalog = await ensureGlbCatalogLoaded();
  assert.equal(catalog.length, BUILTIN_GLB_CATALOG_TUPLES.length);
  for (const item of catalog) {
    const bundle = synthesizeCatalogPropBundle(item.file, 'rambler');
    try {
      assertSceneIdentityWorldScale(bundle.scene);
      let meshCount = 0;
      bundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        meshCount++;
        const diag = analyzeGeometry(obj.geometry);
        assert.equal(diag.finite, true, `${item.file}/${obj.name} non-finite`);
        assert.ok(diag.triangleCount >= 24, `${item.file}/${obj.name} box-slop triangleCount=${diag.triangleCount}`);
        assert.ok(diag.signedVolume > 0, `${item.file}/${obj.name} non-positive volume ${diag.signedVolume}`);
        assert.equal(diag.boundaryEdgeKeys.length, 0, `${item.file}/${obj.name} open boundary edges`);
        assert.equal(diag.degenerateTriangleCount, 0, `${item.file}/${obj.name} degenerate triangles`);
      });
      assert.ok(meshCount >= 1, `${item.file} expected meshes`);
    } finally {
      disposeKhrBundle(bundle);
    }
  }

  // Marine helm interior includes spoked helm wheel geometry from src/cad
  const helmGeo = buildInteriorModuleStaticGeo('helm', 'marine');
  const helmDiag = analyzeGeometry(helmGeo);
  assert.ok(helmDiag.triangleCount > 500, `expected detailed spoked helm wheel CAD, got ${helmDiag.triangleCount} tris`);
  assert.ok(helmDiag.signedVolume > 0);
  assert.equal(helmDiag.boundaryEdgeKeys.length, 0);
  helmGeo.dispose();

  // All C12 piece kinds are watertight outward solids
  const c12Lib = createC12GeometryLibrary(undefined, 'marine');
  for (const [kind, geo] of Object.entries(c12Lib)) {
    const diag = analyzeGeometry(geo);
    assert.ok(diag.signedVolume > 0, `C12 ${kind} signedVolume=${diag.signedVolume}`);
    assert.equal(diag.boundaryEdgeKeys.length, 0, `C12 ${kind} open boundary`);
    assert.equal(diag.degenerateTriangleCount, 0, `C12 ${kind} degenerate tris`);
    geo.dispose();
  }
});

test('migrated headless socket listing, recipe validation, node tag inference, candidate ranking, GLB indexing, and prop loader work without DOM', async () => {
  const starterPieces = HOUSE_PRESET_RECIPES.find((p) => p.id === 'starter-pad')!.build();
  const wallSockets = listCompatibleSockets(starterPieces, 'Wall');
  assert.equal(wallSockets.length, 4, 'square pad should expose 4 open perimeter Wall sockets');
  assert.equal(getPieceStoreyIndex(starterPieces[0]!), 0);

  const dinerPieces = HOUSE_PRESET_RECIPES.find((p) => p.id === 'diner-loft')!.build();
  assert.ok(dinerPieces.some((p) => getPieceStoreyIndex(p) >= 1), 'multi-storey preset should report upper storey >= 1');

  const validCheck = validateHouseRecipe(serializeHouseRecipe('Valid Cabin', starterPieces));
  assert.equal(validCheck.valid, true);
  if (validCheck.valid) assert.equal(validCheck.pieceCount, 1);

  const invalidCheck = validateHouseRecipe('{ "version": 99 }');
  assert.equal(invalidCheck.valid, false);

  // Heuristic node physics tag inference
  assert.equal(inferDefaultNodeTag('FrontDoor_Leaf').jointKind, 'revolute');
  assert.equal(inferDefaultNodeTag('SashWindow_01').jointKind, 'prismatic');
  assert.equal(inferDefaultNodeTag('RoofWindRotor').driveMode, 'velocity');
  assert.equal(inferDefaultNodeTag('WeatherVane').role, 'vane');
  assert.equal(inferDefaultNodeTag('PorchChime').role, 'pendulum');
  assert.equal(inferDefaultNodeTag('StaticWallBlock').bodyMode, 'static');

  // Furnish candidate pool ranking
  const catalog = await ensureGlbCatalogLoaded();
  const pool = selectFurnishCandidatePool(catalog, 'arcade pinball lounge', 'arcade', { wall: 6, surface: 4 });
  assert.ok(pool.length > 0);
  assert.ok(pool.every((it) => it.slot !== 'c12'));
  assert.equal(pool[0]!.category, 'arcade');

  // Headless GLB binary catalog indexer & prop loader round-trip
  const synthProp = synthesizeCatalogPropBundle('living_credenza_hinged.glb', 'rambler');
  const propGlb = await exportKhrGlb(synthProp.scene, [
    { nodeName: 'Structure_Static', motion: { isKinematic: true } },
    {
      nodeName: 'Prop_Carcass_Col',
      collider: { shape: { type: 'box', size: [1.52, 0.78, 0.42] } },
    },
  ]);
  disposeKhrBundle(synthProp);

  const tuple = indexGlbBufferToCatalogTuple('living_credenza_hinged.glb', propGlb);
  assert.ok(tuple, 'expected GLB buffer indexed into RawCatalogTuple');
  assert.equal(tuple[0], 'living_credenza_hinged.glb');
  assert.equal(tuple[7], 'living');
  assert.equal(tuple[8], 'wall');
  assert.ok(tuple[1] > 1.3 && tuple[2] > 0.6);

  assert.equal(classifyGlbCategory('kitchen_sink_base', 1.2, 0.9, 0.6), 'kitchen');
  assert.equal(classifyGlbSlot('dining_trestle_table', 'dining', 1.4, 0.76, 0.84), 'surface');
  assert.equal(inferC12SkinKind('c12_wall_planks_3x3', 3.0, 3.0, 0.12), 'Wall');

  // Verify generic naming across built-in catalog & skin themes
  assert.ok(
    BUILTIN_GLB_CATALOG_TUPLES.some((t) => t[0] === 'diner_laminate_table.glb'),
    'expected generic diner_laminate_table.glb entry in built-in catalog',
  );
  for (const tupleEntry of BUILTIN_GLB_CATALOG_TUPLES) {
    assert.match(tupleEntry[0], /^[a-z0-9_]+\.glb$/, `catalog file must be lowercase generic snake_case: ${tupleEntry[0]}`);
  }
  assert.ok(Object.keys(C12_SKIN_THEMES).length >= 5);
});
