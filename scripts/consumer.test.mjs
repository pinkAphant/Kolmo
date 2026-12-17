import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import * as kolmo from "@pinkaphant/kolmo";
import * as vite from "@pinkaphant/kolmo/vite";
import { handleKolmoSiteRequest } from "../site/worker.ts";

test("Node retains the Vite bridge and the browser entry excludes it", async () => {
  const browser = await import("../dist/index.js");
  for (const name of ["kolmoMcpBridgePlugin", "KOLMO_SINGLETON_DEDUPE"]) {
    assert.ok(vite[name]);
    assert.equal(kolmo[name], vite[name]);
    assert.equal(name in browser, false);
  }
  assert.equal(kolmo.PlayContext, browser.PlayContext);
  assert.equal(typeof browser.Game, "function");
  assert.equal(kolmo.Game, browser.Game);
});

test("public TypeScript examples compile against the built package", () => {
  const examples = new Map();
  for (const path of ["README.md", "docs/getting-started/introduction.mdx", "docs/api/cad.mdx"]) {
    const text = readFileSync(path, "utf8");
    const blocks = [...text.matchAll(/^```(tsx?)\r?\n([\s\S]*?)^```/gm)];
    assert.ok(blocks.length, `No TypeScript examples in ${path}`);
    blocks.forEach(([, ext, code], i) => examples.set(resolve(`${path}.${i + 1}.${ext}`), code));
  }
  const options = {
    strict: true, noEmit: true, skipLibCheck: true, jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = file => examples.get(file) ?? read(file);
  const program = ts.createProgram([...examples.keys()], options, host);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(errors.length, 0, ts.formatDiagnostics(errors, host));
});

test("Worker returns API JSON and missing GLB errors before SPA navigation", async () => {
  const env = {
    ASSETS: { fetch: () => new Response("application shell") },
    KOLMO_ASSETS: { get: async () => null, head: async () => null },
  };
  const fetchPath = (path, method = "GET") =>
    handleKolmoSiteRequest(new Request("https://example.test" + path, { method }), env);
  assert.equal((await (await fetchPath("/api/health")).json()).ok, true);
  for (const path of ["/api", "/api/missing", "/assets/missing.glb", "/api/assets/missing.glb"]) {
    const res = await fetchPath(path);
    assert.equal(res.status, 404, path);
    assert.ok((await res.json()).error);
    const head = await fetchPath(path, "HEAD");
    assert.equal(head.status, 404, path);
    assert.equal(head.body, null);
  }
  assert.equal(await (await fetchPath("/?play=arcade")).text(), "application shell");
});

test("Worker keeps missing scripts out of the navigation fallback", async () => {
  const env = { ASSETS: { fetch: request => new URL(request.url).pathname === "/"
    ? new Response("shell") : new Response(null, { status: 404 }) } };
  const navigate = path => handleKolmoSiteRequest(new Request("https://example.test" + path,
    { headers: { Accept: "text/html" } }), env);
  assert.equal((await navigate("/static/main-outdated.js")).status, 404);
  assert.equal(await (await navigate("/editor/map")).text(), "shell");
});
