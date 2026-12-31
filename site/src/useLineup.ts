import { useCallback, useRef, useState } from "react";
import { readAssets, type Entry } from "./carLineup.ts";

type Failure = {id: string; name: string; message: string};

export function useLineup(initial?:Entry) {
    const [items, setItems] = useState<Entry[]>(()=>initial?[initial]:[]);
    const [selected, select] = useState("");
    const [beside, compare] = useState("");
    const [failures, setFailures] = useState<Failure[]>([]);
    const [visible, show] = useState(true);
    const update = useCallback((id:string, patch:Partial<Entry>) => {
        setItems(all => all.map(item => item.id === id ? {...item,...patch} : item));
    }, []);
    const add = useCallback((entries:Entry[]) => {
        if (!entries.length) return;
        setItems(current => [...current,...entries]);
        select(entries[0].id);
        compare(entries[1]?.id ?? "solo");
    }, []);
    const attach = useCallback(async (file:File) => {
        const [entry] = await readAssets(file);
        setItems(current => current.some(row => row.digest === entry.digest) ? current : [...current,entry]);
    }, []);
    const importing = useRef(Promise.resolve());
    function ingest(files:File[], openSingle?: (entry:Entry) => Promise<void>, retry?:string) {
        if (!files.length) return;
        importing.current = importing.current.then(async () => {
            const accepted:Entry[] = [], errors:Failure[] = [];
            // Read sequentially so a folder of large meshes never occupies one giant buffer.
            for (const file of files) {
                try {
                    const rows = await readAssets(file);
                    if (!rows.length) throw Error("Empty collection");
                    accepted.push(...rows);
                } catch (e) {
                    errors.push({id:crypto.randomUUID(),name:file.name,message:String(e)});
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
    const other = items.find(row => row.id === beside && row !== current) ??
        (beside === "solo" ? undefined : items.find(row => row !== current));
    return {items, current, other, select, compare, failures, visible, show, ingest, add, update, attach};
}
export type Lineup = ReturnType<typeof useLineup>;
