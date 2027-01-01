import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@pinkaphant/drei/core/OrbitControls.js";
import { PerspectiveCamera } from "@pinkaphant/drei/core/PerspectiveCamera.js";
import { Html } from "@pinkaphant/drei/web/Html.js";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { KhrCad } from "@khr3/r3f";
import type { CompiledCadDocument, KhrCadDocument } from "@khr3/cad";
import { Stage } from "./stage.tsx";
import * as T from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { compileAssetRevision, type AssetRevision } from "../../src/assetRecipe.ts";
import { admitAsset, hasAuthoredPhysics, loadRawGatePreview } from "../../src/gate.ts";
import { disposeObjectTree } from "../../src/cad/presentation.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import type { Session } from "./lineupStorage.ts";

export type Source = AssetRevision | Blob;
/** A CAD asset is its schema. The stage draws it with <KhrCad>; the bundle here only measures and lists its bodies. */
export type Loaded = {scene:T.Object3D; bundle?:KolmoAssetBundle; document?:KhrCadDocument; dispose:()=>void};

/** Each caller owns a fresh compiled scene. Nothing here writes to the stored revision. */
export async function load(source:Source):Promise<Loaded> {
    let bundle:KolmoAssetBundle;
    if (source instanceof Blob) {
        const bytes = await source.arrayBuffer();
        if (!hasAuthoredPhysics(bytes)) {
            const raw = await loadRawGatePreview(bytes);
            const dispose = () => disposeObjectTree(raw.scene,{disposeTextures:true});
            if (!raw.meshCount) { dispose(); throw Error("No mesh in this model"); }
            return {scene:raw.scene,dispose};
        }
        bundle = (await admitAsset(bytes)).bundle;
    } else bundle = compileAssetRevision(source).bundle;
    const document = !(source instanceof Blob) && source.kind === "cad" ? source.document : undefined;
    return {scene:bundle.scene,bundle,document,dispose:()=>disposeKhrBundle(bundle)};
}

export type Row = {id:string; name:string; source:Source};
type Slot = {source:Source; loaded?:Loaded; error?:string};
/** Keep the last good model on stage until its replacement has compiled. */
export function useLoaded(rows:Row[]) {
    const slots = useRef(new Map<string,Slot>());
    const [,refresh] = useState(0);
    useEffect(()=>{
        const live = slots.current;
        for (const [id,slot] of live) if (!rows.some(r=>r.id===id)) {
            live.delete(id);
            setTimeout(()=>slot.loaded?.dispose(),200);
        }
        for (const {id,source} of rows) {
            const old = live.get(id);
            if (old?.source === source) continue;
            const next:Slot = {source,loaded:old?.loaded};
            live.set(id,next);
            load(source).then(loaded=>{
                if (live.get(id) !== next) { loaded.dispose(); return; }
                const previous = next.loaded;
                next.loaded = loaded;
                refresh(n=>n+1);
                if (previous) setTimeout(previous.dispose,200);
            },error=>{
                if (live.get(id) !== next) return;
                next.error = error instanceof Error ? error.message : String(error);
                refresh(n=>n+1);
            });
        }
        refresh(n=>n+1);
    },[rows]);
    return slots.current;
}

/** Nearly parallel, so candidates in a row read at one scale. */
const FOV = 14;

type Piece = {node:T.Object3D; home:T.Vector3; center:T.Vector3};
type Copy = {group:T.Group; owners:Map<T.Object3D,string>; pieces:Piece[]; size:T.Vector3; offset:T.Vector3};

/** The stage only ever moves this private copy. */
function copyOf({scene,bundle}:Loaded):Copy {
    scene.updateMatrixWorld(true);
    const inner = clone(scene);
    const pairs = new Map<T.Object3D,T.Object3D>();
    (function pair(a:T.Object3D,b:T.Object3D) {
        pairs.set(a,b);
        a.children.forEach((child,i)=>b.children[i] && pair(child,b.children[i]));
    })(scene,inner);
    const owners = new Map<T.Object3D,string>();
    for (const part of [...bundle?.bodies ?? [],...bundle?.wheels ?? [],...bundle?.propellers ?? []]) {
        const node = pairs.get(part.object);
        if (node) owners.set(node,part.nodeName);
    }
    const group = new T.Group();
    group.add(inner);
    group.updateMatrixWorld(true);
    const nodes:T.Object3D[] = [];
    if (owners.size > 1) nodes.push(...owners.keys());
    else inner.traverse(n=>{ if (n instanceof T.Mesh && !(n instanceof T.SkinnedMesh) && n.material?.visible !== false) nodes.push(n); });
    const pieces = nodes.flatMap(node=>{
        const box = new T.Box3().setFromObject(node);
        return box.isEmpty() || !node.parent ? [] : [{node,home:node.position.clone(),center:box.getCenter(new T.Vector3())}];
    });
    const box = new T.Box3().setFromObject(group,true);
    const center = box.getCenter(new T.Vector3());
    return {group,owners,pieces,size:box.getSize(new T.Vector3()),offset:new T.Vector3(-center.x,-box.min.y,-center.z)};
}

/** The pieces of the scene <KhrCad> mounted, measured in its own frame. Nothing is cloned. */
function liveCopy(root:T.Object3D, bodies:readonly string[], size:T.Vector3, offset:T.Vector3):Copy {
    root.updateMatrixWorld(true);
    const inverse = root.matrixWorld.clone().invert();
    const owners = new Map<T.Object3D,string>();
    for (const name of bodies) {
        const node = root.getObjectByName(name);
        if (node && node !== root) owners.set(node,name);
    }
    const nodes:T.Object3D[] = [];
    if (owners.size > 1) nodes.push(...owners.keys());
    else root.traverse(n=>{ if (n instanceof T.Mesh && n.material?.visible !== false) nodes.push(n); });
    const pieces = nodes.flatMap(node=>{
        const box = new T.Box3().setFromObject(node).applyMatrix4(inverse);
        return box.isEmpty() || !node.parent ? [] : [{node,home:node.position.clone(),center:box.getCenter(new T.Vector3())}];
    });
    return {group:root as T.Group,owners,pieces,size,offset};
}

/** Offsets are measured from the assembled pose, so amount 0 is an exact restore. */
function explode({group,pieces}:Copy, amount:number) {
    for (const {node,home} of pieces) node.position.copy(home);
    group.updateMatrixWorld(true);
    if (!amount) return;
    const middle = pieces.reduce((sum,p)=>sum.add(p.center),new T.Vector3()).divideScalar(pieces.length || 1);
    const inverse = group.matrixWorld.clone().invert();
    const moves = pieces.map(p=>({node:p.node,target:p.node.getWorldPosition(new T.Vector3()).applyMatrix4(inverse)
        .addScaledVector(p.center.clone().sub(middle),amount).applyMatrix4(group.matrixWorld)}));
    for (const {node,target} of moves) {
        node.position.copy(node.parent!.worldToLocal(target));
        node.updateMatrixWorld(true);
    }
}

function ownerOf({owners}:Copy, start:T.Object3D) {
    let node:T.Object3D | null = start;
    while (node && !owners.has(node)) node = node.parent;
    return node ? owners.get(node)! : "";
}

type Look = {spread:number;part:string;off:ReadonlySet<string>;active:boolean};

/** Explode, outline the picked part and hide switched-off parts on whatever copy is on stage. */
function useLook(copy:Copy|undefined,{spread,part,off,active}:Look) {
    const invalidate = useThree(s=>s.invalidate);
    useLayoutEffect(()=>{
        if (!copy) return;
        explode(copy,active ? spread : 0);
        invalidate();
        return () => { explode(copy,0); };
    },[copy,spread,active,invalidate]);
    useLayoutEffect(()=>{
        const root = copy && active && [...copy.owners].find(([,name])=>name===part)?.[0];
        if (!copy || !root) return;
        const material = new T.LineBasicMaterial({color:"#ffb43d",toneMapped:false,depthTest:false,transparent:true});
        const lines:T.LineSegments[] = [];
        (function visit(node:T.Object3D) {
            if (!node.visible || (node !== root && copy.owners.has(node))) return;
            if (node instanceof T.Mesh && node.material?.visible !== false) {
                const line = new T.LineSegments(new T.EdgesGeometry(node.geometry,32),material);
                line.raycast = () => {};
                line.renderOrder = 12;
                lines.push(line);
                node.children.forEach(visit);
                node.add(line);
            } else node.children.forEach(visit);
        })(root);
        invalidate();
        return () => {
            for (const line of lines) { line.removeFromParent(); line.geometry.dispose(); }
            material.dispose();
            invalidate();
        };
    },[copy,part,active,invalidate]);
    useLayoutEffect(()=>{
        const changed:T.Object3D[] = [];
        if (copy && active && off.size) copy.group.traverse(node=>{
            if (node instanceof T.Mesh && node.visible && off.has(ownerOf(copy,node))) { node.visible = false; changed.push(node); }
        });
        invalidate();
        return () => { for (const node of changed) node.visible = true; };
    },[copy,off,active,invalidate]);
}

type Placed = Look & {copy:Copy;x:number;pick:(part:string)=>void};
function picker(copy:Copy|undefined,{active,off,pick}:Pick<Placed,"active"|"off"|"pick">) {
    return (e:ThreeEvent<MouseEvent>)=>{
        if (e.delta > 4 || !copy) return;
        const name = ownerOf(copy,e.object);
        if (active && off.has(name)) return;
        e.stopPropagation();
        pick(name);
    };
}

/** A mesh with no recipe, or an assembly the Workshop builds, on stage as its private copy. */
function Model({copy,x,...look}:Placed) {
    useLook(copy,look);
    return <group position={[x+copy.offset.x,copy.offset.y,copy.offset.z]} onClick={picker(copy,look)}>
        <primitive object={copy.group} dispose={null}/></group>;
}

// A schema names its own bodies, and those are the names in the scene <KhrCad> mounts.
const names = new WeakMap<KhrCadDocument,readonly string[]>();
function bodyNames(document:KhrCadDocument) {
    let list = names.get(document);
    if (!list) names.set(document,list=document.bodies.map(b=>b.id));
    return list;
}

/** A CAD asset on stage: its schema in <KhrCad>, placed by the measured copy. */
function CadModel({document,bodies,copy:measured,x,...look}:Placed & {document:KhrCadDocument;bodies:readonly string[]}) {
    const [live,setLive] = useState<Copy>();
    const compiled = useCallback((c:CompiledCadDocument)=>setLive(liveCopy(c.scene,bodies,measured.size,measured.offset)),[bodies,measured]);
    useLook(live,look);
    return <group position={[x+measured.offset.x,measured.offset.y,measured.offset.z]} onClick={picker(live,look)}>
        <KhrCad document={document} simulate={false} handles={false} onCompiled={compiled}/></group>;
}

function Frame({ids,width,height,depth,saved}:{ids:string;width:number;height:number;depth:number;saved:RefObject<Session["camera"]>}) {
    const {camera,size,invalidate,get} = useThree();
    const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
    const framed = useRef("");
    useEffect(()=>{
        const orbit = controls.current;
        // The view's own camera becomes the default a render after mount. Frame that one, not the one it replaces.
        if (!orbit || !ids || framed.current === ids || get().camera !== camera) return;
        const first = !framed.current;
        framed.current = ids;
        if (first && saved.current?.ids === ids) {
            camera.position.fromArray(saved.current.position);
            orbit.target.fromArray(saved.current.target);
        } else {
            // Candidates keep the author's viewing angle. Only the distance adapts.
            const back = (first ? new T.Vector3(.62,.42,1) : camera.position.clone().sub(orbit.target)).normalize();
            const right = new T.Vector3(0,1,0).cross(back).normalize(), up = back.clone().cross(right);
            const tall = Math.tan(T.MathUtils.degToRad(FOV/2)), wide = tall*size.width/size.height;
            const corner = new T.Vector3();
            let distance = 0;
            for (let i=0;i<8;i++) {
                corner.set(i&1?width/2:-width/2,i&2?height/2:-height/2,i&4?depth/2:-depth/2);
                // Leave room for the title and the candidate strip.
                distance = Math.max(distance,corner.dot(back)+Math.max(Math.abs(corner.dot(right))/(wide*.86),Math.abs(corner.dot(up))/(tall*.66)));
            }
            orbit.target.set(0,height/2,0).addScaledVector(up,-distance*tall*.08);
            camera.position.copy(orbit.target).addScaledVector(back,distance);
        }
        const reach = camera.position.distanceTo(orbit.target);
        camera.near = reach/200;
        camera.far = reach*50;
        camera.updateProjectionMatrix();
        orbit.update();
        invalidate();
    },[ids,width,height,depth,camera,size,saved,invalidate,get]);
    return <OrbitControls ref={controls} makeDefault enableDamping={false} onChange={()=>{
        if (framed.current) saved.current = {ids:framed.current,position:camera.position.toArray(),target:controls.current!.target.toArray()};
    }}/>;
}

export function WorkstationStage({rows,slots,active,part,off,pick,spread,camera}:{
    rows:Row[]; slots:Map<string,Slot>; active:string; part:string; off:ReadonlySet<string>; pick:(id:string,part:string)=>void;
    spread:number; camera:RefObject<Session["camera"]>;
}) {
    const cache = useRef(new WeakMap<Loaded,Copy>());
    const models = rows.flatMap(row=>{
        const loaded = slots.get(row.id)?.loaded;
        if (!loaded) return [];
        let copy = cache.current.get(loaded);
        if (!copy) cache.current.set(loaded,copy=copyOf(loaded));
        return [{row,copy,loaded}];
    });
    const gap = Math.max(0,...models.map(m=>m.copy.size.x))*.18;
    const width = models.reduce((sum,m)=>sum+m.copy.size.x,0)+gap*Math.max(0,models.length-1);
    let edge = -width/2;
    const placed = models.map(m=>{ const x = edge+m.copy.size.x/2; edge += m.copy.size.x+gap; return {...m,x}; });
    const height = Math.max(0,...models.map(m=>m.copy.size.y)), depth = Math.max(0,...models.map(m=>m.copy.size.z));
    const extent = Math.hypot(width,height,depth) || 1;
    const ready = models.length === rows.length ? rows.map(r=>r.id).join() : "";
    return <Stage missed={()=>pick(active,"")}>
        <PerspectiveCamera makeDefault fov={FOV}/>
        <hemisphereLight args={["#fffdf8","#c8d5e0",1.75]}/>
        <directionalLight position={[4,7,6]} intensity={2.3}/>
        <directionalLight position={[-4,4,-5]} intensity={1.1}/>
        {models.length > 0 && <gridHelper args={[extent*4,40,"#658473","#2f4138"]}/>}
        {placed.map(({row,copy,x,loaded})=>{
            const look = {copy,x,spread,part,off,active:row.id===active,pick:(name:string)=>pick(row.id,name)};
            return loaded.document
                ? <CadModel key={row.id} {...look} document={loaded.document} bodies={bodyNames(loaded.document)}/>
                : <Model key={row.id} {...look}/>;
        })}
        {placed.length > 1 && placed.map(({row,copy,x})=><Html key={row.id} center position={[x,copy.size.y+extent*.04,0]} zIndexRange={[5,1]}>
            <button className="stage-label" aria-pressed={row.id===active} onClick={()=>pick(row.id,"")}>{row.name}</button></Html>)}
        <Frame ids={ready} {...{width,height,depth}} saved={camera}/>
    </Stage>;
}
