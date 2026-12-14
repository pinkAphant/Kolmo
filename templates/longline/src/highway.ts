import {
  GENE_WORD,
  buildFootprint,
  computeSplineSpawnPose,
  floatToSteps,
  instanceBatches,
  latticePose,
  nearestYaw,
  type KolmoC12Batch,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import { unpackKolmogorovGene } from "@pinkaphant/kolmo/cars";
import {
  childSeed,
  fbm2,
  makeTerrain,
  roadFromPoints,
  sampleRapierHeightfield,
  type Road,
  type V3,
} from "@khr3/roads";

export const CHUNK_SIZE = 288;
export const CHUNK_SEGMENTS = 96;
export const HIGHWAY_HALF_WIDTH = 4.5;
export const HIGHWAY_SEED = 14;
export const MAX_CACHED_CHUNKS = 9;

const CONTROL_STEP_Z = 72;
const STOP_PERIOD_SECTORS = 3; // 864 m between roadside fuel/salvage stops

export const SWAP_VEHICLES = [
  { id: "sedan-4d", label: "4-Door Sedan", gene: 3 * GENE_WORD + 0x3e91a4c2 },
  { id: "ext-pickup", label: "Crew Cab Pickup", gene: 2 * GENE_WORD + 0xbfa4d5ac },
  { id: "suv-4d", label: "Trail 4-Door SUV", gene: 5 * GENE_WORD + 0x7c2d8f11 },
  { id: "minivan-van", label: "Service Minivan", gene: 4 * GENE_WORD + 0x5281c404 },
] as const;

export interface HighwayStopSpec {
  readonly key: string;
  readonly canopyPos: [number, number, number];
  readonly batches: readonly KolmoC12Batch[];
  readonly buildings: readonly import("@pinkaphant/kolmo").Building[];
  readonly swapVehicle: {
    readonly id: string;
    readonly label: string;
    readonly gene: number;
    readonly lowestTireY: number;
    readonly pose: SurfaceSpawnPose;
  };
}

export interface HighwaySectorChunk {
  readonly sectorZ: number;
  readonly road: Road;
  readonly grid: ReadonlyArray<{
    readonly key: string;
    readonly heights: Float32Array;
    readonly position: [number, number, number];
  }>;
  readonly stop: HighwayStopSpec | null;
}

const lateralSeed = childSeed(HIGHWAY_SEED, "highway-x");
const elevationSeed = childSeed(HIGHWAY_SEED, "highway-y");

/**
 * Forever-straight-with-gentle-drift centerline for `z in (-infinity, +infinity)`.
 * Purely closed-form in `z`, so adjacent `288 m` sectors join with $C^2$-smooth control points and zero seams.
 */
export function highwayCenterAtZ(z: number): V3 {
  const driftX =
    22 * Math.sin(z * 0.00145) +
    9.5 * Math.cos(z * 0.0034) +
    14 * fbm2(lateralSeed, z * 0.15, 0, { wavelength: 420, octaves: 3, gain: 0.5, lacunarity: 2 });
  const crestY =
    4.0 +
    9.5 * Math.sin(z * 0.0021) +
    4.2 * Math.cos(z * 0.0053) +
    11 * fbm2(elevationSeed, 0, z * 0.18, { wavelength: 520, octaves: 3, gain: 0.5, lacunarity: 2 });
  return [driftX, crestY, z];
}

/**
 * Builds a `@khr3/roads` spline spanning `[zMin, zMax]` with padding control points on both ends
 * so Catmull-Rom tangents match neighboring sectors identically at `zMin` and `zMax`.
 */
export function buildSectorRoad(sectorZ: number, spanSectors = 1): Road {
  const zStart = sectorZ * CHUNK_SIZE;
  const zEnd = (sectorZ + spanSectors) * CHUNK_SIZE;
  const pts: V3[] = [];
  for (let z = zStart - CONTROL_STEP_Z; z <= zEnd + CONTROL_STEP_Z + 1e-6; z += CONTROL_STEP_Z) {
    pts.push(highwayCenterAtZ(z));
  }
  const full = roadFromPoints(pts, HIGHWAY_HALF_WIDTH, 3);
  const clippedSamples = full.samples.filter((s) => s.pos[2] >= zStart - 0.5 && s.pos[2] <= zEnd + 0.5);
  if (clippedSamples.length >= 2) {
    const subPts: V3[] = [];
    for (let z = zStart; z <= zEnd + 1e-6; z += 24) {
      subPts.push(highwayCenterAtZ(z));
    }
    return roadFromPoints(subPts, HIGHWAY_HALF_WIDTH, 3);
  }
  return full;
}

/**
 * Bounded LRU cache (`<= MAX_CACHED_CHUNKS` = 9) storing Rapier column-major `Float32Array` terrain tiles.
 */
export class HighwayChunkCache {
  private readonly map = new Map<string, Float32Array>();

  constructor(private readonly maxEntries = MAX_CACHED_CHUNKS) {}

  get size(): number {
    return this.map.size;
  }

  getOrBuild(key: string, build: () => Float32Array): Float32Array {
    const hit = this.map.get(key);
    if (hit !== undefined) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const created = build();
    this.map.set(key, created);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
    return created;
  }
}

/**
 * Builds the 3 sectors `[centerSectorZ - 1, centerSectorZ, centerSectorZ + 1]` around the active `Z` sector:
 * - Continuous `@khr3/roads` corridor spline + graded desert terrain (`minShoulder: 16 m` for gas stops)
 * - 3x3 (`9`) `288 m` heightfield chunks centered on the corridor's X sector and `[cz - 1, cz, cz + 1]`
 * - Deterministic roadside gas canopy + twin fuel pump + petro sign + swap car every `STOP_PERIOD_SECTORS`
 */
export function buildActiveHighwayWindow(
  centerSectorZ: number,
  cache: HighwayChunkCache,
  lowestTireYByGene?: ReadonlyMap<number, number>,
): {
  readonly corridorRoad: Road;
  readonly chunks: ReadonlyArray<{
    readonly key: string;
    readonly heights: Float32Array;
    readonly position: [number, number, number];
  }>;
  readonly stops: ReadonlyArray<HighwayStopSpec>;
} {
  const zWindowStart = (centerSectorZ - 2) * CHUNK_SIZE;
  const zWindowEnd = (centerSectorZ + 3) * CHUNK_SIZE;
  const pts: V3[] = [];
  for (let z = zWindowStart; z <= zWindowEnd + 1e-6; z += CONTROL_STEP_Z) {
    pts.push(highwayCenterAtZ(z));
  }
  const corridorLandRoad = roadFromPoints(pts, HIGHWAY_HALF_WIDTH, 3);
  const land = makeTerrain(HIGHWAY_SEED, corridorLandRoad, {
    amplitude: 16,
    noise: { wavelength: 216, octaves: 4, gain: 0.5, lacunarity: 2 },
    maxSlope: 0.44,
    minShoulder: 16,
    verge: 12,
  });

  const visiblePts: V3[] = [];
  const zVisStart = (centerSectorZ - 1) * CHUNK_SIZE;
  const zVisEnd = (centerSectorZ + 2) * CHUNK_SIZE;
  for (let z = zVisStart; z <= zVisEnd + 1e-6; z += 18) {
    visiblePts.push(highwayCenterAtZ(z));
  }
  const corridorRoad = roadFromPoints(visiblePts, HIGHWAY_HALF_WIDTH, 3);

  const centerX = highwayCenterAtZ((centerSectorZ + 0.5) * CHUNK_SIZE)[0];
  const centerSectorX = Math.floor(centerX / CHUNK_SIZE);

  const chunks: Array<{ key: string; heights: Float32Array; position: [number, number, number] }> = [];
  for (let dz = -1; dz <= 1; dz++) {
    const cz = centerSectorZ + dz;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = centerSectorX + dx;
      const key = `${cx},${cz}`;
      const heights = cache.getOrBuild(key, () =>
        sampleRapierHeightfield(land, [cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE], CHUNK_SIZE, CHUNK_SEGMENTS),
      );
      chunks.push({
        key,
        heights,
        position: [(cx + 0.5) * CHUNK_SIZE, 0, (cz + 0.5) * CHUNK_SIZE],
      });
    }
  }

  const stops: HighwayStopSpec[] = [];
  for (let dz = -1; dz <= 1; dz++) {
    const cz = centerSectorZ + dz;
    if (cz < 0 || cz % STOP_PERIOD_SECTORS !== 1) continue;
    const stopRoad = buildSectorRoad(cz, 1);
    const midS = stopRoad.length * 0.5;
    const sample = stopRoad.at(midS);
    const rightX = -sample.left[0];
    const rightZ = -sample.left[2];
    const padLat = HIGHWAY_HALF_WIDTH + 8.5;
    const baseX = sample.pos[0] + rightX * padLat;
    const baseY = sample.pos[1];
    const baseZ = sample.pos[2] + rightZ * padLat;
    const facingYaw = nearestYaw(-rightX, -rightZ);
    const stationPose = latticePose(
      Math.round(floatToSteps(baseX)),
      Math.round(floatToSteps(baseZ)),
      facingYaw,
      Math.round(floatToSteps(baseY)),
    );
    const stationBuilding = buildFootprint(`stop-station-${cz}`, stationPose, 2, 1, 1);
    const stationBatches = instanceBatches(stationBuilding.pieces);
    const swapSpec = SWAP_VEHICLES[Math.abs(cz) % SWAP_VEHICLES.length]!;
    const swapTireLowestY =
      lowestTireYByGene?.get(swapSpec.gene) ?? -(2 * unpackKolmogorovGene(swapSpec.gene).wheelPuck.radius);
    const swapPose = computeSplineSpawnPose(
      stopRoad,
      Math.min(stopRoad.length - 12, midS + 11),
      -(HIGHWAY_HALF_WIDTH + 4.8),
      swapTireLowestY,
      0.03,
    );

    stops.push({
      key: `stop-${cz}`,
      canopyPos: [baseX, baseY, baseZ],
      batches: stationBatches,
      buildings: [stationBuilding],
      swapVehicle: {
        id: `swap-${cz}-${swapSpec.id}`,
        label: swapSpec.label,
        gene: swapSpec.gene,
        lowestTireY: swapTireLowestY,
        pose: swapPose,
      },
    });
  }

  return { corridorRoad, chunks, stops };
}
