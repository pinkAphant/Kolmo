/**
 * Public `.glb` asset URL & manifest resolver for Kolmo (`@pinkaphant/kolmo`).
 *
 * Local `.glb` binaries are kept out of git; set `VITE_KOLMO_ASSETS_BASE_URL`
 * in `.env` to a public Cloudflare R2 origin serving `assets/glb/<file>.glb`.
 */

import { createAssetVault, KOLMO_ASSETS_URL } from "@khr3/assets/client";

export interface KolmoGlbManifestPiece {
  readonly file: string;
  readonly family?: string;
  readonly authored_dims_mm?: readonly [number, number, number];
  readonly mass_kg?: number;
}

export interface KolmoGlbManifest {
  readonly family?: string;
  readonly pieces: readonly KolmoGlbManifestPiece[];
}

let cachedManifestPromise: Promise<ReadonlySet<string>> | null = null;
let loggedMissingAssetsBase = false;
const failedKolmoAssets = new Set<string>();

function readEnvAssetsBase(): string {
  const metaEnv = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env;
  const raw =
    typeof metaEnv?.VITE_KOLMO_ASSETS_BASE_URL === "string"
      ? metaEnv.VITE_KOLMO_ASSETS_BASE_URL.trim()
      : "";
  return raw.replace(/\/+$/, "");
}

function normalizeAssetKey(keyOrUrl: string): string {
  return keyOrUrl.trim().replace(/^\/+/, "").replace(/^assets\/glb\//, "");
}

/** Returns the configured public R2 base URL (without trailing slash), or `""` if unset. */
export function getKolmoAssetsBaseUrl(): string {
  return readEnvAssetsBase();
}

/** True when a remote public asset base URL (`VITE_KOLMO_ASSETS_BASE_URL`) is configured. */
export function hasKolmoRemoteAssets(): boolean {
  return readEnvAssetsBase().length > 0;
}

/**
 * Logs once per session when `VITE_KOLMO_ASSETS_BASE_URL` is unset so missing
 * R2 `.glb` bundles degrade deterministically without console spam or retry loops.
 */
export function logMissingKolmoAssetsOnce(context = "Kolmo"): boolean {
  if (hasKolmoRemoteAssets()) return false;
  if (loggedMissingAssetsBase) return false;
  loggedMissingAssetsBase = true;
  console.info(
    `[${context}] VITE_KOLMO_ASSETS_BASE_URL is unset; rendering deterministic flat parcel footprints without remote .glb fetches.`,
  );
  return true;
}

/** Records a failed or unavailable `.glb` key/URL in a module-level cache so it is never retried per frame. */
export function markKolmoAssetFailed(keyOrUrl: string): void {
  if (!keyOrUrl) return;
  failedKolmoAssets.add(keyOrUrl);
  failedKolmoAssets.add(normalizeAssetKey(keyOrUrl));
}

/** Returns true if `keyOrUrl` has already 404'd or failed validation during this session. */
export function isKolmoAssetFailed(keyOrUrl: string): boolean {
  if (!keyOrUrl) return true;
  return failedKolmoAssets.has(keyOrUrl) || failedKolmoAssets.has(normalizeAssetKey(keyOrUrl));
}

/** Resets module-level R2 diagnostic & failure caches for deterministic unit tests. */
export function resetKolmoAssetDiagnosticsForTests(): void {
  cachedManifestPromise = null;
  loggedMissingAssetsBase = false;
  failedKolmoAssets.clear();
}

/**
 * Resolves a catalog `.glb` filename or `/assets/glb/<name>` path against
 * `VITE_KOLMO_ASSETS_BASE_URL` when configured, falling back to `/assets/glb/<name>`.
 */
export function resolveKolmoGlbUrl(fileNameOrPath: string): string {
  if (/^https?:\/\//i.test(fileNameOrPath) || fileNameOrPath.startsWith("blob:")) {
    return fileNameOrPath;
  }
  const cleanName = normalizeAssetKey(fileNameOrPath);
  if (cleanName.includes("/")) {
    const vaultUrl = resolveKolmoVaultUrl(cleanName);
    if (vaultUrl) return vaultUrl;
  }
  const encoded = cleanName
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const base = readEnvAssetsBase();
  return base ? `${base}/assets/glb/${encoded}` : `/assets/glb/${encoded}`;
}

/**
 * Reads `${VITE_KOLMO_ASSETS_BASE_URL}/assets/glb/manifest.json` and returns the set
 * of manifest piece filenames. When `VITE_KOLMO_ASSETS_BASE_URL` is unset, logs once
 * and resolves immediately to an empty set without hitting Vite's SPA HTML fallback.
 */
export function loadKolmoGlbManifest(): Promise<ReadonlySet<string>> {
  if (cachedManifestPromise) return cachedManifestPromise;
  cachedManifestPromise = Promise.all([loadEnvGlbManifest(), loadKolmoVaultKeys()]).then(
    ([envFiles, vaultKeys]) => new Set<string>([...envFiles, ...vaultKeys]),
  );
  return cachedManifestPromise;
}

/**
 * Lists every `.glb` key in the Kolmo vault (`KOLMO_ASSETS_URL`) through `@khr3/assets`.
 * The vault Worker follows R2 cursors itself, so each `/api/tree` answer is complete.
 */
export function loadKolmoVaultKeys(): Promise<ReadonlySet<string>> {
  const vault = createAssetVault(KOLMO_ASSETS_URL);
  const keys = new Set<string>();
  const walk = async (prefix: string, depth: number): Promise<void> => {
    const tree = await vault.listPrefix(prefix);
    for (const item of tree.items) {
      if (typeof item.key === "string" && item.key.endsWith(".glb")) keys.add(item.key);
    }
    if (depth < 4) await Promise.all(tree.folders.map((folder) => walk(folder, depth + 1)));
  };
  return walk("", 0)
    .then(() => keys as ReadonlySet<string>)
    .catch(() => new Set<string>() as ReadonlySet<string>);
}

/** Vault URL for a folder key such as `houses/x.glb`, or `null` when the key is not a valid vault key. */
export function resolveKolmoVaultUrl(key: string): string | null {
  try {
    return createAssetVault(KOLMO_ASSETS_URL).url(key);
  } catch {
    return null;
  }
}

function loadEnvGlbManifest(): Promise<ReadonlySet<string>> {
  const base = readEnvAssetsBase();
  if (!base) {
    logMissingKolmoAssetsOnce("KolmoManifest");
    return Promise.resolve(new Set<string>());
  }
  const url = `${base}/assets/glb/manifest.json`;
  return fetch(url)
    .then(async (res) => {
      if (!res.ok) return new Set<string>();
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/html")) return new Set<string>();
      const json = (await res.json()) as Partial<KolmoGlbManifest>;
      const files = new Set<string>();
      if (Array.isArray(json.pieces)) {
        for (const piece of json.pieces) {
          if (piece && typeof piece.file === "string") {
            files.add(piece.file);
          }
        }
      }
      return files;
    })
    .catch(() => new Set<string>());
}
