import { normalizeVaultKey, type AssetVaultClient, type VaultAssetEntry } from "./client.ts";

export type AuthoredPiece = {
    file: string;
    family: string;
    domain?: string;
    world_dims_mm?: number[];
    tris?: number;
    nodes?: number;
    [key: string]: unknown;
};
export type CatalogFile = VaultAssetEntry & { piece?: AuthoredPiece };
const manifestKey = "assets/glb/manifest.json";

export function joinVaultIndex(objects: readonly VaultAssetEntry[] | undefined, pieces: readonly AuthoredPiece[]) {
    const metadata = new Map<string, AuthoredPiece>();
    for (const piece of pieces) {
        if (!piece || typeof piece.file !== "string" || typeof piece.family !== "string") continue;
        try {
            const file = normalizeVaultKey(piece.file);
            metadata.set(file.startsWith("assets/glb/") ? file : "assets/glb/" + file, piece);
        } catch { /* An invalid filename cannot match a Vault object. */ }
    }
    // A successful listing is authoritative, even when the bucket is empty.
    const index = new Map<string, CatalogFile>();
    for (const entry of objects ?? Array.from(metadata.keys(), key => ({ key }))) {
        const key = normalizeVaultKey(entry.key);
        if (/\.(glb|vrm)$/i.test(key)) index.set(key, { ...entry, key, piece: metadata.get(key) });
    }
    return [...index.values()];
}

type Index = { entries: CatalogFile[]; warning?: string };
/** One metadata cache per configured client. Never holds decoded scenes. */
export function vaultIndex(client: AssetVaultClient) {
    let current: Index | undefined;
    let expires = 0;
    let pending: Promise<Index> | undefined;
    let pieces: AuthoredPiece[] = [];
    async function refresh(): Promise<Index> {
        let entries: VaultAssetEntry[] | undefined;
        let warning: string | undefined;
        try { entries = await client.list(); }
        catch { warning = "Vault listing unavailable. Showing the last known models."; }
        if (!entries || entries.some(e => e.key === manifestKey)) {
            try {
                const raw = JSON.parse(new TextDecoder().decode(await client.fetchBytes(manifestKey)));
                if (!Array.isArray(raw?.pieces)) throw Error("Invalid pieces");
                pieces = raw.pieces;
            } catch {
                if (!entries && !current) throw Error("Could not load the Vault.");
                warning = "Some Vault metadata is unavailable.";
            }
        } else pieces = [];
        current = { entries: joinVaultIndex(entries ?? current?.entries, pieces), warning };
        expires = Date.now() + (warning ? 5_000 : 60_000);
        return current;
    }
    return () => {
        if (current && Date.now() < expires) return Promise.resolve(current);
        return pending ??= refresh().finally(() => { pending = undefined; });
    };
}

export function vaultRevision(entry: VaultAssetEntry) {
    return entry.etag || [entry.uploaded, entry.size].join("/");
}

export function vaultBytes(client: AssetVaultClient, entry: VaultAssetEntry, signal?: AbortSignal) {
    return client.fetchBytes(entry.key, {
        signal,
        headers: entry.etag ? { "If-Match": entry.etag } : undefined,
    });
}
