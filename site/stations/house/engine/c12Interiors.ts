import * as THREE from 'three';
import { poseToFloat, worldSockets, wrapYaw } from '@khr3/c12';
import type { HousePiece } from '../types/houseSchema';
import { clampWallOpening } from './c12Geometries';
import { sameEdgePose } from './houseRecipes';
import { cadBox, cadCylinder, cadTriFrustum, mergeCadParts, mm } from './cad/cadOps';
import { C12_SKIN_THEMES, type C12SkinPalette, type C12SkinThemeId } from './cad/rgb555Materials';

export type InteriorStyleId = 'auto' | 'none' | 'living' | 'marine' | 'diner' | 'workshop';

export const INTERIOR_STYLE_LIST: ReadonlyArray<{ id: InteriorStyleId; label: string }> = [
  { id: 'auto', label: 'Auto Interior' },
  { id: 'living', label: 'Cabin & Living' },
  { id: 'marine', label: 'Helm & Galley' },
  { id: 'diner', label: 'Booth & Counter' },
  { id: 'workshop', label: 'Bench & Crates' },
  { id: 'none', label: 'Bare Shell' },
];

export type InteriorModuleKind = 'helm' | 'berth' | 'galley' | 'dinette' | 'workbench' | 'triBerth';

export interface InteriorStaticBoxCollider {
  readonly size: [number, number, number];
  readonly localPos: [number, number, number];
}

export interface InteriorArticulatedChild {
  readonly suffix: string;
  readonly kind: 'cabinetDoor' | 'supplyCrate';
  readonly localPos: [number, number, number];
  readonly size: [number, number, number];
  readonly mass: number;
  readonly revoluteLimits: [number, number] | null;
}

export interface PlannedInteriorCell {
  readonly id: string;
  readonly moduleKind: InteriorModuleKind;
  readonly position: [number, number, number];
  readonly yaw: number;
  readonly staticColliders: readonly InteriorStaticBoxCollider[];
  readonly dynamicChildren: readonly InteriorArticulatedChild[];
}

function resolveConcreteStyle(style: InteriorStyleId, skinTheme: C12SkinThemeId): Exclude<InteriorStyleId, 'auto'> {
  if (style !== 'auto') return style;
  if (skinTheme === 'marine') return 'marine';
  if (skinTheme === 'diner') return 'diner';
  if (skinTheme === 'industrial') return 'workshop';
  return 'living';
}

function cellHash(x: number, y: number, z: number): number {
  const ix = Math.round(x * 4) | 0;
  const iy = Math.round(y * 4) | 0;
  const iz = Math.round(z * 4) | 0;
  let h = (ix * 374761393) ^ (iy * 668265263) ^ (iz * 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic C12 room topology analyzer:
 * - Inspects every `FoundationSquare`, `Floor`, `FoundationTriangle`, and `FloorTriangle`.
 * - Excludes stairwell footprints (both base and upper arrival cells).
 * - Finds perimeter walls vs open passages vs traversable doorways (`sillM <= 0.25`) so
 *   furniture docks cleanly against a solid or window wall without ever blocking a doorway!
 */
export function planC12Interiors(
  pieces: readonly HousePiece[],
  style: InteriorStyleId,
  skinTheme: C12SkinThemeId,
): PlannedInteriorCell[] {
  const resolved = resolveConcreteStyle(style, skinTheme);
  if (resolved === 'none') return [];

  const stairsPositions = pieces
    .filter((p) => p.kind === 'Stairs')
    .map((p) => poseToFloat(p.pose).position);

  const edgeWalls = pieces.filter((p) => p.kind === 'Wall' || p.kind === 'Doorway');
  if (edgeWalls.length === 0) return [];

  const out: PlannedInteriorCell[] = [];
  let helmPlaced = false;

  // Sort cells back-to-front (+Z/-Z) so forward marine cabin cell reliably receives the bridge helm
  const slabPieces = pieces
    .filter(
      (p) =>
        p.kind === 'FoundationSquare' ||
        p.kind === 'Floor' ||
        p.kind === 'FoundationTriangle' ||
        p.kind === 'FloorTriangle',
    )
    .slice()
    .sort((a, b) => {
      const pa = poseToFloat(a.pose).position;
      const pb = poseToFloat(b.pose).position;
      if (Math.abs(pa[1] - pb[1]) > 0.2) return pa[1] - pb[1];
      return pa[2] - pb[2];
    });

  for (const slab of slabPieces) {
    const { position: [sx, sy, sz], yaw: slabYaw } = poseToFloat(slab.pose);

    // Skip cells occupied by Stairs at this storey or arrived into from Stairs 3m below
    const hasStairConflict = stairsPositions.some(
      (sp) =>
        Math.hypot(sp[0] - sx, sp[2] - sz) < 1.35 &&
        (Math.abs(sp[1] - sy) < 0.4 || Math.abs(sp[1] + 3.0 - sy) < 0.4),
    );
    if (hasStairConflict) continue;

    const tmplKind =
      slab.kind === 'FoundationTriangle' || slab.kind === 'FloorTriangle'
        ? 'FoundationTriangle'
        : 'FoundationSquare';
    const edgeSockets = worldSockets(tmplKind, slab.pose).filter((s) => s.kind === 'edge');

    const safeBackSocketYaws: number[] = [];
    let enclosedWalls = 0;

    for (const sock of edgeSockets) {
      const match = edgeWalls.find((w) => sameEdgePose(w.pose, { pos: sock.mid, yaw: sock.yaw }));
      if (!match) continue;
      enclosedWalls++;
      if (match.kind === 'Wall') {
        safeBackSocketYaws.push(sock.yaw);
      } else if (match.kind === 'Doorway') {
        const op = clampWallOpening(match.opening);
        // High-sill windows (> 0.55m) are great backdrops for helms, desks, dinette tables, and berths!
        if (op.sillM >= 0.55) {
          safeBackSocketYaws.push(sock.yaw);
        }
      }
    }

    if (enclosedWalls === 0 || safeBackSocketYaws.length === 0) continue;

    if (tmplKind === 'FoundationTriangle') {
      // Furnish enclosed C12 triangle alcoves / boat bow cabins with a custom V-berth / nook bench
      out.push({
        id: `int_${slab.id}`,
        moduleKind: 'triBerth',
        position: [sx, sy, sz],
        yaw: slabYaw,
        staticColliders: [{ size: [1.35, 0.46, 0.95], localPos: [0, 0.23, 0.12] }],
        dynamicChildren: [],
      });
      continue;
    }

    // Orient furniture module so its back (`-Z` in local module frame, `z ≈ -1.05m`) sits against `chosenYaw` edge!
    // In `@khr3/c12`, yaw step `k` points along `(+sin(k*30°), 0, +cos(k*30°))` in Three.js (`rotY`).
    // Wait: let's match `poseToFloat` yaw directly via `poseToFloat({ pos: slab.pose.pos, yaw: wrapYaw(chosenSocketYaw + 6) }).yaw`!
    const chosenSocketYaw = safeBackSocketYaws[0];
    const moduleYaw = poseToFloat({ pos: slab.pose.pos, yaw: wrapYaw(chosenSocketYaw + 6) }).yaw;
    const h = cellHash(sx, sy, sz);

    let moduleKind: InteriorModuleKind;
    if (resolved === 'marine') {
      if (!helmPlaced) {
        moduleKind = 'helm';
        helmPlaced = true;
      } else {
        const cycle: InteriorModuleKind[] = ['galley', 'berth', 'dinette'];
        moduleKind = cycle[h % cycle.length];
      }
    } else if (resolved === 'diner') {
      moduleKind = h % 2 === 0 ? 'dinette' : 'galley';
    } else if (resolved === 'workshop') {
      moduleKind = h % 3 === 0 ? 'berth' : 'workbench';
    } else {
      const cycle: InteriorModuleKind[] = ['berth', 'dinette', 'galley'];
      moduleKind = cycle[h % cycle.length];
    }

    if (moduleKind === 'helm') {
      out.push({
        id: `int_${slab.id}`,
        moduleKind,
        position: [sx, sy, sz],
        yaw: moduleYaw,
        staticColliders: [
          { size: [1.55, 0.96, 0.68], localPos: [0, 0.48, -0.95] },
          { size: [0.58, 0.52, 0.58], localPos: [0, 0.26, -0.12] },
        ],
        dynamicChildren: [],
      });
    } else if (moduleKind === 'galley') {
      out.push({
        id: `int_${slab.id}`,
        moduleKind,
        position: [sx, sy, sz],
        yaw: moduleYaw,
        staticColliders: [{ size: [1.92, 0.88, 0.64], localPos: [0, 0.44, -1.04] }],
        dynamicChildren: [
          {
            suffix: 'CabDoor',
            kind: 'cabinetDoor',
            localPos: [-0.88, 0.08, -0.71],
            size: [0.56, 0.68, 0.04],
            mass: 4.5,
            revoluteLimits: [0, Number((Math.PI * 0.52).toFixed(4))],
          },
        ],
      });
    } else if (moduleKind === 'dinette') {
      out.push({
        id: `int_${slab.id}`,
        moduleKind,
        position: [sx, sy, sz],
        yaw: moduleYaw,
        staticColliders: [
          { size: [1.1, 0.74, 0.72], localPos: [0, 0.37, -0.78] },
          { size: [0.52, 0.48, 1.05], localPos: [-0.88, 0.24, -0.78] },
          { size: [0.52, 0.48, 1.05], localPos: [0.88, 0.24, -0.78] },
        ],
        dynamicChildren: [],
      });
    } else if (moduleKind === 'workbench') {
      out.push({
        id: `int_${slab.id}`,
        moduleKind,
        position: [sx, sy, sz],
        yaw: moduleYaw,
        staticColliders: [{ size: [1.96, 0.88, 0.68], localPos: [0, 0.44, -1.02] }],
        dynamicChildren: [
          {
            suffix: 'SupplyCrate',
            kind: 'supplyCrate',
            localPos: [0.68, 0.26, -0.25],
            size: [0.48, 0.48, 0.48],
            mass: 8.0,
            revoluteLimits: null,
          },
        ],
      });
    } else {
      // 'berth'
      out.push({
        id: `int_${slab.id}`,
        moduleKind: 'berth',
        position: [sx, sy, sz],
        yaw: moduleYaw,
        staticColliders: [
          { size: [1.96, 0.52, 1.02], localPos: [-0.24, 0.26, -0.85] },
          { size: [0.52, 0.62, 0.52], localPos: [1.02, 0.31, -1.05] },
        ],
        dynamicChildren: [],
      });
    }
  }

  return out;
}

/** Builds volume-disjoint static 3D CAD furniture geometry in local cell coordinates (`-Z` against back wall). */
export function buildInteriorModuleStaticGeo(
  kind: InteriorModuleKind,
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const pal: C12SkinPalette = C12_SKIN_THEMES[themeId] ?? C12_SKIN_THEMES.rambler;
  const parts: THREE.BufferGeometry[] = [];

  if (kind === 'triBerth') {
    parts.push(cadTriFrustum(mm(2), mm(280), mm(260), mm(310), pal.doorFrame));
    parts.push(cadTriFrustum(mm(280), mm(410), mm(235), mm(250), pal.wallExteriorAccent));
    parts.push(cadCylinder(mm(140), mm(160), mm(44), 6, 0, mm(432), 0, pal.stairTread));
    parts.push(cadCylinder(mm(46), mm(58), mm(140), 6, 0, mm(524), 0, pal.hardwareMetal));
    return mergeCadParts(parts);
  }

  if (kind === 'helm') {
    parts.push(cadBox(1.54, 0.768, 0.62, 0, 0.386, -0.98, pal.plinthBase));
    parts.push(cadBox(1.6, 0.06, 0.68, 0, 0.8, -0.96, pal.stairTread));
    parts.push(cadBox(1.42, 0.26, 0.34, 0, 0.96, -1.06, pal.roofSeam, { rx: 0.26 }));
    parts.push(cadBox(0.46, 0.2, 0.03, -0.34, 0.995, -0.875, pal.glassTint, { rx: 0.26 }));
    parts.push(cadBox(0.46, 0.2, 0.03, 0.34, 0.995, -0.875, pal.glassTint, { rx: 0.26 }));
    parts.push(cadBox(0.14, 0.09, 0.18, 0.56, 0.875, -0.78, pal.hardwareMetal));
    parts.push(cadCylinder(0.014, 0.014, 0.16, 6, 0.56, 0.98, -0.76, pal.doorPanel, { rx: 0.35 }));
    parts.push(cadCylinder(0.055, 0.07, 0.24, 6, -0.24, 0.88, -0.64, pal.hardwareMetal, { rx: 0.95 }));
    parts.push(cadCylinder(0.23, 0.23, 0.034, 12, -0.24, 0.96, -0.52, pal.doorFrame, { rx: 0.95 }));
    parts.push(cadCylinder(0.05, 0.05, 0.04, 6, -0.24, 0.985, -0.49, pal.hardwareMetal, { rx: 0.95 }));
    // Captain's pedestal chair (`y >= 2mm`)
    parts.push(cadCylinder(0.22, 0.26, 0.048, 8, -0.2, 0.026, -0.06, pal.roofSeam));
    parts.push(cadCylinder(0.05, 0.05, 0.405, 6, -0.2, 0.2525, -0.06, pal.hardwareMetal));
    parts.push(cadBox(0.52, 0.09, 0.5, -0.2, 0.5, -0.06, pal.doorPanel));
    parts.push(cadBox(0.5, 0.44, 0.09, -0.2, 0.77, 0.16, pal.doorPanel, { rx: -0.12 }));
    return mergeCadParts(parts);
  }

  if (kind === 'galley') {
    // Disjoint right carcass + left side/back surround leaving clear bay `[-0.88..-0.32]` for KHR hinged `CabDoor`
    parts.push(cadBox(1.24, 0.818, 0.58, 0.32, 0.411, -1.06, pal.wallTrim));
    parts.push(cadBox(0.64, 0.818, 0.46, -0.62, 0.411, -1.12, pal.plinthBase));
    parts.push(cadBox(0.06, 0.818, 0.58, -0.91, 0.411, -1.06, pal.wallTrim));
    parts.push(cadBox(1.96, 0.06, 0.66, 0, 0.85, -1.04, pal.stairTread));
    parts.push(cadBox(1.96, 0.14, 0.04, 0, 0.95, -1.35, pal.wallExteriorAccent));
    // Sink rim & faucet strictly above `y = 0.88`
    parts.push(cadBox(0.52, 0.024, 0.4, -0.46, 0.892, -1.04, pal.roofSeam));
    parts.push(cadCylinder(0.018, 0.022, 0.2, 6, -0.46, 0.98, -1.24, pal.hardwareMetal));
    parts.push(cadBox(0.03, 0.03, 0.14, -0.46, 1.095, -1.18, pal.hardwareMetal));
    // Dual burner hob strictly above `y = 0.88`
    parts.push(cadBox(0.58, 0.022, 0.42, 0.46, 0.891, -1.04, pal.plinthBase));
    parts.push(cadCylinder(0.1, 0.1, 0.018, 8, 0.31, 0.911, -1.04, pal.hardwareMetal));
    parts.push(cadCylinder(0.1, 0.1, 0.018, 8, 0.61, 0.911, -1.04, pal.hardwareMetal));
    // Proud drawer & cupboard fronts (`z < -0.77` carcass front is `-0.77`, fronts at `-0.755`)
    for (const dy of [0.24, 0.56]) {
      parts.push(cadBox(0.54, 0.26, 0.028, 0.08, dy, -0.754, pal.doorPanel));
      parts.push(cadBox(0.14, 0.024, 0.024, 0.08, dy, -0.728, pal.hardwareMetal));
    }
    parts.push(cadBox(0.52, 0.66, 0.028, 0.66, 0.42, -0.754, pal.doorPanel));
    // Overhead shelf
    parts.push(cadBox(1.76, 0.044, 0.32, 0, 1.72, -1.2, pal.stairTread));
    parts.push(cadCylinder(0.07, 0.06, 0.15, 6, -0.52, 1.817, -1.18, pal.wallExteriorAccent));
    parts.push(cadCylinder(0.07, 0.06, 0.15, 6, -0.32, 1.817, -1.18, pal.doorPanel));
    return mergeCadParts(parts);
  }

  if (kind === 'dinette') {
    for (const sx of [-1, 1]) {
      const bx = sx * 0.92;
      parts.push(cadBox(0.52, 0.408, 1.06, bx, 0.206, -0.82, pal.doorFrame));
      parts.push(cadBox(0.4, 0.09, 1.04, bx - sx * 0.05, 0.455, -0.82, pal.doorPanel));
      parts.push(cadBox(0.1, 0.48, 1.04, bx + sx * 0.21, 0.65, -0.82, pal.doorPanel));
    }
    parts.push(cadCylinder(0.24, 0.28, 0.04, 8, 0, 0.022, -0.82, pal.hardwareMetal));
    parts.push(cadCylinder(0.055, 0.055, 0.65, 6, 0, 0.367, -0.82, pal.hardwareMetal));
    parts.push(cadBox(1.04, 0.056, 0.92, 0, 0.72, -0.82, pal.stairTread));
    parts.push(cadCylinder(0.07, 0.09, 0.15, 6, 0, 0.823, -1.04, pal.hardwareMetal));
    return mergeCadParts(parts);
  }

  if (kind === 'workbench') {
    for (const sx of [-0.84, 0.84]) {
      for (const sz of [-1.28, -0.74]) {
        parts.push(cadBox(0.09, 0.81, 0.09, sx, 0.407, sz, pal.roofSeam));
      }
    }
    parts.push(cadBox(1.58, 0.048, 0.44, 0, 0.24, -1.01, pal.plinthBase));
    parts.push(cadBox(1.94, 0.076, 0.68, 0, 0.85, -1.01, pal.stairTread));
    parts.push(cadBox(0.22, 0.13, 0.26, -0.68, 0.953, -0.76, pal.wallExteriorAccent));
    parts.push(cadCylinder(0.015, 0.015, 0.2, 6, -0.68, 0.953, -0.59, pal.hardwareMetal, { rz: Math.PI * 0.5 }));
    parts.push(cadBox(1.82, 0.68, 0.036, 0, 1.32, -1.33, pal.plinthBase));
    parts.push(cadBox(0.42, 0.08, 0.026, -0.45, 1.38, -1.298, pal.plinthTrim));
    parts.push(cadBox(0.32, 0.12, 0.026, 0.38, 1.32, -1.298, pal.hardwareMetal));
    return mergeCadParts(parts);
  }

  // 'berth': Disjoint bedstead frame, head/footboards, mattress, blanket & nightstand
  parts.push(cadBox(1.86, 0.298, 1.0, -0.24, 0.151, -0.86, pal.doorFrame));
  parts.push(cadBox(0.08, 0.718, 1.04, -1.21, 0.361, -0.86, pal.doorFrame));
  parts.push(cadBox(0.08, 0.498, 1.04, 0.73, 0.251, -0.86, pal.doorFrame));
  parts.push(cadBox(0.68, 0.14, 0.92, -0.82, 0.37, -0.86, pal.wallInterior)); // exposed sheet head section
  parts.push(cadBox(1.16, 0.154, 0.94, 0.1, 0.377, -0.86, pal.wallExteriorAccent)); // blanket foot section
  parts.push(cadBox(0.34, 0.1, 0.68, -0.92, 0.49, -0.86, pal.wallTrim, { rz: -0.12 }));
  // Nightstand locker
  parts.push(cadBox(0.5, 0.568, 0.5, 1.04, 0.286, -1.08, pal.doorFrame));
  parts.push(cadBox(0.54, 0.046, 0.54, 1.04, 0.593, -1.08, pal.stairTread));
  parts.push(cadBox(0.4, 0.42, 0.026, 1.04, 0.3, -0.816, pal.doorPanel));
  parts.push(cadCylinder(0.075, 0.1, 0.18, 6, 1.04, 0.706, -1.08, pal.hardwareMetal));
  return mergeCadParts(parts);
}

/** Builds volume-disjoint articulated or dynamic KHR child prop geometry. */
export function buildInteriorDynamicChildGeo(
  kind: InteriorArticulatedChild['kind'],
  size: [number, number, number],
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const pal: C12SkinPalette = C12_SKIN_THEMES[themeId] ?? C12_SKIN_THEMES.rambler;
  const [w, h, d] = size;
  const parts: THREE.BufferGeometry[] = [];

  if (kind === 'cabinetDoor') {
    parts.push(cadBox(w, h, d, w * 0.5, h * 0.5, 0, pal.doorPanel));
    parts.push(cadBox(w - 0.1, h - 0.12, 0.008, w * 0.5, h * 0.5, d * 0.5 + 0.004, pal.doorAccent));
    parts.push(cadBox(0.024, 0.12, 0.036, w - 0.05, h * 0.55, d * 0.5 + 0.026, pal.hardwareMetal));
    return mergeCadParts(parts);
  }

  // 'supplyCrate': Disjoint core box + proud top/bottom/corner batten straps
  const coreW = w - 0.044;
  const coreH = h - 0.044;
  const coreD = d - 0.044;
  parts.push(cadBox(coreW, coreH, coreD, 0, 0, 0, pal.stairTread));
  const band = 0.052;
  const midH = Math.max(0.04, h - band * 2);
  for (const sy of [-1, 1]) {
    parts.push(cadBox(w, band, d, 0, sy * (h * 0.5 - band * 0.5), 0, pal.doorFrame));
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(cadBox(band, midH, band, sx * (w * 0.5 - band * 0.5), 0, sz * (d * 0.5 - band * 0.5), pal.roofSeam));
    }
  }
  parts.push(cadBox(coreW * 0.6, 0.058, 0.012, 0, 0.02, coreD * 0.5 + 0.006, pal.plinthTrim));
  parts.push(cadBox(coreW * 0.6, 0.058, 0.012, 0, 0.02, -coreD * 0.5 - 0.006, pal.plinthTrim));
  return mergeCadParts(parts);
}
