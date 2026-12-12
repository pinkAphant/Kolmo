export const LAUNCHER_PART_ROLES = [
  "receiver",
  "bolt",
  "pump",
  "trigger",
  "magazine",
  "barrel",
  "stock",
  "screen_rect",
] as const;

export type LauncherPartRole = (typeof LAUNCHER_PART_ROLES)[number];

export const LAUNCHER_SOCKETS = [
  "grip_primary",
  "grip_secondary",
  "rail_top",
  "rail_under",
  "muzzle",
  "eject_port",
  "sight_align",
] as const;

export type LauncherSocketName = (typeof LAUNCHER_SOCKETS)[number];

export const RAIL_SOCKETS = ["rail_top", "rail_under", "muzzle"] as const;

export type RailSocketName = (typeof RAIL_SOCKETS)[number];

export const CHARACTER_SOCKETS = [
  "Socket_Hand_R",
  "Socket_Hand_L",
  "Socket_Head",
  "Socket_Back",
] as const;

export type CharacterSocketName = (typeof CHARACTER_SOCKETS)[number];

export type Vec3Tuple = readonly [number, number, number];

export interface AmmoSpec {
  readonly id: string;
  readonly muzzleSpeedMs: number;
  readonly massKg: number;
  readonly casingRadiusM: number;
  readonly casingLengthM: number;
  readonly tipRatio: number;
  readonly color: string;
}

export interface AttachmentSpec {
  readonly id: string;
  readonly rail: RailSocketName;
  readonly massKg: number;
  readonly glbKey?: string;
}

export interface LauncherSpec {
  readonly id: string;
  readonly ammoId: string;
  readonly fireRateHz: number;
  readonly magazineCapacity: number;
  readonly reloadSec: number;
  readonly recoilImpulseNs: number;
  readonly sockets: Partial<Record<LauncherSocketName, Vec3Tuple>>;
  readonly attachments?: Partial<Record<RailSocketName, AttachmentSpec>>;
}

export type DefaultAmmoId =
  | "pistol"
  | "magnum_44"
  | "rifle"
  | "shells_12g"
  | "grenade_40mm"
  | "laser"
  | "orb"
  | "rocket";

export const DEFAULT_AMMO_CATALOG: Readonly<Record<DefaultAmmoId, AmmoSpec>> & Readonly<Record<string, AmmoSpec>> = Object.freeze({
  pistol: Object.freeze<AmmoSpec>({
    id: "pistol",
    muzzleSpeedMs: 360,
    massKg: 0.008,
    casingRadiusM: 0.0049,
    casingLengthM: 0.019,
    tipRatio: 0.35,
    color: "#E3A83B",
  }),
  magnum_44: Object.freeze<AmmoSpec>({
    id: "magnum_44",
    muzzleSpeedMs: 440,
    massKg: 0.0155,
    casingRadiusM: 0.0056,
    casingLengthM: 0.0326,
    tipRatio: 0.32,
    color: "#DF9E34",
  }),
  rifle: Object.freeze<AmmoSpec>({
    id: "rifle",
    muzzleSpeedMs: 880,
    massKg: 0.004,
    casingRadiusM: 0.0048,
    casingLengthM: 0.045,
    tipRatio: 0.45,
    color: "#D68A28",
  }),
  shells_12g: Object.freeze<AmmoSpec>({
    id: "shells_12g",
    muzzleSpeedMs: 400,
    massKg: 0.032,
    casingRadiusM: 0.01,
    casingLengthM: 0.07,
    tipRatio: 0,
    color: "#C83228",
  }),
  grenade_40mm: Object.freeze<AmmoSpec>({
    id: "grenade_40mm",
    muzzleSpeedMs: 76,
    massKg: 0.23,
    casingRadiusM: 0.02,
    casingLengthM: 0.046,
    tipRatio: 0.42,
    color: "#6B8E23",
  }),
  laser: Object.freeze<AmmoSpec>({
    id: "laser",
    muzzleSpeedMs: 1200,
    massKg: 0.0001,
    casingRadiusM: 0,
    casingLengthM: 0,
    tipRatio: 0,
    color: "#26E3E8",
  }),
  orb: Object.freeze<AmmoSpec>({
    id: "orb",
    muzzleSpeedMs: 42,
    massKg: 0.12,
    casingRadiusM: 0,
    casingLengthM: 0,
    tipRatio: 0,
    color: "#E3782A",
  }),
  rocket: Object.freeze<AmmoSpec>({
    id: "rocket",
    muzzleSpeedMs: 95,
    massKg: 1.4,
    casingRadiusM: 0.035,
    casingLengthM: 0.32,
    tipRatio: 0.3,
    color: "#D93832",
  }),
});

function isFiniteVec3(v: unknown): v is Vec3Tuple {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

export function validateLauncherSpec(spec: LauncherSpec): void {
  if (!spec.id || typeof spec.id !== "string") throw new Error("LauncherSpec: missing id");
  if (!spec.ammoId || typeof spec.ammoId !== "string") {
    throw new Error(`LauncherSpec(${spec.id}): missing ammoId`);
  }
  if (!Number.isFinite(spec.fireRateHz) || spec.fireRateHz <= 0) {
    throw new RangeError(`LauncherSpec(${spec.id}): fireRateHz must be finite and > 0`);
  }
  if (
    !Number.isFinite(spec.magazineCapacity) ||
    !Number.isInteger(spec.magazineCapacity) ||
    spec.magazineCapacity < 1
  ) {
    throw new RangeError(`LauncherSpec(${spec.id}): magazineCapacity must be a finite integer >= 1`);
  }
  if (!Number.isFinite(spec.reloadSec) || spec.reloadSec < 0) {
    throw new RangeError(`LauncherSpec(${spec.id}): reloadSec must be finite and >= 0`);
  }
  if (!Number.isFinite(spec.recoilImpulseNs) || spec.recoilImpulseNs < 0) {
    throw new RangeError(`LauncherSpec(${spec.id}): recoilImpulseNs must be finite and >= 0`);
  }
  if (!spec.sockets || !isFiniteVec3(spec.sockets.grip_primary)) {
    throw new Error(`LauncherSpec(${spec.id}): missing or non-finite grip_primary socket`);
  }
  if (!isFiniteVec3(spec.sockets.muzzle)) {
    throw new Error(`LauncherSpec(${spec.id}): missing or non-finite muzzle socket`);
  }
  for (const [sockName, pos] of Object.entries(spec.sockets)) {
    if (!(LAUNCHER_SOCKETS as readonly string[]).includes(sockName)) {
      throw new RangeError(`LauncherSpec(${spec.id}): unknown socket "${sockName}"`);
    }
    if (pos !== undefined && !isFiniteVec3(pos)) {
      throw new RangeError(`LauncherSpec(${spec.id}): socket "${sockName}" must be finite [x, y, z]`);
    }
  }
  if (spec.attachments) {
    for (const [rail, att] of Object.entries(spec.attachments)) {
      if (att === undefined) continue;
      if (!(RAIL_SOCKETS as readonly string[]).includes(rail)) {
        throw new RangeError(`LauncherSpec(${spec.id}): unknown attachment rail "${rail}"`);
      }
      if (!att || typeof att.id !== "string" || att.id.trim().length === 0) {
        throw new Error(`LauncherSpec(${spec.id}): attachment on "${rail}" missing id`);
      }
      if (att.rail !== rail) {
        throw new RangeError(
          `LauncherSpec(${spec.id}): attachment "${att.id}" rail "${String(att.rail)}" does not match slot "${rail}"`,
        );
      }
      if (!Number.isFinite(att.massKg) || att.massKg < 0) {
        throw new RangeError(`LauncherSpec(${spec.id}): attachment on "${rail}" must have finite massKg >= 0`);
      }
    }
  }
}
