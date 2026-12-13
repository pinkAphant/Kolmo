/**
 * `@pinkaphant/kolmo/screens` — Headless `[1, 1, 1]` SI procedural screen CAD compiler & BVH aperture stamper.
 *
 * Pure Three.js + `three-mesh-bvh` + `@khr3/core`. Zero React, DOM, Rapier, or frame-loop imports at module scope.
 */
export {
    SCREEN_ARCHETYPE_IDS,
    attachScreenSocketNode,
    compileScreenBundle,
    exportScreenKhrGlb,
    readScreenSocketSizeM,
    type CompileScreenOptions,
    type ScreenArchetypeId,
    type ScreenSocketMetadata,
} from "./compiler.ts";
export {
    stampScreenApertureSocket,
    type StampScreenApertureOptions,
} from "./stamper.ts";
