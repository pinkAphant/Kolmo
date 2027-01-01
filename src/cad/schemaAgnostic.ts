import { compileKolmoCad } from "./compile.ts";
import {
  type KhrCadBodySpec, type KhrCadDocument, type KhrCadParam, type KhrCadSocketSpec,
  type KhrCadSolid, type KhrCadSurfaceSpec, type KhrCadTriggerSpec, type KhrCadVisualStyle,
} from "@khr3/cad";
import {
  applyCadRecipeParams, checkRecipeUnits, createDeclarativeSchemaAdapter as createAdapter, isCanonicalKhrDocument,
  isPlainObject, isSchemaAdapter, lowerDeclarative, normalizeMaterialSpec, parseCadData, parseDeclarativeSchema,
  RESERVED_RECIPE_KEYS, type ArchetypeEntry, type CadRecipeLibrary, type CadSchemaAdapter, type CompileWithSchemaOptions,
  type DeclarativeBodySpec, type CompiledSchemaResult, type DeclarativeCadSchema, type DeclarativeMaterialSpec, type LowerWithSchemaOptions,
  type LoweredSchemaResult,
} from "@khr3/cad/declarative";
export * from "@khr3/cad/declarative";
import { STARTER_CAR_DOCUMENT } from "./carDocument.ts";
import { CAR_YAML_RECIPE } from "./carRecipe.ts";
import { PROP_DOCUMENTS } from "./propDocuments.ts";
import { furnitureDocument } from "../buildings/furnitureDocument.ts";
import { CONSTRUCTION_STOCK } from "../buildings/glbCatalog.ts";
import { MELEE_DOCUMENTS } from "../blades/bladeDocument.ts";
import { C12_DOCUMENTS } from "../buildings/c12Document.ts";
import { houseDocument } from "../buildings/houseDocument.ts";
import { SCREEN_DOCUMENTS } from "../screens/screenDocument.ts";
import { WEAPON_DOCUMENTS } from "../firearms/weaponDocument.ts";
import { VESSEL_DOCUMENTS } from "../watercraft/vesselDocument.ts";
import { VESSEL_CATALOG } from "../watercraft/vessels/registry.ts";
import { AIRCRAFT_DOCUMENTS, AIRCRAFT_IDS } from "../aircraft/aircraftDocument.ts";
import { SPACECRAFT_DOCUMENT } from "../aircraft/spacecraftDocument.ts";
import { ARCHETYPE_SPECS as AIRCRAFT_SPECS } from "../aircraft/vehicleSpecs.ts";
import { CAR_DOCUMENTS, CAR_IDS } from "../cars/carDocument.ts";
import { ARCHETYPE_SPECS as CAR_SPECS } from "../cars/garage/vehicleSpecs.ts";
import { HOUSE_PRESET_RECIPES } from "../buildings/houseRecipes.ts";
export { CAR_YAML_RECIPE, parseCadData as parseKolmoRecipe };
import polyglotPresetsRaw from "./polyglotPresets.json";
import c12PresetsRaw from "./c12Presets.json";

export interface StarterSchemaKit {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly schema: string;
  readonly recipe: string;
}

const BUILTIN_MATERIALS: Readonly<Record<string, KhrCadVisualStyle>> = {
  steel: { color: "#434b56", roughness: 0.42, metalness: 0.82 },
  chrome: { color: "#dce3ec", roughness: 0.18, metalness: 0.94 },
  brass: { color: "#d8a93e", roughness: 0.28, metalness: 0.88 },
  rubber: { color: "#1b1e23", roughness: 0.88, metalness: 0.04 },
  glass: { color: "#24384d", roughness: 0.14, metalness: 0.1, opacity: 0.78 },
  bark: { color: "#6b4226", roughness: 0.88, metalness: 0.02 },
  pine: { color: "#2d6e3e", roughness: 0.8, metalness: 0.02 },
  pineBright: { color: "#3d884f", roughness: 0.78, metalness: 0.02 },
  rust: { color: "#7d4329", roughness: 0.84, metalness: 0.35 },
  dark: { color: "#20252c", roughness: 0.76, metalness: 0.12 },
};

const BUILTIN_ARCHETYPE_ALIASES: Readonly<Record<string, string>> = {
  car: "parametric_car",
  harlequin_car: "parametric_car",
  parametric: "parametric_car",
  fastback: "01_fastback_coupe_car",
  coupe: "01_fastback_coupe_car",
  fastback_coupe: "01_fastback_coupe_car",
  launcher: "02_pewpew_recoil_launcher",
  pewpew: "02_pewpew_recoil_launcher",
  boat: "03_marina_cabin_cruiser_boat",
  cruiser: "03_marina_cabin_cruiser_boat",
  heli: "04_scout_heli_rotorcraft",
  helicopter: "04_scout_heli_rotorcraft",
  rotorcraft: "04_scout_heli_rotorcraft",
  dumpster: "05_roadside_junk_dumpster_prop",
  junk: "05_roadside_junk_dumpster_prop",
  pine: "06_phyllotaxis_tapered_pine_tree",
  tree: "06_phyllotaxis_tapered_pine_tree",
};


const library: CadRecipeLibrary = {
  materials: BUILTIN_MATERIALS,
  resolve: findDefaultArchetype,
  instantiate: applyRecipeToBuiltinArchetype,
};

export function createDeclarativeSchemaAdapter(input: string | DeclarativeCadSchema) {
  return createAdapter(input, library);
}

function recipeSchema(raw: Record<string, unknown>): DeclarativeCadSchema {
  const bodies = isPlainObject(raw.bodies)
    ? Object.entries(raw.bodies).map(([id, body]) => ({...body as DeclarativeBodySpec,id}))
    : raw.bodies;
  return parseDeclarativeSchema({units: "mm", ...raw, bodies} as unknown as DeclarativeCadSchema);
}

export function lowerKolmoRecipe(recipe: Record<string, unknown>): KhrCadDocument {
  if (!("kolmo" in recipe) && isCanonicalKhrDocument(recipe)) return recipe as unknown as KhrCadDocument;
  return lowerDeclarative(recipeSchema(recipe), {}, undefined, library).document;
}

/** Resolve a built-in archetype by exact slug, short alias (e.g. `"fastback"`), or document name. */
export function findDefaultArchetype(slugOrAlias: string): ArchetypeEntry | undefined {
  const raw = slugOrAlias.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  const mapped = BUILTIN_ARCHETYPE_ALIASES[lower];
  if (mapped) {
    return DEFAULT_CAD_ARCHETYPES.find((a) => a.slug === mapped);
  }
  const exact = DEFAULT_CAD_ARCHETYPES.find((a) => a.slug.toLowerCase() === lower);
  if (exact) return exact;
  const byDocName = DEFAULT_CAD_ARCHETYPES.find((a) => a.label.toLowerCase() === lower);
  if (byDocName) return byDocName;
  const stripped = DEFAULT_CAD_ARCHETYPES.find(
    (a) => a.slug.replace(/^\d+_/, "").toLowerCase() === lower || a.slug.replace(/^c12_/, "").toLowerCase() === lower,
  );
  if (stripped) return stripped;
  return DEFAULT_CAD_ARCHETYPES.find((a) => a.slug.toLowerCase().includes(lower));
}

const recipePresets = [
  {slug: "01_fastback_coupe_car", domain: "car", source: recipeSchema(parseCadData(CAR_YAML_RECIPE))},
];

/** Built-in default archetypes available when no custom schema/recipe is supplied. Kolmo's props are among them. */
/** A catalog entry whose document is drawn the first time it is read. */
export interface CatalogArchetype extends ArchetypeEntry {
  /** The document's name, known without drawing it. */
  readonly label: string;
}

function lazyArchetype(slug: string, domain: string, label: string, draw: () => KhrCadDocument): CatalogArchetype {
  let document: KhrCadDocument | undefined;
  return Object.defineProperty({ slug, domain, label } as CatalogArchetype, "document", {
    enumerable: true,
    get: () => document ??= draw(),
  });
}

const labelled = (entry: ArchetypeEntry): CatalogArchetype => "label" in entry ? entry as CatalogArchetype : { ...entry, label: entry.document.name };

export const DEFAULT_CAD_ARCHETYPES: readonly CatalogArchetype[] = [
  { slug: "parametric_car", domain: "car", document: STARTER_CAR_DOCUMENT },
  ...recipePresets.map(({slug, domain, source}) => ({
    slug, domain, source, document: lowerDeclarative(source, {}, undefined, library).document,
  })),
  ...(polyglotPresetsRaw as unknown as { slug: string; domain: string; document: KhrCadDocument }[]).map((p) => ({
    slug: p.slug,
    domain: p.domain,
    document: p.document,
  })),
  ...(c12PresetsRaw as unknown as { slug: string; domain: string; document: KhrCadDocument }[]).map((p) => ({
    slug: `c12_${p.slug}`,
    domain: p.domain,
    document: p.document,
  })),
  ...Object.entries(PROP_DOCUMENTS).map(([id, document]) => ({ slug: "props/" + id, domain: "props", document })),
  ...[...CONSTRUCTION_STOCK.values()].filter(item => !item.skinPieceKind)
    .map(item => ({ slug: "furniture/" + item.slug, domain: "furniture", document: furnitureDocument(item) })),
  ...HOUSE_PRESET_RECIPES.map(p => ({ slug: "buildings/" + p.id, domain: "buildings", document: houseDocument({
    name: p.name, pieces: p.build(), skinTheme: p.recommendedSkin, interiorStyle: p.recommendedInterior }) })),
  ...Object.entries(WEAPON_DOCUMENTS).map(([id, document]) => ({ slug: "firearms/" + id, domain: "firearms", document })),
  ...Object.entries(SCREEN_DOCUMENTS).map(([id, document]) => ({ slug: "screens/" + id, domain: "screens", document })),
  ...VESSEL_CATALOG.map(({ id, label }) => lazyArchetype("watercraft/" + id, "watercraft", label, () => VESSEL_DOCUMENTS[id]!)),
  ...AIRCRAFT_IDS.map(id => lazyArchetype("aircraft/" + id, "aircraft", AIRCRAFT_SPECS[id].label, () => AIRCRAFT_DOCUMENTS[id]!)),
  lazyArchetype("space/spacecraft", "space", "Kolmo Spacecraft", () => SPACECRAFT_DOCUMENT.document),
  ...CAR_IDS.map(id => lazyArchetype("chassis/" + id, "chassis", CAR_SPECS[id].label, () => CAR_DOCUMENTS[id]!)),
  ...Object.entries(C12_DOCUMENTS).map(([slug, document]) => ({ slug: "c12/" + slug, domain: "c12", document })),
  ...Object.entries(MELEE_DOCUMENTS).map(([id, document]) => ({ slug: "blades/" + id, domain: "blades", document })),
].map(labelled);

const SKIP_RECOLOR_SOLID_RE = /(wheel|tire|rim|bumper|glass|window|lamp|axle|exhaust|grille|floor|tub|rubber|blade|rotor)/i;

function requireDefaultArchetype(slug: string) {
  const entry = findDefaultArchetype(slug);
  if (!entry) throw new RangeError("Unknown built-in CAD archetype " + slug);
  return entry;
}

function applyRecipeToBuiltinArchetype(slug: string, recipe: Record<string, unknown>): KhrCadDocument {
  const entry = requireDefaultArchetype(slug);

  // Accept the catalog input spelling on aliases too. Custom schemas own their keys.
  if (Object.hasOwn(recipe, "parameters")) {
    if (Object.hasOwn(recipe, "params")) throw new RangeError("Supply only one parameter map");
    const {parameters, ...rest} = recipe;
    recipe = {...rest, params: parameters};
  }
  if (recipe.params !== undefined) {
    if (!isPlainObject(recipe.params)) throw new TypeError("Expected a parameter map");
    const known = new Set(entry.document.params?.map(p => p.id));
    for (const id of Object.keys(recipe.params)) {
      if (!known.has(id)) throw new RangeError("Unknown parameter " + id);
    }
  }
  if (entry.source) return lowerDeclarative(entry.source, recipe, undefined, library).document;

  checkRecipeUnits(recipe, entry.document.units);
  const doc = structuredClone(entry.document) as {
    name: string;
    params?: KhrCadParam[];
    surfaces?: Record<string, KhrCadSurfaceSpec>;
    bodies: KhrCadBodySpec[];
    sockets?: KhrCadSocketSpec[];
    triggers?: KhrCadTriggerSpec[];
    extras?: Record<string, unknown>;
  };

  if (typeof recipe.name === "string" && recipe.name.trim()) {
    doc.name = recipe.name.trim();
  }
  if (isPlainObject(recipe.extras)) {
    doc.extras = { ...(doc.extras ?? {}), ...(recipe.extras as Record<string, unknown>) };
  }


  const params = isPlainObject(recipe.params) ? { ...recipe.params } : {};
  for (const {id} of doc.params ?? []) {
    if (!RESERVED_RECIPE_KEYS.has(id) && Object.hasOwn(recipe, id)) params[id] = recipe[id];
  }
  if (doc.params) doc.params = applyCadRecipeParams(doc.params, params, entry.document.units);
  // Material / paint color overrides on pre-lowered documents.
  const matOverrides: Record<string, KhrCadVisualStyle> = {};
  for (const bag of [recipe.materials, recipe.palette, recipe.mats]) {
    if (isPlainObject(bag)) {
      for (const [k, v] of Object.entries(bag)) {
        matOverrides[k] = normalizeMaterialSpec(v as DeclarativeMaterialSpec);
      }
    }
  }
  const paintVal = recipe.paint ?? recipe.color ?? matOverrides.paint ?? matOverrides.color;
  const paintStyle =
    paintVal !== undefined ? normalizeMaterialSpec(paintVal as DeclarativeMaterialSpec) : undefined;

  if (paintStyle || Object.keys(matOverrides).length > 0) {
    let recoloredAny = false;
    const recolorSolid = (s: KhrCadSolid, style: KhrCadVisualStyle, force: boolean): KhrCadSolid => {
      if (s.kind === "mirror") return { ...s, solid: recolorSolid(s.solid, style, force) };
      if (s.kind === "repeat") return { ...s, solid: recolorSolid(s.solid, style, force) };
      const namedStyle = s.name ? matOverrides[s.name] : undefined;
      if (namedStyle) {
        recoloredAny = true;
        return { ...s, ...namedStyle };
      }
      if (force || (s.name && !SKIP_RECOLOR_SOLID_RE.test(s.name))) {
        recoloredAny = true;
        return { ...s, ...style };
      }
      return s;
    };

    doc.bodies = doc.bodies.map((b) => {
      const bodySpecific = matOverrides[b.id];
      const nextBody: KhrCadBodySpec = bodySpecific ? { ...b, ...bodySpecific } : { ...b };
      if (paintStyle) {
        if (!SKIP_RECOLOR_SOLID_RE.test(b.id)) {
          Object.assign(nextBody, paintStyle);
          recoloredAny = true;
        }
        nextBody.solids = nextBody.solids.map((s) => recolorSolid(s, paintStyle, false));
      } else if (Object.keys(matOverrides).length > 0) {
        nextBody.solids = nextBody.solids.map((s) => recolorSolid(s, {}, false));
      }
      return nextBody;
    });

    if (paintStyle && !recoloredAny) {
      doc.bodies = doc.bodies.map((b) => ({
        ...b,
        ...paintStyle,
        solids: b.solids.map((s) => recolorSolid(s, paintStyle, true)),
      }));
    }
  }

  return doc;
}

/** Default schema adapter: accepts `kolmo/v1` YAML/JSON/object, raw `KhrCadDocument`, or default-archetype override recipes. */
export const KOLMO_V1_SCHEMA: CadSchemaAdapter<string | Record<string, unknown>> = {
  name: "kolmo/v1",
  lower(recipe) {
    const parsed = parseCadData(recipe);
    if (!("kolmo" in parsed) && isCanonicalKhrDocument(parsed)) {
      return parsed as unknown as KhrCadDocument;
    }
    if ("kolmo" in parsed || Array.isArray(parsed.bodies) || isPlainObject(parsed.bodies)) {
      return lowerKolmoRecipe(parsed);
    }
    const slug =
      (typeof parsed.archetype === "string" && parsed.archetype) ||
      (typeof parsed.template === "string" && parsed.template) ||
      "parametric_car";
    return applyRecipeToBuiltinArchetype(slug, parsed);
  },
};

// Top-Level Lower & Compile Entrypoints

/**
 * Schema-agnostic CAD lowerer: resolves a declarative schema (JSON/YAML/object) or JS adapter
 * + a recipe (JSON/YAML/object) into a canonical `KhrCadDocument` without running compilation.
 */
export function lowerWithSchema<TRecipe = string | Record<string, unknown>>(
  options: LowerWithSchemaOptions<TRecipe> = {},
): LoweredSchemaResult {
  const { schema, recipe, archetype } = options;

  // 1. Custom JS CadSchemaAdapter
  if (isSchemaAdapter(schema)) {
    if (recipe !== undefined) {
      return {
        schema: schema.name,
        ...(archetype ? { archetype } : {}),
        document: schema.lower(recipe),
      };
    }
    const found = requireDefaultArchetype(archetype ?? "parametric_car");
    return { schema: schema.name, archetype: found.slug, document: found.document };
  }

  // 2. Declarative schema (string or DeclarativeCadSchema object)
  if (schema !== undefined && !(typeof schema === "string" && !schema.trim())) {
    const parsedSchema = parseDeclarativeSchema(schema as string | DeclarativeCadSchema);
    const parsedRecipe =
      recipe !== undefined ? parseCadData(recipe as string | Record<string, unknown>) : {};
    return lowerDeclarative(parsedSchema, parsedRecipe, archetype, library);
  }

  // 3. Zero-config default mode (built-in 21 archetypes + kolmo/v1 + canonical KhrCadDocument)
  if (recipe === undefined || (typeof recipe === "string" && !recipe.trim())) {
    const found = requireDefaultArchetype(archetype ?? "parametric_car");
    return { schema: KOLMO_V1_SCHEMA.name, archetype: found.slug, document: found.document };
  }

  const parsedRecipe = parseCadData(recipe as string | Record<string, unknown>);
  if (!("kolmo" in parsedRecipe) && isCanonicalKhrDocument(parsedRecipe)) {
    return {
      schema: "khr3/cad",
      document: parsedRecipe as unknown as KhrCadDocument,
    };
  }
  if ("kolmo" in parsedRecipe || Array.isArray(parsedRecipe.bodies) || isPlainObject(parsedRecipe.bodies)) {
    return {
      schema: KOLMO_V1_SCHEMA.name,
      document: lowerKolmoRecipe(parsedRecipe),
    };
  }

  const slug =
    (typeof parsedRecipe.archetype === "string" && parsedRecipe.archetype.trim()) ||
    (typeof parsedRecipe.template === "string" && parsedRecipe.template.trim()) ||
    archetype ||
    "parametric_car";
  const resolvedEntry = findDefaultArchetype(slug);
  if (!resolvedEntry) {
    throw new RangeError(
      `Unknown built-in CAD archetype "${slug}". Try e.g. "parametric_car", "fastback", "boat", "heli", or provide a declarative schema.`,
    );
  }
  return {
    schema: KOLMO_V1_SCHEMA.name,
    archetype: resolvedEntry.slug,
    document: applyRecipeToBuiltinArchetype(resolvedEntry.slug, parsedRecipe),
  };
}

/**
 * Schema-agnostic CAD compiler: pass any declarative `schema` (JSON/YAML/object) or JS adapter
 * and `recipe` (JSON/YAML/object), or omit either to fall back to `KOLMO_V1_SCHEMA` and
 * `DEFAULT_CAD_ARCHETYPES`. Lowers cleanly to `KhrCadDocument` and compiles through `@khr3/cad`.
 */
export function compileWithSchema<TRecipe = string | Record<string, unknown>>(
  options: CompileWithSchemaOptions<TRecipe> = {},
): CompiledSchemaResult {
  const lowered = lowerWithSchema(options);
  const compiled = compileKolmoCad(lowered.document, options.overrides);
  return { ...lowered, compiled };
}

// Built-in Starter Declarative Schemas & Recipes (for `/cad` & Docs)

export const ROVER_KIT_SCHEMA_YAML = `
name: rover-kit/v1
units: mm
defaultArchetype: scout
aliases:
  wheel: wheelR
  color: paint
palette:
  paint: ["#0ea5e9", 0.30, 0.28]
  accent: ["#f59e0b", 0.42, 0.20]
  chassis: ["#1e293b", 0.72, 0.25]
  rubber: ["#16191f", 0.88, 0.05]
  rim: ["#cbd5e1", 0.22, 0.90]
params:
  wheelR:
    label: Wheel radius
    default: 260
    min: 180
    max: 420
    step: 10
    handle:
      position: ["track * 0.5", "wheelR * 2", "wheelbase * 0.5"]
      tangent: [0, 2, 0]
  track:
    label: Track width
    default: 1220
    min: 920
    max: 1680
    step: 20
    handle:
      position: ["track * 0.5", "$wheelR", 0]
      tangent: [0.5, 0, 0]
  wheelbase:
    label: Wheelbase
    default: 1560
    min: 1120
    max: 2300
    step: 20
    handle:
      position: [0, "wheelR + 360", "wheelbase * 0.5"]
      tangent: [0, 0, 0.5]
archetypes:
  scout:
    bodies:
      - id: Chassis
        motion: dynamic
        density: 240
        friction: 0.78
        sockets:
          Mount_Roof: [0, "wheelR + 540", 0]
        solids:
          - { name: Deck, box: ["track - 260", 210, "wheelbase + 420"], y0: "$wheelR", mat: chassis }
          - { name: Canopy, box: ["track - 340", 280, "wheelbase * 0.44"], y0: "wheelR + 210", at: [0, 0, "wheelbase * 0.14"], mat: paint }
          - { name: BumperF, box: ["track - 180", 120, 110], at: [0, "wheelR + 100", "wheelbase * 0.5 + 250"], mat: accent }
          - { name: TireF, cyl: ["$wheelR", 200], at: ["track * 0.5", "$wheelR", "wheelbase * 0.5"], rz: 90, mat: rubber, mirror: x }
          - { name: TireR, cyl: ["$wheelR", 200], at: ["track * 0.5", "$wheelR", "-wheelbase * 0.5"], rz: 90, mat: rubber, mirror: x }
          - { name: HubF, annulus: ["wheelR * 1.15", "wheelR * 0.42", 212, 12], at: ["track * 0.5", "$wheelR", "wheelbase * 0.5"], ry: 90, mat: rim, mirror: x }
          - { name: HubR, annulus: ["wheelR * 1.15", "wheelR * 0.42", 212, 12], at: ["track * 0.5", "$wheelR", "-wheelbase * 0.5"], ry: 90, mat: rim, mirror: x }
      - id: CargoHatch
        mass: 14
        solids:
          - { name: HatchLid, box: ["track - 420", 48, 520], at: [0, "wheelR + 514", "wheelbase * 0.14"], mat: accent }
        joint:
          parent: Chassis
          kind: revolute
          seam: [CargoHatch, HatchLid, ["-z", "-y"], "+y"]
          rangeDeg: [0, 78]
          latchNm: 16
          damping: 2.2
          breakaway: { forceN: 2600, torqueNm: 700 }
  hauler:
    extends: scout
    params:
      wheelbase: [2020, 1400, 2600, 20]
    bodies:
      - id: CargoBed
        mass: 22
        solids:
          - { name: BedTub, tub: ["track - 260", 320, 760, 44], y0: "wheelR + 210", at: [0, 0, "-wheelbase * 0.38"], mat: accent }
        joint:
          parent: Chassis
          kind: fixed
`.trim();

export const ROVER_KIT_RECIPE_YAML = `
archetype: scout
wheel: 320
color: "#ff2d95"
`.trim();

export const TURRET_RIG_SCHEMA_YAML = `
name: turret-rig/v1
units: in
defaultArchetype: beacon
palette:
  base: ["#1f2937", 0.65, 0.35]
  shell: ["#38bdf8", 0.28, 0.45]
  brass: ["#d8a93e", 0.26, 0.88]
params:
  mastH:
    label: Mast height
    default: 26
    min: 14
    max: 48
    step: 1
    handle:
      position: [0, "mastH + 10", 0]
      tangent: [0, 1, 0]
  barrelL:
    label: Boom length
    default: 24
    min: 12
    max: 44
    step: 1
    handle:
      position: [0, "mastH + 10", "barrelL"]
      tangent: [0, 0, 1]
  fins: [6, 3, 12, 1, count]
archetypes:
  beacon:
    bodies:
      - id: Pedestal
        motion: fixed
        solids:
          - { name: Plinth, cyl: [14, 12, 6], y0: 0, mat: base }
          - { name: Mast, cyl: [4.5, "$mastH"], y0: 6, mat: base }
          - { name: RingGear, gear: [18, 0.85, 2.5, 4.5], at: [0, "mastH + 6", 0], rx: 90, mat: brass }
      - id: Head
        mass: 16
        solids:
          - { name: Core, box: [14, 10, 16], at: [0, "mastH + 12", 0], mat: shell }
          - { name: Boom, cyl: [2.2, "$barrelL"], at: [0, "mastH + 12", "barrelL * 0.5 + 6"], rx: 90, mat: brass }
          - repeat: { mode: radial, count: "$fins", radius: 9.5, axis: y, at: [0, "mastH + 12", 0] }
            solid: { name: Fin, box: [1.5, 7, 3.5], mat: brass }
        joint:
          parent: Pedestal
          kind: revolute
          pivot: [0, "mastH + 6", 0]
          axis: [0, 1, 0]
          rangeDeg: [-135, 135]
          damping: 1.5
`.trim();

export const TURRET_RIG_RECIPE_YAML = `
archetype: beacon
mastH: 30
barrelL: 28
shell: "#a855f7"
`.trim();

export const FASTBACK_OVERRIDE_RECIPE_YAML = `
archetype: fastback
wheelR: 360
trackHalf: 820
paint: "#ff2d95"
`.trim();

export const STARTER_DECLARATIVE_SCHEMAS: readonly StarterSchemaKit[] = [
  {
    id: "builtin_fastback",
    label: "Default Archetype Override (zero-config)",
    description: "Empty schema -> falls back to all 21 built-in archetypes; 4-line recipe tweaks fastback wheels & paint.",
    schema: "",
    recipe: FASTBACK_OVERRIDE_RECIPE_YAML,
  },
  {
    id: "rover_kit",
    label: "Custom: Rover Kit (mm + handles + hinge)",
    description: "Pure YAML declarative schema with units: mm, palette, aliases, 3D handles, extends, and hinged breakaway hatch.",
    schema: ROVER_KIT_SCHEMA_YAML,
    recipe: ROVER_KIT_RECIPE_YAML,
  },
  {
    id: "turret_rig",
    label: "Custom: Turret Rig (in + gear + radial)",
    description: "Imperial units (in) declarative schema with gear profile, radial repeat, 3D handles, and revolute turret head.",
    schema: TURRET_RIG_SCHEMA_YAML,
    recipe: TURRET_RIG_RECIPE_YAML,
  },
];
