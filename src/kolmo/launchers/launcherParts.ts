import {
  LAUNCHER_SOCKETS,
  RAIL_SOCKETS,
  validateLauncherSpec,
  type LauncherPartRole,
  type LauncherSocketName,
  type LauncherSpec,
  type RailSocketName,
  type Vec3Tuple,
} from "./schema.js";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface LauncherJointSpec {
  readonly kind: "prismatic" | "revolute";
  readonly anchor: Vec3;
  readonly axis: Vec3;
  readonly limits: [number, number];
  readonly stiffness: number;
  readonly damping: number;
}

export interface LauncherPart {
  readonly name: string;
  readonly role: LauncherPartRole;
  readonly massKg: number;
  readonly center: Vec3;
  readonly size: Vec3;
  readonly joint?: LauncherJointSpec;
}

export interface LauncherDims {
  readonly receiverLength: number;
  readonly receiverWidth: number;
  readonly receiverHeight: number;
  readonly barrelLength: number;
  readonly barrelDiameter: number;
  readonly gripHeight: number;
  readonly magLength: number;
  readonly boltStroke: number;
  readonly hasStock: boolean;
  readonly hasPump: boolean;
  readonly hasScreen?: boolean;
}

export interface LauncherMasses {
  readonly receiver: number;
  readonly barrel: number;
  readonly bolt: number;
  readonly trigger: number;
  readonly magazine: number;
  readonly stock: number;
  readonly pump: number;
  readonly screen?: number;
}

export interface LauncherRecipe {
  readonly id: string;
  readonly label: string;
  readonly r2Key?: string;
  readonly armoryArchetype?: "pistol" | "revolver" | "smg" | "bolt-rifle" | "shotgun" | "rotary-gl" | "rpg";
  readonly spec: LauncherSpec;
  readonly dims: LauncherDims;
  readonly masses: LauncherMasses;
}

export type ResolvedLauncherSockets = Partial<Record<LauncherSocketName, Vec3Tuple>> & {
  readonly grip_primary: Vec3Tuple;
  readonly muzzle: Vec3Tuple;
};

function isPosFinite(v: number): boolean {
  return Number.isFinite(v) && v > 0;
}
function isNonNegFinite(v: number): boolean {
  return Number.isFinite(v) && v >= 0;
}

export function boxInertiaDiagonal(massKg: number, size: readonly [number, number, number]): Vec3 {
  if (
    !isNonNegFinite(massKg) ||
    !Array.isArray(size) ||
    size.length !== 3 ||
    !isNonNegFinite(size[0]) ||
    !isNonNegFinite(size[1]) ||
    !isNonNegFinite(size[2])
  ) {
    throw new RangeError("boxInertiaDiagonal: massKg and size components must be finite and >= 0");
  }
  const [x, y, z] = size;
  const k = massKg / 12;
  return [k * (y * y + z * z), k * (x * x + z * z), k * (x * x + y * y)];
}

export function buildLauncherParts(recipe: LauncherRecipe): LauncherPart[] {
  validateLauncherSpec(recipe.spec);
  const d = recipe.dims;
  const m = recipe.masses;
  if (
    !(
      isPosFinite(d.receiverLength) &&
      isPosFinite(d.receiverWidth) &&
      isPosFinite(d.receiverHeight) &&
      isPosFinite(d.barrelLength) &&
      isPosFinite(d.barrelDiameter) &&
      isPosFinite(d.gripHeight) &&
      isPosFinite(d.magLength) &&
      isPosFinite(d.boltStroke)
    )
  ) {
    throw new RangeError(`launcherParts(${recipe.id}): all dimensions must be finite and > 0`);
  }
  if (
    !(
      isPosFinite(m.receiver) &&
      isPosFinite(m.barrel) &&
      isPosFinite(m.bolt) &&
      isPosFinite(m.trigger) &&
      isPosFinite(m.magazine) &&
      isNonNegFinite(m.stock) &&
      isNonNegFinite(m.pump) &&
      (m.screen === undefined || isNonNegFinite(m.screen))
    )
  ) {
    throw new RangeError(`launcherParts(${recipe.id}): core part masses must be finite and > 0`);
  }
  const zBarrelCenter = d.receiverLength * 0.5 + d.barrelLength * 0.5;
  const yBarrel = d.receiverHeight * 0.25;
  const boltOmega = Math.max(90, 7.5 * recipe.spec.fireRateHz);
  const magDepthZ = 0.045;
  const triggerDepthZ = 0.016;
  const minClearanceZ = (magDepthZ + triggerDepthZ) * 0.5 + 0.01;
  const gripZ = recipe.spec.sockets.grip_primary?.[2] ?? -d.receiverLength * 0.2;
  const fwdGrip = d.hasStock && gripZ > 0;
  const magZ = fwdGrip
    ? Math.min(-d.receiverLength * 0.18, gripZ - minClearanceZ)
    : d.hasStock
      ? 0.04
      : -d.receiverLength * 0.18;
  const triggerZ = fwdGrip
    ? Math.max(gripZ + 0.025, magZ + minClearanceZ)
    : d.hasStock
      ? Math.min(-d.receiverLength * 0.12, magZ - minClearanceZ)
      : Math.max(d.receiverLength * 0.12, magZ + minClearanceZ);

  const parts: LauncherPart[] = [
    { name: "Receiver", role: "receiver", massKg: m.receiver, center: [0, 0, 0], size: [d.receiverWidth, d.receiverHeight, d.receiverLength] },
    { name: "Barrel", role: "barrel", massKg: m.barrel, center: [0, yBarrel, zBarrelCenter], size: [d.barrelDiameter, d.barrelDiameter, d.barrelLength] },
    {
      name: "Bolt",
      role: "bolt",
      massKg: m.bolt,
      center: [0, d.receiverHeight * 0.35, 0],
      size: [d.receiverWidth * 0.82, d.receiverHeight * 0.42, d.receiverLength * 0.55],
      joint: {
        kind: "prismatic",
        anchor: [0, d.receiverHeight * 0.35, 0],
        axis: [0, 0, 1],
        limits: [-d.boltStroke, 0],
        stiffness: boltOmega * boltOmega,
        damping: 2 * boltOmega,
      },
    },
    {
      name: "Trigger",
      role: "trigger",
      massKg: m.trigger,
      center: [0, -d.receiverHeight * 0.5 - 0.015, triggerZ],
      size: [d.receiverWidth * 0.28, 0.028, triggerDepthZ],
      joint: {
        kind: "revolute",
        anchor: [0, -d.receiverHeight * 0.5, triggerZ],
        axis: [1, 0, 0],
        limits: [0, 0.45],
        stiffness: 80,
        damping: 18,
      },
    },
    { name: "Magazine", role: "magazine", massKg: m.magazine, center: [0, -d.receiverHeight * 0.5 - d.magLength * 0.45, magZ], size: [d.receiverWidth * 0.68, d.magLength, magDepthZ] },
  ];

  if (d.hasStock && m.stock > 0) {
    const stockLen = d.receiverLength * 0.75;
    parts.push({
      name: "Stock",
      role: "stock",
      massKg: m.stock,
      center: [0, -d.receiverHeight * 0.1, -d.receiverLength * 0.5 - stockLen * 0.5],
      size: [d.receiverWidth * 0.85, d.receiverHeight * 1.1, stockLen],
    });
  }
  if (d.hasPump && m.pump > 0) {
    const pumpZ = d.receiverLength * 0.5 + d.barrelLength * 0.38;
    parts.push({
      name: "Pump",
      role: "pump",
      massKg: m.pump,
      center: [0, -d.receiverHeight * 0.1, pumpZ],
      size: [d.receiverWidth * 1.15, d.receiverHeight * 0.65, 0.14],
      joint: { kind: "prismatic", anchor: [0, -d.receiverHeight * 0.1, pumpZ], axis: [0, 0, 1], limits: [-0.095, 0], stiffness: 900, damping: 60 },
    });
  }
  if (d.hasScreen && (m.screen ?? 0.03) > 0) {
    parts.push({
      name: "Screen_Rect",
      role: "screen_rect",
      massKg: m.screen ?? 0.03,
      center: [0, d.receiverHeight * 0.52, -d.receiverLength * 0.32],
      size: [d.receiverWidth * 0.72, 0.024, 0.006],
    });
  }
  return parts;
}

export function fallbackRailSocket(d: LauncherDims, rail: RailSocketName): Vec3 {
  if (rail === "rail_top") return [0, d.receiverHeight * 0.5 + 0.008, 0];
  if (rail === "rail_under") return [0, -d.receiverHeight * 0.5 - 0.008, d.receiverLength * 0.35];
  return [0, d.receiverHeight * 0.25, d.receiverLength * 0.5 + d.barrelLength];
}

export function resolveLauncherSockets(recipe: LauncherRecipe): ResolvedLauncherSockets {
  const d = recipe.dims;
  const s = recipe.spec.sockets;
  const zMuzzle = d.receiverLength * 0.5 + d.barrelLength;
  const out: Partial<Record<LauncherSocketName, Vec3Tuple>> & { grip_primary: Vec3Tuple; muzzle: Vec3Tuple } = {
    grip_primary: s.grip_primary ?? [0, -d.receiverHeight * 0.5 - d.gripHeight * 0.5, -d.receiverLength * 0.2],
    muzzle: s.muzzle ?? [0, d.receiverHeight * 0.25, zMuzzle],
  };
  for (const key of LAUNCHER_SOCKETS) {
    const val = s[key];
    if (val !== undefined) out[key] = val;
  }
  if (recipe.spec.attachments) {
    for (const rail of RAIL_SOCKETS) {
      if (recipe.spec.attachments[rail] !== undefined && out[rail] === undefined) {
        out[rail] = fallbackRailSocket(d, rail);
      }
    }
  }
  return out;
}
