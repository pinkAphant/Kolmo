import { useEffect } from "react";
import { create } from "zustand";
import { useWorld } from "koota/react";
import { getStore, unpackEntity, type World } from "koota";
import { disposeKhrBundle } from "../cad/khr/index.ts";
import { type KolmoAssetBundle } from "../cad/bundle.ts";
import {
    ActorTrait,
    TransformTrait,
    WorldSessionTrait,
    kolmoWorld,
    readPilotTelemetry,
} from "../ecs/index.ts";
import {
    formatKolmogorovGene,
    parseKolmogorovGene,
} from "../cars/index.ts";
import { createAssetVault, loadVaultGlbBundle, normalizeVaultKey } from "../vault/index.ts";
import { C12LayoutModuleSchema, C12LayoutPieceKindSchema, C12LayoutSchema, type C12Layout } from "../authoring/index.ts";
import { KolmoSceneReplay } from "../replay/index.ts";
import type {
    InstallKolmoWebMcpOptions,
    KolmoMcpToolDefinition,
    KolmoSceneStateSnapshot,
    KolmoWebMcpDiagnostics,
    McpPlacedC12Module,
    McpSpawnedGeneCar,
    McpSpawnedVaultAsset,
} from "./types.ts";

export interface KolmoMcpRuntimeStoreState {
    readonly spawnedVaultAssets: readonly McpSpawnedVaultAsset[];
    readonly spawnedGeneCars: readonly McpSpawnedGeneCar[];
    readonly placedC12Modules: readonly McpPlacedC12Module[];
    readonly replay: KolmoSceneReplay;
    readonly replayRecording: boolean;
    readonly setReplayRecording: (recording: boolean) => void;
    readonly spawnVaultAsset: (args: Record<string, unknown>, world: World) => McpSpawnedVaultAsset;
    readonly removeVaultAsset: (instanceId: string) => void;
    readonly removeGeneCar: (instanceId: string) => void;
    readonly removeC12Module: (instanceId: string) => void;
    readonly updateC12Module: (module: McpPlacedC12Module) => void;
    readonly getC12Layout: () => C12Layout;
    readonly loadC12Layout: (input: unknown) => C12Layout;
    readonly clearSpawned: () => void;
    spawnGeneCar: (args: Record<string, unknown>, world: World) => McpSpawnedGeneCar;
    placeC12Module: (args: Record<string, unknown>) => McpPlacedC12Module;
    exportReplayGlb: () => Promise<{ byteLength: number; durationSec: number; tracks: readonly string[] }>;
}

const MAX_PRELOADED_VAULT_BUNDLES = 32;
let serial = 0;
const preloadedVaultBundles = new Map<string, KolmoAssetBundle>();

function storePreloadedVaultBundle(instanceId: string, bundle: KolmoAssetBundle): void {
    const existing = preloadedVaultBundles.get(instanceId);
    if (existing && existing !== bundle) {
        disposeKhrBundle(existing, { disposeTemplate: true });
        preloadedVaultBundles.delete(instanceId);
    }
    while (preloadedVaultBundles.size >= MAX_PRELOADED_VAULT_BUNDLES) {
        const oldestKey = preloadedVaultBundles.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = preloadedVaultBundles.get(oldestKey);
        preloadedVaultBundles.delete(oldestKey);
        if (oldest) disposeKhrBundle(oldest, { disposeTemplate: true });
    }
    preloadedVaultBundles.set(instanceId, bundle);
}

function disposePreloadedVaultBundle(instanceId: string): void {
    const existing = preloadedVaultBundles.get(instanceId);
    if (existing) {
        preloadedVaultBundles.delete(instanceId);
        disposeKhrBundle(existing, { disposeTemplate: true });
    }
}

export function takePreloadedVaultBundle(instanceId: string): KolmoAssetBundle | undefined {
    const bundle = preloadedVaultBundles.get(instanceId);
    if (bundle) preloadedVaultBundles.delete(instanceId);
    return bundle;
}

function readFiniteNumber(value: unknown, fallback: number, name: string): number {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Invalid numeric argument "${name}": expected a finite number`);
    }
    return value;
}

function actorAheadPose(world: World): [number, number, number] {
    const actor = world.queryFirst(ActorTrait);
    if (actor && actor.isAlive() && actor.has(TransformTrait)) {
        const xf = getStore(world, TransformTrait);
        const { entityId } = unpackEntity(actor);
        const x = xf.x[entityId] ?? 0;
        const y = xf.y[entityId] ?? 1.2;
        const z = xf.z[entityId] ?? 0;
        return [
            Math.round((x + 3.5) * 100) / 100,
            Math.round(Math.max(0.2, y - 0.5) * 100) / 100,
            Math.round((z + 4.5) * 100) / 100,
        ];
    }
    return [3.5, 0.8, 4.5];
}

export const useKolmoMcpStore = create<KolmoMcpRuntimeStoreState>((set, get) => ({
    spawnedVaultAssets: [],
    spawnedGeneCars: [],
    placedC12Modules: [],
    replay: new KolmoSceneReplay(),
    replayRecording: false,
    setReplayRecording: (recording) => set({ replayRecording: Boolean(recording) }),

    spawnVaultAsset: (args, world) => {
        const rawKey = String(args.key ?? args.assetKey ?? args.url ?? "").trim();
        if (!rawKey) {
            throw new Error("spawn_vault_asset requires a non-empty `key` or `url`");
        }
        if (rawKey.startsWith("//")) {
            throw new Error(`Invalid vault asset key/url: ${rawKey}`);
        }
        if (rawKey.startsWith("/") && (/[\x00-\x1f\x7f\\?#]/.test(rawKey) || rawKey.split("/").some((s) => s === ".."))) {
            throw new Error(`Invalid relative vault asset path: ${rawKey}`);
        }
        const isDirectUrl = /^https?:\/\//i.test(rawKey) || rawKey.startsWith("/");
        const assetKey = isDirectUrl
            ? rawKey
            : normalizeVaultKey(/\.glb$/i.test(rawKey) ? rawKey : `cars/${rawKey}.glb`);
        const kind: "vehicle" | "prop" =
            args.kind === "prop" ? "prop" : args.kind === "vehicle" || assetKey.startsWith("cars/") ? "vehicle" : "prop";
        const baseUrl = typeof args.baseUrl === "string" && args.baseUrl.trim() ? args.baseUrl.trim() : undefined;
        const fallbackPos = actorAheadPose(world);
        const position: [number, number, number] = [
            readFiniteNumber(args.x, fallbackPos[0], "x"),
            readFiniteNumber(args.y, fallbackPos[1], "y"),
            readFiniteNumber(args.z, fallbackPos[2], "z"),
        ];
        const label = assetKey.split("/").pop()?.replace(/\.glb$/i, "") || assetKey;
        const explicitInstanceId =
            typeof args.instanceId === "string" && args.instanceId.trim() ? args.instanceId.trim() : undefined;
        if (explicitInstanceId && get().spawnedVaultAssets.some((it) => it.instanceId === explicitInstanceId)) {
            throw new Error(`Duplicate vault asset instanceId "${explicitInstanceId}"`);
        }
        const item: McpSpawnedVaultAsset = {
            instanceId: explicitInstanceId ?? `mcp_vault_${++serial}`,
            assetKey,
            name: label,
            kind,
            position,
            ...(baseUrl ? { baseUrl } : {}),
        };
        set((s) => ({ spawnedVaultAssets: [...s.spawnedVaultAssets, item] }));
        return item;
    },

    removeVaultAsset: (instanceId) => {
        disposePreloadedVaultBundle(instanceId);
        set((s) => ({ spawnedVaultAssets: s.spawnedVaultAssets.filter((it) => it.instanceId !== instanceId) }));
    },

    removeGeneCar: (instanceId) => {
        set((s) => ({ spawnedGeneCars: s.spawnedGeneCars.filter((it) => it.instanceId !== instanceId) }));
    },

    removeC12Module: (instanceId) => {
        set((s) => ({ placedC12Modules: s.placedC12Modules.filter((it) => it.instanceId !== instanceId) }));
    },

    updateC12Module: (module) => {
        const updated = C12LayoutModuleSchema.parse(module);
        const modules = get().placedC12Modules;
        if (!modules.some((it) => it.instanceId === updated.instanceId)) {
            throw new Error(`No C12 module with ID ${updated.instanceId}`);
        }
        set({ placedC12Modules: modules.map((it) => it.instanceId === updated.instanceId ? updated : it) });
    },

    getC12Layout: () => C12LayoutSchema.parse({ schema: "kolmo.c12-layout", schemaVersion: 1, modules: get().placedC12Modules }),

    loadC12Layout: (input) => {
        const layout = C12LayoutSchema.parse(input);
        set({ placedC12Modules: layout.modules });
        return get().getC12Layout();
    },

    clearSpawned: () => {
        for (const bundle of preloadedVaultBundles.values()) {
            disposeKhrBundle(bundle, { disposeTemplate: true });
        }
        preloadedVaultBundles.clear();
        set({ spawnedVaultAssets: [], spawnedGeneCars: [], placedC12Modules: [] });
    },

    spawnGeneCar: (args, world) => {
        const parsed = parseKolmogorovGene((args.gene as string | number | undefined) ?? "0xBFA4D5AC") ?? 0xbfa4d5ac;
        const gene = parsed >>> 0;
        const fallbackPos = actorAheadPose(world);
        const position: [number, number, number] = [
            readFiniteNumber(args.x, fallbackPos[0], "x"),
            readFiniteNumber(args.y, fallbackPos[1], "y"),
            readFiniteNumber(args.z, fallbackPos[2], "z"),
        ];
        const armorScale = readFiniteNumber(args.armorScale, 0.85, "armorScale");
        const item: McpSpawnedGeneCar = {
            instanceId: `mcp_gene_${++serial}`,
            gene,
            geneHex: formatKolmogorovGene(gene),
            armorScale,
            position,
        };
        set((s) => ({ spawnedGeneCars: [...s.spawnedGeneCars, item] }));
        return item;
    },

    placeC12Module: (args) => {
        const kind = C12LayoutPieceKindSchema.safeParse(args.kind ?? "FoundationSquare");
        if (!kind.success) {
            throw new Error(
                `Invalid C12 piece kind "${String(args.kind)}"; expected one of ${C12LayoutPieceKindSchema.options.join(", ")}`,
            );
        }
        const x = readFiniteNumber(args.x, 0, "x");
        const y = readFiniteNumber(args.y, 0, "y");
        const z = readFiniteNumber(args.z, 6, "z");
        const rawYaw = readFiniteNumber(args.yawStep, 0, "yawStep");
        const modules = get().placedC12Modules;
        let instanceId: string;
        do {
            instanceId = `mcp_c12_${++serial}`;
        } while (modules.some((it) => it.instanceId === instanceId));
        const item: McpPlacedC12Module = {
            instanceId,
            kind: kind.data,
            position: [x, y, z],
            yawStep: ((Math.trunc(rawYaw) % 12) + 12) % 12,
        };
        set({ placedC12Modules: [...modules, item] });
        return item;
    },

    exportReplayGlb: async () => {
        const replay = get().replay;
        const bytes = await replay.exportGlb(undefined, "KolmoReplay");
        return {
            byteLength: bytes.byteLength,
            durationSec: replay.durationSec,
            tracks: replay.trackNames,
        };
    },
}));

export function snapshotKolmoSceneState(world: World = kolmoWorld): KolmoSceneStateSnapshot {
    const store = useKolmoMcpStore.getState();
    const session = world.get(WorldSessionTrait);
    const tel = readPilotTelemetry(world);
    const actor = world.queryFirst(ActorTrait);
    let actorPosition: [number, number, number] = [0, 0, 0];
    if (actor && actor.isAlive() && actor.has(TransformTrait)) {
        const xf = getStore(world, TransformTrait);
        const { entityId } = unpackEntity(actor);
        actorPosition = [
            Math.round((xf.x[entityId] ?? 0) * 100) / 100,
            Math.round((xf.y[entityId] ?? 0) * 100) / 100,
            Math.round((xf.z[entityId] ?? 0) * 100) / 100,
        ];
    }

    return {
        mode: session?.mode ?? tel.mode,
        perspective: session?.perspective ?? "fps",
        pilotedVehicleId: session?.pilotedVehicleId ?? "",
        pilotedVehicleLabel: session?.pilotedVehicleLabel ?? tel.vehicleLabel,
        nearVehicleLabel: session?.nearVehicleLabel ?? "",
        actorPosition,
        speedKmh: Math.round(tel.speedKmh * 10) / 10,
        rpm: Math.round(tel.rpm),
        gear: tel.gear,
        spawnedVaultAssets: store.spawnedVaultAssets,
        spawnedGeneCars: store.spawnedGeneCars,
        placedC12Modules: store.placedC12Modules,
        replayDurationSec: store.replay.durationSec,
        replayTracks: store.replay.trackNames.length,
    };
}

export function createKolmoWebMcpTools(world: World = kolmoWorld): KolmoMcpToolDefinition[] {
    const executeVaultSpawn = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const loaded = await loadVaultGlbBundle(String(args.key ?? args.assetKey ?? args.url ?? ""), {
            baseUrl: typeof args.baseUrl === "string" ? args.baseUrl : undefined,
            kind: args.kind === "prop" ? "prop" : args.kind === "vehicle" ? "vehicle" : "auto",
        });
        const instanceId = `mcp_vault_${++serial}`;
        storePreloadedVaultBundle(instanceId, loaded.bundle);
        try {
            const spawned = useKolmoMcpStore
                .getState()
                .spawnVaultAsset({ ...args, key: loaded.key, instanceId }, world);
            return {
                ...spawned,
                url: loaded.url,
            };
        } catch (err) {
            disposePreloadedVaultBundle(instanceId);
            throw err;
        }
    };

    return [
        {
            name: "list_vault_assets",
            description: "Query live .glb assets from a Cloudflare R2 vault.",
            inputSchema: {
                type: "object",
                properties: {
                    baseUrl: { type: "string", description: "Optional R2 worker base URL" },
                    prefix: { type: "string", description: "Optional folder prefix (e.g. cars/)" },
                },
            },
            execute: async (args) => {
                const client = createAssetVault(typeof args.baseUrl === "string" ? args.baseUrl : undefined);
                const prefix = typeof args.prefix === "string" ? args.prefix : "";
                try {
                    const tree = await client.listPrefix(prefix);
                    return {
                        baseUrl: client.baseUrl,
                        prefix: tree.prefix,
                        folders: tree.folders,
                        items: tree.items.filter((it) => /\.glb$/i.test(it.key)),
                    };
                } catch {
                    const items = await client.list();
                    return {
                        baseUrl: client.baseUrl,
                        prefix,
                        folders: [],
                        items: items.filter((it) => /\.glb$/i.test(it.key) && (!prefix || it.key.startsWith(prefix))),
                    };
                }
            },
        },
        {
            name: "spawn_vault_asset",
            description: "Fetch and spawn any [1, 1, 1] SI .glb vehicle or prop from an R2 vault or URL into the live Kolmo world.",
            inputSchema: {
                type: "object",
                properties: {
                    key: { type: "string", description: "Vault key (e.g. cars/coupe.glb) or direct .glb URL" },
                    kind: { type: "string", enum: ["vehicle", "prop"] },
                    baseUrl: { type: "string" },
                    x: { type: "number" },
                    y: { type: "number" },
                    z: { type: "number" },
                },
                required: ["key"],
            },
            execute: executeVaultSpawn,
        },
        {
            name: "spawn_r2_car",
            description: "Alias of spawn_vault_asset for vehicle keys in a live R2 vault.",
            inputSchema: {
                type: "object",
                properties: {
                    key: { type: "string" },
                    baseUrl: { type: "string" },
                    x: { type: "number" },
                    y: { type: "number" },
                    z: { type: "number" },
                },
                required: ["key"],
            },
            execute: (args) => executeVaultSpawn({ ...args, kind: "vehicle" }),
        },
        {
            name: "spawn_gene_car",
            description: "Compile and spawn a 32-bit Kolmogorov car gene (e.g. 0xBFA4D5AC) synchronously.",
            inputSchema: {
                type: "object",
                properties: {
                    gene: { type: "string", description: "32-bit hex gene string or integer" },
                    armorScale: { type: "number" },
                    x: { type: "number" },
                    y: { type: "number" },
                    z: { type: "number" },
                },
                required: ["gene"],
            },
            execute: (args) => useKolmoMcpStore.getState().spawnGeneCar(args, world),
        },
        {
            name: "place_c12_module",
            description: "Snap-place a 3.0 m @khr3/c12 cyclotomic architectural module with Rapier colliders.",
            inputSchema: {
                type: "object",
                properties: {
                    kind: { type: "string" },
                    x: { type: "number" },
                    y: { type: "number" },
                    z: { type: "number" },
                    yawStep: { type: "number" },
                },
                required: ["kind"],
            },
            execute: (args) => useKolmoMcpStore.getState().placeC12Module(args),
        },
        {
            name: "get_c12_layout",
            description: "Read the versioned C12 layout shared with Kolmo Studio, including module IDs and poses.",
            inputSchema: { type: "object", properties: {} },
            execute: () => useKolmoMcpStore.getState().getC12Layout(),
        },
        {
            name: "load_c12_layout",
            description: "Replace the shared C12 layout with a validated kolmo.c12-layout document.",
            inputSchema: {
                type: "object",
                properties: { layout: { type: "object" } },
                required: ["layout"],
            },
            execute: (args) => useKolmoMcpStore.getState().loadC12Layout(args.layout),
        },
        {
            name: "set_replay_recording",
            description: "Start or stop 30 Hz Koota ECS scene replay capture (idle by default so gameplay runs with zero capture overhead).",
            inputSchema: {
                type: "object",
                properties: {
                    recording: { type: "boolean" },
                    clear: { type: "boolean" },
                },
                required: ["recording"],
            },
            execute: (args) => {
                const st = useKolmoMcpStore.getState();
                if (args.clear) st.replay.clear();
                st.setReplayRecording(Boolean(args.recording));
                return { recording: useKolmoMcpStore.getState().replayRecording, durationSec: st.replay.durationSec };
            },
        },
        {
            name: "export_replay_glb",
            description: "Serialize the recorded Koota ECS world replay tracks to a glTF 2.0 .glb binary.",
            inputSchema: { type: "object", properties: {} },
            execute: () => useKolmoMcpStore.getState().exportReplayGlb(),
        },
        {
            name: "get_scene_state",
            description: "Inspect live Koota ECS pilot telemetry, spawned vault/gene assets, C12 modules, and evolution state.",
            inputSchema: { type: "object", properties: {} },
            execute: () => snapshotKolmoSceneState(world),
        },
    ];
}

interface ModelContextLike {
    registerTool?: (tool: KolmoMcpToolDefinition, options?: { signal: AbortSignal }) => void;
    unregisterTool?: (name: string) => void;
}

declare global {
    interface Window {
        kolmoMcp?: {
            readonly tools: readonly KolmoMcpToolDefinition[];
            readonly diagnostics: KolmoWebMcpDiagnostics;
            readonly getState: () => KolmoSceneStateSnapshot;
            readonly call: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
    }
}

export function installKolmoWebMcp(
    world: World = kolmoWorld,
    bridgeOrOptions: string | InstallKolmoWebMcpOptions = "/__kolmo_mcp",
): () => void {
    if (typeof window === "undefined") return () => {};
    const opts: InstallKolmoWebMcpOptions =
        typeof bridgeOrOptions === "string" ? { bridgeBasePath: bridgeOrOptions } : bridgeOrOptions;
    const bridgeBasePath = opts.bridgeBasePath ?? "/__kolmo_mcp";
    const isViteDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
    const devBridgeActive = opts.enableDevBridge ?? isViteDev;

    const tools = createKolmoWebMcpTools(world);
    const toolMap = new Map(tools.map((t) => [t.name, t]));

    const nav = typeof navigator !== "undefined" ? navigator : (window as unknown as { navigator?: Navigator }).navigator;
    const doc = typeof document !== "undefined" ? document : (window as unknown as { document?: Document }).document;
    const ctx =
        ((nav as unknown as { modelContext?: ModelContextLike } | undefined)?.modelContext ??
            (doc as unknown as { modelContext?: ModelContextLike } | undefined)?.modelContext) ||
        null;

    const webMcpHostAvailable = typeof ctx?.registerTool === "function";
    const isSecureContext = Boolean(window.isSecureContext);
    const registeredTools: string[] = [];
    const registration = new AbortController();

    if (webMcpHostAvailable) {
        for (const tool of tools) {
            try {
                ctx!.registerTool!(tool, { signal: registration.signal });
                registeredTools.push(tool.name);
            } catch {
                // Ignore duplicate tool registrations across HMR reloads.
            }
        }
    }

    const diagnostics: KolmoWebMcpDiagnostics = Object.freeze({
        isSecureContext,
        webMcpHostAvailable,
        registeredTools: Object.freeze(registeredTools),
        devBridgeActive,
    });

    const executeByName = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
        const t = toolMap.get(name);
        if (!t) throw new Error(`Unknown Kolmo MCP tool "${name}"`);
        return await t.execute(args);
    };

    const kolmoMcpApi = {
        tools,
        diagnostics,
        getState: () => snapshotKolmoSceneState(world),
        call: executeByName,
    };
    window.kolmoMcp = kolmoMcpApi;

    const cleanBase = bridgeBasePath.replace(/\/+$/, "");
    let stopped = false;

    const pushSceneSnapshot = (): void => {
        if (!devBridgeActive || stopped) return;
        fetch(`${cleanBase}/state`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(snapshotKolmoSceneState(world)),
        }).catch(() => undefined);
    };

    const handleBridgeCommand = async (cmd: { id?: string; tool?: string; args?: Record<string, unknown> }): Promise<void> => {
        if (!cmd?.id || !cmd?.tool) return;
        try {
            const result = await executeByName(cmd.tool, cmd.args ?? {});
            pushSceneSnapshot();
            await fetch(`${cleanBase}/result`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: cmd.id, result }),
            }).catch(() => undefined);
        } catch (err) {
            await fetch(`${cleanBase}/result`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: cmd.id, error: err instanceof Error ? err.message : String(err) }),
            }).catch(() => undefined);
        }
    };

    let es: EventSource | null = null;

    if (devBridgeActive) {
        pushSceneSnapshot();
        if (typeof EventSource !== "undefined") {
            try {
                es = new EventSource(`${cleanBase}/events`);
                es.onmessage = (ev) => {
                    if (stopped) return;
                    try {
                        const msg = JSON.parse(ev.data) as {
                            type?: string;
                            command?: { id?: string; tool?: string; args?: Record<string, unknown> };
                        };
                        if (msg.type === "command" && msg.command) {
                            void handleBridgeCommand(msg.command);
                        } else if (msg.type === "hello" || msg.type === "sync") {
                            pushSceneSnapshot();
                        }
                    } catch {
                        // Ignore malformed SSE keepalives.
                    }
                };
            } catch {
                es = null;
            }
        }
    }

    return () => {
        stopped = true;
        es?.close();
        if (window.kolmoMcp === kolmoMcpApi) {
            delete window.kolmoMcp;
        }
        registration.abort();
        for (const name of registeredTools) {
            try {
                ctx?.unregisterTool?.(name);
            } catch {
                // Ignore if host lacks unregisterTool.
            }
        }
    };
}

export function KolmoWebMcpRegistrar({
    bridgeBasePath = "/__kolmo_mcp",
    enableDevBridge,
}: InstallKolmoWebMcpOptions = {}): null {
    const world = useWorld();
    useEffect(
        () => installKolmoWebMcp(world, { bridgeBasePath, enableDevBridge }),
        [world, bridgeBasePath, enableDevBridge],
    );
    return null;
}
