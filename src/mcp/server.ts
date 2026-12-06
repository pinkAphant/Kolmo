#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    RESOURCE_MIME_TYPE,
    registerAppResource,
    registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod/v4";
import {
    bakeDriveCurveLuts,
    createInitialPopulation,
    decodeCurveLutByte,
    formatKolmogorovGene,
    parseKolmogorovGene,
    runBoxCarTournament,
} from "../cars/index.js";
import { findR2Car, resolveR2CarUrl } from "../vault/index.js";
import { buildKolmoStudioHtml } from "./studioHtml.js";
import { KOLMO_STUDIO_RESOURCE_URI } from "./types.js";

const DEFAULT_BRIDGE_URL = (process.env.KOLMO_BRIDGE_URL || "http://127.0.0.1:5173/__kolmo_mcp").replace(/\/+$/, "");

interface BridgeResult {
    readonly ok: boolean;
    readonly result?: unknown;
    readonly error?: string;
}

async function callLiveGameBridge(tool: string, args: Record<string, unknown>): Promise<BridgeResult> {
    try {
        const res = await fetch(`${DEFAULT_BRIDGE_URL}/call`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tool, args }),
            signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        return (await res.json()) as BridgeResult;
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

async function readLiveGameState(): Promise<Record<string, unknown> | null> {
    try {
        const res = await fetch(`${DEFAULT_BRIDGE_URL}/state`, {
            signal: AbortSignal.timeout(1500),
        });
        if (!res.ok) return null;
        return (await res.json()) as Record<string, unknown>;
    } catch {
        return null;
    }
}

export function createKolmoMcpServer(): McpServer {
    const server = new McpServer({
        name: "kolmo-studio",
        version: "0.22.0",
    });

    const localState = {
        generation: 0,
        seed: 2027,
        genes: createInitialPopulation(2027, 8),
        tuneByte: 0x00,
    };

    registerAppResource(
        server,
        "Kolmo Studio MCP App",
        KOLMO_STUDIO_RESOURCE_URI,
        {},
        async () => ({
            contents: [
                {
                    uri: KOLMO_STUDIO_RESOURCE_URI,
                    mimeType: RESOURCE_MIME_TYPE,
                    text: buildKolmoStudioHtml(),
                    _meta: {
                        ui: {
                            csp: {
                                connectDomains: [],
                            },
                        },
                    },
                },
            ],
        }),
    );

    const uiMeta = { ui: { resourceUri: KOLMO_STUDIO_RESOURCE_URI, visibility: ["model", "app"] as ("model" | "app")[] } };

    registerAppTool(
        server,
        "open_kolmo_studio",
        {
            title: "Open Kolmo Studio",
            description: "Opens the interactive Kolmo Studio MCP App for 86 R2 cars, BoxCar 3D Evolution, CurveLUT tuning, and C12 snapping.",
            inputSchema: {},
            _meta: uiMeta,
        },
        async () => {
            const state = await readLiveGameState();
            return {
                content: [{ type: "text", text: "Kolmo Studio MCP App ready." }],
                structuredContent: state ?? { connected: false, mode: "offline" },
            };
        },
    );

    const spawnR2Schema = z.object({
        key: z.string().describe("R2 car key or search term (e.g. nissan_skyline_gt_r_v_spec_ii_r34_2002)"),
        tuneByte: z.number().int().min(0).max(255).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        z: z.number().optional(),
    });
    registerAppTool(
        server,
        "spawn_r2_car",
        {
            title: "Spawn R2 Car",
            description: "Spawn one of the 86 tagged Cloudflare R2 cars into the running Kolmo world.",
            inputSchema: spawnR2Schema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof spawnR2Schema>) => {
            const live = await callLiveGameBridge("spawn_r2_car", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Spawned R2 car in live game: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const entry = findR2Car(args.key) ?? findR2Car("lexus_is_300_xe10_nfsmw_2004")!;
            const source = entry.r2Uploaded ? "r2" : "procedural";
            const fallbackReason = entry.r2Uploaded
                ? "Offline stdio preview (start Vite dev server for live browser spawn)"
                : `Pending R2 upload (${entry.r2Key}); calibrated procedural bundle will be used`;
            const payload = {
                offlineFallback: true,
                carKey: entry.key,
                name: entry.name,
                category: entry.category,
                drive: entry.drive,
                hp: entry.hp,
                massKg: entry.massKg,
                r2Url: resolveR2CarUrl(entry),
                r2Uploaded: entry.r2Uploaded,
                source,
                fallbackReason,
                tuneByte: args.tuneByte ?? entry.tuneByte,
            };
            return {
                content: [{ type: "text", text: `Resolved R2 car (${entry.name}) [${source}]: ${fallbackReason}` }],
                structuredContent: payload,
            };
        },
    );

    const spawnGeneSchema = z.object({
        gene: z.union([z.string(), z.number()]).describe("32-bit hex gene string (e.g. 0xBFA4D5AC)"),
        tuneByte: z.number().int().min(0).max(255).optional(),
        armorScale: z.number().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        z: z.number().optional(),
    });
    registerAppTool(
        server,
        "spawn_gene_car",
        {
            title: "Spawn Gene Car",
            description: "Compile and spawn a 32-bit BoxCar 3D Evolution gene car (0xXXXXXXXX) in the running game.",
            inputSchema: spawnGeneSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof spawnGeneSchema>) => {
            const live = await callLiveGameBridge("spawn_gene_car", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Spawned gene car in live game: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const g = parseKolmogorovGene(args.gene) ?? 0xbfa4d5ac;
            const payload = {
                offlineFallback: true,
                gene: g,
                geneHex: formatKolmogorovGene(g),
                tuneByte: args.tuneByte ?? localState.tuneByte,
            };
            return {
                content: [{ type: "text", text: `Compiled gene ${payload.geneHex} (offline fallback).` }],
                structuredContent: payload,
            };
        },
    );

    const tuneCurveSchema = z.object({
        targetId: z.string().optional(),
        tuneByte: z.number().int().min(0).max(255).optional(),
        torqueIdx: z.number().int().min(0).max(3).optional(),
        steerIdx: z.number().int().min(0).max(3).optional(),
        splitIdx: z.number().int().min(0).max(3).optional(),
        gripIdx: z.number().int().min(0).max(3).optional(),
    });
    registerAppTool(
        server,
        "tune_curve_lut",
        {
            title: "Tune CurveLUT",
            description: "Update the 1-byte CurveLUT torque/steer/split/traction byte on the running Kolmo vehicle.",
            inputSchema: tuneCurveSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof tuneCurveSchema>) => {
            const live = await callLiveGameBridge("tune_curve_lut", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Updated CurveLUT: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            if (typeof args.tuneByte === "number") localState.tuneByte = args.tuneByte & 0xff;
            const info = decodeCurveLutByte(localState.tuneByte);
            const luts = bakeDriveCurveLuts(localState.tuneByte);
            const payload = { ...info, torqueSamples: luts.torqueLut.samples, lngSlipSamples: luts.lngSlipLut.samples };
            return {
                content: [{ type: "text", text: `Baked CurveLUT 0x${localState.tuneByte.toString(16).toUpperCase().padStart(2, "0")}.` }],
                structuredContent: payload,
            };
        },
    );

    const evolveSchema = z.object({
        popSize: z.number().int().min(4).max(24).optional(),
        seed: z.number().int().optional(),
        mutationRate: z.number().min(0).max(1).optional(),
        spawnChampion: z.boolean().optional(),
    });
    registerAppTool(
        server,
        "evolve_generation",
        {
            title: "Evolve Generation",
            description: "Run one BoxCar 3D Evolution tournament generation and spawn the champion in the running game.",
            inputSchema: evolveSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof evolveSchema>) => {
            const live = await callLiveGameBridge("evolve_generation", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Evolved generation in live game.` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const popSize = args.popSize ?? localState.genes.length;
            const seed = (args.seed ?? localState.seed) >>> 0;
            if (localState.genes.length !== popSize) {
                localState.genes = createInitialPopulation(seed, popSize);
            }
            const res = runBoxCarTournament(localState.genes, ++localState.generation, seed, {
                tuneByte: localState.tuneByte,
                mutationRate: args.mutationRate ?? 0.1,
            });
            localState.genes = res.nextGenes;
            const payload = {
                generation: res.generation,
                championHex: res.championHex,
                championFitness: res.championFitness,
                entries: res.entries,
            };
            return {
                content: [{ type: "text", text: `Gen ${res.generation} champion ${res.championHex} (${res.championFitness} pts).` }],
                structuredContent: payload,
            };
        },
    );

    const c12Schema = z.object({
        kind: z.enum([
            "FoundationSquare",
            "FoundationTriangle",
            "Street",
            "Wall",
            "Doorway",
            "DoorLeaf",
            "Floor",
            "FloorTriangle",
            "Roof",
            "RoofTriangle",
            "Stairs",
        ]),
        x: z.number().optional(),
        y: z.number().optional(),
        z: z.number().optional(),
        yawStep: z.number().int().min(0).max(11).optional(),
    });
    registerAppTool(
        server,
        "place_c12_module",
        {
            title: "Place C12 Module",
            description: "Snap-place a 3.0 m @khr3/c12 cyclotomic architectural piece into the live game world.",
            inputSchema: c12Schema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof c12Schema>) => {
            const live = await callLiveGameBridge("place_c12_module", args);
            const payload = live.ok && live.result ? (live.result as Record<string, unknown>) : { offlineFallback: true, ...args };
            return {
                content: [{ type: "text", text: `C12 module ${args.kind}: ${JSON.stringify(payload)}` }],
                structuredContent: payload,
            };
        },
    );

    registerAppTool(
        server,
        "export_replay_glb",
        {
            title: "Export Replay GLB",
            description: "Export recorded Koota ECS scene tracks as a Khronos glTF 2.0 .glb animation replay.",
            inputSchema: {},
            _meta: uiMeta,
        },
        async () => {
            const live = await callLiveGameBridge("export_replay_glb", {});
            const payload = live.ok && live.result ? (live.result as Record<string, unknown>) : { offlineFallback: true, byteLength: 0 };
            return {
                content: [{ type: "text", text: `Replay GLB export: ${JSON.stringify(payload)}` }],
                structuredContent: payload,
            };
        },
    );

    registerAppTool(
        server,
        "get_scene_state",
        {
            title: "Get Scene State",
            description: "Read live Koota ECS pilot telemetry, active vehicle, spawned R2/gene cars, and evolution state.",
            inputSchema: {},
            _meta: uiMeta,
        },
        async () => {
            const live = await callLiveGameBridge("get_scene_state", {});
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: JSON.stringify(live.result) }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const state = await readLiveGameState();
            const fallback = state ?? {
                connected: false,
                mode: "offline",
                generation: localState.generation,
                activeTuneByte: localState.tuneByte,
            };
            return {
                content: [{ type: "text", text: JSON.stringify(fallback) }],
                structuredContent: fallback,
            };
        },
    );

    return server;
}

function isExecutedAsMain(): boolean {
    if (typeof process === "undefined" || !Array.isArray(process.argv) || !process.argv[1]) {
        return false;
    }
    try {
        return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() || "");
    }
}

export async function startKolmoMcpServer(): Promise<void> {
    const server = createKolmoMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
}

if (isExecutedAsMain()) {
    startKolmoMcpServer().catch((err) => {
        console.error("kolmo-mcp server error:", err);
        process.exit(1);
    });
}
