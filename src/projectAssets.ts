import type { GateAssetKind } from "./gate.ts";

/** Each ID pins one immutable upload. Re-uploading a path creates a new version. */
export interface ProjectAsset {
    id: string;
    path: string;
    version: number;
    size: number;
    uploaded: string;
    projectRevision: number | null;
    issue: string | null;
    admission: null | {
        original?: boolean;
        digest: string;
        kind: GateAssetKind;
        sizeM: readonly number[];
        bodies: number;
        wheels: number;
        joints: number;
        sockets: string[];
    };
}

export interface AssetPage {
    assets: ProjectAsset[];
    cursor?: number;
    generation: number;
}

export function validateAssetPath(input: string) {
    if (!input.trim() || /[\x00-\x1f\x7f\\]/.test(input) ||
        input.split("/").some(part => !part || part === "." || part === "..")) {
        throw Error("Choose a relative file path without empty or parent directories");
    }
    if (new TextEncoder().encode(input).length > 920) throw Error("File path is too long for project storage");
    return input;
}
