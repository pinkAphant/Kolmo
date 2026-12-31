import { useEffect, useRef, useState } from "react";
import { useActions, useQuery } from "koota/react";
import { FolderUp, FileUp, X, FileText } from "lucide-react";
import type { AssetPage, ProjectAsset } from "../../src/projectAssets.ts";
import { libraryActions, ProjectFile } from "./libraryState.ts";
import { type OpenProject, type useWorkshopCloud } from "./workshopCloud.ts";
import { hasAuthoredPhysics, type GateBakeConfig } from "../../src/gate.ts";
import { AssetGateForm } from "./AssetGateForm.tsx";
import { AssetThumb } from "./AssetThumb.tsx";
import { rawPreview } from "./assetPreviews.ts";
import { glbDigest } from "./AssetGpuCache.ts";
import "./projectAssets.css";

const endpoint = "/api/workshop/assets";

async function fileRequest(token: string, path: string, body?: File, signal?: AbortSignal) {
    const res = await fetch(endpoint + path, {
        method: body ? "PUT" : "GET", body, headers: { authorization: "Bearer " + token },
        cache: "no-store", redirect: "error", signal,
    });
    if (!res.ok) {
        const detail = await res.json().catch(() => null);
        throw Error(detail?.error ?? "File request failed (" + res.status + ")");
    }
    return res;
}

export async function originalFile(token: string, id: string, name: string) {
    const response = await fileRequest(token, "/" + id);
    return new File([await response.blob()], name);
}

export async function playableBytes(token: string, file: ProjectAsset) {
    if (!file.admission) throw Error("Admit this revision first");
    const response = await fileRequest(token, "/" + file.id + "/play");
    // The cache verifies the immutable byte snapshot against this file's Gate digest.
    return new Uint8Array(await response.arrayBuffer());
}

export function projectPreview(project: OpenProject, file: ProjectAsset) {
    const id = ["private", project.session, file.id, file.version, file.admission?.digest];
    return rawPreview(JSON.stringify(id), async signal => {
        const path = "/" + file.id + (file.admission ? "/play" : "");
        const bytes = await (await fileRequest(project.token, path, undefined, signal)).arrayBuffer();
        if (file.admission && await glbDigest(bytes) !== file.admission.digest) throw Error("Gate digest mismatch");
        return bytes;
    });
}

/** Never publish a page assembled across two storage generations. */
export async function projectFiles({ token, session }: OpenProject, previous?: number) {
    const files = new Map<string, ProjectAsset>();
    let cursor: number | undefined;
    let generation: number | undefined;
    do {
        const query = cursor !== undefined ? "?" + new URLSearchParams({ cursor: String(cursor) }) : "";
        const page: AssetPage = await (await fileRequest(token, query)).json();
        if (previous === page.generation || (generation !== undefined && generation !== page.generation)) return;
        generation = page.generation;
        for (const file of page.assets) files.set(file.id, file);
        cursor = page.cursor;
    } while (cursor);
    return { files, generation };
}

type Props = {
    initialFile?: string;
    project: OpenProject;
    cloud: ReturnType<typeof useWorkshopCloud>;
    close: () => void;
    fitReference: (source:File,id:string) => Promise<void>;
    play: (file:ProjectAsset, fetch: () => Promise<Uint8Array>) => Promise<void>;
};

export function ProjectAssets({ initialFile, project, cloud, close, fitReference, play }: Props) {
    const { token, session } = project;
    const requested = useRef(initialFile);
    const dialog = useRef<HTMLDialogElement>(null);
    const folder = useRef<HTMLInputElement>(null);
    const files = useRef<HTMLInputElement>(null);
    const { syncProjectFiles, closeProjectFiles } = useActions(libraryActions);
    const entries = useQuery(ProjectFile);
    const [tab, setTab] = useState<"drafts"|"ready">("drafts");
    const [reviewing, setReviewing] = useState<{id:string; original:File; authored:boolean}>();
    const [busy, setBusy] = useState("");
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    const [readError, setReadError] = useState("");
    const [search, setSearch] = useState("");
    const [refresh, setRefresh] = useState(0);
    const [limit, setLimit] = useState(50);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const element = dialog.current!;
        element.showModal();
        return () => {
            element.close();
            closeProjectFiles();
        };
    }, [closeProjectFiles]);

    useEffect(() => {
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        let generation: number | undefined;
        async function load() {
            try {
                if (document.hidden) return;
                const next = await projectFiles(project, generation);
                if (!active || !next) return;
                const focused = requested.current && next.files.get(requested.current);
                if (focused) {
                    setTab(focused.admission ? "ready" : "drafts");
                    setSearch(focused.path);
                    setLimit(next.files.size);
                    requested.current = undefined;
                }
                syncProjectFiles(next.files);
                generation = next.generation;
                setReadError("");
            } catch(e) {
                if (active) setReadError(String(e));
            } finally {
                if (active) {
                    setLoading(false);
                    timer = setTimeout(load,2500);
                }
            }
        }
        void load();
        return () => { active = false; clearTimeout(timer); };
    }, [token,session,refresh,syncProjectFiles]);

    async function run(label:string, action:()=>Promise<void>) {
        setBusy(label);
        setError("");
        setMessage("");
        try { await action(); }
        catch(e) { setError(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(""); setRefresh(x=>x+1); }
    }
    function upload(input: HTMLInputElement) {
        const selection = Array.from(input.files ?? []);
        input.value = "";
        if (!selection.length) return;
        void run("Uploading", async () => {
            let count = 0;
            let failures = 0;
            let first = "";
            setTab("drafts");
            setSearch("");
            for (const file of selection) {
                const path = file.webkitRelativePath || file.name;
                setBusy("Uploading " + (++count) + " of " + selection.length);
                try { await fileRequest(token, "?" + new URLSearchParams({path}), file); }
                catch (e) { failures++; first ||= path + " — " + String(e); }
            }
            setMessage("Saved " + (count-failures) + " of " + count + " originals.");
            if (failures) throw Error(first);
        });
    }
    function select(next:typeof tab) {
        setTab(next);
        setLimit(50);
    }
    async function admit(file: ProjectAsset, target?: GateBakeConfig) {
        await cloud.post({ op: "admit", id: file.id, target });
        setReviewing(undefined);
        select("ready");
        setMessage("Admitted " + file.path + " · v" + file.version);
    }
    const ready = tab === "ready";
    const rows = entries.map(entity => entity.get(ProjectFile)!.file)
        .filter(file => !!file.admission === ready && file.path.toLowerCase().includes(search.toLowerCase()))
        .sort((a,b)=>b.uploaded.localeCompare(a.uploaded) || a.path.localeCompare(b.path));
    return (
        <dialog ref={dialog} className="project-assets" aria-label="Project assets"
            onCancel={e=>{e.preventDefault(); if (!busy) close();}}>
            <div className="project-assets-title">
                <div><h2>Project assets</h2><small>Private to this project · Anyone with the edit link has access.</small></div>
                <button disabled={!!busy} onClick={close} aria-label="Close project assets"><X/></button>
            </div>
            <fieldset disabled={!!busy}>
                <div className="cad-row">
                    <input hidden type="file" multiple ref={folder} aria-label="Upload folder"
                        {...{webkitdirectory:""}} onChange={e=>upload(e.currentTarget)}/>
                    <input hidden type="file" multiple ref={files} aria-label="Upload files" onChange={e=>upload(e.currentTarget)}/>
                    <button className="primary" onClick={()=>folder.current?.click()}><FolderUp/>Upload folder</button>
                    <button onClick={()=>files.current?.click()}><FileUp/>Upload files</button>
                    <button onClick={()=>void run("Saving model",async()=>{
                        const {revision} = await cloud.flush();
                        await cloud.post({ op: "snapshot", revision });
                        select("drafts");
                        setSearch("");
                        setMessage("Saved Workshop revision " + revision + " as an unfinished GLB.");
                    })}>Save current model</button>
                </div>
                <div className="cad-row">
                    <button aria-pressed={!ready} onClick={()=>select("drafts")}>Unfinished Assets</button>
                    <button aria-pressed={ready} onClick={()=>select("ready")}>Admitted</button>
                    <input type="search" placeholder="Filter by path" aria-label="Filter project files" value={search}
                        onChange={e=>{setSearch(e.target.value);setLimit(50);}}/>
                </div>
                {(busy || message) && <p role="status">{busy || message}</p>}
                {(error || readError) && <p role="alert">{error || readError}</p>}
                <div className="project-asset-list">
                    {!rows.length && <p>{loading ? "Loading…" : search ? "No matching files." :
                        ready ? "Admit a revision through the Gate to make it playable." :
                        "Upload a folder or save the current model. Originals stay here even if the Gate finds a problem."}</p>}
                    {rows.slice(0,limit).map(file=>{
                        const {id,path,admission} = file;
                        const model = /\.(glb|vrm)$/i.test(path);
                        const original = () => originalFile(token,id,path);
                        return <article key={id} data-target={id === initialFile || undefined} ref={node => {
                            if (node && id === initialFile) node.scrollIntoView({ block: "nearest" });
                        }}>
                            <div className="project-file-name">
                                {model ? <AssetThumb source={projectPreview(project, file)} alt="" /> : <FileText aria-hidden />}
                                <strong>{path}</strong>
                            </div>
                            <small>v{file.version} · {file.size.toLocaleString()} bytes
                                {file.projectRevision !== null && " · Workshop revision "+file.projectRevision}
                                {admission && " · "+admission.kind+" · "+admission.bodies+" bodies · "+admission.wheels+" wheels"}</small>
                            {file.issue && <p className="asset-issue">{file.issue}</p>}
                            <div className="cad-row">
                                {admission && <button className="primary" onClick={()=>void run("Loading revision",async()=>{
                                    await cloud.flush();
                                    await play(file, () => playableBytes(token,file));
                                })}>{admission.kind==="character" ? "Play character" : "Spawn in world"}</button>}
                                {!admission && model && <button className="primary" onClick={()=>void run("Reading original",async()=>{
                                    const model=await original();
                                    setReviewing({id, original:model, authored:hasAuthoredPhysics(await model.arrayBuffer())});
                                })}>Review in Gate</button>}
                                {/\.(json|ya?ml|glb)$/i.test(path) && <button onClick={()=>void run("Opening recipe",async()=>{
                                    const {revision} = await cloud.flush();
                                    await cloud.post({ op: "openAsset", revision, id });
                                    close();
                                })}>Edit recipe</button>}
                                {model && <button onClick={()=>void run("Loading reference",async()=>{
                                    await fitReference(await original(),id);
                                    await cloud.flush();
                                    close();
                                })}>Fit reference</button>}
                                <button onClick={()=>void run("Downloading",async()=>{
                                    const a=document.createElement("a");
                                    a.href=URL.createObjectURL(await original());
                                    a.download=path.split("/").pop()!;
                                    a.click();
                                    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
                                })}>Original</button>
                            </div>
                            {!admission && reviewing?.id === id && <AssetGateForm {...reviewing}
                                admit={target => void run("Creating playable copy", () => admit(file, target))} />}
                        </article>;
                    })}
                    {rows.length>limit && <button onClick={()=>setLimit(n=>n+50)}>Show more</button>}
                </div>
            </fieldset>
        </dialog>
    );
}
