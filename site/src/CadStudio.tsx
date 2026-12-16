import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { disposeKhrBundle, loadKhrGlb } from "@khr3/core";
import { assetMetadataOptions, readKolmoBundle, type KolmoAssetBundle } from "@pinkaphant/kolmo/cad";
import { exportKhrBundleToGlb } from "@pinkaphant/kolmo/cars";
import { exportPersonBundleToKhrGlb } from "@pinkaphant/kolmo/people";
import { useStrictModeDispose } from "@pinkaphant/kolmo";
import { Download, Focus, Grid2x2, Redo2, RotateCcw, Undo2 } from "lucide-react";
import { compile, fields, fromGene, geneCode, presets, readRecipe, start, type Draft, type Field, type Station, type Value } from "./recipes.ts";
import "./studio.css";

const dispose = (bundle: KolmoAssetBundle) => disposeKhrBundle(bundle, { disposeTemplate: true });

function download(file: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function Model({ bundle, bounds, framing, grid }: {
  bundle: KolmoAssetBundle; bounds: Box3; framing: string; grid: boolean;
}) {
  const { camera, size, invalidate } = useThree();
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const center = bounds.getCenter(new Vector3());
  const radius = Math.max(bounds.getSize(new Vector3()).length() * 0.5, 0.1);
  const previous = useRef("");
  useLayoutEffect(() => {
    if (!(camera instanceof PerspectiveCamera) || !controls.current) return;
    const key = framing + "/" + size.width + "/" + size.height;
    if (key !== previous.current) {
      const halfFov = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(camera.aspect, 1));
      camera.position.set(1, 0.58, 1.25).setLength(1.08 * radius / Math.sin(halfFov));
      controls.current.target.set(0, 0, 0);
      controls.current.update();
      previous.current = key;
    }
    invalidate();
  }, [camera, size.width, size.height, radius, framing, invalidate]);
  const cell = 10 ** Math.floor(Math.log10(radius / 2));
  return <>
    <group position={center.negate()}><primitive object={bundle.scene} dispose={null} /></group>
    <OrbitControls ref={controls} makeDefault minDistance={radius / 20} maxDistance={radius * 20} />
    {grid && <Grid position={[0, bounds.min.y + center.y - 0.003, 0]} infiniteGrid
      cellSize={cell} sectionSize={cell * 5} cellColor="#37414a" sectionColor="#56626d" fadeDistance={radius * 8} />}
  </>;
}

function Control({ field, value, edit }: { field: Field; value: Value; edit: (value: Value) => void }) {
  return <label className="cad-control">
    <span>{field.label}</span>
    {field.type === "select" ? <select value={String(value)} onChange={e => edit(e.target.value)}>
      {field.choices.map(c => <option value={c.id} key={c.id}>{c.label}</option>)}
    </select> : field.type === "range" ? <>
      <output>{Number(Number(value).toFixed(3))}{field.unit}</output>
      <input type="range" min={field.min} max={field.max} step={field.step} value={Number(value)}
        onChange={e => edit(e.target.valueAsNumber)} />
    </> : field.type === "color" ? <input type="color" value={String(value)} onChange={e => edit(e.target.value)} />
      : <input type="checkbox" checked={Boolean(value)} onChange={e => edit(e.target.checked)} />}
  </label>;
}

type History = { past: Draft[]; current: Draft; future: Draft[] };
const histories = new Map<Station, History>();
function historyFor(id: Station) {
  if (!histories.has(id)) histories.set(id, { past: [], current: start(id), future: [] });
  return histories.get(id)!;
}

export default function CadStudio({ station = "cars", navigate, place }: {
  station?: Station;
  navigate?: (station: Station) => void;
  place?: (draft: Draft) => void;
}) {
  const [history, setHistory] = useState(() => historyFor(station));
  const { past, current: draft, future } = history;
  const [grid, showGrid] = useState(true);
  const [zoom, fit] = useState(0);
  const [status, report] = useState("");
  const [saving, setSaving] = useState(false);
  const [imported, setImported] = useState<{ name: string; bundle: KolmoAssetBundle }>();
  const pending = useRef(0);
  useLayoutEffect(() => () => { pending.current++; }, []);
  const generated = useMemo(() => {
    try { return { bundle: compile(draft), error: "" }; }
    catch (error) { return { bundle: null, error: String(error) }; }
  }, [draft]);
  useStrictModeDispose(generated.bundle, dispose);
  useStrictModeDispose(imported?.bundle, dispose);
  const bundle = imported?.bundle ?? generated.bundle;
  const bounds = useMemo(() => bundle && new Box3().setFromObject(bundle.scene), [bundle]);
  const dimensions = bounds?.getSize(new Vector3()).toArray().map(n => n.toFixed(2)).join(" × ");
  const name = imported?.name ?? draft.house?.name ?? (draft.gene !== undefined ? "Vehicle gene" :
    presets[draft.station].find(p => p.id === draft.preset)!.label);
  const groups = new Map<string,Field[]>();
  for (const field of fields(draft)) {
    if (!groups.has(field.group)) groups.set(field.group, []);
    groups.get(field.group)!.push(field);
  }
  function update(h: History) {
    pending.current++;
    setImported(undefined);
    report("");
    histories.set(h.current.station, h);
    if (h.current.station !== draft.station && navigate) navigate(h.current.station);
    else setHistory(h);
  }
  function edit(next: Draft) {
    const prior = historyFor(next.station);
    update({ past: [...prior.past.slice(-49), prior.current], current: next, future: [] });
  }
  async function open(file: File) {
    const id = ++pending.current;
    report("Reading " + file.name);
    try {
      if (/\.json$/i.test(file.name)) {
        const next = readRecipe(await file.text());
        if (id === pending.current) edit(next);
      } else {
        const raw = await loadKhrGlb(await file.arrayBuffer(), assetMetadataOptions());
        if (id !== pending.current) { disposeKhrBundle(raw, { disposeTemplate: true }); return; }
        try { setImported({ name: file.name, bundle: readKolmoBundle(raw) }); }
        catch (e) { disposeKhrBundle(raw, { disposeTemplate: true }); throw e; }
        fit(n => n + 1);
        report("");
      }
    } catch (error) { if (id === pending.current) report(String(error)); }
  }
  async function save() {
    if (!bundle) return;
    setSaving(true);
    try {
      const bytes = draft.station === "people" && !imported
        ? await exportPersonBundleToKhrGlb(bundle)
        : new Uint8Array(await exportKhrBundleToGlb(bundle)).buffer;
      download(new Blob([bytes], { type: "model/gltf-binary" }), name.replace(/\.glb$/i, "") + ".glb");
      report("Exported " + name);
    } catch (error) { report(String(error)); }
    finally { setSaving(false); }
  }
  return <main className="cad-studio">
    <section className="cad-stage" aria-label="3D preview">
      <Canvas frameloop="demand" camera={{ fov: 39, near: 0.005, far: 10000 }} dpr={[1, 1.75]}>
        <hemisphereLight args={["#f5faff", "#b8ad9e", 1.65]} />
        <directionalLight position={[8, 12, 9]} intensity={2.5} />
        <directionalLight position={[-4, 3, -6]} color="#bfdcff" intensity={2} />
        {bundle && bounds && !bounds.isEmpty() && <Model bundle={bundle} bounds={bounds} framing={draft.preset + "/" + zoom} grid={grid} />}
      </Canvas>
      <div className="cad-heading"><small>{draft.station} / CAD</small><h1>{name}</h1></div>
      <div className="cad-views">
        <button title="Frame model" aria-label="Frame model" onClick={() => fit(n => n+1)}><Focus size={17}/></button>
        <button title="Grid" aria-label="Grid" aria-pressed={grid} onClick={() => showGrid(!grid)}><Grid2x2 size={17}/></button>
      </div>
      {bundle && <div className="cad-stats">{dimensions} m · {bundle.bodies.length} bodies · {Object.keys(bundle.sockets).length} sockets</div>}
    </section>
    <aside>
      <div className="cad-actions"><strong>Inspector</strong>
        <button title="Undo" aria-label="Undo" disabled={!past.length || saving} onClick={() => update({past:past.slice(0,-1),current:past.at(-1)!,future:[draft,...future]})}><Undo2 size={16}/></button>
        <button title="Redo" aria-label="Redo" disabled={!future.length || saving} onClick={() => update({past:[...past,draft],current:future[0],future:future.slice(1)})}><Redo2 size={16}/></button>
        <button title="Reset preset" aria-label="Reset preset" disabled={saving} onClick={() => edit(start(draft.station, draft.preset))}><RotateCcw size={15}/></button>
      </div>
      <fieldset disabled={saving}>
        {imported ? <button onClick={() => update(history)}>Return to recipe</button> : <>
          <label>Preset<select value={draft.house || draft.gene !== undefined ? "" : draft.preset} onChange={e => edit(start(draft.station,e.target.value))}>
            {(draft.house || draft.gene !== undefined) && <option disabled value="">{name}</option>}
            {presets[draft.station].map(p => <option value={p.id} key={p.id}>{p.label}</option>)}
          </select></label>
          {draft.station === "cars" && <form onSubmit={e => {
            e.preventDefault();
            try { edit(fromGene(String(new FormData(e.currentTarget).get("gene")))); }
            catch (err) { report(String(err)); }
          }}><label htmlFor="gene">Vehicle gene</label><div className="cad-actions">
            <input id="gene" name="gene" key={geneCode(draft)} defaultValue={geneCode(draft)} required />
            <button>Decode</button>
          </div></form>}
          {[...groups].map(([group, items]) => <details key={group} open>
            <summary>{group}</summary>
            {items.map(field => <Control key={field.key} field={field} value={draft.values[field.key] ?? field.initial}
              edit={value => edit({ ...draft, values: { ...draft.values, [field.key]: value,
                ...(field.key === "bodyColorHex" && (draft.values.finish ?? items[0].initial) === "cad-harlequin" ? {finish:"factory-gloss"} : {}) } })} />)}
          </details>)}
        </>}
      </fieldset>
      <footer>
        <div role="status">{status || (!imported && generated.error)}</div>
        {place && !imported && <button className="cad-primary" disabled={!bundle || saving} onClick={() => place(draft)}>Test in World</button>}
        <div className="cad-actions">
          <label className="cad-file">Open GLB / JSON<input aria-label="Open GLB or JSON" type="file" accept=".glb,.json" disabled={saving} onChange={e => {
            const f = e.target.files?.[0]; e.target.value = ""; if (f) void open(f);
          }} /></label>
          {!imported && <button onClick={() => download(new Blob([JSON.stringify({ schema: "kolmo.station.v1", ...draft }, null, 2)], { type: "application/json" }),draft.preset+".json")}>Save JSON</button>}
        </div>
        <button disabled={!bundle || saving} onClick={save}><Download size={15}/>{saving ? "Exporting…" : "Export GLB"}</button>
      </footer>
    </aside>
  </main>;
}
