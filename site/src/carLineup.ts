import { parseGlbJson } from "@khr3/core/glb";
import { bytesToBase64 } from "@khr3/core/headless";
import { ARCHETYPE_CATALOG, getArchetype } from "../../src/archetypes.ts";
import { readAssetInput, resolveAssetRecipe } from "../../src/assetRecipe.ts";
import { parseCadData } from "../../src/cad/schemaAgnostic.ts";
import { inputSchema } from "../../src/workshopParameters.ts";
import { parseWorkshop, type WorkshopDocument } from "../../src/workstation.ts";
import { rng } from "../../src/cars/recipeRanges.ts";
import { carRecipeDefault, CAR_RECIPE_RANGES, type VehicleArchetypeId } from "../../src/cars/index.ts";
import { z } from "zod";

type Revision = ReturnType<typeof resolveAssetRecipe>;
const decision = z.enum(["unreviewed", "keep", "reject"]);
const review = z.object({
    name: z.string(), decision: decision.default("unreviewed"),
    rank: z.number().int().min(0).max(5).default(0), note: z.string().default(""),
    seed: z.number().int().optional(),
    vaultKey: z.string().optional(),
    vaultRevision: z.string().optional(),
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
    const common = { ...review.parse({name}), id, original: blob, digest: await digest(data) };
    const glb = data.byteLength >= 4 && new DataView(data).getUint32(0, true) === 0x46546c67;
    const result = readAssetInput(data);
    if (glb) {
        const source = result.kind === "reference" ? undefined : result;
        // Authored physics is independent of the presence of an editable recipe.
        const json = parseGlbJson(data);
        const bodies = json.nodes?.filter(node=>node.extensions?.KHR_physics_rigid_bodies).length ?? 0;
        return { ...common, glb:true, bodies, source, revision:source };
    }
    if (result.kind === "reference") throw Error("Missing GLB geometry");
    const source = result;
    return { ...common, glb:false, bodies:0, source, revision:source };
}

/** The seed determines only free fields. Explicit measurements retain their authored units. */
export async function batch(start:number, count:number, family:string, pins: Record<string,unknown> = {}) {
    const archetype = getArchetype(family);
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(count) || count < 1 || count > 64)
        throw Error("Use a nonnegative integer seed and 1 to 64 candidates");
    return Promise.all(Array.from({length:count}, async (_,i) => {
        const seed = start+i;
        const rand = rng(seed);
        const parameters:Record<string,unknown> = {};
        const choices:Record<string,unknown> = {};
        if (chassis.includes(family)) {
            for (const key of ["widthM","roofY","windshieldDeg","tumblehomeDeg","noseTaperRatio","tireRadius","tireWidth","hoodSlopeDeg","tailRakeDeg"] as const) {
                const [lo,hi] = CAR_RECIPE_RANGES[key];
                const base = carRecipeDefault(family.slice(8) as VehicleArchetypeId,key);
                parameters[key] = +Math.max(lo,Math.min(hi,base+(rand()-.5)*(hi-lo)*.35)).toFixed(4);
            }
            choices.finish="factory-gloss";
            choices.bodyColorHex=paint[seed%paint.length];
        } else if (archetype.kind === "workshop") {
            for (const [id, field] of Object.entries(inputSchema(archetype).shape)) {
                const number = field.unwrap();
                const base = number.meta()?.default;
                if (typeof base !== "number" || !base || number.isInt && number.meta()?.unit === "count") continue;
                const v = Math.min(number.maxValue ?? Infinity,Math.max(number.minValue ?? -Infinity,base*(.95 + rand()*.1)));
                parameters[id] = number.isInt ? Math.round(v) : +v.toPrecision(6);
            }
        } else {
            for (const p of archetype.document.params ?? []) {
                if (p.expression !== undefined || typeof p.default !== "number" || !p.default || p.unit === "count") continue;
                parameters[p.id] = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, p.default * (.95 + rand()*.1)));
            }
        }
        const spec = {archetype:family,parameters:{...parameters,...pins},...(Object.keys(choices).length && {choices})};
        const item = await original(new Blob([JSON.stringify(spec)],{type:"application/json"}),family.split("/").pop()+"-"+seed+".json");
        return {...item,seed};
    }));
}

const fromBase64 = (text:string) => new Blob([Uint8Array.from(atob(text), c=>c.charCodeAt(0))]);
const legacy = z.object({name:z.string().optional(),glb:z.string().optional(),doc:z.record(z.string(),z.unknown()).optional(),
    note:z.string().optional(),pick:z.boolean().optional()});
const historyDoc = z.record(z.string(),z.unknown()).transform(parseWorkshop);
const archive = z.object({
    kolmoLineup:z.literal(2),
    originals:z.record(z.string(),z.string()),
    assets:z.array(review.extend({digest:z.string().regex(/^[a-f0-9]{64}$/), revision:z.record(z.string(),z.unknown()).optional(),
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
    const {originals,assets} = archive.parse(data);
    const files = new Map<string,Blob>();
    const restored:Entry[]=[];
    for (const row of assets) {
        if (!Object.hasOwn(originals,row.digest)) throw Error("Missing original for "+row.name);
        const blob = files.get(row.digest) ?? fromBase64(originals[row.digest]);
        files.set(row.digest,blob);
        const entry = await original(blob,row.name);
        if (entry.digest !== row.digest) throw Error("Source digest mismatch for "+row.name);
        restored.push({...entry,...review.parse(row),history:row.history,revision:row.revision ? resolveAssetRecipe(row.revision) : entry.source});
    }
    return restored;
}

export async function portable(items:Entry[]) {
    const originals:Record<string,string>={};
    const assets=[];
    for (const item of items) {
        originals[item.digest] ??= bytesToBase64(new Uint8Array(await item.original.arrayBuffer()));
        assets.push({...review.parse(item),digest:item.digest,history:item.history,revision:item.revision?.document});
    }
    return new Blob([JSON.stringify({kolmoLineup:2,originals,assets})],{type:"application/json"});
}
