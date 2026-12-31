import {useMemo,useRef, useState} from "react";
import {Box3, Vector3} from "three";
import {disposeKhrBundle} from "@khr3/core/bundle";
import {ARCHETYPE_CATALOG} from "../../src/archetypes.ts";
import {WORKSTATIONS} from "../../src/workstation.ts";
import {exportAssetRevision} from "../../src/assetRecipe.ts";
import {admitGameAsset} from "../../src/gate.ts";
import {AssetThumb} from "./AssetThumb.tsx";
import {generatedPreview} from "./assetPreviews.ts";
import {AssetStage,usePreview} from "./AssetStage.tsx";
import {AssetGateForm,meters} from "./AssetGateForm.tsx";
import {batch, portable,type Entry} from "./carLineup.ts";
import type {Lineup} from "./useLineup.ts";

const domains = [...Object.values(WORKSTATIONS),{domain:"CAD",archetypes:ARCHETYPE_CATALOG.filter(a=>a.kind==="cad" && a.key!=="parametric_car").map(a=>a.key)}];
function save(name:string,blob:Blob) {
    const a=document.createElement("a");
    a.href=URL.createObjectURL(blob);
    a.download=name;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function file(recipe:unknown,name:string) {
    return new File([JSON.stringify(recipe)],name+".json");
}

export function AssetLineup({line,edit}:{line:Lineup;edit:(row:Entry)=>void}) {
    const {current,other,items}=line;
    const [domain,setDomain]=useState(domains[0]);
    const [seed,setSeed]=useState(1);
    const [error,warn]=useState("");
    const [spread,explode]=useState(false);
    const [gate,review]=useState("");
    const files=useRef<HTMLInputElement>(null);
    const a=usePreview(current?.revision ?? current?.original);
    const dimensions=useMemo(()=>a?.preview && meters(new Box3().setFromObject(a.preview.scene,true).getSize(new Vector3())),[a]);
    const b=usePreview(other?.revision ?? other?.original);
    const family=current?.revision?.kind==="workshop"?current.revision.document.key:current?.revision?.archetype;
    const showGate=current?.glb && (gate===current.id || (!current.revision && !other && gate!=="off"));
    async function run(action:()=>Promise<unknown>) {
        warn("");
        try {await action();} catch(e) {warn(String(e));}
    }
    function ingest(input:File[]) {warn("");review("");void line.ingest(input);}
    return <div className="cad lineup" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();ingest([...e.dataTransfer.files]);}}>
        <header>
            <button onClick={()=>line.show(false)}>← CAD Studio</button>
            <strong>Asset lineup</strong>
            <span className="cad-spacer"/>
            <input hidden type="file" ref={files} multiple accept=".json,.yaml,.yml,.glb,.vrm" onChange={e=>{ingest(Array.from(e.target.files??[]));e.target.value="";}}/>
            <button onClick={()=>files.current?.click()}>Import</button>
            {items.length>0 && <button onClick={()=>run(async()=>save("lineup.json",await portable(items)))}>Save lineup</button>}
        </header>
        <div className="stock">
            <select aria-label="Domain" value={domain.domain} onChange={e=>setDomain(domains.find(d=>d.domain===e.target.value)!)}>
                {domains.map(d=><option key={d.domain} value={d.domain}>{d.domain} · {d.archetypes.length}</option>)}
            </select>
            <div className="stock-grid">{domain.archetypes.map(key=>{
                const entry=ARCHETYPE_CATALOG.find(e=>e.key===key)!;
                return <button key={key} title={key} onClick={()=>ingest([file({archetype:key},entry.id)])}>
                    <AssetThumb alt="" source={generatedPreview("stock/"+key,()=>entry.build())}/>
                    {entry.id.replaceAll(/[-_]/g," ")}
                </button>;
            })}</div>
        </div>
        <main>
            {showGate ? <AssetGateForm key={current.id} original={current.original} authored={!!current.bodies}
                label="Export playable GLB" admit={target=>run(async()=>{
                    const result=await admitGameAsset(await current.original.arrayBuffer(),target);
                    try {
                        save(current.name+".gated.glb",new Blob([result.glb]));
                        line.update(current.id,{decision:"keep"});
                    } finally {disposeKhrBundle(result.bundle);}
                })}/> : a?.preview ? <>
                <AssetStage subject={a.preview} beside={b?.preview} spread={spread?1:0}/>
                <footer><span>{current.name} · {dimensions}</span>
                    {other && <span>{other.name}</span>}
                </footer>
            </> : <p>{current ? a?.error ?? "Building…" : "Choose an archetype or drop files here."}</p>}
        </main>
        <aside>
            {line.failures.map(f=><p role="alert" key={f.id}>{f.name} · {f.message}</p>)}
            {error && <p role="alert">{error}</p>}
            {b?.error && <p role="alert">{other?.name} · {b.error}</p>}
            {current && <>
                <div className="entries">{items.map(row=><button key={row.id} aria-pressed={current.id===row.id}
                    onClick={()=>{line.select(row.id);warn("");review("");}}>{row.decision==="keep"?"✓ ":row.decision==="reject"?"× ":""}{row.name}</button>)}</div>
                <label>Compare with<select value={other?.id??"solo"} onChange={e=>{line.compare(e.target.value);review("off");}}>
                    <option value="solo">None</option>
                    {items.filter(row=>row!==current).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
                </select></label>
                <div className="cad-row">
                    {current.revision && <button className="primary" disabled={!a?.preview} onClick={()=>edit(current)}>Edit</button>}
                    {current.glb && <button onClick={()=>review(showGate?"off":current.id)}>{showGate?"Inspect":"Gate"}</button>}
                    {!showGate && <button aria-pressed={spread} onClick={()=>explode(!spread)}>{spread?"Assemble":"Explode"}</button>}
                    <button onClick={()=>save(current.name,current.original)}>Original</button>
                    {current.revision && <button onClick={()=>run(async()=>save(current.name+".glb",new Blob([(await exportAssetRevision(current.revision!)).slice()]))) }>Export GLB</button>}
                </div>
                <textarea placeholder="Review notes" value={current.note} onChange={e=>line.update(current.id,{note:e.target.value})}/>
                <div className="cad-row">{(["keep","reject"] as const).map(decision=><button key={decision}
                    aria-pressed={current.decision===decision} onClick={()=>line.update(current.id,{decision:current.decision===decision?"unreviewed":decision})}>{decision}</button>)}</div>
                {family && <div className="cad-row"><label>Seed<input type="number" min="0" value={seed} onChange={e=>setSeed(+e.target.value)}/></label>
                    <button onClick={()=>run(async()=>line.add(await batch(seed,3,family)))}>Generate 3</button></div>}
            </>}
            <details><summary>Recipe · YAML or JSON</summary>
                <form onSubmit={e=>{e.preventDefault();ingest([new File([String(new FormData(e.currentTarget).get("text"))],"recipe.yaml")]);}}>
                    <textarea name="text" required defaultValue="archetype: screens/flat-monitor"/><button>Build</button>
                </form>
            </details>
        </aside>
    </div>;
}
