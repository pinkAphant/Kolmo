import { SETTLEMENT_TIERS } from "./buildings/houseSchema.ts";
import { z } from "zod";

export const WorldRecipeSchema = z.strictObject({
    layout: z.enum(["coastal", "highway"]).default("coastal"),
    seed: z.union([z.string().min(1).max(128), z.number().int().min(0).max(0xffffffff)]),
    islandDiameterM: z.number().min(1500).max(4500).default(2400),
    channelM: z.number().min(192).max(4500).default(768),
    coastAxis: z.enum(["x", "z"]).default("x"),
    coastWidthM: z.number().min(6).max(96).default(36),
    // Repeating a tier increases its weight without coupling the PRNG to object key order.
    zoning: z
        .array(z.enum([...SETTLEMENT_TIERS, "wild"]))
        .min(1)
        .max(64)
        .default(["wild", "wild", "village", "village", "town", "suburb", "city_small", "city_medium"]),
});

export type WorldRecipe = z.output<typeof WorldRecipeSchema>;
export type SeededWorldOptions = Readonly<Omit<z.input<typeof WorldRecipeSchema>, "zoning">> & {
    readonly zoning?: readonly WorldRecipe["zoning"][number][];
};
