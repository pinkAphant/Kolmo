/**
 * `@pinkaphant/kolmo/screens` — Headless `[1, 1, 1]` SI procedural screen CAD compiler & BVH aperture stamper (v2).
 *
 * Pure Three.js + `three-mesh-bvh` + `@khr3/core`. Zero React, DOM, Rapier, or frame-loop imports at module scope.
 */
export {
    SCREEN_ARCHETYPE_IDS,
    attachScreenSocketNode,
    compileScreenBundle,
    exportScreenKhrGlb,
    readScreenSocketSizeM,
    readScreenSocketTech,
    type CompileScreenOptions,
    type ScreenArchetypeId,
    type ScreenDisplayTech,
    type ScreenSocketMetadata,
} from "./compiler.ts";
export {
    stampScreenApertureAtHit,
    stampScreenApertureSocket,
    type ScreenApertureAssetKind,
    type StampScreenApertureAtHitOptions,
    type StampScreenApertureAtHitResult,
    type StampScreenApertureOptions,
} from "./stamper.ts";
