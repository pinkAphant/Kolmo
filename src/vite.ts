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
    "koota",
    "zustand",
];

const GLB_HEADER_MAGIC = 0x46546c67; // "glTF" little-endian
const MAX_LOCAL_GLB_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BODY_BYTES = 1024 * 1024;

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

function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        req.on("data", (c: Buffer) => {
            if (settled) return;
            total += c.byteLength;
            if (total > maxBytes) {
                settled = true;
                reject(new Error(`JSON payload exceeds ${maxBytes} bytes`));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on("end", () => {
            if (settled) return;
            settled = true;
            try {
                const raw = Buffer.concat(chunks).toString("utf8").trim();
                resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
            } catch (err) {
                reject(err);
            }
        });
        req.on("error", (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        });
    });
}

function readBinaryBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        req.on("data", (c: Buffer) => {
            if (settled) return;
            total += c.byteLength;
            if (total > maxBytes) {
                settled = true;
                reject(new Error(`Payload exceeds ${maxBytes} bytes`));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on("end", () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks));
        });
        req.on("error", (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        });
    });
}

function writeJson(res: ServerResponse, status: number, payload: unknown, headOnly = false): void {
    const body = JSON.stringify(payload);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Length", String(Buffer.byteLength(body, "utf8")));
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.end(headOnly ? undefined : body);
}

export function sanitizeLocalAssetPrefix(raw: string): string {
    const trimmed = raw.trim().replace(/^\/+/, "");
    if (!trimmed) return "";
    if (trimmed.includes("..") || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
        throw new Error(`Invalid asset prefix: ${raw}`);
    }
    const clean = trimmed.replace(/\/+$/, "");
    if (!clean) return "";
    if (clean.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
        throw new Error(`Invalid asset prefix: ${raw}`);
    }
    return `${clean}/`;
}

export function sanitizeLocalAssetKey(raw: string): string | null {
    let decoded = raw;
    try {
        decoded = decodeURIComponent(raw);
    } catch {
        return null;
    }
    const clean = decoded.trim().replace(/^\/+/, "");
    if (!clean || clean.includes("..") || clean.includes("//") || /[\x00-\x1f\x7f\\]/.test(clean)) {
        return null;
    }
    if (!/\.glb$/i.test(clean)) return null;
    const parts = clean.split("/");
    if (parts.some((seg) => !seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._-]+$/.test(seg))) {
        return null;
    }
    return clean;
}

export async function listLocalPublicAssets(
    assetsRoot: string,
    prefix: string,
): Promise<{ readonly prefix: string; readonly folders: string[]; readonly items: Array<Record<string, unknown>> }> {
    const [fs, path] = await Promise.all([import("node:fs"), import("node:path")]);
    const cleanPfx = sanitizeLocalAssetPrefix(prefix);
    const targetDir = cleanPfx ? path.resolve(assetsRoot, cleanPfx) : path.resolve(assetsRoot);
    const rootResolved = path.resolve(assetsRoot);
    if (targetDir !== rootResolved && !targetDir.startsWith(`${rootResolved}${path.sep}`)) {
        throw new Error(`Asset directory escaped public/assets root`);
    }
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return { prefix: cleanPfx, folders: [], items: [] };
    }
    const entries = fs.readdirSync(targetDir, { withFileTypes: true });
    const folders: string[] = [];
    const items: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        if (entry.isDirectory()) {
            folders.push(`${cleanPfx}${entry.name}/`);
        } else if (entry.isFile() && /\.glb$/i.test(entry.name)) {
            const fullPath = path.join(targetDir, entry.name);
            const stat = fs.statSync(fullPath);
            const key = `${cleanPfx}${entry.name}`;
            items.push({
                key,
                size: stat.size,
                uploaded: stat.mtime.toISOString(),
                url: `/assets/${key}`,
                contentType: "model/gltf-binary",
            });
        }
    }
    folders.sort();
    items.sort((a, b) => String(a.key).localeCompare(String(b.key)));
    return { prefix: cleanPfx, folders, items };
}

export async function writeLocalPublicAsset(
    assetsRoot: string,
    cleanKey: string,
    bytes: Buffer,
): Promise<{ readonly key: string; readonly size: number; readonly url: string }> {
    if (
        bytes.byteLength < 12 ||
        bytes.readUInt32LE(0) !== GLB_HEADER_MAGIC ||
        bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== bytes.byteLength
    ) {
        throw new Error("Payload must be complete binary glTF 2.0 (.glb)");
    }
    const [fs, path] = await Promise.all([import("node:fs"), import("node:path")]);
    const rootResolved = path.resolve(assetsRoot);
    const dest = path.resolve(rootResolved, cleanKey);
    if (!dest.startsWith(`${rootResolved}${path.sep}`)) {
        throw new Error("Invalid .glb asset path");
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    return { key: cleanKey, size: bytes.byteLength, url: `/assets/${cleanKey}` };
}

/**
 * Vite dev middleware bridging:
 * 1. User-owned local `./public/assets/` persistence (`GET /api/assets/tree`, `PUT /api/assets/<key>`)
 *    so Studio Asset Gate saves directly into the user's own project during `npm run dev` with zero cloud fallbacks.
 * 2. Live `<Game>` (`navigator.modelContext` + Koota ECS) <-> stdio `kolmo-mcp` server (`/__kolmo_mcp/*`).
 */
export function kolmoMcpBridgePlugin(basePath = "/__kolmo_mcp"): Plugin {
    const cleanBase = basePath.replace(/\/+$/, "");
    let latestState: Record<string, unknown> = { connected: false, updatedAt: 0 };
    const queue: BridgeCommand[] = [];
    const sseClients = new Set<ServerResponse>();
    const pending = new Map<string, PendingWaiter>();
    let seq = 0;

    const attach = async (server: ViteDevServer): Promise<void> => {
        const path = await import("node:path");
        const publicDir = server.config.publicDir || path.resolve(server.config.root, "public");
        const assetsRoot = path.resolve(publicDir, "assets");

        server.middlewares.use(async (req, res, next) => {
            const rawUrl = req.url || "/";
            if (!rawUrl.startsWith("/api/assets") && !rawUrl.startsWith("/api/tree")) {
                next();
                return;
            }
            if (req.method === "OPTIONS") {
                writeJson(res, 204, {});
                return;
            }
            const parsed = new URL(rawUrl, "http://kolmo.local");
            const headOnly = req.method === "HEAD";
            if (parsed.pathname === "/api/assets/tree" || parsed.pathname === "/api/tree") {
                if (req.method === "GET" || headOnly) {
                    try {
                        const pfx = parsed.searchParams.get("prefix") ?? "";
                        writeJson(res, 200, await listLocalPublicAssets(assetsRoot, pfx), headOnly);
                    } catch (err) {
                        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) }, headOnly);
                    }
                    return;
                }
                writeJson(res, 405, { error: "Method not allowed" });
                return;
            }
            if (parsed.pathname.startsWith("/api/assets/") && parsed.pathname !== "/api/assets/tree") {
                const rawKey = parsed.pathname.slice("/api/assets/".length);
                const cleanKey = sanitizeLocalAssetKey(rawKey);
                if (!cleanKey) {
                    writeJson(res, 400, { error: "Invalid .glb asset key" }, headOnly);
                    return;
                }
                if (req.method === "PUT") {
                    try {
                        const buf = await readBinaryBody(req, MAX_LOCAL_GLB_BYTES);
                        const saved = await writeLocalPublicAsset(assetsRoot, cleanKey, buf);
                        writeJson(res, 200, { ok: true, ...saved });
                    } catch (err) {
                        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
                    }
                    return;
                }
                if (req.method !== "GET" && !headOnly) {
                    writeJson(res, 405, { error: "Method not allowed" });
                    return;
                }
            }
            next();
        });

        server.middlewares.use(cleanBase, async (req, res, next) => {
            const url = (req.url || "/").split("?")[0] || "/";
            if (req.method === "OPTIONS") {
                writeJson(res, 204, {});
                return;
            }

            if (req.method === "GET" && url === "/events") {
                res.statusCode = 200;
                res.setHeader("Content-Type", "text/event-stream");
                res.setHeader("Cache-Control", "no-cache");
                res.setHeader("Connection", "keep-alive");
                res.setHeader("Access-Control-Allow-Origin", "*");
                try {
                    res.write(`data: ${JSON.stringify({ type: "hello", queueLength: queue.length })}\n\n`);
                } catch {
                    return;
                }
                sseClients.add(res);
                const removeClient = (): void => {
                    sseClients.delete(res);
                };
                req.on("close", removeClient);
                res.on("close", removeClient);
                res.on("error", removeClient);
                return;
            }

            if (req.method === "GET" && url === "/poll") {
                const drained = queue.splice(0, queue.length);
                writeJson(res, 200, { commands: drained });
                return;
            }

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

            if (req.method === "GET" && url === "/state") {
                writeJson(res, 200, latestState);
                return;
            }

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

            if (req.method === "POST" && url === "/call") {
                let waiterId = "";
                try {
                    const body = await readJsonBody(req);
                    const tool = String(body.tool ?? "");
                    const args = (body.args && typeof body.args === "object"
                        ? body.args
                        : {}) as Record<string, unknown>;
                    const id = `cmd_${++seq}_${Date.now()}`;
                    waiterId = id;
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
                        let delivered = false;
                        for (const client of [...sseClients]) {
                            if (client.destroyed || client.writableEnded) {
                                sseClients.delete(client);
                                continue;
                            }
                            try {
                                client.write(frame);
                                delivered = true;
                            } catch {
                                sseClients.delete(client);
                            }
                        }
                        if (!delivered) {
                            queue.push(cmd);
                        }
                    } else {
                        queue.push(cmd);
                    }
                    server.ws.send("kolmo:mcp-call", cmd);

                    const result = await resultPromise;
                    writeJson(res, 200, { ok: true, id, result });
                } catch (err) {
                    if (waiterId) {
                        const waiter = pending.get(waiterId);
                        if (waiter) {
                            clearTimeout(waiter.timer);
                            pending.delete(waiterId);
                        }
                    }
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
            return attach(server);
        },
    };
}
