import pkg from "../package.json";
import { KolmoRoom, routeKolmoPartyRequest } from "../src/net/roomServer.ts";

export { KolmoRoom };

interface R2ObjectSummaryLike {
    readonly key: string;
    readonly size: number;
    readonly etag?: string;
    readonly uploaded?: Date;
}

interface R2ListResultLike {
    readonly objects: readonly R2ObjectSummaryLike[];
    readonly delimitedPrefixes?: readonly string[];
}

interface R2ObjectBodyLike extends R2ObjectSummaryLike {
    readonly body: ReadableStream | null;
    readonly httpEtag?: string;
}

interface R2BucketLike {
    list(options?: { prefix?: string; delimiter?: string; limit?: number }): Promise<R2ListResultLike>;
    get(key: string): Promise<R2ObjectBodyLike | null>;
    head(key: string): Promise<R2ObjectSummaryLike | null>;
    put(
        key: string,
        value: ArrayBuffer | Uint8Array | ReadableStream,
        options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
    ): Promise<R2ObjectSummaryLike | null>;
}

interface FetcherLike {
    fetch(request: Request): Promise<Response>;
}

export interface KolmoSiteEnv {
    readonly ASSETS: FetcherLike;
    readonly KOLMO_ASSETS: R2BucketLike;
    readonly KHR3_ASSETS: R2BucketLike;
    readonly KolmoRoom?: unknown;
}

const MAX_GLB_BYTES = 25 * 1024 * 1024;
const GLTF_MAGIC = 0x46546c67; // "glTF" little-endian

const CORS_HEADERS: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function sanitizePrefix(raw: string): string {
    const trimmed = raw.trim().replace(/^\/+/, "");
    if (!trimmed || trimmed.includes("..")) return "";
    return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

function sanitizeAssetKey(raw: string): string | null {
    let decoded = raw;
    try {
        decoded = decodeURIComponent(raw);
    } catch {
        return null;
    }
    const key = decoded.trim().replace(/^\/+/, "");
    if (!key || key.includes("..") || key.includes("\\") || !/^[a-zA-Z0-9_./-]+$/.test(key)) {
        return null;
    }
    if (!/\.glb$/i.test(key)) {
        return null;
    }
    return key;
}

function jsonResponse(payload: unknown, status = 200): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
    });
}

async function handleTree(url: URL, env: KolmoSiteEnv): Promise<Response> {
    const rawPrefix = url.searchParams.get("prefix") ?? "";
    const prefix = rawPrefix.trim() ? sanitizePrefix(rawPrefix) : "";

    const [kolmoList, khrList] = await Promise.all([
        env.KOLMO_ASSETS.list({ prefix, delimiter: "/", limit: 500 }),
        env.KHR3_ASSETS.list({ prefix, delimiter: "/", limit: 500 }),
    ]);

    const folderSet = new Set<string>();
    for (const p of kolmoList.delimitedPrefixes ?? []) folderSet.add(p);
    for (const p of khrList.delimitedPrefixes ?? []) folderSet.add(p);

    const itemMap = new Map<
        string,
        { key: string; size: number; etag?: string; uploaded?: string; url: string }
    >();
    // KHR3_ASSETS first so KOLMO_ASSETS overrides same-key saves
    for (const obj of khrList.objects) {
        if (!/\.glb$/i.test(obj.key)) continue;
        itemMap.set(obj.key, {
            key: obj.key,
            size: obj.size,
            etag: obj.etag,
            uploaded: obj.uploaded?.toISOString(),
            url: `/assets/${obj.key}`,
        });
    }
    for (const obj of kolmoList.objects) {
        if (!/\.glb$/i.test(obj.key)) continue;
        itemMap.set(obj.key, {
            key: obj.key,
            size: obj.size,
            etag: obj.etag,
            uploaded: obj.uploaded?.toISOString(),
            url: `/assets/${obj.key}`,
        });
    }

    const folders = [...folderSet].sort();
    const items = [...itemMap.values()].sort((a, b) => a.key.localeCompare(b.key));
    return jsonResponse({ prefix, folders, items });
}

async function handleGetAsset(key: string, method: string, env: KolmoSiteEnv): Promise<Response> {
    if (method === "HEAD") {
        const meta = (await env.KOLMO_ASSETS.head(key)) ?? (await env.KHR3_ASSETS.head(key));
        if (!meta) return jsonResponse({ error: "Asset not found", key }, 404);
        return new Response(null, {
            status: 200,
            headers: {
                ...CORS_HEADERS,
                "Content-Type": "model/gltf-binary",
                "Content-Length": String(meta.size),
                "Cache-Control": "public, max-age=3600",
            },
        });
    }

    const obj = (await env.KOLMO_ASSETS.get(key)) ?? (await env.KHR3_ASSETS.get(key));
    if (!obj || !obj.body) {
        return jsonResponse({ error: "Asset not found", key }, 404);
    }
    return new Response(obj.body, {
        status: 200,
        headers: {
            ...CORS_HEADERS,
            "Content-Type": "model/gltf-binary",
            "Content-Length": String(obj.size),
            ...(obj.httpEtag ? { ETag: obj.httpEtag } : {}),
            "Cache-Control": "public, max-age=3600",
        },
    });
}

async function handlePutAsset(key: string, request: Request, env: KolmoSiteEnv): Promise<Response> {
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_GLB_BYTES) {
        return jsonResponse({ error: "GLB exceeds 25 MiB limit" }, 413);
    }

    const bytes = await request.arrayBuffer();
    if (bytes.byteLength < 20) {
        return jsonResponse({ error: "Invalid GLB header (< 20 bytes)" }, 400);
    }
    if (bytes.byteLength > MAX_GLB_BYTES) {
        return jsonResponse({ error: "GLB exceeds 25 MiB limit" }, 413);
    }

    const view = new DataView(bytes);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    if (magic !== GLTF_MAGIC || version !== 2) {
        return jsonResponse({ error: "Payload must be binary glTF 2.0 (.glb)" }, 400);
    }

    await env.KOLMO_ASSETS.put(key, bytes, {
        httpMetadata: {
            contentType: "model/gltf-binary",
            cacheControl: "public, max-age=3600",
        },
    });

    return jsonResponse({
        ok: true,
        key,
        size: bytes.byteLength,
        url: `/assets/${key}`,
    });
}

const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#090d16"/>
  <polygon points="88,108 336,108 424,256 336,404 88,404 168,256" fill="#f59e0b"/>
  <polygon points="172,176 304,176 352,256 304,336 172,336 212,256" fill="#090d16"/>
  <polygon points="224,214 286,214 310,256 286,298 224,298 244,256" fill="#38bdf8"/>
</svg>`;

const WEB_APP_MANIFEST = JSON.stringify({
    name: "Kolmo",
    short_name: "Kolmo",
    description: "3D physics sandbox with procedural vehicles, C12 worlds, and live Toolgun.",
    start_url: "/?play=road",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#090b0f",
    theme_color: "#090b0f",
    icons: [
        {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
        },
    ],
});

export default {
    async fetch(request: Request, env: KolmoSiteEnv): Promise<Response> {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }

        const url = new URL(request.url);
        const path = url.pathname;

        if (path.startsWith("/parties/")) {
            const partyRes = await routeKolmoPartyRequest(request, env as unknown as Record<string, unknown>);
            if (partyRes) {
                return partyRes;
            }
        }

        if (path === "/manifest.webmanifest") {
            return new Response(WEB_APP_MANIFEST, {
                status: 200,
                headers: {
                    ...CORS_HEADERS,
                    "Content-Type": "application/manifest+json; charset=utf-8",
                    "Cache-Control": "public, max-age=3600",
                },
            });
        }

        if (path === "/icon.svg") {
            return new Response(APP_ICON_SVG, {
                status: 200,
                headers: {
                    ...CORS_HEADERS,
                    "Content-Type": "image/svg+xml; charset=utf-8",
                    "Cache-Control": "public, max-age=86400",
                },
            });
        }

        if (path === "/api/health") {
            return jsonResponse({
                ok: true,
                service: "kolmo",
                engine: `${pkg.name}@${pkg.version}`,
            });
        }

        if ((path === "/api/assets/tree" || path === "/api/tree") && request.method === "GET") {
            return handleTree(url, env);
        }

        if (path.startsWith("/api/assets/") && path !== "/api/assets/tree") {
            const rawKey = path.slice("/api/assets/".length);
            const cleanKey = sanitizeAssetKey(rawKey);
            if (!cleanKey) {
                return jsonResponse({ error: "Invalid .glb asset key" }, 400);
            }
            if (request.method === "PUT") {
                return handlePutAsset(cleanKey, request, env);
            }
            if (request.method === "GET" || request.method === "HEAD") {
                return handleGetAsset(cleanKey, request.method, env);
            }
            return jsonResponse({ error: "Method not allowed" }, 405);
        }

        if (path.startsWith("/assets/")) {
            const rawKey = path.slice("/assets/".length);
            const cleanKey = sanitizeAssetKey(rawKey);
            if (cleanKey && (request.method === "GET" || request.method === "HEAD")) {
                const r2Res = await handleGetAsset(cleanKey, request.method, env);
                if (r2Res.status !== 404) {
                    return r2Res;
                }
            }
        }

        return env.ASSETS.fetch(request);
    },
};
