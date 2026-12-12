import { boxInertiaDiagonal, type Quat, type Vec3 } from "./launcherParts.js";

export interface MassBoxLike {
  readonly massKg: number;
  readonly center: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface LumpedInertiaProps {
  readonly massKg: number;
  readonly centerOfMass: Vec3;
  readonly inertiaDiagonal: Vec3;
  readonly inertiaOrientation: Quat;
  readonly inertiaTensor: readonly [Vec3, Vec3, Vec3];
}

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function isNonNegVec3(v: unknown): v is readonly [number, number, number] {
  return isFiniteVec3(v) && v[0] >= 0 && v[1] >= 0 && v[2] >= 0;
}

function mat3ToUnitQuat(r: readonly [Vec3, Vec3, Vec3]): Quat {
  const [r00, r01, r02] = r[0];
  const [r10, r11, r12] = r[1];
  const [r20, r21, r22] = r[2];
  const tr = r00 + r11 + r22;
  let x: number;
  let y: number;
  let z: number;
  let w: number;
  if (tr > 0) {
    const s = 2 * Math.sqrt(1 + tr);
    w = 0.25 * s;
    x = (r21 - r12) / s;
    y = (r02 - r20) / s;
    z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    x = 0.25 * s;
    y = (r10 + r01) / s;
    z = (r02 + r20) / s;
    w = (r21 - r12) / s;
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    x = (r10 + r01) / s;
    y = 0.25 * s;
    z = (r21 + r12) / s;
    w = (r02 - r20) / s;
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    x = (r02 + r20) / s;
    y = (r21 + r12) / s;
    z = 0.25 * s;
    w = (r10 - r01) / s;
  }
  const inv = (w < 0 ? -1 : 1) / Math.hypot(x, y, z, w);
  return [cleanZero(x * inv), cleanZero(y * inv), cleanZero(z * inv), cleanZero(w * inv)];
}

const JACOBI_PAIRS: readonly [number, number, number][] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 2, 0],
];

export function diagonalizeInertiaTensor(
  t00: number,
  t11: number,
  t22: number,
  t01: number,
  t02: number,
  t12: number,
): { inertiaDiagonal: Vec3; inertiaOrientation: Quat } {
  if (
    !(
      Number.isFinite(t00) &&
      Number.isFinite(t11) &&
      Number.isFinite(t22) &&
      Number.isFinite(t01) &&
      Number.isFinite(t02) &&
      Number.isFinite(t12)
    )
  ) {
    throw new RangeError("diagonalizeInertiaTensor: tensor components must be finite");
  }
  const a: [Vec3, Vec3, Vec3] = [
    [t00, t01, t02],
    [t01, t11, t12],
    [t02, t12, t22],
  ];
  const v: [Vec3, Vec3, Vec3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 32; iter++) {
    let best = 0;
    let maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) {
      maxOff = Math.abs(a[0][2]);
      best = 1;
    }
    if (Math.abs(a[1][2]) > maxOff) {
      maxOff = Math.abs(a[1][2]);
      best = 2;
    }
    const scale = Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]);
    if (maxOff <= 1e-15 * scale) break;
    const [p, q, r] = JACOBI_PAIRS[best];
    const apq = a[p][q];
    const tau = (a[q][q] - a[p][p]) / (2 * apq);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    a[p][p] -= t * apq;
    a[q][q] += t * apq;
    a[p][q] = 0;
    a[q][p] = 0;
    const arp = a[r][p];
    const arq = a[r][q];
    a[r][p] = c * arp - s * arq;
    a[p][r] = a[r][p];
    a[r][q] = s * arp + c * arq;
    a[q][r] = a[r][q];
    for (let i = 0; i < 3; i++) {
      const vip = v[i][p];
      const viq = v[i][q];
      v[i][p] = c * vip - s * viq;
      v[i][q] = s * vip + c * viq;
    }
  }
  return {
    inertiaDiagonal: [Math.max(0, a[0][0]), Math.max(0, a[1][1]), Math.max(0, a[2][2])],
    inertiaOrientation: mat3ToUnitQuat(v),
  };
}

export function sumLauncherBoxes(parts: readonly MassBoxLike[]): LumpedInertiaProps {
  let m = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of parts) {
    if (!Number.isFinite(p.massKg) || p.massKg < 0) {
      throw new RangeError("sumLauncherBoxes: part massKg must be finite and >= 0");
    }
    if (!isFiniteVec3(p.center)) {
      throw new RangeError("sumLauncherBoxes: part center must be finite [x, y, z]");
    }
    if (!isNonNegVec3(p.size)) {
      throw new RangeError("sumLauncherBoxes: part size must be finite and >= 0");
    }
    m += p.massKg;
    cx += p.massKg * p.center[0];
    cy += p.massKg * p.center[1];
    cz += p.massKg * p.center[2];
  }
  if (!(m > 0) || !Number.isFinite(m)) {
    throw new RangeError("sumLauncherBoxes: total mass must be finite and > 0");
  }
  cx /= m;
  cy /= m;
  cz /= m;
  let txx = 0;
  let tyy = 0;
  let tzz = 0;
  let txy = 0;
  let txz = 0;
  let tyz = 0;
  for (const p of parts) {
    const own = boxInertiaDiagonal(p.massKg, p.size);
    const dx = p.center[0] - cx;
    const dy = p.center[1] - cy;
    const dz = p.center[2] - cz;
    txx += own[0] + p.massKg * (dy * dy + dz * dz);
    tyy += own[1] + p.massKg * (dx * dx + dz * dz);
    tzz += own[2] + p.massKg * (dx * dx + dy * dy);
    txy -= p.massKg * dx * dy;
    txz -= p.massKg * dx * dz;
    tyz -= p.massKg * dy * dz;
  }
  const { inertiaDiagonal, inertiaOrientation } = diagonalizeInertiaTensor(txx, tyy, tzz, txy, txz, tyz);
  return {
    massKg: m,
    centerOfMass: [cleanZero(cx), cleanZero(cy), cleanZero(cz)],
    inertiaDiagonal,
    inertiaOrientation,
    inertiaTensor: [
      [txx, txy, txz],
      [txy, tyy, tyz],
      [txz, tyz, tzz],
    ],
  };
}
