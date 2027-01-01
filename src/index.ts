export { ARCHETYPE_CATALOG, getArchetype, KOLMO_ARCHETYPES } from "./archetypes.ts";
export * from "./assetRecipe.ts";
export * from "./workstation.ts";
export { exportWorkshopGlb } from "./workshopExport.ts";
export { exportWorkshopComponent } from "./workshopComponent.ts";
export { admitAsset, inspectAssetAssembly, inspectAndNormalizeSiAsset, validateSiScene, type SiExtentRange, type SiGateOptions, type SiGateResult } from "./gate.ts";
export type { KhrAssetBundle } from "@khr3/core/bundle";
export type { KolmoAssetBundle, KolmoBodySpec, KolmoSocketPose } from "./cad/bundle.ts";
export {
    GENE_WORD,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    exportKolmogorovCarGlb,
    type CarRecipe,
    type CompileKolmogorovCarOptions,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./cars/index.ts";
export { bakeKolmoCad, compileKolmoCad, initRapier } from "./cad/compile.ts";
