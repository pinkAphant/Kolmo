import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ASC2KHR_PRESETS,
  analyzeAsciiShapeField,
  buildPoissonInflatedManifold,
  compileAsc2KhrWithReport,
  compileCadDocument,
  exactEdt2D,
  expandEmojiMacrosToAscii,
  solvePoissonInflation2D,
  validateKhrGlb,
} from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function bruteForceEdt2D(omega, w, h) {
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (omega[y * w + x] === 0) {
        out[y * w + x] = 0;
        continue;
      }
      let bestSq = Infinity;
      for (let yy = 0; yy < h; yy++) {
        for (let xx = 0; xx < w; xx++) {
          if (omega[yy * w + xx] === 0) {
            const d2 = (x - xx) * (x - xx) + (y - yy) * (y - yy);
            if (d2 < bestSq) bestSq = d2;
          }
        }
      }
      out[y * w + x] = Math.sqrt(bestSq);
    }
  }
  return out;
}

describe("ASC2KHR 2D Spatial ASCII + Emoji Esoteric CAD Compiler", () => {
  it("computes exact O(N) Felzenszwalb-Huttenlocher EDT matching brute-force Euclidean distance", () => {
    const w = 17;
    const h = 13;
    const omega = new Uint8Array(w * h);
    for (let y = 2; y <= 10; y++) {
      for (let x = 2; x <= 14; x++) {
        if ((x - 8) ** 2 / 36 + (y - 6) ** 2 / 16 <= 1) {
          omega[y * w + x] = 1;
        }
      }
    }
    const fast = exactEdt2D(omega, w, h);
    const exact = bruteForceEdt2D(omega, w, h);
    let maxErr = 0;
    for (let i = 0; i < fast.length; i++) {
      maxErr = Math.max(maxErr, Math.abs(fast[i] - exact[i]));
    }
    assert.ok(maxErr < 1e-12, `Expected exact EDT error < 1e-12, got ${maxErr}`);
  });

  it("solves elliptic Poisson PDE nabla^2 u = -1 and builds watertight Euler-chi=2 2-manifold shells", () => {
    const cells = [];
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 7; x++) {
        const ch =
          y === 0 || y === 4 ? "-" : x === 0 || x === 6 ? "|" : " ";
        if (ch !== " ") cells.push({ x, y, ch });
      }
    }
    const raster = analyzeAsciiShapeField(cells, 0, 0, 7, 5, 4, 300, true);
    const { field, maxVal } = solvePoissonInflation2D(raster.omega, raster.width, raster.height, 300);
    assert.ok(maxVal > 1.0, `Expected positive Poisson inflation center height, got ${maxVal}`);

    // Verify discrete Laplacian residual -Delta u ~= 1 strictly inside Omega
    const W = raster.width;
    const H = raster.height;
    let interiorChecked = 0;
    let maxPdeResidual = 0;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (
          raster.omega[i] &&
          raster.omega[i - 1] &&
          raster.omega[i + 1] &&
          raster.omega[i - W] &&
          raster.omega[i + W]
        ) {
          const negLap = 4 * field[i] - (field[i - 1] + field[i + 1] + field[i - W] + field[i + W]);
          maxPdeResidual = Math.max(maxPdeResidual, Math.abs(negLap - 1));
          interiorChecked++;
        }
      }
    }
    assert.ok(interiorChecked > 20);
    assert.ok(maxPdeResidual < 1e-2, `Expected discrete Poisson residual < 1e-2, got ${maxPdeResidual}`);

    const { manifold } = buildPoissonInflatedManifold(raster, W * 0.5, H * 0.5, 0.03, 0.035, 0.14);
    assert.equal(manifold.watertight, true, "Expected 0 boundary half-edges on inflated mesh");
    assert.equal(manifold.boundaryEdges, 0);
    assert.equal(manifold.eulerCharacteristic, 2, `Expected genus-0 closed sphere Euler characteristic chi=2, got ${manifold.eulerCharacteristic}`);
    assert.ok(manifold.signedVolumeM3 > 0);
  });

  it("extracts Marching Squares outer contours + interior bays into perforated SolidProfileExpr", async () => {
    const src = [
      "+----+----+",
      "|    |    |",
      "+----+----+",
    ].join("\n");
    const report = compileAsc2KhrWithReport(src);
    assert.equal(report.mathSummary.totalHoleContours, 2, `Expected 2 enclosed bay holes, got ${report.mathSummary.totalHoleContours}`);
    const frameBody = report.document.bodies.find((b) =>
      b.solids.some((s) => s.kind === "profile" && s.profile.kind === "perforated"),
    );
    assert.ok(frameBody, "Expected perforated profile solid for 2-bay truss frame");
    const compiled = compileCadDocument(report.document);
    assert.equal(validateKhrGlb(await compiled.toGlb(true)).valid, true);
  });

  it("compiles |o_🐨_0| with asymmetric revolute wheels, inline koala macro, pre-made ASCII twin, and valid GLB", async () => {
    const report = compileAsc2KhrWithReport("|o_🐨_0|      DRIVE: 8.0\n==========");
    assert.ok(report.emojiMacrosUsed.some((m) => m.includes("koala")));
    assert.equal(report.kinematics.fixedBodies, 1);
    assert.equal(report.kinematics.revoluteJoints, 3); // o wheel + 0 wheel + koala seat hinge
    assert.ok(report.document.params?.some((p) => p.id === "drive"));

    // Pre-made pure-ASCII expansion removes unicode emoji while keeping koala sprite
    const asciiTwin = expandEmojiMacrosToAscii("|o_🐨_0|");
    assert.ok(!asciiTwin.includes("🐨"));
    assert.ok(asciiTwin.includes("(='.") || asciiTwin.includes("(\\(\\"));

    // Verify rear '0' wheel radius > front 'o' wheel radius
    const smallWheel = report.document.bodies.find((b) => b.solids[0]?.kind === "cylinder" && b.id.startsWith("wheel_"));
    const bigWheel = [...report.document.bodies].reverse().find((b) => b.solids[0]?.kind === "cylinder" && b.id.startsWith("wheel_"));
    assert.ok(smallWheel && bigWheel && smallWheel.id !== bigWheel.id);
    const rSmall = smallWheel.solids[0].radiusBottom;
    const rBig = bigWheel.solids[0].radiusBottom;
    assert.ok(typeof rSmall === "number" && typeof rBig === "number" && rBig > rSmall);

    const compiled = compileCadDocument(report.document, { drive: 12 });
    assert.equal(compiled.joints.length, 3);
    assert.equal(validateKhrGlb(await compiled.toGlb(true)).valid, true);
  });

  it("compiles all ASC2KHR_PRESETS (Quack McSafety, Truss+Rocket, MangosteenTV Party Cart) to valid KHR GLBs", async () => {
    for (const preset of ASC2KHR_PRESETS) {
      const report = compileAsc2KhrWithReport(preset.source);
      const compiled = compileCadDocument(report.document);
      const check = validateKhrGlb(await compiled.toGlb(true));
      assert.equal(check.valid, true, `Preset "${preset.id}" produced invalid KHR GLB: ${check.errors?.join("; ")}`);
    }
  });
});
