/**
 * `@pinkaphant/kolmo/cad`: shared, headless CAD kernel for every Kolmo asset compiler.
 * Pure three.js + @khr3/core. No React, R3F, Zustand, Rapier, DOM or frame loop at module scope.
 */
export * from './types.ts';
export * from './lattice.ts';
export * from './options.ts';
export * from './diagnostics.ts';
export * from './shape.ts';
export * from './loft.ts';
export * from './ops.ts';
export * from './finalize.ts';
export * from './profiles.ts';
export * from './shells.ts';
export * from './hardware.ts';
export * from './materials.ts';
export * from './dispose.ts';
export * from './mass.ts';
export * from './wheelMaker.ts';
export * from './clip.ts';
export * from './machined.ts';
export * from './export.ts';
export * from './seating.ts';
export * from './foils.ts';
export * from './bundle.ts';
export { readKolmoBundle, assetMetadataOptions, registerVehicleExtensions } from "./vehicleGlb.ts";
export { exportVehicleGlb, type VehicleExportNode } from "./vehicleGlb.ts";
