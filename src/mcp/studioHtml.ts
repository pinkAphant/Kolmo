import { R2_CAR_CATALOG } from "../vault/r2CarsData.js";
import { KOLMO_STUDIO_RESOURCE_URI } from "./types.js";

/**
 * Self-contained interactive Kolmo Studio MCP App (`ui://kolmo/studio.html`).
 * Communicates with the MCP host via the `@modelcontextprotocol/ext-apps` JSON-RPC 2.0
 * `postMessage` bridge (`ui/initialize`, `tools/call`, `ui/notifications/tool-result`).
 */
export function buildKolmoStudioHtml(): string {
    const compactCars = R2_CAR_CATALOG.map((c) => ({
        key: c.key,
        name: c.name,
        year: c.year,
        category: c.category,
        drive: c.drive,
        hp: c.hp,
        massKg: c.massKg,
        geneHex: `0x${(c.gene >>> 0).toString(16).toUpperCase().padStart(8, "0")}`,
        tuneByte: c.tuneByte,
        r2Uploaded: c.r2Uploaded,
    }));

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
  input[type="text"], input[type="number"] { min-width: 0; }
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
  <span class="brand">KOLMO STUDIO // KHR3</span>
  <span class="pill" id="connStatus">BRIDGE: READY</span>
</header>
<nav>
  <button class="active" data-tab="r2">86 R2 Cars</button>
  <button data-tab="evo">BoxCar 3D + CurveLUT</button>
  <button data-tab="c12">C12 Snap</button>
  <button data-tab="scene">Scene &amp; Replay</button>
</nav>
<main>
  <section id="tab-r2" class="panel active">
    <div class="row">
      <input id="r2Search" type="text" placeholder="Search 86 R2 cars (Supra, GT-R, Miata...)" style="flex:1" />
      <select id="r2Cat"><option value="All">All Categories</option></select>
      <select id="r2Drive">
        <option value="All">All Drive</option>
        <option value="RWD">RWD</option>
        <option value="AWD">AWD</option>
        <option value="FWD">FWD</option>
      </select>
    </div>
    <div id="r2Grid" class="grid"></div>
  </section>

  <section id="tab-evo" class="panel">
    <div class="row">
      <label>Gene <input id="geneInput" type="text" value="0xBFA4D5AC" style="width:110px" /></label>
      <button class="btn" id="randGene">Random</button>
      <button class="btn primary" id="spawnGene">Spawn Gene Car</button>
      <button class="btn" id="evolveBtn">Evolve Generation</button>
    </div>
    <div class="row">
      <label>Torque <select id="lutTorque">
        <option value="0">0 Nat-Asp</option>
        <option value="1">1 Crawler</option>
        <option value="2">2 Twin-Turbo</option>
        <option value="3">3 Screamer</option>
      </select></label>
      <label>Steer <select id="lutSteer">
        <option value="0">0 Street</option>
        <option value="1">1 Drift</option>
        <option value="2">2 Aero</option>
        <option value="3">3 Bullfighter</option>
      </select></label>
      <label>Split <select id="lutSplit">
        <option value="0">0 Stock</option>
        <option value="1">1 Rear Bias</option>
        <option value="2">2 40/60 AWD</option>
        <option value="3">3 50/50 Lock</option>
      </select></label>
      <label>Traction <select id="lutGrip">
        <option value="0">0 Street 1.00x</option>
        <option value="1">1 Semi-Slick 1.12x</option>
        <option value="2">2 Track 1.24x</option>
        <option value="3">3 Gravel 0.86x</option>
      </select></label>
      <button class="btn primary" id="applyLut">Apply CurveLUT</button>
    </div>
    <div class="svg-box">
      <svg id="lutSvg" viewBox="0 0 320 90" width="100%" height="90"></svg>
    </div>
    <pre id="evoOut">Ready. Click Evolve Generation or Spawn Gene Car.</pre>
  </section>

  <section id="tab-c12" class="panel">
    <div class="row">
      <label>Piece <select id="c12Kind">
        <option>FoundationSquare</option>
        <option>FoundationTriangle</option>
        <option>Wall</option>
        <option>Doorway</option>
        <option>Floor</option>
        <option>Roof</option>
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
const R2_CARS = ${JSON.stringify(compactCars)};
let nextRpcId = 1;
const pending = new Map();

function rpcRequest(method, params) {
  const id = nextRpcId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error("Host RPC timeout: " + method));
      }
    }, 9000);
  });
}

function rpcNotify(method, params) {
  window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
}

window.addEventListener("message", (ev) => {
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
      appInfo: { name: "kolmo-studio", version: "0.22.0" },
      appCapabilities: {},
      protocolVersion: "2026-01-26"
    });
    rpcNotify("ui/notifications/initialized", {});
    document.getElementById("connStatus").textContent = "MCP APP: LIVE";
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

function handleStructuredUpdate(data) {
  if (data.carKey && data.source) {
    const reason = data.fallbackReason ? " (" + data.fallbackReason + ")" : "";
    document.getElementById("log").textContent =
      "spawn_r2_car [" + data.source + "] " + (data.name || data.carKey) + reason;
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

const catSel = document.getElementById("r2Cat");
[...new Set(R2_CARS.map((c) => c.category))].sort().forEach((cat) => {
  const opt = document.createElement("option");
  opt.value = cat;
  opt.textContent = cat;
  catSel.appendChild(opt);
});

function renderR2Grid() {
  const q = document.getElementById("r2Search").value.trim().toLowerCase();
  const cat = catSel.value;
  const drv = document.getElementById("r2Drive").value;
  const list = R2_CARS.filter((c) =>
    (cat === "All" || c.category === cat) &&
    (drv === "All" || c.drive === drv) &&
    (!q || c.name.toLowerCase().includes(q) || c.key.toLowerCase().includes(q))
  );
  const grid = document.getElementById("r2Grid");
  grid.innerHTML = "";
  for (const c of list) {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML =
      '<div class="card-title">' + c.year + " " + c.name + (c.r2Uploaded ? " [R2]" : " [PROC]") + "</div>" +
      '<div class="card-meta">' + c.category + " · " + c.drive + " · " + c.hp + " hp · " + c.massKg + " kg</div>" +
      '<button class="btn primary">Spawn (' + c.geneHex + ")</button>";
    card.querySelector("button").addEventListener("click", () => {
      callTool("spawn_r2_car", { key: c.key, tuneByte: c.tuneByte });
    });
    grid.appendChild(card);
  }
}
document.getElementById("r2Search").addEventListener("input", renderR2Grid);
catSel.addEventListener("change", renderR2Grid);
document.getElementById("r2Drive").addEventListener("change", renderR2Grid);
renderR2Grid();

function currentTuneByte() {
  const t = Number(document.getElementById("lutTorque").value) & 3;
  const s = Number(document.getElementById("lutSteer").value) & 3;
  const sp = Number(document.getElementById("lutSplit").value) & 3;
  const g = Number(document.getElementById("lutGrip").value) & 3;
  return (t | (s << 2) | (sp << 4) | (g << 6)) & 0xff;
}

function drawLutSvg() {
  const t = Number(document.getElementById("lutTorque").value);
  const g = Number(document.getElementById("lutGrip").value);
  const ptsT = [[0,0.68],[0.22,0.86],[0.58,1],[0.84,0.92],[1,0]];
  const ptsC = [[0,0.94],[0.28,1],[0.68,0.84],[0.92,0.58],[1,0]];
  const ptsB = [[0,0.52],[0.32,0.74],[0.64,1],[0.93,0.82],[1,0]];
  const ptsS = [[0,0.56],[0.45,0.82],[0.82,1],[0.96,0.78],[1,0]];
  const src = [ptsT, ptsC, ptsB, ptsS][t] || ptsT;
  const d = src.map((p, i) => (i === 0 ? "M" : "L") + (10 + p[0]*300).toFixed(1) + " " + (80 - p[1]*68).toFixed(1)).join(" ");
  const grip = [1.0, 1.12, 1.24, 0.86][g] || 1.0;
  document.getElementById("lutSvg").innerHTML =
    '<path d="' + d + '" fill="none" stroke="oklch(80% 0.165 78)" stroke-width="2" />' +
    '<text x="10" y="14" fill="oklch(78% 0.135 205)" font-size="10">TUNE 0x' + currentTuneByte().toString(16).toUpperCase().padStart(2,"0") + " · GRIP " + grip.toFixed(2) + "x</text>";
}
["lutTorque","lutSteer","lutSplit","lutGrip"].forEach((id) => document.getElementById(id).addEventListener("change", drawLutSvg));
drawLutSvg();

document.getElementById("randGene").addEventListener("click", () => {
  const u = (Math.floor(Math.random() * 0x100000000) >>> 0).toString(16).toUpperCase().padStart(8, "0");
  document.getElementById("geneInput").value = "0x" + u;
});
document.getElementById("spawnGene").addEventListener("click", () => {
  callTool("spawn_gene_car", { gene: document.getElementById("geneInput").value, tuneByte: currentTuneByte() });
});
document.getElementById("applyLut").addEventListener("click", () => {
  callTool("tune_curve_lut", { tuneByte: currentTuneByte() });
});
document.getElementById("evolveBtn").addEventListener("click", () => {
  callTool("evolve_generation", { popSize: 8, spawnChampion: true });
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
