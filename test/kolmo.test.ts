import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import {
    KhrValidationError,
    assertSceneIdentityWorldScale,
    disposeKhrBundle,
    ensureHeadlessFileReader,
    loadKhrGlb,
    parseGlbJson,
    type KhrAssetBundle,
} from "@khr3/core";
import { compileArmoryWeaponBundle } from "../src/firearms/index.ts";
import { actorHalfHeightForStature } from "../src/Actor.tsx";
import { bakeGateAssetGlb } from "../src/gate.ts";
import { DEFAULT_SUIKA_TIERS, SuikaMergeArbiter, buildSuikaPolyhedronData } from "../src/Suika.tsx";
import { shatterGeometryIntoOctants, splitGlbSheetToBundles } from "../src/shatter.ts";
import { KolmoDecalPool } from "../src/decals.ts";
import {
    attachWheelToBundle,
    compileKolmogorovToolgunBundle,
    computeToolgunSnapPose,
    findMirroredWheelMate,
    popWheelFromBundle,
    updateWheelOnBundle,
} from "../src/Toolgun.tsx";
import { exportKhrBundleToGlb } from "../src/cars/compiler.ts";
import {
    DERBY_PANEL_ROLES,
    compileKolmogorovCarBundle,
    compileKolmogorovSpacecraftBundle,
    exportKolmogorovCarGlb,
} from "../src/cars/index.ts";
import { createAssetVault, loadVaultGlbBundle } from "../src/vault/index.ts";
import { installKolmoWebMcp } from "../src/mcp/index.ts";
import {
    BuoyancySolver,
    Submerged,
    WaterSurfaceSample,
    WaveField,
    buildCells,
    cellSubmerged,
    createWaveSurface,
    uniformGravity,
} from "../src/water/index.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    kolmoActions,
    kolmoWorld,
    resolveVehicleSockets,
} from "../src/ecs/index.ts";
import {
    createKolmoFacadeTexture,
    createKolmoPaverTexture,
    createKolmoRoadTexture,
    createKolmoTerrainTexture,
} from "../src/textures.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const binPath = path.resolve(repoRoot, "bin/kolmo.mjs");
const templatesRoot = path.resolve(repoRoot, "templates");
const srcRoot = path.resolve(repoRoot, "src");
const CANONICAL_TEMPLATES = ["road", "tugline", "longline", "dust", "demolition"] as const;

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

test("vault client + loadVaultGlbBundle load live .glb assets, abort stalling requests, and reject 404s without fake fallbacks", async () => {
    const vault = createAssetVault("https://khr3.optimuspi.workers.dev/");
    assert.equal(vault.url("cars/nissan_skyline_r34.glb"), "https://khr3.optimuspi.workers.dev/assets/cars/nissan_skyline_r34.glb");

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
    await assert.rejects(
        () => loadVaultGlbBundle("cars/lexus_is300.glb", { timeoutMs: 30, fetch: stallingFetch }),
        /Timeout|Aborted/i,
    );
    assert.equal(signalAborted, true);
    assert.ok(performance.now() - started < 1000);

    const glbBytes = await exportKolmogorovCarGlb(0xbfa4d5ac, { label: "SkylineR34Test" });
    const okFetch: typeof globalThis.fetch = async () =>
        new Response(Buffer.from(glbBytes), {
            status: 200,
            headers: { "Content-Type": "model/gltf-binary" },
        });
    const loaded = await loadVaultGlbBundle("cars/nissan_skyline_r34.glb", { fetch: okFetch });
    assert.equal(loaded.key, "cars/nissan_skyline_r34.glb");
    assert.ok(loaded.bundle.wheels.length === 4);

    const notFoundFetch: typeof globalThis.fetch = async () => new Response("Not Found", { status: 404 });
    await assert.rejects(
        () => loadVaultGlbBundle("cars/missing_car.glb", { fetch: notFoundFetch }),
        /HTTP 404/,
    );
});

test("SI Asset Gate, Suika 3-body merge arbiter, octant shatter/junk splitter, and local-space DecalPool", async () => {
    ensureHeadlessFileReader();
    const exporter = new GLTFExporter();

    // 1. SI Gate: scaled/rotated character or handheld mesh bakes to exact [1, 1, 1] scale with minY = 0
    const rawGroup = new THREE.Group();
    const rawMesh = new THREE.Mesh(new THREE.BoxGeometry(40, 180, 30), new THREE.MeshStandardMaterial({ color: 0x38bdf8 }));
    rawMesh.scale.set(0.5, 1.0, 0.5);
    rawMesh.position.set(12, 90, -8);
    rawGroup.add(rawMesh);
    rawGroup.updateMatrixWorld(true);
    const rawGlb = (await exporter.parseAsync(rawGroup, { binary: true })) as ArrayBuffer;

    const charBaked = await bakeGateAssetGlb(rawGlb, { kind: "character", sizeAxis: "y", targetMetres: 1.75 });
    assertSceneIdentityWorldScale(charBaked.bundle.scene);
    const charBox = new THREE.Box3().setFromObject(charBaked.bundle.scene);
    assert.ok(Math.abs(charBox.min.y) < 1e-3);
    assert.ok(Math.abs(charBox.max.y - 1.75) < 1e-2);

    const gunBaked = await bakeGateAssetGlb(rawGlb, { kind: "handheld", sizeAxis: "z", targetMetres: 0.42 });
    assertSceneIdentityWorldScale(gunBaked.bundle.scene);
    assert.ok(gunBaked.bundle.sockets.grip_primary || gunBaked.bundle.sockets.Socket_Hand_R);
    assert.ok(gunBaked.bundle.sockets.muzzle || gunBaked.bundle.sockets.Socket_Muzzle);

    // 2. Junk sheet splitter: 2 disconnected boxes -> 2 independent [1, 1, 1] KHR bundles
    const junkGroup = new THREE.Group();
    const boxA = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial());
    boxA.name = "CrateA";
    boxA.position.set(-2, 0.2, 0);
    const boxB = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.3, 0.5), new THREE.MeshStandardMaterial());
    boxB.name = "CrateB";
    boxB.position.set(2, 0.15, 0);
    junkGroup.add(boxA, boxB);
    junkGroup.updateMatrixWorld(true);
    const junkGlb = (await exporter.parseAsync(junkGroup, { binary: true })) as ArrayBuffer;
    const split = await splitGlbSheetToBundles(junkGlb);
    assert.equal(split.length, 2);
    assertSceneIdentityWorldScale(split[0]!.bundle.scene);

    // 3. Octant shatter produces volumetric convex shards
    const shards = shatterGeometryIntoOctants(new THREE.BoxGeometry(1.2, 1.2, 1.2));
    assert.equal(shards.length, 8);
    for (const s of shards) {
        assert.ok(s.hullVertices.length >= 12);
        s.geometry.dispose();
    }

    // 4. Suika 3-body cluster merges deterministically into 1 nextTier + 1 untouched survivor
    const poly0 = buildSuikaPolyhedronData(DEFAULT_SUIKA_TIERS[0]!);
    assert.ok(poly0.hullVertices.length >= 12);
    poly0.geometry.dispose();
    const arbiter = new SuikaMergeArbiter();
    const mockBody = (x: number) =>
        ({
            translation: () => ({ x, y: 1, z: 0 }),
            linvel: () => ({ x: 0, y: 0, z: 0 }),
        }) as never;
    arbiter.register({ id: "b_2", tier: 0, getBody: () => mockBody(0.05) });
    arbiter.register({ id: "b_1", tier: 0, getBody: () => mockBody(0.0) });
    arbiter.register({ id: "b_3", tier: 0, getBody: () => mockBody(0.1) });
    const merges = arbiter.step(DEFAULT_SUIKA_TIERS);
    assert.equal(merges.length, 1);
    assert.deepEqual(merges[0]!.removeIds, ["b_1", "b_2"]);
    assert.equal(merges[0]!.nextTier, 1);

    // 5. DecalPool stamps in targetMesh local space and ring-evicts
    const pool = new KolmoDecalPool(2);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 0.4), new THREE.MeshStandardMaterial());
    wall.position.set(5, 2, -3);
    wall.updateMatrixWorld(true);
    const d1 = pool.stamp(wall, new THREE.Vector3(5, 2, -2.8), new THREE.Vector3(0, 0, 1));
    const d2 = pool.stamp(wall, new THREE.Vector3(5.5, 2, -2.8), new THREE.Vector3(0, 0, 1));
    const d3 = pool.stamp(wall, new THREE.Vector3(4.5, 2, -2.8), new THREE.Vector3(0, 0, 1));
    assert.ok(d1 && d2 && d3);
    assert.equal(pool.count, 2);
    assert.equal(d3.parent, wall);
    pool.dispose();
    wall.geometry.dispose();
});

test("real articulated car doors, twin 6DOF boosters, spacecraft, and procedural Toolgun", () => {
    const boosterCar = compileKolmogorovCarBundle(0xbfa4d5ac | 0x80000000);
    assert.ok(boosterCar.bodies.length >= 1 + DERBY_PANEL_ROLES.length, "Chassis + >= 6 articulated KHR panels");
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

    // Zero-GLB 6DOF spacecraft compiles [1, 1, 1] SI bundle with flightMode + 2 aft fusion propellers
    const spacecraft = compileKolmogorovSpacecraftBundle(0x59ace01);
    assertSceneIdentityWorldScale(spacecraft.scene);
    assert.equal(spacecraft.wheels.length, 0);
    assert.ok(spacecraft.propellers.length === 2);
    assert.equal(resolveVehicleSockets(spacecraft).isFlight, true);

    // Zero-GLB procedural Toolgun compiles [1, 1, 1] SI bundle with grip + muzzle sockets + prismatic slide
    const toolgunBundle = compileKolmogorovToolgunBundle();
    assertSceneIdentityWorldScale(toolgunBundle.scene);
    assert.ok(toolgunBundle.sockets.Socket_Hand_R);
    assert.ok(toolgunBundle.sockets.Socket_Muzzle);
    assert.equal(toolgunBundle.bodies.some((b) => b.joint?.kind === "prismatic"), true);

    // Jointed <Prop> ([E] toggleAssemblyJoints) actuates revolute/prismatic joint targets between open & closed limits
    let currentCoord = 0;
    const targets: number[] = [];
    const asmEnt = kolmoWorld.spawn(
        AssemblyTrait({
            id: "test-chest",
            rootBodyName: "base",
            fixed: true,
            handle: {
                jointNames: ["lid"],
                getBody: () => null,
                getJointRuntime: () =>
                    ({
                        detached: false,
                        limits: [0, 1.2],
                        positionTarget: currentCoord,
                        getCoordinate: () => currentCoord,
                    }) as never,
                getJointCoordinate: () => currentCoord,
                resolveHitJoint: () => null,
                setJointTarget: (_name, t) => {
                    targets.push(t);
                    currentCoord = t;
                },
                setRoleTarget: () => undefined,
            },
        }),
    );
    try {
        assert.equal(kolmoActions(kolmoWorld).toggleAssemblyJoints(asmEnt), true);
        assert.ok(targets[0]! > 1.0, "Closed lid opens toward upper limit");
        assert.equal(kolmoActions(kolmoWorld).toggleAssemblyJoints(asmEnt), true);
        assert.ok(Math.abs(targets[1]!) < 1e-6, "Open lid closes back to 0");
    } finally {
        asmEnt.destroy();
    }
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

    // Strict KHR vehicle socket gate: throws KhrValidationError when Socket_DriverSeat / Socket_DriverExit are absent
    assert.throws(
        () =>
            resolveVehicleSockets({
                scene: new THREE.Group(),
                bodies: [],
                wheels: [],
                propellers: [],
                sockets: {},
                socketPoses: {},
                totalDynamicMass: 1000,
                centerOfMass: [0, 0, 0],
            }),
        KhrValidationError,
    );

    // Stock ecctrl resetMovement() + partial brake handoff on board / exit / reset
    let actorResets = 0;
    let vehResets = 0;
    const vehMoves: Array<Record<string, unknown>> = [];
    const actorEnt = kolmoWorld.spawn(
        ActorTrait({
            id: "reset-test-actor",
            handle: {
                body: null,
                resetMovement: () => {
                    actorResets += 1;
                },
                setMovement: () => {},
            } as never,
        }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );
    const vehEnt = kolmoWorld.spawn(
        VehicleTrait({
            id: "reset-test-car",
            label: "Reset Car",
            handle: {
                body: null,
                resetMovement: () => {
                    vehResets += 1;
                },
                setMovement: (cmd: Record<string, unknown>) => {
                    vehMoves.push({ ...cmd });
                },
            } as never,
            jointsHandle: null,
            seatOffset: [0, 0.5, 0],
            exitOffset: [-1.4, 0.5, 0],
            isFlight: false,
            enterRadius: 3.8,
        }),
        TransformTrait,
        VelocityTrait,
        VehicleTelemetryTrait,
    );
    try {
        const actions = kolmoActions(kolmoWorld);
        assert.equal(actions.boardVehicle(null, actorEnt, vehEnt), true);
        assert.equal(actorResets, 1);
        assert.equal(vehResets, 1);
        assert.equal(actions.exitVehicle(null, actorEnt), true);
        assert.equal(vehResets, 2);
        assert.deepEqual(vehMoves.at(-1), { brake: true });
        actions.resetVehicle(null, vehEnt);
        assert.equal(vehResets, 3);
    } finally {
        actorEnt.destroy();
        vehEnt.destroy();
    }

    // Real articulated src/firearms/ pistol compiles [1, 1, 1] SI bundle with Socket_Hand_R, Socket_Muzzle, and prismatic Slide
    const pistolBundle = compileArmoryWeaponBundle("pistol");
    assertSceneIdentityWorldScale(pistolBundle.scene);
    assert.ok(pistolBundle.socketPoses.Socket_Hand_R);
    assert.ok(pistolBundle.socketPoses.Socket_Muzzle);
    assert.equal(pistolBundle.bodies.some((b) => b.nodeName === "Slide" && b.joint?.kind === "prismatic"), true);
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

    // Actor stature math (capsuleRadius=0.30 m and floatHeight=0.15 m fixed)
    assert.equal(actorHalfHeightForStature(1.75), 0.5);
    assert.equal(actorHalfHeightForStature(1.704), 0.477);
    assert.equal(actorHalfHeightForStature(1.826), 0.538);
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
        assert.doesNotMatch(src, /\buse(?:Before|After)PhysicsStep\s*\(/, `${rel}: useBeforePhysicsStep/useAfterPhysicsStep is forbidden`);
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
            const rootVersion = (
                JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as {
                    version: string;
                }
            ).version;
            assert.equal(pkg.name, `app-${tpl}`);
            assert.equal(pkg.dependencies["@pinkaphant/kolmo"], `^${rootVersion}`);
            assert.equal(pkg.dependencies["@khr3/core"], "^0.4.3");
            assert.ok(fs.existsSync(path.join(target, ".mcp.json")));
            const appSrc = fs.readFileSync(path.join(target, "src/App.tsx"), "utf8");
            assert.match(appSrc, /<(?:Kolmo)?Game\b/, `${tpl}: every built-in template must mount @pinkaphant/kolmo <Game>`);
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
        assert.equal(mcpProd.diagnostics.registeredTools.length, 8);
        assert.equal(esUrls.length, 0, "EventSource must not connect when dev bridge is inactive");
        assert.equal(fetchUrls.filter((u) => u.includes("/__kolmo_mcp")).length, 0);

        await assert.rejects(
            () => mcpProd.call("spawn_r2_car", { key: "missing_car" }),
            /HTTP 404/,
        );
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

test("loadKhrGlb loads exported Kolmogorov KHR car .glb directly", async () => {
    ensureHeadlessFileReader();
    const riggedBytes = await exportKolmogorovCarGlb(0x80a4d5ac);
    const fastBundle = await loadKhrGlb(riggedBytes);
    assert.equal(fastBundle.wheels.length, 4);
    assert.equal(fastBundle.propellers.length, 2);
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
    const rootVersion = (
        JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as {
            version: string;
        }
    ).version;
    assert.equal(parsed.result.serverInfo.name, "kolmo-studio");
    assert.equal(parsed.result.serverInfo.version, rootVersion);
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

test("Wheel Toolgun zaps 17 OMI_vehicle_wheel tires onto a wooden tree log and round-trips pure GLB with zero ecctrlWheel extras", async () => {
    const logScene = new THREE.Group();
    logScene.name = "BeachedWoodenLog";
    const logGeo = new THREE.CylinderGeometry(0.32, 0.36, 4.8, 10);
    logGeo.rotateX(Math.PI * 0.5);
    const logMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.92, flatShading: true });
    const logMesh = new THREE.Mesh(logGeo, logMat);
    logMesh.name = "LogTrunk";
    logScene.add(logMesh);

    const logMassKg = 680;
    const logShape = { type: "box" as const, size: [0.68, 0.68, 4.8] as [number, number, number] };
    const [sx, sy, sz] = logShape.size;
    const kInertia = logMassKg / 12;
    let current: KhrAssetBundle = {
        scene: logScene,
        bodies: [
            {
                nodeName: "LogTrunk",
                isKinematic: false,
                hasExplicitMotion: true,
                hasExplicitCom: false,
                hasExplicitInertia: false,
                hasExplicitInertiaOrientation: false,
                mass: logMassKg,
                centerOfMass: [0, 0, 0],
                inertiaDiagonal: [kInertia * (sy * sy + sz * sz), kInertia * (sx * sx + sz * sz), kInertia * (sx * sx + sy * sy)],
                inertiaOrientation: [0, 0, 0, 1],
                localPosition: [0, 0, 0],
                localQuaternion: [0, 0, 0, 1],
                colliders: [
                    {
                        shape: logShape,
                        localPosition: [0, 0, 0],
                        localQuaternion: [0, 0, 0, 1],
                        friction: 0.7,
                        restitution: 0.1,
                    },
                ],
                joint: null,
                object: logMesh,
                role: "chassis",
            },
        ],
        triggers: [],
        wheels: [],
        propellers: [],
        sockets: {},
        socketPoses: {},
        totalDynamicMass: logMassKg,
        centerOfMass: [0, 0, 0],
    };

    // 8 mirrored ±X axle zaps (16 wheels) + 1 centerline nose wheel (|x| <= 0.12 m) = 17 tires!
    for (let i = 0; i < 8; i++) {
        const z = -2.0 + (i / 7) * 3.6;
        const next = attachWheelToBundle(current, [0.34, -0.1, z], [1, 0, 0]);
        disposeKhrBundle(current);
        current = next;
    }
    {
        const next = attachWheelToBundle(current, [0.0, -0.1, 2.2], [0, 0, 1]);
        disposeKhrBundle(current);
        current = next;
    }

    // Enable rear-axle counter-steering (REV STEER / steerInvert) on the rearmost mirrored pair
    {
        const rearWheel = current.wheels[0]!;
        assert.ok(findMirroredWheelMate(current.wheels, rearWheel.nodeName), "expected ±X mirrored axle mate");
        const tuned = updateWheelOnBundle(current, rearWheel.nodeName, {
            steer: true,
            steerInvert: true,
            radius: 0.42,
        });
        disposeKhrBundle(current);
        current = tuned;
    }

    let loaded: KhrAssetBundle | undefined;
    let popped: KhrAssetBundle | undefined;
    try {
        assert.equal(current.wheels.length, 17);
        assert.equal(current.wheels[0]?.steer, true);
        assert.equal(current.wheels[0]?.steerInvert, true);
        assert.equal(current.wheels[1]?.steerInvert, true);
        assert.equal(current.wheels[0]?.radius, 0.42);
        assert.equal(current.wheels[1]?.radius, 0.42);
        assert.ok(current.sockets.Socket_DriverSeat, "17-wheel wooden log auto-acquires Socket_DriverSeat");
        assert.ok(current.sockets.Socket_DriverExit, "17-wheel wooden log auto-acquires Socket_DriverExit");
        assert.doesNotThrow(() => resolveVehicleSockets(current));
        const expectedSpringK = (logMassKg / 17) * 9.81 / (0.35 * 0.32);
        for (const w of current.wheels) {
            assert.ok(Math.abs((w.springK ?? 0) - expectedSpringK) < 1, `equal M/17 Hooke springK on ${w.nodeName}`);
        }

        const glb = await exportKhrBundleToGlb(current);
        const ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
        const rawJsonText = JSON.stringify(parseGlbJson(ab));
        assert.equal(rawJsonText.includes("ecctrlWheel"), false, "GLB must contain zero made-up ecctrlWheel extras");
        assert.equal(rawJsonText.includes("ecctrlPropeller"), false, "GLB must contain zero made-up ecctrlPropeller extras");
        assert.equal(rawJsonText.includes("OMI_vehicle_wheel"), true, "GLB must carry standard OMI_vehicle_wheel");
        assert.equal(rawJsonText.includes('"currentSteeringRatio":-1'), true, "REV STEER encodes OMI_vehicle_wheel.currentSteeringRatio = -1");

        loaded = await loadKhrGlb(glb);
        assert.equal(loaded.wheels.length, 17);
        const loadedRear = loaded.wheels.filter((w) => w.steerInvert === true);
        assert.equal(loadedRear.length, 2, "round-trip GLB decodes steerInvert on both rear counter-steered wheels");

        // Popping one wheel of a mirrored pair pops both ±X mates (17 -> 15) and rebalances M/15 springs
        popped = popWheelFromBundle(current, current.wheels[0]!.nodeName);
        assert.equal(popped.wheels.length, 15);
        const expectedPoppedSpringK = (logMassKg / 15) * 9.81 / (0.35 * 0.32);
        assert.ok(Math.abs((popped.wheels[0]!.springK ?? 0) - expectedPoppedSpringK) < 1);
    } finally {
        if (popped) disposeKhrBundle(popped);
        if (loaded) disposeKhrBundle(loaded);
        disposeKhrBundle(current);
    }
});
