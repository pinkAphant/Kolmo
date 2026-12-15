import { DEFAULT_VAULT_URL } from "../vault/client.ts";
import { KOLMO_STUDIO_RESOURCE_URI } from "./types.ts";

function escapeHtmlAttr(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

/**
 * Self-contained interactive Kolmo Studio MCP App (`ui://kolmo/studio.html`).
 * Communicates with the MCP host via the `@modelcontextprotocol/ext-apps` JSON-RPC 2.0
 * `postMessage` bridge (`ui/initialize`, `tools/call`, `ui/notifications/tool-result`).
 */
export function buildKolmoStudioHtml(explicitTargetOrigin?: string): string {
    const safeDefaultVault = escapeHtmlAttr(DEFAULT_VAULT_URL);
    const serializedOrigin = JSON.stringify(explicitTargetOrigin ?? "");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Kolmo Studio · ${KOLMO_STUDIO_RESOURCE_URI}</title>
<style>
  :root {
    --canvas: oklch(13.5% 0.007 265);
    --dock: oklch(16.5% 0.008 265);
    --ctrl: oklch(21.0% 0.009 265);
    --line: oklch(27.0% 0.010 265);
    --ink: oklch(94.0% 0.008 85);
    --muted: oklch(66.0% 0.010 265);
    --amber: oklch(80.0% 0.165 78);
    --cyan: oklch(78.0% 0.135 205);
    --ok: oklch(79.0% 0.150 158);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--canvas);
    color: var(--ink);
    font: 500 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--dock);
  }
  .brand { font-weight: 700; letter-spacing: 0.04em; color: var(--amber); }
  .pill { font-size: 11px; color: var(--cyan); border: 1px solid var(--line); padding: 2px 6px; border-radius: 2px; }
  nav { display: flex; border-bottom: 1px solid var(--line); background: var(--dock); }
  nav button {
    flex: 1;
    border: 0;
    border-right: 1px solid var(--line);
    background: transparent;
    color: var(--muted);
    padding: 8px 6px;
    font: inherit;
    cursor: pointer;
  }
  nav button:last-child { border-right: 0; }
  nav button.active { color: var(--ink); background: var(--ctrl); border-bottom: 2px solid var(--amber); }
  main { padding: 10px 12px; }
  .panel { display: none; flex-direction: column; gap: 10px; }
  .panel.active { display: flex; }
  .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  input, select {
    background: var(--ctrl);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 2px;
    padding: 5px 8px;
    font: inherit;
  }
  button.btn {
    background: var(--ctrl);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 2px;
    padding: 6px 10px;
    font: inherit;
    cursor: pointer;
  }
  button.btn.primary { border-color: var(--amber); color: var(--amber); }
  button.btn:hover { background: oklch(25% 0.012 265); }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 6px;
    max-height: 290px;
    overflow: auto;
  }
  .card {
    background: var(--dock);
    border: 1px solid var(--line);
    border-radius: 2px;
    padding: 7px 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .card-title { font-weight: 700; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card-meta { font-size: 11px; color: var(--muted); }
  .svg-box { background: var(--dock); border: 1px solid var(--line); border-radius: 2px; padding: 8px; }
  pre {
    margin: 0;
    background: var(--dock);
    border: 1px solid var(--line);
    border-radius: 2px;
    padding: 8px;
    max-height: 180px;
    overflow: auto;
    font-size: 11px;
    color: var(--ok);
  }
  #log { font-size: 11px; color: var(--muted); border-top: 1px solid var(--line); padding: 6px 12px; }
</style>
</head>
<body>
<header>
  <span class="brand">KOLMO STUDIO</span>
  <span class="pill" id="connStatus">BRIDGE: READY</span>
</header>
<nav>
  <button class="active" data-tab="vault">Live R2 Vault</button>
  <button data-tab="evo">BoxCar 3D + CurveLUT</button>
  <button data-tab="c12">C12 Snap</button>
  <button data-tab="scene">Scene &amp; Replay</button>
</nav>
<main>
  <section id="tab-vault" class="panel active">
    <div class="row">
      <input id="vaultBaseUrl" type="text" placeholder="Vault origin (e.g. https://your-game.workers.dev)" value="${safeDefaultVault}" style="flex:1" />
      <input id="vaultPrefix" type="text" placeholder="Prefix (e.g. cars/)" value="cars/" style="width:120px" />
      <button class="btn primary" id="queryVaultBtn">Query Live Vault</button>
    </div>
    <div class="row">
      <input id="directKey" type="text" placeholder="Direct key or .glb URL (e.g. cars/coupe.glb)" style="flex:1" />
      <button class="btn primary" id="spawnDirectVeh">Spawn Vehicle</button>
      <button class="btn" id="spawnDirectProp">Spawn Prop</button>
    </div>
    <div id="vaultGrid" class="grid"></div>
  </section>

  <section id="tab-evo" class="panel">
    <div class="row">
      <label>Gene <input id="geneInput" type="text" value="0xBFA4D5AC" style="width:110px" /></label>
      <button class="btn" id="randGene">Random</button>
      <button class="btn primary" id="spawnGene">Spawn Gene Car</button>
    </div>
    <pre id="evoOut">Ready. Click Spawn Gene Car.</pre>
  </section>

  <section id="tab-c12" class="panel">
    <div class="row">
      <label>Piece <select id="c12Kind">
        <option>FoundationSquare</option>
        <option>FoundationTriangle</option>
        <option>Street</option>
        <option>Wall</option>
        <option>Doorway</option>
        <option>DoorLeaf</option>
        <option>Floor</option>
        <option>FloorTriangle</option>
        <option>Roof</option>
        <option>RoofTriangle</option>
        <option>Stairs</option>
      </select></label>
      <label>X <input id="c12X" type="number" step="1.5" value="0" style="width:68px" /></label>
      <label>Y <input id="c12Y" type="number" step="3" value="0" style="width:68px" /></label>
      <label>Z <input id="c12Z" type="number" step="1.5" value="6" style="width:68px" /></label>
      <label>Yaw(30deg) <input id="c12Yaw" type="number" min="0" max="11" value="0" style="width:58px" /></label>
      <button class="btn primary" id="placeC12">Place C12 Module</button>
    </div>
  </section>

  <section id="tab-scene" class="panel">
    <div class="row">
      <button class="btn primary" id="refreshState">Refresh Scene State</button>
      <button class="btn" id="exportReplay">Export Replay .glb</button>
    </div>
    <pre id="stateOut">Waiting for scene telemetry...</pre>
  </section>
</main>
<div id="log">MCP App ui://kolmo/studio.html initialized.</div>

<script>
let nextRpcId = 1;
const pending = new Map();

function resolveInitialTargetOrigin() {
  const configured = ${serializedOrigin};
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.origin && parsed.origin !== "null") return parsed.origin;
    } catch {}
  }
  try {
    if (document.referrer) {
      const refUrl = new URL(document.referrer);
      if (refUrl.origin && refUrl.origin !== "null") return refUrl.origin;
    }
  } catch {}
  try {
    const ancestors = window.location && window.location.ancestorOrigins;
    if (ancestors && ancestors.length > 0 && ancestors[0] && ancestors[0] !== "null") {
      return ancestors[0];
    }
  } catch {}
  if (window.location && window.location.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "";
}

let targetOrigin = resolveInitialTargetOrigin();

function rpcRequest(method, params) {
  if (!targetOrigin) {
    return Promise.reject(new Error("Missing explicit parent targetOrigin for MCP bridge"));
  }
  const id = nextRpcId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, targetOrigin);
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error("Host RPC timeout: " + method));
      }
    }, 9000);
  });
}

function rpcNotify(method, params) {
  if (!targetOrigin) return;
  window.parent.postMessage({ jsonrpc: "2.0", method, params }, targetOrigin);
}

window.addEventListener("message", (ev) => {
  if (ev.source !== window.parent) return;
  if (targetOrigin && ev.origin && ev.origin !== targetOrigin) return;
  if (!targetOrigin && ev.origin && ev.origin !== "null") {
    targetOrigin = ev.origin;
  }
  const msg = ev.data;
  if (!msg || msg.jsonrpc !== "2.0") return;
  if (msg.id !== undefined && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || "RPC Error"));
    else p.resolve(msg.result);
    return;
  }
  if (msg.method === "ui/notifications/tool-result" && msg.params?.structuredContent) {
    handleStructuredUpdate(msg.params.structuredContent);
  }
});

async function initHost() {
  try {
    await rpcRequest("ui/initialize", {
      appInfo: { name: "kolmo-studio", version: "0.26.5" },
      appCapabilities: {},
      protocolVersion: "2026-01-26"
    });
    rpcNotify("ui/notifications/initialized", {});
    document.getElementById("connStatus").textContent = "MCP APP: LIVE";
    callTool("list_vault_assets", {
      baseUrl: document.getElementById("vaultBaseUrl").value,
      prefix: document.getElementById("vaultPrefix").value
    });
  } catch {
    document.getElementById("connStatus").textContent = "LOCAL PREVIEW";
  }
}

async function callTool(name, args) {
  document.getElementById("log").textContent = "Calling " + name + "...";
  try {
    const res = await rpcRequest("tools/call", { name, arguments: args });
    if (res?.structuredContent) handleStructuredUpdate(res.structuredContent);
    const txt = res?.content?.[0]?.text || JSON.stringify(res);
    document.getElementById("log").textContent = name + ": " + txt;
    return res;
  } catch (err) {
    document.getElementById("log").textContent = name + " error: " + err.message;
    return null;
  }
}

function renderVaultItems(items, baseUrl) {
  const grid = document.getElementById("vaultGrid");
  grid.replaceChildren();
  for (const item of items) {
    const keyStr = typeof item?.key === "string" ? item.key : "";
    if (!keyStr) continue;
    const card = document.createElement("div");
    card.className = "card";

    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = keyStr;
    title.title = keyStr;

    const meta = document.createElement("div");
    meta.className = "card-meta";
    meta.textContent = typeof item.size === "number" && Number.isFinite(item.size) && item.size > 0
      ? (item.size / 1024).toFixed(1) + " KB"
      : "R2 .glb";

    const actions = document.createElement("div");
    actions.className = "row";

    const vehBtn = document.createElement("button");
    vehBtn.type = "button";
    vehBtn.className = "btn primary";
    vehBtn.textContent = "Vehicle";
    vehBtn.addEventListener("click", () => {
      callTool("spawn_vault_asset", { key: keyStr, kind: "vehicle", baseUrl });
    });

    const propBtn = document.createElement("button");
    propBtn.type = "button";
    propBtn.className = "btn";
    propBtn.textContent = "Prop";
    propBtn.addEventListener("click", () => {
      callTool("spawn_vault_asset", { key: keyStr, kind: "prop", baseUrl });
    });

    actions.appendChild(vehBtn);
    actions.appendChild(propBtn);
    card.appendChild(title);
    card.appendChild(meta);
    card.appendChild(actions);
    grid.appendChild(card);
  }
}

function handleStructuredUpdate(data) {
  if (Array.isArray(data.items)) {
    renderVaultItems(data.items, data.baseUrl || document.getElementById("vaultBaseUrl").value);
  }
  if (data.entries && data.championHex) {
    document.getElementById("evoOut").textContent =
      "GEN " + data.generation + " | CHAMP " + data.championHex + " (" + data.championFitness + " pts)\\n" +
      data.entries.slice(0, 6).map((e) =>
        "#" + e.slot + " " + e.geneHex + " fit=" + e.fitness + " v=" + e.peakSpeedMps + "m/s d=" + e.distanceM + "m"
      ).join("\\n");
  }
  if (data.mode !== undefined) {
    document.getElementById("stateOut").textContent = JSON.stringify(data, null, 2);
  }
}

document.querySelectorAll("nav button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll("main .panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
  });
});

document.getElementById("queryVaultBtn").addEventListener("click", () => {
  callTool("list_vault_assets", {
    baseUrl: document.getElementById("vaultBaseUrl").value,
    prefix: document.getElementById("vaultPrefix").value
  });
});
document.getElementById("spawnDirectVeh").addEventListener("click", () => {
  const key = document.getElementById("directKey").value.trim();
  if (key) callTool("spawn_vault_asset", { key, kind: "vehicle", baseUrl: document.getElementById("vaultBaseUrl").value });
});
document.getElementById("spawnDirectProp").addEventListener("click", () => {
  const key = document.getElementById("directKey").value.trim();
  if (key) callTool("spawn_vault_asset", { key, kind: "prop", baseUrl: document.getElementById("vaultBaseUrl").value });
});

document.getElementById("randGene").addEventListener("click", () => {
  const u = (Math.floor(Math.random() * 0x100000000) >>> 0).toString(16).toUpperCase().padStart(8, "0");
  document.getElementById("geneInput").value = "0x" + u;
});
document.getElementById("spawnGene").addEventListener("click", () => {
  callTool("spawn_gene_car", { gene: document.getElementById("geneInput").value });
});
document.getElementById("placeC12").addEventListener("click", () => {
  callTool("place_c12_module", {
    kind: document.getElementById("c12Kind").value,
    x: Number(document.getElementById("c12X").value),
    y: Number(document.getElementById("c12Y").value),
    z: Number(document.getElementById("c12Z").value),
    yawStep: Number(document.getElementById("c12Yaw").value),
  });
});
document.getElementById("refreshState").addEventListener("click", () => callTool("get_scene_state", {}));
document.getElementById("exportReplay").addEventListener("click", () => callTool("export_replay_glb", {}));

initHost();
</script>
</body>
</html>`;
}
