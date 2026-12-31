import { parseGlbJson } from "@khr3/core/glb";
import { resolveCadParams, type CadOverrides, type KhrCadDocument } from "@khr3/cad";
import { applyCadRecipeParams } from "@khr3/cad/declarative";
import { disposeSceneResources } from "@khr3/core/bundle";
import { ARCHETYPE_CATALOG } from "./archetypes.ts";
import { compileWithSchema, parseCadData } from "./cad/schemaAgnostic.ts";
import { readKolmoBundle } from "./cad/vehicleGlb.ts";
import { buildWorkshop, parseWorkshop, workshopRecipe } from "./workstation.ts";
import { exportWorkshopGlb } from "./workshopExport.ts";

type Source = string | Record<string, unknown>;

/** Dispatch by catalog identity. Canonical documents and custom recipes keep their own schema. */
function resolveAsset(input: Source) {
    const recipe = parseCadData(input);
    if (recipe.version === 1 && typeof recipe.key === "string") return parseWorkshop(recipe);
    const entry = ARCHETYPE_CATALOG.find(e => e.key === recipe.archetype);
    if (entry?.kind === "workshop") return workshopRecipe(recipe);
    if (entry?.kind === "cad" && Object.hasOwn(recipe, "parameters")) {
        if (Object.hasOwn(recipe, "params")) throw new RangeError("Supply only one parameter map");
        const {parameters, ...rest} = recipe;
        return compileWithSchema({ recipe: {...rest, params:parameters} }).compiled;
    }
    return compileWithSchema({ recipe }).compiled;
}

/** Compile an editable asset without serializing GLB or consulting the editor. */
export function compileAssetRecipe(input: Source) {
    const doc = resolveAsset(input);
    if ("toGlb" in doc) return {
        kind: "cad" as const, document: doc.document, compiled: doc,
        bundle: readKolmoBundle(doc.toBundle()),
    };
    return {kind: "workshop" as const, document: doc, ...buildWorkshop(doc)};
}

export async function exportAssetGlb(input: Source) {
    const doc = resolveAsset(input);
    if (!("toGlb" in doc)) return exportWorkshopGlb(doc);
    try {
        return new Uint8Array(await doc.toGlb());
    } finally {
        disposeSceneResources(doc.scene);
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
    const params = source.params && applyCadRecipeParams(source.params, overrides, source.units);
    return { kind: "cad" as const, document: { ...source, params } };
}
