import {
    DEFAULT_VAULT_URL,
    KOLMO_ASSETS_URL,
    createAssetVault,
    normalizeBaseUrl,
    normalizeVaultKey,
    normalizeVaultPrefix,
    resolveConfiguredVaultUrl,
    resolveVaultBaseUrl,
    vaultAssetUrl,
    type AssetVaultClient,
    type AssetVaultOptions,
    type RenameAssetParams,
    type VaultAssetEntry,
    type VaultManifest,
    type VaultTreeResponse,
} from "./client.ts";
import { loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import { bakeGateAssetGlb } from "../gate.ts";

export {
    DEFAULT_VAULT_URL,
    KOLMO_ASSETS_URL,
    createAssetVault,
    normalizeBaseUrl,
    normalizeVaultKey,
    normalizeVaultPrefix,
    resolveConfiguredVaultUrl,
    resolveVaultBaseUrl,
    vaultAssetUrl,
    type AssetVaultClient,
    type AssetVaultOptions,
    type RenameAssetParams,
    type VaultAssetEntry,
    type VaultManifest,
    type VaultTreeResponse,
};

export {
    loadAssetDocumentGlbBundle,
    loadVaultManifestGlbBundle,
    type LoadAssetDocumentGlbOptions,
    type LoadVaultManifestGlbOptions,
    type LoadVaultManifestGlbResult,
} from "./manifest.ts";

export const DEFAULT_R2_VAULT_BASE_URL = DEFAULT_VAULT_URL;

export interface LoadVaultGlbOptions {
    readonly baseUrl?: string;
    readonly kind?: "auto" | "vehicle" | "prop" | "character";
    /** Request timeout in milliseconds (`default: 8000`). */
    readonly timeoutMs?: number;
    /** Optional `fetch` override for tests or custom runtimes. */
    readonly fetch?: typeof globalThis.fetch;
}

export interface LoadVaultGlbResult {
    readonly key: string;
    readonly url: string;
    readonly bundle: KhrAssetBundle;
}

/**
 * Fetches any `.glb` asset from a live `@khr3/assets` R2 vault (or direct HTTP/relative URL) and
 * returns a validated `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle` — with explicit timeout and
 * HTTP error propagation (zero silent fake/procedural 404 fallbacks).
 */
export async function loadVaultGlbBundle(
    keyOrUrl: string,
    options: LoadVaultGlbOptions = {},
): Promise<LoadVaultGlbResult> {
    const raw = keyOrUrl.trim();
    if (!raw) {
        throw new Error("@pinkaphant/kolmo/vault: keyOrUrl must be non-empty");
    }

    const isDirectUrl = /^https?:\/\//i.test(raw) || raw.startsWith("/");
    const cleanKey = isDirectUrl ? raw : normalizeVaultKey(raw);
    const url = isDirectUrl
        ? raw
        : createAssetVault({
              baseUrl: options.baseUrl,
              fetch: options.fetch,
          }).url(cleanKey);

    const timeoutMs = Math.max(1, options.timeoutMs ?? 8000);
    const fetchFn = options.fetch ?? globalThis.fetch;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    let bytes: ArrayBuffer;
    try {
        const signal =
            typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
                ? AbortSignal.timeout(timeoutMs)
                : undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
                reject(new Error(`Timeout after ${timeoutMs}ms fetching ${url}`));
            }, timeoutMs);
        });
        const res = await Promise.race([fetchFn(url, signal ? { signal } : undefined), timeoutPromise]);
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} fetching ${url}`);
        }
        bytes = await res.arrayBuffer();
    } finally {
        if (timeoutHandle !== undefined) {
            clearTimeout(timeoutHandle);
        }
    }

    const kind = options.kind ?? "auto";
    if (kind === "vehicle") {
        const bundle = await loadKhrGlb(bytes);
        return { key: cleanKey, url, bundle };
    }
    if (kind === "character") {
        const bundle = await loadKhrGlb(bytes).catch(
            async () => (await bakeGateAssetGlb(bytes, { kind: "character" })).bundle,
        );
        return { key: cleanKey, url, bundle };
    }
    if (kind === "prop") {
        const bundle = await loadKhrGlb(bytes).catch(
            async () => (await bakeGateAssetGlb(bytes, { kind: "prop" })).bundle,
        );
        return { key: cleanKey, url, bundle };
    }

    // `"auto"`: try direct KHR load first; fall back to SI prop gate for unrigged static props
    try {
        const bundle = await loadKhrGlb(bytes);
        return { key: cleanKey, url, bundle };
    } catch (err) {
        if (cleanKey.startsWith("cars/")) {
            throw err;
        }
        const gated = await bakeGateAssetGlb(bytes, { kind: "prop" });
        return { key: cleanKey, url, bundle: gated.bundle };
    }
}
