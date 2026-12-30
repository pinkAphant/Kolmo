export function normalizeR2Prefix(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw.trim());
  } catch {
    return null;
  }
  if (!decoded) return "";
  if (/[\x00-\x1f\x7f\\?#]/.test(decoded) || decoded.includes("..") || decoded.includes("//")) return null;
  const clean = decoded.replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  if (clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) return null;
  return `${clean}/`;
}

export function isHiddenMarker(key: string): boolean {
  return key.endsWith("/") || key.endsWith("/.keep") || key === ".keep";
}

export function toVaultEntry(obj: R2Object) {
  const rawParts = obj.key.split("/").filter(Boolean);
  // Strip legacy "assets/glb/" wrapper so domain & archetype reflect the real asset taxonomy
  const parts =
    rawParts[0] === "assets" && rawParts[1] === "glb"
      ? rawParts.slice(2)
      : rawParts[0] === "assets"
        ? rawParts.slice(1)
        : rawParts;
  const category = parts.length >= 2 ? parts[0] : rawParts.length >= 2 ? rawParts[0] : undefined;
  const archetype = parts.length >= 3 ? parts[1] : undefined;
  return {
    key: obj.key,
    url: `/assets/${rawParts.map(encodeURIComponent).join("/")}`,
    size: obj.size,
    etag: obj.httpEtag,
    uploaded: obj.uploaded.toISOString(),
    contentType: obj.httpMetadata?.contentType,
    ...(category ? { category, domain: category } : {}),
    ...(archetype ? { archetype } : {}),
  };
}

/** One paginated, read-only Vault listing for both the browser and Workshop MCP. */
export async function readVaultTree(bucket: R2Bucket | undefined, rawPrefix = "", cursor?: string): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!bucket) return reply({ ok: false, error: "r2_not_bound" }, 503);
  const prefix = normalizeR2Prefix(rawPrefix);
  if (prefix === null) return reply({ ok: false, error: "invalid_prefix" }, 400);
  const listed = await bucket.list({ prefix: prefix || undefined, delimiter: "/", cursor: cursor || undefined, limit: 1000 });
  const folders = (listed.delimitedPrefixes ?? []).sort();
  const items = listed.objects.filter((obj) => !isHiddenMarker(obj.key)).map(toVaultEntry);
  return reply({ prefix, folders, items, cursor: listed.truncated ? listed.cursor : undefined });
}
