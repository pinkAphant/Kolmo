import { recipeMassKg } from "../../cad/recipeMass.ts";
import { vesselMass } from "./assembly.ts";
import type { HullDimensions } from "./hullLoft.ts";
import { buildClassicShip } from "./classicShip.ts";
import { getAllocatedVesselMaterials } from "./materials.ts";
import { buildPwc } from "./pwc.ts";
import { buildFishingBoat, buildSpeedBoat } from "./motorBoats.ts";
import { buildCanoe, buildKayak } from "./paddleCraft.ts";
import { buildBodyboard, buildInnerTube, buildSurfboard } from "./personalCraft.ts";
import { buildSailboat } from "./sailboat.ts";
import { buildTugBoat } from "./tugBoat.ts";
import type { VesselId, VesselLoadout, VesselRig } from "./types.ts";
import { buildYacht } from "./yacht.ts";

export const VESSEL_IDS = [
  "yacht",
  "canoe",
  "kayak",
  "fishing",
  "speed",
  "pwc",
  "sailboat",
  "classic",
  "tug",
  "bodyboard",
  "surfboard",
  "tube",
] as const satisfies readonly VesselId[];

const builders: Record<VesselId, (loadout?: VesselLoadout, dims?: HullDimensions) => VesselRig> = {
  yacht: buildYacht,
  canoe: buildCanoe,
  kayak: buildKayak,
  fishing: buildFishingBoat,
  speed: buildSpeedBoat,
  pwc: buildPwc,
  sailboat: buildSailboat,
  classic: buildClassicShip,
  tug: buildTugBoat,
  bodyboard: buildBodyboard,
  surfboard: buildSurfboard,
  tube: buildInnerTube,
};

export interface VesselCatalogEntry {
  id: VesselId;
  label: string;
  description: string;
  boardable: boolean;
}

export const VESSEL_CATALOG: readonly VesselCatalogEntry[] = [
  { id: "yacht", label: "Yacht", description: "A 12 m boardable motor yacht with a furnished lower cabin, salon, galley, exterior stairs, and flybridge helm.", boardable: true },
  { id: "canoe", label: "Canoe", description: "Open double-ended canoe with fitted thwarts, seats, gunwales, and paddle.", boardable: false },
  { id: "kayak", label: "Kayak", description: "Closed deck kayak with a cut-through elliptical cockpit and fitted paddler contact points.", boardable: false },
  { id: "fishing", label: "Fishing boat", description: "A modest 5.2 m center-console fishing boat with a small outboard and practical fittings.", boardable: false },
  { id: "speed", label: "Speed boat", description: "A 7.4 m deep-V performance hull with racing buckets, aperture windscreen, and trim hardware.", boardable: false },
  { id: "pwc", label: "Personal watercraft", description: "Faceted sit-down waterjet with open footwells and a two-unit reversing nozzle.", boardable: false },
  { id: "sailboat", label: "Sailboat", description: "Ballasted 7 m sailing hull with a mast-stepped rig, separated working sails, and auxiliary propulsion.", boardable: false },
  { id: "classic", label: "Classic ship", description: "A timber three-mast square rigger with twelve open gun ports, fitted yards, sails, and stern cabin.", boardable: false },
  { id: "tug", label: "Tug boat", description: "A 17.5 m boardable harbor tug with deep ballasted bilge, twin Kort nozzles, lower crew cabin, upper pilothouse, and heavy towing winch.", boardable: true },
  { id: "bodyboard", label: "Bodyboard", description: "Compact closed-cell bodyboard with a faceted slick bottom and leash plug.", boardable: false },
  { id: "surfboard", label: "Surfboard", description: "Rockered closed-foam core, hard bottom, leash plug, and fitted single fin.", boardable: false },
  { id: "tube", label: "Inner tube", description: "One continuous faceted inflatable torus with a genuinely open center and twelve displacement cells.", boardable: false },
];

export function createVesselRig(id: VesselId, loadout: Partial<VesselLoadout> = {}, dims?: HullDimensions): VesselRig {
  const build = builders[id];
  if (!build) throw new Error(`Unknown vessel: ${id}`);
  const cleanLoadout: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadout)) {
    if (value !== undefined) cleanLoadout[key] = value;
  }
  if (id !== "pwc" && Object.keys(cleanLoadout).length > 0) {
    throw new Error(`${id} has no configurable part sockets`);
  }
  const rig = build(cleanLoadout, dims);
  if (dims && Object.values(dims).some(value => value !== undefined && value !== 1)) {
    const reference = build(cleanLoadout);
    try {
      const parts = new Map(reference.parts.map(part => [part.id, part]));
      for (const part of rig.parts) {
        const stock = parts.get(part.id);
        if (stock) part.massKg = recipeMassKg(stock.massKg, stock.mesh, part.mesh);
      }
      rig.mass = vesselMass(rig.parts);
    } finally {
      disposeVesselRig(reference);
    }
  }
  return rig;
}

export function disposeVesselRig(rig: VesselRig): void {
  const geometries = new Set(rig.parts.map((part) => part.mesh.geometry));
  if (rig.waterMaskGeometry) geometries.add(rig.waterMaskGeometry);
  const materials = new Set(
    rig.parts.flatMap((part) => {
      const active = Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material];
      return [...active, part.marineMaterial, part.harlequinMaterial];
    }),
  );
  for (const mat of getAllocatedVesselMaterials(rig.spec)) {
    materials.add(mat);
  }
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
}
