/** Project links allow editing. Bucket writes additionally require the storage owner's credential. */
export async function requireAdminAuth(request: Request, env: { KOLMO_ADMIN_TOKEN?: string }, header = "authorization"): Promise<Response | null> {
  const expected = env.KOLMO_ADMIN_TOKEN?.trim();
  if (!expected) {
    return Response.json({error:"Storage writes are disabled"}, {status:503});
  }
  const auth = request.headers.get(header) ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  if (!token) return Response.json({error:"Storage authorization required"}, {status:401});
  const encoder = new TextEncoder();
  const [actualHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(token)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean;
  };
  if (!subtle.timingSafeEqual(actualHash, expectedHash)) {
    return Response.json({error:"Storage authorization required"}, {status:401});
  }
  return null;
}
