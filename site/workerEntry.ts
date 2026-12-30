export { WorkshopProject } from "./workshopProject.ts";
import { workshopRoute } from "./workshopRoute.ts";
import { normalizeR2Prefix, isHiddenMarker, toVaultEntry, readVaultTree } from "./vaultTree.ts";
import { gateUpload } from "./assetAdmission.ts";
import { WORKSTATIONS } from "../src/workstation.ts";
import { KolmoRoom, routeKolmoPartyRequest } from "../src/net/roomServer.ts";

export { KolmoRoom };

interface Env {
  ASSETS: Fetcher;
  WorkshopProject: DurableObjectNamespace;
  KOLMO_ASSETS?: R2Bucket;
  KOLMO_ADMIN_TOKEN?: string;
}

const VERSION = "0.32.0";

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function notFound(path: string): Response {
  return json({ ok: false, error: "not_found", path }, 404);
}

function normalizeR2Key(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw.trim());
  } catch {
    return null;
  }
  const clean = decoded.replace(/^\/+/, "");
  if (!clean || clean.endsWith("/") || clean.includes("..") || clean.includes("//") || /[\x00-\x1f\x7f\\?#]/.test(clean)) {
    return null;
  }
  if (clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) return null;
  return clean;
}

async function requireAdminAuth(request: Request, env: Env): Promise<Response | null> {
  const expected = env.KOLMO_ADMIN_TOKEN?.trim();
  if (!expected) {
    return json({ ok: false, error: "admin_token_not_configured" }, 503);
  }
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const encoder = new TextEncoder();
  const [actualHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(token)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean;
  };
  if (!subtle.timingSafeEqual(actualHash, expectedHash)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  return null;
}

async function listAllObjects(bucket: R2Bucket, prefix = ""): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: prefix || undefined, cursor, limit: 1000 });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

interface ManifestCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
}

function manifestCache(): ManifestCache | undefined {
  return (globalThis.caches as CacheStorage & { default?: ManifestCache } | undefined)?.default;
}

function manifestCacheKey(request: Request): Request {
  return new Request(new URL("/assets/manifest.json", request.url).href);
}

/** Routes the Worker owns. Everything else falls through to static assets and the SPA. */
export async function handleWorkerRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/mcp" || path === "/api/workshop" || path.startsWith("/api/workshop/"))
    return workshopRoute(request,env.WorkshopProject);

  if (path === "/api" || path.startsWith("/api/")) {
    if (path === "/api/health" && (request.method === "GET" || request.method === "HEAD")) {
      return json({ ok: true, name: "kolmo", version: VERSION, r2: Boolean(env.KOLMO_ASSETS), stations:Object.keys(WORKSTATIONS) });
    }
    if (path === "/api/tree" && request.method === "GET") {
      return readVaultTree(env.KOLMO_ASSETS, url.searchParams.get("prefix") ?? "", url.searchParams.get("cursor") ?? undefined);
    }
    return notFound(path);
  }

  if (path.startsWith("/parties/")) {
    const partyResponse = await routeKolmoPartyRequest(request, env as unknown as Record<string, unknown>);
    return partyResponse ?? notFound(path);
  }

  if (path.startsWith("/admin/")) {
    const denied = await requireAdminAuth(request, env);
    if (denied) return denied;
    if (!env.KOLMO_ASSETS) return json({ ok: false, error: "r2_not_bound" }, 503);

    if (path.startsWith("/admin/assets/")) {
      const key = normalizeR2Key(path.slice("/admin/assets/".length));
      if (!key) return json({ ok: false, error: "invalid_key" }, 400);
      if (request.method === "PUT") {
        const contentType = request.headers.get("content-type") ?? "application/octet-stream";
        if (!request.body) return json({ ok: false, error: "missing_body" }, 400);
        if (key === "manifest.json") return json({error:"generated_manifest"},409);
        let data: ReadableStream | ArrayBuffer = request.body;
        let admission;
        if (/\.(glb|vrm)$/i.test(key)) {
          try {
            const checked = await gateUpload(await request.arrayBuffer());
            data = checked.glb;
            admission = checked.report;
          } catch (error) {
            return json({ok:false,error:String(error)},422);
          }
        }
        const obj = await env.KOLMO_ASSETS.put(key, data, {
          httpMetadata: { contentType: admission ? "model/gltf-binary" : contentType },
          customMetadata: admission ? {kind:admission.kind,sha256:admission.digest} : undefined,
        });
        await manifestCache()?.delete(manifestCacheKey(request));
        return json({ ok: true, key, admission, size: obj?.size, etag: obj?.httpEtag }, 201);
      }
      if (request.method === "DELETE") {
        await env.KOLMO_ASSETS.delete(key);
        await manifestCache()?.delete(manifestCacheKey(request));
        return json({ ok: true, key });
      }
      return json({ ok: false, error: "method_not_allowed" }, 405);
    }

    if (path === "/admin/rename" && request.method === "POST") {
      const payload = (await request.json().catch(() => null)) as { from?: string; to?: string; overwrite?: boolean } | null;
      const from = payload?.from ? normalizeR2Key(payload.from) : null;
      const to = payload?.to ? normalizeR2Key(payload.to) : null;
      if (!from || !to || from === to) return json({ ok: false, error: "invalid_rename" }, 400);
      if (to === "manifest.json") return json({error:"generated_manifest"},409);
      if (!payload?.overwrite) {
        const existing = await env.KOLMO_ASSETS.head(to);
        if (existing) return json({ ok: false, error: "destination_exists", to }, 409);
      }
      const src = await env.KOLMO_ASSETS.get(from);
      if (!src) return json({ ok: false, error: "source_not_found", from }, 404);
      if (/\.(glb|vrm)$/i.test(to)) {
        try {
          const {glb, report} = await gateUpload(await src.arrayBuffer());
          if (report.scaleApplied !== 1 || src.size !== glb.byteLength)
            return json({error:"import_before_renaming"},422);
          await env.KOLMO_ASSETS.put(to,glb,{httpMetadata:{contentType:"model/gltf-binary"},
            customMetadata:{...src.customMetadata,kind:report.kind,sha256:report.digest}});
        } catch(error) { return json({error:String(error)},422); }
      } else await env.KOLMO_ASSETS.put(to, src.body, { httpMetadata: src.httpMetadata, customMetadata: src.customMetadata });
      await env.KOLMO_ASSETS.delete(from);
      await manifestCache()?.delete(manifestCacheKey(request));
      return json({ ok: true, from, to });
    }

    if (path === "/admin/folders" && request.method === "POST") {
      const payload = (await request.json().catch(() => null)) as { prefix?: string } | null;
      const prefix = payload?.prefix ? normalizeR2Prefix(payload.prefix) : null;
      if (!prefix) return json({ ok: false, error: "invalid_prefix" }, 400);
      await env.KOLMO_ASSETS.put(prefix, new Uint8Array(0), { httpMetadata: { contentType: "application/x-directory" } });
      await manifestCache()?.delete(manifestCacheKey(request));
      return json({ ok: true, prefix }, 201);
    }

    return notFound(path);
  }

  if (path.startsWith("/assets/")) {
    const rawKey = path.slice("/assets/".length);
    const key = normalizeR2Key(rawKey);
    if (!key) return notFound(path);
    if (!env.KOLMO_ASSETS) return json({ok:false,error:"r2_not_bound"},503);

    if (key === "manifest.json" && (request.method === "GET" || request.method === "HEAD")) {
      const cache = manifestCache();
      const cacheKey = manifestCacheKey(request);
      const cached = await cache?.match(cacheKey);
      if (cached) return request.method === "HEAD" ? new Response(null, cached) : cached;
      {
        const objects = (await listAllObjects(env.KOLMO_ASSETS)).filter((obj) => !isHiddenMarker(obj.key) && obj.key !== "manifest.json");
        const assets = objects.map(toVaultEntry);
        const categories: Record<string, ReturnType<typeof toVaultEntry>[]> = Object.create(null);
        for (const entry of assets) {
          if (!entry.category) continue;
          (categories[entry.category] ??= []).push(entry);
        }
        const response = json({ count: assets.length, assets, categories }, 200, {
          "cache-control": "public, max-age=60",
        });
        await cache?.put(cacheKey, response.clone());
        return request.method === "HEAD" ? new Response(null, response) : response;
      }
    }

    const object = await env.KOLMO_ASSETS.get(key);
    if (!object) return notFound(path);
    const expected = request.headers.get("if-match");
    if (expected && expected !== "*" && expected !== object.httpEtag) {
      await object.body.cancel();
      return json({error:"asset_revision_changed"}, 412);
    }
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("etag", object.httpEtag);
    if (!headers.has("cache-control")) headers.set("cache-control", "public, max-age=0, must-revalidate");
    return new Response(request.method === "HEAD" ? null : object.body, { headers });
  }

  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (await handleWorkerRequest(request, env)) ?? env.ASSETS.fetch(request);
  },
};
