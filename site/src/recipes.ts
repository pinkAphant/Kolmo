import { CAR_RECIPE_PRESETS, applyCarRecipe, compileKolmogorovRecipeBundle, formatKolmogorovGene, packKolmogorovGene, parseKolmogorovGene, type CarRecipe } from "@pinkaphant/kolmo/cars";
import { ARCHETYPE_SPECS as chassis, DEFAULT_LOADOUT as stock } from "../../src/cars/garage/vehicleSpecs.ts";
import { PICKUP_PARAMS, readBlueprintParam } from "../../src/cars/garage/vehicleBlueprint.ts";
import { WHEEL_LIBRARY_PRESETS, type KolmoAssetBundle } from "@pinkaphant/kolmo/cad";
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT, compileAircraftBundle } from "@pinkaphant/kolmo/aircraft";
import { VESSEL_CATALOG, VESSEL_PART_CATALOG, createVesselRig, vesselRigToKhrBundle, applyVesselFinishMode } from "@pinkaphant/kolmo/watercraft";
import { HOUSE_PRESET_RECIPES, BUILTIN_GLB_CATALOG_TUPLES, INTERIOR_STYLE_LIST, C12_SKIN_THEME_LIST, compileBuildingBundle, synthesizeCatalogPropBundle, parseHouseRecipeJson, serializeHouseRecipe } from "@pinkaphant/kolmo/buildings";
import { DEFAULT_PERSON_RECIPE, compilePersonBundle, type GarmentPresetId } from "@pinkaphant/kolmo/people";
import { SCREEN_ARCHETYPE_IDS, compileScreenBundle } from "@pinkaphant/kolmo/screens";

export type Choice = { id: string; label: string };
export type Value = string | number | boolean;
export type Field = { key: string; label: string; group: string; initial: Value } & (
  | { type: "range"; min: number; max: number; step: number; unit: string }
  | { type: "select"; choices: readonly Choice[] }
  | { type: "color" | "checkbox" }
);
const words = (id: string) => id.replace(/\.glb$/i, "").replace(/[-_]/g, " ").replace(/\b\w/g, s => s.toUpperCase());
const choices = (ids: readonly string[]) => ids.map(id => ({ id, label: words(id) }));
const named = (items: Record<string, { label: string }>) => Object.entries(items).map(([id, { label }]) => ({ id, label }));
export const presets = {
  cars: named(CAR_RECIPE_PRESETS),
  aircraft: named(ARCHETYPE_SPECS),
  watercraft: VESSEL_CATALOG,
  buildings: HOUSE_PRESET_RECIPES.map(({ id, name }) => ({ id, label: name })),
  props: choices(BUILTIN_GLB_CATALOG_TUPLES.map(t => t[0])),
  people: [{ id: "person", label: "Rigged character" }],
  screens: choices(SCREEN_ARCHETYPE_IDS),
} satisfies Record<string, readonly Choice[]>;
export type Station = keyof typeof presets;
export type Draft = {
  station: Station;
  preset: string;
  values: Record<string, Value>;
  gene?: number;
  house?: ReturnType<typeof serializeHouseRecipe>;
};
export function start(station: Station, preset = presets[station][0].id): Draft {
  if (!presets[station].some(p => p.id === preset)) throw new Error("Unknown preset for " + station);
  return { station, preset, values: {} };
}
const range = (key: string, label: string, initial: number, min: number, max: number, step = 0.01, unit = "", group = "Shape"): Field =>
  ({ type: "range", key, label, initial, min, max, step, unit, group });
const pick = (key: string, label: string, initial: string, choices: readonly Choice[], group = "Finish"): Field =>
  ({ type: "select", key, label, initial, choices, group });
const color = (key: string, label: string, initial: string, group = "Finish"): Field => ({ type: "color", key, label, initial, group });
const toggle = (key: string, label: string, initial: boolean, group = "Options"): Field => ({ type: "checkbox", key, label, initial, group });
const skin = (id: string) => pick("skinTheme", "Materials", id, C12_SKIN_THEME_LIST);

function carRecipe(d: Draft): CarRecipe {
  const base = d.gene === undefined ? CAR_RECIPE_PRESETS[d.preset].recipe : { gene: d.gene };
  return { ...base, ...d.values };
}
export function geneCode(d: Draft) {
  return formatKolmogorovGene(packKolmogorovGene(applyCarRecipe(stock, carRecipe(d))));
}
export function fromGene(text: string): Draft {
  const gene = parseKolmogorovGene(text);
  if (gene === null) throw new Error("Enter a valid vehicle gene.");
  return { ...start("cars"), gene };
}
export function fields(d: Draft): Field[] {
  switch (d.station) {
    case "cars": {
      const car = applyCarRecipe(stock, carRecipe(d));
      const spec = chassis[car.archetype];
      const wheelKeys: Record<string,string> = { "wheelPuck.radius": "tireRadius", "wheelPuck.width": "tireWidth", "wheelPuck.sides": "wheelSides" };
      return [
        pick("finish", "Finish", car.finish, choices(["factory-gloss","matte-primer","kolmo-flat","cad-harlequin"])),
        color("bodyColorHex", "Paint", car.bodyColorHex ?? "#c63a2b"),
        pick("drivetrain", "Drive", car.drivetrain, choices(["rwd","fwd","awd"]), "Chassis"),
        pick("wheelPreset", "Rims", car.wheelPuck.preset ?? "steelie", WHEEL_LIBRARY_PRESETS, "Wheels"),
        ...PICKUP_PARAMS.map(p => range(wheelKeys[p.key] ?? p.key, p.label, readBlueprintParam(car, spec, p), p.min, p.max, p.step, p.unit, words(p.group))),
        toggle("fenderFlares","Fender flares",car.fenderFlares), toggle("moonroof","Moonroof",car.moonroof),
        toggle("dualExhaust","Dual exhaust",car.dualExhaust),
        ...(car.archetype === "pickup-ext" ? [toggle("fourDoor","Four doors",!!car.fourDoor)] : []),
      ];
    }
    case "aircraft": return [
      pick("finish","Finish",DEFAULT_LOADOUT.finish,choices(["cad-harlequin","factory-gloss","matte-primer","studio-flat"])),
      range("fuselageScale","Fuselage",1,0.8,1.35),
      range("wingspanScale","Span",1,0.75,1.4),
      ...(["helicopter","quad-drone","prop-plane"].includes(d.preset) ? [range("rotorBladeCount","Blades",DEFAULT_LOADOUT.rotorBladeCount,2,6,1)] : []),
      range("thrusterScale","Thrust",1,0.6,2,0.05,"×","Flight"),
      range("boostMultiplier","Boost",DEFAULT_LOADOUT.boostMultiplier,1.1,2.5,0.1,"×","Flight"),
      toggle("landingGear","Landing gear",DEFAULT_LOADOUT.landingGear),
      range("rideHeightM","Lift",DEFAULT_LOADOUT.rideHeightM,0,0.4,0.01," m","Options"),
    ];
    case "watercraft": return [
      pick("finish", "Finish", "marine", choices(["marine","harlequin"])),
      ...(d.preset === "pwc" ? VESSEL_PART_CATALOG.pwc.map(socket =>
        pick(socket.id, socket.label, socket.defaultVariantId, socket.variants, "Fittings")) : []),
    ];
    case "buildings": {
      const house = HOUSE_PRESET_RECIPES.find(p => p.id === d.preset)!;
      return [skin(house.recommendedSkin), pick("interiorStyle","Interior",house.recommendedInterior,INTERIOR_STYLE_LIST)];
    }
    case "props": return [skin("rambler")];
    case "screens": return [color("bodyColor","Housing","#262b36"),color("bezelColor","Bezel","#151820")];
    case "people": {
      const p = DEFAULT_PERSON_RECIPE;
      return [
        range("heightM","Height",p.heightM,1.35,2.15,0.01," m"),range("frameBlend","Frame",p.frameBlend,0,1),
        range("shoulderWidth","Shoulders",1,0.7,1.4),range("hipWidth","Hips",1,0.7,1.4),
        range("waistGirth","Waist",1,0.7,1.5),range("chestDepth","Chest depth",1,0.7,1.5),
        range("armLength","Arms",1,0.8,1.2),range("legLength","Legs",1,0.85,1.15),range("muscle","Muscle",1,0.7,1.6),
        color("skinColor","Skin",p.skinColor),color("hairColor","Hair",p.hairColor),
        pick("top","Top","tank",choices(["tank","vest","crop-jacket"]),"Wardrobe"),
        color("topColor","Top fabric","#278493","Wardrobe"),
        pick("bottom","Bottom","cargo-pants",choices(["cargo-pants","denim-shorts"]),"Wardrobe"),
        color("bottomColor","Bottom fabric","#384663","Wardrobe"),
      ];
    }
  }
}

export function compile(d: Draft): KolmoAssetBundle {
  const v = d.values;
  switch (d.station) {
    case "cars": return compileKolmogorovRecipeBundle(carRecipe(d));
    case "aircraft": return compileAircraftBundle(d.preset as keyof typeof ARCHETYPE_SPECS, v);
    case "watercraft": {
      const { finish, ...parts } = v;
      const rig = createVesselRig(VESSEL_CATALOG.find(p => p.id === d.preset)!.id, parts as Record<string,string>);
      applyVesselFinishMode(rig, finish === "harlequin" ? "harlequin" : "marine");
      return vesselRigToKhrBundle(rig, { consumeRig: true });
    }
    case "buildings": return compileBuildingBundle(d.house ?? d.preset, v);
    case "props": return synthesizeCatalogPropBundle(d.preset, C12_SKIN_THEME_LIST.find(t => t.id === v.skinTheme)?.id);
    case "screens": return compileScreenBundle(d.preset as typeof SCREEN_ARCHETYPE_IDS[number], v);
    case "people": {
      const { top, bottom, topColor, bottomColor, ...person } = v;
      return compilePersonBundle(person, [
        { preset: (top ?? "tank") as GarmentPresetId, colorHex: String(topColor ?? "#278493") },
        { preset: (bottom ?? "cargo-pants") as GarmentPresetId, colorHex: String(bottomColor ?? "#384663") },
      ]);
    }
  }
}

export function readRecipe(text: string): Draft {
  const data = JSON.parse(text);
  if (data?.schema !== "kolmo.station.v1") {
    const { name, pieces, props } = parseHouseRecipeJson(text);
    return { ...start("buildings"), house: serializeHouseRecipe(name, pieces, props) };
  }
  if (!Object.hasOwn(presets, data.station) || typeof data.preset !== "string") throw new Error("Unknown station or preset.");
  const draft = start(data.station, data.preset);
  if (data.gene !== undefined) {
    if (draft.station !== "cars" || typeof data.gene !== "number" || parseKolmogorovGene(data.gene) === null) throw new Error("Invalid gene.");
    draft.gene = data.gene;
  }
  if (data.house !== undefined) {
    if (draft.station !== "buildings") throw new Error("Unexpected C12 data.");
    const { name, pieces, props } = parseHouseRecipeJson(JSON.stringify(data.house));
    draft.house = serializeHouseRecipe(name, pieces, props);
  }
  if (!data.values || typeof data.values !== "object" || Array.isArray(data.values)) throw new Error("Missing recipe settings.");
  const schema = fields(draft);
  for (const [key, value] of Object.entries(data.values)) {
    const field = schema.find(f => f.key === key);
    if (!field || !(field.type === "range" ? typeof value === "number" && value >= field.min && value <= field.max && (field.step !== 1 || Number.isInteger(value))
      : field.type === "select" ? field.choices.some(c => c.id === value)
      : field.type === "checkbox" ? typeof value === "boolean"
      : typeof value === "string" && /^#[\da-f]{6}$/i.test(value))) throw new Error("Invalid setting " + key);
    draft.values[key] = value as Value;
  }
  return draft;
}
