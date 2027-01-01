/**
 * An airframe's station hull as CAD: each hull is one document surface, and each panel a drawing
 * cuts from it is a shell panel of that surface, so neighbouring panels share their offsets.
 * Nothing snaps to the millimetre grid, so the hull follows the airframe's dimensions smoothly.
 */
import * as THREE from 'three';
import { buildSharedShellOffsetMap, type ShellFace, type Vec3 } from '@khr3/cad/mesh';
import { SolidGeometry, stockChoice, stockMax, type Vec3 as SolidVec3 } from '../cad/solidRecorder.ts';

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
  readonly label: string;
  readonly stations: readonly HullStationSpec[];
  readonly rings: readonly (readonly MutableVec3[])[];
  readonly allFaces: readonly ShellFace[];
  /** Inward offset per ring point, as the stock drawing computed it. */
  readonly inward: readonly (readonly Vec3[])[];
  /** The surface's faces cut so far, as ring-point indices, each tagged with its panel. */
  readonly triangles: [number, number, number][];
  readonly faceTags: string[];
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
  const z = st.z;
  const cDrop = st.crownDrop ?? stockMax(0.01, (st.yCrown - st.yShoulder) * 0.18);
  const bRise = st.bellyRise ?? stockMax(0.008, (st.yChineLow - st.yBot) * 0.16);

  return [
    [xc, st.yCrown, z],
    [xc + st.wCrown, st.yCrown - cDrop, z],
    [xc + st.wShoulder, st.yShoulder, z],
    [xc + st.wBelt, st.yBelt, z],
    [xc + st.wChineLow, st.yChineLow, z],
    [xc + st.wBelly, st.yBot + bRise, z],
    [xc, st.yBot, z],
    [xc - st.wBelly, st.yBot + bRise, z],
    [xc - st.wChineLow, st.yChineLow, z],
    [xc - st.wBelt, st.yBelt, z],
    [xc - st.wShoulder, st.yShoulder, z],
    [xc - st.wCrown, st.yCrown - cDrop, z],
  ];
}

/** The ring-point indices of one strip between two stations: a quad, a triangle where a row collapses, or nothing. */
function stripIndices(rings: readonly (readonly MutableVec3[])[], s: number, strip: number): number[] | null {
  const i0 = ((strip % HULL_ROW_COUNT) + HULL_ROW_COUNT) % HULL_ROW_COUNT;
  const i1 = (i0 + 1) % HULL_ROW_COUNT;
  const at = (station: number, row: number) => station * HULL_ROW_COUNT + row;
  const same = (p: readonly number[], q: readonly number[]) => Math.abs(p[0]! - q[0]!) < 1e-4 && Math.abs(p[1]! - q[1]!) < 1e-4 && Math.abs(p[2]! - q[2]!) < 1e-4;
  const aftCollapsed = stockChoice(same(rings[s]![i0]!, rings[s]![i1]!));
  const fwdCollapsed = stockChoice(same(rings[s + 1]![i0]!, rings[s + 1]![i1]!));
  if (aftCollapsed && fwdCollapsed) return null;
  if (aftCollapsed) return [at(s, i0), at(s + 1, i0), at(s + 1, i1)];
  if (fwdCollapsed) return [at(s, i0), at(s + 1, i0), at(s, i1)];
  return [at(s, i0), at(s + 1, i0), at(s + 1, i1), at(s, i1)];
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

  // khr3's shared shell offsets move each point along its faces' averaged normal, which turns
  // abruptly where faces meet at a crease; keep the stock drawing's directions.
  const sharedOffsets = buildSharedShellOffsetMap(allFaces);
  const inward = stockChoice(rings.map(ring => ring.map((p): Vec3 => {
    const id = sharedOffsets.index.find(p);
    const off = id !== undefined ? sharedOffsets.offsets[id] : undefined;
    return off ? [off[0], off[1], off[2]] : [0, 0, 0];
  })));
  const extractedMap = new Map<string, string[]>();
  const activeAudit = hullAuditStack[hullAuditStack.length - 1];
  const hullLabel = label ?? `hull_${activeAudit ? activeAudit.length : 0}`;

  const hull: IndexedCraftHull = {
    label: hullLabel,
    stations,
    rings,
    allFaces,
    inward,
    triangles: [],
    faceTags: [],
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
  const points: SolidVec3[] = [];
  for (const patch of patches) {
    const sStart = Math.max(0, Math.min(hull.rings.length - 2, Math.min(patch.s0, patch.s1)));
    const sEnd = Math.max(sStart + 1, Math.min(hull.rings.length - 1, Math.max(patch.s0, patch.s1)));
    for (let s = sStart; s < sEnd; s++) {
      for (const strip of patch.strips) {
        const face = stripIndices(hull.rings, s, strip);
        if (!face) continue;
        for (let k = 1; k + 1 < face.length; k++) {
          hull.triangles.push([face[0]!, face[k]!, face[k + 1]!]);
          hull.faceTags.push(name);
        }
        face.forEach(i => points.push([...hull.rings[Math.floor(i / HULL_ROW_COUNT)]![i % HULL_ROW_COUNT]!] as SolidVec3));
        hull.recordExtraction(s, strip, name);
      }
    }
  }
  // A panel is drawn in asset coordinates; a pivot only says which frame holds the mesh.
  const mesh = new THREE.Mesh(SolidGeometry.of({ kind: "panel", surface: hull.label, tag: name, thickness: thicknessM, points }), mat);
  mesh.name = name;
  if (pivotOrigin) mesh.position.set(-pivotOrigin[0], -pivotOrigin[1], -pivotOrigin[2]);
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

/** A plate across one station, inset to the hull's inner skin: a profile extruded along the hull's axis. */
export function buildHullStationBulkhead(
  hull: IndexedCraftHull,
  name: string,
  stationIdx: number,
  facingForward: boolean,
  thicknessM: number,
  mat: THREE.Material,
  pivotOrigin?: Vec3
): THREE.Mesh {
  const s = Math.max(0, Math.min(hull.rings.length - 1, stationIdx));
  const ring = hull.rings[s]!;
  const zRecess = ring[0]![2] + (facingForward ? -0.004 : 0.004);
  const insetScale = stockMax(0.008, thicknessM * 0.85);
  const outline = ring.map((p, r): [number, number] => {
    const d = hull.inward[s]![r]!;
    return [p[0] + d[0] * insetScale, p[1] + d[1] * insetScale];
  }).filter((p, r, all) => r === 0 || Math.hypot(p[0] - all[r - 1]![0], p[1] - all[r - 1]![1]) >= 1e-4);
  // khr3 thickened the fan away from the face it shows, into the hull.
  const zCenter = zRecess + (facingForward ? -thicknessM / 2 : thicknessM / 2);
  const geometry = SolidGeometry.of({ kind: "profile", outline, holes: [], depth: thicknessM });
  geometry.translate(-(pivotOrigin?.[0] ?? 0), -(pivotOrigin?.[1] ?? 0), zCenter - (pivotOrigin?.[2] ?? 0));
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = name;
  return mesh;
}
