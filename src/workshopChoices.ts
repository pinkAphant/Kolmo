import { z } from "zod";

const color = z.string().regex(/^#[a-f0-9]{6}$/i);
export const personChoices = z.object({
    skinColor: color, hairColor: color, linkChestLR: z.boolean(),
    top: z.enum(["tank", "vest", "crop-jacket"]),
    bottom: z.enum(["cargo-pants", "denim-shorts"]),
    topColor: color, bottomColor: color,
}).partial().strict();




const families: Record<string, z.ZodObject> = {
    people: personChoices,
};
const empty = z.object({}).strict();
export function choiceSchema(group: string) {
    return families[group] ?? empty;
}
export type WorkshopChoices = z.infer<typeof personChoices>;
