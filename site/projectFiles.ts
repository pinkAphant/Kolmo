import { disposeKhrBundle } from "@khr3/core/bundle";
import { compileAssetRevision, readAssetInput } from "../src/assetRecipe.ts";
import { validateAssetPath, type AssetPage, type ProjectAsset } from "../src/projectAssets.ts";
import { hasAuthoredPhysics } from "../src/gate.ts";
import { gateUpload } from "./assetAdmission.ts";

type Row = Omit<ProjectAsset, "admission"> & {seq:number; admission:string | null};
function unpack({seq, admission, ...row}: Row): ProjectAsset {
    return {...row, admission: admission ? JSON.parse(admission) : null};
}

// This index is local to the authenticated WorkshopProject. Original files and
// gated GLBs use disjoint keys in WORKSHOP_FILES, never the public asset bucket.
export class ProjectFiles {
    private sql: SqlStorage;
    private bucket: R2Bucket;
    private session: string;
    constructor(sql: SqlStorage, bucket: R2Bucket, session: string) {
        this.sql = sql;
        this.bucket = bucket;
        this.session = session;
        sql.exec(`CREATE TABLE IF NOT EXISTS project_files (
            seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, path TEXT NOT NULL,
            version INTEGER NOT NULL, size INTEGER NOT NULL, uploaded TEXT NOT NULL,
            projectRevision INTEGER, admission TEXT, issue TEXT, UNIQUE(path, version)
        )`);
        sql.exec("CREATE TABLE IF NOT EXISTS file_clock (id INTEGER PRIMARY KEY, n INTEGER)");
        sql.exec("INSERT OR IGNORE INTO file_clock VALUES (1,0)");
        for (const op of ["INSERT","UPDATE"]) {
            sql.exec(`CREATE TRIGGER IF NOT EXISTS file_${op} AFTER ${op} ON project_files
                BEGIN UPDATE file_clock SET n=n+1 WHERE id=1; END`);
        }
    }
    private lookup(id:string) {
        return this.sql.exec<Row>("SELECT * FROM project_files WHERE id = ?",id).toArray()[0];
    }
    private key(id:string, path:string) {
        return this.session+"/originals/"+id+"/"+path;
    }
    async upload(path:string, body:ArrayBuffer | Uint8Array, revision:number | null = null,
        target?:Parameters<typeof gateUpload>[1]) {
        validateAssetPath(path);
        const bytes = body instanceof Uint8Array ? body.slice().buffer : body;
        let checked;
        if (/\.(glb|vrm)$/i.test(path)) {
            checked = await gateUpload(bytes, target);
        } else if (/\.(json|ya?ml)$/i.test(path)) {
            const source = readAssetInput(bytes);
            if (source.kind === "reference" || new DataView(bytes).getUint32(0,true) === 0x46546c67)
                throw Error("Use a GLB path for binary geometry");
            const built = compileAssetRevision(source);
            disposeKhrBundle(built.bundle);
        } else throw Error("Expected a CAD recipe, GLB or VRM");
        // All decoding, geometry checks and admission must succeed before the first write.
        const id = crypto.randomUUID();
        const obj = await this.bucket.put(this.key(id,path), bytes);
        if (!obj) throw Error("Could not store original");
        const report = checked?.report;
        if (checked && checked.glb !== bytes) {
            const pinned = await this.bucket.put(this.session+"/"+checked.report.digest+".glb",checked.glb,
                {httpMetadata:{contentType:"model/gltf-binary"}});
            if (!pinned) throw Error("Could not save gated revision");
        }
        const admission = report ? JSON.stringify({...report, original:checked!.glb === bytes}) : null;
        this.sql.exec(`INSERT INTO project_files (id,path,version,size,uploaded,projectRevision,admission)
            SELECT ?, ?, coalesce(max(version),0)+1, ?, ?, ?, ? FROM project_files WHERE path=?`,
            id,path,obj.size,obj.uploaded.toISOString(),revision,admission,path);
        return unpack(this.lookup(id)!);
    }
    list(cursor?: number): AssetPage {
        const rows = this.sql.exec<Row>("SELECT * FROM project_files WHERE seq < ? ORDER BY seq DESC LIMIT 101",
            cursor ?? Number.MAX_SAFE_INTEGER).toArray();
        const more = rows.length > 100;
        if (more) rows.pop();
        return {assets: rows.map(unpack), ...(more && {cursor:rows[99].seq}),
            generation: this.sql.exec("SELECT n FROM file_clock WHERE id=1").one().n as number};
    }
    async download(id:string, playable:boolean) {
        const row = this.lookup(id);
        if (!row) return null;
        const {admission} = unpack(row);
        if (playable && !admission) return null;
        const key = playable && !admission?.original ? this.session+"/"+admission!.digest+".glb" : this.key(id,row.path);
        const obj = await this.bucket.get(key);
        if (!obj) return null;
        return new Response(obj.body,{headers:{
            "cache-control":"private, no-store",
            "content-type":playable ? "model/gltf-binary" : "application/octet-stream",
            "content-disposition":"attachment",
            "x-content-type-options":"nosniff",
        }});
    }
    private async read(row: Row) {
        const obj = await this.bucket.get(this.key(row.id,row.path));
        if (!obj) throw Error("Missing original");
        return obj.arrayBuffer();
    }
    async recipe(id:string) {
        const row = this.lookup(id);
        if (!row) throw Error("Unknown project file");
        const bytes = await this.read(row);
        const source = readAssetInput(bytes);
        if (source.kind !== "workshop") throw Error(source.kind === "cad"
            ? "Open this drawing in CAD Studio" : "Use Fit reference or admit the original through Gate");
        return source.document;
    }
    async admit(id:string, target?:Parameters<typeof gateUpload>[1]) {
        const row = this.lookup(id);
        if (!row) throw Error("Unknown project file");
        if (row.admission) return unpack(row);
        try {
            const bytes = await this.read(row);
            if (!target && !hasAuthoredPhysics(bytes))
                throw Error("Open the original in Gate and choose its asset type before admitting it");
            const {glb,report} = await gateUpload(bytes,target);
            const obj = await this.bucket.put(this.session+"/"+report.digest+".glb",glb,
                {httpMetadata:{contentType:"model/gltf-binary"}});
            if (!obj) throw Error("Could not save gated revision");
            // Concurrent checks may finish in either order. A successful pin is immutable.
            this.sql.exec("UPDATE project_files SET admission=?, issue=NULL WHERE id=? AND admission IS NULL",
                JSON.stringify(report),id);
        } catch (error) {
            this.sql.exec("UPDATE project_files SET issue=? WHERE id=? AND admission IS NULL",
                String(error).slice(0,500),id);
            if (!this.lookup(id)?.admission) throw error;
        }
        return unpack(this.lookup(id)!);
    }
}
