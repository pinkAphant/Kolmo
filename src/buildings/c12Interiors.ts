import { poseToFloat, worldSockets, wrapYaw } from '@khr3/c12';
import type { C12SkinThemeId, HousePiece, InteriorStyleId } from './houseSchema.ts';
import { clampWallOpening } from './c12Geometries.ts';
import { sameEdgePose } from './houseRecipes.ts';

export type { InteriorStyleId };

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
 *   furniture docks cleanly against a solid or window wall without blocking doorways.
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
    const {
      position: [sx, sy, sz],
      yaw: slabYaw,
    } = poseToFloat(slab.pose);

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
        if (op.sillM >= 0.55) {
          safeBackSocketYaws.push(sock.yaw);
        }
      }
    }

    if (enclosedWalls === 0 || safeBackSocketYaws.length === 0) continue;

    if (tmplKind === 'FoundationTriangle') {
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

    const chosenSocketYaw = safeBackSocketYaws[0]!;
    const moduleYaw = poseToFloat({ pos: slab.pose.pos, yaw: wrapYaw(chosenSocketYaw + 6) }).yaw;
    const h = cellHash(sx, sy, sz);

    let moduleKind: InteriorModuleKind;
    if (resolved === 'marine') {
      if (!helmPlaced) {
        moduleKind = 'helm';
        helmPlaced = true;
      } else {
        const cycle: InteriorModuleKind[] = ['galley', 'berth', 'dinette'];
        moduleKind = cycle[h % cycle.length]!;
      }
    } else if (resolved === 'diner') {
      moduleKind = h % 2 === 0 ? 'dinette' : 'galley';
    } else if (resolved === 'workshop') {
      moduleKind = h % 3 === 0 ? 'berth' : 'workbench';
    } else {
      const cycle: InteriorModuleKind[] = ['berth', 'dinette', 'galley'];
      moduleKind = cycle[h % cycle.length]!;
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
