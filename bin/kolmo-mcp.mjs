#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { readFileSync } from "node:fs";
import { toolList, workshopCommand } from "../dist/mcp.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function parseEndpoint(argv) {
    let rawUrl = process.env.KOLMO_WORKSHOP_URL || "http://127.0.0.1:5173";
    let token = process.env.KOLMO_WORKSHOP_TOKEN || "";

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if ((arg === "--url" || arg === "-u") && argv[i + 1]) {
            rawUrl = argv[++i];
        } else if ((arg === "--token" || arg === "-t") && argv[i + 1]) {
            token = argv[++i];
        } else if (!arg.startsWith("-")) {
            if (/^[a-f0-9-]{72}$/i.test(arg)) token = arg;
            else rawUrl = arg;
        }
    }

    const parsed = new URL(rawUrl);
    if (!token && parsed.hash) {
        const hashParams = new URLSearchParams(parsed.hash.slice(1));
        const fromHash = hashParams.get("workshop") || parsed.hash.slice(1);
        if (/^[a-f0-9-]{72}$/i.test(fromHash)) token = fromHash;
    }
    return { origin: parsed.origin, token };
}

export async function runKolmoMcpServer(argv = process.argv.slice(2)) {
    const { origin, token } = parseEndpoint(argv);
    const server = new Server(
        { name: "kolmo-workshop", version: pkg.version },
        { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolList }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
            const command = workshopCommand(params.name, params.arguments ?? {});
            if (token) {
                const res = await fetch(`${origin}/api/workshop`, {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify(command),
                    signal: AbortSignal.timeout(25000),
                });
                const data = await res.json();
                return {
                    isError: !res.ok,
                    content: [{ type: "text", text: JSON.stringify(data) }],
                    structuredContent: data,
                };
            }
            const res = await fetch(`${origin}/__kolmo_mcp/call`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(command),
                signal: AbortSignal.timeout(15000),
            });
            const payload = await res.json();
            const data = payload && typeof payload === "object" && "result" in payload ? payload.result : payload;
            return {
                isError: !res.ok || payload?.ok === false,
                content: [{ type: "text", text: JSON.stringify(data) }],
                ...(data && typeof data === "object" ? { structuredContent: data } : {}),
            };
        } catch (err) {
            return {
                isError: true,
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            };
        }
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("kolmo-mcp.mjs") || process.argv[1]?.endsWith("kolmo-mcp")) {
    await runKolmoMcpServer();
}
