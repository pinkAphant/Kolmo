import type {
  AmmoVariantId,
  ModularLoadout,
  OpticAttachmentId,
  SightZeroPresetM,
  TargetMaterialId,
  WeaponArchetypeId,
} from '../types/physicsSchema.js';

export type Vec3Tuple = [number, number, number];

export const RANGE_FLOOR_Y = -0.32;
export const RANGE_BACKSTOP_Z = 520.0;
export const GRAVITY_MPS2 = 9.81;
export const MOA_TO_RAD = Math.PI / (180 * 60);

export const NON_MAGNIFIED_ZERO_PRESETS: readonly SightZeroPresetM[] = [50, 100, 150];
export const MAGNIFIED_ZERO_PRESETS: readonly SightZeroPresetM[] = [100, 200, 500];

export function isMagnifiedOrThermalOptic(optic: OpticAttachmentId): boolean {
  return optic === 'zoom-scope' || optic === 'thermal-ir';
}

export function getSightZeroPresets(optic: OpticAttachmentId): readonly SightZeroPresetM[] {
  return isMagnifiedOrThermalOptic(optic) ? MAGNIFIED_ZERO_PRESETS : NON_MAGNIFIED_ZERO_PRESETS;
}

export function getDefaultZeroForOptic(optic: OpticAttachmentId): SightZeroPresetM {
  return isMagnifiedOrThermalOptic(optic) ? 100 : 50;
}

export interface RangeTargetSpec {
  id: string;
  label: string;
  x: number;
  z: number;
  scale: number;
  material: TargetMaterialId;
  zeroPresetM?: SightZeroPresetM;
}

/**
 * 7 unobstructed range targets with mutually disjoint horizontal azimuth spans from the firing bench:
 * 15m (-90 mrad), 50m (-35 mrad), 100m (-8.5 mrad), 500m (0 mrad), 150m (+9 mrad), 200m (+22 mrad), 25m (+70 mrad).
 */
export const RANGE_TARGETS_CONFIG: RangeTargetSpec[] = [
  { id: 't-15-wood', label: '15m Timber', x: -1.35, z: 15, scale: 1.0, material: 'wood' },
  { id: 't-25-concrete', label: '25m Concrete', x: 1.75, z: 25, scale: 1.15, material: 'concrete' },
  { id: 't-50-steel', label: '50m Zero Steel', x: -1.75, z: 50, scale: 1.35, material: 'steel', zeroPresetM: 50 },
  { id: 't-100-steel', label: '100m Zero Steel', x: -0.85, z: 100, scale: 1.8, material: 'steel', zeroPresetM: 100 },
  { id: 't-150-wood', label: '150m Zero Timber', x: 1.35, z: 150, scale: 2.2, material: 'wood', zeroPresetM: 150 },
  { id: 't-200-steel', label: '200m Zero Steel', x: 4.4, z: 200, scale: 2.6, material: 'steel', zeroPresetM: 200 },
  { id: 't-500-steel', label: '500m Zero Steel', x: 0.0, z: 500, scale: 4.2, material: 'steel', zeroPresetM: 500 },
];

export function getTargetStandHeight(scale: number): number {
  return 0.36 * Math.min(scale, 1.45);
}

export interface BallisticTargetAabb {
  index: number;
  label: string;
  distM: number;
  material: TargetMaterialId;
  min: Vec3Tuple;
  max: Vec3Tuple;
  bullCenter?: Vec3Tuple;
  bullRadius?: number;
}

export interface SegmentHitResult {
  hit: boolean;
  /** Normalized time of impact along segment P0 -> P1 in [0, 1] */
  t: number;
  point: Vec3Tuple;
  normal: Vec3Tuple;
}

export interface ProjectileSweepHit {
  kind: 'none' | 'target' | 'floor' | 'backstop';
  t: number;
  point: Vec3Tuple;
  normal: Vec3Tuple;
  targetIndex: number;
  targetLabel: string;
  targetDistM: number;
  material: TargetMaterialId;
  bullseye: boolean;
  ammoType?: AmmoVariantId;
}

export const DEFAULT_RANGE_TARGETS: {
  id: string;
  label: string;
  material: TargetMaterialId;
  zeroPresetM?: SightZeroPresetM;
  baseX: number;
  pivotY: number;
  baseZ: number;
  relCenterY: number;
  halfExtents: Vec3Tuple;
  bullRelY: number;
  bullRadius: number;
}[] = RANGE_TARGETS_CONFIG.map((spec) => ({
  id: spec.id,
  label: spec.label,
  material: spec.material,
  zeroPresetM: spec.zeroPresetM,
  baseX: spec.x,
  pivotY: RANGE_FLOOR_Y + getTargetStandHeight(spec.scale),
  baseZ: spec.z,
  relCenterY: 0.286 * spec.scale,
  halfExtents: [0.14 * spec.scale, 0.286 * spec.scale, 0.018 * Math.min(spec.scale, 2.0)],
  bullRelY: 0.24 * spec.scale,
  bullRadius: 0.095 * spec.scale,
}));

export function getZeroTargetIndex(zeroDistM: SightZeroPresetM): number {
  const idx = DEFAULT_RANGE_TARGETS.findIndex((t) => t.zeroPresetM === zeroDistM);
  return idx >= 0 ? idx : 2;
}

export function getZeroTargetBullseye(zeroDistM: SightZeroPresetM): Vec3Tuple {
  const idx = getZeroTargetIndex(zeroDistM);
  const aabb = computeTargetWorldAabb(idx, 0);
  return aabb.bullCenter ?? [0, 0.25, zeroDistM];
}

export interface BarrelBallisticSpec {
  muzzleSpeedMps: number;
  boreRadiusM: number;
  barrelLengthM: number;
  /** Physical fired bolt length (>= 0.09m / 9cm floor, matching barrel bore length) */
  boltLengthM: number;
  spreadRad: number;
  pelletCount: number;
}

/**
 * Computes exact inner barrel bore dimensions, barrel-filling bolt length (>= 9cm floor for 30 FPS),
 * muzzle velocity, and dispersion for each Kolmogorov weapon & load.
 */
export function computeWeaponBarrelBallistics(
  archetypeId: WeaponArchetypeId,
  loadout?: Partial<ModularLoadout>
): BarrelBallisticSpec {
  const precision = loadout?.precisionSightIn ?? true;

  switch (archetypeId) {
    case 'pistol': {
      const chassis = loadout?.pistolChassis ?? 'service-9';
      const boreRadiusM = chassis === 'heavy-handcannon' ? 0.0057 : 0.0045;
      const barrelLengthM =
        chassis === 'subcompact-snub' ? 0.088 : chassis === 'heavy-handcannon' ? 0.152 : 0.114;
      return {
        muzzleSpeedMps: chassis === 'heavy-handcannon' ? 410 : 365,
        boreRadiusM,
        barrelLengthM,
        boltLengthM: Math.max(0.09, barrelLengthM),
        spreadRad: precision ? 0 : 0.0014,
        pelletCount: 1,
      };
    }
    case 'revolver': {
      const snub = loadout?.revolverChassis === 'snub-nose';
      const barrelLengthM = snub ? 0.074 : 0.165;
      return {
        muzzleSpeedMps: snub ? 385 : 440,
        boreRadiusM: 0.00545,
        barrelLengthM,
        boltLengthM: Math.max(0.09, barrelLengthM),
        spreadRad: precision ? 0 : 0.0011,
        pelletCount: 1,
      };
    }
    case 'smg': {
      const chassis = loadout?.smgChassis ?? 'mp5-roller';
      const boreRadiusM = chassis === 'thompson-1928' ? 0.0057 : 0.0045;
      const barrelLengthM = chassis === 'mac-ingram' ? 0.146 : 0.225;
      return {
        muzzleSpeedMps: chassis === 'thompson-1928' ? 350 : 395,
        boreRadiusM,
        barrelLengthM,
        boltLengthM: Math.max(0.09, barrelLengthM),
        spreadRad: precision ? 0 : 0.0018,
        pelletCount: 1,
      };
    }
    case 'shotgun': {
      const isBuck = loadout?.shotgunLoad === 'buckshot';
      const barrelLengthM = 0.47;
      return {
        muzzleSpeedMps: isBuck ? 405 : 475,
        boreRadiusM: isBuck ? 0.0042 : 0.00925, // 18.5mm 12ga inner bore for Rifled Slug
        barrelLengthM,
        boltLengthM: isBuck ? 0.095 : barrelLengthM,
        spreadRad: isBuck ? 0.018 : precision ? 0 : 0.001,
        pelletCount: isBuck ? 8 : 1,
      };
    }
    case 'bolt-rifle': {
      const barrelLengthM = 0.56;
      return {
        muzzleSpeedMps: 840,
        boreRadiusM: 0.00391, // 7.62mm inner bore
        barrelLengthM,
        boltLengthM: barrelLengthM,
        spreadRad: precision ? 0 : 0.00035,
        pelletCount: 1,
      };
    }
    case 'rotary-gl': {
      const barrelLengthM = 0.205;
      return {
        muzzleSpeedMps: 125,
        boreRadiusM: 0.02, // 40mm bore
        barrelLengthM,
        boltLengthM: barrelLengthM,
        spreadRad: precision ? 0 : 0.0016,
        pelletCount: 1,
      };
    }
    case 'rpg': {
      const barrelLengthM = 0.36;
      return {
        muzzleSpeedMps: 295,
        boreRadiusM: 0.02, // 40mm launch tube inner bore
        barrelLengthM,
        boltLengthM: barrelLengthM,
        spreadRad: precision ? 0 : 0.0012,
        pelletCount: 1,
      };
    }
  }
}

export interface BallisticZeroInput {
  sightPos: Vec3Tuple;
  sightForward: Vec3Tuple;
  sightUp?: Vec3Tuple;
  sightRight?: Vec3Tuple;
  muzzlePos: Vec3Tuple;
  laserPos?: Vec3Tuple;
  muzzleSpeedMps: number;
  zeroDistanceM: number;
  elevationMoa?: number;
  windageMoa?: number;
}

export interface BallisticZeroSolution {
  poaWorld: Vec3Tuple;
  muzzleDir: Vec3Tuple;
  laserDir: Vec3Tuple;
  boreElevationRad: number;
  timeOfFlightSec: number;
  gravityDropM: number;
}

function normalizeVec3(v: Vec3Tuple, fallback: Vec3Tuple = [0, 0, 1]): Vec3Tuple {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-9) return [fallback[0], fallback[1], fallback[2]];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Exact 3D quadratic constant-gravity ballistic zeroing solver.
 * Solves the exact launch vector from `muzzlePos` and converged ray from `laserPos`
 * so both intersect the active sight's Point-Of-Aim `POA(zeroDistanceM)` (plus MOA click trim).
 */
export function solveBallisticZero(input: BallisticZeroInput): BallisticZeroSolution {
  const fwd = normalizeVec3(input.sightForward, [0, 0, 1]);
  const up = normalizeVec3(input.sightUp ?? [0, 1, 0], [0, 1, 0]);
  const right = normalizeVec3(input.sightRight ?? [1, 0, 0], [1, 0, 0]);
  const dist = Math.max(1, input.zeroDistanceM);

  const elevOffsetM = dist * (input.elevationMoa ?? 0) * MOA_TO_RAD;
  const windOffsetM = dist * (input.windageMoa ?? 0) * MOA_TO_RAD;

  const poaWorld: Vec3Tuple = [
    input.sightPos[0] + fwd[0] * dist + up[0] * elevOffsetM + right[0] * windOffsetM,
    input.sightPos[1] + fwd[1] * dist + up[1] * elevOffsetM + right[1] * windOffsetM,
    input.sightPos[2] + fwd[2] * dist + up[2] * elevOffsetM + right[2] * windOffsetM,
  ];

  const dx = poaWorld[0] - input.muzzlePos[0];
  const dy = poaWorld[1] - input.muzzlePos[1];
  const dz = poaWorld[2] - input.muzzlePos[2];
  const horizR = Math.hypot(dx, dz);
  const v = Math.max(10, input.muzzleSpeedMps);

  let muzzleDir: Vec3Tuple;
  let boreElevationRad = 0;
  let timeOfFlightSec = dist / v;

  if (horizR < 1e-5) {
    muzzleDir = normalizeVec3([dx, dy, dz], fwd);
    boreElevationRad = Math.asin(Math.max(-1, Math.min(1, muzzleDir[1])));
  } else {
    const k = (GRAVITY_MPS2 * horizR * horizR) / (2 * v * v);
    const disc = horizR * horizR - 4 * k * (dy + k);
    const tanTheta =
      disc >= 0 && k > 1e-12 ? (horizR - Math.sqrt(disc)) / (2 * k) : dy / horizR;
    boreElevationRad = Math.atan(tanTheta);
    const cosT = Math.cos(boreElevationRad);
    const sinT = Math.sin(boreElevationRad);
    muzzleDir = normalizeVec3([(dx / horizR) * cosT, sinT, (dz / horizR) * cosT], fwd);
    timeOfFlightSec = horizR / Math.max(1e-6, v * cosT);
  }

  const gravityDropM = 0.5 * GRAVITY_MPS2 * timeOfFlightSec * timeOfFlightSec;

  const lOrigin = input.laserPos ?? input.muzzlePos;
  const laserDir = normalizeVec3(
    [poaWorld[0] - lOrigin[0], poaWorld[1] - lOrigin[1], poaWorld[2] - lOrigin[2]],
    fwd
  );

  return {
    poaWorld,
    muzzleDir,
    laserDir,
    boreElevationRad,
    timeOfFlightSec,
    gravityDropM,
  };
}

/**
 * Builds the world-space AABB for a range target silhouette plate accounting for its kickback pitch angle.
 * Target pivots around (baseX, pivotY, baseZ) on +X rotation (positive kickAngle tilts top toward +Z).
 */
export function computeTargetWorldAabb(
  index: number,
  kickAngleRad = 0
): BallisticTargetAabb {
  const spec = DEFAULT_RANGE_TARGETS[index] ?? DEFAULT_RANGE_TARGETS[0];
  const cosA = Math.cos(kickAngleRad);
  const sinA = Math.sin(kickAngleRad);

  const worldCenterY = spec.pivotY + spec.relCenterY * cosA;
  const worldCenterZ = spec.baseZ + spec.relCenterY * sinA;

  const hy = spec.halfExtents[1];
  const hz = spec.halfExtents[2];
  const extY = Math.abs(cosA) * hy + Math.abs(sinA) * hz;
  const extZ = Math.abs(sinA) * hy + Math.abs(cosA) * hz;

  const bullY = spec.pivotY + spec.bullRelY * cosA;
  const bullZ = spec.baseZ + spec.bullRelY * sinA - hz * cosA;

  return {
    index,
    label: spec.label,
    distM: spec.baseZ,
    material: spec.material,
    min: [spec.baseX - spec.halfExtents[0], worldCenterY - extY, worldCenterZ - extZ],
    max: [spec.baseX + spec.halfExtents[0], worldCenterY + extY, worldCenterZ + extZ],
    bullCenter: [spec.baseX, bullY, bullZ],
    bullRadius: spec.bullRadius,
  };
}

/**
 * Exact slab-method swept segment P(t) = P0 + t*(P1 - P0), t in [0, 1] vs axis-aligned bounding box.
 * Never tunnels regardless of projectile speed or timestep size (including 30 FPS steps).
 */
export function intersectSegmentAabb(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  min: Vec3Tuple,
  max: Vec3Tuple
): SegmentHitResult {
  let tMin = 0;
  let tMax = 1;
  let hitAxis: 0 | 1 | 2 = 2;
  let hitSign = -1;

  const startsInside =
    p0[0] >= min[0] &&
    p0[0] <= max[0] &&
    p0[1] >= min[1] &&
    p0[1] <= max[1] &&
    p0[2] >= min[2] &&
    p0[2] <= max[2];

  if (startsInside) {
    return {
      hit: true,
      t: 0,
      point: [p0[0], p0[1], p0[2]],
      normal: [0, 0, -1],
    };
  }

  for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
    const d = p1[axis] - p0[axis];
    if (Math.abs(d) < 1e-12) {
      if (p0[axis] < min[axis] || p0[axis] > max[axis]) {
        return { hit: false, t: 1, point: [p1[0], p1[1], p1[2]], normal: [0, 0, 0] };
      }
    } else {
      const invD = 1 / d;
      let t1 = (min[axis] - p0[axis]) * invD;
      let t2 = (max[axis] - p0[axis]) * invD;
      let nearSign = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        nearSign = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        hitAxis = axis;
        hitSign = nearSign;
      }
      if (t2 < tMax) {
        tMax = t2;
      }
      if (tMin > tMax) {
        return { hit: false, t: 1, point: [p1[0], p1[1], p1[2]], normal: [0, 0, 0] };
      }
    }
  }

  if (tMin < 0 || tMin > 1) {
    return { hit: false, t: 1, point: [p1[0], p1[1], p1[2]], normal: [0, 0, 0] };
  }

  const normal: Vec3Tuple = [0, 0, 0];
  normal[hitAxis] = hitSign;
  const point: Vec3Tuple = [
    p0[0] + (p1[0] - p0[0]) * tMin,
    p0[1] + (p1[1] - p0[1]) * tMin,
    p0[2] + (p1[2] - p0[2]) * tMin,
  ];

  return {
    hit: true,
    t: tMin,
    point,
    normal,
  };
}

/**
 * Sweeps a ballistic projectile over a single simulation step P0 -> P1 against all range targets,
 * floor plane (y = floorY), and backstop plane (z = maxRangeZ), returning the earliest Time-Of-Impact.
 */
export function sweepProjectileStep(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  targets: readonly BallisticTargetAabb[],
  floorY = RANGE_FLOOR_Y,
  maxRangeZ = RANGE_BACKSTOP_Z
): ProjectileSweepHit {
  let best: ProjectileSweepHit = {
    kind: 'none',
    t: 1.0,
    point: [p1[0], p1[1], p1[2]],
    normal: [0, 0, 0],
    targetIndex: -1,
    targetLabel: '',
    targetDistM: 0,
    material: 'steel',
    bullseye: false,
  };

  for (let i = 0; i < targets.length; i++) {
    const tgt = targets[i];
    const res = intersectSegmentAabb(p0, p1, tgt.min, tgt.max);
    if (res.hit && res.t <= best.t) {
      let bullseye = false;
      if (tgt.bullCenter && tgt.bullRadius !== undefined) {
        const dx = res.point[0] - tgt.bullCenter[0];
        const dy = res.point[1] - tgt.bullCenter[1];
        bullseye = dx * dx + dy * dy <= tgt.bullRadius * tgt.bullRadius;
      }
      best = {
        kind: 'target',
        t: res.t,
        point: res.point,
        normal: res.normal,
        targetIndex: tgt.index,
        targetLabel: tgt.label,
        targetDistM: tgt.distM,
        material: tgt.material,
        bullseye,
      };
    }
  }

  const dy = p1[1] - p0[1];
  if (p0[1] >= floorY && p1[1] < floorY && dy < -1e-12) {
    const tFloor = (floorY - p0[1]) / dy;
    if (tFloor >= 0 && tFloor < best.t) {
      best = {
        kind: 'floor',
        t: tFloor,
        point: [
          p0[0] + (p1[0] - p0[0]) * tFloor,
          floorY,
          p0[2] + (p1[2] - p0[2]) * tFloor,
        ],
        normal: [0, 1, 0],
        targetIndex: -1,
        targetLabel: '',
        targetDistM: 0,
        material: 'concrete',
        bullseye: false,
      };
    }
  } else if (p0[1] < floorY && best.kind === 'none') {
    best = {
      kind: 'floor',
      t: 0,
      point: [p0[0], floorY, p0[2]],
      normal: [0, 1, 0],
      targetIndex: -1,
      targetLabel: '',
      targetDistM: 0,
      material: 'concrete',
      bullseye: false,
    };
  }

  const dz = p1[2] - p0[2];
  if (Math.abs(p0[2]) <= maxRangeZ && Math.abs(p1[2]) > maxRangeZ && Math.abs(dz) > 1e-12) {
    const signZ = p1[2] >= 0 ? 1 : -1;
    const planeZ = signZ * maxRangeZ;
    const tBack = (planeZ - p0[2]) / dz;
    if (tBack >= 0 && tBack < best.t) {
      best = {
        kind: 'backstop',
        t: tBack,
        point: [
          p0[0] + (p1[0] - p0[0]) * tBack,
          p0[1] + (p1[1] - p0[1]) * tBack,
          planeZ,
        ],
        normal: [0, 0, -signZ],
        targetIndex: -1,
        targetLabel: '',
        targetDistM: 0,
        material: 'concrete',
        bullseye: false,
      };
    }
  }

  return best;
}
