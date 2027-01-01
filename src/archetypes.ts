import { compileKolmoCad } from "./cad/compile.ts";
import { inputSchema, migrateMeasurements, resolveMeasurements } from "./workshopParameters.ts";
import { type CadOverrides } from "@khr3/cad";
import { readKolmoBundle } from "./cad/vehicleGlb.ts";
import { personStock } from "./people/bodyArchetypes.ts";
import { DEFAULT_LOADOUT as aircraftDefaults } from "./aircraft/vehicleSpecs.ts";
import { DEFAULT_CAD_ARCHETYPES } from "./cad/schemaAgnostic.ts";
import { aircraftChoices, carChoices, personChoices, choiceSchema, type WorkshopChoices } from "./workshopChoices.ts";
import type { CarRecipe } from "./cars/index.ts";
import type { IndexedHull } from "./cars/garage/indexedHull.ts";
import { carInputs, drawingAxes, drawingInputs } from "./workshopDimensions.ts";
import { implicitCollider } from "@khr3/cad";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { compileKolmogorovRecipeBundle as car, compileKolmogorovSpacecraftBundle } from "./cars/index.ts";
import { ARCHETYPE_SPECS, compileAircraftBundle } from "./aircraft/index.ts";
import { BODY_ARCHETYPE_IDS, compilePersonBundle } from "./people/index.ts";
import { ARCHETYPE_SPECS as chassis } from "./cars/garage/vehicleSpecs.ts";

const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[];
interface Construction {
    bundle: KolmoAssetBundle;
    recipe?: CarRecipe;
    indexedHull?: IndexedHull;
}

function defineFamily<T extends string>(
    group: string,
    ids: readonly T[],
    construct: (id: T, params: Record<string, number>, choices?: WorkshopChoices) => Construction,
) {
    return ids.map(id => {
        const key = group + "/" + id;
        const drawing = {group,id,key};
        function compile(parameters: CadOverrides = {}, choices?: WorkshopChoices) {
            const inputs = migrateMeasurements(drawing, parameters);
            if (group === "chassis" && inputs.wheelbaseScale !== undefined) {
                if (inputs.bodyScaleZ !== undefined) throw new RangeError("Duplicate body length factor");
                inputs.bodyScaleZ = inputs.wheelbaseScale;
                delete inputs.wheelbaseScale;
            }
            const values = resolveMeasurements(drawing, inputs);
            inputSchema(drawing).parse(values);
            return assemble(values, choices);
        }
        function assemble(parameters: Record<string, number>, choices?: WorkshopChoices) {
            const axes = drawingAxes(group, id);
            const result = construct(id, drawingInputs(axes, parameters), choices && choiceSchema(group).parse(choices));
            for (const body of result.bundle.bodies) body.colliders = body.colliders.map(collider => implicitCollider(collider));
            return result;
        }
        return {
            kind: "workshop" as const, key, group, id, compile, construct: assemble,
            build: (parameters?: CadOverrides, choices?: WorkshopChoices) => compile(parameters, choices).bundle,
        };
    });
}

function family<T extends string>(
    group: string,
    ids: readonly T[],
    build: (id: T, params: Record<string, number>) => KolmoAssetBundle,
) {
    return defineFamily(group, ids, (id, params) => ({ bundle: build(id, params) }));
}

/** Descriptors only. Each compilation owns a fresh scene, bodies and sockets. */
export const ARCHETYPE_CATALOG = [
    ...defineFamily("chassis", keys(chassis), (archetype, params, choices) => {
        const recipe = { ...carChoices.parse(choices ?? {}), ...carInputs(archetype, params) };
        const bundle = car(recipe);
        return { recipe, bundle, indexedHull: bundle.indexedHull };
    }),
    ...defineFamily("aircraft", keys(ARCHETYPE_SPECS), (id, p, choices) => {
        const { wheelPreset, cullInnerBackface, ...loadout } = aircraftChoices.parse(choices ?? {});
        const {spanScale = 1, lengthScale = 1, tireRadius, tireWidth, wheelSides, rimRatio, ...tuning} = p;
        const wheel = aircraftDefaults.wheelPuck;
        return { bundle: compileAircraftBundle(id, {
            ...loadout, ...tuning, wingspanScale: spanScale, fuselageScale: lengthScale,
            wheelPuck: { ...wheel, radius: tireRadius ?? wheel.radius, width: tireWidth ?? wheel.width,
                sides: wheelSides ?? wheel.sides, rimRatio: rimRatio ?? wheel.rimRatio,
                preset: wheelPreset ?? wheel.preset, cullInnerBackface: cullInnerBackface ?? wheel.cullInnerBackface },
        }) };
    }),
    ...family("space", ["spacecraft"], (_, p) =>
        compileKolmogorovSpacecraftBundle(undefined, p.spanScale, p.lengthScale),
    ),
    ...defineFamily("people", ["person", ...BODY_ARCHETYPE_IDS], (id, shape, choices) => {
        const stock = personStock(id);
        const heightM = shape.heightM ?? stock.heightM;
        const { top, bottom, topColor, bottomColor, ...style } = personChoices.parse(choices ?? {});
        const bundle = compilePersonBundle({
            ...stock, ...shape, ...style,
            linkChestLR: style.linkChestLR ?? (shape.chestRight === undefined && stock.linkChestLR),
        }, [
            ...(top ? [{ preset: top, colorHex: topColor }] : []),
            ...(bottom ? [{ preset: bottom, colorHex: bottomColor }] : []),
        ]);
        bundle.constructionPoints = { heightM: { position: [0, heightM, 0], tangent: [0, 1, 0] } };
        return { bundle };
    }),
    ...DEFAULT_CAD_ARCHETYPES.map(entry => {
        function compile(parameters: CadOverrides = {}) {
            for (const id of Object.keys(parameters)) {
                if (!entry.document.params?.some(p => p.id === id)) throw new RangeError("Unknown parameter " + id);
            }
            const compiled = compileKolmoCad(entry.document, parameters);
            const bundle = readKolmoBundle(compiled.toBundle());
            return { bundle, compiled };
        }
        // Read the document through the entry, which may draw it only when first asked.
        return Object.defineProperty({
            slug: entry.slug, domain: entry.domain, label: entry.label, ...(entry.source && { source: entry.source }),
            kind: "cad" as const, key: entry.slug, group: entry.domain, id: entry.slug,
            compile, build: (parameters?: CadOverrides) => compile(parameters).bundle,
        } as typeof entry & { kind: "cad"; key: string; group: string; id: string; compile: typeof compile; build: (parameters?: CadOverrides) => KolmoAssetBundle },
        "document", { enumerable: true, get: () => entry.document });
    }),
] as const;

const catalog = new Map(ARCHETYPE_CATALOG.map(entry => [entry.key, entry]));
if (catalog.size !== ARCHETYPE_CATALOG.length) throw new Error("Duplicate archetype key");

export const KOLMO_ARCHETYPES = ARCHETYPE_CATALOG.filter(entry => entry.kind === "workshop");

export function getArchetype(key: string) {
    const entry = catalog.get(key);
    if (!entry) throw new RangeError("Unknown Kolmo archetype: " + key);
    return entry;
}

export function getWorkshopArchetype(key: string) {
    const entry = getArchetype(key);
    if (entry.kind !== "workshop") throw new RangeError("Expected a workshop assembly: " + key);
    return entry;
}
