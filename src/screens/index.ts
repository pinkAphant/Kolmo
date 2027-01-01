/**
 * `@pinkaphant/kolmo/screens` — Headless `[1, 1, 1]` SI procedural screen CAD compiler & BVH aperture stamper (v2).
 *
 * Pure Three.js + `three-mesh-bvh` + `@khr3/core`. Zero React, DOM, Rapier, or frame-loop imports at module scope.
 */
export {
    attachScreenSocketNode,
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
    type ScreenSocketMetadata,
} from "./meta.ts";
export { SCREEN_DOCUMENTS, screenDocument } from "./screenDocument.ts";
export {
    SCREEN_ARCHETYPE_IDS,
    compileScreenBundle,
    exportScreenKhrGlb,
    type CompileScreenOptions,
    type ScreenArchetypeId,
} from "./compiler.ts";
export {
    stampScreenApertureAtHit,
    stampScreenApertureSocket,
    type ScreenApertureAssetKind,
    type StampScreenApertureAtHitOptions,
    type StampScreenApertureAtHitResult,
    type StampScreenApertureOptions,
} from "./stamper.ts";
