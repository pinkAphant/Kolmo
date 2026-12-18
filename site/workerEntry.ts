import { KolmoRoom, routeKolmoPartyRequest } from "../src/net/roomServer.ts";

export { KolmoRoom };

interface Env {
  ASSETS: Fetcher;
  KOLMO_ASSETS?: R2Bucket;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/parties/")) {
      const partyResponse = await routeKolmoPartyRequest(
        request,
        env as unknown as Record<string, unknown>,
      );
      if (partyResponse) return partyResponse;
    }

    if (url.pathname.startsWith("/assets/") && env.KOLMO_ASSETS) {
      const key = url.pathname.slice("/assets/".length);
      if (key) {
        const object = await env.KOLMO_ASSETS.get(key);
        if (object) {
          const headers = new Headers();
          object.writeHttpMetadata(headers);
          headers.set("etag", object.httpEtag);
          if (!headers.has("cache-control")) {
            headers.set("cache-control", "public, max-age=31536000, immutable");
          }
          return new Response(object.body, { headers });
        }
      }
    }

    return env.ASSETS.fetch(request);
  },
};
