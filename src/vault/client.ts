export const DEFAULT_VAULT_URL = "";
export const KOLMO_ASSETS_URL = "";

export interface VaultAssetEntry {
    key: string;
    url?: string;
    size?: number;
    etag?: string;
    uploaded?: string;
    contentType?: string;
    category?: string;
    [k: string]: unknown;
}

export interface VaultManifest {
    baseUrl?: string;
    count?: number;
    assets: VaultAssetEntry[];
    categories?: Record<string, Array<string | VaultAssetEntry>>;
    [k: string]: unknown;
}

export interface VaultTreeResponse {
    prefix: string;
    folders: string[];
    items: VaultAssetEntry[];
}

export interface RenameAssetParams {
    from: string;
    to: string;
    overwrite?: boolean;
}

export interface AssetVaultOptions {
    readonly baseUrl?: string;
    readonly fetch?: typeof globalThis.fetch;
}

export interface AssetVaultClient {
    readonly baseUrl: string;
    url(key: string): string;
    manifest(init?: RequestInit): Promise<VaultManifest>;
    list(category?: string, init?: RequestInit): Promise<VaultAssetEntry[]>;
    listPrefix(prefix?: string, init?: RequestInit): Promise<VaultTreeResponse>;
    fetchBytes(key: string, init?: RequestInit): Promise<ArrayBuffer>;
    upload(key: string, bytes: ArrayBuffer | Uint8Array, token?: string): Promise<Response>;
    put(key: string, bytes: ArrayBuffer | Uint8Array, token?: string): Promise<Response>;
    deleteKey(key: string, token?: string): Promise<Response>;
    delete(key: string, token?: string): Promise<Response>;
    renameKey(params: RenameAssetParams, token?: string): Promise<Response>;
    createFolder(prefix: string, token?: string): Promise<Response>;
}

export function normalizeBaseUrl(raw: string): string {
    const b = raw.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//.test(b)) throw new Error(`Invalid asset vault baseUrl: ${raw}`);
    return b;
}

export function resolveConfiguredVaultUrl(overrideUrl?: string): string | undefined {
    if (overrideUrl !== undefined) return normalizeBaseUrl(overrideUrl);
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
    const envUrl =
        (procEnv?.KOLMO_VAULT_URL?.trim() || undefined) ??
        (procEnv?.KHR3_VAULT_URL?.trim() || undefined) ??
        (procEnv?.VAULT_URL?.trim() || undefined) ??
        (metaEnv?.VITE_KOLMO_VAULT_URL?.trim() || undefined) ??
        (metaEnv?.VITE_KHR3_VAULT_URL?.trim() || undefined);
    return envUrl ? normalizeBaseUrl(envUrl) : undefined;
}

export function resolveVaultBaseUrl(overrideUrl?: string): string {
    const configured = resolveConfiguredVaultUrl(overrideUrl);
    if (configured) return configured;
    if (typeof window !== "undefined" && /^https?:\/\//i.test(window.location?.origin ?? "")) {
        return normalizeBaseUrl(window.location.origin);
    }
    throw new Error(
        "Missing required asset vault baseUrl: pass `baseUrl` or configure KOLMO_VAULT_URL / VITE_KOLMO_VAULT_URL.",
    );
}

function decodePercentStrict(raw: string, label: string): string {
    let cur = raw;
    for (let i = 0; i < 3; i++) {
        let next: string;
        try {
            next = decodeURIComponent(cur);
        } catch {
            throw new Error(`Invalid ${label}: ${raw}`);
        }
        if (next === cur) return cur;
        cur = next;
    }
    if (/%[0-9a-fA-F]{2}/.test(cur)) throw new Error(`Invalid ${label}: ${raw}`);
    return cur;
}

export function normalizeVaultKey(key: string): string {
    const decoded = decodePercentStrict(key.trim(), "asset vault key");
    if (!decoded || /[\x00-\x1f\x7f\\?#]/.test(decoded) || decoded.includes("//")) {
        throw new Error(`Invalid asset vault key: ${key}`);
    }
    const withoutSlash = decoded.replace(/^\//, "");
    const clean = withoutSlash;
    if (!clean || clean.startsWith("/") || clean.endsWith("/") || clean.includes("..")) {
        throw new Error(`Invalid asset vault key: ${key}`);
    }
    if (clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
        throw new Error(`Invalid asset vault key: ${key}`);
    }
    return clean;
}

export function normalizeVaultPrefix(prefix = ""): string {
    const trimmed = prefix.trim();
    if (!trimmed) return "";
    const decoded = decodePercentStrict(trimmed, "asset vault prefix");
    if (/[\x00-\x1f\x7f\\?#]/.test(decoded) || decoded.includes("//") || decoded.includes("..")) {
        throw new Error(`Invalid asset vault prefix: ${prefix}`);
    }
    const withoutLead = decoded.replace(/^\//, "");
    const clean = withoutLead.replace(/\/$/, "");
    if (!clean) return "";
    if (clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
        throw new Error(`Invalid asset vault prefix: ${prefix}`);
    }
    return `${clean}/`;
}

function encodeVaultPath(normalizedKey: string): string {
    return normalizedKey
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
}

export function vaultAssetUrl(key: string, baseUrl?: string): string {
    return `${resolveVaultBaseUrl(baseUrl)}/assets/${encodeVaultPath(normalizeVaultKey(key))}`;
}

function authHeaders(token?: string, extra?: Record<string, string>): Record<string, string> {
    return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extra ?? {}) };
}

function safeEntryUrl(rawUrl: unknown, fallbackUrl: string, baseOrigin: string): string {
    if (typeof rawUrl !== "string") return fallbackUrl;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("//")) return fallbackUrl;
    try {
        if (trimmed.startsWith("/")) {
            const resolved = new URL(trimmed, baseOrigin);
            if (resolved.origin !== baseOrigin) return fallbackUrl;
            return resolved.href;
        }
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
            return fallbackUrl;
        }
        return parsed.href;
    } catch {
        return fallbackUrl;
    }
}

function normalizeEntry(
    raw: unknown,
    urlFor: (key: string) => string,
    baseOrigin: string,
    fallbackCategory?: string,
): VaultAssetEntry | null {
    if (typeof raw === "string") {
        const trimmed = raw.trim().replace(/^\//, "");
        if (!trimmed) return null;
        let key: string;
        try {
            key = normalizeVaultKey(fallbackCategory && !trimmed.includes("/") ? `${fallbackCategory}/${trimmed}` : trimmed);
        } catch {
            return null;
        }
        const category = fallbackCategory ?? (key.includes("/") ? key.slice(0, key.indexOf("/")) : undefined);
        return { key, url: urlFor(key), ...(category ? { category } : {}) };
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const candidate = rec.key ?? rec.path ?? rec.file ?? rec.name;
    if (typeof candidate !== "string" || !candidate.trim()) return null;
    const trimmed = candidate.trim().replace(/^\//, "");
    let key: string;
    try {
        key = normalizeVaultKey(fallbackCategory && !trimmed.includes("/") ? `${fallbackCategory}/${trimmed}` : trimmed);
    } catch {
        return null;
    }
    const category =
        (typeof rec.category === "string" && rec.category) ||
        fallbackCategory ||
        (key.includes("/") ? key.slice(0, key.indexOf("/")) : undefined);
    const fallbackUrl = urlFor(key);
    return {
        ...rec,
        key,
        url: safeEntryUrl(rec.url, fallbackUrl, baseOrigin),
        ...(category ? { category } : {}),
    };
}

function collectManifestAssets(raw: VaultManifest, urlFor: (key: string) => string, baseOrigin: string): VaultAssetEntry[] {
    const byKey = new Map<string, VaultAssetEntry>();
    if (Array.isArray(raw.assets)) {
        for (const item of raw.assets) {
            const entry = normalizeEntry(item, urlFor, baseOrigin);
            if (entry) byKey.set(entry.key, entry);
        }
    }
    if (raw.categories && typeof raw.categories === "object" && !Array.isArray(raw.categories)) {
        for (const [cat, list] of Object.entries(raw.categories)) {
            if (!Array.isArray(list)) continue;
            const cleanCat = cat.trim().replace(/^\/+|\/+$/g, "");
            for (const item of list) {
                const entry = normalizeEntry(item, urlFor, baseOrigin, cleanCat || undefined);
                if (entry && !byKey.has(entry.key)) byKey.set(entry.key, entry);
            }
        }
    }
    return [...byKey.values()];
}

export function createAssetVault(baseUrlOrOpts?: string | AssetVaultOptions): AssetVaultClient {
    const opts = typeof baseUrlOrOpts === "string" ? { baseUrl: baseUrlOrOpts } : (baseUrlOrOpts ?? {});
    const root = resolveVaultBaseUrl(opts.baseUrl);
    const baseOrigin = new URL(`${root}/`).origin;
    const fetchFn = opts.fetch ?? globalThis.fetch;
    const url = (key: string) => `${root}/assets/${encodeVaultPath(normalizeVaultKey(key))}`;

    async function manifest(init?: RequestInit): Promise<VaultManifest> {
        const res = await fetchFn(`${root}/assets/manifest.json`, init);
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching manifest from ${root}`);
        const raw: unknown = await res.json();
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            throw new Error(`Invalid asset manifest JSON from ${root}: expected an object`);
        }
        const parsed = raw as VaultManifest;
        return { ...parsed, assets: collectManifestAssets(parsed, url, baseOrigin) };
    }

    async function list(category?: string, init?: RequestInit): Promise<VaultAssetEntry[]> {
        const m = await manifest(init);
        const cleanCat = category?.trim().replace(/^\/+|\/+$/g, "");
        if (!cleanCat) return m.assets;
        return m.assets.filter((a) => a.category === cleanCat || a.key.startsWith(`${cleanCat}/`));
    }

    async function listPrefix(prefix = "", init?: RequestInit): Promise<VaultTreeResponse> {
        const norm = normalizeVaultPrefix(prefix);
        const folders = new Set<string>();
        const items: VaultAssetEntry[] = [];
        const cursors = new Set<string>();
        const url = new URL(root + "/api/tree");
        if (norm) url.searchParams.set("prefix", norm);
        for (;;) {
            const res = await fetchFn(url.href, init);
            if (!res.ok) throw new Error(`HTTP ${res.status} listing tree prefix "${norm}" from ${root}`);
            const page = await res.json() as VaultTreeResponse & {cursor?:string};
            for (const folder of page.folders) folders.add(folder);
            items.push(...page.items);
            if (!page.cursor) return {prefix:page.prefix,folders:[...folders].sort(),items};
            if (cursors.has(page.cursor)) throw Error("Repeated vault cursor");
            cursors.add(page.cursor);
            url.searchParams.set("cursor", page.cursor);
        }
    }

    async function fetchBytes(key: string, init?: RequestInit): Promise<ArrayBuffer> {
        const res = await fetchFn(url(key), init);
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url(key)}`);
        return await res.arrayBuffer();
    }

    async function upload(key: string, bytes: ArrayBuffer | Uint8Array, token?: string): Promise<Response> {
        const clean = normalizeVaultKey(key);
        const lower = clean.toLowerCase();
        const contentType = lower.endsWith(".glb")
            ? "model/gltf-binary"
            : lower.endsWith(".json")
              ? "application/json; charset=utf-8"
              : "application/octet-stream";
        const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const body = new Uint8Array(new ArrayBuffer(src.byteLength));
        body.set(src);
        return await fetchFn(`${root}/admin/assets/${encodeVaultPath(clean)}`, {
            method: "PUT",
            headers: authHeaders(token, { "Content-Type": contentType }),
            body,
        });
    }

    async function deleteKey(key: string, token?: string): Promise<Response> {
        const clean = normalizeVaultKey(key);
        return await fetchFn(`${root}/admin/assets/${encodeVaultPath(clean)}`, { method: "DELETE", headers: authHeaders(token) });
    }

    async function renameKey(params: RenameAssetParams, token?: string): Promise<Response> {
        const from = normalizeVaultKey(params.from);
        const to = normalizeVaultKey(params.to);
        if (from === to) throw new Error("Source and destination keys must differ");
        return await fetchFn(`${root}/admin/rename`, {
            method: "POST",
            headers: authHeaders(token, { "Content-Type": "application/json" }),
            body: JSON.stringify({ from, to, overwrite: Boolean(params.overwrite) }),
        });
    }

    async function createFolder(prefix: string, token?: string): Promise<Response> {
        const norm = normalizeVaultPrefix(prefix);
        if (!norm) throw new Error("createFolder requires a non-empty prefix");
        return await fetchFn(`${root}/admin/folders`, {
            method: "POST",
            headers: authHeaders(token, { "Content-Type": "application/json" }),
            body: JSON.stringify({ prefix: norm }),
        });
    }

    return {
        baseUrl: root,
        url,
        manifest,
        list,
        listPrefix,
        fetchBytes,
        upload,
        put: upload,
        deleteKey,
        delete: deleteKey,
        renameKey,
        createFolder,
    };
}
