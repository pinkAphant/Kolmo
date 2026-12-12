import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import {
  createPristineVehicleDamage,
  deformMeshPositionsDyadic,
  DETACHED_PART_BIT,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  getZoneCrushStep,
  packVehicleDamageBytes,
  ratchetVehicleImpact,
  setPartDetachedBit,
  unpackVehicleDamageBytes,
  VEHICLE_DAMAGE_BYTE_LENGTH,
} from "@khr3/core";
import { createMathCarTemplateBundle } from "../src/core/mathCar";
import { exportSiloBundleToGlb } from "../src/core/kolmoSilos";
import { buildArmoryWeaponRig } from "../src/kolmo/launchers/three";
import {
  composePanelWorldTransform,
  computeDetachedPanelKinematics,
  computeDetachedPanelVelocity,
  exceedsBreakImpulse,
  loadKolmoGlb,
} from "../src/kolmo/sceneLoader";
import { computeVehicleSpawnY } from "../src/kolmo/KolmoVehicle";
import { buildProceduralVehicle } from "../src/kolmo/garage/vehicleBuilder";
import { disposeRigBundle, rigToKhrBundle } from "../src/kolmo/garage/rigBundle";
import { DEFAULT_LOADOUT } from "../src/kolmo/garage/vehicleSpecs";
import {
  isKolmoAssetFailed,
  logMissingKolmoAssetsOnce,
  markKolmoAssetFailed,
  resetKolmoAssetDiagnosticsForTests,
  resolveKolmoGlbUrl,
} from "../src/kolmo/assetUrl";
import { seedFrom } from "@khr3/roads";
import { snapRciZoneBoxToC12 } from "../src/core/rciZoning";
import {
  evaluateIslandCoastDistInland,
  getIslandAlpineRiver,
  getIslandMacroLayout,
} from "../src/core/geologySplines";
import { generateIslandRingNodes2D } from "../src/core/roadNetwork";
import { buildKolmogorovWorld, getIslandCameraPresets } from "../src/core/kolmogorov";
import { getSeedBank } from "../src/core/topologies/noise";
import { OCEAN_CASCADES } from "../src/core/water";
import {
  createInlandWaterMaterial,
  createOceanWaterMaterial,
  createRiverWaterMaterial,
  SHARED_WATER_TIME_UNIFORM,
} from "../src/shaders/dcps2Terrain";
import {
  buildBenchSeatPart,
  buildBucketSeatPart,
  buildControlLeverPart,
  buildGaugeClusterPart,
  buildHandlebarPart,
  buildSteeringWheelPart,
} from "../src/kolmo/cad/cockpitParts";
import { createMarinaSpeedboatBundle, solveHydrostaticEquilibrium } from "../src/core/kolmoSilos";
import { WaveField, createWaveSpectrum, createWaveSurface, WaterSurfaceSample } from "../src/water";
import {
  breedNextGeneration,
  createInitialPopulation,
  describeGeneTraits,
  mulberry32,
} from "../src/kolmo/evolution/evoGenetics";
import { createCourseData, makeSeedForBiome } from "../src/kolmo/evolution/evoCourse";
import { createCarAutopilotState, stepCarAutopilot } from "../src/kolmo/evolution/evoAutopilot";

ensureHeadlessFileReader();

test("computeDetachedPanelVelocity computes exact v + ω × (p - worldCom) kinematics", () => {
  const bodyLinVel = { x: 2, y: 0.5, z: 18 };
  const bodyAngVel = { x: 0, y: 2.5, z: 0 }; // yawing left around +Y
  const worldCom = { x: 10, y: 0.4, z: 20 };
  // Panel at +1m in +X from worldCom -> ω × r = (0, 2.5, 0) × (1, 0, 0) = (0, 0, -2.5)
  const panelWorldPoint: [number, number, number] = [11, 0.4, 20];

  const out = computeDetachedPanelVelocity(bodyLinVel, bodyAngVel, worldCom, panelWorldPoint);
  assert.ok(Math.abs(out.linearVelocity[0] - 2) < 1e-6);
  assert.ok(Math.abs(out.linearVelocity[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(out.linearVelocity[2] - 15.5) < 1e-6);
  assert.deepEqual(out.angularVelocity, [0, 2.5, 0]);
});

test("composePanelWorldTransform and computeDetachedPanelKinematics preserve world pose under 90deg yaw", () => {
  const yaw90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const bodyPos = { x: 4, y: 1, z: -2 };
  const pose = composePanelWorldTransform(bodyPos, yaw90, [0.85, 0.5, 0.6], [0, 0, 0, 1]);
  // Rotating (0.85, 0.5, 0.6) by +90deg around +Y maps (x, y, z) -> (z, y, -x) = (0.6, 0.5, -0.85)
  assert.ok(Math.abs(pose.position[0] - (4 + 0.6)) < 1e-5);
  assert.ok(Math.abs(pose.position[1] - 1.5) < 1e-5);
  assert.ok(Math.abs(pose.position[2] - (-2 - 0.85)) < 1e-5);

  const kin = computeDetachedPanelKinematics(
    bodyPos,
    yaw90,
    { x: 12, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    bodyPos,
    { localPosition: [0.85, 0.5, 0.6], localQuaternion: [0, 0, 0, 1], centerOfMass: [0, 0, 0] },
  );
  assert.deepEqual(kin.linearVelocity, [12, 0, 0]);
  assert.ok(Math.abs(kin.position[0] - 4.6) < 1e-5);
});

test("exceedsBreakImpulse checks force × dt >= breakImpulseNs cleanly", () => {
  assert.equal(exceedsBreakImpulse(100_000, 1 / 60, 2800), false); // 1666.7 < 2800
  assert.equal(exceedsBreakImpulse(180_000, 1 / 60, 2800), true); // 3000 >= 2800
  assert.equal(exceedsBreakImpulse(2800 * 120, 1 / 120, 2800), true);
  assert.equal(exceedsBreakImpulse(Number.NaN, 1 / 60, 2800), false);
  assert.equal(exceedsBreakImpulse(50_000, 0, 2800), false);
});

test("loadKolmoGlb round-trips exported KHR-GT380 .glb with unit [1,1,1] scale and door/hood panel bodies", async () => {
  const source = createMathCarTemplateBundle();
  try {
    const bytes = await exportSiloBundleToGlb(source);
    const loaded = await loadKolmoGlb(bytes);
    try {
      assert.equal(loaded.wheels.length, 4);
      const bodyNames = new Set(loaded.bodies.map((b) => b.nodeName));
      assert.ok(bodyNames.has("chassis"));
      assert.ok(bodyNames.has("door_fl"));
      assert.ok(bodyNames.has("door_fr"));
      assert.ok(bodyNames.has("hood"));
      loaded.scene.traverse((obj) => {
        assert.ok(Math.abs(obj.scale.x - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.y - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.z - 1) < 1e-5);
      });
    } finally {
      disposeKhrBundle(loaded, { disposeTemplate: true });
    }
  } finally {
    disposeKhrBundle(source, { disposeTemplate: true });
  }
});

test("threejs-khr-garage procedural archetypes produce 4-wheel unit-scale bundles with breakaway panels and ground-safe spawn Y", () => {
  const archetypes = [
    "car-2door-trunk",
    "car-4door-trunk",
    "pickup",
    "pickup-ext",
    "suv-4door",
    "minivan",
  ] as const;

  for (const archetype of archetypes) {
    const rig = buildProceduralVehicle({
      ...DEFAULT_LOADOUT,
      archetype,
    });
    const bundle = rigToKhrBundle(rig);
    try {
      assert.equal(bundle.wheels.length, 4, `${archetype} must expose 4 wheels`);
      assert.ok(
        bundle.bodies.some((b) => b.role === "chassis" && b.joint === null),
        `${archetype} missing chassis root body`,
      );
      const bodyNames = new Set(bundle.bodies.map((b) => b.nodeName));
      assert.ok(bodyNames.has("door_fl"), `${archetype} missing door_fl`);
      assert.ok(bodyNames.has("door_fr"), `${archetype} missing door_fr`);
      assert.ok(bodyNames.has("hood"), `${archetype} missing hood`);
      assert.ok(bodyNames.has("bumper_front"), `${archetype} missing bumper_front`);

      const spawnY = computeVehicleSpawnY(bundle, 0, 0.14);
      assert.ok(spawnY > 0.5 && spawnY < 1.5, `${archetype} spawnY=${spawnY} out of expected range`);

      bundle.scene.traverse((obj) => {
        assert.ok(Math.abs(obj.scale.x - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.y - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.z - 1) < 1e-5);
      });
    } finally {
      disposeRigBundle(bundle);
    }
  }
});

test("shared CAD cockpit builders produce unit-scale geometry with IK sockets", () => {
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x333333 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x999999 });
  const wheel = buildSteeringWheelPart({
    position: [0.35, 0.72, 0.42],
    spokes: 3,
    rimMaterial: trimMat,
    spokeMaterial: accentMat,
    columnMaterial: trimMat,
  });
  const handlebar = buildHandlebarPart({
    position: [0, 0.82, 0.3],
    barMaterial: accentMat,
    gripMaterial: trimMat,
  });
  const lever = buildControlLeverPart({
    position: [0, 0.45, 0.15],
    baseMaterial: trimMat,
    shaftMaterial: accentMat,
    knobMaterial: seatMat,
    tHandle: true,
    socketName: "IK_Hand_Throttle",
  });
  const bucket = buildBucketSeatPart({
    name: "seat_driver",
    width: 0.48,
    xCenter: 0.35,
    seatY: 0.44,
    seatZ: -0.1,
    socketName: "IK_Hips_Driver",
    cushionH: 0.1,
    cushionD: 0.46,
    backH: 0.56,
    maxHeadRoom: 1.25,
    pedestalFloorY: 0.12,
    seatMaterial: seatMat,
    trimMaterial: trimMat,
    marinePost: true,
  });
  const bench = buildBenchSeatPart({
    name: "seat_rear",
    spanWidth: 1.2,
    seatY: 0.44,
    seatZ: -0.9,
    occupantX: 0.35,
    leftSocketName: "IK_Hips_Rear_L",
    rightSocketName: "IK_Hips_Rear_R",
    cushionH: 0.1,
    cushionD: 0.46,
    backH: 0.52,
    maxHeadRoom: 1.25,
    pedestalFloorY: 0.12,
    seatMaterial: seatMat,
    trimMaterial: trimMat,
  });
  const gauges = buildGaugeClusterPart({
    position: [0.35, 0.8, 0.62],
    dialCount: 3,
    housingMaterial: trimMat,
    bezelMaterial: accentMat,
    faceMaterial: seatMat,
  });

  for (const part of [wheel.group, handlebar.group, lever, bucket, bench, gauges]) {
    part.traverse((obj) => {
      assert.ok(Math.abs(obj.scale.x - 1) < 1e-5);
      assert.ok(Math.abs(obj.scale.y - 1) < 1e-5);
      assert.ok(Math.abs(obj.scale.z - 1) < 1e-5);
    });
  }
  assert.ok(wheel.group.getObjectByName("IK_Hand_Steer_L"), "steering wheel missing IK_Hand_Steer_L");
  assert.ok(handlebar.group.getObjectByName("IK_Hand_Steer_R"), "handlebar missing IK_Hand_Steer_R");
  assert.ok(lever.getObjectByName("IK_Hand_Throttle"), "lever missing IK_Hand_Throttle");
  assert.ok(bucket.getObjectByName("IK_Hips_Driver"), "bucket seat missing IK_Hips_Driver");
});

test("Marina speedboat bundle and @khr3/world/water Gerstner WaveField compute stable buoyancy", () => {
  const boat = createMarinaSpeedboatBundle();
  assert.equal(boat.bodies.length, 1);
  assert.ok(boat.totalDynamicMass > 900);
  const hydro = solveHydrostaticEquilibrium(boat.totalDynamicMass, -0.12);
  assert.equal(hydro.stable, true);

  const waves = createWaveSpectrum({ seed: 29, count: 6, wavelength: 16, amplitude: 0.34, steepness: 0.58 });
  const field = new WaveField({ waves, level: 0, gravity: 9.81, maxTotalSteepness: 0.78 });
  const surface = createWaveSurface(field);
  const sample = new WaterSurfaceSample();
  assert.equal(surface.sample(0, 0, 0, 1.25, sample), true);
  assert.ok(sample.ny > 0.7 && Math.abs(sample.offset) < 1.5);
});

test("Evolution genetics, course generator, and autopilot step deterministically", () => {
  const seed = makeSeedForBiome("rainbow", 0x123456);
  const pop = createInitialPopulation(seed, 6);
  assert.equal(pop.length, 6);
  const fitness = new Float32Array([120, 45, 290, 88, 15, 210]);
  const nextPop = breedNextGeneration(pop, fitness, mulberry32(seed));
  assert.equal(nextPop.length, 6);
  // Top elite (slot 2) is preserved in slot 0
  assert.equal(nextPop[0], pop[2]);
  assert.ok((describeGeneTraits(nextPop[0]! >>> 0).tags[0] ?? "").length > 0);

  const course = createCourseData(seed);
  const st = createCarAutopilotState(0, pop[0]! >>> 0, 6, 4, 0);
  const out = stepCarAutopilot(
    st,
    { x: 0, y: 1, z: 4, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 6 },
    course,
    false,
    1 / 60,
  );
  assert.equal(out.terminated, false);
  assert.equal(out.input.forward, true);
});

test("resolveKolmoGlbUrl normalizes local catalog paths and caches failed/missing R2 assets once", () => {
  assert.equal(resolveKolmoGlbUrl("veh_pickup_4x4.glb"), "/assets/glb/veh_pickup_4x4.glb");
  assert.equal(resolveKolmoGlbUrl("/assets/glb/barrier_jersey_concrete_3m.glb"), "/assets/glb/barrier_jersey_concrete_3m.glb");
  assert.equal(resolveKolmoGlbUrl("https://example.com/a.glb"), "https://example.com/a.glb");

  resetKolmoAssetDiagnosticsForTests();
  let infoCalls = 0;
  const origInfo = console.info;
  console.info = () => {
    infoCalls += 1;
  };
  try {
    logMissingKolmoAssetsOnce("TestA");
    logMissingKolmoAssetsOnce("TestB");
    assert.equal(infoCalls, 1, "missing VITE_KOLMO_ASSETS_BASE_URL must log only once per session");
  } finally {
    console.info = origInfo;
  }

  assert.equal(isKolmoAssetFailed("house_cottage.glb"), false);
  markKolmoAssetFailed("house_cottage.glb");
  assert.equal(isKolmoAssetFailed("house_cottage.glb"), true);
  assert.equal(isKolmoAssetFailed("/assets/glb/house_cottage.glb"), true);
  resetKolmoAssetDiagnosticsForTests();
});

test("snapRciZoneBoxToC12 drags monotonically in all 4 quadrants without zero-crossing axis flip", () => {
  // Dragging +X by 60m while Z wiggles across ±1.5m must never flip cz by 24m
  const posZ = snapRciZoneBoxToC12(100, 200, 160, 201.5, 0);
  const negZ = snapRciZoneBoxToC12(100, 200, 160, 198.5, 0);
  assert.equal(
    posZ.cz,
    negZ.cz,
    `Perpendicular sub-tile wiggle across anchor must not jump 24m: got cz=${posZ.cz} vs ${negZ.cz}`,
  );
  assert.ok(posZ.cx > 100, "Dragging +X must expand box center toward +X");

  // Dragging -X, -Z quadrant must expand box center toward (-X, -Z), never inverted
  const sw = snapRciZoneBoxToC12(100, 200, 40, 140, 0);
  assert.ok(sw.cx < 100, `Dragging -X must move center < 100, got ${sw.cx}`);
  assert.ok(sw.cz < 200, `Dragging -Z must move center < 200, got ${sw.cz}`);

  // Dragging +X, +Z quadrant must expand box center toward (+X, +Z)
  const ne = snapRciZoneBoxToC12(100, 200, 160, 260, 0);
  assert.ok(ne.cx > 100, `Dragging +X must move center > 100, got ${ne.cx}`);
  assert.ok(ne.cz > 200, `Dragging +Z must move center > 200, got ${ne.cz}`);
});

test("Dreamcast/PS2 ocean material uses single SHARED_WATER_TIME_UNIFORM, 1x OCEAN_CASCADES amplitudes, and dFdx/dFdy flat normals", () => {
  const ocean = createOceanWaterMaterial();
  const river = createRiverWaterMaterial();
  const inland = createInlandWaterMaterial();
  try {
    assert.equal(ocean.uniforms.uTime, SHARED_WATER_TIME_UNIFORM);
    assert.equal(river.uniforms.uTime, SHARED_WATER_TIME_UNIFORM);
    assert.equal(inland.uniforms.uTime, SHARED_WATER_TIME_UNIFORM);
    assert.deepEqual(
      OCEAN_CASCADES.map((c) => c.amplitudeM),
      [0.62, 0.38, 0.21, 0.11],
    );
    assert.equal(ocean.fragmentShader.includes("kolmoGeometricFaceNormal"), true);
    assert.equal(ocean.fragmentShader.includes("vWaveNormal"), false);
  } finally {
    ocean.dispose();
    river.dispose();
    inland.dispose();
  }
});

test("getIslandAlpineRiver terminates at exact seed shoreline with zero floating river samples over ocean (LA3VZ8VV & K7M9P2QR)", () => {
  for (const rawSeed of ["LA3VZ8VV", "K7M9P2QR", "KOLMO999"]) {
    const seedInt = seedFrom(rawSeed);
    const bank = getSeedBank(seedInt);
    const river = getIslandAlpineRiver(seedInt, 76.0);
    assert.ok(river.samples.length > 24, `${rawSeed}: expected dense river samples`);

    for (let i = 0; i < river.samples.length; i += 1) {
      const s = river.samples[i]!;
      const distInland = evaluateIslandCoastDistInland(bank.sCont, s.x, s.z);
      if (distInland <= 0) {
        assert.ok(
          s.y <= 0.001,
          `${rawSeed}: river sample ${i} at (${s.x.toFixed(1)}, ${s.z.toFixed(1)}) is offshore (distInland=${distInland.toFixed(1)}m) so waterY must be <= 0, got y=${s.y.toFixed(3)}m`,
        );
      }
      if (i > 0) {
        assert.ok(
          s.y <= river.samples[i - 1]!.y + 1e-5,
          `${rawSeed}: river elevation must descend monotonically at sample ${i}`,
        );
      }
    }
  }
});

test("distinct seeds (LA3VZ8VV vs K7M9P2QR) produce genuinely different macro island geography, landmarks, camera presets, and Ring Road topology", () => {
  const seedA = seedFrom("LA3VZ8VV");
  const seedB = seedFrom("K7M9P2QR");
  const layoutA = getIslandMacroLayout(seedA);
  const layoutB = getIslandMacroLayout(seedB);

  const lakeShiftM = Math.hypot(layoutA.lake.cx - layoutB.lake.cx, layoutA.lake.cz - layoutB.lake.cz);
  const oasisShiftM = Math.hypot(layoutA.oasis.cx - layoutB.oasis.cx, layoutA.oasis.cz - layoutB.oasis.cz);
  const hornShiftM = Math.hypot(
    layoutA.hornPos[0] - layoutB.hornPos[0],
    layoutA.hornPos[2] - layoutB.hornPos[2],
  );
  assert.ok(lakeShiftM > 500, `Expected glacial lake macro shift > 500m, got ${lakeShiftM.toFixed(1)}m`);
  assert.ok(oasisShiftM > 500, `Expected oasis macro shift > 500m, got ${oasisShiftM.toFixed(1)}m`);
  assert.ok(hornShiftM > 400, `Expected alpine horn macro shift > 400m, got ${hornShiftM.toFixed(1)}m`);

  const ringA = generateIslandRingNodes2D(seedA);
  const ringB = generateIslandRingNodes2D(seedB);
  assert.equal(ringA.length, ringB.length);

  let maxRingShiftM = 0;
  const bankA = getSeedBank(seedA);
  const bankB = getSeedBank(seedB);
  for (let i = 0; i < ringA.length; i += 1) {
    const a = ringA[i]!;
    const b = ringB[i]!;
    maxRingShiftM = Math.max(maxRingShiftM, Math.hypot(a.x - b.x, a.z - b.z));
    assert.ok(
      evaluateIslandCoastDistInland(bankA.sCont, a.x, a.z) > 100,
      `LA3VZ8VV ring node ${i} must stay inland (>100m from surf)`,
    );
    assert.ok(
      evaluateIslandCoastDistInland(bankB.sCont, b.x, b.z) > 100,
      `K7M9P2QR ring node ${i} must stay inland (>100m from surf)`,
    );
  }
  assert.ok(
    maxRingShiftM > 600,
    `Expected Ring Road control-point displacement > 600m across 4,500m island (replacing old 27.17m jitter), got ${maxRingShiftM.toFixed(1)}m`,
  );

  const presetsA = getIslandCameraPresets("LA3VZ8VV");
  const presetsB = getIslandCameraPresets("K7M9P2QR");
  assert.ok(
    Math.hypot(
      presetsA.lake.target[0] - presetsB.lake.target[0],
      presetsA.lake.target[2] - presetsB.lake.target[2],
    ) > 500,
    "getIslandCameraPresets must dynamically track each seed's relocated landmarks",
  );

  const worldA = buildKolmogorovWorld("LA3VZ8VV", "island", [], 0);
  const worldB = buildKolmogorovWorld("K7M9P2QR", "island", [], 0);
  assert.ok(worldA.road !== null && worldB.road !== null);
  assert.equal(worldA.roadBranches.length, 4);
  assert.equal(worldB.roadBranches.length, 4);
  assert.ok(worldA.rciNetwork.instances.length > 200);
  assert.ok(worldB.rciNetwork.instances.length > 200);
});

test("ControlDock contains zero legacy bloated UI labels (NOFOG, Rim, Aim, Yaw, Bodega, Corpus, C221)", () => {
  const dockSrc = fs.readFileSync(path.resolve("src/ui/ControlDock.tsx"), "utf8");
  for (const banned of ["NOFOG", '"Rim"', '"Aim"', "Center Aim Ready", "Bodega", "Corpus", "C221"]) {
    assert.equal(dockSrc.includes(banned), false, `ControlDock.tsx must not contain ${banned}`);
  }
  assert.equal(/Yaw\s*\{/.test(dockSrc), false, "ControlDock.tsx must not render Yaw button labels");
});

test("@khr3/core 20-byte dyadic crumple damage ratchet ratchets monotonically and deforms mesh vertices", () => {
  const pristine = createPristineVehicleDamage(0x2a);
  const packed0 = packVehicleDamageBytes(pristine);
  assert.equal(packed0.byteLength, VEHICLE_DAMAGE_BYTE_LENGTH);
  assert.equal(VEHICLE_DAMAGE_BYTE_LENGTH, 20);

  const hit1 = ratchetVehicleImpact(pristine, [0, 0.55, 2.05], [0, 0, -1], 6500);
  const hit2 = setPartDetachedBit(hit1, DETACHED_PART_BIT.BumperFront, true);
  const unpacked = unpackVehicleDamageBytes(packVehicleDamageBytes(hit2));
  assert.deepEqual(unpacked, hit2);

  let maxStep = 0;
  for (let z = 0; z < 12; z += 1) {
    maxStep = Math.max(maxStep, getZoneCrushStep(hit2, z));
  }
  assert.ok(maxStep > 0, "front impact must advance at least one crumple zone step");

  const rest = new Float32Array([0, 0.55, 2.05, 0.4, 0.55, 2.05, -0.4, 0.55, 2.05]);
  const deformed = new Float32Array(rest.length);
  deformMeshPositionsDyadic(rest, deformed, hit2);
  let deltaSq = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const d = deformed[i]! - rest[i]!;
    deltaSq += d * d;
  }
  assert.ok(deltaSq > 1e-6, "dyadic deformation must displace vertices inside crushed front zone");
});

test("khr3-launchers buildArmoryWeaponRig constructs SI [1,1,1] rigs with IK sockets", () => {
  const archetypes = ["pistol", "revolver", "smg", "bolt-rifle", "shotgun", "rotary-gl", "rpg"] as const;
  for (const id of archetypes) {
    const built = buildArmoryWeaponRig(id);
    try {
      assert.equal(built.archetypeId, id);
      assert.ok(built.ikNodes.IK_Palm_Primary, `${id} missing IK_Palm_Primary`);
      assert.ok(built.ikNodes.Socket_Muzzle, `${id} missing Socket_Muzzle`);
      built.root.traverse((obj) => {
        assert.ok(Math.abs(obj.scale.x - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.y - 1) < 1e-5);
        assert.ok(Math.abs(obj.scale.z - 1) < 1e-5);
      });
    } finally {
      built.dispose();
    }
  }
});

test("KolmoSandbox contains zero invented procedural fallback box placeholders", () => {
  const src = fs.readFileSync(path.resolve("src/kolmo/KolmoSandbox.tsx"), "utf8");
  assert.equal(src.includes("ProceduralPropFallback"), false);
  assert.equal(src.includes("kolmo_impact_wall"), false);
  assert.equal(src.includes("<boxGeometry"), false);
  assert.equal(src.includes("loadKolmoGlbManifest"), true);
});
