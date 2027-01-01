/**
 * `@pinkaphant/kolmo` headless C12 building & house CAD compiler, cyclotomic socket recipes,
 * parametric geometries & interiors, 2D SAT OBB auto-furnish solver, GLB catalog indexer & prop loader,
 * imported door-pivot normalizer, canonical physics manifest, and KHR physics `.glb` exporter/validator.
 * Pure Three.js + @khr3/core + @khr3/c12. Zero React, R3F, Zustand, or DOM dependencies.
 */
export * from './houseSchema.ts';
export { cloneGeometryWithMatrix } from '@khr3/cad/fabrication';
export { disposeMaterialResources, disposeObjectTree, isSharedCachedTexture } from '../cad/presentation.ts';
export * from './physicsManifest.ts';
export * from "@khr3/cad/parts";
export {
  C12_SKIN_THEMES,
  C12_SKIN_THEME_LIST,
  attachRgb555CadShader,
  createRgb555CadMaterial,
  getSharedRgb555Textures,
  type C12SkinPalette,
  type Rgb555ShaderOptions,
} from './c12Themes.ts';
export * from './c12Geometries.ts';
export {
  INTERIOR_STYLE_LIST,
  buildInteriorDynamicChildGeo,
  buildInteriorModuleStaticGeo,
  planC12Interiors,
  type InteriorArticulatedChild,
  type InteriorModuleKind,
  type InteriorStaticBoxCollider,
  type PlannedInteriorCell,
} from './c12Interiors.ts';
export * from './houseRecipes.ts';
export * from './recipeFiles.ts';
export * from './glbCatalog.ts';
export * from './furnitureDocument.ts';
export * from './c12Document.ts';
export * from './autoFurnishEngine.ts';
export * from './houseValidation.ts';
export * from './importValidation.ts';
export * from './houseExporter.ts';
