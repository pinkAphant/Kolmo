import { useState, useEffect, useMemo, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useThree } from "@react-three/fiber";
import { Box3, Mesh, Vector3, NoToneMapping } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Download, Shuffle, Plus, Lock, Unlock, RotateCcw, Upload, SlidersHorizontal } from "lucide-react";
import { trainCarStencil, sampleCarStencil, editCarDimensions,
    compileKolmogorovRecipeBundle, disposeRigBundle, exportKolmogorovCarGlb,
    type CarRecipe, type CarMeasurements, type VehicleArchetypeId } from "../../src/cars/index.ts";
import { RANGES, defaultValue } from "../../src/cars/recipeRanges.ts";
import { ARCHETYPE_SPECS } from "../../src/cars/garage/vehicleSpecs.ts";
import styles from "./stencil.css?inline";

const views = { "3D": [1, .42, .84], Side: [1, 0, 0], Front: [0, 0, 1], Rear: [0, 0, -1] };
type View = keyof typeof views;
function Studio({car, view}: {car: CarRecipe; view: View}) {
    const {camera, gl, invalidate, size} = useThree();
    const bundle = useMemo(() => compileKolmogorovRecipeBundle(car), [car]);
    const bounds = useMemo(() => {
        bundle.scene.traverse(obj => { if (obj instanceof Mesh) obj.castShadow = true; });
        return new Box3().setFromObject(bundle.scene);
    }, [bundle]);
    useEffect(() => () => disposeRigBundle(bundle), [bundle]);
    useEffect(() => {
        camera.position.set(...views[view] as [number,number,number]).normalize().multiplyScalar(10);
        const orbit = new OrbitControls(camera, gl.domElement);
        orbit.zoomToCursor = true;
        orbit.rotateSpeed = .65;
        orbit.addEventListener("change", () => invalidate());
        orbit.update();
        invalidate();
        const fit = (e: KeyboardEvent) => {
            if (e.code !== "KeyF" || e.ctrlKey || e.metaKey || e.altKey) return;
            camera.position.sub(orbit.target).normalize().multiplyScalar(10);
            orbit.target.set(0,0,0);
            camera.zoom = previousFit.current || camera.zoom;
            camera.updateProjectionMatrix();
            orbit.update();
            invalidate();
        };
        window.addEventListener("keydown", fit);
        return () => { window.removeEventListener("keydown", fit); orbit.dispose(); };
    }, [view, camera, gl, invalidate]);
    const length = bounds.max.z - bounds.min.z;
    const previousFit = useRef(0);
    useEffect(() => {
        if (!size.width || !size.height) return;
        const fit = Math.min(size.width / (length * 1.22), size.height / 4.3);
        camera.zoom = previousFit.current ? camera.zoom * fit / previousFit.current : fit;
        previousFit.current = fit;
        camera.updateProjectionMatrix();
        invalidate();
    }, [camera, size.width, size.height, length, invalidate]);
    const center = bounds.getCenter(new Vector3());
    return <>
        <hemisphereLight args={["#fffafa","#cbc9ca",1.6]}/>
        <directionalLight position={[4,8,5]} intensity={1.2} castShadow shadow-mapSize={[2048,2048]} shadow-bias={-.0002}/>
        <directionalLight position={[-5,3,-5]} intensity={.65}/>
        <primitive object={bundle.scene} position={center.negate()} dispose={null}/>
        <mesh rotation-x={-Math.PI/2} position-y={bounds.min.y-.005+center.y} receiveShadow>
            <planeGeometry args={[30,30]}/><shadowMaterial opacity={.2}/>
        </mesh>
    </>;
}
function save(name: string, data: unknown) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(data instanceof Uint8Array ? new Blob([new Uint8Array(data)]) :
        new Blob([JSON.stringify(data,null,2)], {type:"application/json"}));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
const controls = [
    ["lengthM","Length","m"],["widthM","Width","m"],["roofY","Roof height","m"],
    ["windshieldDeg","Windshield","°"],["rideHeightM","Lift","m"],["tireRadius","Tire radius","m"],
    ["tireWidth","Tire width","m"],["wheelSides","Wheel sides",""],
] as const;
const archetypes = Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[];
function Editor({id}: {id:VehicleArchetypeId}) {
    const storageKey = "kolmo-stencil-v2-" + id;
    const stock = useMemo<CarRecipe>(() => ({archetype:id,
        ...Object.fromEntries(controls.map(([k])=>[k,defaultValue(id,k)]))}), [id]);
    const [examples,setExamples] = useState<CarRecipe[]>(() => {
        try {
            const rows = JSON.parse(localStorage.getItem(storageKey) || "[]");
            if (rows.length) trainCarStencil(id, rows);
            return Array.isArray(rows) ? rows : [];
        } catch { return []; }
    });
    const [custom,setCustom] = useState(examples.length >= 2);
    const [seed,setSeed] = useState(1);
    const [pins,setPins] = useState<CarMeasurements>({});
    const [color,setColor] = useState("#f25925");
    const [open,setOpen] = useState(false);
    const [view,setView] = useState<View>("3D");
    const [error,setError] = useState("");
    const input = useRef<HTMLInputElement>(null);
    const model = useMemo(() => trainCarStencil(id, custom && examples.length ? examples : [stock]), [examples,custom,id,stock]);
    const [base,setBase] = useState(() => sampleCarStencil(model,1));
    const [edits,setEdits] = useState<CarMeasurements>({});
    const car = useMemo(() => ({...editCarDimensions(base,edits),bodyColorHex:color}), [id,base,edits,color]);
    function generate(training=model, locks=pins) {
        setBase(sampleCarStencil(training,seed+1,locks));
        setEdits({});
        setSeed(seed+1);
    }
    function update(rows: CarRecipe[]) {
        if (rows.length) trainCarStencil(id,rows);
        setExamples(rows);
        setError("");
        try { localStorage.setItem(storageKey, JSON.stringify(rows)); }
        catch { setError("Storage unavailable. Download examples before leaving."); }
    }
    return <main className={open?"open":""}>
        <section>
            <button className="toggle" title="Controls" aria-expanded={open} onClick={()=>setOpen(!open)}><SlidersHorizontal size={19}/></button>
            
            <Canvas orthographic renderer={{ shadows: true, toneMapping: NoToneMapping }} frameloop="demand" dpr={[1,2]}>
                <Studio car={car} view={view}/>
            </Canvas>
            <nav>{(Object.keys(views) as View[]).map(v=><button key={v} className={v===view?"active":""} onClick={()=>setView(v)}>{v}</button>)}</nav>
            
        </section>
        <aside>
            <div className="row"><small>ARCHETYPE</small><small>SEED {String(seed).padStart(4,"0")}</small></div>
            <select aria-label="Archetype" value={id} onChange={e=>choose(e.target.value as VehicleArchetypeId)}>
                {archetypes.map(i=><option value={i} key={i}>{i}</option>)}
            </select>
            <button className="primary" onClick={()=>generate()}><Shuffle size={17}/>Generate variation</button>
            <div className="row"><small>DIMENSIONS</small><button onClick={()=>setPins({})}><RotateCcw size={13}/>Reset pins</button></div>
            {controls.map(([k,label,unit])=>{
                const value = car[k] ?? defaultValue(id,k);
                const [min,max] = RANGES[k];
                const pinned = pins[k] !== undefined;
                return <div className="control" key={k}>
                    <label htmlFor={k}>{label}</label><output>{value.toFixed(unit==="m"?2:unit?1:0)} {unit}</output>
                    <button aria-label={(pinned?"Release ":"Pin ")+label} onClick={()=>{
                        const next = {...pins};
                        if(pinned) delete next[k]; else next[k]=value;
                        setPins(next);
                    }}>{pinned?<Lock size={14} color="#e94710"/>:<Unlock size={14}/>}</button>
                    <input id={k} type="range" value={value} min={min} max={max} step={unit==="m"?.01:unit?.5:1}
                        onChange={e=>{
                            const value = e.target.valueAsNumber;
                            setEdits(prev=>({...prev,[k]:value}));
                            setPins(prev=>({...prev,[k]:value}));
                        }}/>
                </div>;
            })}
            <div className="row paints">{["#f25925","#ffc541","#eceade","#628779","#448bdb","#363942"].map(c=>
                <button key={c} aria-label={"Paint "+c} className={c===color?"selected":""} style={{background:c}} onClick={()=>setColor(c)}/>)}
                <input aria-label="Custom paint" type="color" value={color} onChange={e=>setColor(e.target.value)}/></div>
            <hr/>
            <div className="row"><small>TRAINING</small><small>{custom?"CUSTOM":"STOCK"} · {model.count}</small></div>
            
            <div className="row actions">
                <button onClick={()=>update([...examples,car])}><Plus size={15}/>Save ({examples.length})</button>
                <button disabled={examples.length<2} onClick={()=>{setCustom(true);setPins({});generate(trainCarStencil(id,examples),{})}}>Fit & generate</button>
            </div>
            <div className="row">
                <input hidden type="file" accept=".json" ref={input} onChange={async e=>{
                    const file=e.target.files?.[0]; e.target.value="";
                    if (!file) return;
                    try {
                        const rows=JSON.parse(await file.text());
                        const list=Array.isArray(rows)?rows:[rows];
                        if (!list.length) throw Error("Empty dataset");
                        for(const row of list) trainCarStencil(id,[row]);
                        update([...examples,...list]);
                    } catch(err){setError(String(err))}
                }}/>
                <button onClick={()=>input.current?.click()}><Upload size={13}/>Import</button>
                <button disabled={!examples.length} onClick={()=>save(id+"-examples.json",examples)}>Examples ↓</button>
                <button disabled={!examples.length} onClick={()=>{update(examples.slice(0,-1));if(examples.length<=2)setCustom(false)}}>Undo save</button>
            </div>
            {custom&&<button onClick={()=>setCustom(false)}>Use stock</button>}
            {error&&<p role="alert">{error}</p>}
            <hr/>
            <div className="row actions"><button onClick={()=>save(id+"-model.json",model)}>Model ↓</button>
                <button onClick={()=>save(id+".json",car)}>Recipe ↓</button>
                <button className="dark" onClick={async()=>{try{save(id+".glb",await exportKolmogorovCarGlb(car))}catch(err){setError(String(err))}}}><Download size={14}/>GLB</button></div>
        </aside>
    </main>;
}
const root = createRoot(document.getElementById("root")!);
function choose(id:VehicleArchetypeId){
    root.render(<><style>{styles}</style><Editor key={id} id={id}/></>);
}
choose("car-2door-trunk");
