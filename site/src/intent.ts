import { Box3, Mesh, SkinnedMesh, Vector3 } from "three";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { compileAssetRevision } from "../../src/assetRecipe.ts";
import { measures, withMeasures, type Revision } from "./carLineup.ts";

export type Extents = Partial<Record<"x"|"y"|"z",number>>;
const axes = ["x","y","z"] as const;
const metres:Record<string,number> = {m:1,cm:.01,mm:.001,in:.0254,ft:.3048};

/** Visible size of the compiled asset: width, height and length in metres. */
export function extents(revision:Revision) {
    const {bundle} = compileAssetRevision(revision);
    try {
        bundle.scene.updateMatrixWorld(true);
        const box = new Box3();
        bundle.scene.traverseVisible(node=>{
            if (node instanceof Mesh && !(node instanceof SkinnedMesh) && node.material?.visible !== false) box.union(new Box3().setFromObject(node));
        });
        if (box.isEmpty()) box.setFromObject(bundle.scene);
        return box.getSize(new Vector3());
    } finally { disposeKhrBundle(bundle); }
}

/** Solve the recipe's own free lengths until the compiled asset has the requested size.
 * Locked fields and expressions never move. Returns the fields that carry the fit. */
export function fitExtents(start:Revision, target:Extents, locks:readonly string[]) {
    const wanted = axes.filter(a=>target[a] !== undefined);
    if (wanted.some(a=>!(target[a]! > 0))) throw Error("A target size must be positive");
    let revision = start;
    let size = extents(revision);
    const free = measures(start).filter(f=>f.unit in metres && f.expression === undefined && !locks.includes(f.id) && f.value > 0);
    const slope = new Map<string,Vector3>();
    for (const f of free) {
        const step = f.value*1.04 <= f.max ? 1.04 : .96;
        const value = f.step >= 1 ? Math.round(f.value*step) : f.value*step;
        if (value === f.value) continue;
        try { slope.set(f.id,extents(withMeasures(start,{[f.id]:value})).sub(size).divideScalar(value/f.value-1)); }
        catch { /* This field cannot move on its own. */ }
    }
    const used = new Set<string>();
    // A locked or limited axis must not stop the others from being solved.
    const stuck = new Set<string>();
    for (let pass=0;pass<12;pass++) {
        const miss = wanted.filter(a=>!stuck.has(a)).map(a=>({axis:a,gap:target[a]!-size[a]})).sort((a,b)=>Math.abs(b.gap)-Math.abs(a.gap));
        if (!miss.length || Math.abs(miss[0].gap) <= target[miss[0].axis]!*.002) break;
        const {axis,gap} = miss[0];
        const now = measures(revision);
        // Prefer the field that moves this axis most and the others least.
        const best = [...slope].map(([id,s])=>({id,s:s[axis],score:s[axis]**2/(s.lengthSq()+1e-9)*Math.abs(s[axis])}))
            .filter(row=>{ const f = now.find(n=>n.id===row.id)!; const grow = gap*row.s > 0; return Math.abs(row.s) > 1e-5 && (grow ? f.value < f.max : f.value > f.min); })
            .sort((a,b)=>b.score-a.score)[0];
        if (!best) { stuck.add(axis); continue; }
        const f = now.find(n=>n.id===best.id)!, stock = free.find(n=>n.id===best.id)!;
        const value = Math.min(f.max,Math.max(f.min,f.value+gap/best.s*stock.value));
        const next = f.step >= 1 ? Math.round(value) : +value.toPrecision(6);
        if (next === f.value) { stuck.add(axis); continue; }
        revision = withMeasures(revision,{[best.id]:next});
        used.add(best.id);
        size = extents(revision);
    }
    const left = wanted.filter(a=>Math.abs(target[a]!-size[a]) > target[a]!*.02)
        .map(a=>({x:"width",y:"height",z:"length"})[a]+" reached "+size[a].toFixed(3)+" m of "+target[a]!.toFixed(3)+" m");
    if (left.length) throw Error("Cannot reach that size: "+left.join(", ")+". Unlock a dimension that controls it, or use a size inside the recipe's range.");
    return {revision,used:[...used],size};
}

const words:Record<string,{axis?:"x"|"y"|"z";field:RegExp}> = {
    wide:{axis:"x",field:/^width$/i},width:{axis:"x",field:/^width$/i},
    tall:{axis:"y",field:/^height$/i},high:{axis:"y",field:/^height$/i},height:{axis:"y",field:/^height$/i},
    long:{axis:"z",field:/^length$/i},length:{axis:"z",field:/^length$/i},
    deep:{axis:"z",field:/^depth$/i},depth:{axis:"z",field:/^depth$/i},
};
const filler = new Set("a an the with and of in is by it to for make me x wide width tall high height long length deep depth m cm mm ft kg".split(" "));

/** Read a plain sentence as a catalog assembly plus measurements. */
export function readIntent(text:string, catalog:readonly {key:string;name:string;domain:string}[]) {
    const value = "(\\d+(?:\\.\\d+)?)\\s*(mm|cm|m|in|ft)";
    const names = Object.keys(words).join("|");
    const target:Extents = {};
    const fields:{field:RegExp;value:number;axis:"x"|"y"|"z"}[] = [];
    const rest = text.toLowerCase().replace(new RegExp(value+"\\s*(?:-\\s*)?("+names+")\\b|\\b("+names+")\\s*(?:of|is|=|:)?\\s*"+value,"g"),(_,n1,u1,w1,w2,n2,u2)=>{
        const word = words[w1 ?? w2], size = +(n1 ?? n2)*metres[u1 ?? u2];
        fields.push({field:word.field,value:size,axis:word.axis!});
        target[word.axis!] = size;
        return " ";
    });
    const tokens = rest.split(/[^a-z0-9]+/).filter(w=>w.length > 1 && !filler.has(w));
    const ranked = catalog.map(row=>{
        const name = (row.key.split("/").pop()+" "+row.name).toLowerCase().split(/[^a-z0-9]+/);
        const hits = tokens.filter(t=>name.some(n=>n===t || n+"s"===t || n===t+"s")).length;
        return {key:row.key,score:hits ? hits+hits/new Set(name).size : 0};
    }).filter(r=>r.score).sort((a,b)=>b.score-a.score);
    return {key:ranked[0]?.key,fields,target,tokens};
}

/** Width ÷ height of the subject, measured against the background colour at the image corners. */
export async function silhouette(file:Blob) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1,320/Math.max(bitmap.width,bitmap.height));
    const w = Math.max(1,Math.round(bitmap.width*scale)), h = Math.max(1,Math.round(bitmap.height*scale));
    const context = new OffscreenCanvas(w,h).getContext("2d",{willReadFrequently:true})!;
    context.drawImage(bitmap,0,0,w,h);
    bitmap.close();
    const {data} = context.getImageData(0,0,w,h);
    const at = (x:number,y:number) => data.subarray((y*w+x)*4,(y*w+x)*4+4);
    const corners = [at(0,0),at(w-1,0),at(0,h-1),at(w-1,h-1)];
    const back = [0,1,2,3].map(c=>corners.map(p=>p[c]).sort((a,b)=>a-b).slice(1,3).reduce((s,n)=>s+n/2,0));
    const rows = new Uint32Array(h), columns = new Uint32Array(w);
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
        const p = at(x,y);
        const different = back[3] < 32 ? p[3] > 96 : Math.hypot(p[0]-back[0],p[1]-back[1],p[2]-back[2]) > 42;
        if (different) { rows[y]++; columns[x]++; }
    }
    const span = (counts:Uint32Array, needed:number) => {
        const first = counts.findIndex(n=>n>=needed), last = counts.reduce((end,n,i)=>n>=needed?i:end,-1);
        return first < 0 ? 0 : last-first+1;
    };
    const width = span(columns,Math.max(2,h*.01)), height = span(rows,Math.max(2,w*.01));
    if (width < 8 || height < 8) throw Error("No subject stands out from the background in this image");
    if (width >= w-1 && height >= h-1) throw Error("The subject touches every edge. Use an image with a plain margin around it");
    return width/height;
}
