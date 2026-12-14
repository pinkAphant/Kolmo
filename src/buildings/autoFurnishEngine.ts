import { poseToFloat, worldSockets } from '@khr3/c12';
import type { C12SkinThemeId, FurnishThemeId, HousePiece, PlacedGlbProp } from './houseSchema.ts';
import { clampWallOpening } from './c12Geometries.ts';
import type { GlbCatalogItem, GlbCategoryId } from './glbCatalog.ts';
import { sameEdgePose } from './houseRecipes.ts';

export interface FloorplanEdgeSegment {
  readonly mid: readonly [number, number];
  readonly inwardNormal: readonly [number, number];
  readonly tangent: readonly [number, number];
  readonly lengthM: number;
  readonly kind: 'solidWall' | 'windowWall' | 'doorway' | 'openEdge';
  readonly sillM: number;
  readonly isSharedInternal: boolean;
}

export interface FloorplanPadCell {
  readonly pieceId: string;
  readonly isTriangle: boolean;
  readonly center: readonly [number, number, number];
  readonly storey: number;
  readonly edges: readonly FloorplanEdgeSegment[];
}

export interface AnalyzedWallSlot {
  readonly mid: readonly [number, number];
  readonly storeyY: number;
  readonly inwardNormal: readonly [number, number];
  readonly tangent: readonly [number, number];
  readonly usableSpanM: number;
  readonly maxHeightM: number;
  readonly isWindowWall: boolean;
}

export interface BlockedCircle2D {
  readonly x: number;
  readonly z: number;
  readonly radiusM: number;
}

export interface AnalyzedRoomZone {
  readonly roomId: string;
  readonly storey: number;
  readonly storeyY: number;
  readonly pads: readonly FloorplanPadCell[];
  readonly areaSqM: number;
  readonly center: readonly [number, number];
  readonly wallSlots: readonly AnalyzedWallSlot[];
  readonly hasDoorway: boolean;
  readonly hasWindow: boolean;
  readonly isExteriorDeck: boolean;
  readonly suggestedRole: GlbCategoryId;
}

export interface AiRoomSummaryPayload {
  readonly roomId: string;
  readonly storey: number;
  readonly areaSqM: number;
  readonly padCount: number;
  readonly hasDoorway: boolean;
  readonly hasWindow: boolean;
  readonly isExteriorDeck: boolean;
  readonly suggestedRole: string;
}

export interface AiDirectorRoomPlan {
  readonly roomId: string;
  readonly roomProgram: string;
  readonly wallItems: readonly string[];
  readonly surfaceItems: readonly string[];
  readonly seatItems: readonly string[];
  readonly floorItems: readonly string[];
  readonly topItems: readonly string[];
  readonly mountItems: readonly string[];
}

export interface AutoFurnishOptions {
  readonly seed: number;
  readonly theme: FurnishThemeId;
  readonly skinTheme?: C12SkinThemeId;
  readonly existingProps?: readonly PlacedGlbProp[];
  readonly aiRoomPlans?: readonly AiDirectorRoomPlan[];
  readonly nextIdPrefix?: string;
}

export interface AutoFurnishResult {
  readonly props: PlacedGlbProp[];
  readonly rooms: readonly AnalyzedRoomZone[];
  readonly placedCount: number;
  readonly preservedPinnedCount: number;
}

export interface OrientedBox2D {
  readonly cx: number;
  readonly cz: number;
  readonly halfW: number;
  readonly halfD: number;
  readonly ux: number;
  readonly uz: number;
  readonly vx: number;
  readonly vz: number;
}

const SQ_AREA_M2 = 9.0;
const TRI_AREA_M2 = (Math.sqrt(3) / 4) * 9.0;
const WALL_HALF_THICKNESS_M = 0.115;

/** Seeded Mulberry32 PRNG returning floats in `[0, 1)`. */
export function createSeededRng(seed: number): () => number {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

export function buildPropObb2D(
  posX: number,
  posZ: number,
  yawRad: number,
  meta: Pick<GlbCatalogItem, 'widthM' | 'depthM' | 'centerXM' | 'centerZM'>,
  scale = 1,
): OrientedBox2D {
  const c = Math.cos(yawRad);
  const s = Math.sin(yawRad);
  const cx = posX + (meta.centerXM * c + meta.centerZM * s) * scale;
  const cz = posZ + (-meta.centerXM * s + meta.centerZM * c) * scale;
  return {
    cx,
    cz,
    halfW: Math.max(0.04, meta.widthM * 0.5 * scale),
    halfD: Math.max(0.04, meta.depthM * 0.5 * scale),
    ux: c,
    uz: -s,
    vx: s,
    vz: c,
  };
}

/** Exact 2D Separating Axis Theorem (SAT) overlap test with optional extra clearance margin. */
export function obbOverlap2D(a: OrientedBox2D, b: OrientedBox2D, marginM = 0.04): boolean {
  const dx = b.cx - a.cx;
  const dz = b.cz - a.cz;
  const axes: ReadonlyArray<readonly [number, number]> = [
    [a.ux, a.uz],
    [a.vx, a.vz],
    [b.ux, b.uz],
    [b.vx, b.vz],
  ];
  for (const [ax, az] of axes) {
    const dist = Math.abs(dx * ax + dz * az);
    const ra =
      a.halfW * Math.abs(a.ux * ax + a.uz * az) +
      a.halfD * Math.abs(a.vx * ax + a.vz * az);
    const rb =
      b.halfW * Math.abs(b.ux * ax + b.uz * az) +
      b.halfD * Math.abs(b.vx * ax + b.vz * az);
    if (dist >= ra + rb + marginM) {
      return false;
    }
  }
  return true;
}

function obbInsideObb2D(inner: OrientedBox2D, outer: OrientedBox2D, insetM = 0): boolean {
  const maxU = outer.halfW - insetM + 1e-5;
  const maxV = outer.halfD - insetM + 1e-5;
  if (maxU < 0 || maxV < 0) return false;
  for (const su of [-1, 1]) {
    for (const sv of [-1, 1]) {
      const wx = inner.cx + su * inner.halfW * inner.ux + sv * inner.halfD * inner.vx;
      const wz = inner.cz + su * inner.halfW * inner.uz + sv * inner.halfD * inner.vz;
      const dx = wx - outer.cx;
      const dz = wz - outer.cz;
      const lu = Math.abs(dx * outer.ux + dz * outer.uz);
      const lv = Math.abs(dx * outer.vx + dz * outer.vz);
      if (lu > maxU || lv > maxV) return false;
    }
  }
  return true;
}

export function obbIntersectsCircle2D(obb: OrientedBox2D, circle: BlockedCircle2D): boolean {
  const dx = circle.x - obb.cx;
  const dz = circle.z - obb.cz;
  const localU = dx * obb.ux + dz * obb.uz;
  const localV = dx * obb.vx + dz * obb.vz;
  const clampedU = Math.max(-obb.halfW, Math.min(obb.halfW, localU));
  const clampedV = Math.max(-obb.halfD, Math.min(obb.halfD, localV));
  const du = localU - clampedU;
  const dv = localV - clampedV;
  return du * du + dv * dv < circle.radiusM * circle.radiusM;
}

function pointInsidePad(px: number, pz: number, pad: FloorplanPadCell, eps = -0.015): boolean {
  for (const edge of pad.edges) {
    const signed = (px - edge.mid[0]) * edge.inwardNormal[0] + (pz - edge.mid[1]) * edge.inwardNormal[1];
    if (signed < eps) return false;
  }
  return true;
}

function obbContainedInRoom(obb: OrientedBox2D, room: AnalyzedRoomZone): boolean {
  const samples: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ];

  for (const [su, sv] of samples) {
    const px = obb.cx + su * obb.halfW * obb.ux + sv * obb.halfD * obb.vx;
    const pz = obb.cz + su * obb.halfW * obb.uz + sv * obb.halfD * obb.vz;

    let containingPad: FloorplanPadCell | null = null;
    for (const pad of room.pads) {
      if (pointInsidePad(px, pz, pad, -0.01)) {
        containingPad = pad;
        break;
      }
    }
    if (!containingPad) return false;

    for (const pad of room.pads) {
      if (!pointInsidePad(px, pz, pad, -0.35)) continue;
      for (const edge of pad.edges) {
        if (edge.isSharedInternal) continue;
        const along = Math.abs((px - edge.mid[0]) * edge.tangent[0] + (pz - edge.mid[1]) * edge.tangent[1]);
        if (along > edge.lengthM * 0.5 + 0.12) continue;
        const inwardDist = (px - edge.mid[0]) * edge.inwardNormal[0] + (pz - edge.mid[1]) * edge.inwardNormal[1];
        const minRequired = edge.kind === 'openEdge' ? 0.08 : WALL_HALF_THICKNESS_M;
        if (inwardDist < minRequired) return false;
      }
    }
  }
  return true;
}

export function isFlatFloorRug(item: GlbCatalogItem): boolean {
  return (
    item.heightM <= 0.09 &&
    (item.heightM <= 0.055 || /\b(rug|mat|carpet|runner|bathmat)\b/i.test(item.searchBlob))
  );
}

function edgeMidKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 20)}:${Math.round(y * 20)}:${Math.round(z * 20)}`;
}

/**
 * Analyzes C12 architectural pieces into connected room zones per storey,
 * classifying solid walls, window walls, doorway circulation zones, and exterior decks.
 */
export function analyzeFloorplanRooms(
  pieces: readonly HousePiece[],
  skinTheme: C12SkinThemeId = 'rambler',
): {
  rooms: AnalyzedRoomZone[];
  doorwayClearancesByStorey: Map<number, BlockedCircle2D[]>;
  stairBoxesByStorey: Map<number, OrientedBox2D[]>;
} {
  const slabPieces = pieces.filter(
    (p) =>
      p.kind === 'FoundationSquare' ||
      p.kind === 'FoundationTriangle' ||
      p.kind === 'Floor' ||
      p.kind === 'FloorTriangle',
  );
  const edgeWalls = pieces.filter((p) => p.kind === 'Wall' || p.kind === 'Doorway');
  const roofPieces = pieces.filter((p) => p.kind === 'Roof' || p.kind === 'RoofTriangle');
  const stairPieces = pieces.filter((p) => p.kind === 'Stairs');

  const doorwayClearancesByStorey = new Map<number, BlockedCircle2D[]>();
  const addClearance = (storey: number, circle: BlockedCircle2D) => {
    let arr = doorwayClearancesByStorey.get(storey);
    if (!arr) {
      arr = [];
      doorwayClearancesByStorey.set(storey, arr);
    }
    arr.push(circle);
  };

  for (const w of edgeWalls) {
    if (w.kind !== 'Doorway') continue;
    const op = clampWallOpening(w.opening);
    if (op.sillM > 0.25) continue;
    const {
      position: [wx, wy, wz],
      yaw,
    } = poseToFloat(w.pose);
    const storey = Math.round(wy / 3);
    const nx = Math.sin(yaw);
    const nz = Math.cos(yaw);
    const rad = Math.max(0.68, Math.min(1.05, op.widthM * 0.58));
    addClearance(storey, { x: wx + nx * 0.48, z: wz + nz * 0.48, radiusM: rad });
    addClearance(storey, { x: wx - nx * 0.48, z: wz - nz * 0.48, radiusM: rad });
  }

  const stairBoxesByStorey = new Map<number, OrientedBox2D[]>();
  const addStairBox = (storey: number, box: OrientedBox2D) => {
    let arr = stairBoxesByStorey.get(storey);
    if (!arr) {
      arr = [];
      stairBoxesByStorey.set(storey, arr);
    }
    arr.push(box);
  };

  for (const st of stairPieces) {
    const {
      position: [sx, sy, sz],
      yaw,
    } = poseToFloat(st.pose);
    const baseStorey = Math.round(sy / 3);
    const box = buildPropObb2D(sx, sz, yaw, {
      widthM: 2.75,
      depthM: 2.75,
      centerXM: 0,
      centerZM: 0,
    });
    addStairBox(baseStorey, box);
    addStairBox(baseStorey + 1, box);
  }

  interface RawPad {
    piece: HousePiece;
    isTriangle: boolean;
    center: [number, number, number];
    storey: number;
    rawEdges: Array<{
      key: string;
      mid: [number, number];
      inwardNormal: [number, number];
      tangent: [number, number];
      kind: 'solidWall' | 'windowWall' | 'doorway' | 'openEdge';
      sillM: number;
    }>;
  }

  const rawPads: RawPad[] = [];
  const padsByEdgeKey = new Map<string, number[]>();

  for (let i = 0; i < slabPieces.length; i++) {
    const slab = slabPieces[i]!;
    const isTriangle = slab.kind === 'FoundationTriangle' || slab.kind === 'FloorTriangle';
    const tmplKind = isTriangle ? 'FoundationTriangle' : 'FoundationSquare';
    const {
      position: [cx, cy, cz],
    } = poseToFloat(slab.pose);
    const storey = Math.round(cy / 3);
    const sockets = worldSockets(tmplKind, slab.pose).filter((s) => s.kind === 'edge');

    const rawEdges: RawPad['rawEdges'] = [];
    for (const sock of sockets) {
      const {
        position: [mx, my, mz],
      } = poseToFloat({ pos: sock.mid, yaw: sock.yaw });
      const vx = cx - mx;
      const vz = cz - mz;
      const vLen = Math.hypot(vx, vz) || 1;
      const nx = vx / vLen;
      const nz = vz / vLen;
      const tx = nz;
      const tz = -nx;

      const matchedWall = edgeWalls.find((w) => sameEdgePose(w.pose, { pos: sock.mid, yaw: sock.yaw }));
      let kind: 'solidWall' | 'windowWall' | 'doorway' | 'openEdge' = 'openEdge';
      let sillM = 0;
      if (matchedWall) {
        if (matchedWall.kind === 'Wall') {
          kind = 'solidWall';
          sillM = 3.0;
        } else {
          const op = clampWallOpening(matchedWall.opening);
          sillM = op.sillM;
          kind = op.sillM > 0.25 ? 'windowWall' : 'doorway';
        }
      }

      const key = edgeMidKey(mx, my, mz);
      rawEdges.push({
        key,
        mid: [mx, mz],
        inwardNormal: [nx, nz],
        tangent: [tx, tz],
        kind,
        sillM,
      });

      if (kind === 'openEdge') {
        let list = padsByEdgeKey.get(key);
        if (!list) {
          list = [];
          padsByEdgeKey.set(key, list);
        }
        list.push(i);
      }
    }

    rawPads.push({
      piece: slab,
      isTriangle,
      center: [cx, cy, cz],
      storey,
      rawEdges,
    });
  }

  const visited = new Uint8Array(rawPads.length);
  const rawClusters: number[][] = [];

  for (let i = 0; i < rawPads.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const cluster: number[] = [];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      cluster.push(cur);
      const pad = rawPads[cur]!;
      for (const edge of pad.rawEdges) {
        if (edge.kind !== 'openEdge') continue;
        const neighbors = padsByEdgeKey.get(edge.key) ?? [];
        for (const nb of neighbors) {
          if (!visited[nb] && rawPads[nb]!.storey === pad.storey) {
            visited[nb] = 1;
            queue.push(nb);
          }
        }
      }
    }
    rawClusters.push(cluster);
  }

  const unsortedRooms = rawClusters.map((indices) => {
    const clusterSet = new Set(indices);
    const firstPad = rawPads[indices[0]!]!;
    const storey = firstPad.storey;
    const storeyY = firstPad.center[1];
    let areaSqM = 0;
    let sumX = 0;
    let sumZ = 0;
    let hasDoorway = false;
    let hasWindow = false;
    let wallCount = 0;

    const pads: FloorplanPadCell[] = [];
    const wallSlots: AnalyzedWallSlot[] = [];

    for (const idx of indices) {
      const rp = rawPads[idx]!;
      const wArea = rp.isTriangle ? TRI_AREA_M2 : SQ_AREA_M2;
      areaSqM += wArea;
      sumX += rp.center[0] * wArea;
      sumZ += rp.center[2] * wArea;

      const edges: FloorplanEdgeSegment[] = rp.rawEdges.map((re) => {
        const sharedPeers = (padsByEdgeKey.get(re.key) ?? []).filter((pIdx) => pIdx !== idx && clusterSet.has(pIdx));
        const isSharedInternal = re.kind === 'openEdge' && sharedPeers.length > 0;

        if (re.kind === 'doorway') {
          hasDoorway = true;
          wallCount++;
        } else if (re.kind === 'windowWall') {
          hasWindow = true;
          wallCount++;
        } else if (re.kind === 'solidWall') {
          wallCount++;
        }

        if (!isSharedInternal && (re.kind === 'solidWall' || re.kind === 'windowWall')) {
          wallSlots.push({
            mid: re.mid,
            storeyY,
            inwardNormal: re.inwardNormal,
            tangent: re.tangent,
            usableSpanM: rp.isTriangle ? 1.85 : 2.68,
            maxHeightM: re.kind === 'windowWall' ? Math.max(0.55, re.sillM + 0.06) : 2.75,
            isWindowWall: re.kind === 'windowWall',
          });
        }

        return {
          mid: re.mid,
          inwardNormal: re.inwardNormal,
          tangent: re.tangent,
          lengthM: 3.0,
          kind: re.kind,
          sillM: re.sillM,
          isSharedInternal,
        };
      });

      pads.push({
        pieceId: rp.piece.id,
        isTriangle: rp.isTriangle,
        center: rp.center,
        storey: rp.storey,
        edges,
      });
    }

    const cx = areaSqM > 0 ? sumX / areaSqM : 0;
    const cz = areaSqM > 0 ? sumZ / areaSqM : 0;

    const hasOverheadCover =
      roofPieces.some((rf) => {
        const [rx, ry, rz] = poseToFloat(rf.pose).position;
        return ry > storeyY + 1.5 && ry <= storeyY + 3.6 && pads.some((p) => Math.hypot(p.center[0] - rx, p.center[2] - rz) < 1.8);
      }) ||
      slabPieces.some((sl) => {
        const [sx, sy, sz] = poseToFloat(sl.pose).position;
        return Math.abs(sy - (storeyY + 3.0)) < 0.45 && pads.some((p) => Math.hypot(p.center[0] - sx, p.center[2] - sz) < 1.8);
      });

    const isExteriorDeck = wallCount === 0 && !hasOverheadCover;

    return {
      storey,
      storeyY,
      pads,
      areaSqM: Number(areaSqM.toFixed(2)),
      center: [Number(cx.toFixed(3)), Number(cz.toFixed(3))] as const,
      wallSlots,
      hasDoorway,
      hasWindow,
      isExteriorDeck,
    };
  });

  unsortedRooms.sort((a, b) => {
    if (a.storey !== b.storey) return a.storey - b.storey;
    if (a.isExteriorDeck !== b.isExteriorDeck) return a.isExteriorDeck ? 1 : -1;
    return b.areaSqM - a.areaSqM;
  });

  let indoorIdx = 0;
  const rooms: AnalyzedRoomZone[] = unsortedRooms.map((r, i) => {
    let suggestedRole: GlbCategoryId = 'living';
    if (r.isExteriorDeck) {
      suggestedRole = 'outdoor';
    } else if (skinTheme === 'diner') {
      suggestedRole = indoorIdx === 0 ? 'diner' : indoorIdx === 1 ? 'kitchen' : 'arcade';
      indoorIdx++;
    } else if (skinTheme === 'industrial') {
      suggestedRole = indoorIdx === 0 ? 'workshop' : indoorIdx === 1 ? 'airlock' : 'office';
      indoorIdx++;
    } else if (skinTheme === 'marine') {
      suggestedRole = indoorIdx === 0 ? 'living' : indoorIdx === 1 ? 'kitchen' : 'bedroom';
      indoorIdx++;
    } else {
      const cycle: GlbCategoryId[] = ['living', 'kitchen', 'bedroom', 'office', 'dining', 'arcade', 'bath'];
      if (r.storey > 0 && indoorIdx > 0) {
        const upperCycle: GlbCategoryId[] = ['bedroom', 'office', 'arcade', 'music', 'living'];
        suggestedRole = upperCycle[(indoorIdx - 1) % upperCycle.length]!;
      } else {
        suggestedRole = cycle[indoorIdx % cycle.length]!;
      }
      indoorIdx++;
    }

    return {
      ...r,
      roomId: `room_L${r.storey + 1}_${i + 1}`,
      suggestedRole,
    };
  });

  return { rooms, doorwayClearancesByStorey, stairBoxesByStorey };
}

function categoriesForRoom(theme: FurnishThemeId, room: AnalyzedRoomZone): GlbCategoryId[] {
  if (room.isExteriorDeck && theme === 'auto') {
    return ['outdoor', 'bar', 'diner'];
  }
  switch (theme) {
    case 'living':
      return room.storey > 0 ? ['bedroom', 'living', 'office'] : ['living', 'dining', 'bedroom'];
    case 'diner':
      return ['diner', 'bar', 'kitchen', 'dining'];
    case 'arcade':
      return ['arcade', 'bar', 'music', 'diner'];
    case 'alchemy':
      return ['alchemy', 'office', 'living'];
    case 'airlock':
      return ['airlock', 'workshop', 'bath'];
    case 'kitchen':
      return ['kitchen', 'dining', 'diner'];
    case 'workshop':
      return ['workshop', 'airlock', 'office'];
    case 'bodega':
      return ['bodega', 'diner', 'office'];
    case 'music':
      return ['music', 'bar', 'living', 'arcade'];
    case 'chaos':
      return [
        'living',
        'bedroom',
        'kitchen',
        'dining',
        'diner',
        'bar',
        'arcade',
        'office',
        'bath',
        'alchemy',
        'airlock',
        'workshop',
        'bodega',
        'music',
        'outdoor',
      ];
    case 'auto':
    default: {
      const r = room.suggestedRole;
      if (r === 'kitchen') return ['kitchen', 'dining'];
      if (r === 'bedroom') return ['bedroom', 'living'];
      if (r === 'office') return ['office', 'living', 'alchemy'];
      if (r === 'dining') return ['dining', 'kitchen', 'living'];
      if (r === 'diner') return ['diner', 'bar', 'kitchen'];
      if (r === 'arcade') return ['arcade', 'music', 'bar'];
      if (r === 'bath') return ['bath'];
      if (r === 'workshop') return ['workshop', 'airlock'];
      if (r === 'airlock') return ['airlock', 'workshop'];
      if (r === 'outdoor') return ['outdoor'];
      return ['living', 'dining', 'music'];
    }
  }
}

/**
 * Multi-Pass Spatial Constraint Solver for automatic interior furnishing & Scramble:
 * - Preserves user-pinned props (`prop.pinned === true`).
 * - Pass 1: Wall-backed anchors (`slot: 'wall'`) + elevated wall mounts (`slot: 'mount'`).
 * - Pass 2: Flat area rugs, focal tables/desks (`slot: 'surface'`) paired with inward-facing seating (`slot: 'seat'`),
 *           and freestanding room accents (`slot: 'floor'`).
 * - Pass 3: Tabletop clutter stacking (`slot: 'top'`) directly onto placed tables, desks, and counters (`hostId`).
 */
export function autoFurnishFloorplan(
  pieces: readonly HousePiece[],
  catalog: readonly GlbCatalogItem[],
  options: AutoFurnishOptions,
): AutoFurnishResult {
  const rng = createSeededRng(options.seed);
  const skinTheme = options.skinTheme ?? 'rambler';
  const { rooms, doorwayClearancesByStorey, stairBoxesByStorey } = analyzeFloorplanRooms(pieces, skinTheme);

  const byFile = new Map<string, GlbCatalogItem>();
  for (const item of catalog) byFile.set(item.file, item);

  const existing = options.existingProps ?? [];
  const existingById = new Map(existing.map((p) => [p.id, p]));
  const retainedIds = new Set<string>();
  for (const p of existing) {
    if (!p.pinned) continue;
    // Walk host chain: only retain a pinned tabletop prop if its entire host chain exists in existingProps
    const chain: PlacedGlbProp[] = [p];
    let curHostId = p.hostId;
    let validChain = true;
    const visited = new Set<string>([p.id]);
    while (curHostId) {
      if (visited.has(curHostId)) {
        validChain = false;
        break;
      }
      visited.add(curHostId);
      const host = existingById.get(curHostId);
      if (!host) {
        validChain = false;
        break;
      }
      chain.push(host);
      curHostId = host.hostId;
    }
    if (validChain) {
      for (const item of chain) retainedIds.add(item.id);
    }
  }
  const pinnedProps = existing.filter((p) => retainedIds.has(p.id));
  const placedProps: PlacedGlbProp[] = [...pinnedProps];

  if (rooms.length === 0 || catalog.length === 0) {
    return {
      props: placedProps,
      rooms,
      placedCount: 0,
      preservedPinnedCount: pinnedProps.length,
    };
  }

  let seq = 1;
  const prefix = options.nextIdPrefix ?? `prop_${(options.seed >>> 0).toString(36)}`;
  const nextId = () => `${prefix}_${seq++}`;

  const floorObbsByStorey = new Map<number, OrientedBox2D[]>();
  const rugObbsByStorey = new Map<number, OrientedBox2D[]>();
  const mountObbsByStorey = new Map<number, OrientedBox2D[]>();

  const getStoreyList = (map: Map<number, OrientedBox2D[]>, storey: number): OrientedBox2D[] => {
    let list = map.get(storey);
    if (!list) {
      list = [];
      map.set(storey, list);
    }
    return list;
  };

  for (const [storey, boxes] of stairBoxesByStorey.entries()) {
    getStoreyList(floorObbsByStorey, storey).push(...boxes);
    getStoreyList(rugObbsByStorey, storey).push(...boxes);
    getStoreyList(mountObbsByStorey, storey).push(...boxes);
  }

  for (const pin of pinnedProps) {
    const meta = byFile.get(pin.file);
    if (!meta || pin.hostId) continue;
    const storey = Math.round(pin.position[1] / 3);
    const obb = buildPropObb2D(pin.position[0], pin.position[2], pin.yawRad, meta, pin.scale ?? 1);
    if (meta.slot === 'mount') {
      getStoreyList(mountObbsByStorey, storey).push(obb);
    } else if (isFlatFloorRug(meta)) {
      getStoreyList(rugObbsByStorey, storey).push(obb);
    } else {
      getStoreyList(floorObbsByStorey, storey).push(obb);
      if (meta.heightM >= 1.25) {
        getStoreyList(mountObbsByStorey, storey).push(obb);
      }
    }
  }

  const aiPlanByRoom = new Map<string, AiDirectorRoomPlan>();
  for (const plan of options.aiRoomPlans ?? []) {
    aiPlanByRoom.set(plan.roomId, plan);
  }

  const canFitFloorItem = (
    room: AnalyzedRoomZone,
    posX: number,
    posZ: number,
    yawRad: number,
    meta: GlbCatalogItem,
    marginM = 0.055,
  ): OrientedBox2D | null => {
    const obb = buildPropObb2D(posX, posZ, yawRad, meta, 1);
    if (!obbContainedInRoom(obb, room)) return null;

    const circles = doorwayClearancesByStorey.get(room.storey) ?? [];
    if (!isFlatFloorRug(meta)) {
      for (const c of circles) {
        if (obbIntersectsCircle2D(obb, c)) return null;
      }
    }

    const existingList = getStoreyList(
      isFlatFloorRug(meta) ? rugObbsByStorey : floorObbsByStorey,
      room.storey,
    );
    for (const other of existingList) {
      if (obbOverlap2D(obb, other, marginM)) return null;
    }
    return obb;
  };

  const commitFloorItem = (
    room: AnalyzedRoomZone,
    meta: GlbCatalogItem,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    obb: OrientedBox2D,
  ): PlacedGlbProp => {
    const prop: PlacedGlbProp = {
      id: nextId(),
      file: meta.file,
      position: [Number(posX.toFixed(4)), Number(posY.toFixed(4)), Number(posZ.toFixed(4))],
      yawRad: Number(yawRad.toFixed(5)),
    };
    placedProps.push(prop);
    if (meta.slot === 'mount') {
      getStoreyList(mountObbsByStorey, room.storey).push(obb);
    } else if (isFlatFloorRug(meta)) {
      getStoreyList(rugObbsByStorey, room.storey).push(obb);
    } else {
      getStoreyList(floorObbsByStorey, room.storey).push(obb);
      if (meta.heightM >= 1.25) {
        getStoreyList(mountObbsByStorey, room.storey).push(obb);
      }
    }
    return prop;
  };

  const pickPool = (
    cats: readonly GlbCategoryId[],
    slot: GlbCatalogItem['slot'],
    aiFiles: readonly string[] | undefined,
    maxSpanM = 2.65,
  ): GlbCatalogItem[] => {
    const catSet = new Set(cats);
    const primaryCat = cats[0];
    const aiItems: GlbCatalogItem[] = [];
    const seen = new Set<string>();

    for (const f of aiFiles ?? []) {
      const hit = byFile.get(f);
      if (hit && hit.slot !== 'c12' && hit.widthM <= maxSpanM && hit.depthM <= maxSpanM && !seen.has(hit.file)) {
        seen.add(hit.file);
        aiItems.push(hit);
      }
    }

    const primaryPool: GlbCatalogItem[] = [];
    const secondaryPool: GlbCatalogItem[] = [];
    for (const item of catalog) {
      if (item.slot !== slot || seen.has(item.file)) continue;
      if (item.widthM > maxSpanM || item.depthM > maxSpanM || item.heightM > 2.85) continue;
      if (!catSet.has(item.category)) continue;
      if (item.category === primaryCat && options.theme !== 'chaos') {
        primaryPool.push(item);
      } else {
        secondaryPool.push(item);
      }
    }

    shuffleInPlace(primaryPool, rng);
    shuffleInPlace(secondaryPool, rng);
    return [...aiItems, ...primaryPool, ...secondaryPool];
  };

  interface SurfaceHostRecord {
    readonly prop: PlacedGlbProp;
    readonly meta: GlbCatalogItem;
    readonly room: AnalyzedRoomZone;
  }

  const surfaceHosts: SurfaceHostRecord[] = [];

  const pinnedHostIdsWithTop = new Set(
    pinnedProps.map((p) => p.hostId).filter((id): id is string => Boolean(id)),
  );
  for (const pin of pinnedProps) {
    const meta = byFile.get(pin.file);
    if (!meta || !meta.isSurfaceHost || pinnedHostIdsWithTop.has(pin.id)) continue;
    const pinStorey = Math.round(pin.position[1] / 3);
    const matchRoom = rooms.find(
      (r) => r.storey === pinStorey && r.pads.some((pad) => pointInsidePad(pin.position[0], pin.position[2], pad, -0.1)),
    );
    if (matchRoom) {
      surfaceHosts.push({ prop: pin, meta, room: matchRoom });
    }
  }

  for (const room of rooms) {
    const cats = categoriesForRoom(options.theme, room);
    const aiPlan = aiPlanByRoom.get(room.roomId);

    const isSingleTriangleRoom = room.pads.length === 1 && room.pads[0]!.isTriangle;
    const roomStairBoxes = stairBoxesByStorey.get(room.storey) ?? [];
    const slotOverlapsStair = (ws: AnalyzedWallSlot): boolean => {
      if (roomStairBoxes.length === 0) return false;
      const probeX = ws.mid[0] + ws.inwardNormal[0] * 0.25;
      const probeZ = ws.mid[1] + ws.inwardNormal[1] * 0.25;
      const yaw = Math.atan2(ws.inwardNormal[0], ws.inwardNormal[1]);
      const probeObb = buildPropObb2D(probeX, probeZ, yaw, {
        widthM: Math.max(0.4, ws.usableSpanM * 0.8),
        depthM: 0.4,
        centerXM: 0,
        centerZM: 0,
      });
      return roomStairBoxes.some((sb) => obbOverlap2D(probeObb, sb, 0.05));
    };
    const wallSlots = shuffleInPlace(
      room.wallSlots.filter((ws) => !slotOverlapsStair(ws)),
      rng,
    );
    const wallPool = pickPool(cats, 'wall', aiPlan?.wallItems, isSingleTriangleRoom ? 1.35 : 2.55);
    const maxWallAnchors = isSingleTriangleRoom
      ? Math.min(1, wallSlots.length)
      : Math.min(wallSlots.length, Math.max(1, Math.min(6, Math.round(room.pads.length * 1.55))));
    let placedWallCount = 0;
    let wallCursor = 0;

    for (const slot of wallSlots) {
      if (placedWallCount >= maxWallAnchors || wallPool.length === 0) break;
      const yawRad = Math.atan2(slot.inwardNormal[0], slot.inwardNormal[1]);
      const offsets = isSingleTriangleRoom
        ? [0]
        : shuffleInPlace([0, -0.58, 0.58, -0.88, 0.88], rng);

      let placedOnThisWall = 0;
      const maxPerWall = !isSingleTriangleRoom && slot.usableSpanM >= 2.4 && room.pads.length <= 2 ? 2 : 1;

      for (let attempt = 0; attempt < Math.min(wallPool.length, 14) && placedOnThisWall < maxPerWall; attempt++) {
        const candidate = wallPool[(wallCursor + attempt) % wallPool.length]!;
        if (candidate.heightM > slot.maxHeightM) continue;
        if (candidate.widthM > slot.usableSpanM - 0.16) continue;
        if (candidate.depthM > (isSingleTriangleRoom ? 0.78 : 1.45)) continue;

        const inwardDist = WALL_HALF_THICKNESS_M + 0.025 + candidate.depthM * 0.5 - candidate.centerZM;

        for (const uOff of offsets) {
          if (Math.abs(uOff) + candidate.widthM * 0.5 > slot.usableSpanM * 0.5 - 0.06) continue;
          const lateral = uOff - candidate.centerXM;
          const px = slot.mid[0] + slot.inwardNormal[0] * inwardDist + slot.tangent[0] * lateral;
          const pz = slot.mid[1] + slot.inwardNormal[1] * inwardDist + slot.tangent[1] * lateral;

          const obb = canFitFloorItem(room, px, pz, yawRad, candidate, 0.11);
          if (obb) {
            const committed = commitFloorItem(room, candidate, px, room.storeyY, pz, yawRad, obb);
            if (candidate.isSurfaceHost) {
              surfaceHosts.push({ prop: committed, meta: candidate, room });
            }
            wallCursor = (wallCursor + attempt + 1) % wallPool.length;
            placedWallCount++;
            placedOnThisWall++;
            break;
          }
        }
      }
    }

    const solidWalls = wallSlots.filter((ws) => !ws.isWindowWall);
    const mountPool = pickPool(cats, 'mount', aiPlan?.mountItems, 2.1);
    const maxMounts = Math.min(solidWalls.length, Math.max(0, Math.min(3, room.pads.length)));
    let placedMounts = 0;

    for (let i = 0; i < solidWalls.length && placedMounts < maxMounts && mountPool.length > 0; i++) {
      const slot = solidWalls[i]!;
      const candidate = mountPool[i % mountPool.length]!;
      if (candidate.depthM > 0.65 || candidate.heightM > 1.35) continue;
      const yawRad = Math.atan2(slot.inwardNormal[0], slot.inwardNormal[1]);
      const inwardDist = WALL_HALF_THICKNESS_M + 0.015 + candidate.depthM * 0.5 - candidate.centerZM;
      const uOff = (rng() - 0.5) * Math.max(0.1, slot.usableSpanM - candidate.widthM - 0.35);
      const lateral = uOff - candidate.centerXM;
      const px = slot.mid[0] + slot.inwardNormal[0] * inwardDist + slot.tangent[0] * lateral;
      const pz = slot.mid[1] + slot.inwardNormal[1] * inwardDist + slot.tangent[1] * lateral;
      const mountY = room.storeyY + Math.min(1.62, Math.max(1.28, 2.22 - candidate.heightM));

      const obb = buildPropObb2D(px, pz, yawRad, candidate, 1);
      if (!obbContainedInRoom(obb, room)) continue;
      const mountConflicts = getStoreyList(mountObbsByStorey, room.storey);
      if (mountConflicts.some((other) => obbOverlap2D(obb, other, 0.08))) continue;

      commitFloorItem(room, candidate, px, mountY, pz, yawRad, obb);
      placedMounts++;
    }

    const floorPool = pickPool(cats, 'floor', aiPlan?.floorItems, 2.55);
    const rugCandidates = floorPool.filter(isFlatFloorRug);
    const solidFloorAccents = floorPool.filter((it) => !isFlatFloorRug(it));

    if (rugCandidates.length > 0 && !room.isExteriorDeck) {
      const squarePads = shuffleInPlace(
        room.pads.filter((p) => !p.isTriangle),
        rng,
      );
      if (squarePads.length > 0) {
        const pad = squarePads[0]!;
        const rug = rugCandidates[0]!;
        const rugYaw = Math.floor(rng() * 4) * (Math.PI * 0.5);
        const rx = pad.center[0] - rug.centerXM * Math.cos(rugYaw) - rug.centerZM * Math.sin(rugYaw);
        const rz = pad.center[2] + rug.centerXM * Math.sin(rugYaw) - rug.centerZM * Math.cos(rugYaw);
        const rugObb = canFitFloorItem(room, rx, rz, rugYaw, rug, 0.05);
        if (rugObb) {
          commitFloorItem(room, rug, rx, room.storeyY, rz, rugYaw, rugObb);
        }
      }
    }

    const surfacePool = pickPool(cats, 'surface', aiPlan?.surfaceItems, 2.15);
    const seatPool = pickPool(cats, 'seat', aiPlan?.seatItems, 2.15);
    const candidatePads = shuffleInPlace([...room.pads], rng);
    const maxTables = Math.max(1, Math.min(3, Math.ceil(room.pads.length * 0.65)));
    let tablesPlaced = 0;

    for (const pad of candidatePads) {
      if (tablesPlaced >= maxTables || surfacePool.length === 0) break;
      if (pad.isTriangle && room.pads.length > 1) continue;

      const tableMeta = surfacePool[tablesPlaced % surfacePool.length]!;
      const baseYaw = Math.floor(rng() * 4) * (Math.PI * 0.5);
      const jitterOffsets: ReadonlyArray<readonly [number, number]> = [
        [0, 0],
        [0.32, 0],
        [-0.32, 0],
        [0, 0.32],
        [0, -0.32],
        [0.42, 0.32],
        [-0.42, -0.32],
      ];

      let placedTable: PlacedGlbProp | null = null;
      let tableWorldCenter: [number, number] = [pad.center[0], pad.center[2]];

      for (const [jx, jz] of jitterOffsets) {
        const tx = pad.center[0] + jx - tableMeta.centerXM * Math.cos(baseYaw) - tableMeta.centerZM * Math.sin(baseYaw);
        const tz = pad.center[2] + jz + tableMeta.centerXM * Math.sin(baseYaw) - tableMeta.centerZM * Math.cos(baseYaw);
        const obb = canFitFloorItem(room, tx, tz, baseYaw, tableMeta, 0.08);
        if (obb) {
          placedTable = commitFloorItem(room, tableMeta, tx, room.storeyY, tz, baseYaw, obb);
          tableWorldCenter = [obb.cx, obb.cz];
          surfaceHosts.push({ prop: placedTable, meta: tableMeta, room });
          tablesPlaced++;
          break;
        }
      }

      if (placedTable && seatPool.length > 0) {
        const chairCandidates = seatPool.filter((s) => s.widthM <= 1.25 && s.depthM <= 1.1);
        const chosenSeat = (chairCandidates.length > 0 ? chairCandidates : seatPool)[0]!;
        const cardinalDirs: Array<readonly [number, number]> = shuffleInPlace(
          [
            [0, 1],
            [0, -1],
            [1, 0],
            [-1, 0],
          ],
          rng,
        );
        const desiredSeats = tableMeta.widthM >= 1.1 || tableMeta.depthM >= 1.1 ? 3 : 2;
        let seatsAdded = 0;

        for (const [dirX, dirZ] of cardinalDirs) {
          if (seatsAdded >= desiredSeats) break;
          const worldDirX = dirX * Math.cos(baseYaw) + dirZ * Math.sin(baseYaw);
          const worldDirZ = -dirX * Math.sin(baseYaw) + dirZ * Math.cos(baseYaw);
          const tableHalfExtent = Math.abs(dirX) > 0.5 ? tableMeta.widthM * 0.5 : tableMeta.depthM * 0.5;
          const distFromTableCenter = tableHalfExtent + chosenSeat.depthM * 0.5 + 0.11;

          const seatObbCenterX = tableWorldCenter[0] + worldDirX * distFromTableCenter;
          const seatObbCenterZ = tableWorldCenter[1] + worldDirZ * distFromTableCenter;
          const seatYaw = Math.atan2(-worldDirX, -worldDirZ);
          const c = Math.cos(seatYaw);
          const s = Math.sin(seatYaw);
          const seatPosX = seatObbCenterX - (chosenSeat.centerXM * c + chosenSeat.centerZM * s);
          const seatPosZ = seatObbCenterZ - (-chosenSeat.centerXM * s + chosenSeat.centerZM * c);

          const seatObb = canFitFloorItem(room, seatPosX, seatPosZ, seatYaw, chosenSeat, 0.05);
          if (seatObb) {
            commitFloorItem(room, chosenSeat, seatPosX, room.storeyY, seatPosZ, seatYaw, seatObb);
            seatsAdded++;
          }
        }
      }
    }

    if (tablesPlaced === 0 && seatPool.length > 0) {
      const seat = seatPool[0]!;
      for (const pad of candidatePads) {
        const yaw = Math.atan2(room.center[0] - pad.center[0], room.center[1] - pad.center[2]) || 0;
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const sx = pad.center[0] - (seat.centerXM * c + seat.centerZM * s);
        const sz = pad.center[2] - (-seat.centerXM * s + seat.centerZM * c);
        const obb = canFitFloorItem(room, sx, sz, yaw, seat, 0.06);
        if (obb) {
          commitFloorItem(room, seat, sx, room.storeyY, sz, yaw, obb);
          break;
        }
      }
    }

    const maxAccents = Math.min(2, room.pads.length);
    let accentsPlaced = 0;
    for (let aIdx = 0; aIdx < solidFloorAccents.length && accentsPlaced < maxAccents; aIdx++) {
      const item = solidFloorAccents[aIdx]!;
      const cornerSpots: Array<[number, number, number]> = [];
      for (const ws of wallSlots) {
        const yaw = Math.atan2(ws.inwardNormal[0], ws.inwardNormal[1]);
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const inward = WALL_HALF_THICKNESS_M + 0.08 + item.depthM * 0.5;
        for (const side of [-1, 1]) {
          const lat = side * Math.max(0.25, ws.usableSpanM * 0.5 - item.widthM * 0.5 - 0.14);
          const targetCx = ws.mid[0] + ws.inwardNormal[0] * inward + ws.tangent[0] * lat;
          const targetCz = ws.mid[1] + ws.inwardNormal[1] * inward + ws.tangent[1] * lat;
          cornerSpots.push([
            targetCx - (item.centerXM * c + item.centerZM * s),
            targetCz - (-item.centerXM * s + item.centerZM * c),
            yaw,
          ]);
        }
      }
      shuffleInPlace(cornerSpots, rng);

      for (const [ax, az, ayaw] of cornerSpots) {
        const obb = canFitFloorItem(room, ax, az, ayaw, item, 0.06);
        if (obb) {
          const committed = commitFloorItem(room, item, ax, room.storeyY, az, ayaw, obb);
          if (item.isSurfaceHost) {
            surfaceHosts.push({ prop: committed, meta: item, room });
          }
          accentsPlaced++;
          break;
        }
      }
    }
  }

  for (const host of surfaceHosts) {
    const hostScale = host.prop.scale ?? 1;
    const usableHalfW = host.meta.widthM * 0.5 * hostScale - 0.055;
    const usableHalfD = host.meta.depthM * 0.5 * hostScale - 0.055;
    if (usableHalfW < 0.08 || usableHalfD < 0.08) continue;

    const cats = categoriesForRoom(options.theme, host.room);
    const aiPlan = aiPlanByRoom.get(host.room.roomId);
    const topPool = pickPool(cats, 'top', aiPlan?.topItems, Math.min(usableHalfW, usableHalfD) * 1.9);
    if (topPool.length === 0) continue;

    const hostObb = buildPropObb2D(
      host.prop.position[0],
      host.prop.position[2],
      host.prop.yawRad,
      host.meta,
      hostScale,
    );
    const topY = host.prop.position[1] + host.meta.heightM * hostScale;
    const targetTopCount = usableHalfW * usableHalfD >= 0.28 ? 1 + Math.floor(rng() * 3) : 1;
    const localTopObbs: OrientedBox2D[] = [];
    let stackedHere = 0;

    for (let i = 0; i < Math.min(topPool.length, 16) && stackedHere < targetTopCount; i++) {
      const item = topPool[i]!;
      if (item.heightM > 0.68) continue;
      const halfW = Math.max(0.04, item.widthM * 0.5);
      const halfD = Math.max(0.04, item.depthM * 0.5);
      if (Math.min(halfW, halfD) > Math.max(usableHalfW, usableHalfD)) continue;

      for (let t = 0; t < 6; t++) {
        const localYaw = (Math.floor(rng() * 12) - 6) * (Math.PI / 12);
        const absC = Math.abs(Math.cos(localYaw));
        const absS = Math.abs(Math.sin(localYaw));
        const effHalfU = halfW * absC + halfD * absS;
        const effHalfV = halfW * absS + halfD * absC;
        if (effHalfU > usableHalfW || effHalfV > usableHalfD) continue;

        const spanU = Math.max(0, usableHalfW - effHalfU);
        const spanV = Math.max(0, usableHalfD - effHalfV);
        const u = (rng() * 2 - 1) * spanU;
        const v = (rng() * 2 - 1) * spanV;
        const worldYaw = host.prop.yawRad + localYaw;

        const worldCenterX = hostObb.cx + u * hostObb.ux + v * hostObb.vx;
        const worldCenterZ = hostObb.cz + u * hostObb.uz + v * hostObb.vz;
        const c = Math.cos(worldYaw);
        const s = Math.sin(worldYaw);
        const px = worldCenterX - (item.centerXM * c + item.centerZM * s);
        const pz = worldCenterZ - (-item.centerXM * s + item.centerZM * c);

        const itemObb = buildPropObb2D(px, pz, worldYaw, item, 1);
        if (!obbInsideObb2D(itemObb, hostObb, 0.01)) continue;
        if (localTopObbs.some((other) => obbOverlap2D(itemObb, other, 0.03))) continue;

        localTopObbs.push(itemObb);
        placedProps.push({
          id: nextId(),
          file: item.file,
          position: [Number(px.toFixed(4)), Number(topY.toFixed(4)), Number(pz.toFixed(4))],
          yawRad: Number(worldYaw.toFixed(5)),
          hostId: host.prop.id,
        });
        stackedHere++;
        break;
      }
    }
  }

  return {
    props: placedProps,
    rooms,
    placedCount: placedProps.length - pinnedProps.length,
    preservedPinnedCount: pinnedProps.length,
  };
}

/**
 * Deterministically ranks and caps a balanced per-slot catalog candidate pool for prompt/theme
 * interior furnishing directors (pure headless solver with zero network or SDK dependencies).
 */
export function selectFurnishCandidatePool(
  catalog: readonly GlbCatalogItem[],
  promptText: string,
  theme: FurnishThemeId | string = 'auto',
  slotLimits?: Partial<Record<Exclude<GlbCatalogItem['slot'], 'c12'>, number>>,
): GlbCatalogItem[] {
  const tokens = `${promptText} ${theme}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const interior = catalog.filter((item) => item.slot !== 'c12');
  const scored = interior.map((item, idx) => {
    const slug = item.slug.toLowerCase();
    const cat = item.category.toLowerCase();
    let score = (item.jointCount > 0 ? 1.5 : 0) + ((idx * 2654435761) % 97) * 0.004;
    for (const tok of tokens) {
      if (cat === tok) score += 8;
      else if (slug.startsWith(`${tok}_`)) score += 7;
      else if (slug.includes(tok)) score += 4;
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const bySlot: Record<Exclude<GlbCatalogItem['slot'], 'c12'>, GlbCatalogItem[]> = {
    wall: [],
    surface: [],
    seat: [],
    floor: [],
    top: [],
    mount: [],
  };
  const limits: Record<Exclude<GlbCatalogItem['slot'], 'c12'>, number> = {
    wall: slotLimits?.wall ?? 56,
    surface: slotLimits?.surface ?? 34,
    seat: slotLimits?.seat ?? 32,
    floor: slotLimits?.floor ?? 34,
    top: slotLimits?.top ?? 54,
    mount: slotLimits?.mount ?? 18,
  };

  for (const entry of scored) {
    const slot = entry.item.slot;
    if (slot === 'c12') continue;
    if (bySlot[slot].length < limits[slot]) {
      bySlot[slot].push(entry.item);
    }
  }

  return [
    ...bySlot.wall,
    ...bySlot.surface,
    ...bySlot.seat,
    ...bySlot.floor,
    ...bySlot.top,
    ...bySlot.mount,
  ];
}
