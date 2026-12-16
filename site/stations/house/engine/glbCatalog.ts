// House and the recipe inspector use the same engine catalog and placement metadata.
export {
  GLB_CATEGORY_LABELS, GLB_SLOT_LABELS, ensureGlbCatalogLoaded, getCachedGlbCatalog,
  getGlbCatalogItem, queryGlbCatalog, type GlbCatalogFilter, type GlbCatalogItem,
  type GlbCategoryId, type GlbPlacementSlot,
} from "@pinkaphant/kolmo/buildings";
