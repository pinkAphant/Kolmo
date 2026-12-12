import type {
  AmmoVariantId,
  ModularLoadout,
  PhysicsTuning,
  SimTelemetry,
  WeaponArchetypeId,
  WeaponJointSpec,
  WeaponSemanticRole,
} from '../types/physicsSchema.js';
import {
  computeTargetWorldAabb,
  computeWeaponBarrelBallistics,
  DEFAULT_RANGE_TARGETS,
  GRAVITY_MPS2,
  RANGE_BACKSTOP_Z,
  RANGE_FLOOR_Y,
  sweepProjectileStep,
  type ProjectileSweepHit,
  type Vec3Tuple,
} from './ballistics.js';
import { getAllArchetypeJoints, WEAPON_ARCHETYPES } from './weaponSpecs.js';

/** Fixed 240 Hz simulation step (4.1667 ms) for stiff KHR mechanism springs & ballistics */
export const FIXED_DT = 1 / 240;

/** ULP-scaled bound for floating-point residue left by fixed-tick accumulator subtraction. */
const ACCUMULATOR_RESIDUE_EPSILON = 64 * Number.EPSILON * FIXED_DT;

/** Minimum supported frame rate step (1/30 s = 8 exact FIXED_DT substeps) */
export const STEP_30FPS_DT = 1 / 30;
export const SUBSTEPS_PER_30FPS_FRAME = 8;

/** Maximum catch-up substeps per rendered frame before explicit overload accounting */
export const MAX_CATCHUP_STEPS = 60;

export interface SpringJointState {
  pos: number;
  vel: number;
  target: number;
}

export interface SimProjectile {
  active: boolean;
  pos: Vec3Tuple;
  vel: Vec3Tuple;
  age: number;
  ammoType: AmmoVariantId;
  /** Normalized emissive intensity: Tracer starts at 1.0 (100% white) and decays by exact 1% per 100ms */
  luminosity: number;
  boreRadiusM: number;
  boltLengthM: number;
}

export interface TargetPlateSimState {
  kickAngle: number;
  angVel: number;
  hitFlash: number;
}

export interface SimStepEvents {
  shotsFired: number;
  casingsToEject: number;
  rotaryEjectBurst: boolean;
  chamberRoundsLoaded: number;
  droppedMagsToSpawn: number;
  dryFireClicks: number;
  racksTriggered: number;
  reloadsCompleted: number;
  impacts: ProjectileSweepHit[];
}

export interface FixedArmorySimState {
  archetypeId: WeaponArchetypeId;
  accumulator: number;
  overloadSteps: number;
  totalSteps: number;
  rngState: number;

  magAmmo: number;
  magCapacity: number;
  chambered: boolean;
  needsPump: boolean;
  fullAutoHeld: boolean;
  fireCooldown: number;
  muzzleFlashTimer: number;
  totalFired: number;
  hitsScored: number;

  breechLatchedOpen: boolean;

  reloadState: SimTelemetry['reloadState'];
  reloadTimer: number;
  pendingEject: boolean;

  isRotary: boolean;
  chamberCount: number;
  cylinderIndex: number;
  cylinderAngle: number;
  cylinderTargetAngle: number;
  cylinderAngVel: number;
  extractorOffsetZ: number;
  revLoadIdx: number;
  revRoundProgress: number;
  chamberLoaded: boolean[];

  joints: Record<WeaponSemanticRole, SpringJointState>;
  projectiles: SimProjectile[];
  targets: TargetPlateSimState[];
}

/**
 * Deterministic 32-bit Mulberry32 PRNG returning [0, 1) and next integer state.
 */
export function stepMulberry32(state: number): { value: number; nextState: number } {
  const nextState = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

export function createSeededRng(seed = 0x51f15e): () => number {
  let s = seed | 0;
  return () => {
    const res = stepMulberry32(s);
    s = res.nextState;
    return res.value;
  };
}

export function computeEffectiveMagCapacity(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout
): number {
  const baseCap = WEAPON_ARCHETYPES[archetypeId].magCapacity;
  if (archetypeId === 'revolver') {
    return loadout.revolverChassis === 'snub-nose' ? 6 : 8;
  }
  if (archetypeId === 'rotary-gl') {
    return 6;
  }
  if (archetypeId === 'bolt-rifle') {
    return loadout.magazine === 'extended' || loadout.magazine === 'drum' ? 8 : 5;
  }
  if (archetypeId === 'pistol') {
    if (loadout.magazine === 'drum') return 50;
    if (loadout.pistolChassis === 'subcompact-snub') {
      return loadout.magazine === 'extended' ? 16 : 10;
    }
    if (loadout.pistolChassis === 'heavy-handcannon') {
      return loadout.magazine === 'extended' ? 12 : 8;
    }
    return loadout.magazine === 'extended' ? 24 : 15;
  }
  if (archetypeId === 'smg') {
    if (loadout.magazine === 'drum') return 50;
    return loadout.magazine === 'extended' ? 45 : 30;
  }
  return baseCap;
}

export function computeProjectileMuzzleSpeed(
  archetypeId: WeaponArchetypeId,
  loadout?: Partial<ModularLoadout>
): number {
  return computeWeaponBarrelBallistics(archetypeId, loadout).muzzleSpeedMps;
}

/**
 * Steps tracer / incendiary / ball luminosity over `dt` seconds.
 * Tracer rounds start at 1.0 (100% bright white) and decay by exact 1% every 100 ms (`0.99^(dt / 0.1)`).
 */
export function stepProjectileLuminosity(
  ammoType: AmmoVariantId,
  currentLuminosity: number,
  dt: number
): number {
  if (dt <= 0) return currentLuminosity;
  if (ammoType === 'tracer') {
    return currentLuminosity * Math.pow(0.99, dt / 0.1);
  }
  if (ammoType === 'incendiary') {
    return Math.max(0.38, currentLuminosity * Math.pow(0.985, dt / 0.1));
  }
  return currentLuminosity;
}

/**
 * Analytical state-space step for 1-DOF damped linear spring `m x'' + c (x' - vt) + k (x - xt) = 0`
 * with hard mechanical restitution stops at `[min, max]`.
 */
export function stepSpringJoint(
  joint: SpringJointState,
  spec: WeaponJointSpec,
  tuning: PhysicsTuning,
  dt: number
): void {
  if (dt <= 0) return;
  const mass = Math.max(1e-4, spec.massKg);
  const k = Math.max(0, spec.drive.stiffness * tuning.stiffnessScale);
  const c = Math.max(0, spec.drive.damping * tuning.dampingScale);
  const vt = spec.drive.velocityTarget;
  const u0 = joint.pos - joint.target;
  const v0 = joint.vel - vt;

  let u1 = u0;
  let v1 = v0;

  if (k <= 1e-8) {
    if (c <= 1e-8) {
      u1 = u0 + v0 * dt;
      v1 = v0;
    } else {
      const gamma = c / mass;
      const e = Math.exp(-gamma * dt);
      u1 = u0 + (v0 * (1 - e)) / gamma;
      v1 = v0 * e;
    }
  } else {
    const omega0 = Math.sqrt(k / mass);
    const zeta = c / (2 * Math.sqrt(k * mass));

    if (zeta < 1 - 1e-5) {
      const wd = omega0 * Math.sqrt(1 - zeta * zeta);
      const alpha = zeta * omega0;
      const e = Math.exp(-alpha * dt);
      const cosW = Math.cos(wd * dt);
      const sinW = Math.sin(wd * dt);
      const B = (v0 + alpha * u0) / wd;
      u1 = e * (u0 * cosW + B * sinW);
      v1 = e * (v0 * cosW - (B * alpha + u0 * wd) * sinW);
    } else if (zeta > 1 + 1e-5) {
      const s = omega0 * Math.sqrt(zeta * zeta - 1);
      const r1 = -zeta * omega0 + s;
      const r2 = -zeta * omega0 - s;
      const c1 = (v0 - r2 * u0) / (r1 - r2);
      const c2 = u0 - c1;
      const e1 = Math.exp(r1 * dt);
      const e2 = Math.exp(r2 * dt);
      u1 = c1 * e1 + c2 * e2;
      v1 = c1 * r1 * e1 + c2 * r2 * e2;
    } else {
      const e = Math.exp(-omega0 * dt);
      const B = v0 + omega0 * u0;
      u1 = e * (u0 + B * dt);
      v1 = e * (v0 - omega0 * B * dt);
    }
  }

  let nextPos = joint.target + u1;
  let nextVel = vt + v1;

  if (nextPos < spec.limits.min) {
    nextPos = spec.limits.min;
    if (nextVel < 0) nextVel = -nextVel * 0.16;
  } else if (nextPos > spec.limits.max) {
    nextPos = spec.limits.max;
    if (nextVel > 0) nextVel = -nextVel * 0.16;
  }

  if (!Number.isFinite(nextPos)) nextPos = joint.target;
  if (!Number.isFinite(nextVel)) nextVel = 0;

  joint.pos = nextPos;
  joint.vel = nextVel;
}

const ALL_ROLES: WeaponSemanticRole[] = [
  'slide_blowback',
  'pump_action',
  'hammer',
  'trigger',
  'trigger_bar',
  'sear',
  'chamber_breech',
  'magazine_well',
];

export function resetSimEvents(events: SimStepEvents): SimStepEvents {
  events.shotsFired = 0;
  events.casingsToEject = 0;
  events.rotaryEjectBurst = false;
  events.chamberRoundsLoaded = 0;
  events.droppedMagsToSpawn = 0;
  events.dryFireClicks = 0;
  events.racksTriggered = 0;
  events.reloadsCompleted = 0;
  if (events.impacts.length > 0) events.impacts.length = 0;
  return events;
}

export function createEmptySimEvents(): SimStepEvents {
  return {
    shotsFired: 0,
    casingsToEject: 0,
    rotaryEjectBurst: false,
    chamberRoundsLoaded: 0,
    droppedMagsToSpawn: 0,
    dryFireClicks: 0,
    racksTriggered: 0,
    reloadsCompleted: 0,
    impacts: [],
  };
}

export function createInitialSimState(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout,
  seed = 0x2026cafe,
  projectilePoolSize = 64
): FixedArmorySimState {
  const cap = computeEffectiveMagCapacity(archetypeId, loadout);
  const isRotary = archetypeId === 'revolver' || archetypeId === 'rotary-gl';
  const chamberCount =
    archetypeId === 'revolver' ? (loadout.revolverChassis === 'snub-nose' ? 6 : 8) : 6;
  const barrelSpec = computeWeaponBarrelBallistics(archetypeId, loadout);

  const joints = {} as Record<WeaponSemanticRole, SpringJointState>;
  for (const role of ALL_ROLES) {
    joints[role] = {
      pos: role === 'hammer' ? 0.52 : 0,
      vel: 0,
      target: role === 'hammer' ? 0.52 : 0,
    };
  }

  const projectiles: SimProjectile[] = Array.from({ length: projectilePoolSize }, () => ({
    active: false,
    pos: [0, -10, 0],
    vel: [0, 0, 0],
    age: 0,
    ammoType: loadout.ammoType ?? 'tracer',
    luminosity: 1.0,
    boreRadiusM: barrelSpec.boreRadiusM,
    boltLengthM: barrelSpec.boltLengthM,
  }));

  const targets: TargetPlateSimState[] = DEFAULT_RANGE_TARGETS.map(() => ({
    kickAngle: 0,
    angVel: 0,
    hitFlash: 0,
  }));

  return {
    archetypeId,
    accumulator: 0,
    overloadSteps: 0,
    totalSteps: 0,
    rngState: seed | 0,
    magAmmo: cap,
    magCapacity: cap,
    chambered: true,
    needsPump: false,
    fullAutoHeld: false,
    fireCooldown: 0,
    muzzleFlashTimer: 0,
    totalFired: 0,
    hitsScored: 0,
    breechLatchedOpen: false,
    reloadState: 'ready',
    reloadTimer: 0,
    pendingEject: false,
    isRotary,
    chamberCount,
    cylinderIndex: 0,
    cylinderAngle: 0,
    cylinderTargetAngle: 0,
    cylinderAngVel: 0,
    extractorOffsetZ: 0,
    revLoadIdx: 0,
    revRoundProgress: 0,
    chamberLoaded: Array.from({ length: chamberCount }, () => true),
    joints,
    projectiles,
    targets,
  };
}

function nextRand(state: FixedArmorySimState): number {
  const r = stepMulberry32(state.rngState);
  state.rngState = r.nextState;
  return r.value;
}

export interface ShotSpawnOrigin {
  muzzlePos: Vec3Tuple;
  muzzleDir: Vec3Tuple;
}

const DEFAULT_SHOT_ORIGIN: ShotSpawnOrigin = {
  muzzlePos: [0, 0.024, 0.2],
  muzzleDir: [0, 0, 1],
};

/**
 * Triggers a single shot (or 8-pellet buckshot burst) on `state` if mechanical conditions allow.
 * Spawns bore-filling emissive bolts (`boltLengthM >= 9cm`) starting at `Socket_Muzzle`.
 */
export function triggerSimFire(
  state: FixedArmorySimState,
  tuning: PhysicsTuning,
  origin: ShotSpawnOrigin = DEFAULT_SHOT_ORIGIN,
  events?: SimStepEvents,
  loadout?: Partial<ModularLoadout>
): boolean {
  const cfg = WEAPON_ARCHETYPES[state.archetypeId];
  state.joints.trigger.pos = Math.max(state.joints.trigger.pos, 0.34);
  state.joints.trigger.vel = 3.2;
  state.joints.trigger_bar.pos = Math.min(state.joints.trigger_bar.pos, -0.0056);
  state.joints.trigger_bar.vel = -0.18;
  state.joints.sear.pos = Math.min(state.joints.sear.pos, -0.26);
  state.joints.sear.vel = -2.4;

  if (state.reloadState !== 'ready') return false;

  if (state.needsPump || !state.chambered || state.magAmmo <= 0) {
    if (state.magAmmo <= 0) state.chambered = false;
    state.joints.hammer.vel += 4.0;
    if (events) events.dryFireClicks++;
    return false;
  }

  state.magAmmo = Math.max(0, state.magAmmo - 1);
  state.totalFired += 1;
  state.fireCooldown = 1 / cfg.fireRateHz;
  state.muzzleFlashTimer = loadout?.muzzle === 'suppressor' ? 0.018 : 0.045;
  state.joints.hammer.target = 0;
  state.joints.hammer.vel = -18.0;

  if (state.isRotary) {
    const firedIdx = state.cylinderIndex % state.chamberCount;
    state.chamberLoaded[firedIdx] = false;
    state.cylinderIndex = (state.cylinderIndex + 1) % state.chamberCount;
    const sectorRad = (Math.PI * 2) / state.chamberCount;
    state.cylinderTargetAngle += sectorRad;
    state.cylinderAngVel += 9.5;
    state.chambered = state.magAmmo > 0;
  } else {
    const impulse = tuning.blowbackImpulse;
    const slideMass = cfg.joints.find((j) => j.semanticRole === 'slide_blowback')?.massKg ?? 0.35;
    state.joints.slide_blowback.vel -= impulse / slideMass;
    if (state.archetypeId === 'rpg') {
      state.breechLatchedOpen = true;
      state.joints.chamber_breech.vel += 6.0;
      state.chambered = false;
    } else {
      state.joints.chamber_breech.vel += state.archetypeId === 'pistol' ? -2.8 : 8.5;
      if (cfg.manualCycleRequired) {
        state.needsPump = true;
        state.chambered = false;
      } else {
        state.pendingEject = true;
        state.chambered = state.magAmmo > 0;
      }
    }
  }

  const barrelSpec = computeWeaponBarrelBallistics(state.archetypeId, loadout);
  const ammoType: AmmoVariantId = loadout?.ammoType ?? 'tracer';
  const initLum = ammoType === 'tracer' || ammoType === 'incendiary' ? 1.0 : 0.52;

  for (let pIdx = 0; pIdx < barrelSpec.pelletCount; pIdx++) {
    const slot =
      state.projectiles.find((p) => !p.active) ??
      state.projectiles[(state.totalFired + pIdx) % state.projectiles.length];
    if (!slot) continue;

    let spreadX = 0;
    let spreadY = 0;
    if (barrelSpec.spreadRad > 0) {
      // Deterministic ring+jitter pattern for buckshot, or tight PRNG dispersion when free-firing
      const angle =
        barrelSpec.pelletCount > 1
          ? (pIdx / barrelSpec.pelletCount) * Math.PI * 2 + (nextRand(state) - 0.5) * 0.35
          : nextRand(state) * Math.PI * 2;
      const rad =
        barrelSpec.pelletCount > 1
          ? barrelSpec.spreadRad * (pIdx === 0 ? 0.18 : 0.55 + 0.45 * nextRand(state))
          : (nextRand(state) - 0.5) * 2 * barrelSpec.spreadRad;
      spreadX = Math.cos(angle) * rad;
      spreadY = Math.sin(angle) * rad;
    }

    let dx = origin.muzzleDir[0] + spreadX;
    let dy = origin.muzzleDir[1] + spreadY;
    let dz = origin.muzzleDir[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;

    slot.active = true;
    slot.age = 0;
    slot.ammoType = ammoType;
    slot.luminosity = initLum;
    slot.boreRadiusM = barrelSpec.boreRadiusM;
    slot.boltLengthM = barrelSpec.boltLengthM;
    slot.pos = [origin.muzzlePos[0], origin.muzzlePos[1], origin.muzzlePos[2]];
    slot.vel = [
      dx * barrelSpec.muzzleSpeedMps,
      dy * barrelSpec.muzzleSpeedMps,
      dz * barrelSpec.muzzleSpeedMps,
    ];
  }

  if (events) events.shotsFired++;
  return true;
}

export function triggerSimRack(state: FixedArmorySimState, events?: SimStepEvents): void {
  if (state.reloadState !== 'ready') return;

  if (state.isRotary) {
    const sectorRad = (Math.PI * 2) / state.chamberCount;
    state.cylinderIndex = (state.cylinderIndex + 1) % state.chamberCount;
    state.cylinderTargetAngle += sectorRad;
    state.cylinderAngVel += 8.5;
    state.joints.hammer.target = 0.56;
    if (events) events.racksTriggered++;
    return;
  }

  if (state.archetypeId === 'shotgun') {
    state.joints.pump_action.vel -= 3.8;
    state.joints.slide_blowback.vel -= 3.6;
    state.joints.hammer.target = 0.56;
    if (state.needsPump) {
      if (events) events.casingsToEject++;
      state.needsPump = false;
      state.chambered = state.magAmmo > 0;
    }
  } else if (state.archetypeId === 'bolt-rifle') {
    state.joints.slide_blowback.vel -= 3.9;
    state.joints.hammer.target = 0.56;
    if (state.needsPump) {
      if (events) events.casingsToEject++;
      state.needsPump = false;
      state.chambered = state.magAmmo > 0;
    }
  } else if (state.archetypeId === 'rpg') {
    state.breechLatchedOpen = !state.breechLatchedOpen;
    state.joints.hammer.target = 0.5;
    state.chambered = state.magAmmo > 0;
  } else {
    state.joints.slide_blowback.vel -= 4.2;
    state.joints.hammer.target = 0.52;
    if (state.chambered) {
      state.pendingEject = true;
    } else if (state.magAmmo > 0) {
      state.chambered = true;
    }
  }

  if (events) events.racksTriggered++;
}

export function triggerSimReload(state: FixedArmorySimState): boolean {
  if (state.reloadState !== 'ready') return false;
  state.muzzleFlashTimer = 0;

  if (state.isRotary) {
    state.reloadState = 'swing-out';
    state.reloadTimer = 0.24;
    state.pendingEject = true;
    state.breechLatchedOpen = true;
    state.joints.chamber_breech.target = state.archetypeId === 'rotary-gl' ? -1.28 : -1.38;
    state.joints.chamber_breech.vel = -5.8;
    state.joints.hammer.target = 0;
    const stepRad = (Math.PI * 2) / state.chamberCount;
    state.cylinderTargetAngle = Math.round(state.cylinderTargetAngle / stepRad) * stepRad;
    return true;
  }

  if (state.archetypeId === 'rpg') {
    state.breechLatchedOpen = true;
    state.joints.magazine_well.pos = 0.22;
    state.joints.magazine_well.target = 0;
    state.reloadState = 'inserting';
    state.reloadTimer = 0.24;
    return true;
  }

  state.reloadState = 'dropping';
  state.reloadTimer = 0.22;
  state.joints.magazine_well.target = -0.17;
  state.joints.magazine_well.vel = -0.9;
  if (state.archetypeId === 'shotgun') {
    state.joints.chamber_breech.vel += 5.5;
  }
  return true;
}

/**
 * Advances a single ballistic projectile by arbitrary `dt` (e.g. `1/240s` or `1/30s`)
 * using exact parabolic kinematics + continuous segment anti-tunneling sweep + tracer decay.
 */
export function integrateProjectileStep(
  p: SimProjectile,
  dt: number,
  targetAabbs: ReturnType<typeof computeTargetWorldAabb>[],
  floorY = RANGE_FLOOR_Y,
  maxRangeZ = RANGE_BACKSTOP_Z
): ProjectileSweepHit | null {
  if (!p.active || dt <= 0) return null;

  const p0: Vec3Tuple = [p.pos[0], p.pos[1], p.pos[2]];
  const vyNext = p.vel[1] - GRAVITY_MPS2 * dt;
  const p1: Vec3Tuple = [
    p0[0] + p.vel[0] * dt,
    p0[1] + 0.5 * (p.vel[1] + vyNext) * dt,
    p0[2] + p.vel[2] * dt,
  ];

  const sweep = sweepProjectileStep(p0, p1, targetAabbs, floorY, maxRangeZ);
  if (sweep.kind !== 'none') {
    p.pos = sweep.point;
    p.active = false;
    sweep.ammoType = p.ammoType;
    return sweep;
  }

  p.pos = p1;
  p.vel[1] = vyNext;
  p.age += dt;
  p.luminosity = stepProjectileLuminosity(p.ammoType, p.luminosity, dt);
  if (p.age > 6.5) {
    p.active = false;
  }
  return null;
}

/**
 * Executes a single pure fixed-step (`FIXED_DT = 1/240s`) simulation tick.
 */
export function stepFixedArmorySim(
  state: FixedArmorySimState,
  tuning: PhysicsTuning,
  loadout: ModularLoadout,
  origin: ShotSpawnOrigin,
  events: SimStepEvents
): void {
  const dt = FIXED_DT;
  state.totalSteps += 1;
  state.fireCooldown = Math.max(0, state.fireCooldown - dt);
  state.muzzleFlashTimer = Math.max(0, state.muzzleFlashTimer - dt);

  const cfg = WEAPON_ARCHETYPES[state.archetypeId];
  const allJointSpecs = getAllArchetypeJoints(state.archetypeId, loadout);

  // 1. Finger hold target + held Full-Auto trigger loop (stops cleanly at magAmmo === 0 without silent refill)
  state.joints.trigger.target = state.fullAutoHeld ? 0.34 : 0;
  state.joints.trigger_bar.target = state.fullAutoHeld ? -0.0056 : 0;
  if (state.fullAutoHeld && state.fireCooldown <= 0 && state.reloadState === 'ready') {
    if (!cfg.manualCycleRequired && state.magAmmo > 0 && state.chambered) {
      triggerSimFire(state, tuning, origin, events, loadout);
    }
  }

  // 2. Reload state machine
  if (state.reloadState !== 'ready') {
    if (state.reloadState === 'swing-out') {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0 || state.joints.chamber_breech.pos <= -1.1) {
        state.reloadState = 'ejecting';
        state.reloadTimer = 0;
      }
    } else if (state.reloadState === 'ejecting') {
      state.reloadTimer += dt;
      const ejectStroke = state.archetypeId === 'rotary-gl' ? 0.082 : 0.036;
      if (state.reloadTimer < 0.16) {
        const pushFrac = Math.min(1, state.reloadTimer / 0.16);
        state.extractorOffsetZ = -ejectStroke * pushFrac;
      } else {
        if (state.pendingEject) {
          state.pendingEject = false;
          events.rotaryEjectBurst = true;
          for (let c = 0; c < state.chamberCount; c++) {
            if (!state.chamberLoaded[c]) {
              events.casingsToEject++;
            }
          }
          state.magAmmo = 0;
          state.chambered = false;
        }
        const returnFrac = Math.min(1, (state.reloadTimer - 0.16) / 0.14);
        state.extractorOffsetZ = -ejectStroke * (1 - returnFrac);
        if (state.reloadTimer >= 0.3) {
          state.extractorOffsetZ = 0;
          state.reloadState = 'loading';
          state.revLoadIdx = 0;
          state.revRoundProgress = 0;
          state.reloadTimer = 0;
        }
      }
    } else if (state.reloadState === 'loading') {
      const perRoundDur =
        state.archetypeId === 'rotary-gl'
          ? 0.14
          : state.chamberCount === 8
            ? 0.095
            : 0.11;
      if (state.revLoadIdx < state.chamberCount) {
        state.revRoundProgress += dt / perRoundDur;
        if (state.revRoundProgress >= 1) {
          state.chamberLoaded[state.revLoadIdx] = true;
          state.magAmmo = Math.min(state.magCapacity, state.revLoadIdx + 1);
          events.chamberRoundsLoaded++;
          state.revLoadIdx++;
          state.revRoundProgress = 0;
          if (state.revLoadIdx < state.chamberCount) {
            state.cylinderTargetAngle += (Math.PI * 2) / state.chamberCount;
            state.cylinderAngVel += 4.4;
          } else {
            state.cylinderIndex = 0;
            state.cylinderTargetAngle =
              Math.round(state.cylinderTargetAngle / (Math.PI * 2)) * (Math.PI * 2);
            state.breechLatchedOpen = false;
            state.joints.chamber_breech.target = 0;
            state.joints.chamber_breech.vel = 6.4;
            state.reloadState = 'closing';
            state.reloadTimer = 0.22;
          }
        }
      } else {
        state.breechLatchedOpen = false;
        state.joints.chamber_breech.target = 0;
        state.reloadState = 'closing';
        state.reloadTimer = 0.2;
      }
    } else if (state.reloadState === 'closing') {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0 || Math.abs(state.joints.chamber_breech.pos) < 0.04) {
        state.joints.chamber_breech.pos = 0;
        state.joints.chamber_breech.vel = 0;
        state.magAmmo = state.magCapacity;
        state.chambered = true;
        state.needsPump = false;
        state.joints.hammer.target = 0.56;
        state.reloadState = 'ready';
        events.reloadsCompleted++;
      }
    } else if (state.reloadState === 'dropping') {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0 || state.joints.magazine_well.pos <= -0.155) {
        events.droppedMagsToSpawn++;
        state.reloadState = 'inserting';
        state.reloadTimer = 0.22;
        state.joints.magazine_well.pos = -0.175;
        state.joints.magazine_well.vel = 1.4;
        state.joints.magazine_well.target = 0;
      }
    } else if (state.reloadState === 'inserting') {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0 || Math.abs(state.joints.magazine_well.pos) < 0.006) {
        state.joints.magazine_well.pos = 0;
        state.joints.magazine_well.vel = 0;
        state.magAmmo = state.magCapacity;
        if (state.archetypeId === 'rpg') {
          state.breechLatchedOpen = false;
          state.chambered = true;
          state.needsPump = false;
          state.reloadState = 'ready';
          events.reloadsCompleted++;
        } else {
          state.reloadState = 'racking';
          state.reloadTimer = 0.18;
          if (state.archetypeId === 'shotgun') {
            state.joints.pump_action.vel -= 3.5;
            state.joints.slide_blowback.vel -= 3.2;
          } else {
            state.joints.slide_blowback.vel -= 4.0;
          }
          state.joints.hammer.target = 0.52;
        }
      }
    } else if (state.reloadState === 'racking') {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0) {
        state.chambered = true;
        state.needsPump = false;
        state.reloadState = 'ready';
        events.reloadsCompleted++;
      }
    }
  }

  // 3. Breech resting target (revolver/rotary-gl crane & RPG breech)
  for (const jSpec of allJointSpecs) {
    if (jSpec.semanticRole === 'chamber_breech' && state.reloadState === 'ready') {
      if (state.isRotary || (jSpec.limits.min < 0 && jSpec.limits.max <= 0.001)) {
        state.joints.chamber_breech.target = state.breechLatchedOpen ? jSpec.limits.min * 0.96 : 0;
      } else if (jSpec.jointType === 'revolute') {
        state.joints.chamber_breech.target = state.breechLatchedOpen ? jSpec.limits.max * 0.94 : 0;
      } else {
        state.joints.chamber_breech.target = 0;
      }
    }
  }

  // 4. Integrate all 1-DOF mechanism springs & rotary cylinder indexer
  if (state.isRotary) {
    const cylForce =
      (state.cylinderTargetAngle - state.cylinderAngle) * (460 * tuning.stiffnessScale) -
      state.cylinderAngVel * (24 * tuning.dampingScale);
    state.cylinderAngVel += (cylForce / 0.42) * dt;
    state.cylinderAngle += state.cylinderAngVel * dt;
    state.joints.slide_blowback.pos = state.cylinderAngle;
    state.joints.slide_blowback.vel = state.cylinderAngVel;
  }

  for (const jSpec of allJointSpecs) {
    if (state.isRotary && jSpec.semanticRole === 'slide_blowback') continue;
    stepSpringJoint(state.joints[jSpec.semanticRole], jSpec, tuning, dt);
  }

  // Eject casing at slide rear stroke peak & recock hammer
  if (!state.isRotary && state.pendingEject && state.joints.slide_blowback.pos < -0.028) {
    state.pendingEject = false;
    state.joints.hammer.target = 0.52;
    events.casingsToEject++;
  }

  // 5. Integrate downrange target plates first so projectile sweep tests current target pose
  const targetAabbs = [];
  for (let ti = 0; ti < state.targets.length; ti++) {
    const t = state.targets[ti];
    const springAcc = (-t.kickAngle * 150 - t.angVel * 14) / 0.85;
    t.angVel += springAcc * dt;
    t.kickAngle += t.angVel * dt;
    if (t.kickAngle < -0.14) {
      t.kickAngle = -0.14;
      t.angVel *= -0.25;
    } else if (t.kickAngle > 0.62) {
      t.kickAngle = 0.62;
      t.angVel *= -0.2;
    }
    t.hitFlash = Math.max(0, t.hitFlash - dt * 2.5);
    targetAabbs.push(computeTargetWorldAabb(ti, t.kickAngle));
  }

  // 6. Swept ballistic projectile integration + Tracer/Incendiary decay
  for (let i = 0; i < state.projectiles.length; i++) {
    const p = state.projectiles[i];
    if (!p.active) continue;
    const hit = integrateProjectileStep(p, dt, targetAabbs, RANGE_FLOOR_Y, RANGE_BACKSTOP_Z);
    if (hit) {
      events.impacts.push(hit);
      if (hit.kind === 'target' && hit.targetIndex >= 0 && hit.targetIndex < state.targets.length) {
        const tgt = state.targets[hit.targetIndex];
        tgt.angVel += hit.bullseye ? 11.5 : 8.2;
        tgt.hitFlash = 1.0;
        state.hitsScored += 1;
      }
    }
  }
}

/**
 * Steps the simulation forward by exactly one 30-FPS frame (`1/30 s` = `8 * FIXED_DT`),
 * even when `tuning.simPaused` is true. Used by time-control single-frame stepping.
 */
export function stepSimFrame30Fps(
  state: FixedArmorySimState,
  tuning: PhysicsTuning,
  loadout: ModularLoadout,
  origin: ShotSpawnOrigin = DEFAULT_SHOT_ORIGIN
): SimStepEvents {
  const events = createEmptySimEvents();
  for (let i = 0; i < SUBSTEPS_PER_30FPS_FRAME; i++) {
    stepFixedArmorySim(state, tuning, loadout, origin, events);
  }
  return events;
}

/**
 * Accumulates real wall-clock delta (scaled by `tuning.timeScale`) when unpaused and executes
 * deterministic `FIXED_DT = 1/240s` steps with bounded catch-up (`MAX_CATCHUP_STEPS`).
 */
export function advanceFixedSimulation(
  state: FixedArmorySimState,
  wallDeltaSec: number,
  tuning: PhysicsTuning,
  loadout: ModularLoadout,
  origin: ShotSpawnOrigin = DEFAULT_SHOT_ORIGIN,
  eventsOut?: SimStepEvents
): SimStepEvents {
  const events = eventsOut ? resetSimEvents(eventsOut) : createEmptySimEvents();

  if (tuning.simPaused || !Number.isFinite(wallDeltaSec) || wallDeltaSec <= 0) {
    return events;
  }

  const clampedWall = Math.min(wallDeltaSec, 0.25);
  state.accumulator += clampedWall * Math.max(0, tuning.timeScale);

  let stepsRun = 0;
  while (state.accumulator >= FIXED_DT && stepsRun < MAX_CATCHUP_STEPS) {
    stepFixedArmorySim(state, tuning, loadout, origin, events);
    state.accumulator -= FIXED_DT;
    if (Math.abs(state.accumulator) <= ACCUMULATOR_RESIDUE_EPSILON) {
      state.accumulator = 0;
    }
    stepsRun++;
  }

  if (state.accumulator >= FIXED_DT) {
    const dropped = Math.floor(state.accumulator / FIXED_DT);
    state.overloadSteps += dropped;
    state.accumulator -= dropped * FIXED_DT;
  }

  return events;
}
