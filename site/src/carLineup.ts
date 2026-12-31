import { ARCHETYPE_CATALOG } from "../../src/archetypes.ts";
import { carRecipeDefault, CAR_RECIPE_RANGES, type VehicleArchetypeId } from "../../src/cars/index.ts";
import { rng } from "../../src/cars/recipeRanges.ts";
import { buildWorkshop, parseWorkshop, workshopRecipe, type WorkshopDocument } from "../../src/workstation.ts";
import { disposeRigBundle } from "../../src/cars/index.ts";
import { parseGlbJson } from "@khr3/core/glb";
import { bytesToBase64 } from "@khr3/core/headless";
import { parseCadData } from "../../src/cad/schemaAgnostic.ts";

export const chassis = ARCHETYPE_CATALOG.filter(a => a.kind === "workshop" && a.group === "chassis").map(a=>a.key);
export type Entry = { id:string; name:string; doc?:WorkshopDocument; file?:Blob; pick:boolean; note:string };
export const title = (key:string) => key.slice(8).replaceAll("-", " ");
export function entry(doc:WorkshopDocument, name=title(doc.key)):Entry {
    if (!chassis.includes(doc.key)) throw Error("Expected a chassis drawing");
    return { id:crypto.randomUUID(), name, doc, pick:false, note:"" };
}

const paint = ["#d55930","#477888","#dec589","#608c76","#a33b43","#a7b7cc","#6d628f","#e7ac45"];
const wheels = ["steelie","five-spoke","rally","turbofan","beadlock","lunar-mesh"];
export function batch(start:number, count:number, family="") {
    return Array.from({length:count}, (_,i) => {
        const n = start+i;
        const archetype = family || chassis[n % chassis.length];
        const rand = rng(n+412);
        const parameters:Record<string,number> = {};
        if (n >= chassis.length) {
            for (const key of ["widthM","roofY","windshieldDeg","tumblehomeDeg","noseTaperRatio","tireRadius","tireWidth","hoodSlopeDeg","tailRakeDeg"] as const) {
                const [lo,hi] = CAR_RECIPE_RANGES[key];
                const base = carRecipeDefault(archetype.slice(8) as VehicleArchetypeId,key);
                parameters[key] = +Math.max(lo,Math.min(hi,base+(rand()-.5)*(hi-lo)*.35)).toFixed(4);
            }
        }
        return entry(workshopRecipe({archetype,parameters,choices:{
            finish:"factory-gloss",bodyColorHex:paint[n%paint.length],
            wheelPreset:wheels[Math.floor(rand()*wheels.length)],
        }}), title(archetype)+" / "+(n+1));
    });
}

async function fromGLB(file:Blob,name:string):Promise<Entry> {
    const gltf = parseGlbJson(await file.arrayBuffer());
    const source = gltf.scenes?.[gltf.scene ?? 0]?.extras?.kolmoWorkshop;
    return {id:crypto.randomUUID(),file,name,pick:false,note:"",doc:source ? parseWorkshop(source) : undefined};
}
export async function readCars(file:File) {
    if (/\.glb$/i.test(file.name)) return [await fromGLB(file,file.name)];
    const data = parseCadData(await file.text());
    const rows = data.kolmoLineup === 1 && Array.isArray(data.cars) ? data.cars : [{doc:data,name:file.name}];
    return Promise.all(rows.map(async row => {
        const name = String(row.name ?? file.name);
        let car:Entry;
        if (typeof row.glb === "string") {
            const bytes = Uint8Array.from(atob(row.glb), c=>c.charCodeAt(0));
            car = await fromGLB(new Blob([bytes]), name);
        } else {
            const doc = row.doc?.version === 1 ? parseWorkshop(row.doc) : workshopRecipe(row.doc);
            car = entry(doc,name);
            disposeRigBundle(buildWorkshop(doc).bundle);
        }
        return {...car,note:String(row.note ?? ""),pick:row.pick === true};
    }));
}
export async function portable(cars:Entry[]) {
    const rows = [];
    for (const {name,note,pick,doc,file} of cars) {
        const glb = file && bytesToBase64(new Uint8Array(await file.arrayBuffer()));
        rows.push({name,note,pick,doc,glb});
    }
    return new Blob([JSON.stringify({kolmoLineup:1,cars:rows})],{type:"application/json"});
}

// Store file blobs as structured clones so a reload preserves the actual uploaded bytes.
export function storage() {
    return new Promise<IDBDatabase>((resolve,reject)=>{
        const open = indexedDB.open("kolmo-lineup",1);
        open.onupgradeneeded = ()=>open.result.createObjectStore("lineup");
        open.onsuccess = ()=>resolve(open.result);
        open.onerror = ()=>reject(open.error);
    });
}
export function saved(db:IDBDatabase) {
    return new Promise<Entry[]|undefined>((resolve,reject)=>{
        const get = db.transaction("lineup").objectStore("lineup").get("cars");
        get.onsuccess = ()=>resolve(get.result);
        get.onerror = ()=>reject(get.error);
    });
}
