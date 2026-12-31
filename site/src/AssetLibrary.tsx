import { useActions, useQuery } from "koota/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowLeft, FileText, FolderUp, LayoutGrid, Search, X, type LucideIcon } from "lucide-react";
import type { AssetDomain } from "../../src/assetDomains.ts";
import type { AssetVaultClient } from "../../src/vault/client.ts";
import type { ProjectAsset } from "../../src/projectAssets.ts";
import { AdmittedAsset, VaultFile, libraryActions } from "./libraryState.ts";
import { openProject, type OpenProject } from "./workshopCloud.ts";
import { projectFiles } from "./ProjectAssets.tsx";
import { AssetThumb } from "./AssetThumb.tsx";
import { catalog, domainName, type Entry, type Source } from "./catalog.ts";
import "./assetLibrary.css";

type Domain = AssetDomain | "all";
export type LibraryView = { query: string; domain: Domain; source: Source | ""; family: string; top: number };
export const initialView: LibraryView = { query: "", domain: "all", source: "", family: "", top: 0 };

type Props = {
    vault: AssetVaultClient;
    makers: readonly { id: AssetDomain; Icon: LucideIcon }[];
    view: RefObject<LibraryView>;
    origin: string;
    error: string;
    loadingKey: string;
    onClose: () => void;
    onImportFile: () => void;
    onAction: (entry: Entry, resume?: boolean) => void;
};

const format = (count: number) => count.toLocaleString("en-US");
const sources: Source[] = ["Workshop", "Vault", "Project", "Session"];

function Details({ entry, loadingKey, error, onAction, dismiss }: Pick<Props, "loadingKey" | "error" | "onAction"> &
    { entry: Entry; dismiss: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    const piece = entry.vaultFile?.piece;
    const bytes = "item" in entry ? entry.item.bytes : "file" in entry ? entry.file.size : undefined;
    const resume = entry.source === "Workshop" && sessionStorage.getItem("workshop/edited/" + entry.key);
    return <dialog className="library-inspect" ref={ref} aria-label="Asset details" onCancel={e => {
        e.preventDefault();
        if (!loadingKey) dismiss();
    }} onClick={e => { if (e.target === ref.current && !loadingKey) dismiss(); }}>
        <section>
            <button className="library-dismiss" aria-label="Close details" onClick={dismiss} disabled={!!loadingKey}><X /></button>
            <div className="library-preview">
                {entry.thumbnail ? <AssetThumb alt={entry.name} source={entry.thumbnail} priority={3} /> : <FileText />}
            </div>
            <div className="library-info">
                <small>{domainName(entry.domain)} · {entry.family}</small>
                <h2>{entry.name}</h2>
                <p>{entry.source} · {"item" in entry ? "Admitted" : entry.source === "Workshop" ? "Editable recipe" :
                    entry.source === "Project" ? entry.revision + (entry.file.admission ? " · Admitted" : " · Unfinished") : "Unreviewed"}
                    {bytes ? " · " + format(bytes) + " bytes" : ""}
                    {piece?.tris ? " · " + format(piece.tris) + " triangles" : ""}</p>
                {Array.isArray(piece?.world_dims_mm) && <p>{piece.world_dims_mm.join(" × ")} mm</p>}
                <code>{entry.key}</code>
                {entry.vaultFile?.etag && <details><summary>Revision</summary>
                    <code>{entry.vaultFile.etag}</code>
                    {entry.vaultFile.uploaded && <p>{new Date(entry.vaultFile.uploaded).toLocaleString()}</p>}
                    {"item" in entry && <code>{entry.item.digest}</code>}
                </details>}
                {"item" in entry && entry.item.version && <p>Revision {entry.item.version}</p>}
                {error && <p role="alert">{error}</p>}
                <button className="library-primary" disabled={!!loadingKey} onClick={() => onAction(entry)}>
                    {loadingKey ? "Checking model…" : entry.action}
                </button>
                {resume && <button className="library-resume" onClick={() => onAction(entry, true)}>Resume saved edits</button>}
            </div>
        </section>
    </dialog>;
}

function Grid({ entries, view, select }: { entries: Entry[]; view: Props["view"]; select: (id: string) => void }) {
    const ref = useRef<HTMLDivElement>(null);
    const [area, measure] = useState({ width: 0, height: 0, top: view.current.top });
    const cols = Math.max(1, Math.floor((area.width + 12) / (area.width < 640 ? 148 : 184)));
    const tile = Math.floor((area.width + 12) / cols) - 12;
    const row = Math.round(tile * 0.85) + 60;
    const start = Math.max(0, Math.floor(area.top / row) - 1);
    const end = Math.ceil((area.top + area.height) / row) + 1;
    useLayoutEffect(() => {
        const grid = ref.current!;
        const resize = () => measure(state => ({ ...state, width: grid.clientWidth, height: grid.clientHeight }));
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(grid);
        return () => observer.disconnect();
    }, []);
    useLayoutEffect(() => {
        if (area.width && entries.length) ref.current!.scrollTop = view.current.top;
    }, [area.width, entries, view]);
    return <div ref={ref} className="library-scroll" onScroll={e => {
        const top = e.currentTarget.scrollTop;
        view.current.top = top;
        measure(state => ({ ...state, top }));
    }}>
        {!entries.length ? <p>No matching assets</p> : area.width > 0 &&
            <div className="library-grid" style={{ gridTemplateColumns: "repeat(" + cols + ", minmax(0,1fr))",
                gridAutoRows: row, height: Math.ceil(entries.length / cols) * row, paddingTop: start * row }}>
                {entries.slice(start * cols, end * cols).map((entry, i) =>
                    <article key={entry.id} data-id={entry.id} data-source={entry.source} className="library-tile">
                        <div className="library-preview">
                            {entry.thumbnail ? <AssetThumb source={entry.thumbnail} alt=""
                                priority={Math.floor(i / cols) + start < area.top / row - 1 ||
                                    Math.floor(i / cols) + start >= (area.top + area.height) / row ? 0 : 1} /> : <FileText />}
                        </div>
                        <button title={entry.name} aria-label={entry.name} onClick={() => select(entry.id)}>
                            <span>{entry.name}{entry.source === "Project" && ("item" in entry ?
                                " · v" + entry.item.version : " · " + entry.revision)}</span>
                        </button>
                    </article>)}
            </div>}
    </div>;
}

export function AssetLibrary(props: Props) {
    const { view, makers, vault, origin, onClose, onImportFile, loadingKey, error } = props;
    const admitted = useQuery(AdmittedAsset);
    const files = useQuery(VaultFile);
    const { pin } = useActions(libraryActions);
    const [scope, setScope] = useState<{ project: OpenProject; files: Map<string, ProjectAsset> }>();
    const [projectError, setError] = useState("");
    const [selected, select] = useState("");
    const [filters, setFilters] = useState(() => ({ ...view.current }));
    const { query, domain, family, source } = filters;
    function change(next: Partial<LibraryView>) {
        view.current = { ...filters, top: 0, ...next };
        setFilters({ ...view.current });
    }
    useEffect(() => {
        let active = true;
        const token = sessionStorage.getItem("workshop/current");
        if (token) void openProject(token).then(async project => {
            const result = await projectFiles(project);
            if (active && result) setScope({ project, files: result.files });
        }).catch(() => { if (active) setError("Could not load this project's revisions."); });
        return () => { active = false; };
    }, []);
    useEffect(() => {
        function key(e: KeyboardEvent) {
            if (e.key === "Escape" && !selected && !(e.target instanceof HTMLInputElement && e.target.value)) onClose();
        }
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, [selected, onClose]);
    const all = useMemo(() => catalog(vault, files, admitted, pin, scope), [vault, files, admitted, pin, scope]);
    const { counts, families, results } = useMemo(() => {
        const counts = new Map<Domain, number>();
        const families = new Set<string>();
        if (family) families.add(family);
        const words = query.trim().toLowerCase().split(/\s+/);
        const results: Entry[] = [];
        for (const entry of all) {
            if ((source && entry.source !== source) || !words.every(w => entry.search.includes(w))) continue;
            counts.set("all", (counts.get("all") ?? 0) + 1);
            counts.set(entry.domain, (counts.get(entry.domain) ?? 0) + 1);
            if (domain !== "all" && domain !== entry.domain) continue;
            families.add(entry.family);
            if (!family || entry.family === family) results.push(entry);
        }
        return { counts, families: [...families].sort(), results };
    }, [all, query, source, domain, family]);
    const domains: { id: Domain; label: string; Icon: LucideIcon }[] = [
        { id: "all", label: "All assets", Icon: LayoutGrid },
        ...makers.map(m => ({ ...m, label: domainName(m.id) })),
    ];
    if (counts.has("unknown") || domain === "unknown") domains.push({ id: "unknown", label: "Uncategorized", Icon: FileText });
    const inspected = selected ? all.find(item => item.id === selected) : undefined;
    return <main className="asset-library" aria-label="Asset library">
        <header>
            <button className="library-back" aria-label="Close library" onClick={onClose}><ArrowLeft />{origin}</button>
            <h1>Library</h1>
            <label><Search size={17} /><input aria-label="Search library" type="search" placeholder="Search assets"
                value={query} onChange={e => change({ query: e.target.value })} /></label>
            <button className="library-files" onClick={onImportFile}><FolderUp size={17} />Project assets</button>
        </header>
        <nav aria-label="Domains">
            <small>Domains</small>
            {domains.map(({ id, label, Icon }) => <button key={id} data-domain={id} aria-pressed={id === domain}
                onClick={() => change({ domain: id, family: "" })}>
                <Icon size={17} />{label}<span>{format(counts.get(id) ?? 0)}</span>
            </button>)}
        </nav>
        <section className="library-content">
            <div className="library-filters">
                <h2>{domain === "all" ? "All assets" : domainName(domain)}</h2>
                <select aria-label="Library domain" value={domain} onChange={e => change({ domain: e.target.value as Domain, family: "" })}>
                    {domains.map(({ id, label }) => <option key={id} value={id}>{label} ({format(counts.get(id) ?? 0)})</option>)}
                </select>
                <output aria-label="Results">{format(results.length)}</output>
                <select aria-label="Source" value={source} onChange={e => change({ source: e.target.value as Source, family: "" })}>
                    <option value="">All sources</option>
                    {sources.map(s => <option key={s}>{s}</option>)}
                </select>
                <select aria-label="Family" value={family} onChange={e => change({ family: e.target.value })}>
                    <option value="">All families</option>
                    {families.map(s => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}
                </select>
            </div>
            {(error || projectError) && <p role="alert">{error || projectError}</p>}
            <Grid key={JSON.stringify([domain, query, source, family])} entries={results} view={view} select={select} />
        </section>
        {inspected && <Details entry={inspected} error={error} loadingKey={loadingKey} onAction={props.onAction} dismiss={() => select("")} />}
    </main>;
}
