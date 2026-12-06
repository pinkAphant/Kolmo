import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { ensureHeadlessFileReader, loadKhrGlb } from "@khr3/core";
import { ingestPlayableGlb } from "../src/autorig.js";
import {
    actorHalfHeightForStature,
    createKolmoPilotAvatar,
    loadKolmoCharacter,
} from "../src/character.js";
import { computeToolgunSnapPose } from "../src/Toolgun.js";
import {
    DERBY_PANEL_ROLES,
    bakeDriveCurveLuts,
    compileKolmogorovCarBundle,
    createInitialPopulation,
    decodeCurveLutByte,
    encodeCurveLutByte,
    evaluateCurveLUT,
    exportKolmogorovCarGlb,
    packKolmogorovDriveTune,
    runBoxCarTournament,
} from "../src/cars/index.js";
import {
    LIVE_R2_UPLOADED_CAR_KEYS,
    R2_CAR_CATALOG,
    findR2Car,
    loadR2CarBundle,
} from "../src/vault/index.js";
import { installKolmoWebMcp } from "../src/mcp/index.js";
import {
    BuoyancySolver,
    Submerged,
    WaterSurfaceSample,
    WaveField,
    buildCells,
    cellSubmerged,
    createWaveSurface,
    uniformGravity,
} from "../src/water.js";
import { createEmptyFootCmd, createEmptyVehicleCmd, kolmoWorld } from "../src/ecs/index.js";
import {
    createKolmoFacadeTexture,
    createKolmoPaverTexture,
    createKolmoRoadTexture,
    createKolmoTerrainTexture,
} from "../src/textures.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const binPath = path.resolve(repoRoot, "bin/kolmo.mjs");
const templatesRoot = path.resolve(repoRoot, "templates");
const srcRoot = path.resolve(repoRoot, "src");
const CANONICAL_TEMPLATES = ["road", "tugline", "longline", "dust", "demolition", "evolution"] as const;

function collectFiles(dir: string, re: RegExp): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectFiles(full, re));
        else if (re.test(entry.name)) out.push(full);
    }
    return out;
}

test("R2 catalog preserves 86 cars and aligns r2Uploaded with live manifest keys", () => {
    assert.equal(R2_CAR_CATALOG.length, 86);

    const expectedManifestKeys = [
        "cars/lexus_is300.glb",
        "cars/nissan_silvia_s15.glb",
        "cars/nissan_skyline_r34.glb",
        "cars/toyota_supra_a80.glb",
        "cars/kolmogorov_hatchback.glb",
        "cars/crotch_rocket.glb",
        "cars/starfox_rocket.glb",
    ];
    for (const key of expectedManifestKeys) {
        assert.equal(LIVE_R2_UPLOADED_CAR_KEYS.has(key), true, `missing live manifest key ${key}`);
        const slug = key.replace(/^cars\//, "").replace(/\.glb$/, "");
        const car = findR2Car(slug);
        assert.ok(car, `findR2Car("${slug}") should resolve`);
        assert.equal(car.r2Key, key);
        assert.equal(car.r2Uploaded, true);
    }

    const pending = findR2Car("nissan_350z_z33_custom_2003");
    assert.ok(pending);
    assert.equal(pending.r2Uploaded, false);
});

test("loadR2CarBundle aborts stalling requests after timeoutMs and reports fallbackReason", async () => {
    let signalAborted = false;
    const stallingFetch: typeof globalThis.fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
                "abort",
                () => {
                    signalAborted = true;
                    reject(init.signal?.reason ?? new Error("Aborted"));
                },
                { once: true },
            );
        });

    const started = performance.now();
    const res = await loadR2CarBundle("lexus_is300", {
        timeoutMs: 30,
        fetch: stallingFetch,
    });
    const elapsed = performance.now() - started;

    assert.equal(signalAborted, true, "AbortSignal.timeout should abort stalling fetch");
    assert.ok(elapsed < 1000, `Expected quick timeout fallback, took ${elapsed.toFixed(1)}ms`);
    assert.equal(res.source, "procedural");
    assert.ok(res.fallbackReason && res.fallbackReason.length > 0, "fallbackReason must be populated");
    assert.ok(res.bundle.bodies.length > 0);
});

test("loadR2CarBundle loads HTTP 200 .glb as source='r2' and propagates errors when fallbackToProcedural=false", async () => {
    const glbBytes = await exportKolmogorovCarGlb(0xbfa4d5ac, { label: "SkylineR34Test" });
    assert.ok(glbBytes.byteLength > 256);

    const okFetch: typeof globalThis.fetch = async () =>
        new Response(Buffer.from(glbBytes), {
            status: 200,
            headers: { "Content-Type": "model/gltf-binary" },
        });

    const loaded = await loadR2CarBundle("nissan_skyline_r34", {
        fetch: okFetch,
    });
    assert.equal(loaded.source, "r2");
    assert.equal(loaded.fallbackReason, undefined);
    assert.equal(loaded.entry.r2Key, "cars/nissan_skyline_r34.glb");
    assert.equal(loaded.entry.r2Uploaded, true);
    assert.ok(loaded.bundle.bodies.length > 0);

    const notFoundFetch: typeof globalThis.fetch = async () => new Response("Not Found", { status: 404 });
    await assert.rejects(
        () =>
            loadR2CarBundle("nissan_350z_z33_custom_2003", {
                fetch: notFoundFetch,
                fallbackToProcedural: false,
            }),
        /HTTP 404/,
    );

    const fallbackRes = await loadR2CarBundle("nissan_350z_z33_custom_2003", {
        fetch: notFoundFetch,
        fallbackToProcedural: true,
    });
    assert.equal(fallbackRes.source, "procedural");
    assert.match(fallbackRes.fallbackReason ?? "", /HTTP 404/);
});

test("CurveLUT 1-byte nibble round-trip, real articulated car doors, and BoxCar 3D Evolution determinism", () => {
    for (let b = 0; b <= 255; b++) {
        const decoded = decodeCurveLutByte(b);
        assert.equal(encodeCurveLutByte(decoded.torqueNibble, decoded.tractionNibble), b);
        assert.equal(encodeCurveLutByte(decoded.tune), b);
        assert.equal(packKolmogorovDriveTune(decoded.tune), b);
    }

    const streetLuts = bakeDriveCurveLuts(encodeCurveLutByte({ torqueIdx: 0, steerIdx: 0, splitIdx: 0, gripIdx: 0 }));
    const trackLuts = bakeDriveCurveLuts(encodeCurveLutByte({ torqueIdx: 0, steerIdx: 0, splitIdx: 0, gripIdx: 2 }));
    assert.ok(evaluateCurveLUT(0.08, trackLuts.latSlipLut) > evaluateCurveLUT(0.08, streetLuts.latSlipLut));
    assert.ok(evaluateCurveLUT(0.58, streetLuts.torqueLut) > 0.9);

    const boosterCar = compileKolmogorovCarBundle(0xbfa4d5ac | 0x80000000);
    assert.equal(boosterCar.bodies.length, 1 + DERBY_PANEL_ROLES.length, "Chassis + 6 articulated KHR panels");
    for (const role of DERBY_PANEL_ROLES) {
        const panel = boosterCar.bodies.find((b) => b.nodeName === role);
        assert.ok(panel?.joint, `Missing KHR joint on ${role}`);
    }
    assert.equal(boosterCar.propellers.length, 2, "Bit 31 compiles twin 6DOF rear ThrustPropellers");
    for (const prop of boosterCar.propellers) {
        assert.ok(
            Math.abs(prop.position[1] - boosterCar.centerOfMass[1]) < 0.08,
            `Booster ${prop.nodeName} py (${prop.position[1]}) should align with CoM Y (${boosterCar.centerOfMass[1]})`,
        );
    }

    const pop = createInitialPopulation(2027, 8);
    const runA = runBoxCarTournament(pop, 1, 2027, { tuneByte: 0x24, mutationRate: 0.1 });
    const runB = runBoxCarTournament(pop, 1, 2027, { tuneByte: 0x24, mutationRate: 0.1 });
    assert.equal(runA.championGene, runB.championGene);
    assert.equal(runA.championFitness, runB.championFitness);
    assert.deepEqual(Array.from(runA.nextGenes), Array.from(runB.nextGenes));
    assert.deepEqual(runA.entries, runB.entries);
});

test("512x512 HD ordered-Bayer-dithered textures enforce exact THREE.NearestFilter pixel snap and empty commands zero joysticks", () => {
    for (const tex of [
        createKolmoRoadTexture(true),
        createKolmoFacadeTexture(),
        createKolmoPaverTexture(),
        createKolmoTerrainTexture(),
    ]) {
        assert.equal(tex.image.width, 512);
        assert.equal(tex.image.height, 512);
        assert.equal(tex.magFilter, THREE.NearestFilter);
        assert.equal(tex.minFilter, THREE.NearestFilter);
        assert.equal(tex.generateMipmaps, false);
        tex.dispose();
    }

    const foot = createEmptyFootCmd();
    assert.deepEqual(foot.joystick, { x: 0, y: 0 });
    const veh = createEmptyVehicleCmd(true);
    assert.equal(veh.brake, true);
    assert.equal("throttle" in veh, true, "createEmptyVehicleCmd must carry explicit throttle key to reset EcctrlVehicle");
    assert.equal(veh.throttle, undefined);
    assert.deepEqual(veh.joystickL, { x: 0, y: 0 });
    assert.deepEqual(veh.joystickR, { x: 0, y: 0 });
});

test("exportKolmogorovCarGlb round-trips exact panel collider localPosition offsets and Toolgun/Actor SI poses", async () => {
    const gene = 0xbfa4d5ac | 0x80000000;
    const compiled = compileKolmogorovCarBundle(gene);
    const glbBytes = await exportKolmogorovCarGlb(gene);
    const reloaded = await loadKhrGlb(glbBytes);

    for (const role of DERBY_PANEL_ROLES) {
        const srcBody = compiled.bodies.find((b) => b.nodeName === role);
        const dstBody = reloaded.bodies.find((b) => b.nodeName === role);
        assert.ok(srcBody && dstBody, `Round-tripped panel "${role}" must exist`);
        const srcPos = srcBody.colliders[0]!.localPosition;
        const dstPos = dstBody.colliders[0]!.localPosition;
        const err = Math.hypot(srcPos[0] - dstPos[0], srcPos[1] - dstPos[1], srcPos[2] - dstPos[2]);
        assert.ok(
            err < 1e-3,
            `${role}: exported collider localPosition ${JSON.stringify(dstPos)} drifted from ${JSON.stringify(srcPos)}`,
        );
    }

    // Toolgun ghost snap preview must stay flat against ground normal at ALL headings (including ±90° East/West) and slopes
    const normals: Array<[number, number, number]> = [
        [0, 1, 0],
        [0.18, 0.96, -0.21],
    ];
    const headings: Array<[number, number, number]> = [
        [0, 0, 1],
        [1, 0, 0],
        [0, 0, -1],
        [-1, 0, 0],
    ];
    for (const rawN of normals) {
        const nVec = new THREE.Vector3(rawN[0], rawN[1], rawN[2]).normalize();
        for (const h of headings) {
            const snap = computeToolgunSnapPose([10, 4, -6], rawN, h, "vehicle");
            const gq = new THREE.Quaternion(...snap.ghostQuaternion);
            const planeNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(gq);
            assert.ok(
                planeNormal.dot(nVec) > 0.99999,
                `Ghost plane normal ${planeNormal.toArray()} rolled away from surface normal ${nVec.toArray()} at heading ${h}`,
            );
            const planeForward = new THREE.Vector3(0, 1, 0).applyQuaternion(gq);
            const sq = new THREE.Quaternion(...snap.spawnQuaternion);
            const vehForward = new THREE.Vector3(0, 0, 1).applyQuaternion(sq);
            assert.ok(planeForward.dot(vehForward) > 0.99999, "Ghost +Y length must align with vehicle +Z forward");
        }
    }

    // Actor stature math & CAD pilot avatar SI bounds ([0, 1.75 m], zero toy capsule)
    assert.equal(actorHalfHeightForStature(1.75), 0.5);
    assert.equal(actorHalfHeightForStature(1.704), 0.477);
    assert.equal(actorHalfHeightForStature(1.826), 0.538);
    const pilot = createKolmoPilotAvatar();
    pilot.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(pilot.group);
    assert.ok(Math.abs(box.min.y - 0) < 1e-4, `Pilot sole min.y=${box.min.y} must sit at 0`);
    assert.ok(Math.abs(box.max.y - 1.75) < 1e-3, `Pilot crown max.y=${box.max.y} must sit at 1.75 m`);
    pilot.dispose();

    const femaleGlbPath = "/Users/nate/Documents/GitHub/threejs-khr-body/public/models/kolmo/kolmo-female-tpose.glb";
    if (fs.existsSync(femaleGlbPath)) {
        const url = `data:model/gltf-binary;base64,${fs.readFileSync(femaleGlbPath).toString("base64")}`;
        const [charA, charB] = await Promise.all([loadKolmoCharacter(url), loadKolmoCharacter(url)]);
        assert.notEqual(charA.scene, charB.scene, "loadKolmoCharacter must return independent cloned Group instances");
        assert.equal(charA.rig.isMpfb53, true);
        assert.notEqual(charA.rig.bones.pelvis, charB.rig.bones.pelvis, "Cloned skeletons must have independent Bone nodes");
        assert.ok(Math.abs(charA.heightM - 1.704) < 0.02);
    }
});

test("engine + template anti-slop invariants: zero fog, zero fake DoorLeaf fallback, zero setState in useFrame, zero hardcoded 1/60", () => {
    const allTs = [
        ...collectFiles(srcRoot, /\.(ts|tsx)$/),
        ...collectFiles(templatesRoot, /\.(ts|tsx)$/),
    ];

    for (const file of allTs) {
        const src = fs.readFileSync(file, "utf8");
        const rel = path.relative(repoRoot, file);
        assert.doesNotMatch(src, /<fog\b|new\s+THREE\.Fog|scene\.fog\s*=/, `${rel}: scene fog is forbidden`);
        assert.doesNotMatch(src, /\bmaxHingedDoors\b/, `${rel}: static fake DoorLeaf fallback is forbidden`);
        assert.doesNotMatch(src, /\bFIXED_STEP_DT\b/, `${rel}: hardcoded 1/60 FIXED_STEP_DT is forbidden`);
        assert.doesNotMatch(src, /\b(?:dreamcast|psx|ps2|dc)\b/i, `${rel}: console brand names are forbidden`);
        if (rel === "src/Actor.tsx") {
            assert.doesNotMatch(src, /<capsuleGeometry\b/, "Actor.tsx must not render a beige toy capsuleGeometry");
        }

        const setters: string[] = [];
        for (const m of src.matchAll(/const\s+\[\s*\w+\s*,\s*(\w+)\s*\]\s*=\s*(?:React\.)?useState\b/g)) {
            if (m[1]) setters.push(m[1]);
        }
        let searchFrom = 0;
        while (true) {
            const idx = src.indexOf("useFrame(", searchFrom);
            if (idx < 0) break;
            let end = idx + "useFrame(".length;
            let depth = 1;
            while (end < src.length && depth > 0) {
                const ch = src[end++];
                if (ch === "(") depth++;
                else if (ch === ")") depth--;
            }
            const body = src.slice(idx, end);
            for (const setter of setters) {
                assert.equal(
                    new RegExp(`\\b${setter}\\s*\\(`).test(body),
                    false,
                    `${rel}: React setter "${setter}" called inside useFrame`,
                );
            }
            assert.doesNotMatch(body, /\bsetState\s*\(/, `${rel}: setState inside useFrame`);
            searchFrom = end;
        }
    }
});

test("built-in npx kolmo CLI scaffolds all 6 templates + lonedrive alias directly from Kolmo/templates", () => {
    const listRes = spawnSync(process.execPath, [binPath, "--list"], { encoding: "utf8" });
    assert.equal(listRes.status, 0);
    assert.deepEqual(listRes.stdout.trim().split(/\r?\n/).sort(), [...CANONICAL_TEMPLATES].sort());

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-npx-cli-"));
    try {
        for (const tpl of [...CANONICAL_TEMPLATES, "lonedrive"]) {
            const target = path.join(tmp, `app-${tpl}`);
            const args =
                tpl === "road"
                    ? [binPath, "create", target, "--no-install"]
                    : [binPath, target, `--template=${tpl}`, "--no-install"];
            const res = spawnSync(process.execPath, args, { encoding: "utf8" });
            assert.equal(res.status, 0, `${tpl}: ${res.stderr}`);
            const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")) as {
                name: string;
                dependencies: Record<string, string>;
            };
            assert.equal(pkg.name, `app-${tpl}`);
            assert.equal(pkg.dependencies["@pinkaphant/kolmo"], "^0.22.0");
            assert.equal(pkg.dependencies["@khr3/core"], "^0.2.27");
            assert.ok(fs.existsSync(path.join(target, ".mcp.json")));
        }

        const errUnknown = spawnSync(process.execPath, [binPath, path.join(tmp, "bad"), "--template=nope", "--no-install"], {
            encoding: "utf8",
        });
        assert.equal(errUnknown.status, 1);
        assert.match(errUnknown.stderr, /Unknown template/);

        const nonEmpty = path.join(tmp, "occupied");
        fs.mkdirSync(nonEmpty);
        fs.writeFileSync(path.join(nonEmpty, "keep.txt"), "1");
        const errOccupied = spawnSync(process.execPath, [binPath, nonEmpty, "--no-install"], { encoding: "utf8" });
        assert.equal(errOccupied.status, 1);
        assert.match(errOccupied.stderr, /already exists and is not empty/);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test("installKolmoWebMcp gates /__kolmo_mcp bridge on DEV/enableDevBridge and exposes diagnostics", async () => {
    const g = globalThis as unknown as {
        window?: Record<string, unknown>;
        document?: Record<string, unknown>;
        EventSource?: unknown;
        fetch: typeof globalThis.fetch;
    };
    const origWindow = g.window;
    const origDoc = g.document;
    const origES = g.EventSource;
    const origFetch = g.fetch;
    const origModelCtxDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "modelContext");

    const registeredByHost: string[] = [];
    const esUrls: string[] = [];
    const fetchUrls: string[] = [];

    class MockEventSource {
        readonly url: string;
        onmessage: ((ev: { data: string }) => void) | null = null;
        closed = false;
        constructor(url: string) {
            this.url = url;
            esUrls.push(url);
        }
        close(): void {
            this.closed = true;
        }
    }

    try {
        Object.defineProperty(globalThis.navigator, "modelContext", {
            configurable: true,
            writable: true,
            value: {
                registerTool: (tool: { name: string }) => registeredByHost.push(tool.name),
                unregisterTool: () => undefined,
            },
        });
        g.document = {};
        g.window = { isSecureContext: true };
        g.EventSource = MockEventSource;
        g.fetch = (async (input: string | URL | Request) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            fetchUrls.push(url);
            return new Response("Not Found", { status: 404 });
        }) as typeof globalThis.fetch;

        const stopProd = installKolmoWebMcp(kolmoWorld, { enableDevBridge: false });
        const mcpProd = g.window.kolmoMcp as {
            diagnostics: {
                isSecureContext: boolean;
                webMcpHostAvailable: boolean;
                registeredTools: readonly string[];
                devBridgeActive: boolean;
            };
            call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
        };
        assert.equal(mcpProd.diagnostics.isSecureContext, true);
        assert.equal(mcpProd.diagnostics.webMcpHostAvailable, true);
        assert.equal(mcpProd.diagnostics.devBridgeActive, false);
        assert.equal(mcpProd.diagnostics.registeredTools.length, 7);
        assert.equal(esUrls.length, 0, "EventSource must not connect when dev bridge is inactive");
        assert.equal(fetchUrls.filter((u) => u.includes("/__kolmo_mcp")).length, 0);

        const spawnResult = await mcpProd.call("spawn_r2_car", { key: "nissan_350z_z33_custom_2003" });
        assert.equal(spawnResult.source, "procedural");
        assert.match(String(spawnResult.fallbackReason ?? ""), /HTTP 404/);
        stopProd();

        const stopDev = installKolmoWebMcp(kolmoWorld, { enableDevBridge: true });
        const mcpDev = g.window.kolmoMcp as typeof mcpProd;
        assert.equal(mcpDev.diagnostics.devBridgeActive, true);
        assert.deepEqual(esUrls, ["/__kolmo_mcp/events"]);
        stopDev();
    } finally {
        if (origWindow === undefined) delete g.window;
        else g.window = origWindow;
        if (origModelCtxDesc === undefined) delete (globalThis.navigator as unknown as Record<string, unknown>).modelContext;
        else Object.defineProperty(globalThis.navigator, "modelContext", origModelCtxDesc);
        if (origDoc === undefined) delete g.document;
        else g.document = origDoc;
        if (origES === undefined) delete g.EventSource;
        else g.EventSource = origES;
        g.fetch = origFetch;
    }
});

test("ingestPlayableGlb auto-rigs raw untagged car .glb, fast-paths KHR .glb, and rejects empty meshes", async () => {
    ensureHeadlessFileReader();
    const exporter = new GLTFExporter();

    const riggedBytes = await exportKolmogorovCarGlb(0x80a4d5ac);
    const fastBundle = await ingestPlayableGlb(riggedBytes);
    assert.equal(fastBundle.wheels.length, 4);
    assert.equal(fastBundle.propellers.length, 2);

    const rawScene = new THREE.Group();
    const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.7, 4.2),
        new THREE.MeshStandardMaterial({ color: 0xff3300 }),
    );
    body.name = "BodyShell";
    body.position.set(0, 0.65, 0);
    rawScene.add(body);
    for (const [name, x, z] of [
        ["wheel_fl", 0.85, 1.3],
        ["wheel_fr", -0.85, 1.3],
        ["wheel_rl", 0.85, -1.3],
        ["wheel_rr", -0.85, -1.3],
    ] as const) {
        const cyl = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 12);
        cyl.rotateZ(Math.PI / 2);
        const w = new THREE.Mesh(cyl, new THREE.MeshStandardMaterial({ color: 0x222222 }));
        w.name = name;
        w.position.set(x, 0.32, z);
        rawScene.add(w);
    }
    rawScene.updateMatrixWorld(true);
    const rawGlb = (await exporter.parseAsync(rawScene, { binary: true })) as ArrayBuffer;
    const autoBundle = await ingestPlayableGlb(rawGlb);
    assert.equal(autoBundle.wheels.length, 4);
    assert.ok(autoBundle.sockets.driverSeat);
    assert.ok(autoBundle.sockets.driverExit);

    const emptyGlb = (await exporter.parseAsync(new THREE.Group(), { binary: true })) as ArrayBuffer;
    await assert.rejects(() => ingestPlayableGlb(emptyGlb), /no valid triangle geometry/);
});

test("bin/kolmo.mjs mcp starts stdio MCP server and completes JSON-RPC initialize", async () => {
    const proc = spawn(process.execPath, [binPath, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    const initReq =
        JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: "2025-03-26",
                capabilities: {},
                clientInfo: { name: "kolmo-test", version: "1.0.0" },
            },
        }) + "\n";

    const reply = await new Promise<string>((resolve, reject) => {
        let buf = "";
        const timer = setTimeout(() => {
            proc.kill();
            reject(new Error("Timed out waiting for bin/kolmo.mjs mcp initialize"));
        }, 5000);
        proc.stdout.on("data", (chunk: Buffer) => {
            buf += chunk.toString("utf8");
            if (buf.includes("\n")) {
                clearTimeout(timer);
                proc.kill();
                resolve(buf.trim().split("\n")[0]!);
            }
        });
        proc.stdin.write(initReq);
    });

    const parsed = JSON.parse(reply) as { result: { serverInfo: { name: string; version: string } } };
    assert.equal(parsed.result.serverInfo.name, "kolmo-studio");
    assert.equal(parsed.result.serverInfo.version, "0.22.0");
});

test("@pinkaphant/kolmo/water exports WaveField, hydrostatics cells, and BuoyancySolver cleanly", () => {
    const field = new WaveField({
        level: 0,
        waves: [{ wavelength: 18, amplitude: 0.35, heading: 0, steepness: 0.4, phase: 0 }],
    });
    const surface = createWaveSurface(field);
    const sample = new WaterSurfaceSample();
    assert.equal(surface.sample(0, 0, 0, 0, sample), true);
    assert.ok(Number.isFinite(sample.offset));
    assert.ok(sample.ny > 0.5);

    const cells = buildCells([{ shape: { type: "box", size: [2, 1, 4] } }]);
    assert.equal(cells.length, 1);

    const sub = new Submerged();
    cellSubmerged(cells[0]!, 0, 1, 0, 0.25, sub);
    assert.ok(Math.abs(sub.volume - 6.0) < 1e-6, `Expected 6.0 m^3 submerged box volume, got ${sub.volume}`);

    const solver = new BuoyancySolver(cells);
    const forces = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0 };
    const stats = solver.step(
        {
            mass: () => 1200,
            translation: () => ({ x: 0, y: -0.25, z: 0 }),
            rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
            linvel: () => ({ x: 0, y: 0, z: 0 }),
            angvel: () => ({ x: 0, y: 0, z: 0 }),
            worldCom: () => ({ x: 0, y: -0.25, z: 0 }),
            effectiveAngularInertia: () => ({ elements: [800, 0, 0, 1000, 0, 400] }),
            gravityScale: () => 1,
            addForce: (f) => {
                forces.fx += f.x;
                forces.fy += f.y;
                forces.fz += f.z;
            },
            addTorque: (t) => {
                forces.tx += t.x;
                forces.ty += t.y;
                forces.tz += t.z;
            },
        },
        surface,
        uniformGravity(0, -9.81, 0),
        0,
        1 / 60,
    );
    assert.ok(stats.submergedVolume > 0);
    assert.ok(forces.fy > 0, `Expected net upward hydrostatic force on submerged hull, got fy=${forces.fy}`);
});
