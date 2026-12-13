import { useEffect } from "react";
import { create } from "zustand";
import { useWorld } from "koota/react";
import { getStore, unpackEntity, type World } from "koota";
import type { KhrAssetBundle } from "@khr3/core";
import {
    ActorTrait,
    TransformTrait,
    WorldSessionTrait,
    kolmoWorld,
    readPilotTelemetry,
} from "../ecs/index.ts";
import {
    bakeDriveCurveLuts,
    createInitialPopulation,
    decodeCurveLutByte,
    formatKolmogorovGene,
    parseKolmogorovGene,
    runBoxCarTournament,
} from "../cars/index.ts";
import { createAssetVault, loadVaultGlbBundle, normalizeVaultKey } from "../vault/index.ts";
import type { KolmoC12PieceKind } from "../world.ts";
import { KolmoSceneReplay } from "../replay/index.ts";
import type {
    InstallKolmoWebMcpOptions,
    KolmoMcpToolDefinition,
    KolmoSceneStateSnapshot,
    KolmoWebMcpDiagnostics,
    McpCurveTuneState,
    McpEvolutionState,
    McpPlacedC12Module,
    McpSpawnedGeneCar,
    McpSpawnedVaultAsset,
} from "./types.ts";

export interface KolmoMcpRuntimeStoreState {
    readonly spawnedVaultAssets: readonly McpSpawnedVaultAsset[];
    readonly spawnedGeneCars: readonly McpSpawnedGeneCar[];
    readonly placedC12Modules: readonly McpPlacedC12Module[];
    readonly curveTune: McpCurveTuneState;
    readonly evolution: McpEvolutionState;
    readonly replay: KolmoSceneReplay;
    readonly replayRecording: boolean;
    readonly setReplayRecording: (recording: boolean) => void;
    readonly spawnVaultAsset: (args: Record<string, unknown>, world: World) => McpSpawnedVaultAsset;
    spawnGeneCar: (args: Record<string, unknown>, world: World) => McpSpawnedGeneCar;
    tuneCurveLut: (args: Record<string, unknown>) => McpCurveTuneState;
    evolveGeneration: (args: Record<string, unknown>, world: World) => Record<string, unknown>;
    placeC12Module: (args: Record<string, unknown>) => McpPlacedC12Module;
    exportReplayGlb: () => Promise<{ byteLength: number; durationSec: number; tracks: readonly string[] }>;
}

let serial = 0;
const preloadedVaultBundles = new Map<string, KhrAssetBundle>();

export function takePreloadedVaultBundle(instanceId: string): KhrAssetBundle | undefined {
    const bundle = preloadedVaultBundles.get(instanceId);
    if (bundle) preloadedVaultBundles.delete(instanceId);
    return bundle;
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
    curveTune: { targetId: "all", tuneByte: 0x00, version: 0 },
    evolution: {
        generation: 0,
        seed: 2027,
        genes: Array.from(createInitialPopulation(2027, 8)),
        championHex: formatKolmogorovGene(createInitialPopulation(2027, 8)[0]!),
        championFitness: 0,
    },
    replay: new KolmoSceneReplay(),
    replayRecording: false,
    setReplayRecording: (recording) => set({ replayRecording: Boolean(recording) }),

    spawnVaultAsset: (args, world) => {
        const rawKey = String(args.key ?? args.assetKey ?? args.url ?? "").trim();
        if (!rawKey) {
            throw new Error("spawn_vault_asset requires a non-empty `key` or `url`");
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
            typeof args.x === "number" ? args.x : fallbackPos[0],
            typeof args.y === "number" ? args.y : fallbackPos[1],
            typeof args.z === "number" ? args.z : fallbackPos[2],
        ];
        const label = assetKey.split("/").pop()?.replace(/\.glb$/i, "") || assetKey;
        const item: McpSpawnedVaultAsset = {
            instanceId: `mcp_vault_${++serial}`,
            assetKey,
            name: label,
            kind,
            position,
            ...(baseUrl ? { baseUrl } : {}),
        };
        set((s) => ({ spawnedVaultAssets: [...s.spawnedVaultAssets, item] }));
        return item;
    },

    spawnGeneCar: (args, world) => {
        const parsed = parseKolmogorovGene((args.gene as string | number | undefined) ?? "0xBFA4D5AC") ?? 0xbfa4d5ac;
        const gene = parsed >>> 0;
        const fallbackPos = actorAheadPose(world);
        const position: [number, number, number] = [
            typeof args.x === "number" ? args.x : fallbackPos[0],
            typeof args.y === "number" ? args.y : fallbackPos[1],
            typeof args.z === "number" ? args.z : fallbackPos[2],
        ];
        const tuneByte =
            typeof args.tuneByte === "number"
                ? args.tuneByte & 0xff
                : (((gene >>> 3) ^ (gene >>> 11) ^ (gene >>> 21)) & 0xff);
        const armorScale = typeof args.armorScale === "number" ? args.armorScale : 0.85;
        const item: McpSpawnedGeneCar = {
            instanceId: `mcp_gene_${++serial}`,
            gene,
            geneHex: formatKolmogorovGene(gene),
            tuneByte,
            armorScale,
            position,
        };
        set((s) => ({ spawnedGeneCars: [...s.spawnedGeneCars, item] }));
        return item;
    },

    tuneCurveLut: (args) => {
        const targetId = String(args.targetId ?? "all");
        let byte = typeof args.tuneByte === "number" ? args.tuneByte & 0xff : get().curveTune.tuneByte;
        if (
            typeof args.torqueIdx === "number" ||
            typeof args.steerIdx === "number" ||
            typeof args.splitIdx === "number" ||
            typeof args.gripIdx === "number"
        ) {
            const cur = decodeCurveLutByte(byte).tune;
            byte =
                (((typeof args.torqueIdx === "number" ? args.torqueIdx : cur.torqueIdx) & 3) |
                    (((typeof args.steerIdx === "number" ? args.steerIdx : cur.steerIdx) & 3) << 2) |
                    (((typeof args.splitIdx === "number" ? args.splitIdx : cur.splitIdx) & 3) << 4) |
                    (((typeof args.gripIdx === "number" ? args.gripIdx : cur.gripIdx) & 3) << 6)) &
                0xff;
        }
        const next: McpCurveTuneState = {
            targetId,
            tuneByte: byte,
            version: get().curveTune.version + 1,
        };
        set({ curveTune: next });
        return next;
    },

    evolveGeneration: (args, world) => {
        const cur = get().evolution;
        const popSize =
            typeof args.popSize === "number" ? Math.max(4, Math.min(24, Math.trunc(args.popSize))) : cur.genes.length || 8;
        const seed = typeof args.seed === "number" ? args.seed >>> 0 : cur.seed;
        const currentGenes =
            cur.genes.length === popSize ? Uint32Array.from(cur.genes) : createInitialPopulation(seed, popSize);

        const res = runBoxCarTournament(currentGenes, cur.generation + 1, seed, {
            tuneByte: get().curveTune.tuneByte,
            mutationRate: typeof args.mutationRate === "number" ? args.mutationRate : 0.1,
        });

        set({
            evolution: {
                generation: res.generation,
                seed,
                genes: Array.from(res.nextGenes),
                championHex: res.championHex,
                championFitness: res.championFitness,
            },
        });

        let spawned: McpSpawnedGeneCar | null = null;
        if (args.spawnChampion !== false) {
            spawned = get().spawnGeneCar({ gene: res.championGene, tuneByte: get().curveTune.tuneByte }, world);
        }

        return {
            generation: res.generation,
            championHex: res.championHex,
            championFitness: res.championFitness,
            entries: res.entries,
            spawnedChampionId: spawned?.instanceId ?? null,
        };
    },

    placeC12Module: (args) => {
        const kind = String(args.kind ?? "FoundationSquare") as KolmoC12PieceKind;
        const item: McpPlacedC12Module = {
            instanceId: `mcp_c12_${++serial}`,
            kind,
            position: [
                typeof args.x === "number" ? args.x : 0,
                typeof args.y === "number" ? args.y : 0,
                typeof args.z === "number" ? args.z : 6,
            ],
            yawStep: typeof args.yawStep === "number" ? ((Math.trunc(args.yawStep) % 12) + 12) % 12 : 0,
        };
        set((s) => ({ placedC12Modules: [...s.placedC12Modules, item] }));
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
        activeTuneByte: store.curveTune.tuneByte,
        spawnedVaultAssets: store.spawnedVaultAssets,
        spawnedGeneCars: store.spawnedGeneCars,
        placedC12Modules: store.placedC12Modules,
        evolution: store.evolution,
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
        const spawned = useKolmoMcpStore.getState().spawnVaultAsset({ ...args, key: loaded.key }, world);
        preloadedVaultBundles.set(spawned.instanceId, loaded.bundle);
        return {
            ...spawned,
            url: loaded.url,
        };
    };

    return [
        {
            name: "list_vault_assets",
            description: "Query live .glb assets from a @khr3/assets Cloudflare R2 vault.",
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
            description: "Compile and spawn a 32-bit BoxCar 3D Evolution car gene (e.g. 0xBFA4D5AC) synchronously.",
            inputSchema: {
                type: "object",
                properties: {
                    gene: { type: "string", description: "32-bit hex gene string or integer" },
                    tuneByte: { type: "number", description: "1-byte CurveLUT tune (0..255)" },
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
            name: "tune_curve_lut",
            description: "Update the active 1-byte CurveLUT torque/steer/split/traction tune and bake Hermite/Pacejka LUTs.",
            inputSchema: {
                type: "object",
                properties: {
                    targetId: { type: "string" },
                    tuneByte: { type: "number" },
                    torqueIdx: { type: "number" },
                    steerIdx: { type: "number" },
                    splitIdx: { type: "number" },
                    gripIdx: { type: "number" },
                },
            },
            execute: (args) => {
                const next = useKolmoMcpStore.getState().tuneCurveLut(args);
                const info = decodeCurveLutByte(next.tuneByte);
                const luts = bakeDriveCurveLuts(next.tuneByte);
                return {
                    ...next,
                    ...info,
                    torqueSamples: luts.torqueLut.samples,
                    lngSlipSamples: luts.lngSlipLut.samples,
                };
            },
        },
        {
            name: "evolve_generation",
            description: "Run one deterministic BoxCar 3D Evolution generation and optionally spawn the champion car.",
            inputSchema: {
                type: "object",
                properties: {
                    popSize: { type: "number" },
                    seed: { type: "number" },
                    mutationRate: { type: "number" },
                    spawnChampion: { type: "boolean" },
                },
            },
            execute: (args) => useKolmoMcpStore.getState().evolveGeneration(args, world),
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
    registerTool?: (tool: KolmoMcpToolDefinition) => void;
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

    if (webMcpHostAvailable) {
        for (const tool of tools) {
            try {
                ctx!.registerTool!(tool);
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

    window.kolmoMcp = {
        tools,
        diagnostics,
        getState: () => snapshotKolmoSceneState(world),
        call: executeByName,
    };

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
        for (const tool of tools) {
            try {
                ctx?.unregisterTool?.(tool.name);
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
