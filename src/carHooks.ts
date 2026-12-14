import { useMemo } from "react";
import { disposeKhrBundle, type KhrAssetBundle } from "@khr3/core";
import {
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    type CarRecipe,
    type CompileKolmogorovCarOptions,
} from "./cars/compiler.ts";
import { useStrictModeDispose } from "./playContext.ts";

function disposeTemplateKhrBundle(bundle: KhrAssetBundle): void {
    disposeKhrBundle(bundle, { disposeTemplate: true });
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI Kolmogorov KHR car bundle.
 */
export function useKolmogorovCarBundle(
    gene: number,
    options?: CompileKolmogorovCarOptions,
): KhrAssetBundle {
    const armorScale = options?.armorScale;
    const massKgOverride = options?.massKgOverride;
    const engineHpOverride = options?.engineHpOverride;
    const maxRpmOverride = options?.maxRpmOverride;
    const label = options?.label;
    const hasOptions =
        armorScale !== undefined ||
        massKgOverride !== undefined ||
        engineHpOverride !== undefined ||
        maxRpmOverride !== undefined ||
        label !== undefined;
    const bundle = useMemo(
        () =>
            compileKolmogorovCarBundle(
                gene,
                hasOptions
                    ? {
                          armorScale,
                          massKgOverride,
                          engineHpOverride,
                          maxRpmOverride,
                          label,
                      }
                    : undefined,
            ),
        [gene, hasOptions, armorScale, massKgOverride, engineHpOverride, maxRpmOverride, label],
    );
    useStrictModeDispose(bundle, disposeTemplateKhrBundle);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI Kolmogorov KHR car bundle
 * from a named `CAR_RECIPE_PRESETS` slug (e.g. `"drift-coupe"`, `"group-b-rally"`, `"baja-trophy"`) or `CarRecipe`.
 */
export function useKolmogorovRecipeBundle(
    recipe: string | CarRecipe,
    options?: CompileKolmogorovCarOptions,
): KhrAssetBundle {
    const recipeKey = typeof recipe === "string" ? recipe : JSON.stringify(recipe);
    const armorScale = options?.armorScale;
    const massKgOverride = options?.massKgOverride;
    const engineHpOverride = options?.engineHpOverride;
    const maxRpmOverride = options?.maxRpmOverride;
    const label = options?.label;
    const hasOptions =
        armorScale !== undefined ||
        massKgOverride !== undefined ||
        engineHpOverride !== undefined ||
        maxRpmOverride !== undefined ||
        label !== undefined;
    const bundle = useMemo(
        () =>
            compileKolmogorovRecipeBundle(
                recipe,
                hasOptions
                    ? {
                          armorScale,
                          massKgOverride,
                          engineHpOverride,
                          maxRpmOverride,
                          label,
                      }
                    : undefined,
            ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [recipeKey, hasOptions, armorScale, massKgOverride, engineHpOverride, maxRpmOverride, label],
    );
    useStrictModeDispose(bundle, disposeTemplateKhrBundle);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI 6DOF spacecraft bundle.
 */
export function useKolmogorovSpacecraftBundle(seed = 0x59ace01): KhrAssetBundle {
    const bundle = useMemo(() => compileKolmogorovSpacecraftBundle(seed), [seed]);
    useStrictModeDispose(bundle, disposeTemplateKhrBundle);
    return bundle;
}
