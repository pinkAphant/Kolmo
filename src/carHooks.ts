import { useMemo } from "react";
import { disposeKhrBundle } from "./cad/khr/index.ts";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import {
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    type CarRecipe,
    type CompileKolmogorovCarOptions,
} from "./cars/compiler.ts";
import { useStrictModeDispose } from "./playContext.ts";

function disposeTemplateKhrBundle(bundle: KolmoAssetBundle): void {
    disposeKhrBundle(bundle, { disposeTemplate: true });
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI Kolmogorov KHR car bundle.
 */
export function useKolmogorovCarBundle(
    gene: number,
    options?: CompileKolmogorovCarOptions,
): KolmoAssetBundle {
    const armorScale = options?.armorScale;
    const engineHpOverride = options?.engineHpOverride;
    const maxRpmOverride = options?.maxRpmOverride;
    const label = options?.label;
    const hasOptions =
        armorScale !== undefined ||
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
                          engineHpOverride,
                          maxRpmOverride,
                          label,
                      }
                    : undefined,
            ),
        [gene, hasOptions, armorScale, engineHpOverride, maxRpmOverride, label],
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
): KolmoAssetBundle {
    const recipeKey = typeof recipe === "string" ? recipe : JSON.stringify(recipe);
    const armorScale = options?.armorScale;
    const engineHpOverride = options?.engineHpOverride;
    const maxRpmOverride = options?.maxRpmOverride;
    const label = options?.label;
    const hasOptions =
        armorScale !== undefined ||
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
                          engineHpOverride,
                          maxRpmOverride,
                          label,
                      }
                    : undefined,
            ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [recipeKey, hasOptions, armorScale, engineHpOverride, maxRpmOverride, label],
    );
    useStrictModeDispose(bundle, disposeTemplateKhrBundle);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI 6DOF spacecraft bundle.
 */
export function useKolmogorovSpacecraftBundle(seed = 0x59ace01): KolmoAssetBundle {
    const bundle = useMemo(() => compileKolmogorovSpacecraftBundle(seed), [seed]);
    useStrictModeDispose(bundle, disposeTemplateKhrBundle);
    return bundle;
}
