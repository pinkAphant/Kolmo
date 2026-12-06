import assert from "node:assert/strict";
import { test } from "node:test";
import {
    bakeDriveCurveLuts,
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
import { kolmoWorld } from "../src/ecs/index.js";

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

test("CurveLUT 1-byte nibble round-trip and BoxCar 3D Evolution tournament determinism", () => {
    for (let b = 0; b <= 255; b++) {
        const decoded = decodeCurveLutByte(b);
        assert.equal(encodeCurveLutByte(decoded.torqueNibble, decoded.tractionNibble), b, `nibble byte 0x${b.toString(16)} failed`);
        assert.equal(encodeCurveLutByte(decoded.tune), b, `tune byte 0x${b.toString(16)} failed`);
        assert.equal(packKolmogorovDriveTune(decoded.tune), b, `pack byte 0x${b.toString(16)} failed`);
    }

    const streetLuts = bakeDriveCurveLuts(encodeCurveLutByte({ torqueIdx: 0, steerIdx: 0, splitIdx: 0, gripIdx: 0 }));
    const trackLuts = bakeDriveCurveLuts(encodeCurveLutByte({ torqueIdx: 0, steerIdx: 0, splitIdx: 0, gripIdx: 2 }));
    assert.ok(evaluateCurveLUT(0.08, trackLuts.latSlipLut) > evaluateCurveLUT(0.08, streetLuts.latSlipLut));
    assert.ok(evaluateCurveLUT(0.58, streetLuts.torqueLut) > 0.9);

    const pop = createInitialPopulation(2027, 8);
    const runA = runBoxCarTournament(pop, 1, 2027, { tuneByte: 0x24, mutationRate: 0.1 });
    const runB = runBoxCarTournament(pop, 1, 2027, { tuneByte: 0x24, mutationRate: 0.1 });

    assert.equal(runA.championGene, runB.championGene);
    assert.equal(runA.championFitness, runB.championFitness);
    assert.deepEqual(Array.from(runA.nextGenes), Array.from(runB.nextGenes));
    assert.deepEqual(runA.entries, runB.entries);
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
