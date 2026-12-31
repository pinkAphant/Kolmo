import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Download, Eye, EyeOff, GitBranch, Lock, Redo2, Undo2, Unlock, Upload } from "lucide-react";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { ARCHETYPE_CATALOG } from "../../src/archetypes.ts";
import { compileAssetRevision, exportAssetRevision } from "../../src/assetRecipe.ts";
import { admitAsset } from "../../src/gate.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { AssetThumb } from "./AssetThumb.tsx";
import { generatedPreview, rawPreview } from "./assetPreviews.ts";
import { AssetGateForm } from "./AssetGateForm.tsx";
import { recipes } from "./catalog.ts";
import { COMPILER, batch, derive, digest, measures, portable, readAssets, withMeasures, type Entry, type Measure, type Revision } from "./carLineup.ts";
import type { Lineup, Tool } from "./useLineup.ts";
import { WorkstationStage, load, useLoaded, type Row } from "./WorkstationStage.tsx";
import { fitExtents, readIntent, silhouette, type Extents } from "./intent.ts";
import { Box3, Vector3 } from "three";
import "./gate.css";

const TOOLS:Tool[] = ["Generate","Edit","Explode"];
const tidy = (name:string) => name.replace(/\.(json|ya?ml|glb|vrm)$/i,"").replace(/[-_]/g," ");
const stock = [
    ...recipes.map(r=>({key:r.key,name:r.name,domain:r.schema.domain,thumbnail:r.thumbnail})),
    ...ARCHETYPE_CATALOG.filter(a=>a.kind==="cad" && a.key!=="parametric_car").map(a=>({key:a.key,
        name:a.key.replace(/^\d+_/,"").replaceAll("_"," "),domain:"CAD · "+a.group,thumbnail:generatedPreview("stock/"+a.key,()=>a.build())})),
];
const groups = [...new Set(stock.map(s=>s.domain))];

/** Recipe limits arrive as a list of schema issues. */
function explain(error:unknown) {
    const issues = (error as {issues?:{code:string;path:PropertyKey[];message:string;maximum?:number;minimum?:number}[]})?.issues;
    if (!issues) return error instanceof Error ? error.message : String(error);
    return issues.map(i=>i.path.join(".")+(i.maximum !== undefined ? " can be at most "+i.maximum : i.minimum !== undefined ? " must be at least "+i.minimum : ": "+i.message)).join("\n");
}
const showCard = (node:HTMLDivElement|null) => node?.scrollIntoView({block:"nearest",inline:"nearest"});
function save(name:string,blob:Blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function parse(text:string):unknown {
    const value = text.trim(), found = /^(-?[\d.]+(?:e-?\d+)?)\s*([a-z°"'µ/³²]*)$/i.exec(value);
    if (!found) return value;
    return found[2] ? {value:+found[1],unit:found[2]==="°"?"deg":found[2]} : +found[1];
}

function Dimension({field,locked,lock,preview,commit}:{field:Measure;locked:boolean;lock:()=>void;preview:(v:unknown)=>void;commit:(v:unknown)=>void}) {
    const shown = field.expression ?? Number(field.value.toFixed(4))+(field.unit && field.unit !== "count" ? " "+field.unit : "");
    const slider = useRef<HTMLInputElement>(null);
    return <div className="dimension" data-field={field.id}>
        <label>{field.label}<input type="text" key={shown} defaultValue={shown} aria-label={field.label}
            title={field.expression ? "= "+Number(field.value.toFixed(4))+" "+field.unit : "A number, a measurement such as 35 cm, or an expression"}
            onKeyDown={e=>{ if (e.key==="Enter") e.currentTarget.blur(); if (e.key==="Escape") { e.currentTarget.value=shown; e.currentTarget.blur(); } }}
            onBlur={e=>{ if (e.target.value.trim() && e.target.value !== shown) commit(parse(e.target.value)); }}/></label>
        <button type="button" aria-label={(locked?"Unlock ":"Lock ")+field.label} aria-pressed={locked} disabled={!!field.expression} onClick={lock}>
            {locked || field.expression ? <Lock/> : <Unlock/>}</button>
        <input ref={slider} disabled={field.expression !== undefined} type="range" aria-label={field.label+" slider"} key={"s"+field.value} defaultValue={field.value} min={field.min} max={field.max} step={field.step}
            onInput={e=>preview(e.currentTarget.valueAsNumber)}
            onPointerUp={e=>commit(e.currentTarget.valueAsNumber)} onKeyUp={e=>commit(e.currentTarget.valueAsNumber)}/>
    </div>;
}

function Tree({bundle,part,off,toggle,pick}:{bundle:KolmoAssetBundle;part:string;off:ReadonlySet<string>;toggle:(id:string)=>void;pick:(id:string)=>void}) {
    const children = new Map<string,string[]>();
    const names = new Set(bundle.bodies.map(b=>b.nodeName));
    const put = (parent:string,id:string) => children.set(parent,[...children.get(parent) ?? [],id]);
    for (const b of bundle.bodies) {
        const parent = b.joint?.connectedNodeName;
        put(parent && names.has(parent) && parent !== b.nodeName ? parent : "",b.nodeName);
    }
    const root = children.get("")?.[0] ?? "";
    for (const w of bundle.wheels) if (!names.has(w.nodeName)) put(root,w.nodeName);
    const seen = new Set<string>();
    function branch(parent:string):React.ReactNode {
        return <ul>{(children.get(parent) ?? []).map(id=>{
            if (seen.has(id)) return null;
            seen.add(id);
            return <li key={id}><button data-part={id} aria-pressed={id===part} onClick={()=>pick(id)}
                ref={node=>{ if (node && id===part) node.scrollIntoView({block:"nearest"}); }}>{id.replace(/_/g," ")}</button><button className="eye" aria-label={(off.has(id)?"Show ":"Hide ")+id} aria-pressed={off.has(id)} onClick={()=>toggle(id)}>{off.has(id)?<EyeOff/>:<Eye/>}</button>{children.has(id) && branch(id)}</li>;
        })}</ul>;
    }
    return <div className="tree">{branch("")}</div>;
}

export function AssetLineup({line,edit}:{line:Lineup;edit:(row:Entry)=>void}) {
    const {current,items,tool,setTool,compared} = line;
    const [panel,setPanel] = useState<"Assets"|"Properties"|"History">("Assets");
    const [part,setPart] = useState("");
    const [off,setOff] = useState<ReadonlySet<string>>(new Set());
    const [spread,setSpread] = useState(0);
    const [draft,setDraft] = useState<{id:string;revision:Revision}>();
    const [peek,setPeek] = useState("");
    const [error,warn] = useState("");
    const [busy,setBusy] = useState("");
    const [query,setQuery] = useState("");
    const [seed,setSeed] = useState(1);
    const [count,setCount] = useState(3);
    const [intent,setIntent] = useState<"Seeds"|"Text"|"Image"|"Mesh">("Seeds");
    const [reference,setReference] = useState<File>();
    const [gateOff,setGateOff] = useState("");
    const files = useRef<HTMLInputElement>(null);

    const snapshot = peek ? current?.log.find(s=>s.id===peek) : undefined;
    const shown = draft && draft.id===current?.id ? draft.revision : snapshot?.revision ?? current?.revision;
    const rows = useMemo<Row[]>(()=>{
        const list = compared.length > 1 && current && compared.includes(current.id) ? items.filter(i=>compared.includes(i.id)) : current ? [current] : [];
        return list.map(i=>({id:i.id,name:tidy(i.name),source:i.id===current?.id && shown ? shown : i.revision ?? i.original}));
    },[items,compared,current,shown]);
    const slots = useLoaded(rows);
    const slot = current && slots.get(current.id), loaded = slot?.loaded, bundle = loaded?.bundle;
    const fields = useMemo(()=>{ try { return shown ? measures(shown) : []; } catch { return []; } },[shown]);
    const committed = useMemo(()=>{ try { return current?.revision ? measures(current.revision) : []; } catch { return []; } },[current?.revision]);
    const locks = current?.locks ?? committed.filter(f=>f.authored).map(f=>f.id);
    const showGate = current?.glb && !current.revision && !current.bodies && gateOff !== current.id && compared.length < 2;
    const body = bundle?.bodies.find(b=>b.nodeName===part), wheel = bundle?.wheels.find(w=>w.nodeName===part);


    async function run(label:string, action:()=>unknown) {
        warn(""); setBusy(label);
        try { await action(); } catch (e) { warn(explain(e)); } finally { setBusy(""); }
    }
    function choose(id:string) {
        if (id !== current?.id) { setOff(new Set()); setPart(""); setPeek(""); setDraft(undefined); setSpread(0); }
        line.select(id); warn("");
    }
    function change(id:string, value:unknown, commit:boolean) {
        if (!current?.revision) return;
        try {
            const revision = withMeasures(current.revision,{[id]:value});
            if (!commit) { setDraft({id:current.id,revision}); return; }
            compileCheck(revision);
            const label = committed.find(f=>f.id===id)?.label ?? id;
            const after = measures(revision).find(f=>f.id===id);
            line.edit(current.id,revision,label+" → "+(after?.expression ?? Number(after?.value.toFixed(4))+" "+after?.unit));
            if (!locks.includes(id)) line.update(current.id,{locks:[...locks,id]});
            setDraft(undefined); setPeek(""); warn("");
        } catch (e) { setDraft(undefined); warn(explain(e)); }
    }
    function compileCheck(revision:Revision) { disposeKhrBundle(compileAssetRevision(revision).bundle); }
    function tune(section:"joints"|"materials", patch:Record<string,number>, label:string) {
        if (current?.revision?.kind !== "workshop") return;
        const doc = current.revision.document, old = doc[section] as Record<string,Record<string,number>> | undefined;
        const revision:Revision = {kind:"workshop",document:{...doc,[section]:{...old,[part]:{...old?.[part],...patch}}}};
        void run("",()=>{ compileCheck(revision); line.edit(current.id,revision,label); });
    }
    const pick = (key:string) => run("Opening",async()=>{
        const file = new File([JSON.stringify({archetype:key})],key.split("/").pop()+".json");
        const [entry] = await readAssets(file);
        const old = items.find(i=>i.digest===entry.digest);
        line.setCompared([]);
        if (old) choose(old.id); else { choose(entry.id); line.add([entry]); }
    });
    const generate = () => run("Generating",async()=>{
        if (!current) return;
        const accepted = items.flatMap(i=>i.decision==="keep" && i.revision ? [i.revision] : []);
        const made = await batch(seed,count,current,locks,accepted);
        line.add(made);
        line.select(current.id);
        line.setCompared([current.id,...made.map(m=>m.id)]);
        setSeed(seed+count);
    });
    /** Text, image and mesh all end in the same place: solved recipe dimensions, then seeded alternatives. */
    const fromIntent = (form:FormData) => run("Generating",async()=>{
        let base = current!, revision:Revision | undefined = base.revision, target:Extents = {}, text = String(form.get("text") ?? "").trim();
        const held = new Set<string>();
        if (intent==="Text") {
            if (/^\s*[{[]|^\s*[\w]+\s*:/m.test(text)) { await line.ingest([new File([text],"recipe.yaml")]); return; }
            const read = readIntent(text,stock);
            if (!read.key && !read.fields.length) throw Error("Name a catalog asset or a size, such as “flat monitor 70 cm wide”");
            if (read.key) {
                [base] = await readAssets(new File([JSON.stringify({archetype:read.key})],read.key.split("/").pop()+".json"));
                revision = base.revision;
            }
            if (!revision) throw Error("This mesh has no recipe to generate from");
            target = {...read.target};
            for (const {field,value,axis} of read.fields) {
                const found = measures(revision).find(f=>field.test(f.label) && ["m","mm","cm"].includes(f.unit));
                if (!found) continue;
                if (value*({m:1,cm:100,mm:1000}[found.unit]!) > found.max || value*({m:1,cm:100,mm:1000}[found.unit]!) < found.min)
                    throw Error(found.label+" allows "+found.min+" to "+found.max+" "+found.unit);
                revision = withMeasures(revision,{[found.id]:{value,unit:"m"}});
                held.add(found.id);
                delete target[axis];
            }
        } else {
            if (!reference) throw Error("Choose a "+intent.toLowerCase()+" first");
            if (!revision) throw Error("Select an asset with a recipe to generate from");
            if (intent==="Image") {
                const ratio = await silhouette(reference), across = form.get("view")==="side" ? "z" : "x";
                const known = +String(form.get("size")), tall = form.get("known")==="height";
                if (!(known > 0)) throw Error("Enter the real size of the subject");
                target = {y:tall?known:known/ratio,[across]:tall?known*ratio:known};
            } else {
                const mesh = await load(reference);
                try {
                    const size = new Box3().setFromObject(mesh.scene,true).getSize(new Vector3());
                    target = {x:size.x,y:size.y,z:size.z};
                } finally { mesh.dispose(); }
            }
            text = reference.name;
        }
        if (Object.keys(target).length) {
            const fit = fitExtents(revision!,target,[...held,...(base.id===current!.id ? locks : [])]);
            revision = fit.revision;
            fit.used.forEach(id=>held.add(id));
        }
        const extra:Partial<Entry> = {locks:[...new Set([...(base.id===current!.id ? locks : []),...held])],
            intent:{kind:intent as "Text"|"Image"|"Mesh",text,digest:reference && intent!=="Text" ? await digest(await reference.arrayBuffer()) : undefined},
            reference:intent==="Text" ? undefined : reference};
        const fitted = await derive(base,revision!,tidy(base.name)+" · "+intent.toLowerCase(),extra);
        const more = count > 1 ? await batch(seed,count-1,fitted,fitted.locks!) : [];
        line.add([fitted,...more.map(m=>({...m,intent:fitted.intent,reference:fitted.reference}))]);
        setSeed(seed+Math.max(0,count-1));
    });
    const exportGlb = () => run("Exporting",async()=>save(tidy(current!.name).replaceAll(" ","-")+".glb",
        current!.revision ? new Blob([(await exportAssetRevision(current!.revision)).slice()]) : current!.original));
    const head = current?.log.find(s=>s.id===current.head), redo = current?.log.filter(s=>s.parent===current.head).at(-1);
    const review = current && <section className="review">
        <div className="cad-row">{([["keep","Accept"],["reject","Reject"]] as const).map(([decision,label])=><button key={decision} aria-pressed={current.decision===decision}
            onClick={()=>line.update(current.id,{decision:current.decision===decision?"unreviewed":decision})}>{label}</button>)}
            <span className="rank" role="group" aria-label="Rank">{[1,2,3,4,5].map(n=><button key={n} aria-label={"Rank "+n} aria-pressed={current.rank>=n}
                onClick={()=>line.update(current.id,{rank:current.rank===n?0:n})}>★</button>)}</span></div>
        <textarea aria-label="Review notes" placeholder="Notes on this candidate" value={current.note} onChange={e=>line.update(current.id,{note:e.target.value})}/>
    </section>;

    return <div className="cad lineup" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void line.ingest([...e.dataTransfer.files]);}}>
        <header>
            <nav className="tools" aria-label="Tools">{TOOLS.map(t=><button key={t} aria-pressed={tool===t}
                disabled={!current} onClick={()=>{ setTool(t); if (t!=="Explode") setSpread(0); }}>{t}</button>)}</nav>
            <span className="cad-spacer"/>
            <button aria-label="Undo" disabled={!head?.parent} onClick={()=>line.goto(current!.id,head!.parent!)}><Undo2/></button>
            <button aria-label="Redo" disabled={!redo} onClick={()=>line.goto(current!.id,redo!.id)}><Redo2/></button>
            <input hidden type="file" ref={files} multiple accept=".json,.yaml,.yml,.glb,.vrm" onChange={e=>{void line.ingest(Array.from(e.target.files??[]));e.target.value="";}}/>
            <button onClick={()=>files.current?.click()}><Upload/> Import</button>
            <button className="primary" disabled={!current || !!busy} onClick={exportGlb}><Download/> Export GLB</button>
        </header>
        <div className="controls">
            {!current ? <p>Pick an asset from the catalog.</p> : tool==="Generate" ? <>
                <h2>Generate</h2>
                <div className="cad-views four">{(["Seeds","Text","Image","Mesh"] as const).map(k=><button key={k} aria-pressed={intent===k}
                    onClick={()=>{setIntent(k);setReference(undefined);warn("");}}>{k}</button>)}</div>
                <form className="intent" onSubmit={e=>{e.preventDefault(); if (intent==="Seeds") void generate(); else void fromIntent(new FormData(e.currentTarget));}}>
                    {intent==="Text" ? <><textarea name="text" required aria-label="Description or recipe" defaultValue="flat monitor 70 cm wide 45 cm high"/>
                        <p>Names a catalog assembly and its sizes. A YAML or JSON recipe works too.</p></>
                    : intent==="Image" ? <><label>Reference image<input type="file" accept="image/*" onChange={e=>setReference(e.target.files?.[0])}/></label>
                        <div className="cad-row"><label>View<select name="view"><option value="front">Front</option><option value="side">Side</option></select></label>
                            <label>Known<select name="known"><option value="height">Height</option><option value="width">Width</option></select></label>
                            <label>Metres<input name="size" type="number" min={.001} step="any" required/></label></div>
                        <p>Fits <strong>{tidy(current.name)}</strong> to the outline in the picture.</p></>
                    : intent==="Mesh" ? <><label>Reference mesh<input type="file" accept=".glb,.vrm" onChange={e=>setReference(e.target.files?.[0])}/></label>
                        <p>Fits <strong>{tidy(current.name)}</strong> to the size of this mesh. The mesh itself is kept unchanged.</p></>
                    : <p>Unlocked dimensions vary around <strong>{tidy(current.name)}</strong>. Locked ones stay exact.</p>}
                    <div className="cad-row"><label>Seed<input type="number" min={0} value={seed} onChange={e=>setSeed(+e.target.value)}/></label>
                        <label>Count<input type="number" min={1} max={12} value={count} onChange={e=>setCount(+e.target.value)}/></label></div>
                    <button className="primary" disabled={!!busy || (intent!=="Text" && !current.revision)}>{busy || "Generate "+count}</button>
                </form>
                <div className="locks">{committed.filter(f=>f.unit!=="count").map(f=><label key={f.id}><input type="checkbox" disabled={!!f.expression}
                    checked={!!f.expression || locks.includes(f.id)} onChange={()=>line.update(current.id,{locks:locks.includes(f.id)?locks.filter(l=>l!==f.id):[...locks,f.id]})}/>
                    {f.label}<output>{f.expression ?? Number(f.value.toFixed(3))+" "+f.unit}</output></label>)}</div>
            </> : tool==="Edit" ? <>
                <h2>Dimensions</h2>
                {current.revision ? <button className="primary" onClick={()=>edit(current)}>Open detailed editor</button> : <><p>This mesh has no editable recipe.</p>
                    {current.glb && !current.bodies && !showGate && <button className="primary" onClick={()=>{setGateOff("");line.setCompared([]);}}>Orient and size mesh</button>}
                    {showGate && <button onClick={()=>setGateOff(current.id)}>View on stage</button>}</>}
                {fields.map(f=><Dimension key={current.id+f.id} field={f} locked={locks.includes(f.id)}
                    lock={()=>line.update(current.id,{locks:locks.includes(f.id)?locks.filter(l=>l!==f.id):[...locks,f.id]})}
                    preview={v=>change(f.id,v,false)} commit={v=>{ if (v!==committed.find(c=>c.id===f.id)?.value) change(f.id,v,true); else setDraft(undefined); }}/>)}
            </> : tool==="Explode" ? <>
                <h2>Explode</h2>
                <button className="primary" onClick={()=>setSpread(spread?0:1)}>{spread?"Restore assembly":"Explode"}</button>
                <label className="cad-range">Spread<output>{Math.round(spread*100)}%</output><input type="range" aria-label="Spread" min={0} max={2} step={.01} value={spread} onChange={e=>setSpread(+e.target.value)}/></label>
                <p>Inspection only. The saved revision and its physics never move.</p>
            </> : null}
            {error && <p role="alert">{error}</p>}
            {slot?.error && <p role="alert">{slot.error}</p>}
            {line.failures.map(f=><p role="alert" key={f.id}><strong>{f.name}</strong> {f.message} <button onClick={()=>line.dismiss(f.id)}>Dismiss</button></p>)}
        </div>
        <main>
            {showGate ? <AssetGateForm key={current.id} original={current.original} authored={false} label="Accept derived copy" admit={target=>run("Building copy",async()=>{
                const result = await admitAsset(await current.original.arrayBuffer(),target);
                disposeKhrBundle(result.bundle);
                const [entry] = await readAssets(new File([result.glb],tidy(current.name)+" sized.glb"));
                line.add([{...entry,origin:{id:current.id,name:current.name,digest:current.digest}}]);
            })}/> : <WorkstationStage rows={rows} slots={slots} active={current?.id ?? ""} part={part} off={off} spread={spread} camera={line.camera}
                pick={(id,name)=>{ if (id!==current?.id) choose(id); setPart(name); if (name) setPanel("Properties"); }}/>}
            {current && <div className="stage-title"><strong>{tidy(current.name)}</strong>{snapshot ? "Previewing "+snapshot.label : head?.label}
                {snapshot && <button onClick={()=>setPeek("")}>Back to current</button>}</div>}
            <div className="strip">{items.map(i=><div key={i.id} data-entry={i.id} data-decision={i.decision} className={i.id===current?.id?"is-current":""}
                ref={i.id===current?.id ? showCard : undefined}>
                <button title={i.name} onClick={()=>{ if (!compared.includes(i.id)) line.setCompared([]); choose(i.id); }}>
                    <AssetThumb alt="" source={i.revision ? generatedPreview("lineup/"+JSON.stringify(i.revision.document),()=>compileAssetRevision(i.revision!).bundle)
                        : rawPreview("lineup/"+i.digest,()=>i.original.arrayBuffer())}/><span>{tidy(i.name)}</span>
                    <small>{i.decision==="keep"?"Accepted":i.decision==="reject"?"Rejected":"Unreviewed"}{i.rank?" · "+i.rank+"★":""}</small></button>
                <label><input type="checkbox" checked={compared.includes(i.id)} onChange={()=>{
                    const base = compared.length ? compared : current ? [current.id] : [];
                    const next = base.includes(i.id) && compared.length ? base.filter(c=>c!==i.id) : [...new Set([...base,i.id])];
                    line.setCompared(next.length > 1 ? next : []);
                    if (current && !next.includes(current.id) && next[0]) choose(next[0]);
                }}/>Compare</label></div>)}</div>
        </main>
        <aside>
            <div className="cad-views" role="tablist">{(["Assets","Properties","History"] as const).map(p=><button key={p} role="tab" aria-selected={panel===p} aria-pressed={panel===p} onClick={()=>setPanel(p)}>{p}</button>)}</div>
            {panel==="Assets" ? <>
                <input type="search" aria-label="Search catalog" placeholder={"Search "+stock.length+" assets"} value={query} onChange={e=>setQuery(e.target.value)}/>
                {groups.map(g=>{
                    const found = stock.filter(s=>s.domain===g && query.toLowerCase().split(/\s+/).every(w=>(s.key+" "+s.name+" "+g).toLowerCase().includes(w)));
                    return found.length > 0 && <section key={g}><h2>{g} · {found.length}</h2><div className="stock-grid">{found.map(s=><button key={s.key} data-key={s.key} title={s.key} onClick={()=>pick(s.key)}>
                        {s.thumbnail && <AssetThumb alt="" source={s.thumbnail}/>}{s.name}</button>)}</div></section>;
                })}
            </> : !current ? null : panel==="Properties" ? <>
                {bundle ? <section><h2>Parts · {bundle.bodies.length+bundle.wheels.length}</h2>{off.size > 0 && <button onClick={()=>setOff(new Set())}>Show all parts</button>}<Tree bundle={bundle} part={part} pick={setPart} off={off}
                    toggle={id=>setOff(old=>{const next=new Set(old);if(!next.delete(id))next.add(id);return next;})}/></section> : <p>Reference mesh. No separate parts.</p>}
                {body && <section><h2>{part.replace(/_/g," ")}</h2>
                    <p>{body.mass ? body.mass.toFixed(3)+" kg · " : ""}{body.colliders.length} colliders{body.joint ? " · "+body.joint.kind+" to "+body.joint.connectedNodeName.replace(/_/g," ") : ""}</p>
                    {current.revision?.kind==="workshop" && <>
                        {body.joint?.drive && body.joint.limits && <label className="cad-range">Resting position<output/><input type="range" key={part+current.head} min={0} max={1} step={.01}
                            defaultValue={current.revision.document.joints[part]?.fraction ?? 0} onPointerUp={e=>tune("joints",{fraction:e.currentTarget.valueAsNumber},part+" position")}/></label>}
                        {body.colliders[0] && <label className="cad-range">Friction<output>{(body.colliders[0].friction ?? .5).toFixed(2)}</output><input type="range" key={"f"+part+current.head} min={0} max={3} step={.01}
                            defaultValue={body.colliders[0].friction ?? .5} onPointerUp={e=>tune("materials",{friction:e.currentTarget.valueAsNumber},part+" friction")}/></label>}
                    </>}</section>}
                {wheel && <section><h2>{part.replace(/_/g," ")}</h2><p>Radius {Math.round(wheel.radius*1000)} mm · width {Math.round(wheel.width*1000)} mm · travel {Math.round(wheel.travel*1000)} mm</p></section>}
                {review}
                <section><h2>Identity</h2><p>{current.revision?.kind==="workshop" ? current.revision.document.key : current.revision ? "KHR3 drawing" : "Original GLB"}
                    {current.seed !== undefined && <><br/>Seed {current.seed}</>}{current.intent && <><br/>{current.intent.kind}: {current.intent.text}</>}{current.origin && <><br/>Made from {tidy(current.origin.name)}</>}
                    <br/>Source {current.digest.slice(0,12)}<br/>{current.compiler ?? COMPILER}</p>
                    <button onClick={()=>save(current.name,current.original)}>Download original</button></section>
            </> : <>
                <section><h2>Revisions · {current.log.length}</h2>{[...current.log].reverse().map(s=><div className="revision" key={s.id} aria-current={s.id===current.head}>
                    <strong>{s.label}</strong><small>{new Date(s.at).toLocaleTimeString()}{s.id===current.head?" · current":""}</small>
                    <div className="cad-row"><button aria-pressed={peek===s.id} disabled={s.id===current.head} onClick={()=>setPeek(peek===s.id?"":s.id)}>Preview</button>
                        <button disabled={s.id===current.head} onClick={()=>{setPeek("");line.goto(current.id,s.id);}}>Restore</button>
                        <button onClick={()=>run("Branching",async()=>{setPeek("");await line.fork(current,s.id);})}><GitBranch/> Branch</button></div></div>)}</section>
                <section><h2>Session</h2><p>{line.saved}</p><button onClick={()=>run("Saving",async()=>save("lineup.json",await portable(items)))}><Box/> Save lineup file</button></section>
            </>}
        </aside>
    </div>;
}
