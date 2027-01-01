import { taggedPanel as panelSolid } from '@khr3/cad';
import * as THREE from 'three';
import { computeUnitFaceNormal, computeUnitThicknessOffset, finalizeGeometry } from '@khr3/cad/mesh';
import { stockChoice, stockClamp, stockMax, stockMin } from '../../cad/solidRecorder.ts';
import {
  computeCabHeaderMetrics,
  computeTruckSlicePlanes,
  type HullBodyKind,
  type SlicePlaneShapeContext,
  type TruckSlicePlanes,
  type TruckSpec,
} from './truckSpec.ts';
import type { ArchetypeSpec, VehicleLoadout } from './vehicleSpecs.ts';
import { VEHICLE_GAUGE } from './specs/types.ts';

export const BUMPER_DEPTH_M = 0.11;
type BumperId = 'bumper_front' | 'bumper_rear';
type HullTriangle = [number, number, number];

export interface MasterHullFrame {
  wheelRadius: number;
  wheelWidth: number;
  hubY: number;
  contactY: number;
  floorY: number;
  ySill: number;
  beltY: number;
  roofY: number;
  yNoseBelt: number;
  yRearBelt: number;
  zRearTop: number;
  zRoofFront: number;
  zRoofRear: number;
  xRoofOut: number;
  xWellIn: number;
  bedFloorY: number;
}

export interface MasterHullOptions extends Partial<MasterHullFrame> {
  moonroof?: boolean;
  roofCrownM?: number;
  shoulderRadiusM?: number;
}

export function resolveFrame(spec: TruckSpec, options: MasterHullOptions): MasterHullFrame {
  const wheelRadius = options.wheelRadius ?? 0.36;
  const wheelWidth = options.wheelWidth ?? 0.24;
  const hubY = options.hubY ?? -wheelRadius;
  const contactY = options.contactY ?? -2 * wheelRadius;
  const floorY = options.floorY ?? contactY + spec.chassisBottomY;
  const ySill = options.ySill ?? floorY + 3 * spec.panelThicknessM;
  const archCrownY = hubY + wheelRadius + 0.02;
  const beltY = options.beltY ?? stockMax(
    contactY + spec.beltlineY,
    archCrownY + 2 * spec.panelThicknessM,
    ySill + 13 * spec.panelThicknessM,
  );
  const roofY = options.roofY ?? stockMax(contactY + spec.roofY, beltY + 13 * spec.panelThicknessM);
  const shapeCtx: SlicePlaneShapeContext = {
    roofCrownM: options.roofCrownM,
    shoulderRadiusM: options.shoulderRadiusM,
    wheelRadius,
    ySill,
    beltY,
    roofY,
    xRoofOut: options.xRoofOut,
  };
  const planes = computeTruckSlicePlanes(spec, shapeCtx);
  const hoodRun = planes.zFront - planes.zCowl;
  const yNoseBelt = options.yNoseBelt ?? stockMax(
    ySill + 8 * spec.panelThicknessM,
    archCrownY + 2 * spec.panelThicknessM,
    beltY - hoodRun * Math.tan(THREE.MathUtils.degToRad(spec.hoodSlopeDeg)),
  );
  const yRearBelt = options.yRearBelt ?? beltY;
  const greenhouseH = roofY - beltY;
  const windshieldRun = stockClamp(
    greenhouseH / Math.tan(THREE.MathUtils.degToRad(stockClamp(spec.windshieldDeg, 22, 82))),
    0.12,
    stockMax(0.12, stockMin(spec.cabLenM * 0.46, (planes.zCowl - planes.zDoorRear) - 0.12)),
  );
  const backlightRun = spec.backlightDeg >= 89.999 ? 0 : stockClamp(
    greenhouseH / Math.tan(THREE.MathUtils.degToRad(stockClamp(spec.backlightDeg, 20, 90))),
    0.06,
    spec.cabLenM * 0.42,
  );
  // Windshield pillar must stay ahead of the front door's rear edge (positive door-frame width).
  const zRoofFront = stockClamp(
    options.zRoofFront ?? planes.zCowl - windshieldRun,
    stockMin(planes.zDoorRear + 0.22, planes.zCowl - 0.12),
    planes.zCowl - 0.12,
  );
  // The roof must always reach back past the last door's rear edge (positive C-pillar width),
  // otherwise shallow backlight angles fold the door corner / cab side into a bow-tie.
  const zLastDoorRear = planes.zRearDoorRear ?? planes.zDoorRear;
  const minCPillarZ = spec.id === 'pickup-2door' && !spec.rearDoors
    ? stockMin(0.05, computeCabHeaderMetrics(spec, shapeCtx).cabHeaderHeightM)
    : 0.05;
  const zRoofRear = stockMin(
    options.zRoofRear ?? stockMin(zRoofFront - 0.24, planes.zCabBack + backlightRun),
    zLastDoorRear - minCPillarZ,
  );
  const halfW = spec.widthM * 0.5;
  const xRoofOut = options.xRoofOut ?? stockMax(
    0.28,
    halfW - greenhouseH * Math.tan(THREE.MathUtils.degToRad(spec.tumblehomeDeg)),
  );
  const tireInboardLimit = stockMax(0.14, (spec.trackM === undefined ? halfW - wheelWidth * 0.92 : (spec.trackM - wheelWidth) / 2) - 0.012);
  const xWellIn = options.xWellIn ?? stockMin(
    tireInboardLimit,
    stockMax(0.16, stockMin(planes.xSeam - 0.02, halfW - wheelWidth - 0.03)),
  );
  const maxTailRun = stockMax(0, planes.zCabBack - planes.zRear - 0.12);
  const tailRun = stockClamp(
    (yRearBelt - ySill) * Math.tan(THREE.MathUtils.degToRad(spec.tailgateRakeDeg)),
    0,
    maxTailRun,
  );
  return {
    wheelRadius,
    wheelWidth,
    hubY,
    contactY,
    floorY,
    ySill,
    beltY,
    roofY,
    yNoseBelt: stockMin(yNoseBelt, beltY),
    yRearBelt,
    zRearTop: options.zRearTop ?? planes.zRear + tailRun,
    zRoofFront,
    zRoofRear,
    xRoofOut,
    xWellIn,
    bedFloorY: options.bedFloorY ?? floorY + spec.bedFloorAboveChassisM,
  };
}

/**
 * Parametric, topologically-connected pickup hull.
 *
 * The body is ONE indexed surface built on a (station × row) grid straight from the spec.
 * Every vertex exists exactly once; panels are face subsets of that surface; seams are grid
 * lines placed exactly at the spec's slice planes. Nothing is sliced, welded, or deduplicated
 * by distance afterward, so two panels can never own coincident copies of the same surface.
 *
 * Thickening uses one mitered inward offset per shared vertex, so adjacent panels also share
 * their inner vertices. At a seam the two panels' jamb walls are the same quad with opposite
 * winding (enclosed, never visible) — not two same-facing coplanar faces.
 */

export type HullPanelId =
  | BumperId | 'nose' | 'hood' | 'fender_fl' | 'fender_fr' | 'rocker_l' | 'rocker_r'
  | 'cab' | 'door_fl' | 'door_fr' | 'door_rl' | 'door_rr'
  | 'bed_l' | 'bed_r' | 'rear_quarter_l' | 'rear_quarter_r' | 'trunk' | 'liftgate' | 'tail_corner_l' | 'tail_corner_r' | 'tailgate'
  | 'windshield' | 'backlight' | 'glass_door_fl' | 'glass_door_fr' | 'glass_door_rl' | 'glass_door_rr' | 'glass_quarter_l' | 'glass_quarter_r';

export const HULL_GLASS_IDS: ReadonlySet<HullPanelId> = new Set<HullPanelId>([
  'windshield', 'backlight', 'glass_door_fl', 'glass_door_fr', 'glass_door_rl', 'glass_door_rr', 'glass_quarter_l', 'glass_quarter_r',
]);

/** The document surface that holds a car's hull faces. */
export const HULL_SURFACE = 'hull';

export interface IndexedHull {
  spec: TruckSpec;
  shape: HullShapeSpec;
  frame: MasterHullFrame;
  planes: TruckSlicePlanes;
  /** Shared vertex pool (outer skin). */
  positions: [number, number, number][];
  /** Outward-wound triangles, indices into `positions`. */
  triangles: [number, number, number][];
  /** Panel owning each triangle (same length as `triangles`). */
  faceTags: HullPanelId[];
  /** Inward offset per unit thickness, including the returns at door openings. */
  offsets: [number, number, number][];
  /** Outer face of each vertical roll-down pane in the chassis frame. */
  doorGlassX: Partial<Record<HullPanelId, number>>;
  /** Inboard closure faces used only once the solid beams separate from the outer skin. */
  bumperBacks: Record<BumperId, HullTriangle[]>;
  /** Radial wheel arches used to cut the lower body skin. */
  arches: readonly { cz: number; cy: number; r: number }[];
  /** Upper Z boundary of rear backlight glass (leaves a cab header band matching the side roof rail height). */
  zBacklightTop: number;
  /** Vertical height of the cab roof header band above the side doors (m). */
  cabHeaderHeightM: number;
  stations: number[];
  rows: { side: number; greenhouse: number; across: number; seamRow: number };
}

export interface PanelSolid {
  id: HullPanelId;
  /** Local vertex pool: outer vertices then their inner (offset) twins. */
  positions: [number, number, number][];
  /** Closed, consistently wound 2-manifold. */
  triangles: [number, number, number][];
  /** Global hull vertex id for each local vertex (inner twins encoded as -1 - id). */
  sourceIds: number[];
}

/** Named surface-shape parameters. Every field has a unit and a legal range (`HULL_SHAPE_RANGES`). */
export interface HullShapeSpec {
  /** Radial gap between tire and wheel-arch edge (m). */
  archClearanceM: number;
  /** Rounding radius where the side wall turns into the hood / roof / deck (m). */
  shoulderRadiusM: number;
  /** Hood centerline rise above its outer edge (m). */
  hoodCrownM: number;
  /** Roof centerline rise above its outer edge (m). */
  roofCrownM: number;
  /** Edge slope divided by the center-to-edge secant. 2 recovers the stock parabola. */
  crownSlope: number;
  /** Additional half-width at the center of the cabin, fading to zero at both ends. */
  waistBowM: number;
  /** Character (crease) line height as a fraction of sill→belt height (–). */
  characterLineY: number;
  /** How far the character line stands proud of the side (m). */
  characterLineDepthM: number;
  /** Vertical half-width of the character line (m). */
  characterLineWidthM: number;
  /** Outward wheel-arch flare at the arch lip (m). */
  flareOutM: number;
  /** Distance over which the flare blends back into the side (m). */
  flareRunM: number;
}

export const HULL_SHAPE_RANGES: { readonly [K in keyof HullShapeSpec]: readonly [number, number] } = {
  archClearanceM: [0.005, 0.08],
  // Lower bound > 0: the shoulder arc is what keeps the hood seam off the side wall.
  shoulderRadiusM: [0.01, 0.15],
  hoodCrownM: [0, 0.08],
  roofCrownM: [0, 0.08],
  crownSlope: [0, 3],
  waistBowM: [0, 0.08],
  characterLineY: [0.2, 0.95],
  characterLineDepthM: [0, 0.025],
  characterLineWidthM: [0.01, 0.15],
  flareOutM: [0, 0.08],
  flareRunM: [0.02, 0.4],
};

export const DEFAULT_HULL_SHAPE: HullShapeSpec = {
  archClearanceM: 0.022,
  shoulderRadiusM: 0.058,
  hoodCrownM: 0.028,
  roofCrownM: 0.024,
  crownSlope: 2,
  waistBowM: 0.014,
  characterLineY: 0.74,
  characterLineDepthM: 0.011,
  characterLineWidthM: 0.045,
  flareOutM: 0.022,
  flareRunM: 0.18,
};

export function resolveHullShape(over: Partial<HullShapeSpec> = {}): HullShapeSpec {
  const out = { ...DEFAULT_HULL_SHAPE };
  for (const k of Object.keys(HULL_SHAPE_RANGES) as (keyof HullShapeSpec)[]) {
    const [lo, hi] = HULL_SHAPE_RANGES[k];
    out[k] = stockClamp(over[k] ?? out[k], lo, hi);
  }
  return out;
}

export interface IndexedHullOptions extends MasterHullOptions {
  /** Mesh resolution only (1–4). Never changes the shape. */
  lod?: number;
  shape?: Partial<HullShapeSpec>;
}

/** Monotonic LOD 1..4 tessellation density (LOD 1 stays < 3k tris while preserving smooth section curvature). */
export function lodResolution(lod = 1) {
  const level = stockMax(1, stockMin(4, Math.round(lod)));
  if (level === 1) return { NS: 3, NW: 1, NG: 3, NA1: 2, NA2: 2, maxStepM: 0.50, archSegs: 6 };
  if (level === 2) return { NS: 5, NW: 2, NG: 4, NA1: 3, NA2: 3, maxStepM: 0.28, archSegs: 12 };
  if (level === 3) return { NS: 8, NW: 3, NG: 5, NA1: 4, NA2: 5, maxStepM: 0.16, archSegs: 16 };
  return { NS: 14, NW: 5, NG: 7, NA1: 6, NA2: 8, maxStepM: 0.09, archSegs: 24 };
}

/** Face normals within this angle count as one direction when mitering offsets. */
const NORMAL_MERGE_COS = Math.cos(THREE.MathUtils.degToRad(2));
/** Stations closer than this fraction of the nominal step merge into the seam station. */
const STATION_MERGE_FRACTION = 1 / 25;
/** Dense samples per profile curve before arc-length resampling. */
const DENSE = 48;
const lerp = THREE.MathUtils.lerp;

type P2 = [number, number];

/**
 * Resample a polyline into `n` segments. Spacing measure = arc length + turning angle × (length/π),
 * so bends (shoulder, crease) attract rows instead of relying on hand-placed spacings.
 */
/** min(a, b), rounded over a band of width `k` so it has no corner. */
function smoothMin(a: number, b: number, k: number): number {
  return (a + b - Math.hypot(a - b, k)) / 2;
}

function resample(poly: P2[], n: number): P2[] {
  let len = 0;
  for (let i = 1; i < poly.length; i++) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  const bendScale = len / Math.PI;
  const w = [0];
  // A segment that shrinks to nothing has no direction, so its turns fade out with its length.
  const settled = (d: number) => d / (d + 1e-6);
  for (let i = 1; i < poly.length; i++) {
    const ds = Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    let dth = 0;
    if (i >= 2) {
      const dsPrev = Math.hypot(poly[i - 1][0] - poly[i - 2][0], poly[i - 1][1] - poly[i - 2][1]);
      const a1 = Math.atan2(poly[i - 1][1] - poly[i - 2][1], poly[i - 1][0] - poly[i - 2][0]);
      const a2 = Math.atan2(poly[i][1] - poly[i - 1][1], poly[i][0] - poly[i - 1][0]);
      // A smooth absolute value, so rows don't jump where the curve changes which way it bends.
      const turn = Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1));
      dth = (Math.hypot(turn, 1e-3) - 1e-3) * settled(ds) * settled(dsPrev);
    }
    w.push(w[i - 1] + ds + dth * bendScale);
  }
  const total = w[w.length - 1];
  const out: P2[] = [poly[0]];
  let j = 1;
  for (let k = 1; k < n; k++) {
    const target = (total * k) / n;
    while (j < w.length - 1 && w[j] < target) j++;
    // A row stays on the segment the stock drawing put it on, so it moves smoothly with the dimensions.
    const seg = stockChoice(j);
    const span = w[seg] - w[seg - 1];
    const f = span > 0 ? (target - w[seg - 1]) / span : 0;
    out.push([lerp(poly[seg - 1][0], poly[seg][0], f), lerp(poly[seg - 1][1], poly[seg][1], f)]);
  }
  out.push(poly[poly.length - 1]);
  return out;
}

interface Station { z: number; prio: number }

/**
 * The grid's stations. Which requirements survive merging, in what order, and how many stations
 * subdivide each gap come from the stock drawing, so the grid keeps its topology as dimensions move.
 */
function buildStations(
  required: Station[],
  zRear: number,
  zRearTop: number,
  zFront: number,
  maxStep: number,
  minGap: number,
): number[] {
  const order = required.map((s, i) => ({ s, i }))
    .filter(({ s }) => s.z > zRearTop + minGap && s.z <= zFront)
    .sort((a, b) => a.s.z - b.s.z);
  // Merge near-coincident requirements, keeping the higher-priority (seam) station.
  // Never drop a seam station (prio >= 2) if the previous one is also a seam.
  const merged: { s: Station; i: number }[] = [];
  for (const entry of order) {
    const last = merged[merged.length - 1];
    if (last && entry.s.z - last.s.z < minGap && !(entry.s.prio >= 2 && last.s.prio >= 2)) {
      if (entry.s.prio > last.s.prio) merged[merged.length - 1] = entry;
      continue;
    }
    merged.push(entry);
  }
  if (merged.length === 0 || merged[merged.length - 1].s.z < zFront) merged.push({ s: { z: zFront, prio: 3 }, i: -1 });
  let prev = zRearTop;
  // The plan is the stock drawing's, so this count only runs plain arithmetic.
  const counts = merged.map(({ s }) => { const n = Math.max(1, Math.ceil((s.z - prev) / maxStep)); prev = s.z; return n; });
  const plan = stockChoice({ kept: merged.map(m => m.i), counts });
  const out = [zRear];
  prev = zRearTop;
  plan.kept.forEach((i, k) => {
    const z = i < 0 ? zFront : required[i]!.z;
    const n = plan.counts[k]!;
    for (let step = 1; step < n; step++) out.push(lerp(prev, z, step / n));
    out.push(z);
    prev = z;
  });
  // Stations that cross would fold the hull, which the stock plan cannot draw.
  if (out.some((z, i) => i > 0 && !(z > out[i - 1]!))) throw new RangeError('These dimensions move hull seams across each other');
  return out;
}

export function archetypeSpecToTruckSpec(
  spec: ArchetypeSpec,
  loadout: Partial<Pick<VehicleLoadout, 'fourDoor' | 'wheelbaseScale' | 'trackScale' | 'trackM'>> = {},
): TruckSpec {
  const wb = loadout.wheelbaseScale ?? 1;
  const ts = loadout.trackScale ?? 1;
  let bodyKind: HullBodyKind = 'pickup';
  let id: TruckSpec['id'] = 'pickup-2door';
  let doorLenFractionOfCab = 0.72;
  let rearDoors = false;
  let rearDoorLenFractionOfCab: number | undefined;

  if (spec.id === 'pickup-ext') {
    id = 'pickup-ext-cab';
    rearDoors = Boolean(loadout.fourDoor);
    doorLenFractionOfCab = rearDoors ? 0.56 : 0.62;
    rearDoorLenFractionOfCab = 0.26;
  } else if (spec.id === 'car-2door-trunk') {
    bodyKind = 'coupe';
    id = 'car-2door-trunk';
    doorLenFractionOfCab = 0.62;
  } else if (spec.id === 'car-4door-trunk') {
    bodyKind = 'sedan';
    id = 'car-4door-trunk';
    doorLenFractionOfCab = 0.44;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.44;
  } else if (spec.id === 'minivan') {
    bodyKind = 'minivan';
    id = 'minivan';
    doorLenFractionOfCab = 0.30;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.36;
  } else if (spec.id === 'suv-4door') {
    bodyKind = 'suv';
    id = 'suv-4door';
    doorLenFractionOfCab = 0.31;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.29;
  }

  return {
    id,
    bodyKind,
    label: spec.label,
    shortLabel: spec.shortLabel,
    lengthM: spec.lengthM * wb,
    widthM: spec.widthM * ts,
    ...(loadout.trackM !== undefined && { trackM: loadout.trackM }),
    chassisBottomY: spec.chassisBottomY,
    beltlineY: spec.beltlineY,
    roofY: spec.roofY,
    hoodLenM: spec.hoodLenM * wb,
    cabLenM: spec.cabLenM * wb,
    bedLenM: spec.rearLenM * wb,
    doorLenFractionOfCab,
    ...(rearDoors ? { rearDoors: true, rearDoorLenFractionOfCab } : {}),
    tailCornerLenM: stockMin(0.22 * wb, stockMax(0.08, spec.rearLenM * wb * 0.4)),
    hoodSeamInsetM: 0.14,
    bedFloorAboveChassisM: 0.062,
    bedWallThicknessM: 0.06,
    tailgateRakeDeg: spec.tailRakeDeg,
    hoodSlopeDeg: spec.hoodSlopeDeg,
    windshieldDeg: spec.windshieldDeg,
    backlightDeg: spec.backlightDeg,
    tumblehomeDeg: spec.tumblehomeDeg,
    approachDeg: spec.approachDeg,
    departureDeg: spec.departureDeg,
    noseTaperRatio: spec.noseTaperRatio,
    tailTaperRatio: spec.tailTaperRatio,
    rockerTuckM: spec.rockerTuckM,
    frontAxleZ: spec.axleZList[0] * wb,
    rearAxleZ: spec.axleZList[spec.axleZList.length - 1] * wb,
    panelThicknessM: 0.02,
    baseMassKg: spec.baseMassKg,
    engineHp: spec.engineHp,
  };
}

export interface HullSkinEvaluator {
  xBeltAt: (z: number) => number;
  xSeamAt: (z: number) => number;
  beltAt: (z: number) => number;
  xOutAt: (z: number, y: number) => number;
  bottomAt: (z: number) => number;
  flareAt: (z: number, y: number) => number;
  creaseAt: (z: number, y: number) => number;
  wallXAt: (z: number, y: number) => number;
  crownAt: (z: number) => number;
  topAt: (z: number) => number;
}

/**
 * Shared continuous outer-skin evaluator used identically by `buildIndexedHull` and
 * `createHullSurface` so interior bulkheads, dashboards, mirrors, and roll-down windows
 * query the exact same surface equations as the tessellated hull panels.
 */
export function createHullSkinEvaluator(
  spec: TruckSpec,
  shape: HullShapeSpec,
  frame: MasterHullFrame,
  planes: Pick<TruckSlicePlanes, 'zFront' | 'zCowl' | 'zCabBack' | 'zRear' | 'xSeam'>,
  arches: readonly { cz: number; cy: number; r: number }[],
): HullSkinEvaluator {
  const bodyKind: HullBodyKind = spec.bodyKind ?? 'pickup';
  const minSkinBandM = 2 * spec.panelThicknessM;
  const halfW = spec.widthM * 0.5;
  const mid = (planes.zCowl + planes.zCabBack) / 2;
  const xNoseOut = stockMax(0.28, halfW * (1 - stockClamp(spec.noseTaperRatio, 0, 0.35)));
  const xTailOut = stockMax(0.28, halfW * (1 - stockClamp(spec.tailTaperRatio, 0, 0.35)));
  // One longitudinal construction curve. The bow crosses every panel without
  // restarting at a jamb. Both tapers start with zero derivative at the cab
  // and retain the original 1.65 end slope relative to their secants.
  const xBeltAt = (z: number): number => {
    const front = stockChoice(z >= mid);
    const end = front ? planes.zFront : planes.zRear;
    const join = front ? planes.zCowl : planes.zCabBack;
    const tip = front ? xNoseOut : xTailOut;
    const t = stockClamp((z - mid) / (end - mid), 0, 1);
    const u = stockClamp((z - join) / (end - join), 0, 1);
    const bow = shape.waistBowM * Math.cos(t * Math.PI / 2);
    return halfW + bow - crownDrop(halfW - tip + bow, u, 1.65);
  };
  const xSeamAt = (z: number): number => planes.xSeam * (xBeltAt(z) / stockMax(0.2, halfW));
  const beltAt = (z: number): number => {
    const zone = stockChoice(z >= planes.zCowl ? 1 : z <= planes.zCabBack ? -1 : 0);
    if (zone > 0) return lerp(frame.beltY, frame.yNoseBelt, stockClamp((z - planes.zCowl) / stockMax(0.05, planes.zFront - planes.zCowl), 0, 1));
    if (zone < 0) return lerp(frame.beltY, frame.yRearBelt, stockClamp((planes.zCabBack - z) / stockMax(0.05, planes.zCabBack - frame.zRearTop), 0, 1));
    return frame.beltY;
  };
  const xOutAt = (z: number, y: number): number => {
    const xb = xBeltAt(z);
    if (stockChoice(y <= frame.beltY)) {
      const tt = stockClamp((y - frame.ySill) / stockMax(0.05, beltAt(z) - frame.ySill), 0, 1);
      const belly = 0.014 * Math.sin(Math.PI * tt);
      return xb - spec.rockerTuckM * (1 - tt) * (1 - 0.35 * tt) + belly;
    }
    const tt = stockClamp((y - frame.beltY) / stockMax(0.05, frame.roofY - frame.beltY), 0, 1);
    return xb + (frame.xRoofOut - halfW) * tt;
  };
  const bottomAt = (z: number): number => {
    let y = frame.ySill;
    for (const a of arches) {
      const dz = z - a.cz;
      // Past the arch's edge the pinned branch keeps the arch's lowest value, so the bottom stays a number.
      if (stockChoice(Math.abs(dz) < a.r)) y = stockMax(y, a.cy + Math.sqrt(Math.max(0, a.r * a.r - dz * dz)));
    }
    return stockMin(y, beltAt(z) - minSkinBandM);
  };
  // A raised cosine is flat at both ends, so the band edge is smooth and keeps no stock branch.
  const falloff = (d: number, run: number): number =>
    d <= 0 ? 1 : d >= run ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / run));
  const flareAt = (z: number, y: number): number => {
    let g = 0;
    for (const a of arches) {
      g = stockMax(g, falloff(Math.abs(z - a.cz) - a.r, shape.flareRunM) * falloff(y - (a.cy + a.r), shape.flareRunM));
    }
    return shape.flareOutM * g;
  };
  const creaseAt = (z: number, y: number): number => {
    const yc = frame.ySill + shape.characterLineY * (beltAt(z) - frame.ySill);
    const u = (y - yc) / shape.characterLineWidthM;
    return shape.characterLineDepthM * Math.exp(-u * u);
  };
  // At a wheel cut the lower rows converge. Fade the character line and
  // rocker curvature into a ruled section so the short diagonals stay planar.
  const wallXAt = (z: number, y: number): number => {
    const x = xOutAt(z, y);
    if (stockChoice(y > frame.beltY)) return x + creaseAt(z, y) + flareAt(z, y);
    let blend = 0;
    for (const a of arches) blend = stockMax(blend, falloff(Math.abs(z - a.cz) - a.r, shape.flareRunM));
    const t = stockClamp((frame.beltY - y) / stockMax(0.05, frame.beltY - frame.ySill), 0, 1);
    const section = xBeltAt(z) - spec.rockerTuckM * 0.5 * t;
    return lerp(x + creaseAt(z, y), section, blend) + flareAt(z, y);
  };

  const rearDeckCrown = bodyKind === 'pickup' ? 0 : shape.hoodCrownM * 0.65;
  const crownAt = (z: number): number => {
    const zone = stockChoice(z >= planes.zCowl ? 0 : z >= frame.zRoofFront ? 1 : z >= frame.zRoofRear ? 2 : z > planes.zCabBack ? 3 : 4);
    if (zone === 0) return shape.hoodCrownM;
    if (zone === 1) return lerp(shape.roofCrownM, shape.hoodCrownM, (z - frame.zRoofFront) / stockMax(0.05, planes.zCowl - frame.zRoofFront));
    if (zone === 2) return shape.roofCrownM;
    if (zone === 3) return lerp(rearDeckCrown, shape.roofCrownM, (z - planes.zCabBack) / stockMax(0.05, frame.zRoofRear - planes.zCabBack));
    return rearDeckCrown;
  };
  const topAt = (z: number): number => {
    const zone = stockChoice(z >= frame.zRoofRear && z <= frame.zRoofFront ? 0 : z > frame.zRoofFront && z < planes.zCowl ? 1
      : z > planes.zCabBack && z < frame.zRoofRear ? 2 : 3);
    if (zone === 0) return frame.roofY;
    if (zone === 1) return lerp(frame.roofY, frame.beltY, (z - frame.zRoofFront) / stockMax(1e-6, planes.zCowl - frame.zRoofFront));
    if (zone === 2) return lerp(frame.beltY, frame.roofY, (z - planes.zCabBack) / stockMax(1e-6, frame.zRoofRear - planes.zCabBack));
    return beltAt(z);
  };

  return { xBeltAt, xSeamAt, beltAt, xOutAt, bottomAt, flareAt, creaseAt, wallXAt, crownAt, topAt };
}

// Cubic Hermite section. A flat center tangent makes reflection C1.
// The bounded edge derivative keeps the entire crown monotone.
export function crownDrop(height: number, u: number, slope: number) {
  return slope === 2 ? height * u * u : height * u * u * (3 - slope + (slope - 2) * u);
}

export function crownSection(skin: HullSkinEvaluator, shape: HullShapeSpec, z: number) {
  const bottom = skin.bottomAt(z), top = skin.topAt(z);
  const height = stockMin(skin.crownAt(z), 0.25 * (top - bottom));
  const edge = top - height;
  const radius = stockMin(shape.shoulderRadiusM, 0.5 * (edge - bottom), 0.5 * skin.wallXAt(z, edge));
  const wallTop = edge - radius;
  const wallX = skin.wallXAt(z, wallTop);
  const width = stockMax(0.08, wallX - radius);
  const at = (x: number) => top - crownDrop(height, x / width, shape.crownSlope);

  // Walk up the wall and inward to the crown. Keep the quarter-circle footprint,
  // but rotate its Bézier handles to the actual one-sided tangents at both ends.
  const dy = 1e-6;
  const lean = (wallX - skin.wallXAt(z, wallTop - dy)) / dy;
  const rise = height * shape.crownSlope / width;
  const handle = radius * (4 / 3) * Math.tan(Math.PI / 8);
  const a = handle / Math.hypot(1, lean), b = handle / Math.hypot(1, rise);
  const shoulder = new THREE.CubicBezierCurve(
    new THREE.Vector2(wallX, wallTop),
    new THREE.Vector2(wallX + lean * a, wallTop + a),
    new THREE.Vector2(width + b, edge - rise * b),
    new THREE.Vector2(width, edge),
  );
  // The shoulder is monotone in Y even with a horizontal tangent at the crown.
  // Bulkheads and clearances must follow the same curve as the outer shell.
  const outerHalfWAt = (y: number) => {
    const zone = stockChoice(y <= wallTop ? 0 : y === edge ? 1 : y > edge ? (y >= top ? 2 : 3) : 4);
    if (zone === 0) return skin.wallXAt(z, y);
    if (zone === 1) return width;
    if (zone === 2 || zone === 3) {
      if (zone === 2) return 0;
      let lo = 0, hi = width;
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        if (at(mid) > y) lo = mid;
        else hi = mid;
      }
      return lo;
    }
    let lo = 0, hi = 1;
    const point = new THREE.Vector2();
    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2;
      if (shoulder.getPoint(mid, point).y < y) lo = mid;
      else hi = mid;
    }
    return point.x;
  };
  return { edge, radius, width, height, at, wallTop, shoulder, outerHalfWAt };
}

export function buildIndexedHull(spec: TruckSpec, options: IndexedHullOptions = {}): IndexedHull {
  const bodyKind: HullBodyKind = spec.bodyKind ?? 'pickup';
  const { NS, NW, NG, NA1, NA2, maxStepM: maxStep, archSegs } = lodResolution(options.lod);
  const shape = resolveHullShape(options.shape);
  const frame = resolveFrame(spec, {
    ...options,
    roofCrownM: shape.roofCrownM,
    shoulderRadiusM: shape.shoulderRadiusM,
  });
  const shapeCtx = {
    roofCrownM: shape.roofCrownM,
    shoulderRadiusM: shape.shoulderRadiusM,
    wheelRadius: frame.wheelRadius,
    ySill: frame.ySill,
    beltY: frame.beltY,
    roofY: frame.roofY,
  };
  const basePlanes = computeTruckSlicePlanes(spec, shapeCtx);
  // Circumscribe the polygonal arch around the circular clearance radius so chords clear round tires at every LOD.
  const archR = (frame.wheelRadius + shape.archClearanceM) / Math.cos(Math.PI / (2 * archSegs));
  const arches = [
    { cz: spec.rearAxleZ, cy: frame.hubY, r: archR },
    { cz: spec.frontAxleZ, cy: frame.hubY, r: archR },
  ].filter((a) => stockChoice(frame.ySill < a.cy + a.r));

  // ---- Shared outer-skin profile evaluator ----
  const skin = createHullSkinEvaluator(
    spec,
    shape,
    frame,
    basePlanes,
    arches,
  );

  // Match rear cab CHMSL header height and 2-door pickup B-pillar width to the exact side roof header height above the door.
  const { xBeltAt, xSeamAt, beltAt, bottomAt, wallXAt, topAt } = skin;
  const yWallTopRoof = crownSection(skin, shape, frame.zRoofRear).wallTop;
  const cabHeaderHeightM = (frame.roofY - yWallTopRoof);

  const blSpanZ = frame.zRoofRear - basePlanes.zCabBack;
  const ghSpanFull = stockMax(0.05, frame.roofY - frame.beltY);
  const rawBacklightTopZ =
    stockChoice(blSpanZ > 0.012 && yWallTopRoof > frame.beltY + 0.04)
      ? (lerp(basePlanes.zCabBack, frame.zRoofRear, stockClamp((yWallTopRoof - frame.beltY) / ghSpanFull, 0.15, 0.995)))
      : frame.zRoofRear;
  const zBacklightTop =
    stockChoice(frame.zRoofRear - rawBacklightTopZ >= 0.001 && rawBacklightTopZ - basePlanes.zCabBack >= 0.015)
      ? rawBacklightTopZ
      : frame.zRoofRear;

  const zDoorRearAligned =
    spec.id === 'pickup-2door' && !spec.rearDoors
      ? (
          stockClamp(
            frame.zRoofRear + cabHeaderHeightM,
            basePlanes.zCabBack + cabHeaderHeightM,
            basePlanes.zCowl - 0.36,
          )
        )
      : basePlanes.zDoorRear;
  const planes: TruckSlicePlanes = { ...basePlanes, zDoorRear: zDoorRearAligned };
  const tailRun = frame.zRearTop - planes.zRear;
  const rearZAt = (y: number): number => planes.zRear + tailRun * stockClamp((y - frame.ySill) / stockMax(0.1, frame.yRearBelt - frame.ySill), 0, 1);

  // ---- Stations: every seam plane & window-frame pillar is an exact grid line ----
  const frameW = 0.055;
  const wsSpanZ = stockMax(0.08, planes.zCowl - frame.zRoofFront);
  const ghFullH = stockMax(0.12, frame.roofY - frame.beltY);
  // Place front door window corner along the slanted A-pillar where vertical opening clears frame bars,
  // so the door window forms a clean automotive trapezoid parallel to the A-pillar (no solid red wedge).
  const minAbarDropZ = stockMax(frameW, ((shape.shoulderRadiusM + 0.095) / ghFullH) * wsSpanZ);
  const zFrontWinRear = planes.zDoorRear + frameW;
  const zFrontWinFront = planes.zCowl - minAbarDropZ;
  const zRearWinFront = planes.zRearDoorRear !== undefined ? planes.zDoorRear - frameW : undefined;
  const zRearWinRear = planes.zRearDoorRear !== undefined ? planes.zRearDoorRear + frameW : undefined;
  const quarterAnchorZ = planes.zRearDoorRear ?? planes.zDoorRear;
  const zQuarterRear = stockMax(planes.zCabBack + frameW, frame.zRoofRear + 0.02);
  const zQuarterFront = quarterAnchorZ - frameW;
  const hasQuarterGlass =
    (bodyKind === 'coupe' || bodyKind === 'minivan' || bodyKind === 'suv' || (spec.id === 'pickup-ext-cab' && !spec.rearDoors)) &&
    stockChoice(zQuarterFront - zQuarterRear > 0.10);
  const hasFrontWindow = stockChoice(zFrontWinFront - zFrontWinRear > 0.14);
  const hasRearWindow = zRearWinFront !== undefined && zRearWinRear !== undefined && stockChoice(zRearWinFront - zRearWinRear > 0.10);

  const seamStations: number[] = [
    planes.zTailCorner, planes.zCabBack, planes.zCowl, frame.zRoofFront, frame.zRoofRear,
    ...(stockChoice(zBacklightTop < frame.zRoofRear - 1e-4) ? [zBacklightTop] : []),
    ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
    planes.zDoorRear, // Both jambs use the same station and the same mitered vertex offsets.
  ];
  const frameStations: number[] = [
    ...(hasFrontWindow ? [zFrontWinRear, zFrontWinFront] : []),
    ...(hasRearWindow ? [zRearWinRear!, zRearWinFront!] : []),
    ...(hasQuarterGlass ? [zQuarterRear, zQuarterFront] : []),
  ];
  const required: Station[] = [
    ...seamStations.map((z) => ({ z, prio: 3 })),
    ...frameStations.map((z) => ({ z, prio: 2 })),
  ];
  for (const a of arches) {
    for (let k = 0; k <= archSegs; k++) required.push({ z: a.cz + a.r * Math.cos((Math.PI * k) / archSegs), prio: 1 });
    // The flare fades out over a fixed run beyond the arch. Stations at its ends keep every
    // station inside the band at its place in the band as the body grows.
    for (const sign of [-1, 1]) required.push({ z: a.cz + sign * (a.r + shape.flareRunM), prio: 1 });
  }
  const stations = buildStations(required, planes.zRear, frame.zRearTop, planes.zFront, maxStep, maxStep * STATION_MERGE_FRACTION);

  // ---- Vertices: one per (station, row, side); collapsed greenhouse rows alias the belt vertex ----
  const R = NS + 1 + NG + NA1 + NA2; // rows per half-section, last row is the centerline
  const seamRow = NS + NG + NA1;
  const positions: [number, number, number][] = [];
  const idx: number[][][] = [[], []]; // idx[side][station][row], side 0 = +x (left), 1 = -x (right)
  const greenhouseStations: boolean[] = [];
  for (let s = 0; s < stations.length; s++) {
    const zs = stations[s];
    const isRearEnd = s === 0;
    const half: [number, number, number][] = [];
    const yBot = bottomAt(zs), yBelt = beltAt(zs), yTop = topAt(zs);
    // Section curve (half, +x): wall → shoulder → crowned top → centerline.
    const { wallTop: yWallTop, width: xInner, at: crownY, shoulder } = crownSection(skin, shape, zs);
    const hasGreenhouse = stockChoice(yWallTop > yBelt);
    greenhouseStations.push(hasGreenhouse);
    const wallPoly = (y0: number, y1: number): P2[] =>
      Array.from({ length: DENSE + 1 }, (_, i) => { const y = lerp(y0, y1, i / DENSE); return [wallXAt(zs, y), y]; });
    // The seam tapers with the nose and tail and stays inside the shoulder. A smooth minimum keeps
    // the crown run between them from closing up or turning back where the two cross.
    const xSeamEff = smoothMin(xSeamAt(zs), xInner, 0.01);

    const crownPoly = (xa: number, xb: number): P2[] =>
      Array.from({ length: DENSE + 1 }, (_, i) => { const x = lerp(xa, xb, i / DENSE); return [x, crownY(x)]; });
    const arcPoly: P2[] = shoulder.getPoints(DENSE).map(p => [p.x, p.y]);
    // Keep lower side rows strictly on [yBot, min(yBelt, yWallTop)] across every station
    // so horizontal panel rows meet at the exact same Y across fender↔door↔cab↔bed seams.
    const ySideTop = stockMin(yBelt, yWallTop);
    const sideRows = resample(wallPoly(yBot, ySideTop), NS);
    const greenRows: P2[] = hasGreenhouse
      ? (() => {
          const ghSpan = yWallTop - yBelt;
          const barH = stockMin(0.042, ghSpan * 0.2);
          const yWinBot = yBelt + barH;
          const yWinTop = yWallTop - barH;
          const sillRow: P2 = [wallXAt(zs, yWinBot), yWinBot];
          const winRows = resample(wallPoly(yWinBot, yWinTop), NW).slice(1);
          const headRow: P2 = [wallXAt(zs, yWallTop), yWallTop];
          return [sillRow, ...winRows, headRow];
        })()
      : Array.from({ length: NG }, () => [wallXAt(zs, yWallTop), yWallTop] as P2);
    const outerTop = stockChoice(xSeamEff < xInner) ? [...arcPoly, ...crownPoly(xInner, xSeamEff).slice(1)] : arcPoly;
    const outerRows = resample(outerTop, NA1).slice(1);
    const innerRows = resample(crownPoly(xSeamEff, 0), NA2).slice(1);
    innerRows[innerRows.length - 1] = [0, yTop];
    const isFrontEnd = s === stations.length - 1;
    for (const [x, y] of [...sideRows, ...greenRows, ...outerRows, ...innerRows]) {
      const xRef = stockMax(0.2, xBeltAt(zs));
      const u = stockClamp(x / xRef, 0, 1);
      const endBow = isRearEnd ? -0.022 * (1 - u * u) : isFrontEnd ? 0.028 * (1 - u * u) : 0;
      half.push([(x), (y), ((isRearEnd ? rearZAt(y) : zs) + endBow)]);
    }

    for (let side = 0; side < 2; side++) {
      const row: number[] = [];
      for (let r = 0; r < R; r++) {
        if (!hasGreenhouse && r > NS && r < NS + NG) { row.push(row[NS]); continue; }
        if (!hasGreenhouse && r === NS + NG && stockChoice(Math.abs(yWallTop - ySideTop) < 1e-4)) { row.push(row[NS]); continue; }
        if (side === 1 && r === R - 1) { row.push(idx[0][s][r]); continue; }
        const [x, y, z] = half[r];
        row.push(positions.push([side === 0 ? x : -x, y, z]) - 1);
      }
      idx[side][s] = row;
    }
  }

  // ---- Faces ----
  const triangles: [number, number, number][] = [];
  const faceTags: HullPanelId[] = [];
  const pushTri = (a: number, b: number, c: number, tag: HullPanelId): void => {
    if (a === b || b === c || a === c) return; // exact topological collapse, no epsilon
    triangles.push([a, b, c]);
    faceTags.push(tag);
  };
  const tagFor = (zm: number, r: number, side: 0 | 1, station: number): HullPanelId | null => {
    const L = side === 0;
    const sideBand = r < NS;
    // Use `||` so the tapered front door wedge meeting `zCowl` (where `greenhouseStations[sCowl]` is false)
    // stays classified as front door instead of falling through to yellow `'cab'`.
    const greenBand = r >= NS && r < NS + NG && (greenhouseStations[station] || greenhouseStations[station + 1]);
    // Interior glass rows exclude the lower sill bar (`r === NS`), upper header bar (`r === NS + NG - 1`),
    // and any degenerate cowl/rear wedge where one end has collapsed greenhouse rows.
    const greenFullQuad = greenBand && greenhouseStations[station] && greenhouseStations[station + 1];
    const greenGlass = greenFullQuad && r > NS && r < NS + NG - 1;
    const outer = r < seamRow;
    if (zm > planes.zCowl) return outer ? (L ? 'fender_fl' : 'fender_fr') : 'hood';
    if (zm > planes.zCabBack) {
      const doorBand = sideBand || (greenBand && zm < planes.zCowl);
      const inside = r >= seamRow; // inboard of the pillars
      if (inside && zm > frame.zRoofFront) return 'windshield';
      if (inside && zm < zBacklightTop) return 'backlight';
      if (inside && zm < frame.zRoofRear) return bodyKind === 'minivan' || bodyKind === 'suv' ? 'liftgate' : 'cab';
      // Door glass is framed on all 4 sides by painted stiles + lower sill bar + upper header bar.
      if (greenBand && zm > planes.zDoorRear) {
        if (greenGlass && hasFrontWindow && zm > zFrontWinRear && zm < zFrontWinFront) {
          return L ? 'glass_door_fl' : 'glass_door_fr';
        }
        return L ? 'door_fl' : 'door_fr';
      }
      if (greenBand && planes.zRearDoorRear !== undefined && zm > planes.zRearDoorRear) {
        if (greenGlass && hasRearWindow && zm > zRearWinRear! && zm < zRearWinFront!) {
          return L ? 'glass_door_rl' : 'glass_door_rr';
        }
        return L ? 'door_rl' : 'door_rr';
      }
      if (hasQuarterGlass && greenGlass && zm > zQuarterRear && zm < zQuarterFront) {
        return L ? 'glass_quarter_l' : 'glass_quarter_r';
      }
      if (doorBand && zm > planes.zDoorRear) return L ? 'door_fl' : 'door_fr';
      if (doorBand && planes.zRearDoorRear !== undefined && zm > planes.zRearDoorRear) return L ? 'door_rl' : 'door_rr';
      return 'cab';
    }
    if (bodyKind === 'pickup') {
      // Pickup bed is open on top: only the bed rails (outer) and tailgate/corners exist, no deck lid.
      if (!outer) return null;
      if (zm > planes.zTailCorner) return L ? 'bed_l' : 'bed_r';
      return L ? 'tail_corner_l' : 'tail_corner_r';
    }
    if (bodyKind === 'minivan' || bodyKind === 'suv') {
      return outer ? (L ? 'rear_quarter_l' : 'rear_quarter_r') : 'liftgate';
    }
    // Coupe / Sedan trunk deck behind cabin
    if (!outer) return 'trunk';
    if (zm > planes.zTailCorner) return L ? 'rear_quarter_l' : 'rear_quarter_r';
    return L ? 'tail_corner_l' : 'tail_corner_r';
  };
  const sideQuad = (side: 0 | 1, tag: HullPanelId, a: number, b: number, c: number, d: number): void => {
    // Row × station points outward on the left. Reverse winding on the right.
    if (side === 0) { pushTri(a, b, c, tag); pushTri(a, c, d, tag); }
    else { pushTri(a, c, b, tag); pushTri(a, d, c, tag); }
  };
  const rockerFeet = new Map<number, number>();
  const rockerFoot = (top: number): number => {
    const existing = rockerFeet.get(top);
    if (existing !== undefined) return existing;
    const [x, , z] = positions[top];
    const foot = positions.push([x, (frame.floorY + 0.0015), z]) - 1;
    rockerFeet.set(top, foot);
    return foot;
  };
  for (let s = 0; s + 1 < stations.length; s++) {
    const zm = 0.5 * (stations[s] + stations[s + 1]);
    const overWheel = stockChoice(bottomAt(zm) > frame.ySill);
    for (const side of [0, 1] as const) {
      const a = idx[side][s], b = idx[side][s + 1];
      for (let r = 0; r + 1 < R; r++) {
        const tag = stockChoice(tagFor(zm, r, side, s));
        if (tag) sideQuad(side, tag, a[r], a[r + 1], b[r + 1], b[r]);
      }
      // The lowest skin edge can rise at the wheel opening. Traverse its two IDs in reverse.
      if (!overWheel) {
        sideQuad(side, side === 0 ? 'rocker_l' : 'rocker_r', rockerFoot(a[0]), a[0], b[0], rockerFoot(b[0]));
      }
    }
  }

  // End caps: fan closed loops; split rear transom at `seamRow` on pickup/coupe/sedan so
  // `tail_corner_l/r` wrap cleanly around the taillight pillars while `tailgate` spans only [-xSeam, +xSeam].
  const fanLoop = (rawLoop: number[], tag: HullPanelId, outward: number): void => {
    const ring = rawLoop.filter((v, i) => v !== rawLoop[(i + rawLoop.length - 1) % rawLoop.length]);
    if (ring.length < 3) return;
    const c: [number, number, number] = [0, 0, 0];
    for (const v of ring) for (let k = 0; k < 3; k++) c[k] += positions[v][k] / ring.length;
    c[0] = (c[0]);
    c[1] = (c[1]);
    c[2] = (c[2]);
    const ci = positions.push(c) - 1;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const n = computeUnitFaceNormal([positions[ci], positions[a], positions[b]]);
      if (stockChoice(!!n && n[2] * outward < 0)) pushTri(ci, b, a, tag);
      else pushTri(ci, a, b, tag);
    }
  };
  const capFull = (s: number, tag: HullPanelId, outward: number): void => {
    const loop: number[] = [];
    for (let r = 0; r < R; r++) loop.push(idx[0][s][r]);
    for (let r = R - 2; r >= 0; r--) loop.push(idx[1][s][r]);
    fanLoop(loop, tag, outward);
  };
  const rearSeams: number[] = [];
  if (bodyKind === 'minivan' || bodyKind === 'suv') {
    capFull(0, 'liftgate', -1);
  } else {
    const pBotL = positions[idx[0][0][0]];
    const pSeamTopL = positions[idx[0][0][seamRow]];
    const xSeamRearBot = (stockMin(Math.abs(pBotL[0]) - 0.02, Math.abs(pSeamTopL[0])));
    const xRefRear = stockMax(0.2, xBeltAt(stations[0]));
    const uSeam = stockClamp(xSeamRearBot / xRefRear, 0, 1);
    const zBotBase = rearZAt(pBotL[1]);
    const zBotSeam = (zBotBase - 0.022 * (1 - uSeam * uSeam));
    const vBotSeamL = positions.push([xSeamRearBot, pBotL[1], zBotSeam]) - 1;
    const vBotSeamR = positions.push([-xSeamRearBot, pBotL[1], zBotSeam]) - 1;

    rearSeams.push(vBotSeamR, vBotSeamL);
    const leftCornerLoop: number[] = [vBotSeamL];
    for (let r = 0; r <= seamRow; r++) leftCornerLoop.push(idx[0][0][r]);
    fanLoop(leftCornerLoop, 'tail_corner_l', -1);

    const rightCornerLoop: number[] = [];
    for (let r = seamRow; r >= 0; r--) rightCornerLoop.push(idx[1][0][r]);
    rightCornerLoop.push(vBotSeamR);
    fanLoop(rightCornerLoop, 'tail_corner_r', -1);

    const centerTailLoop: number[] = [vBotSeamL];
    for (let r = seamRow; r < R; r++) centerTailLoop.push(idx[0][0][r]);
    for (let r = R - 2; r >= seamRow; r--) centerTailLoop.push(idx[1][0][r]);
    centerTailLoop.push(vBotSeamR);
    fanLoop(centerTailLoop, 'tailgate', -1);
  }
  capFull(stations.length - 1, 'nose', 1);

  // Follow the cap and both rocker edges in reverse. Only the hidden back of each
  // beam is separate, so the shared skin still has two faces at each seam.
  const addBumper = (id: BumperId): HullTriangle[] => {
    const front = id === 'bumper_front';
    const sign = front ? 1 : -1;
    const s = front ? stations.length - 1 : 0;
    const a = idx[front ? 0 : 1][s][0], b = idx[front ? 1 : 0][s][0];
    const footA = rockerFoot(a), footB = rockerFoot(b);
    const seams = front ? [] : rearSeams;
    const [x, y, z] = positions[a];
    const gauge = VEHICLE_GAUGE.bodyPanelThicknessM;
    const baseY = frame.floorY - gauge;
    const endZ = (front ? planes.zFront : planes.zRear) + sign * BUMPER_DEPTH_M;
    const angle = THREE.MathUtils.degToRad(front ? spec.approachDeg : spec.departureDeg);
    const axle = front ? spec.frontAxleZ : spec.rearAxleZ;
    const tangentY = frame.hubY - frame.wheelRadius / Math.cos(angle) + Math.abs(endZ - axle) * Math.tan(angle);
    const chamferY = stockClamp(tangentY, baseY, y - 2 * gauge);
    const pair = (width: number, height: number, depth: number) => [
      positions.push([width, height, depth]) - 1,
      positions.push([-width, height, depth]) - 1,
    ] as const;
    const [lowA, lowB] = pair(x, baseY, z);
    const [topA, topB] = pair(x - sign * 0.03, y, endZ);
    const [outA, outB] = pair(x - sign * 0.04, chamferY, endZ);
    const tri = (i: number, j: number, k: number) => pushTri(i, j, k, id);
    const u = seams[0] ?? a, v = seams[1] ?? b;
    if (seams.length) { tri(a, u, topA); tri(v, b, topB); }
    tri(u, v, topB); tri(u, topB, topA);
    tri(topA, topB, outB); tri(topA, outB, outA);
    tri(lowA, outA, outB); tri(lowA, outB, lowB);
    tri(footA, a, topA); tri(footA, topA, outA); tri(footA, outA, lowA);
    tri(footB, topB, b); tri(footB, outB, topB); tri(footB, lowB, outB);
    const back: HullTriangle[] = [
      [footA, lowA, lowB], [footA, lowB, footB],
      [v, u, footA], [v, footA, footB],
    ];
    if (seams.length) back.push([u, a, footA], [b, v, footB]);
    return back;
  };
  const bumperBacks = { bumper_front: addBumper('bumper_front'), bumper_rear: addBumper('bumper_rear') };

  // ---- Shared mitered offsets ----
  const normals: (readonly [number, number, number])[][] = positions.map(() => []);
  for (const tri of triangles) {
    const n = computeUnitFaceNormal(tri.map((i) => positions[i]));
    if (!n) continue;
    for (const v of tri) {
      if (!normals[v].some((m) => m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > NORMAL_MERGE_COS)) normals[v].push(n);
    }
  }
  const offsets = normals.map((fns) => computeUnitThicknessOffset(fns));

  // The upper door leans inward but its pane moves vertically. Extend each
  // jamb to the pane plane instead of stopping one sheet thickness inboard.
  // Keep the aperture's YZ outline and the shared inner vertex IDs intact.
  const doorGlassX: IndexedHull['doorGlassX'] = {};
  const openings = new Map<HullPanelId, Set<number>>();
  triangles.forEach((tri, i) => {
    const tag = faceTags[i];
    if (!tag.startsWith('glass_door_')) return;
    const ids = openings.get(tag) ?? new Set<number>();
    openings.set(tag, ids);
    for (const id of tri) ids.add(id);
  });
  for (const [tag, ids] of openings) {
    const side = tag.endsWith('l') ? 1 : -1;
    const narrowest = stockMin(...Array.from(ids, i => side * positions[i][0]));
    const plane = side * (narrowest - spec.panelThicknessM / 2);
    doorGlassX[tag] = plane;
    for (const i of ids) offsets[i] = [(plane - positions[i][0]) / spec.panelThicknessM, 0, 0];
  }

  return {
    spec, shape, frame, planes, positions, triangles, faceTags, offsets, doorGlassX, arches,
    bumperBacks,
    zBacklightTop, cabHeaderHeightM, stations,
    rows: { side: NS, greenhouse: NG, across: NA1 + NA2, seamRow },
  };
}

/** Closed solid for one panel: outer skin + shared mitered inner skin + jamb walls on its boundary. */
export function buildPanelSolid(hull: IndexedHull, id: HullPanelId, thicknessM = hull.spec.panelThicknessM): PanelSolid | null {
  if (id === 'bumper_front' || id === 'bumper_rear') {
    // The beam already has its full depth. Close its mounting face without extruding it again.
    const faces = hull.triangles.filter((_, i) => hull.faceTags[i] === id).concat(hull.bumperBacks[id]);
    const sourceIds = [...new Set(faces.flat())];
    const local = new Map(sourceIds.map((source, i) => [source, i]));
    return {
      id, sourceIds, positions: sourceIds.map(i => hull.positions[i]),
      triangles: faces.map(([a, b, c]) => [local.get(a)!, local.get(b)!, local.get(c)!]),
    };
  }
  return panelSolid(hull, id, thicknessM);
}

/**
 * Build a smoothing group for each connected fan on the unsplit metal skin.
 * A directed source edge identifies a triangle corner even after panel extraction.
 * Never join merely coincident points, glass, inner faces or the jamb return.
 */
export function hullNormalBlender(hull: IndexedHull, amount: number) {
  const stride = hull.positions.length;
  const corners = new Map<number, number>();
  const groups = new Int32Array(hull.triangles.length * 3);
  const normals: THREE.Vector3[] = [];
  const threshold = Math.cos(THREE.MathUtils.degToRad(38));
  const root = (i: number) => {
    while (groups[i] !== i) i = groups[i] = groups[groups[i]];
    return i;
  };
  const next = (i: number) => i % 3 === 2 ? i - 2 : i + 1;
  const points = hull.positions.map(p => new THREE.Vector3(...p));
  hull.triangles.forEach(([a, b, c], face) => {
    if (HULL_GLASS_IDS.has(hull.faceTags[face])) return;
    const n = THREE.Triangle.getNormal(points[a], points[b], points[c], new THREE.Vector3());
    if (!n.lengthSq()) return;
    normals[face] = n;
    for (let j = 0; j < 3; j++) groups[3 * face + j] = 3 * face + j;
    const tri = hull.triangles[face];
    for (let j = 0; j < 3; j++) {
      const i = 3 * face + j, u = tri[j], v = tri[(j + 1) % 3];
      corners.set(u * stride + v, i);
      const twin = corners.get(v * stride + u);
      if (twin === undefined || n.dot(normals[Math.floor(twin / 3)]) < threshold) continue;
      groups[root(i)] = root(next(twin));
      groups[root(next(i))] = root(twin);
    }
  });
  const sums: THREE.Vector3[] = [];
  for (const i of corners.values()) {
    (sums[root(i)] ??= new THREE.Vector3()).add(normals[Math.floor(i / 3)]);
  }
  sums.forEach(n => n.normalize());

  return (solid: PanelSolid, geometry: THREE.BufferGeometry) => {
    // finalizeGeometry expands the indexed triangles in their original order.
    const attr = geometry.getAttribute('normal');
    const n = new THREE.Vector3();
    solid.triangles.forEach((tri, face) => {
      const ids = tri.map(local => solid.sourceIds[local]);
      if (ids.some(id => id < 0)) return;
      for (let j = 0; j < 3; j++) {
        const corner = corners.get(ids[j] * stride + ids[(j + 1) % 3]);
        if (corner === undefined) continue;
        const i = 3 * face + j;
        n.fromBufferAttribute(attr, i).lerp(sums[root(corner)], amount).normalize();
        attr.setXYZ(i, n.x, n.y, n.z);
      }
    });
  };
}

export interface HullPanelBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  outerAvgNormal: [number, number, number];
}

/** Computes exact world-space bounding box and mean outward normal for any tagged panel in `hull`. */
export function computeHullPanelBounds(hull: IndexedHull, id: HullPanelId): HullPanelBounds | null {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let nx = 0, ny = 0, nz = 0;
  let count = 0;
  for (let i = 0; i < hull.triangles.length; i++) {
    if (hull.faceTags[i] !== id) continue;
    const tri = hull.triangles[i];
    const n = computeUnitFaceNormal([hull.positions[tri[0]], hull.positions[tri[1]], hull.positions[tri[2]]]);
    if (n) { nx += n[0]; ny += n[1]; nz += n[2]; }
    for (const vi of tri) {
      const p = hull.positions[vi];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
    count++;
  }
  if (count === 0) return null;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { minX, maxX, minY, maxY, minZ, maxZ, outerAvgNormal: [nx / len, ny / len, nz / len] };
}

/**
 * Converts a closed 2-manifold `PanelSolid` to a `BufferGeometry` via the standard
 * CAD `finalizeGeometry` finisher (flat faceted normals by default, or Three.js `toCreasedNormals`
 * when smooth shading is toggled, plus world-scale box UVs for Bayer roughness/grime maps).
 */
export function panelSolidToGeometry(solid: PanelSolid, flatShading = true): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(solid.positions.flat(), 3));
  geo.setIndex(solid.triangles.flat());
  return finalizeGeometry(geo, {
    flatShading,
    creaseDeg: 38,
    uvTileM: 0.55,
    forceBoxUVs: true,
  });
}
