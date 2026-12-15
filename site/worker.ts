import pkg from "../package.json";

export interface KolmoPartyRouter {
    (request: Request, env: Record<string, unknown>): Promise<Response | null>;
}

interface R2ObjectSummaryLike {
    readonly key: string;
    readonly size: number;
    readonly etag?: string;
    readonly httpEtag?: string;
    readonly uploaded?: Date;
}

interface R2ListResultLike {
    readonly objects: readonly R2ObjectSummaryLike[];
    readonly delimitedPrefixes?: readonly string[];
    readonly truncated?: boolean;
    readonly cursor?: string;
}

interface R2ObjectBodyLike extends R2ObjectSummaryLike {
    readonly body: ReadableStream | null;
    readonly httpEtag?: string;
}

interface R2BucketLike {
    list(options?: { prefix?: string; delimiter?: string; limit?: number; cursor?: string }): Promise<R2ListResultLike>;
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
    readonly KolmoRoom?: unknown;
    readonly KOLMO_UPLOAD_TOKEN?: string;
    readonly KOLMO_ALLOWED_ORIGINS?: string;
}

const MAX_GLB_BYTES = 25 * 1024 * 1024;
const MAX_KEY_BYTES = 512;
const GLTF_MAGIC = 0x46546c67; // "glTF" little-endian
const GLTF_CHUNK_JSON = 0x4e4f534a; // "JSON" little-endian
const SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const ALLOWED_GLB_CONTENT_TYPES = new Set(["model/gltf-binary", "application/octet-stream"]);

const READ_CORS_HEADERS: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
};

const TEXT_ENCODER = new TextEncoder();

function parseAllowedOrigins(env: KolmoSiteEnv): Set<string> | null {
    const raw = env.KOLMO_ALLOWED_ORIGINS?.trim();
    if (!raw) return null;
    const set = new Set<string>();
    for (const part of raw.split(",")) {
        const origin = part.trim().replace(/\/+$/, "");
        if (origin) set.add(origin);
    }
    return set.size > 0 ? set : null;
}

function resolveWriteCorsHeaders(request: Request, env: KolmoSiteEnv): { headers: Record<string, string>; originAllowed: boolean } {
    const allowed = parseAllowedOrigins(env);
    const origin = request.headers.get("Origin")?.trim().replace(/\/+$/, "");
    if (!allowed) {
        return {
            originAllowed: true,
            headers: {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, HEAD, PUT, OPTIONS",
                "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
            },
        };
    }
    if (!origin) {
        return {
            originAllowed: true,
            headers: {
                "Access-Control-Allow-Methods": "GET, HEAD, PUT, OPTIONS",
                "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
                Vary: "Origin",
            },
        };
    }
    if (allowed.has(origin)) {
        return {
            originAllowed: true,
            headers: {
                "Access-Control-Allow-Origin": origin,
                "Access-Control-Allow-Methods": "GET, HEAD, PUT, OPTIONS",
                "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
                Vary: "Origin",
            },
        };
    }
    return {
        originAllowed: false,
        headers: {
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
            Vary: "Origin",
        },
    };
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
    const [ha, hb] = await Promise.all([
        crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(a)),
        crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(b)),
    ]);
    const va = new Uint8Array(ha);
    const vb = new Uint8Array(hb);
    let diff = a.length ^ b.length;
    for (let i = 0; i < va.length; i++) {
        diff |= va[i]! ^ vb[i]!;
    }
    return diff === 0;
}

function decodeIteratively(raw: string): string | null {
    let cur = raw;
    for (let i = 0; i < 4; i++) {
        let next: string;
        try {
            next = decodeURIComponent(cur);
        } catch {
            return null;
        }
        if (next === cur) return cur;
        cur = next;
    }
    // Still decoding after 4 rounds indicates nested obfuscation
    try {
        if (decodeURIComponent(cur) !== cur) return null;
    } catch {
        return null;
    }
    return cur;
}

export function sanitizePrefix(raw: string): string | null {
    const decoded = decodeIteratively(raw);
    if (decoded === null) return null;
    const trimmed = decoded.trim();
    if (!trimmed) return "";
    if (TEXT_ENCODER.encode(trimmed).byteLength > MAX_KEY_BYTES) return null;
    if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\") || trimmed.includes("//")) {
        return null;
    }
    const stripped = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!stripped) return "";
    const segments = stripped.split("/");
    for (const seg of segments) {
        if (!seg || seg === "." || seg === ".." || !SEGMENT_RE.test(seg)) {
            return null;
        }
    }
    return `${segments.join("/")}/`;
}

export function sanitizeAssetKey(raw: string): string | null {
    const decoded = decodeIteratively(raw);
    if (decoded === null) return null;
    const trimmed = decoded.trim();
    if (!trimmed || TEXT_ENCODER.encode(trimmed).byteLength > MAX_KEY_BYTES) return null;
    if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\") || trimmed.includes("//")) {
        return null;
    }
    const key = trimmed.replace(/^\/+/, "");
    if (!key || key.endsWith("/")) return null;
    const segments = key.split("/");
    for (const seg of segments) {
        if (!seg || seg === "." || seg === ".." || !SEGMENT_RE.test(seg)) {
            return null;
        }
    }
    const normalized = segments.join("/");
    if (!/\.glb$/i.test(normalized)) {
        return null;
    }
    return normalized;
}

function jsonResponse(
    payload: unknown,
    status = 200,
    extraHeaders?: Record<string, string>,
    headOnly = false,
): Response {
    const bodyText = JSON.stringify(payload);
    return new Response(headOnly ? null : bodyText, {
        status,
        headers: {
            ...READ_CORS_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(TEXT_ENCODER.encode(bodyText).byteLength),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            ...extraHeaders,
        },
    });
}

function normalizeEtag(tag: string): string {
    return tag.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "");
}

function matchesIfNoneMatch(ifNoneMatch: string | null, etag: string | undefined): boolean {
    if (!ifNoneMatch || !etag) return false;
    const target = normalizeEtag(etag);
    if (!target) return false;
    for (const part of ifNoneMatch.split(",")) {
        const candidate = part.trim();
        if (candidate === "*" || normalizeEtag(candidate) === target) {
            return true;
        }
    }
    return false;
}

async function handleTree(url: URL, env: KolmoSiteEnv, headOnly = false): Promise<Response> {
    const rawPrefix = url.searchParams.get("prefix") ?? "";
    const prefix = sanitizePrefix(rawPrefix);
    if (prefix === null) {
        return jsonResponse({ error: "Invalid asset prefix" }, 400, undefined, headOnly);
    }
    const rawCursor = url.searchParams.get("cursor")?.trim();
    const cursor = rawCursor && rawCursor.length <= 1024 ? rawCursor : undefined;

    const kolmoList = await env.KOLMO_ASSETS.list({
        prefix,
        delimiter: "/",
        limit: 500,
        ...(cursor ? { cursor } : {}),
    });
    const folders = [...new Set(kolmoList.delimitedPrefixes ?? [])].sort();
    const items = kolmoList.objects
        .filter((obj) => /\.glb$/i.test(obj.key))
        .map((obj) => ({
            key: obj.key,
            size: obj.size,
            etag: obj.etag,
            uploaded: obj.uploaded?.toISOString(),
            url: `/assets/${obj.key}`,
        }))
        .sort((a, b) => a.key.localeCompare(b.key));

    return jsonResponse(
        {
            prefix,
            folders,
            items,
            truncated: Boolean(kolmoList.truncated),
            ...(kolmoList.cursor ? { cursor: kolmoList.cursor } : {}),
        },
        200,
        undefined,
        headOnly,
    );
}

async function handleGetAsset(key: string, request: Request, env: KolmoSiteEnv): Promise<Response> {
    const ifNoneMatch = request.headers.get("If-None-Match");
    if (request.method === "HEAD") {
        const meta = await env.KOLMO_ASSETS.head(key);
        if (!meta) return jsonResponse({ error: "Asset not found", key }, 404, undefined, true);
        const etag = meta.httpEtag ?? (meta.etag ? `"${meta.etag}"` : undefined);
        if (matchesIfNoneMatch(ifNoneMatch, etag)) {
            return new Response(null, {
                status: 304,
                headers: {
                    ...READ_CORS_HEADERS,
                    ...(etag ? { ETag: etag } : {}),
                    "Cache-Control": "public, max-age=3600",
                    "X-Content-Type-Options": "nosniff",
                },
            });
        }
        return new Response(null, {
            status: 200,
            headers: {
                ...READ_CORS_HEADERS,
                "Content-Type": "model/gltf-binary",
                "Content-Length": String(meta.size),
                ...(etag ? { ETag: etag } : {}),
                "Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
            },
        });
    }

    const obj = await env.KOLMO_ASSETS.get(key);
    if (!obj || !obj.body) {
        return jsonResponse({ error: "Asset not found", key }, 404);
    }
    const etag = obj.httpEtag ?? (obj.etag ? `"${obj.etag}"` : undefined);
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
        try {
            await obj.body.cancel();
        } catch {
            // ignore cancel error on unread stream
        }
        return new Response(null, {
            status: 304,
            headers: {
                ...READ_CORS_HEADERS,
                ...(etag ? { ETag: etag } : {}),
                "Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
            },
        });
    }
    return new Response(obj.body, {
        status: 200,
        headers: {
            ...READ_CORS_HEADERS,
            "Content-Type": "model/gltf-binary",
            "Content-Length": String(obj.size),
            ...(etag ? { ETag: etag } : {}),
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array | "too_large"> {
    const body = request.body;
    if (!body) return new Uint8Array(0);
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                try {
                    await reader.cancel();
                } catch {
                    // ignore stream cancel error
                }
                return "too_large";
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

async function handlePutAsset(key: string, request: Request, env: KolmoSiteEnv): Promise<Response> {
    const { headers: writeCors, originAllowed } = resolveWriteCorsHeaders(request, env);
    if (!originAllowed) {
        return jsonResponse({ error: "Origin not allowed" }, 403, writeCors);
    }

    const expectedToken = env.KOLMO_UPLOAD_TOKEN?.trim();
    if (expectedToken) {
        const auth = request.headers.get("Authorization") ?? "";
        const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
        const providedToken = match?.[1];
        if (!providedToken || !(await constantTimeEqual(providedToken, expectedToken))) {
            return jsonResponse({ error: "Unauthorized upload" }, 401, {
                ...writeCors,
                "WWW-Authenticate": 'Bearer realm="kolmo-vault"',
            });
        }
    }

    const rawContentType = request.headers.get("Content-Type")?.trim();
    if (rawContentType) {
        const mediaType = rawContentType.split(";")[0]!.trim().toLowerCase();
        if (!ALLOWED_GLB_CONTENT_TYPES.has(mediaType)) {
            return jsonResponse(
                { error: `Unsupported Content-Type "${mediaType}"; expected model/gltf-binary or application/octet-stream` },
                415,
                writeCors,
            );
        }
    }

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > MAX_GLB_BYTES) {
            return jsonResponse({ error: "GLB exceeds 25 MiB limit" }, 413, writeCors);
        }
    }

    const bodyResult = await readBoundedBody(request, MAX_GLB_BYTES);
    if (bodyResult === "too_large") {
        return jsonResponse({ error: "GLB exceeds 25 MiB limit" }, 413, writeCors);
    }
    const bytes = bodyResult;
    if (bytes.byteLength < 20) {
        return jsonResponse({ error: "Invalid GLB header (< 20 bytes)" }, 400, writeCors);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    const declaredLength = view.getUint32(8, true);
    const chunk0Length = view.getUint32(12, true);
    const chunk0Type = view.getUint32(16, true);
    if (
        magic !== GLTF_MAGIC ||
        version !== 2 ||
        declaredLength !== bytes.byteLength ||
        chunk0Type !== GLTF_CHUNK_JSON ||
        chunk0Length === 0 ||
        20 + chunk0Length > bytes.byteLength
    ) {
        return jsonResponse({ error: "Payload must be valid binary glTF 2.0 (.glb)" }, 400, writeCors);
    }

    await env.KOLMO_ASSETS.put(key, bytes, {
        httpMetadata: {
            contentType: "model/gltf-binary",
            cacheControl: "public, max-age=3600",
        },
    });

    return jsonResponse(
        {
            ok: true,
            key,
            size: bytes.byteLength,
            url: `/assets/${key}`,
        },
        200,
        writeCors,
    );
}

const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#090d16"/>
  <polygon points="88,108 336,108 424,256 336,404 88,404 168,256" fill="#f59e0b"/>
  <polygon points="172,176 304,176 352,256 304,336 172,336 212,256" fill="#090d16"/>
  <polygon points="224,214 286,214 310,256 286,298 224,298 244,256" fill="#38bdf8"/>
</svg>`;

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
    const chunk = new Uint8Array(12 + data.length);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, data.length, false);
    chunk[4] = type.charCodeAt(0);
    chunk[5] = type.charCodeAt(1);
    chunk[6] = type.charCodeAt(2);
    chunk[7] = type.charCodeAt(3);
    chunk.set(data, 8);
    view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)), false);
    return chunk;
}

function pointInPolygon(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i]!;
        const [xj, yj] = poly[j]!;
        const intersects = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        if (intersects) inside = !inside;
    }
    return inside;
}

const OUTER_CHEVRON: readonly (readonly [number, number])[] = [
    [88, 108],
    [336, 108],
    [424, 256],
    [336, 404],
    [88, 404],
    [168, 256],
];
const CUTOUT_CHEVRON: readonly (readonly [number, number])[] = [
    [172, 176],
    [304, 176],
    [352, 256],
    [304, 336],
    [172, 336],
    [212, 256],
];
const INNER_CHEVRON: readonly (readonly [number, number])[] = [
    [224, 214],
    [286, 214],
    [310, 256],
    [286, 298],
    [224, 298],
    [244, 256],
];

const iconPngCache = new Map<number, Promise<Uint8Array>>();

async function generateKolmoPngIcon(size: number): Promise<Uint8Array> {
    // 2-bit indexed palette PNG: 0=#090d16, 1=#f59e0b, 2=#38bdf8
    const rowBytes = Math.ceil(size / 4);
    const raw = new Uint8Array((1 + rowBytes) * size);
    const scale = 512 / size;
    for (let y = 0; y < size; y++) {
        const sy = (y + 0.5) * scale;
        const rowOffset = y * (1 + rowBytes);
        raw[rowOffset] = 0; // filter None
        for (let x = 0; x < size; x++) {
            const sx = (x + 0.5) * scale;
            let idx = 0;
            if (pointInPolygon(sx, sy, INNER_CHEVRON)) {
                idx = 2;
            } else if (pointInPolygon(sx, sy, OUTER_CHEVRON) && !pointInPolygon(sx, sy, CUTOUT_CHEVRON)) {
                idx = 1;
            }
            const byteIdx = rowOffset + 1 + (x >> 2);
            const shift = (3 - (x & 3)) * 2;
            raw[byteIdx] = (raw[byteIdx] ?? 0) | (idx << shift);
        }
    }

    const cs = new CompressionStream("deflate");
    const writer = cs.writable.getWriter();
    const writeDone = (async () => {
        await writer.write(raw);
        await writer.close();
    })();
    const [compressed] = await Promise.all([
        new Response(cs.readable).arrayBuffer().then((buf) => new Uint8Array(buf)),
        writeDone,
    ]);

    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, size, false);
    ihdrView.setUint32(4, size, false);
    ihdr[8] = 2; // bit depth 2
    ihdr[9] = 3; // indexed color
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const plte = new Uint8Array([
        0x09, 0x0d, 0x16, // 0: bg
        0xf5, 0x9e, 0x0b, // 1: amber
        0x38, 0xbd, 0xf8, // 2: sky
        0x09, 0x0d, 0x16, // 3: unused
    ]);

    const chunks = [
        PNG_SIGNATURE,
        makePngChunk("IHDR", ihdr),
        makePngChunk("PLTE", plte),
        makePngChunk("IDAT", compressed),
        makePngChunk("IEND", new Uint8Array(0)),
    ];
    let total = 0;
    for (const c of chunks) total += c.length;
    const png = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
        png.set(c, off);
        off += c.length;
    }
    return png;
}

function getKolmoPngIcon(size: number): Promise<Uint8Array> {
    let cached = iconPngCache.get(size);
    if (!cached) {
        cached = generateKolmoPngIcon(size).catch((err) => {
            if (iconPngCache.get(size) === cached) {
                iconPngCache.delete(size);
            }
            throw err;
        });
        iconPngCache.set(size, cached);
    }
    return cached;
}

const PNG_ICON_ROUTES: Record<string, number> = {
    "/icon-180.png": 180,
    "/icon-192.png": 192,
    "/icon-512.png": 512,
};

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
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
        },
        {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
        },
        {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
        },
    ],
});

export async function handleKolmoSiteRequest(
    request: Request,
    env: KolmoSiteEnv,
    partyRouter?: KolmoPartyRouter,
): Promise<Response> {
    if (request.method === "OPTIONS") {
        const reqMethod = request.headers.get("Access-Control-Request-Method")?.toUpperCase();
        const headers =
            reqMethod === "PUT" ? resolveWriteCorsHeaders(request, env).headers : READ_CORS_HEADERS;
        return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/parties/") && partyRouter) {
        const partyRes = await partyRouter(request, env as unknown as Record<string, unknown>);
        if (partyRes) {
            return partyRes;
        }
    }

    if (path === "/wheel-lab" || path === "/wheel-lab/") {
        const rewriteUrl = new URL("/wheel-lab.html", url.origin);
        rewriteUrl.search = url.search;
        return env.ASSETS.fetch(new Request(rewriteUrl.toString(), request));
    }

    if (path === "/manifest.webmanifest") {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return jsonResponse({ error: "Method not allowed" }, 405);
        }
        return new Response(request.method === "HEAD" ? null : WEB_APP_MANIFEST, {
            status: 200,
            headers: {
                ...READ_CORS_HEADERS,
                "Content-Type": "application/manifest+json; charset=utf-8",
                "Content-Length": String(TEXT_ENCODER.encode(WEB_APP_MANIFEST).byteLength),
                "Cache-Control": "public, max-age=3600",
                "X-Content-Type-Options": "nosniff",
            },
        });
    }

    if (path === "/icon.svg") {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return jsonResponse({ error: "Method not allowed" }, 405);
        }
        return new Response(request.method === "HEAD" ? null : APP_ICON_SVG, {
            status: 200,
            headers: {
                ...READ_CORS_HEADERS,
                "Content-Type": "image/svg+xml; charset=utf-8",
                "Content-Length": String(TEXT_ENCODER.encode(APP_ICON_SVG).byteLength),
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
            },
        });
    }

    const pngSize = PNG_ICON_ROUTES[path];
    if (pngSize !== undefined) {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const png = await getKolmoPngIcon(pngSize);
        return new Response(request.method === "HEAD" ? null : (png as BodyInit), {
            status: 200,
            headers: {
                ...READ_CORS_HEADERS,
                "Content-Type": "image/png",
                "Content-Length": String(png.byteLength),
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
            },
        });
    }

    if (path === "/api/health") {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return jsonResponse({ error: "Method not allowed" }, 405);
        }
        return jsonResponse(
            {
                ok: true,
                service: "kolmo",
                engine: `${pkg.name}@${pkg.version}`,
            },
            200,
            undefined,
            request.method === "HEAD",
        );
    }

    if (path === "/api/assets/tree" || path === "/api/tree") {
        if (request.method === "GET" || request.method === "HEAD") {
            return handleTree(url, env, request.method === "HEAD");
        }
        return jsonResponse({ error: "Method not allowed" }, 405);
    }

    if (path.startsWith("/api/assets/") && path !== "/api/assets/tree") {
        const headOnly = request.method === "HEAD";
        const rawKey = path.slice("/api/assets/".length);
        const cleanKey = sanitizeAssetKey(rawKey);
        if (!cleanKey) {
            return jsonResponse({ error: "Invalid .glb asset key" }, 400, undefined, headOnly);
        }
        if (request.method === "PUT") {
            return handlePutAsset(cleanKey, request, env);
        }
        if (request.method === "GET" || headOnly) {
            return handleGetAsset(cleanKey, request, env);
        }
        return jsonResponse({ error: "Method not allowed" }, 405, undefined, headOnly);
    }

    if (path.startsWith("/assets/")) {
        const rawKey = path.slice("/assets/".length);
        const cleanKey = sanitizeAssetKey(rawKey);
        if (cleanKey && (request.method === "GET" || request.method === "HEAD")) {
            const r2Res = await handleGetAsset(cleanKey, request, env);
            if (r2Res.status !== 404) {
                return r2Res;
            }
        }
    }

    return env.ASSETS.fetch(request);
}
