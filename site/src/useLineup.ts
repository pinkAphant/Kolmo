import { useCallback, useEffect, useRef, useState } from "react";
import { branch, checkout, readAssets, record, type Entry, type Revision } from "./carLineup.ts";
import { writeSession, type Session } from "./lineupStorage.ts";

type Failure = {id: string; name: string; message: string};
export function useLineup(initial?:Session) {
    const [items, setItems] = useState<Entry[]>(initial?.items ?? []);
    const [selected, select] = useState(initial?.selected ?? "");
    const [compared, setCompared] = useState<string[]>(initial?.compared ?? []);
    const [failures, setFailures] = useState<Failure[]>([]);
    // The editor is in front. The lineup is where assets are reviewed and compared.
    const [visible, show] = useState(false);
    const [saved, setSaved] = useState(initial ? "Opened from this browser" : "");
    const camera = useRef(initial?.camera);
    const latest = useRef<Session>(null!);
    latest.current = {items,selected,compared,camera:camera.current};
    const flush = useCallback(async () => {
        try { await writeSession({...latest.current,camera:camera.current}); setSaved("Saved in this browser"); }
        catch (e) { setSaved("Not saved: "+String(e)); }
    }, []);
    const opened = useRef(items);
    useEffect(() => {
        // Opening a session is not a change to it.
        if (initial && items === opened.current && selected === initial.selected && compared === initial.compared) return;
        const timer = setTimeout(flush,250);
        return () => clearTimeout(timer);
    }, [items,selected,compared,initial,flush]);
    const update = useCallback((id:string, patch:Partial<Entry>) => {
        setItems(all => all.map(item => item.id === id ? {...item,...patch} : item));
    }, []);
    const change = useCallback((id:string, action:(entry:Entry)=>Entry) => {
        setItems(all => all.map(item => item.id === id ? action(item) : item));
    }, []);
    const edit = useCallback((id:string, revision:Revision, label:string) => change(id,e=>record(e,revision,label)), [change]);
    /** Turn whatever the editor left on the asset into one named revision. */
    const commit = useCallback((id:string, label:string) => change(id,e=>e.revision ? record(e,e.revision,label) : e), [change]);
    const goto = useCallback((id:string, snapshot:string) => change(id,e=>checkout(e,snapshot)), [change]);
    const add = useCallback((entries:Entry[], compare = entries.length > 1) => {
        if (!entries.length) return;
        setItems(current => [...current,...entries]);
        select(entries[0].id);
        setCompared(compare ? entries.slice(0,6).map(e=>e.id) : []);
    }, []);
    /** Put a catalog asset in the lineup, or find the copy already there, and select it. */
    const open = useCallback(async (key:string) => {
        const [entry] = await readAssets(new File([JSON.stringify({archetype:key})],key.split("/").pop()+".json"));
        const old = latest.current.items.find(i=>i.digest===entry.digest);
        if (old) { select(old.id); return old; }
        add([entry],false);
        return entry;
    }, [add]);
    const fork = useCallback(async (entry:Entry, snapshot?:string) => add([await branch(entry,snapshot)]), [add]);
    const attach = useCallback(async (file:File) => {
        const [entry] = await readAssets(file);
        setItems(current => current.some(row => row.digest === entry.digest) ? current : [...current,entry]);
    }, []);
    const importing = useRef(Promise.resolve());
    function ingest(files:File[], openSingle?: (entry:Entry) => Promise<void>, retry?:string) {
        if (!files.length) return importing.current;
        importing.current = importing.current.then(async () => {
            const accepted:Entry[] = [], errors:Failure[] = [];
            // Read sequentially so a folder of large meshes never occupies one giant buffer.
            for (const file of files) {
                try {
                    const rows = await readAssets(file);
                    if (!rows.length) throw Error("Empty collection");
                    accepted.push(...rows);
                } catch (e) {
                    errors.push({id:crypto.randomUUID(),name:file.name,message:e instanceof Error ? e.message : String(e)});
                }
            }
            add(accepted);
            setFailures(old => [...old.filter(e => e.id !== retry),...errors]);
            if (files.length === 1 && accepted.length === 1 && openSingle) {
                try { await openSingle(accepted[0]); return; }
                catch (e) {
                    setFailures(old => [...old,{id:crypto.randomUUID(),name:files[0].name,message:String(e)}]);
                }
            }
            show(true);
        });
        return importing.current;
    }
    const current = items.find(row => row.id === selected) ?? items[0];
    /** Shared with the editor so opening it keeps the viewing angle. */
    const viewFrom = () => camera.current?.position.map((n,i)=>n-camera.current!.target[i]);
    const dismiss = (id:string) => setFailures(old=>old.filter(f=>f.id!==id));
    return {items,current,compared,setCompared,select,failures,dismiss,visible,show,ingest,add,open,update,edit,commit,goto,fork,attach,camera,viewFrom,flush,saved};
}
export type Lineup = ReturnType<typeof useLineup>;
