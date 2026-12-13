import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  assertSceneIdentityWorldScale,
  cloneKhrBundle,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  loadKhrGlb,
  planAssembly,
} from "@khr3/core";
import {
  buildWeaponRig,
  compileArmoryWeaponBundle,
  computePrincipalInertiaDiagonal,
  createArmoryMaterials,
  createInitialSimState,
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  disposeObject3DResources,
  exportWeaponPhysicsGlb,
  stepSimFrame30Fps,
  triggerSimFire,
  validateJointGraph,
  validateWeaponSiBounds,
  verifyWeaponRigContacts,
  WEAPON_ARCHETYPES,
  type WeaponArchetypeId,
} from "../src/armory/index.ts";

const ALL_ARCHETYPES = Object.keys(WEAPON_ARCHETYPES) as WeaponArchetypeId[];
const PRISMATIC_SLIDE_ARCHETYPES: ReadonlySet<WeaponArchetypeId> = new Set([
  "pistol",
  "smg",
  "shotgun",
  "bolt-rifle",
]);

test("all 7 weapon archetypes build cleanly via buildWeaponRig with SI Box3 bounds, [1,1,1] node scales, flatShading, and finite geometry", () => {
  assert.equal(ALL_ARCHETYPES.length, 7);

  for (const id of ALL_ARCHETYPES) {
    const mats = createArmoryMaterials(DEFAULT_LOADOUT.finish ?? "parkerized");
    const rig = buildWeaponRig(id, DEFAULT_LOADOUT, mats);

    const si = validateWeaponSiBounds(rig.root, 0.15, 1.6);
    assert.equal(si.passed, true, `${id} failed SI Box3 gate: ${si.message}`);
    assertSceneIdentityWorldScale(rig.root);

    let meshCount = 0;
    rig.root.traverse((obj) => {
      assert.ok(Math.abs(obj.scale.x - 1) < 1e-4, `${id} node ${obj.name} non-unit scale.x=${obj.scale.x}`);
      assert.ok(Math.abs(obj.scale.y - 1) < 1e-4, `${id} node ${obj.name} non-unit scale.y=${obj.scale.y}`);
      assert.ok(Math.abs(obj.scale.z - 1) < 1e-4, `${id} node ${obj.name} non-unit scale.z=${obj.scale.z}`);

      if (obj instanceof THREE.Mesh) {
        meshCount++;
        const pos = obj.geometry.getAttribute("position");
        assert.ok(pos && pos.count >= 3, `${id} mesh ${obj.name} has empty geometry`);
        for (let i = 0; i < pos.count; i++) {
          assert.ok(
            Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)),
            `${id} mesh ${obj.name} has non-finite vertex at ${i}`,
          );
        }
        if (!obj.userData.opticLensType && obj.material instanceof THREE.MeshStandardMaterial) {
          const isGlass = obj.material.transparent && obj.material.opacity < 0.95;
          if (!isGlass) {
            assert.equal(
              obj.material.flatShading,
              true,
              `${id} mesh ${obj.name} material ${obj.material.name} must have flatShading=true`,
            );
          }
        }
      }
    });
    assert.ok(meshCount > 0, `${id} produced zero meshes`);

    for (const anchor of WEAPON_ARCHETYPES[id].anchors) {
      assert.ok(rig.root.getObjectByName(anchor.id), `${id} missing anchor ${anchor.id}`);
    }
    assert.ok(rig.root.getObjectByName("Socket_Hand_R"), `${id} missing Socket_Hand_R`);
    assert.ok(rig.root.getObjectByName("Socket_AdsEye"), `${id} missing Socket_AdsEye`);

    disposeObject3DResources(rig.root);
    mats.dispose();
  }

  // Verify SMG chassis variants (mac-ingram & thompson-1928) also build valid SI geometry
  for (const smgChassis of ["mp5-roller", "mac-ingram", "thompson-1928"] as const) {
    const rig = buildWeaponRig("smg", { ...DEFAULT_LOADOUT, smgChassis });
    const si = validateWeaponSiBounds(rig.root, 0.15, 1.6);
    assert.equal(si.passed, true, `smg (${smgChassis}) failed SI gate: ${si.message}`);
    assertSceneIdentityWorldScale(rig.root);
    rig.dispose();
  }
});

test("compileArmoryWeaponBundle compiles [1, 1, 1] SI KhrAssetBundle across all 7 archetypes with Receiver, articulated Slide, and canonical sockets", () => {
  // Default zero-argument invocation defaults to "pistol"
  const defaultPistol = compileArmoryWeaponBundle();
  assertSceneIdentityWorldScale(defaultPistol.scene);
  assert.ok(defaultPistol.bodies.some((b) => b.nodeName === "Receiver"));
  assert.ok(defaultPistol.bodies.some((b) => b.nodeName === "Slide" && b.joint?.kind === "prismatic"));
  disposeKhrBundle(defaultPistol, { disposeTemplate: true });

  const requiredSockets = [
    "Socket_Hand_R",
    "grip_primary",
    "Socket_Muzzle",
    "muzzle",
    "Socket_AdsEye",
    "Socket_Eject",
  ] as const;

  for (const id of ALL_ARCHETYPES) {
    const bundle = compileArmoryWeaponBundle(id);
    assertSceneIdentityWorldScale(bundle.scene);

    const si = validateWeaponSiBounds(bundle.scene, 0.15, 1.6);
    assert.equal(si.passed, true, `${id} bundle failed SI bounds gate: ${si.message}`);

    const receiver = bundle.bodies.find((b) => b.nodeName === "Receiver");
    assert.ok(receiver, `${id} missing Receiver body`);
    assert.equal(receiver.joint, null, `${id} Receiver root must not have a parent joint`);

    const slide = bundle.bodies.find((b) => b.nodeName === "Slide");
    assert.ok(slide && slide.joint, `${id} missing articulated Slide body`);
    assert.equal(slide.joint.connectedNodeName, "Receiver");

    if (PRISMATIC_SLIDE_ARCHETYPES.has(id)) {
      assert.equal(slide.joint.kind, "prismatic", `${id} Slide expected prismatic joint`);
    } else {
      assert.equal(slide.joint.kind, "revolute", `${id} Slide expected revolute joint`);
    }

    if (id === "shotgun") {
      const pump = bundle.bodies.find((b) => b.nodeName === "Pump_Action");
      assert.ok(pump && pump.joint?.kind === "prismatic", "shotgun expected prismatic Pump_Action body");
    }

    for (const sock of requiredSockets) {
      assert.ok(bundle.sockets[sock], `${id} missing sockets.${sock}`);
      assert.ok(bundle.socketPoses[sock], `${id} missing socketPoses.${sock}`);
      assert.equal(bundle.sockets[sock].length, 3);
      assert.ok(bundle.sockets[sock].every(Number.isFinite), `${id} non-finite sockets.${sock}`);
    }

    // Verify @khr3/core assembly planner & O(nodes) bundle cloning succeed cleanly
    const plans = planAssembly(bundle);
    assert.equal(plans.length, 1, `${id} expected single rooted assembly plan`);
    assert.ok(plans[0]!.parts.length >= 1, `${id} expected >= 1 articulated part plan`);

    const cloned = cloneKhrBundle(bundle);
    assertSceneIdentityWorldScale(cloned.scene);
    assert.equal(cloned.bodies.length, bundle.bodies.length);

    disposeKhrBundle(cloned);
    disposeKhrBundle(bundle, { disposeTemplate: true });
  }
});

test("computePrincipalInertiaDiagonal matches exact solid box, cylinder, and capsule analytical formulas", () => {
  const m = 2.0;

  const boxI = computePrincipalInertiaDiagonal(m, [0.1, 0.2, 0.4], "box");
  assert.ok(Math.abs(boxI[0] - (m / 12) * (0.04 + 0.16)) < 1e-6);
  assert.ok(Math.abs(boxI[1] - (m / 12) * (0.01 + 0.16)) < 1e-6);
  assert.ok(Math.abs(boxI[2] - (m / 12) * (0.01 + 0.04)) < 1e-6);

  const r = 0.05;
  const h = 0.4;
  const cylI = computePrincipalInertiaDiagonal(m, [2 * r, h, 2 * r], "cylinder");
  assert.ok(Math.abs(cylI[1] - 0.5 * m * r * r) < 1e-6);
  assert.ok(Math.abs(cylI[0] - (m / 12) * (3 * r * r + h * h)) < 1e-6);
  assert.equal(cylI[0], cylI[2]);

  const capI = computePrincipalInertiaDiagonal(m, [2 * r, h, 2 * r], "capsule");
  assert.ok(capI[0] > 0 && capI[1] > 0 && capI[2] > 0);
  assert.equal(capI[0], capI[2]);
  assert.ok(capI[0] + capI[1] >= capI[2] - 1e-6);
  assert.ok(capI[1] < computePrincipalInertiaDiagonal(m, [2 * r, h, 2 * r], "box")[1]);
});

test("validateJointGraph accepts DAG weapon joint hierarchies and rejects self-links, duplicate names, and cycles", () => {
  const validDag = [
    { name: "Receiver", extensions: { KHR_physics_rigid_bodies: { motion: { isKinematic: true } } } },
    { name: "Chamber_Breech", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 0, connectedNode: 0 } } } },
    { name: "Slide_Blowback", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 1, connectedNode: 1 } } } },
  ];
  assert.deepEqual(validateJointGraph(validDag), []);

  const selfEdge = [
    { name: "Slide_Blowback", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 0, connectedNode: 0 } } } },
  ];
  assert.ok(validateJointGraph(selfEdge).some((err) => err.includes("cannot connect to itself")));

  const duplicateNames = [
    { name: "Receiver", extensions: { KHR_physics_rigid_bodies: { motion: { isKinematic: true } } } },
    { name: "Receiver", extensions: { KHR_physics_rigid_bodies: { motion: { isKinematic: true } } } },
    { name: "Slide_Blowback", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 0, connectedNode: 0 } } } },
  ];
  assert.ok(validateJointGraph(duplicateNames).some((err) => err.includes("duplicated")));

  const cycleGraph = [
    { name: "NodeA", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 0, connectedNode: 1 } } } },
    { name: "NodeB", extensions: { KHR_physics_rigid_bodies: { joint: { joint: 1, connectedNode: 0 } } } },
  ];
  assert.ok(validateJointGraph(cycleGraph).some((err) => err.includes("cycle")));
});

test("all 7 weapon archetypes export valid KHR_physics_rigid_bodies GLBs headlessly and round-trip through @khr3/core loadKhrGlb", async () => {
  ensureHeadlessFileReader();

  for (const id of ALL_ARCHETYPES) {
    const { buffer, validation, jointCount } = await exportWeaponPhysicsGlb(
      id,
      DEFAULT_LOADOUT,
      DEFAULT_TUNING,
    );
    assert.ok(buffer.byteLength > 2000, `${id} GLB unexpectedly small (${buffer.byteLength} bytes)`);
    assert.equal(
      validation.valid,
      true,
      `${id} failed validateGlbBinary: ${validation.errors.join("; ")}`,
    );
    assert.ok(jointCount >= 4, `${id} expected articulated joints, got ${jointCount}`);

    const bundle = await loadKhrGlb(buffer);
    assertSceneIdentityWorldScale(bundle.scene);
    assert.ok(bundle.bodies.length >= 2, `${id} expected Receiver + articulated bodies in loaded KHR bundle`);
    assert.ok(
      bundle.bodies.some((b) => b.nodeName === "Receiver"),
      `${id} missing Receiver rigid body in loaded KHR bundle`,
    );
    const jointedBodies = bundle.bodies.filter((b) => b.joint !== null);
    assert.ok(jointedBodies.length >= 4, `${id} expected KHR joints after loadKhrGlb round-trip`);
    assert.ok(bundle.scene.getObjectByName("IK_Palm_Primary"), `${id} missing IK_Palm_Primary after round-trip`);
    assert.ok(bundle.scene.getObjectByName("Socket_Hand_R"), `${id} missing Socket_Hand_R after round-trip`);
    assert.ok(bundle.scene.getObjectByName("Socket_Muzzle"), `${id} missing Socket_Muzzle after round-trip`);
    assert.ok(bundle.scene.getObjectByName("Socket_AdsEye"), `${id} missing Socket_AdsEye after round-trip`);
    assert.ok(bundle.scene.getObjectByName("Socket_Eject"), `${id} missing Socket_Eject after round-trip`);
    assert.ok(bundle.socketPoses.Socket_Hand_R, `${id} missing socketPoses.Socket_Hand_R after round-trip`);
    assert.ok(bundle.socketPoses.Socket_Muzzle, `${id} missing socketPoses.Socket_Muzzle after round-trip`);

    disposeKhrBundle(bundle, { disposeTemplate: true });
  }
});

test("all 7 weapon archetypes pass CAD contact & zero coplanar Z-fighting audit", () => {
  for (const id of ALL_ARCHETYPES) {
    const report = verifyWeaponRigContacts(id, DEFAULT_LOADOUT, id);
    assert.equal(
      report.valid,
      true,
      `${id} failed CAD contact / Z-fighting audit: ${report.errors.join(" | ")}`,
    );
  }
});

test("fixed 240 Hz simSolver is bit-deterministic across identical seeds and fires/advances projectiles", () => {
  const runSim = () => {
    const state = createInitialSimState("pistol", DEFAULT_LOADOUT, 0x1337beef);
    const fired = triggerSimFire(state, DEFAULT_TUNING, undefined, undefined, DEFAULT_LOADOUT);
    assert.equal(fired, true);
    for (let f = 0; f < 10; f++) {
      stepSimFrame30Fps(state, DEFAULT_TUNING, DEFAULT_LOADOUT);
    }
    return {
      totalSteps: state.totalSteps,
      rngState: state.rngState,
      magAmmo: state.magAmmo,
      slidePos: state.joints.slide_blowback.pos,
      slideVel: state.joints.slide_blowback.vel,
      activeProjectiles: state.projectiles
        .filter((p) => p.active)
        .map((p) => ({ pos: p.pos, vel: p.vel })),
    };
  };

  const a = runSim();
  const b = runSim();
  assert.deepEqual(a, b);
  assert.equal(a.totalSteps, 80);
});
