import { ProjectFiles } from "./projectFiles.ts";
import { readVaultTree } from "./vaultTree.ts";
import { DurableObject } from "cloudflare:workers";
import { Box3, Vector3 } from "three";
import {
    applyWorkshopFit, buildWorkshop, editWorkshopParameter, workshopFitHandles, workshopFitPoints,
    newWorkshop, parseWorkshop, workshopControls, WORKSTATIONS, type WorkshopDocument, type FitProjection,
} from "../src/workstation.ts";
import { disposeRigBundle, exportKhrBundleToGlb } from "../src/cars/index.ts";
import { exportWorkshopComponent } from "../src/workshopComponent.ts";
import { workshopCommand } from "../src/mcp.ts";
import { gateUpload } from "./assetAdmission.ts";
import { z } from "zod";

type State = {
    session: string;
    revision: number;
    doc: WorkshopDocument;
    selection: string;
    selectionView?: FitProjection | "3D";
    past: WorkshopDocument[];
    future: WorkshopDocument[];
};

function summary(s: State) {
    return { session:s.session, revision:s.revision, doc:s.doc, selection:s.selection, selectionView:s.selectionView,
        undo:s.past.length, redo:s.future.length };
}
function reply(value:unknown,status=200) {
    return Response.json(value,{status,headers:{"cache-control":"no-store"}});
}
function stock(key:string) {
    const station=Object.values(WORKSTATIONS).find(s=>s.archetypes.includes(key));
    if (!station) throw Error("Unknown archetype");
    return newWorkshop(station,key);
}
function check(doc: WorkshopDocument) {
    if (!Object.values(WORKSTATIONS).some(s=>s.domain===doc.domain && s.archetypes.includes(doc.key)))
        throw Error("Unknown workstation");
    const {bundle}=buildWorkshop(doc);
    disposeRigBundle(bundle);
}
function push(history:WorkshopDocument[],doc:WorkshopDocument) {
    history.push(doc);
    if(history.length>80) history.shift();
}
function replace(s:State,doc:WorkshopDocument) {
    check(doc);
    push(s.past,s.doc);
    s.future=[];
    if (s.doc.key!==doc.key) {
        s.selection="";
        delete s.selectionView;
    }
    s.doc=doc;
}

type Env = {WORKSHOP_FILES:R2Bucket; KOLMO_ASSETS?:R2Bucket};
const replacement = z.strictObject({revision:z.number().int().nonnegative(),doc:z.unknown()});

/** Each object owns a single project's revision and history. Only the Worker can address it. */
export class WorkshopProject extends DurableObject<Env> {
    async fetch(request: Request) {
        const path=new URL(request.url).pathname;
        const storage=this.ctx.storage;
        try {
            if (path==="/api/workshop/assets" || path.startsWith("/api/workshop/assets/")) {
                const s=await storage.get<State>("project");
                if (!s) return reply({error:"Project not found"},404);
                if (!this.env.WORKSHOP_FILES) return reply({error:"Private storage unavailable"},503);
                const files=new ProjectFiles(storage.sql,this.env.WORKSHOP_FILES,s.session);
                if (request.method==="PUT" && path==="/api/workshop/assets") {
                    const name=new URL(request.url).searchParams.get("path") ?? "";
                    return reply(await files.upload(name,request.body),201);
                }
                const match=path.match(/^\/api\/workshop\/assets\/([a-f0-9-]{36})(\/play)?$/);
                if (!match || request.method!=="GET") return reply({error:"Unknown asset route"},404);
                return await files.download(match[1],Boolean(match[2])) ?? reply({error:"Revision unavailable"},404);
            }
            if (request.method==="GET") {
                const s=await storage.get<State>("project");
                if(!s) return reply({error:"Project not found"},404);
                if (path==="/api/workshop") {
                    if(request.headers.get("if-none-match")==='"'+s.revision+'"') return new Response(null,{status:304});
                    return reply(summary(s));
                }
                const key=path.match(/^\/api\/workshop\/(?:files)\/([a-f0-9]{64}\.glb)$/)?.[1];
                if (!key) return reply({error:"Unknown file"},404);
                const obj=await this.env.WORKSHOP_FILES.get(s.session+"/"+key);
                if (!obj) return reply({error:"Missing GLB"},404);
                return new Response(obj.body,{headers:{"content-type":"model/gltf-binary","cache-control":"private,no-store"}});
            }
            if (request.method!=="POST" && request.method!=="PUT") return reply({error:"Unsupported method"},405);
            const body=await request.json() as Record<string,unknown>;
            // Parse the request before reading state. Reads, validation and the write stay
            // under the object's input gate, with no external awaits on the mutation path.
            const s=await storage.get<State>("project");
            if (path==="/api/workshop/new") {
                if (s) return reply({error:"Already created"},409);
                const doc=body.doc ? parseWorkshop(body.doc) : stock(z.string().parse(body.key));
                check(doc);
                const initial:State={doc,session:crypto.randomUUID(),revision:0,selection:"",past:[],future:[]};
                await storage.put("project",initial);
                return reply(summary(initial),201);
            }
            if (!s) return reply({error:"Project not found"},404);
            const conflict=()=>reply({error:"Revision conflict. Inspect before retrying.",revision:s.revision},409);
            if (request.method==="PUT") {
                const parsed=replacement.parse(body);
                if (parsed.revision!==s.revision) return conflict();
                replace(s,parseWorkshop(parsed.doc));
            } else {
                const command=workshopCommand(z.string().parse(body.tool),body.args);
                if(command.tool==="kolmo_sessions")
                    return reply({sessions:[{session:s.session,revision:s.revision,key:s.doc.key}],catalog:WORKSTATIONS});
                if (command.args.session!==s.session) return reply({error:"Wrong project"},403);
                if ("revision" in command.args && command.args.revision!==s.revision) return conflict();
                switch(command.tool) {
                    case "kolmo_library":
                        return readVaultTree(this.env.KOLMO_ASSETS,command.args.prefix,command.args.cursor);
                    case "kolmo_assets":
                    case "kolmo_admit_asset":
                    case "kolmo_open_asset":
                    case "kolmo_snapshot": {
                        if (!this.env.WORKSHOP_FILES) return reply({error:"Private storage unavailable"},503);
                        const files=new ProjectFiles(storage.sql,this.env.WORKSHOP_FILES,s.session);
                        if (command.tool==="kolmo_assets") return reply(files.list(command.args.cursor));
                        if (command.tool==="kolmo_admit_asset")
                            return reply(await files.admit(command.args.id,command.args.target));
                        if (command.tool==="kolmo_snapshot") {
                            const name=command.args.path ?? s.doc.key+".glb";
                            if (!/\.glb$/i.test(name)) throw Error("Snapshots require a .glb path");
                            const {bundle}=buildWorkshop(s.doc);
                            try {
                                return reply(await files.upload(name,await exportKhrBundleToGlb(bundle),s.revision),201);
                            } finally { disposeRigBundle(bundle); }
                        }
                        const doc=await files.recipe(command.args.id);
                        // The R2 read yields to other clients. Never overwrite a newer edit.
                        const current=await storage.get<State>("project");
                        if (current?.revision!==s.revision) return reply({error:"Project changed while opening the file"},409);
                        replace(s,doc);
                        break;
                    }
                    case "kolmo_open": replace(s,stock(command.args.key)); break;
                    case "kolmo_history": {
                        const redo=command.args.action==="redo";
                        const next=(redo?s.future:s.past).pop();
                        if (!next) throw Error("No history in that direction");
                        check(next);
                        push(redo?s.past:s.future,s.doc);
                        s.doc=next;
                        s.selection="";
                        delete s.selectionView;
                        break;
                    }
                    case "kolmo_export": {
                        const id=command.args.component;
                        let bytes;
                        if(id) bytes=await exportWorkshopComponent(s.doc,id);
                        else {
                            const {bundle}=buildWorkshop(s.doc);
                            try { bytes=await exportKhrBundleToGlb(bundle); }
                            finally { disposeRigBundle(bundle); }
                        }
                        const {glb,report}=await gateUpload(bytes);
                        const key=report.digest+".glb";
                        await this.env.WORKSHOP_FILES.put(s.session+"/"+key,glb,{httpMetadata:{contentType:"model/gltf-binary"}});
                        return reply({session:s.session,revision:s.revision,path:"/api/workshop/files/"+key,report});
                    }
                    default: {
                        const model=buildWorkshop(s.doc);
                        const {bundle,schema}=model;
                        try {
                            const parts=bundle.bodies.map(b=>({id:b.nodeName,massKg:b.mass,joint:b.joint?.kind,colliders:b.colliders.length}));
                            const sockets=Object.keys(bundle.socketPoses);
                            const wheels=bundle.wheels.map(w=>w.nodeName);
                            if(command.tool==="kolmo_measure") {
                                const size=new Box3().setFromObject(bundle.scene).getSize(new Vector3());
                                return reply({revision:s.revision,sizeMm:size.toArray().map(x=>Math.round(x*1000)),parts});
                            }
                            if(command.tool==="kolmo_inspect") {
                                const fitHandles = workshopFitHandles(model);
                                return reply({...summary(s),controls:workshopControls(schema),fitHandles,parts,wheels,sockets});
                            }
                            if(command.tool==="kolmo_select") {
                                const {id,view}=command.args;
                                if (view) {
                                    if (!workshopFitPoints(model,view).some(p=>p.id===id)) throw Error("Unknown fit handle");
                                    s.selectionView=view;
                                } else if (schema.parameters.some(p=>p.id===id)) {
                                    s.selectionView="3D";
                                } else {
                                    if (!parts.some(p=>p.id===id) && !sockets.includes(id) && !wheels.includes(id))
                                        throw Error("Unknown selection");
                                    delete s.selectionView;
                                }
                                s.selection=id;
                                break;
                            }
                            const patch=command.args;
                            let doc=structuredClone(s.doc);
                            if (patch.drag) {
                                if (patch.dimensions) throw Error("Use one drag or dimensions per edit");
                                const {view,id,deltaMm:[x,y,z]} = patch.drag;
                                const point = workshopFitPoints(model,view).find(p=>p.id===id);
                                if (!point) throw Error("Unknown fit handle " + view + "/" + id);
                                if (!x && !y && !z) throw Error("Empty drag");
                                doc=applyWorkshopFit(doc,point.move([x/1000,y/1000,z/1000]));
                            }
                            for(const [id,value] of Object.entries(patch.dimensions??{}))
                                doc=editWorkshopParameter(doc,schema,id,value);
                            for(const [id,value] of Object.entries(patch.joints??{}))
                                doc.joints[id]={...doc.joints[id],...value};
                            for(const [id,value] of Object.entries(patch.materials??{}))
                                (doc.materials??={})[id]={...doc.materials?.[id],...value};
                            for(const [id,{travelMm,...fields}] of Object.entries(patch.wheels??{}))
                                (doc.wheels??={})[id]={...doc.wheels?.[id],...fields,...(travelMm!==undefined && {travel:travelMm/1000})};
                            for(const [id,[x,y,z]] of Object.entries(patch.socketsMm??{}))
                                (doc.sockets??={})[id]=[x/1000,y/1000,z/1000];
                            if (JSON.stringify(doc)===JSON.stringify(s.doc)) throw Error("No change");
                            replace(s,parseWorkshop(doc));
                        } finally { disposeRigBundle(bundle); }
                    }
                }
            }
            s.revision++;
            while (new TextEncoder().encode(JSON.stringify(s)).byteLength > 120000) {
                if (s.past.length<=1 && s.future.length<=1) throw Error("Document too large for history");
                (s.past.length>s.future.length?s.past:s.future).shift();
            }
            await storage.put("project",s);
            return reply(summary(s));
        } catch (error) {
            return reply({error:String(error).slice(0,1000)},422);
        }
    }
}
