import { z } from "zod";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import {
    compileKolmogorovRecipeBundle,
    exportKolmogorovCarGlb,
    type CarRecipe,
} from "./cars/index.ts";

export const RemixRecipeSchema = z.strictObject({
    kind: z.literal("vehicle"),
    body: z.enum(["pickup", "extended-cab-truck"]),
    paint: z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase()),
});

export type RemixRecipe = z.input<typeof RemixRecipeSchema>;

function toCarRecipe(input: unknown): CarRecipe {
    const recipe = RemixRecipeSchema.parse(input);
    return {
        archetype: recipe.body === "extended-cab-truck" ? "pickup-ext" : "pickup",
        finish: "factory-gloss",
        bodyColorHex: recipe.paint,
    };
}

export function remix(input: unknown): KolmoAssetBundle {
    return compileKolmogorovRecipeBundle(toCarRecipe(input));
}

export function remixGlb(input: unknown): Promise<Uint8Array> {
    return exportKolmogorovCarGlb(toCarRecipe(input));
}
