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
import { C12LayoutPieceKindSchema, C12LayoutSchema } from "../authoring/index.ts";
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
    readonly offline?: boolean;
    readonly result?: unknown;
    readonly error?: string;
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
    if (!m) return null;
    const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return nums;
}

function isLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
    const octets = parseIpv4Octets(host);
    return octets !== null && octets[0] === 127;
}

function isPrivateOrRestrictedHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
        !host ||
        host === "0.0.0.0" ||
        host === "::" ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        host.endsWith(".home.arpa")
    ) {
        return true;
    }
    const octets = parseIpv4Octets(host);
    if (octets) {
        const [a, b] = octets;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local / cloud metadata
        if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
        if (a === 192 && b === 168) return true; // RFC1918
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // multicast / reserved
        return false;
    }
    // IPv6 literal checks (link-local fe80::/10, ULA fc00::/7, IPv4-mapped ::ffff:, loopback)
    if (host.includes(":")) {
        if (
            host === "::1" ||
            host.startsWith("fe8") ||
            host.startsWith("fe9") ||
            host.startsWith("fea") ||
            host.startsWith("feb") ||
            host.startsWith("fc") ||
            host.startsWith("fd") ||
            host.startsWith("::ffff:") ||
            host.startsWith("0:0:0:0:0:ffff:")
        ) {
            return true;
        }
    }
    // Reject hex/octal/integer-encoded IPv4 obfuscation
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
    return false;
}

export function assertSafeMcpVaultUrl(rawUrl: string | undefined): string | undefined {
    if (rawUrl === undefined) return undefined;
    const trimmed = rawUrl.trim();
    if (!trimmed) return undefined;

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`Invalid vault baseUrl: ${rawUrl}`);
    }
    if (parsed.username || parsed.password) {
        throw new Error("Vault baseUrl must not include URL user-info");
    }

    const allowedOrigins = (process.env.KOLMO_MCP_ALLOWED_VAULT_ORIGINS ?? "")
        .split(",")
        .map((s) => s.trim().replace(/\/+$/, ""))
        .filter(Boolean);
    if (allowedOrigins.includes(parsed.origin)) {
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            throw new Error(`Unsupported vault protocol: ${parsed.protocol}`);
        }
        return trimmed.replace(/\/+$/, "");
    }

    const allowLoopback =
        process.env.KOLMO_MCP_ALLOW_LOOPBACK === "1" || process.env.KOLMO_MCP_ALLOW_LOOPBACK === "true";
    if (isLoopbackHost(parsed.hostname)) {
        if (!allowLoopback) {
            throw new Error(
                `Loopback vault baseUrl "${parsed.origin}" is blocked by default; set KOLMO_MCP_ALLOW_LOOPBACK=1 to enable local vaults`,
            );
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            throw new Error(`Unsupported vault protocol: ${parsed.protocol}`);
        }
        return trimmed.replace(/\/+$/, "");
    }

    if (parsed.protocol !== "https:") {
        throw new Error(`Vault baseUrl must use https: for remote hosts (received ${parsed.protocol})`);
    }
    if (isPrivateOrRestrictedHost(parsed.hostname)) {
        throw new Error(`Vault baseUrl host "${parsed.hostname}" is in a blocked private/link-local range`);
    }
    return trimmed.replace(/\/+$/, "");
}

async function callLiveGameBridge(tool: string, args: Record<string, unknown>): Promise<BridgeResult> {
    let res: Response;
    try {
        res = await fetch(`${DEFAULT_BRIDGE_URL}/call`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tool, args }),
            signal: AbortSignal.timeout(6000),
        });
    } catch (err) {
        return {
            ok: false,
            offline: true,
            error: err instanceof Error ? err.message : String(err),
        };
    }

    let parsed: Record<string, unknown> | null = null;
    try {
        const raw = await res.json();
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            parsed = raw as Record<string, unknown>;
        }
    } catch {
        parsed = null;
    }

    if (!res.ok || parsed?.ok === false) {
        const msg = typeof parsed?.error === "string" && parsed.error ? parsed.error : `HTTP ${res.status}`;
        return { ok: false, offline: false, error: msg };
    }
    return { ok: true, offline: false, result: parsed?.result };
}

function liveErrorResponse(tool: string, error: string | undefined) {
    return {
        isError: true as const,
        content: [{ type: "text" as const, text: `Live tool "${tool}" failed: ${error ?? "unknown error"}` }],
    };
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
    let pkgVersion = "0.26.5";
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
            let safeBase: string | undefined;
            try {
                safeBase = assertSafeMcpVaultUrl(args.baseUrl);
            } catch (err) {
                return {
                    isError: true,
                    content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
                };
            }
            const client = createAssetVault(safeBase);
            const pfx = args.prefix ?? "";
            try {
                const tree = await client.listPrefix(pfx);
                const items = tree.items.filter((it) => /\.glb$/i.test(it.key));
                const payload = { baseUrl: client.baseUrl, prefix: tree.prefix, folders: tree.folders, items };
                return {
                    content: [{ type: "text", text: `Found ${items.length} .glb assets in ${client.baseUrl}/${tree.prefix}` }],
                    structuredContent: payload,
                };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                // Fall back to manifest.json only when /api/tree endpoint is absent (404/405).
                if (/HTTP (?:404|405)\b/.test(msg)) {
                    try {
                        const all = await client.list();
                        const items = all.filter((it) => /\.glb$/i.test(it.key) && (!pfx || it.key.startsWith(pfx)));
                        const payload = { baseUrl: client.baseUrl, prefix: pfx, folders: [], items };
                        return {
                            content: [{ type: "text", text: `Found ${items.length} .glb assets in ${client.baseUrl}` }],
                            structuredContent: payload,
                        };
                    } catch (fallbackErr) {
                        const fMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                        return {
                            isError: true,
                            content: [{ type: "text", text: `Failed to list vault assets: ${fMsg}` }],
                        };
                    }
                }
                return {
                    isError: true,
                    content: [{ type: "text", text: `Failed to list vault assets: ${msg}` }],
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

    async function handleVaultSpawn(
        toolName: "spawn_vault_asset" | "spawn_r2_car",
        args: z.infer<typeof spawnVaultSchema>,
        forcedKind?: "vehicle" | "prop",
    ) {
        let safeBase: string | undefined;
        try {
            safeBase = assertSafeMcpVaultUrl(args.baseUrl);
            if (/^https?:\/\//i.test(args.key.trim())) {
                assertSafeMcpVaultUrl(args.key.trim());
            }
        } catch (err) {
            return {
                isError: true as const,
                content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
            };
        }

        const effectiveArgs = {
            ...args,
            ...(safeBase !== undefined ? { baseUrl: safeBase } : {}),
            ...(forcedKind ? { kind: forcedKind } : {}),
        };
        const live = await callLiveGameBridge("spawn_vault_asset", effectiveArgs);
        if (live.ok && live.result) {
            return {
                content: [{ type: "text" as const, text: `Spawned vault asset in live game: ${JSON.stringify(live.result)}` }],
                structuredContent: live.result as Record<string, unknown>,
            };
        }
        if (!live.offline) {
            return liveErrorResponse(toolName, live.error);
        }

        const client = createAssetVault(safeBase);
        const rawKey = args.key.trim();
        const isDirectHttp = /^https?:\/\//i.test(rawKey);
        const cleanKey = isDirectHttp
            ? rawKey
            : normalizeVaultKey(/\.glb$/i.test(rawKey) ? rawKey : `cars/${rawKey}.glb`);
        const kind = forcedKind ?? args.kind ?? (cleanKey.startsWith("cars/") ? "vehicle" : "prop");
        const payload = {
            offlinePreview: true,
            assetKey: cleanKey,
            url: isDirectHttp ? cleanKey : client.url(cleanKey),
            kind,
        };
        return {
            content: [{ type: "text" as const, text: `Resolved vault asset ${payload.url} (start Vite dev server for live spawn).` }],
            structuredContent: payload,
        };
    }

    registerAppTool(
        server,
        "spawn_vault_asset",
        {
            title: "Spawn R2 Vault Asset",
            description: "Spawn any [1, 1, 1] SI .glb vehicle or prop from a live @khr3/assets R2 vault into the running Kolmo world.",
            inputSchema: spawnVaultSchema,
            _meta: uiMeta,
        },
        (args: z.infer<typeof spawnVaultSchema>) => handleVaultSpawn("spawn_vault_asset", args),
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
        (args: z.infer<typeof spawnVaultSchema>) => handleVaultSpawn("spawn_r2_car", args, "vehicle"),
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
            if (!live.offline) {
                return liveErrorResponse("spawn_gene_car", live.error);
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
        kind: C12LayoutPieceKindSchema,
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
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `C12 module ${args.kind}: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            if (!live.offline) {
                return liveErrorResponse("place_c12_module", live.error);
            }
            const payload = { offlinePreview: true, ...args };
            return {
                content: [{ type: "text", text: `C12 module ${args.kind}: ${JSON.stringify(payload)}` }],
                structuredContent: payload,
            };
        },
    );

    const liveC12Layout = async (tool: string, args: Record<string, unknown>) => {
        const live = await callLiveGameBridge(tool, args);
        if (!live.ok || !live.result) return liveErrorResponse(tool, live.error);
        const layout = C12LayoutSchema.parse(live.result);
        return {
            content: [{ type: "text" as const, text: JSON.stringify(layout) }],
            structuredContent: layout,
        };
    };
    registerAppTool(server, "get_c12_layout", {
        title: "Get C12 Layout",
        description: "Read the versioned C12 layout shared with Kolmo Studio.",
        inputSchema: {},
        _meta: uiMeta,
    }, () => liveC12Layout("get_c12_layout", {}));
    registerAppTool(server, "load_c12_layout", {
        title: "Load C12 Layout",
        description: "Replace the shared C12 layout with a validated kolmo.c12-layout document.",
        inputSchema: { layout: C12LayoutSchema },
        _meta: uiMeta,
    }, (args: { layout: z.infer<typeof C12LayoutSchema> }) => liveC12Layout("load_c12_layout", args));

    const replayRecordingSchema = z.object({
        recording: z.boolean().describe("Enable or disable 30 Hz Koota ECS scene replay capture"),
        clear: z.boolean().optional().describe("Clear any previously recorded replay frames before toggling"),
    });
    registerAppTool(
        server,
        "set_replay_recording",
        {
            title: "Set Replay Recording",
            description: "Start or stop 30 Hz Koota ECS scene replay capture in the live game.",
            inputSchema: replayRecordingSchema,
            _meta: uiMeta,
        },
        async (args: z.infer<typeof replayRecordingSchema>) => {
            const live = await callLiveGameBridge("set_replay_recording", args);
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Replay recording updated: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            if (!live.offline) {
                return liveErrorResponse("set_replay_recording", live.error);
            }
            const payload = { offlinePreview: true, recording: args.recording, durationSec: 0 };
            return {
                content: [{ type: "text", text: `Replay recording (${args.recording ? "on" : "off"}) requires live dev server.` }],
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
            if (live.ok && live.result) {
                return {
                    content: [{ type: "text", text: `Replay GLB export: ${JSON.stringify(live.result)}` }],
                    structuredContent: live.result as Record<string, unknown>,
                };
            }
            if (!live.offline) {
                return liveErrorResponse("export_replay_glb", live.error);
            }
            const payload = { offlinePreview: true, byteLength: 0 };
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
            if (!live.offline) {
                return liveErrorResponse("get_scene_state", live.error);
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
