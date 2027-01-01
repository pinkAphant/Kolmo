import { indexedDrawing, recordPanel } from "@khr3/cad/drawing";
import * as THREE from 'three';
import {
    buildQuadShellMesh,
    buildSharedShellOffsetMap,
    finalizeGeometry,
    qMm,
    translateFaces,
    type SharedShellOffsets,
    type ShellFace,
    type Vec3,
} from '@khr3/cad/mesh';

export type MutableVec3 = [number, number, number];

export interface HullStationSpec {
  z: number;
  yBot: number;
  yChineLow: number;
  yBelt: number;
  yShoulder: number;
  yCrown: number;
  wBelly: number;
  wChineLow: number;
  wBelt: number;
  wShoulder: number;
  wCrown: number;
  crownDrop?: number;
  bellyRise?: number;
  xCenter?: number;
}

export const HULL_ROW_COUNT = 12;

export interface HullPatchRange {
  s0: number;
  s1: number;
  strips: readonly number[];
}

export interface HullCoverageReport {
  readonly hullLabel: string;
  readonly spanCount: number;
  readonly expectedQuads: number;
  readonly missing: readonly { s: number; strip: number }[];
  readonly duplicated: readonly { s: number; strip: number; panels: readonly string[] }[];
}

export interface IndexedCraftHull {
  readonly drawing: ReturnType<typeof indexedDrawing>;
  readonly label: string;
  readonly stations: readonly HullStationSpec[];
  readonly rings: readonly (readonly MutableVec3[])[];
  readonly allFaces: readonly ShellFace[];
  readonly sharedOffsets: SharedShellOffsets;
  readonly extractedBy: ReadonlyMap<string, readonly string[]>;
  point(stationIdx: number, rowIdx: number): Vec3;
  recordExtraction(s: number, strip: number, panelName: string): void;
  getCoverageReport(): HullCoverageReport;
}

export const HULL_STRIPS = {
  ALL: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const,
  DORSAL_CROWN: [0, 11] as const,
  UPPER_DECK: [0, 1, 10, 11] as const,
  CANOPY_BUBBLE: [0, 1, 10, 11] as const,
  CANOPY_WIDE: [0, 1, 2, 9, 10, 11] as const,
  DOOR_PORT: [2, 3] as const,
  DOOR_STBD: [8, 9] as const,
  UPPER_SIDE_PORT: [2] as const,
  UPPER_SIDE_STBD: [9] as const,
  LOWER_TUB: [3, 4, 5, 6, 7, 8] as const,
  LOWER_BELLY_ONLY: [4, 5, 6, 7] as const,
  BELLY_KEEL: [5, 6] as const,
  SIDES_AND_BELLY: [2, 3, 4, 5, 6, 7, 8, 9] as const,
  LOWER_CHINES_AND_BELLY: [3, 4, 5, 6, 7, 8] as const,
} as const;

export function evaluateHullRing(st: HullStationSpec): MutableVec3[] {
  const xc = st.xCenter ?? 0;
  const z = qMm(st.z);
  const cDrop = st.crownDrop ?? Math.max(0.01, (st.yCrown - st.yShoulder) * 0.18);
  const bRise = st.bellyRise ?? Math.max(0.008, (st.yChineLow - st.yBot) * 0.16);

  return [
    [qMm(xc), qMm(st.yCrown), z],
    [qMm(xc + st.wCrown), qMm(st.yCrown - cDrop), z],
    [qMm(xc + st.wShoulder), qMm(st.yShoulder), z],
    [qMm(xc + st.wBelt), qMm(st.yBelt), z],
    [qMm(xc + st.wChineLow), qMm(st.yChineLow), z],
    [qMm(xc + st.wBelly), qMm(st.yBot + bRise), z],
    [qMm(xc), qMm(st.yBot), z],
    [qMm(xc - st.wBelly), qMm(st.yBot + bRise), z],
    [qMm(xc - st.wChineLow), qMm(st.yChineLow), z],
    [qMm(xc - st.wBelt), qMm(st.yBelt), z],
    [qMm(xc - st.wShoulder), qMm(st.yShoulder), z],
    [qMm(xc - st.wCrown), qMm(st.yCrown - cDrop), z],
  ];
}

function emitStripFace(rAft: readonly MutableVec3[], rFwd: readonly MutableVec3[], strip: number): ShellFace | null {
  const i0 = ((strip % HULL_ROW_COUNT) + HULL_ROW_COUNT) % HULL_ROW_COUNT;
  const i1 = (i0 + 1) % HULL_ROW_COUNT;
  const a0 = rAft[i0]!, a1 = rAft[i1]!;
  const f0 = rFwd[i0]!, f1 = rFwd[i1]!;

  const aftCollapsed =
    Math.abs(a0[0] - a1[0]) < 1e-4 && Math.abs(a0[1] - a1[1]) < 1e-4 && Math.abs(a0[2] - a1[2]) < 1e-4;
  const fwdCollapsed =
    Math.abs(f0[0] - f1[0]) < 1e-4 && Math.abs(f0[1] - f1[1]) < 1e-4 && Math.abs(f0[2] - f1[2]) < 1e-4;

  if (aftCollapsed && fwdCollapsed) return null;
  if (aftCollapsed) return [a0, f0, f1];
  if (fwdCollapsed) return [a0, f0, a1];
  return [a0, f0, f1, a1];
}

const hullAuditStack: IndexedCraftHull[][] = [];

export function beginHullAudit(): void {
  hullAuditStack.push([]);
}

export function endHullAudit(): IndexedCraftHull[] {
  return hullAuditStack.pop() ?? [];
}

export function buildIndexedCraftHull(stationsInput: readonly HullStationSpec[], label?: string): IndexedCraftHull {
  const stations = [...stationsInput].sort((a, b) => a.z - b.z);
  const rings = stations.map(evaluateHullRing);
  const allFaces: ShellFace[] = [];
  const validCells = new Set<string>();

  for (let s = 0; s + 1 < rings.length; s++) {
    for (let r = 0; r < HULL_ROW_COUNT; r++) {
      const f = emitStripFace(rings[s]!, rings[s + 1]!, r);
      if (f) {
        allFaces.push(f);
        validCells.add(`${s}:${r}`);
      }
    }
  }

  const sharedOffsets = buildSharedShellOffsetMap(allFaces);
  const extractedMap = new Map<string, string[]>();
  const activeAudit = hullAuditStack[hullAuditStack.length - 1];
  const hullLabel = label ?? `hull_${activeAudit ? activeAudit.length : 0}`;

  const hull: IndexedCraftHull = {
    label: hullLabel,
    drawing: indexedDrawing(rings.flat()),
    stations,
    rings,
    allFaces,
    sharedOffsets,
    extractedBy: extractedMap,
    point(stationIdx: number, rowIdx: number): Vec3 {
      const s = Math.max(0, Math.min(rings.length - 1, stationIdx));
      const r = ((rowIdx % HULL_ROW_COUNT) + HULL_ROW_COUNT) % HULL_ROW_COUNT;
      return rings[s]![r]!;
    },
    recordExtraction(s: number, strip: number, panelName: string): void {
      const normStrip = ((strip % HULL_ROW_COUNT) + HULL_ROW_COUNT) % HULL_ROW_COUNT;
      const key = `${s}:${normStrip}`;
      let list = extractedMap.get(key);
      if (!list) {
        list = [];
        extractedMap.set(key, list);
      }
      list.push(panelName);
    },
    getCoverageReport(): HullCoverageReport {
      const missing: { s: number; strip: number }[] = [];
      const duplicated: { s: number; strip: number; panels: readonly string[] }[] = [];
      for (let s = 0; s + 1 < rings.length; s++) {
        for (let r = 0; r < HULL_ROW_COUNT; r++) {
          const key = `${s}:${r}`;
          if (!validCells.has(key)) continue;
          const panels = extractedMap.get(key);
          if (!panels || panels.length === 0) {
            missing.push({ s, strip: r });
          } else if (panels.length > 1) {
            duplicated.push({ s, strip: r, panels });
          }
        }
      }
      return {
        hullLabel,
        spanCount: Math.max(0, rings.length - 1),
        expectedQuads: validCells.size,
        missing,
        duplicated,
      };
    },
  };

  if (activeAudit) activeAudit.push(hull);
  return hull;
}

export function extractHullPanel(
  hull: IndexedCraftHull,
  name: string,
  patches: readonly HullPatchRange[],
  thicknessM: number,
  mat: THREE.Material,
  pivotOrigin?: Vec3
): THREE.Mesh {
  const worldFaces: ShellFace[] = [];
  for (const patch of patches) {
    const sStart = Math.max(0, Math.min(hull.rings.length - 2, Math.min(patch.s0, patch.s1)));
    const sEnd = Math.max(sStart + 1, Math.min(hull.rings.length - 1, Math.max(patch.s0, patch.s1)));
    for (let s = sStart; s < sEnd; s++) {
      for (const strip of patch.strips) {
        const f = emitStripFace(hull.rings[s]!, hull.rings[s + 1]!, strip);
        if (f) {
          hull.drawing.add(name, [...f]);
          worldFaces.push(f);
          hull.recordExtraction(s, strip, name);
        }
      }
    }
  }

  const snappedPivot: Vec3 | undefined = pivotOrigin
    ? [qMm(pivotOrigin[0]), qMm(pivotOrigin[1]), qMm(pivotOrigin[2])]
    : undefined;
  const localFaces = snappedPivot ? translateFaces(worldFaces, snappedPivot) : worldFaces;

  const mesh = buildQuadShellMesh(name, localFaces, thicknessM, mat, undefined, hull.sharedOffsets, snappedPivot);
  mesh.geometry = finalizeGeometry(mesh.geometry, { flatShading: true, forceBoxUVs: true, creaseDeg: 23 });
  recordPanel(mesh.geometry, hull.drawing.source, name, snappedPivot && [...snappedPivot]);
  markSolid(mesh);
  return mesh;
}

/**
 * Hull panels, wings, skids and tanks are an airframe's solids. The exporter builds each body's
 * colliders from the meshes marked here, so interior trim, bulkheads and cockpit parts stay non-solid.
 */
export function markSolid(root: THREE.Object3D): void {
  root.traverse((o) => { if (o instanceof THREE.Mesh) o.userData.hullPanel = o.name; });
}

export function buildHullStationBulkhead(
  hull: IndexedCraftHull,
  name: string,
  stationIdx: number,
  facingForward: boolean,
  thicknessM: number,
  mat: THREE.Material,
  pivotOrigin?: Vec3
): THREE.Mesh {
  const ring = hull.rings[Math.max(0, Math.min(hull.rings.length - 1, stationIdx))]!;
  const zRecess = qMm(ring[0]![2] + (facingForward ? -0.004 : 0.004));
  const insetScale = Math.max(0.008, thicknessM * 0.85);
  const insetRing: Vec3[] = ring.map((p) => {
    const sharedId = hull.sharedOffsets.index.find(p);
    const uOff = sharedId !== undefined ? hull.sharedOffsets.offsets[sharedId] : undefined;
    if (!uOff) return [p[0], p[1], zRecess];
    return [qMm(p[0] + uOff[0] * insetScale), qMm(p[1] + uOff[1] * insetScale), zRecess];
  });

  let cx = 0, cy = 0;
  for (const p of insetRing) {
    cx += p[0];
    cy += p[1];
  }
  const center: Vec3 = [qMm(cx / insetRing.length), qMm(cy / insetRing.length), zRecess];
  const worldFaces: ShellFace[] = [];
  for (let r = 0; r < HULL_ROW_COUNT; r++) {
    const p0 = insetRing[r]!;
    const p1 = insetRing[(r + 1) % HULL_ROW_COUNT]!;
    if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) < 1e-4) continue;
    if (facingForward) {
      worldFaces.push([center, p1, p0]);
    } else {
      worldFaces.push([center, p0, p1]);
    }
  }
  const snappedPivot: Vec3 | undefined = pivotOrigin
    ? [qMm(pivotOrigin[0]), qMm(pivotOrigin[1]), qMm(pivotOrigin[2])]
    : undefined;
  const localFaces = snappedPivot ? translateFaces(worldFaces, snappedPivot) : worldFaces;
  const mesh = buildQuadShellMesh(name, localFaces, thicknessM, mat);
  mesh.geometry = finalizeGeometry(mesh.geometry, { flatShading: true, forceBoxUVs: true, creaseDeg: 23 });
  return mesh;
}
