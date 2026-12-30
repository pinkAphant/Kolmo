export class WorkshopProject {
  async fetch(): Promise<Response> {
    return new Response("WorkshopProject standby", { status: 503 });
  }
}

export class KolmoRoom {
  async fetch(): Promise<Response> {
    return new Response("KolmoRoom standby", { status: 503 });
  }
}

interface Env {
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return new Response(JSON.stringify({ ok: true, app: "kolmo-cad" }), {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
