import { requireAdminAuth } from "./storageAccess.ts";
import { gateTarget } from "./assetAdmission.ts";
import { ProjectFiles } from "./projectFiles.ts";
import { DurableObject } from "cloudflare:workers";
import {
    buildWorkshop, workshopFitPoints,
    newWorkshop, parseWorkshop, WORKSTATIONS, type WorkshopDocument, type FitProjection,
} from "../src/workstation.ts";
import { disposeRigBundle, exportKhrBundleToGlb } from "../src/cars/index.ts";
import { FIT_VIEWS } from "../src/cars/fitting.ts";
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
    return {
        session: s.session,
        revision: s.revision,
        doc: s.doc,
        selection: s.selection,
        selectionView: s.selectionView,
        undo: s.past.length,
        redo: s.future.length,
    };
}
function reply(value: unknown, status = 200) {
    return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}
function stock(key: string) {
    const station = Object.values(WORKSTATIONS).find(s => s.archetypes.includes(key));
    if (!station) throw Error("Unknown archetype");
    return newWorkshop(station, key);
}
function check(doc: WorkshopDocument) {
    if (!Object.values(WORKSTATIONS).some(s => s.domain === doc.domain && s.archetypes.includes(doc.key)))
        throw Error("Unknown workstation");
    const { bundle } = buildWorkshop(doc);
    disposeRigBundle(bundle);
}
function push(history: WorkshopDocument[], doc: WorkshopDocument) {
    history.push(doc);
    if (history.length > 80) history.shift();
}
function replace(s: State, doc: WorkshopDocument) {
    check(doc);
    push(s.past, s.doc);
    s.future = [];
    if (s.doc.key !== doc.key) {
        s.selection = "";
        delete s.selectionView;
    }
    s.doc = doc;
}

type Env = { KOLMO_ADMIN_TOKEN?: string; WORKSHOP_FILES: R2Bucket; KOLMO_ASSETS?: R2Bucket };
const replacement = z.strictObject({ revision: z.number().int().nonnegative(), doc: z.unknown() });
const actionSchema = z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("history"), revision: z.number().int().nonnegative(), action: z.enum(["undo", "redo"]) }),
    z.strictObject({ op: z.literal("select"), revision: z.number().int().nonnegative(), id: z.string().min(1), view: z.enum(FIT_VIEWS).optional() }),
    z.strictObject({ op: z.literal("snapshot"), revision: z.number().int().nonnegative(), path: z.string().min(1).max(920).optional() }),
    z.strictObject({ op: z.literal("openAsset"), revision: z.number().int().nonnegative(), id: z.string().uuid() }),
    z.strictObject({
        op: z.literal("admit"),
        id: z.string().uuid(),
        target: gateTarget.optional(),
    }),
]);

/** Each object owns a single project's revision and history. Only the Worker can address it. */
export class WorkshopProject extends DurableObject<Env> {
    async fetch(request: Request) {
        const url = new URL(request.url);
        const path = url.pathname;
        const storage = this.ctx.storage;
        try {
            if (path === "/api/workshop/assets" || path.startsWith("/api/workshop/assets/")) {
                const s = await storage.get<State>("project");
                if (!s) return reply({ error: "Project not found" }, 404);
                if (!this.env.WORKSHOP_FILES) return reply({ error: "Private storage unavailable" }, 503);
                const files = new ProjectFiles(storage.sql, this.env.WORKSHOP_FILES, s.session);
                if (path === "/api/workshop/assets" && request.method === "GET") {
                    const rawCursor = url.searchParams.get("cursor");
                    const cursor = rawCursor ? z.coerce.number().int().positive().parse(rawCursor) : undefined;
                    return reply(files.list(cursor));
                }
                if (path === "/api/workshop/assets" && request.method === "PUT") {
                    const denied = await requireAdminAuth(request, this.env, "x-kolmo-storage");
                    if (denied) return denied;
                    const name = url.searchParams.get("path") ?? "";
                    const raw = request.headers.get("x-kolmo-target");
                    const target = raw ? gateTarget.parse(JSON.parse(raw)) : undefined;
                    return reply(await files.upload(name, await request.arrayBuffer(), null, target), 201);
                }
                const match = path.match(/^\/api\/workshop\/assets\/([a-f0-9-]{36})(\/baked)?$/);
                if (!match || request.method !== "GET") return reply({ error: "Unknown asset route" }, 404);
                return await files.download(match[1], Boolean(match[2])) ?? reply({ error: "Revision unavailable" }, 404);
            }
            if (request.method === "GET") {
                const s = await storage.get<State>("project");
                if (!s) return reply({ error: "Project not found" }, 404);
                if (path === "/api/workshop") {
                    if (request.headers.get("if-none-match") === '"' + s.revision + '"') return new Response(null, { status: 304 });
                    return reply(summary(s));
                }
                const key = path.match(/^\/api\/workshop\/(?:files)\/([a-f0-9]{64}\.glb)$/)?.[1];
                if (!key) return reply({ error: "Unknown file" }, 404);
                const obj = await this.env.WORKSHOP_FILES.get(s.session + "/" + key);
                if (!obj) return reply({ error: "Missing GLB" }, 404);
                return new Response(obj.body, { headers: { "content-type": "model/gltf-binary", "cache-control": "private,no-store" } });
            }
            if (request.method !== "POST" && request.method !== "PUT") return reply({ error: "Unsupported method" }, 405);
            const body = await request.json() as Record<string, unknown>;
            const s = await storage.get<State>("project");
            if (path === "/api/workshop/new") {
                if (s) return reply({ error: "Already created" }, 409);
                const doc = body.doc ? parseWorkshop(body.doc) : stock(z.string().parse(body.key));
                check(doc);
                const initial: State = { doc, session: crypto.randomUUID(), revision: 0, selection: "", past: [], future: [] };
                await storage.put("project", initial);
                return reply(summary(initial), 201);
            }
            if (!s) return reply({ error: "Project not found" }, 404);
            const conflict = () => reply({ error: "Revision conflict. Refresh before retrying.", revision: s.revision }, 409);
            if (request.method === "PUT") {
                const parsed = replacement.parse(body);
                if (parsed.revision !== s.revision) return conflict();
                replace(s, parseWorkshop(parsed.doc));
            } else {
                const action = actionSchema.parse(body);
                if ("revision" in action && action.revision !== s.revision) return conflict();
                switch (action.op) {
                    case "admit":
                    case "openAsset":
                    case "snapshot": {
                        if (!this.env.WORKSHOP_FILES) return reply({ error: "Private storage unavailable" }, 503);
                        if (action.op !== "openAsset") {
                            const denied = await requireAdminAuth(request, this.env, "x-kolmo-storage");
                            if (denied) return denied;
                        }
                        const files = new ProjectFiles(storage.sql, this.env.WORKSHOP_FILES, s.session);
                        if (action.op === "admit")
                            return reply(await files.admit(action.id, action.target));
                        if (action.op === "snapshot") {
                            const name = action.path ?? s.doc.key + ".glb";
                            if (!/\.glb$/i.test(name)) throw Error("Snapshots require a .glb path");
                            const { bundle } = buildWorkshop(s.doc);
                            try {
                                return reply(await files.upload(name, await exportKhrBundleToGlb(bundle), s.revision), 201);
                            } finally { disposeRigBundle(bundle); }
                        }
                        const doc = await files.recipe(action.id);
                        // The R2 read yields to other clients. Never overwrite a newer edit.
                        const current = await storage.get<State>("project");
                        if (current?.revision !== s.revision) return reply({ error: "Project changed while opening the file" }, 409);
                        replace(s, doc);
                        break;
                    }
                    case "history": {
                        const redo = action.action === "redo";
                        const next = (redo ? s.future : s.past).pop();
                        if (!next) throw Error("No history in that direction");
                        check(next);
                        push(redo ? s.past : s.future, s.doc);
                        s.doc = next;
                        s.selection = "";
                        delete s.selectionView;
                        break;
                    }
                    case "select": {
                        const model = buildWorkshop(s.doc);
                        const { bundle, schema } = model;
                        try {
                            const parts = bundle.bodies.map(b => b.nodeName);
                            const sockets = Object.keys(bundle.socketPoses);
                            const wheels = bundle.wheels.map(w => w.nodeName);
                            if (action.view) {
                                if (!workshopFitPoints(model, action.view).some(p => p.id === action.id))
                                    throw Error("Unknown fit handle");
                                s.selectionView = action.view;
                            } else if (schema.parameters.some(p => p.id === action.id)) {
                                s.selectionView = "3D";
                            } else {
                                if (!parts.includes(action.id) && !sockets.includes(action.id) && !wheels.includes(action.id))
                                    throw Error("Unknown selection");
                                delete s.selectionView;
                            }
                            s.selection = action.id;
                        } finally { disposeRigBundle(bundle); }
                        break;
                    }
                }
            }
            s.revision++;
            while (new TextEncoder().encode(JSON.stringify(s)).byteLength > 120000) {
                if (s.past.length <= 1 && s.future.length <= 1) throw Error("Document too large for history");
                (s.past.length > s.future.length ? s.past : s.future).shift();
            }
            await storage.put("project", s);
            return reply(summary(s));
        } catch (error) {
            return reply({ error: String(error).slice(0, 1000) }, 422);
        }
    }
}
