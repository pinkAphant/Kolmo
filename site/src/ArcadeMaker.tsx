import { Suspense, useLayoutEffect, useMemo, useState } from "react";
import { OrbitControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { disposeKhrBundle, loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import { KhrAssembly } from "@khr3/core/react";
import { Physics } from "@react-three/rapier";
import * as THREE from "three";
import { Arcade, ArcadeScreen, useStrictModeDispose } from "@pinkaphant/kolmo";
import {
  ARCADE_COLORS, ARCADE_WINGS, ArcadeContentSchema, ArcadeRecipeSchema, compileArcade,
  type ArcadeAssignment, type ArcadeLayout, type ArcadeRecipe, type ArcadeStation,
} from "@pinkaphant/kolmo/arcade";
import "./arcade.css";

const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");
const stationLabel = (id: string) => id.replace("-", " · ").toUpperCase();
const storageKey = "kolmo.arcade.v1";

function previewCard(station: ArcadeStation) {
  const { content } = station.assignment;
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = Math.round(canvas.width / station.display.userData.screenAspect);
  const ctx = canvas.getContext("2d")!;
  const h = canvas.height;
  ctx.fillStyle = "#14132a";
  ctx.fillRect(0, 0, 960, h);
  ctx.strokeStyle = "#36314d";
  for (let i = 0; i < 960; i += 48) {
    ctx.strokeRect(i, 0, 48, h);
    ctx.strokeRect(0, i, 960, 48);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#f6efff";
  ctx.font = "bold 66px monospace";
  ctx.fillText(!content ? stationLabel(station.id) :
    content.schema === "kolmo.local-glb" ? content.file : content.name ?? content.id, 480, h / 2, 860);
  ctx.lineWidth = 6;
  ctx.strokeStyle = "#b993ff";
  ctx.strokeRect(15, 15, 930, h - 30);
  if (h > 300) {
    ctx.fillStyle = "#b993ff";
    ctx.font = "30px monospace";
    ctx.fillText(!content ? "CALIBRATION" : content.schema === "kolmo.local-glb" ? "RELINK GLB" : "DOCUMENT LINKED", 480, h / 2 + 85);
  }
  if (station.display.userData.screenTech === "rgb-crt") {
    ctx.fillStyle = "#07041955";
    for (let i = 0; i < h; i += 6) ctx.fillRect(0, i, 960, 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function Preview({ station, model, physics }: { station: ArcadeStation; model?: KhrAssetBundle; physics: boolean }) {
  const card = useMemo(() => model ? null : previewCard(station), [station, model]);
  useStrictModeDispose(card, value => value.dispose());
  const camera = useMemo(() => {
    if (!model) return null;
    const aspect = station.display.userData.screenAspect;
    const bounds = new THREE.Box3().setFromObject(model.scene).getBoundingSphere(new THREE.Sphere());
    const r = Math.max(bounds.radius, 0.001);
    const cam = new THREE.PerspectiveCamera(38, aspect, r * 0.01, r * 100);
    cam.position.set(0.45, 0.35, 1).normalize().multiplyScalar(3.5 * r).add(bounds.center);
    cam.lookAt(bounds.center);
    return cam;
  }, [model, station]);
  if (card) return <ArcadeScreen socket={station.display} texture={card} />;
  if (!model || !camera) return null;
  return <ArcadeScreen socket={station.display} camera={camera}>
    <color attach="background" args={["#171429"]} />
    <ambientLight intensity={1.5} />
    <directionalLight position={[3, 6, 4]} intensity={2.4} />
    {physics ? <Physics timeStep="vary" gravity={[0, 0, 0]}><KhrAssembly bundle={model} /></Physics> :
      <primitive object={model.scene} dispose={null} />}
  </ArcadeScreen>;
}

function View({ room, focus, plan }: { plan: boolean; room: ArcadeLayout; focus?: ArcadeStation }) {
  const { camera, size, invalidate } = useThree();
  useLayoutEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return;
    const aspect = size.width / size.height;
    const tan = Math.tan(camera.fov * Math.PI / 360);
    if (focus) {
      const anchor = focus.display;
      anchor.getWorldQuaternion(camera.quaternion);
      anchor.getWorldPosition(camera.position);
      camera.translateZ(Math.max(0.34, 0.41 / aspect) / tan);
    } else {
      const bounds = new THREE.Box3().setFromObject(room.floor);
      const distance = 1.08 * bounds.getSize(new THREE.Vector3()).length() / (2 * tan * Math.min(aspect, 1));
      camera.position.set(plan ? 0 : 0.65, 1, plan ? 0.00001 : 0.9).setLength(distance);
      camera.lookAt(0, 0, 0);
    }
    camera.updateMatrixWorld();
    invalidate();
  }, [room, camera, size, focus, invalidate, plan]);
  return null;
}

function Range({ label, value, min, max, step, onEdit }: {
  label: string; value: number; min: number; max: number; step: number; onEdit: (v: number) => void;
}) {
  return <label>{label}<output>{value}{step < 1 ? " m" : ""}</output>
    <input type="range" min={min} max={max} step={step} value={value} onChange={e => onEdit(e.target.valueAsNumber)} />
  </label>;
}

function restore(): { recipe: ArcadeRecipe; status: string } {
  let saved: string | null;
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    return { recipe: ArcadeRecipeSchema.parse({}), status: "Browser storage is unavailable. Use Save recipe to keep your work." };
  }
  if (saved === null) return { recipe: ArcadeRecipeSchema.parse({}), status: "" };
  try {
    return { recipe: ArcadeRecipeSchema.parse(JSON.parse(saved)), status: "" };
  } catch {
    return { recipe: ArcadeRecipeSchema.parse({}), status: "The saved recipe could not be read. Editing this layout will replace it." };
  }
}

export default function ArcadeMaker() {
  const [initial] = useState(restore);
  const [recipe, setRecipe] = useState(initial.recipe);
  const [selection, select] = useState<string>();
  const [status, report] = useState(initial.status);
  const [files] = useState(() => new Map<string, KhrAssetBundle>());
  const [lifetime] = useState(() => new AbortController());
  useStrictModeDispose(files, cache => {
    lifetime.abort();
    for (const bundle of cache.values()) disposeKhrBundle(bundle);
    cache.clear();
  });
  const [plan, setPlan] = useState(false);
  const [physics, simulate] = useState(false);
  const [busy, setBusy] = useState(false);
  const room = useMemo(() => compileArcade(recipe), [recipe]);
  useStrictModeDispose(room, value => value.dispose());
  const stationIndex = room.stations.findIndex(s => s.id === selection);
  const station = room.stations[stationIndex];
  const config = station?.assignment;
  const content = config?.content;
  const model = content?.schema === "kolmo.local-glb" ? files.get(content.sha256) : undefined;

  function showStation(id?: string) {
    select(id);
    simulate(false);
    report("");
  }

  function stepStation(direction: -1 | 1) {
    const count = room.stations.length;
    showStation(room.stations[(stationIndex + direction + count) % count].id);
  }

  function edit(next: ArcadeRecipe) {
    const parsed = ArcadeRecipeSchema.safeParse(next);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue.path[0] === "stations" && typeof issue.path[1] === "string") {
        return report(`Clear the assignment at ${stationLabel(issue.path[1])} before shortening this row.`);
      }
      return report(issue.message);
    }
    setRecipe(parsed.data);
    report("");
    try { localStorage.setItem(storageKey, JSON.stringify(parsed.data)); }
    catch { report("Local save failed. Use Save recipe to keep your edits."); }
  }

  function assign(change: ArcadeAssignment) {
    if (!station) return;
    const stations = { ...recipe.stations };
    if (Object.keys(change).length) stations[station.id] = change;
    else delete stations[station.id];
    edit({ ...recipe, stations });
    simulate(false);
  }

  async function open(file: File) {
    setBusy(true);
    try {
      if (!station) {
        edit(ArcadeRecipeSchema.parse(JSON.parse(await file.text())));
      } else if (file.name.toLowerCase().endsWith(".glb")) {
        const data = await file.arrayBuffer();
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
        const sha256 = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
        if (!files.has(sha256)) {
          const bundle = await loadKhrGlb(data);
          if (lifetime.signal.aborted || files.has(sha256)) disposeKhrBundle(bundle);
          else files.set(sha256, bundle);
        }
        if (lifetime.signal.aborted) return;
        assign({ ...config, content: { schema: "kolmo.local-glb", file: file.name, sha256 } });
      } else {
        const doc = ArcadeContentSchema.parse(JSON.parse(await file.text()));
        assign({ ...config, content: doc });
      }
    } catch (error) { report(error instanceof Error ? error.message.slice(0, 220) : "Import failed"); }
    finally { setBusy(false); }
  }

  const json = JSON.stringify(recipe, null, 2);
  return <main className="arcade-maker">
    <section className="am-stage">
      <Canvas camera={{ fov: 38, near: 0.01, far: 600 }} dpr={[1, 2]} frameloop={physics ? "always" : "demand"}>
        <ambientLight intensity={1.65} />
        <directionalLight position={[4, 10, 5]} intensity={2} />
        <Arcade layout={room} onSelect={station || busy ? undefined : s => showStation(s.id)} />
        <View room={room} focus={station} plan={plan} />
        {!station && !plan && <OrbitControls makeDefault maxPolarAngle={Math.PI * 0.48} />}
        {station && <Suspense fallback={null}><Preview station={station} model={model} physics={physics} /></Suspense>}
      </Canvas>
      <div className="am-caption" role="status">
        {busy ? "Opening…" : status || (station ? stationLabel(station.id) : "Select a cabinet to edit its display")}
      </div>
    </section>
    <aside>
      <h1>Arcade Maker</h1>
      <fieldset disabled={busy}>
        {!station && <button aria-pressed={plan} onClick={() => setPlan(!plan)}>{plan ? "Orbit view" : "Floor plan"}</button>}
        <div className="am-navigation">
          {station && <button aria-label="Previous cabinet" title="Previous cabinet" onClick={() => stepStation(-1)}>←</button>}
          <select aria-label="View" value={station?.id ?? ""} onChange={e => showStation(e.target.value)}>
            <option value="">Hall · {room.stations.length} cabinets</option>
            {room.stations.map(s => <option key={s.id} value={s.id}>{stationLabel(s.id)}{s.assignment.content ? " •" : ""}</option>)}
          </select>
          {station && <button aria-label="Next cabinet" title="Next cabinet" onClick={() => stepStation(1)}>→</button>}
        </div>
        {station ? <>
          <button onClick={() => showStation()}>Back to hall</button>
          <h2>Display</h2>
          <label>Surface<select value={config?.target ?? "screen"} onChange={e => assign({ ...config, target: e.target.value === "screen" ? "screen" : "marquee" })}>
            <option value="screen">Main screen</option><option value="marquee">Marquee</option>
          </select></label>
          <label>Glass<select value={station.display.userData.screenTech} onChange={e => assign({ ...config, tech: e.target.value === "rgb-crt" ? "rgb-crt" : "rgb-lcd" })}>
            <option value="rgb-crt">CRT</option><option value="rgb-lcd">Flat</option>
          </select></label>
          <h2>Source</h2>
          <p>{!content ? "Calibration grid" : content.schema === "kolmo.local-glb" ? content.file + (model ? "" : " · Relink this file") : content.id + " · revision " + content.revision}</p>
          {!!model?.bodies.length && <label><input type="checkbox" checked={physics} onChange={e => simulate(e.target.checked)} /> Preview physics · zero gravity</label>}
          {recipe.stations[station.id] && <button onClick={() => assign({})}>Clear assignment</button>}
        </> : <>
          <h2>Layout</h2>
          <Range label="Cabinets per row" value={recipe.cabinetsPerRow} min={1} max={32} step={1} onEdit={cabinetsPerRow => edit({ ...recipe, cabinetsPerRow })} />
          <Range label="Cabinet spacing" value={recipe.pitchM} min={0.8} max={2} step={0.01} onEdit={pitchM => edit({ ...recipe, pitchM })} />
          <Range label="Lobby radius" value={recipe.lobbyRadiusM} min={3.5} max={10} step={0.1} onEdit={lobbyRadiusM => edit({ ...recipe, lobbyRadiusM })} />
          <h2>Materials</h2>
          <div className="am-colors">
            {ARCADE_WINGS.map(wing => <label key={wing}><input type="color" value={hex(recipe.wingColors[wing] ?? ARCADE_COLORS[wing])}
              onChange={e => edit({ ...recipe, wingColors: { ...recipe.wingColors, [wing]: parseInt(e.target.value.slice(1), 16) } })} />{wing}</label>)}
            {(["carpetColor", "cabinetColor"] as const).map(key => <label key={key}><input type="color" value={hex(recipe[key])}
              onChange={e => edit({ ...recipe, [key]: parseInt(e.target.value.slice(1), 16) })} />{key.slice(0, -5)}</label>)}
          </div>
          <h2>Recipe</h2>
        </>}
        <label className="am-upload">{station ? "Import game / scene JSON or GLB" : "Open recipe"}
          <input type="file" accept={station ? ".json,.glb" : ".json"} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ""; if (file) void open(file);
          }} />
        </label>
        <a download="arcade.json" href={"data:application/json;charset=utf-8," + encodeURIComponent(json)}>Save recipe</a>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(json); report("Recipe copied for chat."); }
          catch { report("Clipboard unavailable. Save the recipe to share it."); }
        }}>Copy for chat</button>
      </fieldset>
    </aside>
  </main>;
}
