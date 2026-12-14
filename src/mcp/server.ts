#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    RESOURCE_MIME_TYPE,
    registerAppResource,
    registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod/v4";
import {
    formatKolmogorovGene,
    parseKolmogorovGene,
} from "../cars/index.ts";
import { createAssetVault, normalizeVaultKey, resolveConfiguredVaultUrl } from "../vault/index.ts";
import { buildKolmoStudioHtml } from "./studioHtml.ts";
import { KOLMO_STUDIO_RESOURCE_URI } from "./types.ts";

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
            signal: AbortSignal.timeout(6000),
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
    const pkgPath = new URL(/* @vite-ignore */ "../../package.json", import.meta.url);
    let pkgVersion = "0.26.4";
    try {
        pkgVersion = (JSON.parse(readFileSync(fileURLToPath(pkgPath), "utf8")) as { version?: string }).version ?? pkgVersion;
    } catch {
        const distPkgPath = new URL(/* @vite-ignore */ "../package.json", import.meta.url);
        try {
            pkgVersion = (JSON.parse(readFileSync(fileURLToPath(distPkgPath), "utf8")) as { version?: string }).version ?? pkgVersion;
        } catch {
            // fallback
        }
    }
    const server = new McpServer({
        name: "kolmo-studio",
        version: pkgVersion,
    });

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
            description: "Opens the interactive Kolmo Studio MCP App for live @khr3/assets R2 vaults, BoxCar 3D Evolution, CurveLUT tuning, and C12 snapping.",
            inputSchema: {},
            _meta: uiMeta,
        },
        async () => {
            const state = await readLiveGameState();
            return {
                content: [{ type: "text", text: "Kolmo Studio MCP App ready." }],
                structuredContent: state ?? {
                    connected: false,
                    mode: "offline",
                    defaultVaultUrl: resolveConfiguredVaultUrl() ?? null,
                },
            };
        },
    );

    const listVaultSchema = z.object({
        baseUrl: z.string().optional(),
        prefix: z.string().optional(),
    });
    registerAppTool(
        server,
        "list_vault_assets",
        {
            title: "List R2 Vault Assets",
            description: "Query live .glb keys from a @khr3/assets Cloudflare R2 vault.",
            inputSchema: listVaultSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof listVaultSchema>) => {
            const client = createAssetVault(args.baseUrl);
            const pfx = args.prefix ?? "";
            try {
                const tree = await client.listPrefix(pfx);
                const items = tree.items.filter((it) => /\.glb$/i.test(it.key));
                const payload = { baseUrl: client.baseUrl, prefix: tree.prefix, folders: tree.folders, items };
                return {
                    content: [{ type: "text", text: `Found ${items.length} .glb assets in ${client.baseUrl}/${tree.prefix}` }],
                    structuredContent: payload,
                };
            } catch {
                const all = await client.list();
                const items = all.filter((it) => /\.glb$/i.test(it.key) && (!pfx || it.key.startsWith(pfx)));
                const payload = { baseUrl: client.baseUrl, prefix: pfx, folders: [], items };
                return {
                    content: [{ type: "text", text: `Found ${items.length} .glb assets in ${client.baseUrl}` }],
                    structuredContent: payload,
                };
            }
        },
    );

    const spawnVaultSchema = z.object({
        key: z.string().describe("Vault .glb key (e.g. cars/coupe.glb) or direct .glb URL"),
        kind: z.enum(["vehicle", "prop"]).optional(),
        baseUrl: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        z: z.number().optional(),
    });
    registerAppTool(
        server,
        "spawn_vault_asset",
        {
            title: "Spawn R2 Vault Asset",
            description: "Spawn any [1, 1, 1] SI .glb vehicle or prop from a live @khr3/assets R2 vault into the running Kolmo world.",
            inputSchema: spawnVaultSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof spawnVaultSchema>) => {
            const live = await callLiveGameBridge("spawn_vault_asset", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Spawned vault asset in live game: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const client = createAssetVault(args.baseUrl);
            const cleanKey = /^https?:\/\//i.test(args.key)
                ? args.key
                : normalizeVaultKey(/\.glb$/i.test(args.key) ? args.key : `cars/${args.key}.glb`);
            const payload = {
                offlinePreview: true,
                assetKey: cleanKey,
                url: /^https?:\/\//i.test(cleanKey) ? cleanKey : client.url(cleanKey),
                kind: args.kind ?? (cleanKey.startsWith("cars/") ? "vehicle" : "prop"),
            };
            return {
                content: [{ type: "text", text: `Resolved vault asset ${payload.url} (start Vite dev server for live spawn).` }],
                structuredContent: payload,
            };
        },
    );

    registerAppTool(
        server,
        "spawn_r2_car",
        {
            title: "Spawn R2 Car",
            description: "Alias of spawn_vault_asset for vehicle .glb keys in a live R2 vault.",
            inputSchema: spawnVaultSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof spawnVaultSchema>) => {
            const nextArgs = { ...args, kind: "vehicle" as const };
            const live = await callLiveGameBridge("spawn_vault_asset", nextArgs);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Spawned R2 vehicle in live game: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            const client = createAssetVault(args.baseUrl);
            const cleanKey = /^https?:\/\//i.test(args.key)
                ? args.key
                : normalizeVaultKey(/\.glb$/i.test(args.key) ? args.key : `cars/${args.key}.glb`);
            const payload = {
                offlinePreview: true,
                assetKey: cleanKey,
                url: /^https?:\/\//i.test(cleanKey) ? cleanKey : client.url(cleanKey),
                kind: "vehicle",
            };
            return {
                content: [{ type: "text", text: `Resolved R2 vehicle ${payload.url} (start Vite dev server for live spawn).` }],
                structuredContent: payload,
            };
        },
    );

    const spawnGeneSchema = z.object({
        gene: z.union([z.string(), z.number()]).describe("32-bit hex gene string (e.g. 0xBFA4D5AC)"),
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
            description: "Compile and spawn a 32-bit Kolmogorov gene car (0xXXXXXXXX) in the running game.",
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
                offlinePreview: true,
                gene: g,
                geneHex: formatKolmogorovGene(g),
            };
            return {
                content: [{ type: "text", text: `Compiled gene ${payload.geneHex}.` }],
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
            const payload = live.ok && live.result ? (live.result as Record<string, unknown>) : { offlinePreview: true, ...args };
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
            const payload = live.ok && live.result ? (live.result as Record<string, unknown>) : { offlinePreview: true, byteLength: 0 };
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
            description: "Read live Koota ECS pilot telemetry, active vehicle, spawned vault/gene assets, and evolution state.",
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
