import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Vite `resolve.dedupe` list keeping React, Three.js, React Three Fiber, Rapier WASM,
 * `@pinkaphant/ecctrl`, `@khr3/r3f`, UIKit, signals, and Koota as singletons across linked workspaces.
 */
export const KOLMO_SINGLETON_DEDUPE: string[] = [
    "react",
    "react-dom",
    "three",
    "@react-three/fiber",
    "@pinkaphant/drei",
    "@pinkaphant/react-three-rapier",
    "@pinkaphant/uikit",
    "@preact/signals-core",
    "@pinkaphant/rapier3d-simd-compat",
    "@pinkaphant/ecctrl",
    "@khr3/r3f",
    "koota",
    "zustand",
];

const GLB_HEADER_MAGIC = 0x46546c67; // "glTF" little-endian
const MAX_LOCAL_GLB_BYTES = 25 * 1024 * 1024;

export function readBinaryBody(req: IncomingMessage, maxBytes = MAX_LOCAL_GLB_BYTES): Promise<Buffer> {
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

export function writeJson(res: ServerResponse, status: number, payload: unknown, headOnly = false): void {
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
