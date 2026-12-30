import { z } from "zod";
import { FIT_VIEWS } from "./cars/fitting.ts";

const session = z.string().min(1).describe("Project ID from kolmo_sessions");
const revision = z.number().int().nonnegative().describe("Current revision from kolmo_inspect");
const mutation = {session,revision};
const number = z.number().finite();
const position = z.tuple([number.int(),number.int(),number.int()]);

/** The browser and the MCP server advertise and validate the same commands. */
export const workshopTools = {
    kolmo_sessions: {
        description: "Read the active shared Workshop project, revision and catalog.",
        input: z.strictObject({}),
    },
    kolmo_assets: {
        description: "List private source revisions and Gate results. Continue with cursor until omitted. Download originals with GET /api/workshop/assets/{id} and the project token.",
        input: z.strictObject({session, cursor:z.number().int().positive().optional()}),
    },
    kolmo_library: {
        description: "Browse the existing shared asset Vault, by folder prefix. Returns folders, asset keys, retrieval URLs, sizes and ETags. Continue with the returned cursor until omitted. Does not download, admit, open or spawn an asset.",
        input: z.strictObject({session, prefix:z.string().max(920).optional(), cursor:z.string().min(1).max(8192).optional()}),
    },
    kolmo_open_asset: {
        description: "Load a Workshop JSON or embedded GLB recipe into the shared editor with undo. This never spawns anything.",
        input: z.strictObject({...mutation, id:z.string().uuid()}),
    },
    kolmo_snapshot: {
        description: "Save the current editable Workshop revision as an unfinished private GLB, without admission.",
        input: z.strictObject({...mutation, path:z.string().min(1).max(920).optional()}),
    },
    kolmo_admit_asset: {
        description: "Run the Gate on one private source revision. Success enables play for that revision only. No publication or spawning.",
        input: z.strictObject({session, id:z.string().uuid(), target:z.strictObject({
            kind:z.enum(["character","vehicle","building","prop","junk","handheld"]),
            targetMeters:number.positive().max(2000).optional(), massKg:number.positive().optional(),
            sizeAxis:z.enum(["x","y","z","span"]).optional(),
            rotDeg:z.tuple([number,number,number]).optional(),
        }).optional()}),
    },
    kolmo_inspect: {
        description: "Read the live document, dimension and surface controls with units, fit handles by view, parts, selection and shared history. The returned revision guards edits.",
        input: z.strictObject({session}),
    },
    kolmo_edit: {
        description: "Commit one undoable change. Use dimensions with the units in inspect.controls (even for IDs ending in M), or drag one inspect.fitHandles point by signed XYZ millimeters in asset space. Joint fractions are 0 to 1. Omitted fields are preserved.",
        input: z.strictObject({
            ...mutation,
            dimensions: z.record(z.string(), number).optional(),
            drag: z.strictObject({view:z.enum(FIT_VIEWS), id:z.string().min(1), deltaMm:position}).optional(),
            joints: z.record(z.string(), z.strictObject({
                fraction:number.min(0).max(1).optional(), travel:number.positive().max(1).optional(),
                damping:number.nonnegative().optional(), stiffness:number.nonnegative().optional(),
            })).optional(),
            socketsMm: z.record(z.string(), position).optional(),
            wheels: z.record(z.string(), z.strictObject({
                tireGripFactor:number.positive().optional(),travelMm:number.int().positive().optional(),
                maxBrakeTorque:number.nonnegative().optional(),
            })).optional(),
            materials: z.record(z.string(), z.strictObject({
                density:number.positive().optional(),friction:number.nonnegative().optional(),
                restitution:number.min(0).max(1).optional(),
            })).optional(),
        }),
    },
    kolmo_select: {
        description: "Highlight a fit handle in the open Workshop using its view and id from inspect.fitHandles. Omit view for a dimension, body, wheel or socket. Selection changes no geometry or undo history.",
        input: z.strictObject({...mutation,id:z.string().min(1),view:z.enum(FIT_VIEWS).optional()}),
    },
    kolmo_history: {
        description: "Undo or redo one change using the shared human and AI history.",
        input:z.strictObject({...mutation,action:z.enum(["undo","redo"])}),
    },
    kolmo_open: {
        description: "Start a stock recipe from the catalog in this project. Undo restores the previous document.",
        input:z.strictObject({...mutation,key:z.string().min(1)}),
    },
    kolmo_measure: {
        description: "Measure the live assembly bounds in millimeters, body mass and collider counts.",
        input:z.strictObject({session}),
    },
    kolmo_export: {
        description: "Save a gated physics GLB of this revision or an automotive component. Fetch the returned path with the same project bearer token.",
        input:z.strictObject({...mutation,component:z.string().min(1).optional()}),
    },
};

export type WorkshopCommand = {
    [K in keyof typeof workshopTools]: {tool:K; args:z.infer<typeof workshopTools[K]["input"]>}
}[keyof typeof workshopTools];

export function workshopCommand(tool:string, input:unknown): WorkshopCommand {
    if (!Object.hasOwn(workshopTools,tool)) throw Error("Unknown Workshop tool");
    const {input:schema} = workshopTools[tool as keyof typeof workshopTools];
    return {tool, args:schema.parse(input)} as WorkshopCommand;
}

export const toolList = Object.entries(workshopTools).map(([name, tool]) => ({
    name,description:tool.description,inputSchema:z.toJSONSchema(tool.input,{target:"draft-7"}),
    annotations:{readOnlyHint:["kolmo_sessions","kolmo_inspect","kolmo_measure","kolmo_assets","kolmo_library"].includes(name)},
}));
