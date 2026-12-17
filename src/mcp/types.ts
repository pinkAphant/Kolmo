import type { C12LayoutModule } from "../authoring/index.ts";

export const KOLMO_STUDIO_RESOURCE_URI = "ui://kolmo/studio.html";

export interface McpSpawnedVaultAsset {
    readonly instanceId: string;
    readonly assetKey: string;
    readonly name: string;
    readonly kind: "vehicle" | "prop";
    readonly position: [number, number, number];
    readonly baseUrl?: string;
    readonly url?: string;
}

export interface KolmoWebMcpDiagnostics {
    readonly isSecureContext: boolean;
    readonly webMcpHostAvailable: boolean;
    readonly registeredTools: readonly string[];
    readonly devBridgeActive: boolean;
}

export interface InstallKolmoWebMcpOptions {
    readonly bridgeBasePath?: string;
    readonly enableDevBridge?: boolean;
}

export interface McpSpawnedGeneCar {
    readonly instanceId: string;
    readonly gene: number;
    readonly geneHex: string;
    readonly armorScale: number;
    readonly position: [number, number, number];
}

export type McpPlacedC12Module = Readonly<C12LayoutModule>;

export interface KolmoSceneStateSnapshot {
    readonly mode: string;
    readonly perspective: string;
    readonly pilotedVehicleId: string;
    readonly pilotedVehicleLabel: string;
    readonly nearVehicleLabel: string;
    readonly actorPosition: [number, number, number];
    readonly speedKmh: number;
    readonly rpm: number;
    readonly gear: number;
    readonly spawnedVaultAssets: readonly McpSpawnedVaultAsset[];
    readonly spawnedGeneCars: readonly McpSpawnedGeneCar[];
    readonly placedC12Modules: readonly McpPlacedC12Module[];
    readonly replayDurationSec: number;
    readonly replayTracks: number;
}

export interface KolmoMcpToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
    readonly execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}
