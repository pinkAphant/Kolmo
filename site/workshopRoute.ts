export async function workshopRoute(request: Request, projects: DurableObjectNamespace) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return new Response(null, { status: 403 });
    const create = url.pathname === "/api/workshop/new" && request.method === "POST";
    const token = create ? crypto.randomUUID() + crypto.randomUUID() :
        request.headers.get("authorization")?.match(/^Bearer ([a-f0-9-]{72})$/)?.[1];
    if (!token) return Response.json({ error: "Project bearer token required" }, { status: 401 });
    const stub = projects.get(projects.idFromName(token));
    if (url.pathname === "/api/workshop/assets" && request.method === "PUT") {
        // Forward the file stream separately from JSON commands. The project owns its private prefix.
        return stub.fetch(request);
    }
    if (request.method === "POST" || request.method === "PUT") {
        if (!request.headers.get("content-type")?.startsWith("application/json"))
            return new Response(null, { status: 415 });
        if (Number(request.headers.get("content-length")) > 65536) return new Response(null, { status: 413 });
    }
    if (create) {
        const response = await stub.fetch(request);
        if (!response.ok) return response;
        return Response.json({ ...await response.json() as object, token }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname !== "/api/workshop" && request.method !== "GET") return new Response(null, { status: 405 });
    return stub.fetch(request);
}
