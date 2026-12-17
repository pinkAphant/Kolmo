import { loadKhrGlb } from "../cad/khr/index.ts";
import { readKolmoBundle, assetMetadataOptions } from "../cad/vehicleGlb.ts";
import { createAssetVault, normalizeVaultKey, resolveVaultBaseUrl } from "./client.ts";
import { type KolmoAssetBundle } from "../cad/bundle.ts";
import { AssetDocumentSchema, AssetManifestSchema, type AssetDocument, type AssetManifest } from "../authoring/index.ts";
import packageMetadata from "../../package.json" with { type: "json" };

const DEFAULT_TIMEOUT_MS = 8000;
const genericBinaryMediaTypes = new Set(["application/octet-stream", "binary/octet-stream"]);
const schemePattern = /^[A-Za-z][A-Za-z\d+.-]*:/;

export interface LoadVaultManifestGlbOptions {
    readonly baseUrl?: string;
    /** Request timeout in milliseconds, applied independently to manifest and GLB fetches (`default: 8000`). */
    readonly timeoutMs?: number;
    /** Optional `fetch` override for tests or custom runtimes. */
    readonly fetch?: typeof globalThis.fetch;
}

export interface LoadAssetDocumentGlbOptions {
    /** Original manifest URL used only to resolve a relative serialized GLB URI. */
    readonly manifestUrl?: string;
    readonly timeoutMs?: number;
    readonly fetch?: typeof globalThis.fetch;
}

export interface LoadVaultManifestGlbResult {
    readonly manifest: AssetManifest;
    readonly bundle: KolmoAssetBundle;
    /** Normalized manifest vault key, or the original direct manifest URL. */
    readonly key: string;
    readonly url: string;
    readonly artifactUrl: string;
}

interface FetchedResource {
    readonly bytes: ArrayBuffer;
    readonly response: Response;
}

interface ParsedSemanticVersion {
    readonly core: readonly bigint[];
    readonly prerelease: readonly string[];
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function parseSemanticVersion(version: string): ParsedSemanticVersion {
    const withoutBuild = version.split("+", 1)[0]!;
    const [coreAndPrerelease] = withoutBuild.split("-", 1);
    const prereleaseStart = coreAndPrerelease!.length;
    const core = coreAndPrerelease!.split(".").map((part) => BigInt(part));
    const prerelease = prereleaseStart < withoutBuild.length ? withoutBuild.slice(prereleaseStart + 1).split(".") : [];
    return { core, prerelease };
}

function comparePrereleaseIdentifiers(left: string, right: string): number {
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
        const leftValue = BigInt(left);
        const rightValue = BigInt(right);
        return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return left < right ? -1 : left > right ? 1 : 0;
}

export function compareSemanticVersions(left: string, right: string): -1 | 0 | 1 {
    const a = parseSemanticVersion(left);
    const b = parseSemanticVersion(right);
    for (let index = 0; index < 3; index += 1) {
        if (a.core[index] !== b.core[index]) return a.core[index]! < b.core[index]! ? -1 : 1;
    }
    if (a.prerelease.length === 0 || b.prerelease.length === 0) {
        if (a.prerelease.length === b.prerelease.length) return 0;
        return a.prerelease.length === 0 ? 1 : -1;
    }
    const sharedLength = Math.min(a.prerelease.length, b.prerelease.length);
    for (let index = 0; index < sharedLength; index += 1) {
        const compared = comparePrereleaseIdentifiers(a.prerelease[index]!, b.prerelease[index]!);
        if (compared !== 0) return compared < 0 ? -1 : 1;
    }
    return a.prerelease.length < b.prerelease.length ? -1 : a.prerelease.length > b.prerelease.length ? 1 : 0;
}

function safeHttpUrl(value: URL, label: string): URL {
    if (value.protocol !== "https:" && value.protocol !== "http:") {
        throw new Error(`Invalid ${label}: only HTTP(S) URLs are allowed, received ${value.protocol}`);
    }
    if (value.username || value.password) {
        throw new Error(`Invalid ${label}: URL user-info is not allowed`);
    }
    return value;
}

function vaultBase(baseUrl: string | undefined): URL {
    const root = resolveVaultBaseUrl(baseUrl);
    return safeHttpUrl(new URL(`${root}/`), "asset vault base URL");
}

function resolveManifestLocation(keyOrUrl: string, baseUrl: string | undefined): { key: string; url: URL } {
    const raw = keyOrUrl.trim();
    if (!raw) throw new Error("@pinkaphant/kolmo/vault: manifest keyOrUrl must be non-empty");
    if (raw.startsWith("//")) {
        throw new Error(`Invalid manifest URL ${JSON.stringify(raw)}: protocol-relative URLs are not allowed`);
    }
    if (/^https?:\/\//i.test(raw)) {
        return { key: raw, url: safeHttpUrl(new URL(raw), "manifest URL") };
    }
    if (schemePattern.test(raw)) {
        throw new Error(`Invalid manifest URL scheme in ${raw}: only HTTP(S) URLs or vault keys are allowed`);
    }
    if (raw.startsWith("/") || raw.startsWith("./") || raw.startsWith("../")) {
        const base = vaultBase(baseUrl);
        const resolved = safeHttpUrl(new URL(raw, base), "manifest URL");
        if (resolved.origin !== base.origin) {
            throw new Error(`Invalid manifest URL ${JSON.stringify(raw)}: relative path escaped base origin ${base.origin}`);
        }
        return { key: raw, url: resolved };
    }
    const key = normalizeVaultKey(raw);
    const client = createAssetVault({ baseUrl });
    return { key, url: safeHttpUrl(new URL(client.url(key)), "manifest URL") };
}

function resolveArtifactUrl(uri: string, manifestUrl: URL): URL {
    const trimmed = uri.trim();
    if (trimmed.startsWith("//")) {
        throw new Error(`Invalid GLB artifact URL ${JSON.stringify(uri)}: protocol-relative URLs are not allowed`);
    }
    try {
        return safeHttpUrl(new URL(trimmed, manifestUrl), "GLB artifact URL");
    } catch (error) {
        if (error instanceof Error && error.message.startsWith("Invalid GLB artifact URL")) throw error;
        throw new Error(`Invalid GLB artifact URI ${JSON.stringify(uri)}: ${messageOf(error)}`, { cause: error });
    }
}

async function fetchResource(
    url: URL,
    label: string,
    fetchFn: typeof globalThis.fetch,
    timeoutMs: number,
): Promise<FetchedResource> {
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeout = new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
            timedOut = true;
            reject(new Error(`Timeout after ${timeoutMs}ms fetching ${label} ${url.href}`));
        }, timeoutMs);
    });
    const operation = (async (): Promise<FetchedResource> => {
        const response = await fetchFn(url.href, signal ? { signal } : undefined);
        if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${label} ${url.href}`);
        return { bytes: await response.arrayBuffer(), response };
    })();
    try {
        return await Promise.race([operation, timeout]);
    } catch (error) {
        if (timedOut || (error instanceof Error && error.name === "TimeoutError")) {
            throw new Error(`Timeout after ${timeoutMs}ms fetching ${label} ${url.href}`, { cause: error });
        }
        if (error instanceof Error && /^HTTP \d+ fetching /.test(error.message)) throw error;
        throw new Error(`Failed fetching ${label} ${url.href}: ${messageOf(error)}`, { cause: error });
    } finally {
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    }
}

function parseManifest(bytes: ArrayBuffer, manifestUrl: URL): AssetManifest {
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
        throw new Error(`Invalid asset manifest JSON at ${manifestUrl.href}: ${messageOf(error)}`, { cause: error });
    }
    const parsed = AssetManifestSchema.safeParse(json);
    if (!parsed.success) {
        const issues = parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`)
            .join("; ");
        throw new Error(`Invalid asset manifest at ${manifestUrl.href}: ${issues}`, { cause: parsed.error });
    }
    return parsed.data;
}

function assertEngineCompatible(manifest: AssetManifest): void {
    const { minVersion, maxVersion } = manifest.engine;
    if (maxVersion !== undefined && compareSemanticVersions(minVersion, maxVersion) > 0) {
        throw new Error(`Invalid engine compatibility range for ${manifest.id}@${manifest.revision}: minVersion exceeds maxVersion`);
    }
    const actualVersion = packageMetadata.version;
    if (compareSemanticVersions(actualVersion, minVersion) < 0) {
        throw new Error(
            `Asset ${manifest.id}@${manifest.revision} requires @pinkaphant/kolmo >= ${minVersion}; actual version is ${actualVersion}`,
        );
    }
    if (maxVersion !== undefined && compareSemanticVersions(actualVersion, maxVersion) > 0) {
        throw new Error(
            `Asset ${manifest.id}@${manifest.revision} requires @pinkaphant/kolmo <= ${maxVersion}; actual version is ${actualVersion}`,
        );
    }
}

function assertGlbMediaType(response: Response, artifactUrl: URL): void {
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!contentType || genericBinaryMediaTypes.has(contentType) || contentType === "model/gltf-binary") return;
    throw new Error(
        `Unexpected GLB media type ${JSON.stringify(contentType)} at ${artifactUrl.href}; expected model/gltf-binary, application/octet-stream, or no Content-Type`,
    );
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
    if (!globalThis.crypto?.subtle) {
        throw new Error("Web Crypto SHA-256 is unavailable; use a secure browser context or a modern Node.js runtime");
    }
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function assertManifestUsable(manifest: AssetManifest): void {
    if (manifest.validation?.status === "failed") {
        const details = manifest.validation.issues
            .filter((issue) => issue.severity === "error")
            .map((issue) => `${issue.code}: ${issue.message}`)
            .join("; ");
        throw new Error(`Asset manifest ${manifest.id}@${manifest.revision} has failed validation: ${details}`);
    }
    assertEngineCompatible(manifest);
}

async function loadVerifiedArtifact(
    manifest: AssetManifest,
    artifactUrl: URL,
    key: string,
    url: string,
    fetchFn: typeof globalThis.fetch,
    timeoutMs: number,
): Promise<LoadVaultManifestGlbResult> {
    const artifactResource = await fetchResource(artifactUrl, "GLB artifact", fetchFn, timeoutMs);
    assertGlbMediaType(artifactResource.response, artifactUrl);
    const expected = manifest.artifacts.glb;
    if (artifactResource.bytes.byteLength !== expected.byteLength) {
        throw new Error(
            `GLB byte length mismatch at ${artifactUrl.href}: manifest declares ${expected.byteLength}, received ${artifactResource.bytes.byteLength}`,
        );
    }
    const actualDigest = await sha256Hex(artifactResource.bytes);
    if (`sha256:${actualDigest}` !== expected.digest) {
        throw new Error(
            `GLB SHA-256 digest mismatch at ${artifactUrl.href}: manifest declares ${expected.digest}, received sha256:${actualDigest}`,
        );
    }

    try {
        const bundle = readKolmoBundle(await loadKhrGlb(artifactResource.bytes, assetMetadataOptions()));
        return { manifest, bundle, key, url, artifactUrl: artifactUrl.href };
    } catch (error) {
        throw new Error(`Failed to load verified GLB ${artifactUrl.href}: ${messageOf(error)}`, { cause: error });
    }
}

/** Loads exactly the GLB revision declared by a strict asset manifest, without legacy inference or fallback. */
export async function loadVaultManifestGlbBundle(
    keyOrUrl: string,
    options: LoadVaultManifestGlbOptions = {},
): Promise<LoadVaultManifestGlbResult> {
    const location = resolveManifestLocation(keyOrUrl, options.baseUrl);
    const fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== "function") throw new Error("No fetch implementation is available for manifest loading");
    const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    const manifestResource = await fetchResource(location.url, "asset manifest", fetchFn, timeoutMs);
    const manifest = parseManifest(manifestResource.bytes, location.url);
    assertManifestUsable(manifest);
    const artifactUrl = resolveArtifactUrl(manifest.artifacts.glb.uri, location.url);
    return loadVerifiedArtifact(manifest, artifactUrl, location.key, location.url.href, fetchFn, timeoutMs);
}

/** Resolves a serialized asset document without consulting any previous runtime registry. */
export async function loadAssetDocumentGlbBundle(
    assetDocument: AssetDocument,
    options: LoadAssetDocumentGlbOptions = {},
): Promise<LoadVaultManifestGlbResult> {
    const document = AssetDocumentSchema.parse(assetDocument);
    const manifest = document.manifest;
    assertManifestUsable(manifest);
    const fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== "function") throw new Error("No fetch implementation is available for asset-document loading");
    const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const manifestUrl = options.manifestUrl
        ? safeHttpUrl(new URL(options.manifestUrl), "serialized manifest URL")
        : undefined;
    if (!schemePattern.test(manifest.artifacts.glb.uri) && !manifestUrl) {
        throw new Error(
            `Serialized asset ${manifest.id}@${manifest.revision} has a relative GLB URI and requires manifestUrl`,
        );
    }
    const artifactUrl = manifestUrl
        ? resolveArtifactUrl(manifest.artifacts.glb.uri, manifestUrl)
        : safeHttpUrl(new URL(manifest.artifacts.glb.uri), "GLB artifact URL");
    const sourceUrl = manifestUrl?.href ?? artifactUrl.href;
    return loadVerifiedArtifact(manifest, artifactUrl, sourceUrl, sourceUrl, fetchFn, timeoutMs);
}
