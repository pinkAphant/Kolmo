import { VESSEL_PART_CATALOG } from "./watercraft/vessels/partCatalog.ts";
import { z } from "zod";

export const carChoices = z.object({
    finish: z.enum(["cad-harlequin", "factory-gloss", "matte-primer", "kolmo-flat"]),
    bodyColorHex: z.string().regex(/^#[0-9a-f]{6}$/i),
    drivetrain: z.enum(["rwd", "fwd", "awd"]),
    wheelPreset: z.enum(["steelie", "rally", "five-spoke", "turbofan", "beadlock", "lunar-mesh"]),
    seatStyle: z.enum(["bucket", "bench"]),
    mirrorStyle: z.enum(["stock", "aero", "tow"]),
    fourDoor: z.boolean(),
    fenderFlares: z.boolean(),
    moonroof: z.boolean(),
    dualExhaust: z.boolean(),
    addThrusters: z.boolean(),
}).partial().strict();
const stockChoices = z.object({ skinTheme: z.enum(["rambler", "marine", "shoji", "diner", "industrial"]) }).partial().strict();
export const buildingChoices = stockChoices.extend({ interiorStyle: z.enum(["auto","none","living","marine","diner","workshop"]).optional() });

const color = z.string().regex(/^#[a-f0-9]{6}$/i);
export const personChoices = z.object({
    skinColor: color, hairColor: color, linkChestLR: z.boolean(),
    top: z.enum(["tank", "vest", "crop-jacket"]),
    bottom: z.enum(["cargo-pants", "denim-shorts"]),
    topColor: color, bottomColor: color,
}).partial().strict();

export const bladeChoices = z.object({
    guardStyle: z.enum(["none","slab","cross","disk"]),
    pommelStyle: z.enum(["none","ring","disk","ball","hook"]),
    bladeStyle: z.enum(["slab_broadsword","scimitar","dagger","crowbar","hatchet"]),
    saberColor: color, saberIgnited: z.boolean(),
}).partial().strict();

export const equipmentChoices = z.object({
    finish: z.enum(["parkerized","stainless","blackout","fde-tan"]),
    pistolChassis: z.enum(["service-9","subcompact-snub","heavy-handcannon"]),
    revolverChassis: z.enum(["snub-nose","magnum-long"]),
    smgChassis: z.enum(["roller-smg","compact-smg","drum-smg"]),
    rifleChassis: z.enum(["field-walnut","precision-marksman"]),
    optic: z.enum(["iron","red-dot","holographic","zoom-scope","thermal-ir"]),
    scopeZoom: z.enum(["2","4","8","16","20"]),
    zeroDistanceM: z.enum(["50","100","150","200","500"]),
    thermalPalette: z.enum(["ironbow","white-hot","nv-green"]),
    muzzle: z.enum(["standard","compensator","suppressor","tri-lug"]),
    underbarrel: z.enum(["none","laser-lam","angled-grip","vertical-grip"]),
    magazine: z.enum(["standard","extended","drum"]),
    gripStyle: z.enum(["ergo-stippled","palm-swell","flared-comp"]),
    laserActive: z.boolean(), precisionSightIn: z.boolean(),
    ammoType: z.enum(["ball","tracer","incendiary"]),
    shotgunLoad: z.enum(["slug","buckshot"]),
}).partial().strict();

export const aircraftChoices = carChoices.pick({ drivetrain:true, wheelPreset:true, seatStyle:true }).extend({
    finish: z.enum(["cad-harlequin","factory-gloss","matte-primer","studio-flat"]),
    landingGear:z.boolean(), wingtipPods:z.boolean(), addRcsPods:z.boolean(), cullInnerBackface:z.boolean(),
}).partial().strict();
export const screenChoices = z.object({bodyColor:color, bezelColor:color, isKinematic:z.boolean()}).partial().strict();
const pwcChoices = z.object(Object.fromEntries(VESSEL_PART_CATALOG.pwc.map(socket =>
    [socket.id, z.enum(socket.variants.map(option => option.id)).optional()]))).strict();

const families: Record<string, z.ZodObject> = {
    aircraft: aircraftChoices, screens: screenChoices, chassis: carChoices, furniture: stockChoices, c12: stockChoices, buildings: buildingChoices,
    people: personChoices, blades: bladeChoices, firearms: equipmentChoices,
};
const empty = z.object({}).strict();
export function choiceSchema(group: string, id: string) {
    if (group === "watercraft" && id === "pwc") return pwcChoices;
    return families[group] ?? empty;
}
export type WorkshopChoices = z.infer<typeof screenChoices> | z.infer<typeof aircraftChoices> | z.infer<typeof pwcChoices> | z.infer<typeof carChoices> | z.infer<typeof buildingChoices>
    | z.infer<typeof personChoices> | z.input<typeof equipmentChoices> | z.infer<typeof bladeChoices>;
