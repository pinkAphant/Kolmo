import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";

/**
 * Vite `resolve.dedupe` list keeping React, Three.js, React Three Fiber, Rapier WASM,
 * `@pinkaphant/ecctrl`, `@khr3/core`, UIKit, signals, and Koota as singletons across linked workspaces.
 */
export const KOLMO_SINGLETON_DEDUPE: string[] = [
    "react",
    "react-dom",
    "three",
    "@react-three/fiber",
    "@react-three/drei",
    "@react-three/rapier",
    "@react-three/uikit",
    "@preact/signals-core",
    "@dimforge/rapier3d-compat",
    "@pinkaphant/ecctrl",
    "@khr3/core",
    "@khr3/body",
    "koota",
    "zustand",
];

interface BridgeCommand {
    readonly id: string;
    readonly tool: string;
    readonly args: Record<string, unknown>;
}

interface PendingWaiter {
    readonly resolve: (result: unknown) => void;
    readonly reject: (err: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8").trim();
                resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
            } catch (err) {
                reject(err);
            }
        });
        req.on("error", reject);
    });
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.end(JSON.stringify(payload));
}

/**
 * Vite dev middleware bridging the running browser `<Game>` (`navigator.modelContext` + Koota ECS)
 * with the stdio `kolmo-mcp` server (`/__kolmo_mcp/*` HTTP + SSE + Vite HMR WS).
 */
export function kolmoMcpBridgePlugin(basePath = "/__kolmo_mcp"): Plugin {
    const cleanBase = basePath.replace(/\/+$/, "");
    let latestState: Record<string, unknown> = { connected: false, updatedAt: 0 };
    const queue: BridgeCommand[] = [];
    const sseClients = new Set<ServerResponse>();
    const pending = new Map<string, PendingWaiter>();
    let seq = 0;

    const attach = (server: ViteDevServer): void => {
        server.middlewares.use(cleanBase, async (req, res, next) => {
            const url = (req.url || "/").split("?")[0] || "/";
            if (req.method === "OPTIONS") {
                writeJson(res, 204, {});
                return;
            }

            // Browser SSE stream for instant MCP tool dispatch
            if (req.method === "GET" && url === "/events") {
                res.statusCode = 200;
                res.setHeader("Content-Type", "text/event-stream");
                res.setHeader("Cache-Control", "no-cache");
                res.setHeader("Connection", "keep-alive");
                res.setHeader("Access-Control-Allow-Origin", "*");
                res.write(`data: ${JSON.stringify({ type: "hello", queueLength: queue.length })}\n\n`);
                sseClients.add(res);
                req.on("close", () => sseClients.delete(res));
                return;
            }

            // Browser polls pending commands (fallback if SSE hasn't delivered yet)
            if (req.method === "GET" && url === "/poll") {
                const drained = queue.splice(0, queue.length);
                writeJson(res, 200, { commands: drained });
                return;
            }

            // Browser pushes live ECS scene snapshot
            if (req.method === "POST" && url === "/state") {
                try {
                    const body = await readJsonBody(req);
                    latestState = { ...body, connected: true, updatedAt: Date.now() };
                    writeJson(res, 200, { ok: true });
                } catch (err) {
                    writeJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
                }
                return;
            }

            // MCP server reads latest scene snapshot
            if (req.method === "GET" && url === "/state") {
                writeJson(res, 200, latestState);
                return;
            }

            // Browser posts command completion result
            if (req.method === "POST" && url === "/result") {
                try {
                    const body = await readJsonBody(req);
                    const id = String(body.id ?? "");
                    const waiter = pending.get(id);
                    if (waiter) {
                        clearTimeout(waiter.timer);
                        pending.delete(id);
                        if (body.error) {
                            waiter.reject(new Error(String(body.error)));
                        } else {
                            waiter.resolve(body.result);
                        }
                    }
                    writeJson(res, 200, { ok: true });
                } catch (err) {
                    writeJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
                }
                return;
            }

            // MCP server dispatches a tool call to the live browser game
            if (req.method === "POST" && url === "/call") {
                try {
                    const body = await readJsonBody(req);
                    const tool = String(body.tool ?? "");
                    const args = (body.args && typeof body.args === "object"
                        ? body.args
                        : {}) as Record<string, unknown>;
                    const id = `cmd_${++seq}_${Date.now()}`;
                    const cmd: BridgeCommand = { id, tool, args };

                    const resultPromise = new Promise<unknown>((resolve, reject) => {
                        const timer = setTimeout(() => {
                            pending.delete(id);
                            reject(new Error(`Timed out waiting for browser execution of "${tool}"`));
                        }, 8000);
                        pending.set(id, { resolve, reject, timer });
                    });

                    if (sseClients.size > 0) {
                        const frame = `data: ${JSON.stringify({ type: "command", command: cmd })}\n\n`;
                        for (const client of sseClients) {
                            client.write(frame);
                        }
                    } else {
                        queue.push(cmd);
                    }
                    server.ws.send("kolmo:mcp-call", cmd);

                    const result = await resultPromise;
                    writeJson(res, 200, { ok: true, id, result });
                } catch (err) {
                    writeJson(res, 504, { ok: false, error: err instanceof Error ? err.message : String(err) });
                }
                return;
            }

            next();
        });
    };

    return {
        name: "kolmo-mcp-bridge",
        configureServer(server) {
            attach(server);
        },
    };
}
