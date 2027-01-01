import { stockMax, stockMin } from '../../cad/solidRecorder.ts';
/**
 * Truck Spec — dedicated 3D coordinate, station, and slice-plane specification
 * for the 2-Door Pickup Truck (replaces trying to cram every vehicle type into
 * one generic `vehicleSpecs.ts` shape).
 *
 * Frame convention:
 *   - Right-handed SI meters (`+Y` up, `+Z` forward, `[1, 1, 1]` scale)
 *   - Built rig places `y = 0` on the tire crown (`hub = -wheelRadius`, ground contact = `-2 * wheelRadius`).
 *   - Spec heights below are meters above ground contact before crown-shift.
 */

export type HullBodyKind = 'pickup' | 'coupe' | 'sedan' | 'minivan' | 'suv';

export interface TruckSpec {
  /** Distance between the wheel center planes, independent of body width. */
  trackM?: number;
  id: 'pickup-2door' | 'pickup-ext-cab' | 'car-2door-trunk' | 'car-4door-trunk' | 'minivan' | 'suv-4door';
  bodyKind?: HullBodyKind;
  label: string;
  shortLabel: string;

  // Overall envelope (m)
  lengthM: number;
  widthM: number;
  chassisBottomY: number;
  beltlineY: number;
  roofY: number;

  // Longitudinal Z section lengths (hoodLenM + cabLenM + bedLenM = lengthM)
  hoodLenM: number;
  cabLenM: number;
  bedLenM: number;

  // Cab / door / corner slice fractions & offsets
  doorLenFractionOfCab: number;
  /** Extended-cab 4-door option: adds `door_rl`/`door_rr` between `zDoorRear` and `zRearDoorRear`. */
  rearDoors?: boolean;
  /** Rear-door length as a fraction of `cabLenM` (default 0.26 when `rearDoors`). */
  rearDoorLenFractionOfCab?: number;
  tailCornerLenM: number;
  hoodSeamInsetM: number;

  // Bed tub parameters (orange inner tub meeting outer bed rail lip)
  bedFloorAboveChassisM: number;
  bedWallThicknessM: number;
  tailgateRakeDeg: number;

  // Hull angles & tapers
  hoodSlopeDeg: number;
  windshieldDeg: number;
  backlightDeg: number;
  tumblehomeDeg: number;
  approachDeg: number;
  departureDeg: number;
  noseTaperRatio: number;
  tailTaperRatio: number;
  rockerTuckM: number;

  // Axles & drivetrain defaults
  frontAxleZ: number;
  rearAxleZ: number;
  panelThicknessM: number;
  baseMassKg: number;
  engineHp: number;
}

/** Exact Z/X slice planes derived from `TruckSpec` for slicing the single lofted outer hull. */
export interface TruckSlicePlanes {
  zFront: number;
  zCowl: number;
  zDoorRear: number;
  /** Only defined for `rearDoors` specs. */
  zRearDoorRear?: number;
  zCabBack: number;
  zTailCorner: number;
  zRear: number;
  xSeam: number;
}

export interface SlicePlaneShapeContext {
  roofCrownM?: number;
  shoulderRadiusM?: number;
  wheelRadius?: number;
  ySill?: number;
  beltY?: number;
  roofY?: number;
  xRoofOut?: number;
  xRoofWallAtEdge?: number;
}

export interface CabHeaderMetrics {
  wheelRadius: number;
  contactY: number;
  floorY: number;
  ySill: number;
  beltY: number;
  roofY: number;
  roofCrown: number;
  yEdgeRoof: number;
  rSRoof: number;
  yWallTopRoof: number;
  cabHeaderHeightM: number;
}

/** Closed-form vertical datum and roof shoulder header height matching `resolveFrame` and `buildIndexedHull`. */
export function computeCabHeaderMetrics(
  spec: TruckSpec,
  ctx: SlicePlaneShapeContext = {},
): CabHeaderMetrics {
  const t = spec.panelThicknessM;
  const wheelRadius = ctx.wheelRadius ?? 0.36;
  const contactY = -2 * wheelRadius;
  const floorY = contactY + spec.chassisBottomY;
  const ySill = ctx.ySill ?? floorY + 3 * t;
  const archCrownY = 0.02;
  const beltY = ctx.beltY ?? stockMax(contactY + spec.beltlineY, archCrownY + 2 * t, ySill + 13 * t);
  const roofY = ctx.roofY ?? stockMax(contactY + spec.roofY, beltY + 13 * t);
  const roofCrown = stockMin(
    stockMax(0, stockMin(0.08, ctx.roofCrownM ?? 0.024)),
    0.25 * stockMax(0.05, roofY - ySill),
  );
  const yEdgeRoof = roofY - roofCrown;
  const halfW = spec.widthM * 0.5;
  const greenhouseH = stockMax(0.05, roofY - beltY);
  let xRoofWallAtEdge = ctx.xRoofWallAtEdge;
  if (xRoofWallAtEdge === undefined) {
    const xRoofOut =
      ctx.xRoofOut ??
      stockMax(0.28, halfW - greenhouseH * Math.tan((spec.tumblehomeDeg * Math.PI) / 180));
    const halfLen = stockMax(0.5, (spec.hoodLenM + spec.cabLenM + spec.bedLenM) * 0.5);
    const zCowl = halfLen - spec.hoodLenM;
    const zCabBack = zCowl - spec.cabLenM;
    const backlightRun =
      spec.backlightDeg >= 89.999
        ? 0
        : stockMin(
            spec.cabLenM * 0.42,
            stockMax(
              0.06,
              greenhouseH / Math.tan((stockMin(90, stockMax(20, spec.backlightDeg)) * Math.PI) / 180),
            ),
          );
    const zRoofRearApprox = zCabBack + backlightRun;
    const uPlan = stockMin(1, stockMax(-1, zRoofRearApprox / halfLen));
    const barrel = 0.014 * Math.cos(Math.PI * 0.5 * uPlan);
    const tt = stockMin(1, stockMax(0, (yEdgeRoof - beltY) / greenhouseH));
    xRoofWallAtEdge = halfW + barrel + (xRoofOut - halfW) * tt;
  }
  const rSRoof = stockMin(
    stockMax(0.01, stockMin(0.15, ctx.shoulderRadiusM ?? 0.058)),
    0.5 * stockMax(0.02, yEdgeRoof - ySill),
    0.5 * stockMax(0.04, xRoofWallAtEdge),
  );
  const yWallTopRoof = yEdgeRoof - rSRoof;
  const cabHeaderHeightM = roofY - yWallTopRoof;
  return {
    wheelRadius,
    contactY,
    floorY,
    ySill,
    beltY,
    roofY,
    roofCrown,
    yEdgeRoof,
    rSRoof,
    yWallTopRoof,
    cabHeaderHeightM,
  };
}

export function computeTruckSlicePlanes(
  spec: TruckSpec,
  ctx?: SlicePlaneShapeContext,
): TruckSlicePlanes {
  const halfLen = (spec.hoodLenM + spec.cabLenM + spec.bedLenM) * 0.5;
  const zFront = halfLen;
  const zCowl = zFront - spec.hoodLenM;
  const zCabBack = zCowl - spec.cabLenM;
  let zDoorRear = zCowl - spec.cabLenM * spec.doorLenFractionOfCab;
  if (spec.id === 'pickup-2door' && !spec.rearDoors) {
    const { beltY, roofY, cabHeaderHeightM } = computeCabHeaderMetrics(spec, ctx);
    const greenhouseH = roofY - beltY;
    const backlightRun =
      spec.backlightDeg >= 89.999
        ? 0
        : stockMin(
            spec.cabLenM * 0.42,
            stockMax(0.06, greenhouseH / Math.tan((stockMin(90, stockMax(20, spec.backlightDeg)) * Math.PI) / 180)),
          );
    const zTarget = zCabBack + backlightRun + cabHeaderHeightM;
    zDoorRear = stockMin(zCowl - 0.36, stockMax(zCabBack + cabHeaderHeightM, zTarget));
  }
  const zRearDoorRear = spec.rearDoors
    ? stockMax(zCabBack + 0.16, zDoorRear - spec.cabLenM * (spec.rearDoorLenFractionOfCab ?? 0.26))
    : undefined;
  const zRear = -halfLen;
  const zTailCorner = stockMax(zRear + 0.05, stockMin(zCabBack - 0.03, zRear + spec.tailCornerLenM));
  const xSeam = stockMax(0.28, spec.widthM * 0.5 - spec.hoodSeamInsetM);

  return { zFront, zCowl, zDoorRear, zRearDoorRear, zCabBack, zTailCorner, zRear, xSeam };
}
