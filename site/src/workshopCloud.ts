import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toolList,workshopCommand } from "../../src/mcp.ts";
import type { FitProjection, WorkshopDocument } from "../../src/workstation.ts";

export type Project = {
    session:string; revision:number; doc:WorkshopDocument; selection:string; undo:number; redo:number;
    selectionView?: FitProjection | "3D";
};
export type OpenProject = Project & {token:string};

const endpoint="/api/workshop";
export function projectLink() {
    const token = new URLSearchParams(location.hash.slice(1)).get("workshop") ?? "";
    return /^[a-f0-9-]{72}$/.test(token) ? token : "";
}
export function linkProject(token:string, assets=false, remember=true) {
    const url=new URL(location.href);
    url.hash=token ? "workshop="+token+(assets ? "&assets" : "") : "";
    if (token && remember) sessionStorage.setItem("workshop/current",token);
    window.history.replaceState(null,"",url);
}
export async function request(token:string,method:string,body?:unknown,revision?:number) {
    const response=await fetch(endpoint+(token?"":"/new"),{
        method,headers:{"content-type":"application/json",
            ...(token && {authorization:"Bearer "+token}),
            ...(revision!==undefined && {"if-none-match":'"'+revision+'"'})},
        body:body===undefined?undefined:JSON.stringify(body),redirect:"error",cache:"no-store",
        signal:AbortSignal.timeout(25000)
    });
    if(response.status===304) return null;
    if(!response.headers.get("content-type")?.includes("application/json")) throw Error("Workshop service unavailable");
    const value=await response.json();
    if(!response.ok) throw Error(value.error ?? "Workshop error "+response.status);
    return value;
}

export async function openProject(token:string,doc?:WorkshopDocument):Promise<OpenProject> {
    if(token) return {...await request(token,"GET"),token};
    return request("","POST",{doc});
}

type ToolHost = {modelContext?:{
    registerTool:(tool:object,options:{signal:AbortSignal})=>Promise<void>|void;
    unregisterTool?:(name:string)=>void;
}};

/** Serialize the browser's writes. A remote edit cannot overwrite a local gesture
 * or silently be overwritten by a stale client. */
export function useWorkshopCloud(initial:OpenProject,receive:(s:Project)=>void,inGesture:()=>boolean) {
    const {token,session}=initial;
    const callbacks=useRef({receive,inGesture});
    useLayoutEffect(() => { callbacks.current = {receive,inGesture}; }, [receive,inGesture]);
    const [state,setState]=useState<Project>(initial);
    const [error,setError]=useState("");
    const [pending,setPending]=useState(0);
    const [offline,setOffline]=useState(false);
    const [toolsError,setToolsError]=useState("");
    const latest=useRef<Project>(initial);
    const failure=useRef("");
    const count=useRef(0);
    const queue=useRef(Promise.resolve());
    const mounted=useRef(false);
    function accept(s:Project,apply:boolean) {
        if(s.revision<=latest.current.revision)return;
        if(apply && mounted.current)callbacks.current.receive(s);
        latest.current=s;
        setState(s);
    }
    function send(action:{doc:WorkshopDocument}|{history:"undo"|"redo";optimistic:boolean}|{select:string;view?:FitProjection}) {
        setPending(++count.current);
        queue.current=queue.current.then(async()=>{
            if(failure.current)return;
            const revision=latest.current.revision;
            let result:Project;
            if("doc" in action)result=await request(token,"PUT",{revision,doc:action.doc});
            else if("history" in action)result=await request(token,"POST",{tool:"kolmo_history",args:{session,revision,action:action.history}});
            else {
                // Focus and pointer capture can report the same pin before the first request returns.
                const selected=latest.current;
                if (selected.selection===action.select && (selected.selectionView==="3D" ? undefined : selected.selectionView)===action.view) return;
                result=await request(token,"POST",{tool:"kolmo_select",args:{session,revision,id:action.select,view:action.view}});
            }
            accept(result,"history" in action && !action.optimistic);
        }).catch(e=>{
            failure.current=String(e);
            setError(failure.current);
        }).finally(()=>setPending(--count.current));
    }
    async function command(name:string,args:unknown) {
        await queue.current;
        if(failure.current || callbacks.current.inGesture()) throw Error("Finish the active edit first");
        const result=await request(token,"POST",workshopCommand(name,args));
        if(result.doc && !count.current && !callbacks.current.inGesture())accept(result,true);
        return result;
    }
    useEffect(()=>{
        mounted.current=true;
        let reading=false;
        const controller=new AbortController();
        const refresh=async()=>{
            if(reading || count.current || failure.current || callbacks.current.inGesture() || document.hidden)return;
            reading=true;
            try{
                const update=await request(token,"GET",undefined,latest.current.revision);
                if(!controller.signal.aborted && update && !count.current && !callbacks.current.inGesture())accept(update,true);
                setOffline(false);
            }catch{setOffline(true);}
            finally{reading=false;}
        };
        const timer=setInterval(refresh,1600);
        document.addEventListener("visibilitychange",refresh);
        const host=(document as ToolHost).modelContext ?? (navigator as ToolHost).modelContext;
        if(host) for(const tool of toolList) {
            const register=async()=> host.registerTool({...tool,execute:(args:unknown)=>command(tool.name,args)},{signal:controller.signal});
            void register().catch(e=>setToolsError(String(e)));
        }
        return ()=>{
            mounted.current=false;
            controller.abort();
            document.removeEventListener("visibilitychange",refresh);
            clearInterval(timer);
            if(host?.unregisterTool)for(const tool of toolList)host.unregisterTool(tool.name);
        };
    },[token,session]);
    return {state,error,offline,pending,send,toolsError,command,async flush(){
        await queue.current;
        if(failure.current) throw Error(failure.current);
        return latest.current;
    }};
}
