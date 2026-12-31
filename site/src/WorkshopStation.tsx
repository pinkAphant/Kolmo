import { ProjectAssets, originalFile } from "./ProjectAssets.tsx";
import type { ProjectAsset } from "../../src/projectAssets.ts";
import { projectLink, linkProject, openProject, useWorkshopCloud, type OpenProject } from "./workshopCloud.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTrait } from "koota/react";
import { kolmoWorld } from "../../src/ecs/headless.ts";
import { WorkshopEdits, workshopEdits } from "./workshopEdits.ts";
import { Box3, Vector3, type Object3D } from "three";
import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { type WorkstationSchema } from "../../src/cad/workshopSchema.ts";
import { readAssetInput } from "../../src/assetRecipe.ts";
import { disposeKhrBundle, type KhrAssetBundle } from "@khr3/core/bundle";
import { ArrowLeft, Undo2, Redo2, Download, Upload, FileJson, Play, Square } from "lucide-react";
import {
    buildWorkshop,
    applyWorkshopFit,
    editWorkshopParameter,
    triangleBudget,
    solidVolume,
    inspectNodeExtras,
    editNodeExtras,
    newWorkshop,
    parseWorkshop,
    workshopInputs, toWorkshopRecipe,
    workshopOptions,
    replaceWorkshopInputs,
    WORKSTATIONS,
    type WorkshopDocument,
    type WorkshopSetting,
    type FitProjection,
} from "../../src/workstation.ts";
import { exportWorkshopGlb } from "../../src/workshopExport.ts";
import { disposeRigBundle } from "../../src/cars/index.ts";
import { loadRawGatePreview } from "../../src/gate.ts";
import { useStrictModeDispose } from "../../src/playContext.ts";
import { exportWorkshopComponent } from "../../src/workshopComponent.ts";
import { watchPinLabels } from "./pinLabels.ts";
import { WorkshopViewport } from "./WorkshopViewport.tsx";
import { aroundCenter, panelSamples, referenceDistance } from "./referenceDistance.ts";
import "./workshop.css";

const corners: Record<string, string> = {
    fl: "front left",
    fr: "front right",
    rl: "rear left",
    rr: "rear right",
};
const label = (id: string) =>
    id
        .replace(/_(fl|fr|rl|rr)$/, (_, c) => " " + corners[c])
        .split("/")
        .pop()!
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
function download(name: string, data: BlobPart) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([data]));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
function draft(schema: WorkstationSchema) {
    try {
        const doc = parseWorkshop(JSON.parse(sessionStorage.getItem("workshop/" + schema.domain) ?? "null"));
        if (schema.archetypes.includes(doc.key)) return doc;
    } catch {
        /* No compatible draft */
    }
    return newWorkshop(schema);
}
function JsonEditor({
    label,
    value,
    readOnly,
    begin,
    end,
    apply,
}: {
    label: string;
    value: string;
    readOnly: boolean;
    begin: () => void;
    end: () => void;
    apply: (data: unknown) => boolean;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const [error, setError] = useState("");
    return (
        <>
            <textarea
                aria-label={label}
                spellCheck={false}
                readOnly={readOnly}
                value={draft ?? value}
                aria-invalid={!!error}
                onFocus={begin}
                onBlur={() => {
                    end();
                    if (!error) setDraft(null);
                }}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        setDraft(null);
                        setError("");
                        event.currentTarget.blur();
                    }
                }}
                onChange={(event) => {
                    const text = event.target.value;
                    setDraft(text);
                    try {
                        if (!apply(JSON.parse(text))) throw new Error("Build rejected the edit");
                        setError("");
                    } catch (e) {
                        setError(e instanceof Error ? e.message : String(e));
                    }
                }}
            />
            {error ? (
                <>
                    <p role="alert">Draft only. {error}</p>
                    <button
                        onClick={() => {
                            setDraft(null);
                            setError("");
                        }}
                    >
                        Discard draft
                    </button>
                </>
            ) : (
                <p>
                    {readOnly
                        ? "Stop preview to edit."
                        : "Valid JSON applies live. Escape restores the last valid value."}
                </p>
            )}
        </>
    );
}

type StationProps = {
    initialKey?: string;
    onDraft?: (doc: WorkshopDocument, history: LocalHistory) => void;
    initialHistory?: LocalHistory;
    localReference?: File;
    onReference?: (file: File) => void;
    initialFile?: string;
    returnLabel?: string;
    schema: WorkstationSchema;
    showAssets: boolean;
    onAssetPlay?: (file:ProjectAsset, fetch: () => Promise<Uint8Array>) => Promise<void>;
    onClose: () => void;
    onDrive: (bytes: Uint8Array, doc: WorkshopDocument) => void;
};

export function WorkshopStation(props:StationProps) {
    const [project,setProject]=useState<OpenProject>();
    const [error,setError]=useState("");
    const opening=useRef<Promise<OpenProject> | null>(null);
    useEffect(()=>{
        let active=true;
        const token=projectLink();
        opening.current ??= openProject(token, token ? undefined :
            props.initialKey ? newWorkshop(props.schema, props.initialKey) : draft(props.schema));
        opening.current.then(result=>{
            if(!active)return;
            linkProject(result.token, props.showAssets, !props.initialKey);
            setProject(result);
        }).catch(e=>{if(active)setError(String(e));});
        return ()=>{active=false};
    },[props.schema, props.initialKey, props.showAssets]);
    if(!project)return <div className="kolmo-modal-overlay"><div className="kolmo-dialog">
        <p>{error || "Opening Workshop…"}</p>
        <button onClick={props.onClose}>Back to menu</button>
        {error && <button onClick={()=>location.reload()}>Retry</button>}
    </div></div>;
    return <ProjectEditor {...props} project={project}/>;
}

/** Full assembly editing for a local CAD document, without creating a cloud project. */
type LocalHistory = {past: WorkshopDocument[]; future: WorkshopDocument[]};

export function LocalWorkshop({ document, ...props }: Pick<StationProps,
    "onDrive" | "onDraft" | "onClose" | "initialHistory" | "localReference" | "onReference" | "returnLabel"
> & {document: WorkshopDocument}) {
    const [project] = useState<OpenProject>(() => ({
        doc: document, token: "", session: "", revision: 0, selection: "", undo: 0, redo: 0,
    }));
    const schema = Object.values(WORKSTATIONS).find(s => s.archetypes.includes(document.key))!;
    return <ProjectEditor project={project} schema={schema} returnLabel="CAD Studio" {...props} showAssets={false} />;
}

function ProjectEditor({schema,onDraft,initialHistory,localReference,onReference,initialKey,initialFile,returnLabel,onClose,onDrive,project,showAssets,onAssetPlay}:StationProps & {project:OpenProject}) {
    const [state, setState] = useState(() => {
        const doc = parseWorkshop(project.doc);
        return { doc, model: buildWorkshop(doc) };
    });
    const { doc, model } = state;
    const { bundle, landmarks } = model;
    const [sim, setSim] = useState<KhrAssetBundle | null>(null);
    const [assetsOpen,setAssetsOpen]=useState(showAssets);
    function showFiles(value:boolean) {
        linkProject(project.token,value);
        setAssetsOpen(value);
    }
    const main = useRef<HTMLElement>(null);
    useLayoutEffect(() => watchPinLabels(main.current!), []);
    const [selection, select] = useState(project.selection);
    const [mode, setMode] = useState<"Finish" | "Panels" | "Wire">("Finish");
    const componentSelect = useRef<HTMLSelectElement>(null);
    const motionMeter = useRef<HTMLOutputElement>(null);
    const [cameraView, setCameraView] = useState<FitProjection | "3D">(project.selectionView ?? "3D");
    const [view, setView] = useState<FitProjection | "3D">(project.selectionView ?? "3D");
    const sidebar = useRef<HTMLElement>(null);
    const referenceFile = useRef<HTMLInputElement>(null);
    const [frame, fit] = useState(0);
    const [link, setLink] = useState<{scene:Object3D, name:string, sha256?:string, original:File, wheels:number} | null>(null);
    const [opacity, setOpacity] = useState(0.28);
    const [points, mark] = useState<Vector3[] | null>(null);
    const [error, warn] = useState("");
    const [busy, setBusy] = useState(false);
    const file = useRef<HTMLInputElement>(null);
    const edits = useMemo(() => workshopEdits(kolmoWorld), []);
    useLayoutEffect(() => {
        kolmoWorld.add(WorkshopEdits);
        if (initialHistory) kolmoWorld.set(WorkshopEdits,{...edits.read(), ...initialHistory});
        if (project.selectionView) kolmoWorld.set(WorkshopEdits, {...edits.read(),selected:project.selection});
        return () => { kolmoWorld.remove(WorkshopEdits); };
    }, []);
    const session = useTrait(kolmoWorld, WorkshopEdits);
    const current = useRef(doc);
    const sharing=useRef<HTMLDialogElement>(null);
    const [copyStatus,setCopyStatus]=useState("");
    const cloud=useWorkshopCloud(project,update=>{
        const changed = JSON.stringify(update.doc) !== JSON.stringify(current.current);
        if (changed && !commit(parseWorkshop(update.doc),false)) throw Error("Could not apply project update");
        const pin=update.selectionView ? update.selection : "";
        if (update.selectionView && (update.selectionView !== cloud.state.selectionView || update.selection !== cloud.state.selection)) {
            setView(update.selectionView);
            setCameraView(update.selectionView);
        }
        kolmoWorld.set(WorkshopEdits,{...edits.read(),...(changed && {past:[],future:[]}),selected:pin});
        select(pin ? "" : update.selection);
        setSim(null);
    },()=>Boolean(edits.read()?.start || document.activeElement?.matches(".cad input:not([type=range]),.cad textarea")));
    function choose(id:string) {
        select(id);
        kolmoWorld.set(WorkshopEdits,{...edits.read(),selected:""});
        if (id) cloud.send({select:id});
    }
    function choosePin(id:string) {
        select("");
        cloud.send({select:id,view:view==="3D" ? undefined : view});
    }
    async function copy(value:string,label:string) {
        try {await navigator.clipboard.writeText(value);setCopyStatus(label+" copied");}
        catch {setCopyStatus("Clipboard access unavailable. Select the text to copy.");}
    }
    const station = [schema, ...Object.values(WORKSTATIONS)].find((s) => s.archetypes.includes(doc.key))!;
    const r = doc.reference;
    const ghost = r && link && link.name === r.name && link.sha256 === r.sha256 ? link.scene : null;
    const center = useMemo(() => ghost ? new Box3().setFromObject(ghost).getCenter(new Vector3()) : new Vector3(), [ghost]);
    function orient(values: Partial<NonNullable<typeof r>>) {
        if (r) commit({...doc, reference:aroundCenter(r, values, center)});
    }
    useEffect(() => {
        if (!project.token || !r?.sourceId || ghost) return;
        let active = true;
        const id = r.sourceId;
        void (async () => {
            const file = await originalFile(project.token,id,r.name);
            const data = await file.arrayBuffer();
            const digest = await crypto.subtle.digest("SHA-256",data);
            const sha256 = Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,"0")).join("");
            if (sha256 !== r.sha256) throw Error("Reference content differs from the saved revision");
            if (!active) return;
            const source = await loadRawGatePreview(data);
            if (active) setLink({scene:source.scene,name:r.name,sha256,original:file,wheels:source.wheelCount ?? 0});
            else disposeObjectTree(source.scene,{disposeTextures:true});
        })().catch(e=>{if(active)warn(String(e));});
        return ()=>{active=false;};
    },[project.token,r?.sourceId,r?.name,r?.sha256,ghost]);
    // Only auto-attach the requested original once. Clearing the reference is an edit.
    useEffect(() => {
        if (!localReference) return;
        let active = true;
        queueMicrotask(() => {
            if (active) void run(() => open(localReference, true, undefined, () => active));
        });
        return () => { active = false; };
    }, [localReference]);
    // Build once on first use. A reference with no visible faces can still be placed and edited.
    const distance = useMemo(() => {
        if (!ghost) return null;
        let measure: ReturnType<typeof referenceDistance> | undefined;
        let failure: Error | undefined;
        return (vertices: number[][], ref: NonNullable<typeof r>) => {
            if (failure) throw failure;
            try {
                measure ??= referenceDistance(ghost);
            } catch (error) {
                failure = error instanceof Error ? error : new Error(String(error));
                throw failure;
            }
            return measure(vertices, ref);
        };
    }, [ghost]);
    const [fitError, setFitError] = useState<string>();
    useEffect(() => { setFitError(undefined); }, [ghost, doc]);
    function measure() {
        if (!distance || !r || !model.indexedHull) return;
        try {
            const {rms, peak} = distance(panelSamples(bundle.scene), r);
            setFitError("Panel vertices → reference · RMS " + rms.toFixed(2) + " mm · max " + peak.toFixed(2) + " mm");
        } catch (e) { warn(String(e)); }
    }
    useStrictModeDispose(bundle, disposeRigBundle);
    useStrictModeDispose(sim, disposeKhrBundle);
    useStrictModeDispose(link?.scene ?? null, (o) => disposeObjectTree(o, { disposeTextures: true }));
    const bookmarked = useRef(initialKey);
    useEffect(() => {
        if (onDraft) {
            const {past, future} = edits.read();
            onDraft(doc,{past,future});
            return;
        }
        try {
            if (initialKey) {
                // Opening stock must leave both the domain draft and the active project intact.
                if (cloud.state.revision > 0) {
                    const previous = "workshop/edited/" + bookmarked.current;
                    const key = cloud.state.doc.key;
                    if (bookmarked.current !== key && sessionStorage.getItem(previous) === project.token)
                        sessionStorage.removeItem(previous);
                    sessionStorage.setItem("workshop/edited/" + key, project.token);
                    bookmarked.current = key;
                    sessionStorage.setItem("workshop/current", project.token);
                }
            } else sessionStorage.setItem("workshop/" + station.domain, JSON.stringify(doc));
        } catch {
            /* Storage may be disabled. */
        }
    }, [doc, station, initialKey, onDraft, project.token, cloud.state.revision, cloud.state.doc.key]);
    const gesture=useRef<WorkshopDocument|null>(null);
    const liveDragRef = useRef<{
        pending: WorkshopDocument | null;
        dirty: boolean;
        invalidate: (() => void) | null;
    }>({ pending: null, dirty: false, invalidate: null });
    useLayoutEffect(()=>{
        if(!session?.start) {
            if (liveDragRef.current.pending) {
                const finalDoc = liveDragRef.current.pending;
                liveDragRef.current.pending = null;
                liveDragRef.current.dirty = false;
                commit(finalDoc);
            }
            if (gesture.current) {
                cloud.send({doc:gesture.current});
                gesture.current=null;
            }
        }
    },[session?.start]);
    function commit(next: WorkshopDocument, remember = true) {
        try {
            const prev = current.current;
            const built =
                next.nodeExtras === prev.nodeExtras &&
                next.wheels === prev.wheels &&
                next.sockets === prev.sockets &&
                next.materials === prev.materials &&
                next.choices === prev.choices &&
                next.parameters === prev.parameters &&
                next.joints === prev.joints &&
                next.key === prev.key
                    ? model
                    : buildWorkshop(next);
            if (remember) {
                edits.remember(prev, next);
                if(edits.read().start) gesture.current=next;
                else cloud.send({doc:next});
            }
            if (next.key !== prev.key) {
                setCameraView("3D");
                setView("3D");
                select("");
                mark(null);
                setLink(null);
            }
            if (
                next.nodeExtras !== prev.nodeExtras ||
                next.wheels !== prev.wheels ||
                next.sockets !== prev.sockets ||
                next.materials !== prev.materials ||
                next.choices !== prev.choices ||
                next.parameters !== prev.parameters ||
                next.key !== prev.key
            )
                setSim(null);
            current.current = next;
            setState({ doc: next, model: built });
            warn("");
            return true;
        } catch (e) {
            warn(String(e));
            return false;
        }
    }
    function history(redo = false) {
        const before=current.current;
        edits.step(redo, before, next => commit(next, false));
        cloud.send({history:redo?"redo":"undo",optimistic:before!==current.current});
    }
    function begin() {
        edits.begin(current.current);
    }
    const end = edits.end;
    async function run(task: () => Promise<void>) {
        setBusy(true);
        warn("");
        try {
            await task();
        } catch (e) {
            warn(String(e));
        } finally {
            setBusy(false);
        }
    }
    async function open(f: File, asReference = false, sourceId?: string, active = () => true) {
        sidebar.current?.scrollTo(0, 0);
        const data = await f.arrayBuffer();
        if (!asReference) {
            const revision = readAssetInput(data);
            if (revision.kind === "cad") throw Error("Open this drawing in CAD Studio");
            if (revision.kind === "workshop") {
                if (active() && commit(revision.document)) {
                    setLink(null);
                    setSim(null);
                    fit(x => x + 1);
                }
                return;
            }
        }
        const sha256 = crypto.subtle && Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
            n => n.toString(16).padStart(2, "0")).join("");
        if (asReference && r?.sha256 && r.name === f.name && r.sha256 !== sha256)
            throw Error("Reference content changed. Remove the reference before replacing it.");
        const source = await loadRawGatePreview(data).catch((error) => {
            throw Error("Could not read " + f.name + ". " + (error instanceof Error ? error.message : "Choose a valid GLB file."));
        });
        if (!active()) { disposeObjectTree(source.scene,{disposeTextures:true}); return; }
        const target = new Box3().setFromObject(bundle.scene);
        const raw = new Box3().setFromObject(source.scene);
        const diagonal = raw.getSize(new Vector3()).length();
        if (!source.meshCount || !diagonal || !Number.isFinite(diagonal)) {
            disposeObjectTree(source.scene, { disposeTextures: true });
            throw Error("Reference has no measurable mesh");
        }
        const scale = target.getSize(new Vector3()).length() / diagonal;
        const offset = target.getCenter(new Vector3()).addScaledVector(raw.getCenter(new Vector3()), -scale);
        offset.y = target.min.y - raw.min.y * scale;
        const existing = current.current.reference;
        const same = existing?.name === f.name && existing.sha256 === sha256;
        if (!same && !commit({
            ...current.current,
            reference: {name:f.name,sourceId,sha256,scale,offset:offset.toArray(),yaw:0},
        })) {
            disposeObjectTree(source.scene, { disposeTextures: true });
            return;
        }
        setSim(null);
        if (f !== localReference) onReference?.(f);
        setLink({scene:source.scene, name:f.name, sha256,original:f,wheels:source.wheelCount ?? 0});
        setOpacity(0.28);
        mark(null);
    }
    function align(p: Vector3) {
        if (!points || !r) return;
        if (!points.length) {
            warn("");
            mark([p.clone()]);
            return;
        }
        const [front, rear] = [Math.max, Math.min].map((fn) =>
            fn(...bundle.wheels.map((w) => w.position[2])),
        );
        const span = points[0].z - p.z;
        if (Math.abs(span) < 0.01) {
            warn("Choose distinct wheel centers. Mark front wheel center again.");
            mark([]);
            return;
        }
        const ratio = (front - rear) / span;
        const offset = new Vector3(...r.offset);
        offset.z = front + ratio * (offset.z - points[0].z);
        offset.y = bundle.wheels[0].position[1] + Math.abs(ratio) * (offset.y - points[0].y);
        offset.x *= ratio;
        commit({
            ...doc,
            reference: {
                ...r,
                offset: offset.toArray(),
                yaw: r.yaw + (ratio < 0 ? Math.PI : 0),
                scale: r.scale * Math.abs(ratio),
            },
        });
        mark(null);
    }
    function patch(values: Record<string, number>) {
        const dragState = edits.read();
        const d = dragState.start ?? current.current;
        if (d === current.current && !Object.keys(values).length) return;
        const id = Object.keys(values)[0];
        let next: WorkshopDocument;
        try {
            if (Object.keys(values).length === 1 && model.landmarks.some(h => h.id === id) && !model.recipe) {
                next = editWorkshopParameter(d, model.schema, id, values[id]);
            } else {
                next = applyWorkshopFit(d, values);
            }
        } catch (e) {
            warn(String(e));
            return;
        }
        if (dragState.drag) {
            liveDragRef.current.pending = next;
            liveDragRef.current.dirty = true;
            liveDragRef.current.invalidate?.();
            return;
        }
        commit(next);
    }
    const options = useMemo(() => workshopOptions(doc.key), [doc.key]);
    const recipeSettings = model.schema.settings ?? [];
    const bodies = bundle.bodies;
    const part =
        bodies.find((b) => b.nodeName === selection) ??
        bodies.find((b) => b.joint?.kind === "prismatic") ??
        bodies[0];
    const budget = useMemo(() => triangleBudget(bundle), [bundle]);
    const wheel = bundle.wheels.find((w) => w.nodeName === selection);
    const sockets = Object.keys(bundle.socketPoses).filter((id) => bundle.scene.getObjectByName(id));
    const socket = sockets.includes(selection) ? bundle.socketPoses[selection] : undefined;
    const selectedId = wheel || socket ? selection : part.nodeName;
    const volume = useMemo(
        () => (part.mass && !wheel && !socket ? solidVolume(part) : 0),
        [part, wheel, socket],
    );
    const density = volume && part.mass ? part.mass / volume : 0;
    const pocket = part.object.userData.windowPocket;
    function updateWheel(key: string, value: number) {
        commit({
            ...doc,
            wheels: { ...doc.wheels, [selection]: { ...doc.wheels?.[selection], [key]: value } },
        });
    }
    const j = part?.joint;
    const settings = doc.joints[part.nodeName] ?? {};
    const contact = part.colliders[0];
    function setContact(key: string, value: number) {
        commit({
            ...doc,
            materials: {
                ...doc.materials,
                [part.nodeName]: { ...doc.materials?.[part.nodeName], [key]: value },
            },
        });
    }
    function tune(key: string, value: number) {
        commit({ ...doc, joints: { ...doc.joints, [part.nodeName]: { ...settings, [key]: value } } });
    }
    function range(
        name: string,
        value: number,
        min: number,
        max: number,
        step: number,
        change: (v: number) => void,
        unit = "",
    ) {
        return (
            <label className="cad-range" key={name}>
                {name}
                <output>
                    {Number(value.toFixed(3))}
                    {unit}
                </output>
                <input
                    type="range"
                    aria-label={name}
                    min={min}
                    max={max}
                    step={step}
                    value={value}
                    onPointerDown={begin}
                    onLostPointerCapture={end}
                    onChange={(e) => change(e.target.valueAsNumber)}
                />
            </label>
        );
    }
    function settingControl(field: WorkshopSetting) {
        const percent = field.id === "panelSmoothing";
        const scale = percent ? 100 : 1;
        const suffix = percent ? "%" : field.unit === "mm" ? " mm" : field.unit === "ratio" ? "×" : field.unit === "deg" ? "°" : field.unit === "count" ? "" : " " + field.unit;
        return range(field.label, field.value * scale, field.min * scale, field.max * scale, field.step * scale,
            value => commit(editWorkshopParameter(edits.read().start ?? current.current, model.schema, field.id, value / scale)),
            suffix);
    }
    const bytes = () => exportWorkshopGlb(doc);
    const components = useMemo(() => {
        const names = new Set(bundle.bodies.filter(b => b.joint).map(b => b.nodeName));
        for (const w of bundle.wheels) names.add(w.nodeName);
        bundle.scene.traverse(o => {
            if (o.userData.cadPartMassKg && o.name !== "Chassis" && o.name && o.getObjectByProperty("isMesh", true))
                names.add(o.name);
        });
        return [...names];
    },[bundle]);
    const fileName = doc.key.replace("/", "-");
    return (
        <section
            className="cad"
            aria-label="Workshop"
            aria-busy={busy}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files[0];
                if (f && !busy) void run(() => open(f));
            }}
        >
            <header>
                <button onClick={()=>run(async()=>{await cloud.flush();onClose();})}>
                    <ArrowLeft /> {returnLabel ?? "Workshop"}
                </button>
                <select
                    aria-label="Domain"
                    value={station.domain}
                    onChange={(e) => {
                        const next = Object.values(WORKSTATIONS).find((s) => s.domain === e.target.value)!;
                        commit(project.token ? draft(next) : newWorkshop(next));
                    }}
                >
                    {Object.values(WORKSTATIONS).map((s) => (
                        <option key={s.domain}>{s.domain}</option>
                    ))}
                </select>
                <select
                    aria-label="Archetype"
                    value={doc.key}
                    onChange={(e) => commit(newWorkshop({ ...station, extras: doc.extras }, e.target.value))}
                >
                    {[...new Set(station.archetypes.map((k) => k.split("/")[0]))].map((group) => (
                        <optgroup key={group} label={label(group)}>
                            {station.archetypes
                                .filter((k) => k.startsWith(group + "/"))
                                .map((key) => (
                                    <option key={key} value={key}>
                                        {label(key)}
                                    </option>
                                ))}
                        </optgroup>
                    ))}
                </select>
                <button
                    disabled={busy}
                    onClick={() =>
                        commit({
                            ...newWorkshop({ ...station, extras: doc.extras }, doc.key),
                            reference: doc.reference,
                        })
                    }
                >
                    Reset to stock
                </button>
                <div className="cad-spacer" />
                {project.token ? <>
                <span role="status">{cloud.error ? "Unsaved" : cloud.pending || session?.start ? "Saving…" : cloud.offline ? "Offline" : "Saved · "+cloud.state.revision}</span>
                <button onClick={()=>showFiles(true)}>Project assets</button>
                {assetsOpen && onAssetPlay && <ProjectAssets initialFile={initialFile} project={project} cloud={cloud} close={()=>showFiles(false)}
                    fitReference={(file,id)=>open(file,true,id)} play={onAssetPlay}/>}
                <button onClick={()=>{setCopyStatus("");sharing.current?.showModal();}}>Share</button>
                <dialog ref={sharing} aria-label="Share project">
                    <h2>Share this Workshop project</h2>
                    <p>Anyone with the edit link can change this project. Keep it private.</p>
                    <label>Edit link<input readOnly onFocus={e=>e.target.select()} value={location.href}/></label>
                    <button onClick={()=>void copy(location.href,"Edit link")}>Copy edit link</button>
                    <p role="status">{copyStatus}</p>
                    <button onClick={()=>sharing.current?.close()}>Close</button>
                </dialog>
                </> : <span role="status">Local draft</span>}
                <button aria-label="Undo" disabled={!!cloud.error || (!session?.past.length && (!cloud.state.undo || !!cloud.pending))} onClick={() => history()}>
                    <Undo2 />
                </button>
                <button aria-label="Redo" disabled={!!cloud.error || (!session?.future.length && (!cloud.state.redo || !!cloud.pending))} onClick={() => history(true)}>
                    <Redo2 />
                </button>
                <button disabled={busy} title="Open a Workshop JSON or GLB file" onClick={() => file.current?.click()}>
                    <Upload /> {model.recipe ? "Import car" : "Open"}
                </button>
                <button onClick={() => download(fileName + ".json", JSON.stringify(toWorkshopRecipe(doc), null, 2))}>
                    <FileJson /> Save
                </button>
                <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                        run(async () => download(fileName + ".glb", (await bytes()).slice().buffer))
                    }
                >
                    <Download /> GLB
                </button>
                <input
                    hidden
                    type="file"
                    ref={file}
                    accept=".glb,.json,.yml,.yaml"
                    onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void run(() => open(f));
                    }}
                />
            </header>
            <main ref={main} data-aligning={points !== null}>
                <WorkshopViewport
                    {...{ model, frame, doc, ghost, opacity, edits, mode, liveDragRef }}
                    selectedPin={session?.selected}
                    dragging={session?.drag?.id}
                    frontMark={points?.[0]}
                    retryMark={() => { warn(""); mark([]); }}
                    distanceAt={distance && r ? (position) => {
                        // The explicit Measure fit action reports invalid references.
                        try { return distance([position], r).rms; }
                        catch { return null; }
                    } : undefined}
                    simulation={sim}
                    motionMeter={motionMeter}
                    selection={selectedId}
                    outline={!!selection && selection === selectedId && !session?.selected}
                    onSelect={choose}
                    onPinSelect={choosePin}
                    cameraView={cameraView}
                    view={view}
                    onPatch={patch}
                    mark={points ? align : undefined}
                />
                {!points && !sim && !session?.selected && selection === selectedId && (
                    <div className="cad-selection">
                        <strong>{label(selectedId)}</strong>
                        {wheel ? Math.round(wheel.travel * 1000) + " mm travel" : socket
                            ? socket.position.map(n => Math.round(n * 1000)).join(", ") + " mm"
                            : [part.mass && part.mass.toFixed(2) + " kg", part.joint?.kind,
                                part.colliders.length + (part.colliders.length === 1 ? " collider" : " colliders")]
                                .filter(Boolean).join(" · ")}
                    </div>
                )}
                <footer>
                    <span>
                        {budget.total.toLocaleString()} tris · {bodies.length} bodies
                        {model.recipe && (
                            <>
                                <br />
                                <span className="cad-counts">
                                    <span>Shell {budget.exterior.toLocaleString()}</span>
                                    <span title="Underbody, engine and chassis">Chassis {budget.chassis.toLocaleString()}</span>
                                    <span>Interior {budget.interior.toLocaleString()}</span>
                                    <span>Wheels {budget.wheels.toLocaleString()}</span>
                                </span>
                            </>
                        )}
                    </span>
                    <select
                        aria-label="Shading"
                        value={mode}
                        disabled={!!sim}
                        onChange={(e) => setMode(e.target.value as typeof mode)}
                    >
                        <option>Finish</option>
                        <option>Panels</option>
                        <option>Wire</option>
                    </select>
                </footer>
            </main>
            <aside ref={sidebar}>
                {cloud.error && <section role="alert">
                    <p>{cloud.error} Your draft is still here.</p>
                    <button onClick={()=>run(async()=>{
                        const fork=await openProject("",current.current);
                        linkProject(fork.token);
                        location.reload();
                    })}>Save as new project</button>
                    <button onClick={()=>location.reload()}>Discard draft and reload</button>
                </section>}
                {model.indexedHull && !sim && !points && (
                    <div className="cad-views" role="group" aria-label="Projection">
                        {(["3D", "Sculpt", "Side", "Top", "Front", "Rear"] as const).map(v => (
                            <button key={v} aria-pressed={cameraView === v} onClick={() => {
                                setCameraView(v);
                                setView(v);
                                fit(x => x + 1);
                            }}>{v}</button>
                        ))}
                        <label>Handles
                            <select value={view} onChange={e => setView(e.target.value as typeof view)}>
                                <option value="3D">All handles</option>
                                <option value="Sculpt">Glass and roof</option>
                                <option value="Side">Profile and hubs</option>
                                <option value="Top">Plan and taper</option>
                                <option value="Front">Roof section</option>
                                <option value="Rear">Hood section</option>
                            </select>
                        </label>
                    </div>
                )}
                {(error || busy || points) && (
                    <div role="status">
                        {error ||
                            (busy
                                ? "Loading…"
                                : points?.length
                                  ? "Mark rear wheel center"
                                  : "Mark front wheel center")}
                    </div>
                )}

                <section>
                    <details>
                        <summary>Recipe inputs · JSON</summary>
                        <p>Omit fields for stock settings. Use a number, an expression or a measurement such as {'{"value": 35, "unit": "cm"}'}.</p>
                        <JsonEditor label="Recipe inputs JSON" key={doc.key}
                            value={JSON.stringify(workshopInputs(doc), null, 2)} readOnly={!!sim}
                            begin={begin} end={end}
                            apply={value => commit(replaceWorkshopInputs(current.current, value))} />
                    </details>
                </section>
                <section>
                    <h2>{model.recipe ? "Car import" : "Reference"}</h2>
                    {model.recipe && !ghost && !r && <p>Drop a car GLB anywhere. Workshop files reopen for editing. Other cars load as fitting references.</p>}
                    <input hidden type="file" accept={model.recipe && !r ? ".glb,.json,.yml,.yaml" : ".glb"} aria-label="Reference GLB" ref={referenceFile}
                        onChange={e => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) void run(() => open(f, !!r || !model.recipe));
                        }} />
                    {ghost && r ? (
                        <>
                            <strong className="cad-source-name">{r.name}</strong>
                            {model.recipe && link && (
                                <div className="cad-import" aria-live="polite">
                                    {link.wheels ? <>
                                        <p>{link.wheels} wheels detected · Original GLB</p>
                                        <button className="primary" disabled={busy} onClick={() => run(async () => {
                                            await cloud.flush();
                                            await onDrive(new Uint8Array(await link.original.arrayBuffer()), doc);
                                        })}>Drive imported car</button>
                                    </> : <p>Reference only · No wheel rig detected. Align axles to fit the Workshop car to this mesh.</p>}
                                    <p>Edits and exports apply to the Workshop car. The original file stays unchanged.</p>
                                </div>
                            )}
                            {model.indexedHull && <button onClick={measure}>Measure fit</button>}
                            {fitError && <output>{fitError}</output>}
                            {range("Opacity", opacity, 0, 1, 0.01, setOpacity)}
                            <div className="cad-row">
                                <button
                                    onClick={() =>
                                        orient({yaw:r.yaw+Math.PI/2})
                                    }
                                >
                                    Rotate 90°
                                </button>
                                {bundle.wheels.length >= 2 && (
                                    <button
                                        onClick={() => {
                                            setCameraView("Side");
                                            fit(x => x+1);
                                            setView("Side");
                                            warn("");
                                            mark(points ? null : []);
                                        }}
                                    >
                                        {points ? "Cancel" : "Align axles"}
                                    </button>
                                )}
                                <button
                                    onClick={() => {
                                        mark(null);
                                        commit({ ...doc, reference: undefined });
                                    }}
                                >
                                    Clear
                                </button>
                            </div>
                            <details>
                                <summary>Transform</summary>
                                {(["yaw","pitch","roll"] as const).map(axis =>
                                    range(axis, (r[axis] ?? 0)*180/Math.PI, -360, 360, .1,
                                        degrees => orient({[axis]:degrees*Math.PI/180}), "°"))}
                                {range("Scale", r.scale, 0.0001, Math.max(5, r.scale * 2), 0.0001, (scale) =>
                                    orient({scale}),
                                )}
                                {r.offset.map((n, i) =>
                                    range("XYZ"[i], Math.round(n*1000), -50000, 50000, 1, (v) => {
                                        const offset = r.offset.slice() as typeof r.offset;
                                        offset[i] = v/1000;
                                        commit({ ...doc, reference: { ...r, offset } });
                                    }, " mm"),
                                )}
                            </details>
                        </>
                    ) : (
                        <button className="cad-drop" disabled={busy} onClick={() => referenceFile.current?.click()}
                            onDragOver={e => e.preventDefault()}
                            onDrop={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                const f = e.dataTransfer.files[0];
                                if (f && !busy) void run(() => open(f, !!r || !model.recipe));
                            }}>
                            <Upload />
                            {r ? "Relink " + r.name : "Drop GLB or choose file"}
                        </button>
                    )}
                    {!ghost && r && <button onClick={() => commit({...doc,reference:undefined})}>Clear reference</button>}
                </section>
                {model.indexedHull && !sim && (
                    <section className="cad-surface">
                        <h2>Surface</h2>
                        {recipeSettings.map(settingControl)}
                    </section>
                )}
                {model.indexedHull && !sim && view !== "3D" && (
                    <section>
                        <h2>Construction · {view}</h2>
                        <p>Drag a point to fit the outline. Arrows move 10 mm. Shift + arrows move 1 mm.</p>
                        {view === "Top" && <p>Drag Side bow to bend the waist through both doors. Nose and tail stay fixed.</p>}
                        {view === "Sculpt" && <p>Orbit the background. Drag either glass corner in the screen plane. Alt-drag vertically for depth.</p>}
                        {["Sculpt","Front","Rear"].includes(view) && <p>Drag the teal edge to change the {view === "Rear" ? "hood" : "roof"} crown. The orange lever sets the shared tangent.</p>}
                        <div className="cad-measures">
                            {Object.entries({
                                Length: model.indexedHull.spec.lengthM,
                                Width: model.indexedHull.spec.widthM,
                                Height: model.indexedHull.frame.roofY - model.indexedHull.frame.contactY,
                                Wheelbase: model.indexedHull.spec.frontAxleZ - model.indexedHull.spec.rearAxleZ,
                                "Front overhang": model.indexedHull.planes.zFront - model.indexedHull.spec.frontAxleZ,
                                "Rear overhang": model.indexedHull.spec.rearAxleZ - model.indexedHull.planes.zRear,
                                "Tire radius": model.indexedHull.frame.wheelRadius,
                            }).map(([name, meters]) => <div key={name}>{name}<output>{Math.round(meters * 1000)} mm</output></div>)}
                        </div>
                    </section>
                )}
                {!!options.length && !sim && (
                    <details>
                        <summary>Construction options</summary>
                        <div className="cad-fields">
                            {options.map(({id, label, type, options: variants}) => {
                                const set = (value: string) => {
                                    const choices = { ...doc.choices };
                                    if (!value) delete choices[id];
                                    else choices[id] = type === "boolean" ? value === "true" : value;
                                    commit({ ...doc, choices });
                                };
                                const value = String(doc.choices?.[id] ?? "");
                                return <label key={id}>{label}
                                    {variants || type === "boolean" ?
                                        <select value={value} onChange={event => set(event.target.value)}>
                                            <option value="">Default</option>
                                            {(variants ?? ["true","false"]).map(option =>
                                                <option key={option} value={option}>{option}</option>)}
                                        </select> :
                                        <input key={value} type="text" placeholder="#rrggbb" defaultValue={value}
                                            onBlur={event => { if (event.target.value !== value) set(event.target.value); }} />}
                                </label>;
                            })}
                        </div>
                    </details>
                )}
                {!!landmarks.length && !sim && (
                    <section>
                        <h2>Landmarks</h2>
                        <p>{model.recipe ? "Millimeters. Wheelbase moves the front axle. Pillar is measured back from the cowl." : "Drag a point or use arrow keys. Lengths in mm, angles in degrees."}</p>
                        {!model.indexedHull && recipeSettings.map(settingControl)}
                        <div className="cad-fields">
                            {landmarks.map((h) => (
                                <label key={h.id}>
                                    {h.label}
                                    <input
                                        type="number"
                                        key={h.value}
                                        defaultValue={Number(h.value.toFixed(4))}
                                        min={h.min}
                                        max={h.max}
                                        step={h.step}
                                        title={h.datum ?? h.unit}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") e.currentTarget.blur();
                                            if (e.key === "Escape") {
                                                e.currentTarget.value = String(h.value);
                                                e.currentTarget.blur();
                                            }
                                        }}
                                        onBlur={(e) => {
                                            if (
                                                e.target.valueAsNumber !== h.value && e.target.validity.valid && e.target.valueAsNumber >= h.min &&
                                                e.target.valueAsNumber <= h.max
                                            )
                                                commit(editWorkshopParameter(doc, model.schema, h.id, e.target.valueAsNumber));
                                            e.target.value = String(+h.value.toFixed(4));
                                        }}
                                    />
                                </label>
                            ))}
                        </div>
                    </section>
                )}
                <section>
                    {model.recipe && <details>
                        <summary>Export component</summary>
                        <p>Includes attached parts, local joints and sockets.</p>
                        <div className="cad-row">
                            <select key={selectedId} aria-label="Component" ref={componentSelect}
                                defaultValue={components.includes(selectedId) ? selectedId : components[0]}>
                                {components.map(id => <option value={id} key={id}>{label(id)}</option>)}
                            </select>
                            <button disabled={busy} onClick={() => run(async () => {
                                const id = componentSelect.current!.value;
                                download(id+".glb", (await exportWorkshopComponent(doc,id)).slice().buffer);
                            })}>Part GLB</button>
                        </div>
                    </details>}
                    <h2>Physics</h2>
                    <select aria-label="Body" value={selectedId} onChange={(e) => choose(e.target.value)}>
                        {bodies.map((b) => (
                            <option key={b.nodeName} value={b.nodeName}>
                                {label(b.nodeName)}
                            </option>
                        ))}
                        {!!bundle.wheels.length && (
                            <optgroup label="Wheels">
                                {bundle.wheels.map((w) => (
                                    <option key={w.nodeName} value={w.nodeName}>
                                        {label(w.nodeName)}
                                    </option>
                                ))}
                            </optgroup>
                        )}
                        {!!sockets.length && (
                            <optgroup label="Sockets">
                                {sockets.map((id) => (
                                    <option key={id} value={id}>
                                        {label(id)}
                                    </option>
                                ))}
                            </optgroup>
                        )}
                    </select>
                    {wheel || socket ? (
                        <>
                            {!sim && wheel && (
                                <>
                                    {range("Grip", wheel.tireGripFactor ?? 1, 0.01, 10, 0.01, (v) =>
                                        updateWheel("tireGripFactor", v),
                                    )}
                                    {range(
                                        "Suspension travel",
                                        Math.round(wheel.travel*1000),
                                        1,
                                        Math.max(600, Math.round(wheel.travel*1000)),
                                        1,
                                        (v) => updateWheel("travel", v/1000),
                                        " mm",
                                    )}
                                    {range(
                                        "Brake torque",
                                        wheel.maxBrakeTorque ?? 0,
                                        0,
                                        50000,
                                        10,
                                        (v) => updateWheel("maxBrakeTorque", v),
                                        " N·m",
                                    )}
                                </>
                            )}
                            {!sim &&
                                socket &&
                                socket.position.map((n, i) =>
                                    range(
                                        "XYZ"[i],
                                        Math.round(n*1000),
                                        -Math.max(5000, Math.abs(n)*1000),
                                        Math.max(5000, Math.abs(n)*1000),
                                        1,
                                        (v) => {
                                            const p = socket.position.slice() as [number, number, number];
                                            p[i] = v/1000;
                                            commit({ ...doc, sockets: { ...doc.sockets, [selection]: p } });
                                        },
                                        " mm",
                                    ),
                                )}
                            <details open>
                                <summary>Node extras · JSON</summary>
                                <JsonEditor label="Node extras JSON"
                                    key={doc.key + "/" + selection}
                                    value={JSON.stringify(inspectNodeExtras(bundle, selection), null, 2)}
                                    readOnly={!!sim}
                                    begin={begin}
                                    end={end}
                                    apply={(value) =>
                                        commit(editNodeExtras(current.current, bundle, selection, value))
                                    }
                                />
                            </details>
                        </>
                    ) : (
                        <>
                            <p>
                                {part.mass?.toFixed(2) ?? "—"} kg ·{" "}
                                {[...new Set(part.colliders.map((c) => c.shape.type))].join(", ")}
                            </p>
                            {j && (
                                <p>
                                    {label(j.kind)} → {label(j.connectedNodeName)}
                                    <br />
                                    Axis {j.axis.map((n) => +n.toFixed(2)).join(", ")}
                                </p>
                            )}
                            {density > 0 &&
                                !sim &&
                                range(
                                    "Density",
                                    density,
                                    0.01,
                                    Math.max(8000, Math.ceil(density)),
                                    0.01,
                                    (v) => setContact("density", v),
                                    " kg/m³",
                                )}
                            {pocket && (
                                <p>
                                    Drop {Math.round(pocket.travel * 1000)} mm ·{" "}
                                    {pocket.fullDrop - pocket.travel > 0.005
                                        ? Math.round((pocket.fullDrop - pocket.travel - 0.005) * 1000) +
                                          " mm above belt at stop"
                                        : "clears belt"}
                                </p>
                            )}
                            {sim && j?.drive && <output ref={motionMeter} id="cad-motion" />}
                            {j?.limits && j.drive && (
                                <>
                                    {range("Position", settings.fraction ?? 0, 0, 1, 0.01, (v) =>
                                        tune("fraction", v),
                                    )}
                                    <details>
                                        <summary>Limits and motor</summary>
                                        <p>
                                            {j.limits.map((n) => n.toFixed(3)).join(" … ")}{" "}
                                            {j.kind === "prismatic" ? "m" : "rad"}
                                        </p>
                                        {range("Travel", settings.travel ?? 1, 0.05, 1, 0.01, (v) =>
                                            tune("travel", v),
                                        )}
                                        {range("Stiffness", j.drive.stiffness ?? 0, 0, 2000, 1, (v) =>
                                            tune("stiffness", v),
                                        )}
                                        {range("Damping", j.drive.damping ?? 0, 0, 200, 1, (v) =>
                                            tune("damping", v),
                                        )}
                                        {range("Velocity", j.drive.velocityTarget ?? 0, -1, 1, 0.01, (v) =>
                                            tune("velocity", v),
                                        )}
                                    </details>
                                </>
                            )}
                            {contact && !sim && (
                                <details>
                                    <summary>Contact material</summary>
                                    {range("Friction", contact.friction ?? 0.5, 0, 3, 0.01, (v) =>
                                        setContact("friction", v),
                                    )}
                                    {range("Restitution", contact.restitution ?? 0, 0, 1, 0.01, (v) =>
                                        setContact("restitution", v),
                                    )}
                                    <p>Applies to all colliders on this body.</p>
                                </details>
                            )}
                            {j?.drive && !sim && <p>Test joints in Rapier.</p>}
                        </>
                    )}
                    <div className="cad-row">
                        {(sim || bodies.some((b) => b.joint?.drive)) && (
                            <button
                                className="primary"
                                disabled={busy}
                                onClick={() =>
                                    sim
                                        ? setSim(null)
                                        : run(async () => setSim(buildWorkshop(doc).bundle))
                                }
                            >
                                {sim ? (
                                    <>
                                        <Square />
                                        Stop preview
                                    </>
                                ) : (
                                    <>
                                        <Play />
                                        Test joints
                                    </>
                                )}
                            </button>
                        )}
                        {model.recipe && (
                            <button
                                disabled={busy}
                                onClick={() => run(async () => {await cloud.flush();await onDrive(await bytes(), doc);})}
                            >
                                {r ? "Drive Workshop car" : "Drive"}
                            </button>
                        )}
                    </div>
                </section>
            </aside>
        </section>
    );
}
