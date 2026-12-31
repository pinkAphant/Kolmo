import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { loadRawGatePreview } from "../../src/gate.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import type { Thumbnail } from "./ThumbnailCache.ts";

export function generatedPreview(key: string, build: () => KolmoAssetBundle): Thumbnail {
    return { key, build: () => {
        const bundle = build();
        return { scene: bundle.scene, dispose: () => disposeKhrBundle(bundle) };
    } };
}

export function rawPreview(key: string, fetch: (signal: AbortSignal) => Promise<ArrayBuffer>): Thumbnail {
    return { key, load: async signal => {
        const bytes = await fetch(signal);
        signal.throwIfAborted();
        const { scene } = await loadRawGatePreview(bytes);
        return { scene, dispose: () => disposeObjectTree(scene, { disposeTextures: true }) };
    } };
}
