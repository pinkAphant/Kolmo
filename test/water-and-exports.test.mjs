import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, it } from "node:test";
import RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { disposeKhrBundle } from "@pinkaphant/kolmo/cad";
import { admitAsset } from "@pinkaphant/kolmo/gate";
import {
    BuoyancyController,
    WaterSurfaceSample,
    WaveField,
    createFlatSurface,
    createWaveSurface,
    resolveBuoyancyOptions,
} from "@pinkaphant/kolmo/water";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));

before(async () => {
    await RAPIER.init();
});

describe("Archimedes Hydrostatics (@pinkaphant/kolmo/water) & Package Subpath Exports Audit", () => {
    it("settles a 500 kg / 1 m³ cube to half-submerged y ≈ 0 equilibrium and sinks a 2000 kg / 1 m³ cube", () => {
        assert.equal(resolveBuoyancyOptions({}).fluidDensity, 1000);
        const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
        try {
            const dt = 1 / 60;
            world.timestep = dt;
            const surface = createFlatSurface({ level: 0 });
            let simTime = 0;

            const floater = world.createRigidBody(
                RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.35, 0).setLinearDamping(1.2).setAngularDamping(2.0),
            );
            world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5).setDensity(500), floater);
            const floaterCtrl = new BuoyancyController({ surface, time: () => simTime, timeStep: dt });

            const sinker = world.createRigidBody(
                RAPIER.RigidBodyDesc.dynamic().setTranslation(4, 0.0, 0),
            );
            world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5).setDensity(2000), sinker);
            const sinkerCtrl = new BuoyancyController({ surface, time: () => simTime, timeStep: dt });

            for (let step = 0; step < 300; step++) {
                floaterCtrl.beforeStep(world, floater, dt);
                sinkerCtrl.beforeStep(world, sinker, dt);
                world.step();
                floaterCtrl.afterStep(world, floater);
                sinkerCtrl.afterStep(world, sinker);
                simTime += dt;
            }

            assert.ok(Math.abs((floaterCtrl.solver?.volume ?? 0) - 1.0) < 1e-3);
            const yFloat = floater.translation().y;
            const ySink = sinker.translation().y;
            assert.ok(
                Math.abs(yFloat) < 0.025,
                `500 kg/m³ 1 m³ cube should float half-submerged near y = 0.00 m, got y = ${yFloat.toFixed(4)} m`,
            );
            assert.ok(
                ySink < -2.0,
                `2000 kg/m³ 1 m³ cube must sink in 1000 kg/m³ water, got y = ${ySink.toFixed(4)} m`,
            );

            const field = new WaveField({ waves: [{ amplitude: 0.35, wavelength: 14, steepness: 0.5 }] });
            const waveSurface = createWaveSurface(field);
            const ws = new WaterSurfaceSample();
            assert.equal(waveSurface.sample(2.5, 0, -1.5, 1.2, ws), true);
            assert.ok(Number.isFinite(ws.offset) && Math.abs(ws.offset) <= 0.8);
            assert.ok(ws.ny > 0.5);
        } finally {
            world.free();
        }
    });

    it("resolves and imports every Node-compatible subpath declared in package.json exports", async () => {
        const exportKeys = Object.keys(pkgJson.exports).filter(key => key !== "./package.json");
        assert.ok(exportKeys.includes("./cad"));

        for (const sub of exportKeys) {
            const spec = sub === "." ? "@pinkaphant/kolmo" : `@pinkaphant/kolmo/${sub.slice(2)}`;
            const mod = await import(spec);
            assert.ok(
                mod && Object.keys(mod).length > 0,
                `Export subpath "${spec}" resolved to an empty module`,
            );
        }

    });

    it("ships executable bin shims, admits crash-test-dummy.glb as a 1.75 m SI character", async () => {
        const repoRoot = path.resolve(__dirname, "..");
        const cliPath = path.join(repoRoot, "bin/kolmo.mjs");
        assert.equal(fs.existsSync(cliPath), true);
        assert.ok(fs.readFileSync(cliPath, "utf8").startsWith("#!/usr/bin/env node"), "bin/kolmo.mjs must start with node shebang");
        if (process.platform !== "win32") {
            assert.ok((fs.statSync(cliPath).mode & 0o111) !== 0, "bin/kolmo.mjs should be executable");
        }

        const cliVersion = execFileSync(process.execPath, [cliPath, "--version"], { encoding: "utf8" }).trim();
        assert.equal(cliVersion, pkgJson.version);

        const fixture = "crash-test-dummy.glb";
        const dummyBytes = new Uint8Array(fs.readFileSync(path.join(repoRoot, fs.existsSync(path.join(repoRoot, fixture)) ? "" : "site", fixture)));
        const admitted = await admitAsset(dummyBytes);
        try {
            assert.equal(admitted.kind, "character");
            assert.ok(admitted.scaleApplied > 0 && Number.isFinite(admitted.scaleApplied));
            assert.ok(
                Math.abs(admitted.sizeM[1] - 1.75) < 0.03,
                `Expected 1.75 m SI character height, got ${admitted.sizeM[1]}`,
            );
        } finally {
            disposeKhrBundle(admitted.bundle);
        }
    });
});
