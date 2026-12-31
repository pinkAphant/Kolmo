import { disposeKhrBundle, registerBundleResources } from "@khr3/core/bundle";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { loadGameGlb } from "../../src/cad/gameGlb.ts";
import { preserveNearestTextures } from "../../src/textures.ts";

export async function glbDigest(bytes: ArrayBuffer): Promise<string> {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

interface Entry {
    digest: string;
    bytes: ArrayBuffer;
    ready: Promise<KolmoAssetBundle>;
    references: number;
}

export interface AssetLease {
    readonly digest: string;
    readonly bundle: KolmoAssetBundle;
    readonly byteLength: number;
    copyBytes(): Uint8Array;
    retain(): AssetLease;
    release(): void;
}

/** A world owns its catalog. KHR3 tracks the GPU objects shared with mounted scene clones. */
export class AssetGpuCache {
    private readonly entries = new Map<string, Entry>();
    private readonly load: typeof loadGameGlb;
    constructor(load = loadGameGlb) {
        this.load = load;
    }

    /** Snapshot the exact byte range before awaiting. A supplied digest is a constraint, never a key. */
    async acquire(
        source: Uint8Array | ArrayBuffer,
        expected?: string,
        prepared?: KolmoAssetBundle,
    ): Promise<AssetLease> {
        const bytes = source instanceof Uint8Array ? new Uint8Array(source).buffer : source.slice(0);
        const digest = await glbDigest(bytes);
        if (expected !== undefined && digest !== expected) throw Error("This file differs from its Gate report");
        let entry = this.entries.get(digest);
        if (!entry) {
            const ready = (prepared ? Promise.resolve(prepared) : this.load(bytes)).then((bundle) => {
                preserveNearestTextures(bundle.scene);
                registerBundleResources(bundle);
                return bundle;
            });
            entry = { digest, bytes, ready, references: 0 };
            this.entries.set(digest, entry);
        }
        // Reserve before awaiting so one canceled request cannot retire another's decode.
        entry.references++;
        try {
            return this.lease(entry, await entry.ready);
        } catch (error) {
            if (--entry.references === 0) this.entries.delete(digest);
            throw error;
        }
    }

    private lease(entry: Entry, bundle: KolmoAssetBundle): AssetLease {
        let active = true;
        return {
            bundle,
            digest: entry.digest,
            byteLength: entry.bytes.byteLength,
            copyBytes: () => new Uint8Array(entry.bytes.slice(0)),
            retain: () => {
                if (!active) throw Error("Released asset");
                entry.references++;
                return this.lease(entry, bundle);
            },
            release: () => {
                if (!active) return;
                active = false;
                if (--entry.references) return;
                this.entries.delete(entry.digest);
                disposeKhrBundle(bundle, { disposeTemplate: true });
            },
        };
    }
}
