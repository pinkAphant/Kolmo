import {editStep, snapEdits} from "./cadEdits.ts";
import { parseGlbJson } from "@khr3/core/glb";
import { bytesToBase64 } from "@khr3/core/headless";
import { ARCHETYPE_CATALOG, getWorkshopArchetype } from "../../src/archetypes.ts";
import { cadSourceInfo, readAssetInput, resolveAssetRecipe } from "../../src/assetRecipe.ts";
import { parseCadData } from "../../src/cad/schemaAgnostic.ts";
import { inputSchema } from "../../src/workshopParameters.ts";
import { parseWorkshop, toWorkshopRecipe, workshopInputs, type WorkshopDocument } from "../../src/workstation.ts";
import { rng, type CarNumericKey } from "../../src/cars/recipeRanges.ts";
import { carRecipeDefault, CAR_RECIPE_RANGES, sampleCarStencil, trainCarStencil,
    type CarMeasurements, type CarRecipe, type VehicleArchetypeId } from "../../src/cars/index.ts";
import { applyCadRecipeParams } from "@khr3/cad/declarative";
import { resolveCadParams } from "@khr3/cad";
import kolmo from "../../package.json";
import khr3 from "@khr3/cad/package.json";
import { z } from "zod";

export type Revision = ReturnType<typeof resolveAssetRecipe>;
/** Identifies the code that turns a stored recipe into geometry. */
export const COMPILER = "kolmo@" + kolmo.version + " khr3@" + khr3.version;
export type Snapshot = {id:string; parent?:string; label:string; at:number; compiler:string; revision:Revision};
const decision = z.enum(["unreviewed", "keep", "reject"]);
const review = z.object({
    name: z.string(), decision: decision.default("unreviewed"),
    rank: z.number().int().min(0).max(5).default(0), note: z.string().default(""),
    seed: z.number().int().optional(),
    vaultKey: z.string().optional(),
    vaultRevision: z.string().optional(),
    compiler: z.string().optional(),
    /** The asset and exact revision this candidate was made from. */
    origin: z.object({id:z.string(), name:z.string(), digest:z.string(), snapshot:z.string().optional()}).optional(),
    locks: z.array(z.string()).optional(),
    /** What the author asked for. Reference bytes stay with the asset in this browser. */
    intent: z.object({kind:z.enum(["Text","Image","Mesh"]), text:z.string(), digest:z.string().optional()}).optional(),
});
export type Entry = z.infer<typeof review> & {
    id: string;
    original: Blob;
    digest: string;
    glb: boolean;
    bodies: number;
    source?: Revision;
    revision?: Revision;
    history?: {past: WorkshopDocument[]; future: WorkshopDocument[]};
    log: Snapshot[];
    head: string;
    reference?: Blob;
};
export const chassis = ARCHETYPE_CATALOG.filter(a=>a.group === "chassis" && a.kind === "workshop").map(a=>a.key);
const paint = ["#d55930","#477888","#dec589","#608c76","#a33b43","#a7b7cc","#6d628f","#e7ac45"];

export async function digest(data: ArrayBuffer) {
    const hash = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}

async function original(blob: Blob, name: string): Promise<Entry> {
    const data = await blob.arrayBuffer();
    const id = crypto.randomUUID();
    const common = { ...review.parse({name, compiler:COMPILER}), id, original: blob, digest: await digest(data) };
    const glb = data.byteLength >= 4 && new DataView(data).getUint32(0, true) === 0x46546c67;
    const result = readAssetInput(data);
    if (glb) {
        const source = result.kind === "reference" ? undefined : result;
        // Authored physics is independent of the presence of an editable recipe.
        const json = parseGlbJson(data);
        const bodies = json.nodes?.filter(node=>node.extensions?.KHR_physics_rigid_bodies).length ?? 0;
        return { ...common, glb:true, bodies, source, revision:source, ...begin(source) };
    }
    if (result.kind === "reference") throw Error("Missing GLB geometry");
    const source = result;
    return { ...common, glb:false, bodies:0, source, revision:source, ...begin(source) };
}

function begin(revision?: Revision): Pick<Entry,"log"|"head"> {
    if (!revision) return {log:[],head:""};
    const id = crypto.randomUUID();
    return {log:[{id,label:"Original",at:Date.now(),compiler:COMPILER,revision}],head:id};
}
const same = (a?:Revision, b?:Revision) => JSON.stringify(a?.document) === JSON.stringify(b?.document)
    && JSON.stringify(cadSourceInfo(a)) === JSON.stringify(cadSourceInfo(b));

/** Append a revision. Earlier snapshots are never rewritten, including after an undo. */
export function record(entry:Entry, revision:Revision, label:string): Entry {
    if (same(entry.log.find(s=>s.id===entry.head)?.revision, revision)) return {...entry,revision};
    const next:Snapshot = {id:crypto.randomUUID(),parent:entry.head || undefined,label,at:Date.now(),compiler:COMPILER,revision};
    return {...entry,revision,log:[...entry.log,next],head:next.id};
}
/** Move to an existing revision without creating or removing one. */
export function checkout(entry:Entry, id:string): Entry {
    const target = entry.log.find(s=>s.id===id);
    return target ? {...entry,revision:target.revision,head:id,history:undefined} : entry;
}
/** A new asset whose original is this exact recipe. */
export async function derive(parent:Entry, revision:Revision, name:string, extra:Partial<Entry> = {}): Promise<Entry> {
    const child = await original(new Blob([JSON.stringify(portableRecipe(revision))],{type:"application/json"}),name);
    return {...child,origin:{id:parent.id,name:parent.name,digest:parent.digest,snapshot:parent.head},...extra};
}
export async function branch(entry:Entry, snapshot = entry.head): Promise<Entry> {
    const source = entry.log.find(s=>s.id===snapshot);
    if (!source) throw Error("Unknown revision");
    const child = await original(new Blob([JSON.stringify(portableRecipe(source.revision))],{type:"application/json"}),entry.name.replace(/\.(json|ya?ml|glb)$/i,"")+" branch");
    return {...child,locks:entry.locks,seed:entry.seed,origin:{id:entry.id,name:entry.name,digest:entry.digest,snapshot}};
}
function portableDocument(revision:Revision) {
    const kolmoSource = cadSourceInfo(revision);
    return kolmoSource ? {...revision.document, kolmoSource} : revision.document;
}
function portableRecipe(revision:Revision) {
    return revision.kind === "workshop" ? toWorkshopRecipe(revision.document) : portableDocument(revision);
}

export type Measure = {id:string; label:string; unit:string; value:number; min:number; max:number; step:number; authored:boolean; expression?:string};
/** Every free dimension of a revision, in its own declared unit. */
export function measures(revision:Revision): Measure[] {
    if (revision.kind === "workshop") {
        const {document} = revision;
        const authored = workshopInputs(document).parameters;
        return Object.entries(inputSchema(getWorkshopArchetype(document.key)).shape).flatMap(([id,field])=>{
            const number = field.unwrap();
            const meta = number.meta() as {default?:number; unit?:string; title?:string} | undefined;
            const value = document.parameters[id] ?? meta?.default;
            if (typeof value !== "number") return [];
            const integer = number.isInt;
            const low = number.minValue ?? -Infinity, high = number.maxValue ?? Infinity;
            const min = Number.isFinite(low) ? low : value/2, max = Number.isFinite(high) && high < 1e6 ? high : Math.max(1,value*2);
            return [{id,label:meta?.title ?? words(id),unit:meta?.unit ?? "",value,min,max,
                step:integer ? 1 : +((max-min)/500).toPrecision(1) || .001,
                authored:Object.hasOwn(authored,id),expression:document.expressions?.[id]}];
        });
    }
    const values = resolveCadParams(revision.document);
    return (revision.document.params ?? []).map(p=>({id:p.id,label:p.label ?? words(p.id),unit:p.unit,value:values[p.id],
        min:p.min ?? values[p.id]/2,max:p.max ?? values[p.id]*2,step:editStep(p),
        authored:p.expression !== undefined,expression:p.expression === undefined ? undefined : String(p.expression)}));
}
const words = (id:string) => id.replace(/(Mm|Deg|M)$/,"").replace(/([A-Z])/g," $1").replace(/[_-]/g," ").replace(/^./,c=>c.toUpperCase()).trim();

/** Set dimensions while leaving every other authored value, expression and assembly edit in place. */
export function withMeasures(revision:Revision, values:Record<string,unknown>): Revision {
    if (revision.kind === "workshop") {
        const recipe = toWorkshopRecipe(revision.document) as Record<string,unknown> & {parameters?:Record<string,unknown>};
        return resolveAssetRecipe({...recipe,parameters:{...recipe.parameters,...values}});
    }
    const {document} = revision;
    const params = document.params && applyCadRecipeParams(document.params,snapEdits(document,values),document.units);
    resolveCadParams({...document,params});
    return {...revision,document:{...document,params}};
}

/** Free car dimensions come from the measurement stencil, conditioned on the locked ones.
 * Two or more accepted cars train it. Otherwise it is fitted to the stock ranges. */
function carSample(revision:Extract<Revision,{kind:"workshop"}>, seed:number, locked:Set<string>, accepted:readonly Revision[]) {
    const {document} = revision;
    const type = document.key.slice(8) as VehicleArchetypeId;
    const numeric = (parameters:Record<string,number>) => Object.fromEntries(Object.entries(parameters)
        .filter(([id])=>Object.hasOwn(CAR_RECIPE_RANGES,id) && id !== "wheelbaseScale")) as CarMeasurements;
    const liked = accepted.flatMap(r=>r.kind==="workshop" && r.document.key===document.key ? [numeric(r.document.parameters)] : [])
        .filter(row=>Object.keys(row).length);
    const base = numeric(document.parameters);
    const examples:CarRecipe[] = liked.length >= 2 ? liked.map(row=>({archetype:type,...row})) :
        Array.from({length:24},(_,i)=>{
            const rand = rng(7919*(i+1));
            const row:CarRecipe = {archetype:type,...base};
            for (const key of ["widthM","roofY","windshieldDeg","tumblehomeDeg","noseTaperRatio","tireRadius","tireWidth","hoodSlopeDeg","tailRakeDeg"] as const) {
                const [lo,hi] = CAR_RECIPE_RANGES[key];
                const center = base[key] ?? carRecipeDefault(type,key);
                row[key] = Math.max(lo,Math.min(hi,center+(rand()-.5)*(hi-lo)*.35));
            }
            return row;
        });
    const pins = Object.fromEntries(Object.entries(base).filter(([id])=>locked.has(id))) as CarMeasurements;
    const model = trainCarStencil(type,examples);
    const sample = sampleCarStencil(model,seed,pins);
    return Object.fromEntries(model.fields.filter(id=>!locked.has(id) && sample[id] !== undefined)
        .map(id=>[id,+(sample[id] as number).toFixed(4)])) as Partial<Record<CarNumericKey,number>>;
}

/** The seed moves only unlocked dimensions around the selected revision. Expressions,
 * locked measurements, units, sockets, joints and materials are carried over unchanged. */
export async function batch(start:number, count:number, parent:Entry, locks:readonly string[], accepted:readonly Revision[] = []) {
    const base = parent.revision;
    if (!base) throw Error("This mesh has no editable recipe. Fit one to it first.");
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(count) || count < 1 || count > 64)
        throw Error("Use a nonnegative integer seed and 1 to 64 candidates");
    const fields = measures(base);
    const locked = new Set([...locks,...fields.filter(f=>f.expression !== undefined).map(f=>f.id)]);
    const rows:Entry[] = [];
    for (let i=0;i<count;i++) {
        const seed = start+i, rand = rng(seed);
        let values:Record<string,unknown> = {};
        let choices:Record<string,unknown> | undefined;
        if (base.kind==="workshop" && chassis.includes(base.document.key)) {
            values = carSample(base,seed,locked,accepted);
            choices = {finish:"factory-gloss",...base.document.choices,bodyColorHex:paint[seed%paint.length]};
        } else for (const f of fields) {
            const next = rand();
            if (locked.has(f.id) || f.unit === "count" || !f.value) continue;
            const v = Math.min(f.max,Math.max(f.min,f.value*(.85+next*.3)));
            values[f.id] = f.step >= 1 ? Math.round(v) : +v.toPrecision(6);
        }
        const revision = withMeasures(base,values);
        const recipe = portableRecipe(revision) as Record<string,unknown>;
        const item = await original(new Blob([JSON.stringify(choices ? {...recipe,choices} : recipe)],{type:"application/json"}),
            parent.name.replace(/\.(json|ya?ml|glb)$/i,"").replace(/ · seed \d+$/,"")+" · seed "+seed);
        rows.push({...item,seed,locks:[...locks],origin:{id:parent.id,name:parent.name,digest:parent.digest,snapshot:parent.head}});
    }
    return rows;
}

const fromBase64 = (text:string) => new Blob([Uint8Array.from(atob(text), c=>c.charCodeAt(0))]);
const legacy = z.object({name:z.string().optional(),glb:z.string().optional(),doc:z.record(z.string(),z.unknown()).optional(),
    note:z.string().optional(),pick:z.boolean().optional()});
const historyDoc = z.record(z.string(),z.unknown()).transform(parseWorkshop);
const archive = z.object({
    kolmoLineup:z.literal(2),
    originals:z.record(z.string(),z.string()),
    /** Image and mesh references, keyed by digest. */
    references:z.record(z.string(),z.string()).optional(),
    assets:z.array(review.extend({digest:z.string().regex(/^[a-f0-9]{64}$/), revision:z.record(z.string(),z.unknown()).optional(),
        log:z.array(z.object({id:z.string(),parent:z.string().optional(),label:z.string(),at:z.number(),compiler:z.string(),
            document:z.record(z.string(),z.unknown())})).optional(), head:z.string().optional(),
        history:z.object({past:z.array(historyDoc).max(80),future:z.array(historyDoc).max(80)}).optional()})),
});

export async function readAssets(file:File):Promise<Entry[]> {
    if ((file.size >= 4 && new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0,true) === 0x46546c67)) return [await original(file,file.name)];
    const data = parseCadData(await file.text());
    if (data.kolmoLineup === 1) {
        return Promise.all(z.array(legacy).parse(data.cars).map(async row=>{
            const blob = row.glb ? fromBase64(row.glb) : new Blob([JSON.stringify(row.doc)]);
            const item = await original(blob,row.name ?? file.name);
            return {...item, note:row.note ?? "", decision:row.pick ? "keep" as const : "unreviewed" as const,
                revision:row.doc ? resolveAssetRecipe(row.doc) : item.revision};
        }));
    }
    if (data.kolmoLineup === undefined) return [await original(file,file.name)];
    const {originals,references={},assets} = archive.parse(data);
    const files = new Map<string,Blob>();
    const restored:Entry[]=[];
    for (const row of assets) {
        if (!Object.hasOwn(originals,row.digest)) throw Error("Missing original for "+row.name);
        const blob = files.get(row.digest) ?? fromBase64(originals[row.digest]);
        files.set(row.digest,blob);
        const entry = await original(blob,row.name);
        if (entry.digest !== row.digest) throw Error("Source digest mismatch for "+row.name);
        const revision = row.revision ? resolveAssetRecipe(row.revision) : entry.source;
        const log = row.log?.map(({document,...s})=>({...s,revision:resolveAssetRecipe(document)}));
        const cited = row.intent?.digest;
        const reference = cited && Object.hasOwn(references,cited) ? files.get(cited) ?? fromBase64(references[cited]) : undefined;
        if (cited && reference && !files.has(cited)) {
            if (await digest(await reference.arrayBuffer()) !== cited) throw Error("Reference digest mismatch for "+row.name);
            files.set(cited,reference);
        }
        const base = {...entry,...review.parse(row),history:row.history,reference};
        restored.push(log?.some(s=>s.id===row.head) ? {...base,revision,log,head:row.head!}
            : revision ? record(base,revision,"Imported edit") : base);
    }
    return restored;
}

export async function portable(items:Entry[]) {
    const originals:Record<string,string>={}, references:Record<string,string>={};
    const assets=[];
    for (const item of items) {
        originals[item.digest] ??= bytesToBase64(new Uint8Array(await item.original.arrayBuffer()));
        const cited = item.intent?.digest;
        if (cited && item.reference) references[cited] ??= bytesToBase64(new Uint8Array(await item.reference.arrayBuffer()));
        assets.push({...review.parse(item),digest:item.digest,history:item.history,revision:item.revision && portableDocument(item.revision),
            head:item.head,log:item.log.map(({revision,...s})=>({...s,document:portableDocument(revision)}))});
    }
    return new Blob([JSON.stringify({kolmoLineup:2,originals,references,assets})],{type:"application/json"});
}
