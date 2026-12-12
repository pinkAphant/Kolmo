/**
 * Canonical Shared CAD Kernel & Cockpit Part Library for Kolmo (`@pinkaphant/kolmo`).
 * Deduplicates CAD primitives, lofting, materials, surface sampling, and shared cockpit
 * categories (steering wheels, handlebars, throttle/shifter levers, bucket/bench seats,
 * and gauge clusters) across Garage vehicles, Marina watercraft, and Flight rigs.
 */
export type { Vec3 } from "../garage/cad/cadOps";
export * from "../garage/cad/cadMaterials";
export * from "../garage/cad/cadOps";
export * from "../garage/cad/cadSurface";
export * from "../garage/cadLoft";
export * from "../garage/shapeCad";
export * from "./cockpitParts";
