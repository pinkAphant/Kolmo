import { parseGlbJson, patchGlbJsonChunk } from "@khr3/core/glb";
import { convertCadValue, type CadParamUnit, compileCadDocument, resolveCadParams, type CadOverrides, type KhrCadDocument } from "@khr3/cad";
import { applyCadRecipeParams } from "@khr3/cad/declarative";
import { disposeSceneResources } from "@khr3/core/bundle";
import { ARCHETYPE_CATALOG } from "./archetypes.ts";
import { lowerWithSchema, parseCadData, isPlainObject } from "./cad/schemaAgnostic.ts";
import { readKolmoBundle } from "./cad/vehicleGlb.ts";
import { buildWorkshop, parseWorkshop, workshopRecipe } from "./workstation.ts";
import { exportWorkshopGlb } from "./workshopExport.ts";

type Source = string | Record<string, unknown> | KhrCadDocument;
export type AssetRevision = ReturnType<typeof resolveAssetRecipe>;

export function isAssetSchema(recipe: Record<string, unknown>) {
    return isPlainObject(recipe.archetypes) || isPlainObject(recipe.templates);
}

/** Resolve the editable source first. An editor must not have to compile a second scene. */
export function resolveAssetRecipe(input: Source, schema?: string, archetype?: string) {
    const recipe = parseCadData(input as string | Record<string, unknown>);
    if (typeof recipe.key === "string" && "version" in recipe)
        return { kind: "workshop" as const, document: parseWorkshop(recipe) };
    if (isAssetSchema(recipe)) {
        const text = typeof input === "string" ? input : JSON.stringify(recipe);
        return { kind: "cad" as const, ...lowerWithSchema({ schema: text }), schemaText: text };
    }
    // A complete drawing owns its units, graph and metadata regardless of the active adapter.
    if ("bodies" in recipe || "kolmo" in recipe) {
        const lowered = lowerWithSchema({ recipe });
        if (!lowered.document.bodies.length) throw Error("CAD document has no bodies");
        return { kind: "cad" as const, ...lowered };
    }
    if (!schema?.trim()) {
        const entry = ARCHETYPE_CATALOG.find(e => e.key === recipe.archetype);
        if (entry?.kind === "workshop")
            return { kind: "workshop" as const, document: workshopRecipe(recipe) };
        if (!archetype && ![recipe.archetype, recipe.template].some(v => typeof v === "string" && v.trim()))
            throw Error("Expected an asset recipe, schema or CAD document");
    }
    return { kind: "cad" as const, ...lowerWithSchema({ schema, recipe, archetype }),
        ...(schema?.trim() && {schemaText: schema, recipeText: typeof input === "string" ? input : JSON.stringify(recipe)}) };
}

/** Compile an editable asset without serializing GLB or consulting the editor. */
export function compileAssetRecipe(input: Source, schema?: string) {
    const source = resolveAssetRecipe(input, schema);
    if (source.kind === "workshop") return { ...source, ...buildWorkshop(source.document) };
    const compiled = compileCadDocument(source.document);
    try {
        return { ...source, compiled, bundle: readKolmoBundle(compiled.toBundle()) };
    } catch (error) {
        disposeSceneResources(compiled.scene);
        throw error;
    }
}

export async function exportAssetGlb(input: Source, schema?: string) {
    const source = resolveAssetRecipe(input, schema);
    if (source.kind === "workshop") return exportWorkshopGlb(source.document);
    const compiled = compileCadDocument(source.document);
    try {
        const bytes = await compiled.toGlb();
        // KHR3 intentionally strips display preferences from physical interchange.
        const units = Object.fromEntries((source.document.params ?? []).filter(p => p.displayUnit).map(p => [p.id, p.displayUnit]));
        if (!Object.keys(units).length) return new Uint8Array(bytes);
        return new Uint8Array(patchGlbJsonChunk(bytes, json => {
            const scene = json.scenes![json.scene ?? 0];
            scene.extras = { ...scene.extras, kolmoDisplayUnits: units };
        }));
    } finally {
        disposeSceneResources(compiled.scene);
    }
}

/** Read authoring data without decoding geometry or fabricating a recipe for an external mesh. */
export function readAssetSource(bytes: ArrayBuffer) {
    const json = parseGlbJson(bytes);
    const extras = json.scenes?.[json.scene ?? 0]?.extras;
    if (extras?.kolmoWorkshop) {
        return { kind: "workshop" as const, document: parseWorkshop(extras.kolmoWorkshop) };
    }
    const cad = extras?.khrCad as {
        document?: KhrCadDocument;
        values?: Record<string, number>;
        overrides?: CadOverrides;
    } | undefined;
    if (!cad?.document) return { kind: "reference" as const };
    const source = cad.document;
    if (!Array.isArray(source.bodies)) throw new TypeError("Missing CAD bodies");
    // Older snapshots include derived values. Reapplying those would freeze their expressions.
    const overrides = cad.overrides ?? (source.params?.some(p => p.expression !== undefined) ? {} : cad.values ?? {});
    resolveCadParams(source, overrides);
    const units = extras?.kolmoDisplayUnits;
    const params = source.params && applyCadRecipeParams(source.params, overrides, source.units).map(p => {
        if (!isPlainObject(units) || !Object.hasOwn(units, p.id)) return p;
        const displayUnit = units[p.id] as CadParamUnit;
        convertCadValue(1, p.unit, displayUnit);
        return { ...p, displayUnit };
    });
    return { kind: "cad" as const, schema: "khr3/cad", document: { ...source, ...(params && {params}) } };
}
