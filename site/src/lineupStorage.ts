import type { Entry } from "./carLineup.ts";

/** Everything the author would lose on a reload. Stays in this browser and is never uploaded. */
export type Session = {
    items: Entry[]; selected: string; compared: string[]; tool: string;
    camera?: {ids:string; position:number[]; target:number[]};
};

function open() {
    return new Promise<IDBDatabase>((resolve,reject)=>{
        const request = indexedDB.open("kolmo-workstation",1);
        request.onupgradeneeded = () => request.result.createObjectStore("state");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
async function run<T>(mode:IDBTransactionMode, action:(store:IDBObjectStore)=>IDBRequest<T>) {
    const db = await open();
    try {
        return await new Promise<T>((resolve,reject)=>{
            const transaction = db.transaction("state",mode);
            const request = action(transaction.objectStore("state"));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
    } finally { db.close(); }
}
export const readSession = () => run<Session|undefined>("readonly",s=>s.get("session"));
/** Tabs share one session. Revisions and candidates only accumulate, so a stale tab cannot erase them. */
export function mergeSession(saved:Session|undefined, mine:Session):Session {
    if (!saved) return mine;
    const old = new Map(saved.items.map(i=>[i.id,i]));
    const items = mine.items.map(item=>{
        const before = old.get(item.id);
        old.delete(item.id);
        if (!before) return item;
        const known = new Set(before.log.map(s=>s.id));
        return {...item,log:[...before.log,...item.log.filter(s=>!known.has(s.id))]};
    });
    return {...mine,items:[...items,...old.values()]};
}
export async function writeSession(session:Session) {
    const db = await open();
    try {
        await new Promise<void>((resolve,reject)=>{
            // One transaction, so another tab cannot write between the read and the put.
            const transaction = db.transaction("state","readwrite"), store = transaction.objectStore("state");
            const saved = store.get("session");
            saved.onsuccess = () => store.put(mergeSession(saved.result,session),"session");
            transaction.oncomplete = () => resolve();
            transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
    } finally { db.close(); }
}
