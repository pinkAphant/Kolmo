export {
    GENE_FIELDS,
    GENE_PAINT_PALETTE,
    GENE_WHEELS,
    GENE_WORD,
    applyCarRecipe,
    describeKolmogorovGene,
    formatKolmogorovGene,
    packKolmogorovGene,
    parseKolmogorovGene,
    unpackKolmogorovGene,
    type CarRecipe,
    type GeneFieldDesc,
    type GenePaintPaletteSlot,
} from "./garage/vehicleBlueprint.ts";
export {
    DERBY_PANEL_ROLES,
    buildProceduralVehicle,
    buildVehicle,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    exportKhrBundleToGlb,
    exportKolmogorovCarGlb,
    formatGarageGene,
    loadKhrGlb,
    packGarageGene,
    parseGarageGene,
    unpackGarageGene,
    type BuiltVehicleRig,
    type CompileKolmogorovCarOptions,
    type DerbyPanelRole,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./compiler.ts";
export { ARCHETYPE_SPECS } from "./garage/vehicleSpecs.ts";
export { disposeRigBundle } from "./compiler.ts";
export { CAR_DOCUMENTS, CAR_IDS, carAxes, carDocument, carDrawing, type CarDrawingOptions } from "./carDocument.ts";
export { RANGES as CAR_RECIPE_RANGES, defaultValue as carRecipeDefault, type CarNumericKey } from "./recipeRanges.ts";
export * from "./stencil.ts";
export { createHullSurface, type HullSurfaceQuery } from "./garage/carSurface.ts";
