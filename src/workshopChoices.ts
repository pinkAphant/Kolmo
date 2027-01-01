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

const color = z.string().regex(/^#[a-f0-9]{6}$/i);
export const personChoices = z.object({
    skinColor: color, hairColor: color, linkChestLR: z.boolean(),
    top: z.enum(["tank", "vest", "crop-jacket"]),
    bottom: z.enum(["cargo-pants", "denim-shorts"]),
    topColor: color, bottomColor: color,
}).partial().strict();



export const aircraftChoices = carChoices.pick({ drivetrain:true, wheelPreset:true, seatStyle:true }).extend({
    finish: z.enum(["cad-harlequin","factory-gloss","matte-primer","studio-flat"]),
    landingGear:z.boolean(), wingtipPods:z.boolean(), addRcsPods:z.boolean(), cullInnerBackface:z.boolean(),
}).partial().strict();
const pwcChoices = z.object(Object.fromEntries(VESSEL_PART_CATALOG.pwc.map(socket =>
    [socket.id, z.enum(socket.variants.map(option => option.id)).optional()]))).strict();

const families: Record<string, z.ZodObject> = {
    aircraft: aircraftChoices, chassis: carChoices,
    people: personChoices,
};
const empty = z.object({}).strict();
export function choiceSchema(group: string, id: string) {
    if (group === "watercraft" && id === "pwc") return pwcChoices;
    return families[group] ?? empty;
}
export type WorkshopChoices = z.infer<typeof aircraftChoices> | z.infer<typeof pwcChoices> | z.infer<typeof carChoices>
    | z.infer<typeof personChoices>;
