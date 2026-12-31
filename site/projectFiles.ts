import { parseGlbJson } from "@khr3/core/glb";
import { validateAssetPath, type AssetPage, type ProjectAsset } from "../src/projectAssets.ts";
import { parseWorkshop } from "../src/workstation.ts";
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
    async upload(path:string, body:ReadableStream | ArrayBuffer | Uint8Array | null, revision:number | null = null) {
        validateAssetPath(path);
        const id = crypto.randomUUID();
        const obj = await this.bucket.put(this.key(id,path),body ?? new ArrayBuffer(0));
        if (!obj) throw Error("Could not store original");
        // Allocate version after the asynchronous R2 write in a single SQLite statement.
        this.sql.exec(`INSERT INTO project_files (id,path,version,size,uploaded,projectRevision)
            SELECT ?, ?, coalesce(max(version),0)+1, ?, ?, ? FROM project_files WHERE path=?`,
            id,path,obj.size,obj.uploaded.toISOString(),revision,path);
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
        const key = playable ? this.session+"/"+admission!.digest+".glb" : this.key(id,row.path);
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
        if (/\.json$/i.test(row.path)) return parseWorkshop(JSON.parse(new TextDecoder().decode(bytes)));
        const gltf = parseGlbJson(bytes);
        const doc = gltf.scenes?.[gltf.scene ?? 0]?.extras?.kolmoWorkshop;
        if (!doc) throw Error("No embedded Workshop recipe. Use Fit reference or admit the original through the Gate.");
        return parseWorkshop(doc);
    }
    async admit(id:string, target?:Parameters<typeof gateUpload>[1]) {
        const row = this.lookup(id);
        if (!row) throw Error("Unknown project file");
        if (row.admission) return unpack(row);
        try {
            const {glb,report} = await gateUpload(await this.read(row),target);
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
