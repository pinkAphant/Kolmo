// Read-only local host for production browser checks.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { handleKolmoSiteRequest } from "../site/worker.ts";
import { digest, modelFile } from "./houseCatalog.ts";
const root = resolve(".cloudflare/output/v1/workers/default/assets");
await stat(resolve(root, "index.html"));
const mime = {
  ".html": "text/html", ".js": "application/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".json": "application/json",
};
export const server = createServer(async (request, res) => {
  try {
    const { pathname } = new URL(request.url, "http://localhost");
    if (/^\/icon(?:-\d+\.png|\.svg)$/.test(pathname) || pathname === "/manifest.webmanifest") {
      const response = await handleKolmoSiteRequest(new Request("http://localhost" + pathname), {});
      return res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    }
    if (pathname === "/api/assets/tree") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"assets":[]}');
    // In an R2-enabled build, act as a read-only bucket using the catalog
    // source files. Reject any request whose key does not match its bytes.
    const object = /^\/assets\/house\/([a-f0-9]{64})\/([\w.-]+\.glb)$/.exec(pathname);
    if (object) {
      const bytes = await readFile(modelFile(object[2]));
      assert.equal(digest(bytes), object[1]);
      return res.writeHead(200, { "Content-Type": mime[".glb"] }).end(bytes);
    }
    const file = resolve(root, "." + (["/", "/wheel-lab"].includes(pathname) ? "/index.html" : decodeURIComponent(pathname)));
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) throw Error("Missing asset");
    res.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
});

