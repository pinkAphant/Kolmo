import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { loadRawGatePreview } from "../../src/gate.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import type { AssetVaultClient, VaultAssetEntry } from "../../src/vault/client.ts";
import { vaultBytes, vaultRevision } from "../../src/vault/catalog.ts";
import type { AssetLease } from "./AssetGpuCache.ts";
import type { LibraryItem } from "./libraryState.ts";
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

export function vaultPreview(client: AssetVaultClient, file: VaultAssetEntry) {
    return rawPreview(JSON.stringify(["vault", client.baseUrl, file.key, vaultRevision(file)]),
        signal => vaultBytes(client, file, signal));
}

export type Pin = (item: LibraryItem) => AssetLease | undefined;
export function admittedPreview(item: LibraryItem, pin: Pin): Thumbnail {
    return { key: "admitted/" + item.digest, build: () => {
        const lease = pin(item);
        if (!lease) throw Error("Asset revision changed");
        return { scene: lease.bundle.scene, dispose: () => lease.release() };
    } };
}
