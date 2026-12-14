import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import { assertSceneIdentityWorldScale, cloneKhrBundle, disposeKhrBundle } from "@khr3/core";
import { analyzeGeometry } from "../src/cad/index.ts";
import { resolveVehicleSockets } from "../src/ecs/index.ts";
import { Submerged, cellSubmerged } from "../src/water/index.ts";
import {
  VESSEL_CATALOG,
  VESSEL_IDS,
  compileVesselBundle,
  computeSingleRudderLocalForce,
  createAssemblyManifest,
  createVesselRig,
  disposeVesselRig,
  equilibriumLocalWaterline,
  exportAndValidateVesselKhrGlb,
  rigHydroCells,
  serializeAssemblyManifest,
} from "../src/watercraft/index.ts";

describe("Watercraft 3D Geometry Winding & Manifold Integrity", () => {
  for (const id of VESSEL_IDS) {
    it(`${id}: every part is finite, outward-oriented (signedVolume > 0), flat-shaded when opaque, and has zero inverted-winding edges`, () => {
      const rig = createVesselRig(id);
      try {
        assert.ok(rig.parts.length > 0, `${id} should have parts`);

        for (const part of rig.parts) {
          const diag = analyzeGeometry(part.mesh.geometry);
          assert.equal(diag.finite, true, `${id}/${part.id} has non-finite vertices`);
          assert.ok(diag.triangleCount > 0, `${id}/${part.id} has zero triangles`);
          assert.equal(
            diag.inconsistentOrientationEdgeCount,
            0,
            `${id}/${part.id} has ${diag.inconsistentOrientationEdgeCount} inverted-winding edges (backface culling seam!)`,
          );
          assert.ok(
            diag.signedVolume > 0,
            `${id}/${part.id} has non-positive signedVolume (${diag.signedVolume.toExponential(3)}) — inside-out mesh!`,
          );
          for (const mat of [part.marineMaterial, part.harlequinMaterial]) {
            if (!mat.transparent && "flatShading" in mat) {
              assert.equal(
                (mat as THREE.MeshStandardMaterial).flatShading,
                true,
                `${id}/${part.id} opaque material ${mat.name} must enforce flatShading: true`,
              );
            }
          }
        }

        if (rig.waterMaskGeometry) {
          const maskDiag = analyzeGeometry(rig.waterMaskGeometry);
          assert.equal(maskDiag.finite, true, `${id} water mask non-finite`);
          assert.equal(maskDiag.inconsistentOrientationEdgeCount, 0, `${id} water mask has inverted edges`);
          assert.ok(maskDiag.signedVolume > 0, `${id} water mask has negative signed volume`);
        }
      } finally {
        disposeVesselRig(rig);
      }
    });
  }

  it("bodyboard and surfboard rockered noses have strictly upward-facing top deck normals", () => {
    for (const [id, partIds, noseZThreshold] of [
      ["bodyboard", ["shaped-core"], 0.3],
      ["surfboard", ["shaped-core-port", "shaped-core-stbd"], 0.65],
    ] as const) {
      const rig = createVesselRig(id);
      try {
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        const n = new THREE.Vector3();
        const ab = new THREE.Vector3();
        const ac = new THREE.Vector3();

        for (const pid of partIds) {
          const part = rig.parts.find((p) => p.id === pid);
          assert.ok(part, `${id} missing ${pid}`);
          const pos = part.mesh.geometry.getAttribute("position");
          let upwardNoseTris = 0;
          let maxY = -Infinity;
          for (let i = 0; i + 2 < pos.count; i += 3) {
            a.fromBufferAttribute(pos, i);
            b.fromBufferAttribute(pos, i + 1);
            c.fromBufferAttribute(pos, i + 2);
            const mz = (a.z + b.z + c.z) / 3;
            const my = (a.y + b.y + c.y) / 3;
            if (mz > noseZThreshold) {
              maxY = Math.max(maxY, my);
              ab.subVectors(b, a);
              ac.subVectors(c, a);
              n.crossVectors(ab, ac).normalize();
              if (n.y > 0.35) upwardNoseTris += 1;
            }
          }
          assert.ok(
            upwardNoseTris >= 4,
            `${id}/${pid} expected >= 4 upward-facing nose deck triangles, got ${upwardNoseTris}`,
          );
        }
      } finally {
        disposeVesselRig(rig);
      }
    }
  });

  it("personal watercraft has enclosed cockpit subdeck, stern reboarding deck, center tunnel, mirror stalks, and steering stem", () => {
    const rig = createVesselRig("pwc");
    try {
      const ids = new Set(rig.parts.map((p) => p.id));
      for (const required of [
        "cockpit-subdeck-floor",
        "stern-reboarding-deck",
        "center-engine-tunnel",
        "steering-column-stem",
        "wing-mirror-stalk-port",
        "wing-mirror-stalk-stbd",
        "handlebar",
        "rear-grab-bar",
      ]) {
        assert.ok(ids.has(required), `pwc missing structural part ${required}`);
      }
    } finally {
      disposeVesselRig(rig);
    }
  });

  it("classic ship has framed stern lantern cage, forecastle, spanker sail, and topgallant sails", () => {
    const rig = createVesselRig("classic");
    try {
      const ids = new Set(rig.parts.map((p) => p.id));
      for (const required of [
        "forecastle-deck",
        "stern-lantern-base",
        "stern-lantern-glass",
        "stern-lantern-roof",
        "stern-lantern-rib-0",
        "mizzen-spanker-sail",
        "fore-staysail",
        "square-sail-1-2",
      ]) {
        assert.ok(ids.has(required), `classic ship missing upgraded part ${required}`);
      }
    } finally {
      disposeVesselRig(rig);
    }
  });
});

describe("Hydrostatic Equilibrium, Roll Righting Stability, and Rudder Coordination", () => {
  for (const id of VESSEL_IDS) {
    it(`${id}: equilibrium waterline is finite and has positive roll righting moment at 12 deg heel`, () => {
      const rig = createVesselRig(id);
      try {
        const wl = equilibriumLocalWaterline(rig);
        assert.ok(Number.isFinite(wl), `${id} equilibrium waterline must be finite`);

        // Tilt plane normal for +12 deg starboard heel (roll around +Z moves +X up, -X down):
        // Waterplane normal in vessel-local coords when vessel rolls +phi around +Z is (sin(phi), cos(phi), 0)
        const phi = THREE.MathUtils.degToRad(12);
        const nx = Math.sin(phi);
        const ny = Math.cos(phi);
        const cells = rigHydroCells(rig);
        const sub = new Submerged();

        let totalVol = 0;
        let bx = 0;
        let by = 0;
        for (const cell of cells) {
          const ox = cell.offset[0]!;
          const oy = cell.offset[1]!;
          const dRel = wl * ny - (nx * ox + ny * oy);
          const s = cellSubmerged(cell, nx, ny, 0, dRel, sub);
          if (s.volume > 0) {
            totalVol += s.volume;
            bx += (s.cx + ox) * s.volume;
            by += (s.cy + oy) * s.volume;
          }
        }
        assert.ok(totalVol > 0, `${id} must displace water at equilibrium`);
        bx /= totalVol;
        by /= totalVol;

        // Buoyancy force direction in local coords is +n = (nx, ny, 0).
        // Lever from CoM to CoB is r = (bx - comX, by - comY, 0).
        // Roll righting torque around +Z is (r x F_b)_z = (bx - comX) * ny - (by - comY) * nx.
        // For +phi roll (+X lifted, -X immersed), a restoring torque MUST be NEGATIVE around +Z!
        const comX = rig.mass.centerOfMass[0];
        const comY = rig.mass.centerOfMass[1];
        const rightingArmZ = (bx - comX) * ny - (by - comY) * nx;
        assert.ok(
          rightingArmZ < 0,
          `${id} is roll-unstable (capsizes!) at 12 deg heel: rightingArmZ=${rightingArmZ.toFixed(4)}m (CoM.y=${comY.toFixed(3)}, CoB=[${bx.toFixed(3)}, ${by.toFixed(3)}])`,
        );
      } finally {
        disposeVesselRig(rig);
      }
    });
  }

  it("hydro-rudder steering left (+1) produces +Y yaw torque matching EcctrlVehicle steerLeft", () => {
    const outForce = new THREE.Vector3();
    computeSingleRudderLocalForce(
      {
        id: "test-rudder",
        partId: "test",
        position: [0, -0.3, -2.0],
        areaM2: 0.12,
        aspectRatio: 1.8,
        maxDeflectionRad: 0.36,
        propWashShare: 0.8,
        propDiskAreaM2: 0.08,
      },
      1, // steer left
      1, // submerged
      0, // no sway
      4.0, // moving forward +Z at 4 m/s
      2000,
      outForce,
    );
    const yawTorqueY = -2.0 * outForce.x;
    assert.ok(
      yawTorqueY > 0,
      `Expected positive (+Y) left-turn yaw torque, got ${yawTorqueY.toFixed(2)} (Fx=${outForce.x.toFixed(2)})`,
    );
  });

  for (const [id, maxAbsPitchDeg, maxSubmergedPct] of [
    ["sailboat", 1.5, 45],
    ["classic", 1.5, 34],
  ] as const) {
    it(`${id}: trims level within ±${maxAbsPitchDeg}° and maintains proud freeboard (<${maxSubmergedPct}% submerged)`, () => {
      const rig = createVesselRig(id);
      try {
        const cells = rigHydroCells(rig);
        const sub = new Submerged();
        const targetVol = rig.mass.massKg / 1025;
        const totalHullVol = cells.reduce((acc, c) => acc + c.volume, 0);
        const submergedPct = (targetVol / totalHullVol) * 100;
        assert.ok(
          submergedPct < maxSubmergedPct,
          `${id} rides too low: ${submergedPct.toFixed(1)}% submerged (max ${maxSubmergedPct}%)`,
        );

        const comY = rig.mass.centerOfMass[1];
        const comZ = rig.mass.centerOfMass[2];
        const momentAtPitch = (deg: number) => {
          const theta = THREE.MathUtils.degToRad(deg);
          const ny = Math.cos(theta);
          const nz = Math.sin(theta);
          let lo = -4;
          let hi = 4;
          for (let iter = 0; iter < 36; iter += 1) {
            const mid = (lo + hi) * 0.5;
            let vol = 0;
            for (const cell of cells) {
              const oy = cell.offset[1]!;
              const oz = cell.offset[2]!;
              const s = cellSubmerged(cell, 0, ny, nz, mid - (ny * oy + nz * oz), sub);
              vol += s.volume;
            }
            if (vol < targetVol) lo = mid;
            else hi = mid;
          }
          const d = (lo + hi) * 0.5;
          let vol = 0;
          let by = 0;
          let bz = 0;
          for (const cell of cells) {
            const oy = cell.offset[1]!;
            const oz = cell.offset[2]!;
            const s = cellSubmerged(cell, 0, ny, nz, d - (ny * oy + nz * oz), sub);
            if (s.volume > 0) {
              vol += s.volume;
              by += (s.cy + oy) * s.volume;
              bz += (s.cz + oz) * s.volume;
            }
          }
          by /= vol;
          bz /= vol;
          return (by - comY) * nz - (bz - comZ) * ny;
        };

        let loDeg = -15;
        let hiDeg = 15;
        const mLo = momentAtPitch(loDeg);
        for (let iter = 0; iter < 32; iter += 1) {
          const mid = (loDeg + hiDeg) * 0.5;
          const mMid = momentAtPitch(mid);
          if ((mMid > 0) === (mLo > 0)) loDeg = mid;
          else hiDeg = mid;
        }
        const eqPitchDeg = (loDeg + hiDeg) * 0.5;
        assert.ok(
          Math.abs(eqPitchDeg) <= maxAbsPitchDeg,
          `${id} equilibrium pitch ${eqPitchDeg.toFixed(2)}° exceeds ±${maxAbsPitchDeg}° (submerged ${submergedPct.toFixed(1)}%)`,
        );
      } finally {
        disposeVesselRig(rig);
      }
    });
  }
});

describe("Headless KHR GLB Gate & Synchronous KhrAssetBundle Compiler", () => {
  it('exportAndValidateVesselKhrGlb("speed") passes SI, KHR/OMI schema, loadKhrGlb round-trip, and manifest serialization', async () => {
    assert.equal(VESSEL_CATALOG.length, 12);
    const rig = createVesselRig("speed");
    try {
      const manifest = createAssemblyManifest(rig);
      assert.equal(manifest.format, "marina.assembly.v1");
      assert.equal(manifest.craft.id, "speed");
      const json = serializeAssemblyManifest(rig);
      assert.equal(JSON.parse(json).craft.id, "speed");

      const report = await exportAndValidateVesselKhrGlb(rig);
      assert.equal(report.valid, true, `KHR GLB gate failed: ${report.issues.join("; ")}`);
      assert.equal(report.siValid, true);
      assert.ok(report.byteLength > 1024, `expected non-trivial GLB bytes, got ${report.byteLength}`);
      assert.ok(report.dynamicBodyCount >= 1);
      assert.ok(report.colliderCount >= 1);
      assert.ok(report.thrusterCount >= 1);
      assert.ok(report.socketCount >= 2);
      assert.ok(Number.isFinite(report.equilibriumWaterlineM));
    } finally {
      disposeVesselRig(rig);
    }
  });

  it('compileVesselBundle("speed") builds a [1, 1, 1] SI KhrAssetBundle with canonical driverSeat/driverExit sockets, propellers, and convex colliders', () => {
    const bundle = compileVesselBundle("speed");
    try {
      assert.doesNotThrow(() => assertSceneIdentityWorldScale(bundle.scene));
      assert.ok(bundle.bodies.length >= 1);
      assert.ok(bundle.bodies[0]!.colliders.length >= 4);
      assert.ok(
        bundle.bodies[0]!.colliders.every((c) => c.shape.type === "convexHull"),
        "expected volumetric convexHull colliders compatible with @khr3/world/water BuoyancySolver",
      );
      assert.ok(bundle.propellers.length >= 1);
      assert.ok(bundle.totalDynamicMass > 500);
      assert.equal(bundle.centerOfMass.every(Number.isFinite), true);

      for (const key of ["driverSeat", "Socket_DriverSeat", "driverExit", "Socket_DriverExit"] as const) {
        assert.ok(bundle.sockets[key], `missing bundle.sockets.${key}`);
        assert.equal(bundle.sockets[key]!.every(Number.isFinite), true);
        assert.ok(bundle.socketPoses[key], `missing bundle.socketPoses.${key}`);
        assert.equal(bundle.socketPoses[key]!.position.every(Number.isFinite), true);
      }

      const resolved = resolveVehicleSockets(bundle);
      assert.equal(resolved.seatOffset.every(Number.isFinite), true);
      assert.equal(resolved.exitOffset.every(Number.isFinite), true);

      bundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !m.transparent && "flatShading" in m) {
            assert.equal((m as THREE.MeshStandardMaterial).flatShading, true, `${obj.name} must use flatShading`);
          }
        }
      });

      const cloned = cloneKhrBundle(bundle);
      assert.doesNotThrow(() => assertSceneIdentityWorldScale(cloned.scene));
      disposeKhrBundle(cloned);
    } finally {
      disposeKhrBundle(bundle, { disposeTemplate: true });
    }
  });

  it("compileVesselBundle() supports default archetype, pwc custom loadout, and boardable yacht convex colliders", () => {
    const defBundle = compileVesselBundle();
    const pwcBundle = compileVesselBundle("pwc", {
      "rider-seat": "sport-saddle",
      waterjet: "high-flow-nozzle",
    });
    const yachtBundle = compileVesselBundle("yacht");
    try {
      assert.equal(defBundle.scene.name, "Kolmo_Vessel_speed");
      assert.equal(pwcBundle.scene.name, "Kolmo_Vessel_pwc");
      assert.equal(pwcBundle.propellers[0]?.maxThrust, 8400);
      assert.doesNotThrow(() => resolveVehicleSockets(pwcBundle));
      assert.doesNotThrow(() => resolveVehicleSockets(yachtBundle));
      assert.equal(yachtBundle.propellers.length, 2);
      assert.ok(yachtBundle.bodies[0]!.colliders.every((c) => c.shape.type === "convexHull"));
    } finally {
      disposeKhrBundle(defBundle, { disposeTemplate: true });
      disposeKhrBundle(pwcBundle, { disposeTemplate: true });
      disposeKhrBundle(yachtBundle, { disposeTemplate: true });
    }
  });
});
