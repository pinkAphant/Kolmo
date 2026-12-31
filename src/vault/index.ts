import { loadKhrGlb } from "@khr3/core/bundle";
import { readKolmoBundle, assetMetadataOptions } from "../cad/vehicleGlb.ts";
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
import { type KolmoAssetBundle } from "../cad/bundle.ts";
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
    readonly bundle: KolmoAssetBundle;
}

const SCHEME_PATTERN = /^[A-Za-z][A-Za-z\d+.-]*:/;

function resolveVaultGlbTarget(
    raw: string,
    options: LoadVaultGlbOptions,
): { readonly key: string; readonly url: string } {
    if (raw.startsWith("//")) {
        throw new Error(`@pinkaphant/kolmo/vault: protocol-relative URLs are not allowed: ${raw}`);
    }
    if (/^https?:\/\//i.test(raw)) {
        const parsed = new URL(raw);
        if (parsed.username || parsed.password) {
            throw new Error(`@pinkaphant/kolmo/vault: URL user-info is not allowed: ${raw}`);
        }
        return { key: raw, url: parsed.href };
    }
    if (SCHEME_PATTERN.test(raw)) {
        throw new Error(`@pinkaphant/kolmo/vault: unsupported URL scheme in ${raw}`);
    }
    if (raw.startsWith("/")) {
        if (/[\x00-\x1f\x7f\\]/.test(raw)) {
            throw new Error(`@pinkaphant/kolmo/vault: invalid relative path ${raw}`);
        }
        const configuredBase = resolveConfiguredVaultUrl(options.baseUrl);
        const browserOrigin =
            typeof window !== "undefined" && /^https?:\/\//i.test(window.location?.origin ?? "")
                ? window.location.origin
                : undefined;
        const originBase = configuredBase ?? browserOrigin;
        if (originBase) {
            const base = new URL(`${originBase.replace(/\/+$/, "")}/`);
            const resolved = new URL(raw, base);
            if (resolved.origin !== base.origin) {
                throw new Error(`@pinkaphant/kolmo/vault: relative path escaped origin ${base.origin}: ${raw}`);
            }
            return { key: raw, url: options.baseUrl ? resolved.href : raw };
        }
        return { key: raw, url: raw };
    }
    const cleanKey = normalizeVaultKey(raw);
    const url = createAssetVault({
        baseUrl: options.baseUrl,
        fetch: options.fetch,
    }).url(cleanKey);
    return { key: cleanKey, url };
}

/**
 * Fetches any `.glb` asset from a live R2 vault (or direct HTTP/relative URL) and
 * returns a validated `[1, 1, 1]` SI `@khr3/core` `KolmoAssetBundle` — with explicit timeout and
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

    const { key: cleanKey, url } = resolveVaultGlbTarget(raw, options);

    const timeoutMs = Math.max(1, options.timeoutMs ?? 8000);
    const fetchFn = options.fetch ?? globalThis.fetch;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    let bytes: ArrayBuffer;
    try {
        const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
                const err = new Error(`Timeout after ${timeoutMs}ms fetching ${url}`);
                controller?.abort(err);
                reject(err);
            }, timeoutMs);
        });
        const downloadOperation = (async (): Promise<ArrayBuffer> => {
            const res = await fetchFn(url, controller ? { signal: controller.signal } : undefined);
            if (!res.ok) {
                throw new Error(`HTTP ${res.status} fetching ${url}`);
            }
            return await res.arrayBuffer();
        })();
        bytes = await Promise.race([downloadOperation, timeoutPromise]);
    } finally {
        if (timeoutHandle !== undefined) {
            clearTimeout(timeoutHandle);
        }
    }

    const kind = options.kind ?? "auto";
    if (kind === "vehicle") {
        const bundle = readKolmoBundle(await loadKhrGlb(bytes, assetMetadataOptions()));
        return { key: cleanKey, url, bundle };
    }
    if (kind === "character") {
        const bundle = await loadKhrGlb(bytes, assetMetadataOptions()).then(readKolmoBundle).catch(
            async () => (await bakeGateAssetGlb(bytes, { kind: "character" })).bundle,
        );
        return { key: cleanKey, url, bundle };
    }
    if (kind === "prop") {
        const bundle = await loadKhrGlb(bytes, assetMetadataOptions()).then(readKolmoBundle).catch(
            async () => (await bakeGateAssetGlb(bytes, { kind: "prop" })).bundle,
        );
        return { key: cleanKey, url, bundle };
    }

    // `"auto"`: try direct KHR load first; fall back to SI prop gate for unrigged static props
    try {
        const bundle = readKolmoBundle(await loadKhrGlb(bytes, assetMetadataOptions()));
        return { key: cleanKey, url, bundle };
    } catch (err) {
        if (cleanKey.startsWith("cars/")) {
            throw err;
        }
        const gated = await bakeGateAssetGlb(bytes, { kind: "prop" });
        return { key: cleanKey, url, bundle: gated.bundle };
    }
}

export { assetDomain, assetName, type AssetDomain } from "../assetDomains.ts";
export { joinVaultIndex, vaultIndex, vaultRevision, vaultBytes, type CatalogFile, type AuthoredPiece } from "./catalog.ts";
