import { GENE_WORD, computeSplineSpawnPose, type SurfaceSpawnPose } from "@pinkaphant/kolmo";
import type { WorldTile } from "@pinkaphant/kolmo/world";

export const SWAP_VEHICLES = [
  { id: "sedan-4d", label: "4-Door Sedan", gene: 3 * GENE_WORD + 0x3e91a4c2 },
  { id: "ext-pickup", label: "Crew Cab Pickup", gene: 2 * GENE_WORD + 0xbfa4d5ac },
  { id: "suv-4d", label: "Trail 4-Door SUV", gene: 5 * GENE_WORD + 0x7c2d8f11 },
  { id: "minivan-van", label: "Service Minivan", gene: 4 * GENE_WORD + 0x5281c404 },
] as const;

export interface HighwayStopSpec {
  readonly key: string;
  readonly canopyPos: [number, number, number];
  readonly swapVehicle: {
    readonly id: string;
    readonly label: string;
    readonly gene: number;
    readonly lowestTireY: number;
    readonly pose: SurfaceSpawnPose;
  };
}

export function swapStops(tiles: readonly WorldTile[], tireHeights: ReadonlyMap<number, number>) {
  const stops: HighwayStopSpec[] = [];
  for (const {road, sector, settlement} of tiles) {
    if (!road || !settlement || sector === undefined) continue;
    const spec = SWAP_VEHICLES[sector % SWAP_VEHICLES.length]!;
    const lowestTireY = tireHeights.get(spec.gene);
    if (lowestTireY === undefined) throw new Error("Missing swap car tire height");
    stops.push({
      key: "stop-" + sector,
      canopyPos: settlement.center,
      swapVehicle: {
        id: "swap-" + sector + "-" + spec.id,
        label: spec.label,
        gene: spec.gene,
        lowestTireY,
        pose: computeSplineSpawnPose(road, road.length/2 + 11, -(road.halfWidth+4.8), lowestTireY, 0.03),
      }
    });
  }
  return stops;
}
