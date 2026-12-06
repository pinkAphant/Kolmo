import type { KolmoC12PieceKind } from "../world.js";

export const KOLMO_STUDIO_RESOURCE_URI = "ui://kolmo/studio.html";

export interface McpSpawnedR2Car {
    readonly instanceId: string;
    readonly carKey: string;
    readonly name: string;
    readonly position: [number, number, number];
    readonly tuneByte: number;
    readonly r2Uploaded?: boolean;
    readonly source?: "r2" | "procedural";
    readonly fallbackReason?: string;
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
    readonly tuneByte: number;
    readonly armorScale: number;
    readonly position: [number, number, number];
}

export interface McpPlacedC12Module {
    readonly instanceId: string;
    readonly kind: KolmoC12PieceKind;
    readonly position: [number, number, number];
    readonly yawStep: number;
}

export interface McpCurveTuneState {
    readonly targetId: string;
    readonly tuneByte: number;
    readonly version: number;
}

export interface McpEvolutionState {
    readonly generation: number;
    readonly seed: number;
    readonly genes: readonly number[];
    readonly championHex: string;
    readonly championFitness: number;
}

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
    readonly activeTuneByte: number;
    readonly spawnedR2Cars: readonly McpSpawnedR2Car[];
    readonly spawnedGeneCars: readonly McpSpawnedGeneCar[];
    readonly placedC12Modules: readonly McpPlacedC12Module[];
    readonly evolution: McpEvolutionState;
    readonly replayDurationSec: number;
    readonly replayTracks: number;
}

export interface KolmoMcpToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
    readonly execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}
