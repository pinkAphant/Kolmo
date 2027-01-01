/**
 * `@pinkaphant/kolmo/watercraft` — Kolmo's 12 watercraft as khr3 CAD schemas (`VESSEL_DOCUMENTS`).
 *
 * Each vessel is one dynamic body with its hull, fittings, sockets and thrusters. Its length, beam
 * and depth (board thickness, tube radius) are the schema's parameters. Buoyancy reads the body's
 * colliders: the hull shell and the transparent holds inside it.
 */
export { VESSEL_DOCUMENTS, vesselAxes, vesselDocument } from "./vesselDocument.ts";
export { VESSEL_CATALOG, VESSEL_IDS, type VesselCatalogEntry } from "./vessels/registry.ts";
export type { VesselFamily, VesselId } from "./vessels/types.ts";
