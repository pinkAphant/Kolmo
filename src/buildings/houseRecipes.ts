import {
  PIECE_KINDS,
  ZERO,
  canPlaceWithIndex,
  createPlacementIndex,
  fromInt,
  latticePose,
  mApply,
  poseEq,
  poseFromJSON,
  poseToFloat,
  poseToJSON,
  rotY,
  snapPose,
  socketFor,
  toFloat,
  vAdd,
  vEq,
  vec,
  worldSockets,
  wrapYaw,
  type ExactVec3,
  type PieceKind,
  type PiecePose,
  type PlacedPiece,
  type PlacementIndex,
  type RoadLike,
  type Socket,
} from '@khr3/c12';
import {
  DEFAULT_WALL_OPENING,
  type C12SkinThemeId,
  type HousePiece,
  type HouseRecipeJSON,
  type InteriorStyleId,
  type PlacedGlbProp,
  type RoofStyle,
  type WallOpeningSpec,
} from './houseSchema.ts';
import { clampWallOpening } from './c12Geometries.ts';

const STOREY_VEC: ExactVec3 = vec(ZERO, fromInt(3), ZERO);

export function isSlabPiece(kind: PieceKind): boolean {
  return (
    kind === 'FoundationSquare' ||
    kind === 'FoundationTriangle' ||
    kind === 'Street' ||
    kind === 'Floor' ||
    kind === 'FloorTriangle' ||
    kind === 'Roof' ||
    kind === 'RoofTriangle'
  );
}

function asGroundTemplateKind(kind: PieceKind): 'FoundationSquare' | 'FoundationTriangle' | 'Street' {
  if (kind === 'FoundationTriangle' || kind === 'FloorTriangle' || kind === 'RoofTriangle') {
    return 'FoundationTriangle';
  }
  if (kind === 'Street') return 'Street';
  return 'FoundationSquare';
}

function elevationBandKey(yMeters: number): number {
  return Math.round(yMeters * 2);
}

/**
 * Precomputes per-elevation `@khr3/c12` `PlacementIndex` tables so socket scanning
 * performs exact Z[1/2, sqrt(3)] 2D polygon SAT with zero per-socket allocations.
 */
export function buildSlabElevationIndices(existing: readonly HousePiece[]): Map<number, PlacementIndex> {
  const byBand = new Map<number, PlacedPiece[]>();
  for (const p of existing) {
    if (!isSlabPiece(p.kind)) continue;
    const band = elevationBandKey(toFloat(p.pose.pos.y));
    let list = byBand.get(band);
    if (!list) {
      list = [];
      byBand.set(band, list);
    }
    list.push({
      id: p.id,
      kind: asGroundTemplateKind(p.kind),
      pose: { pos: vec(p.pose.pos.x, ZERO, p.pose.pos.z), yaw: p.pose.yaw },
    });
  }
  const out = new Map<number, PlacementIndex>();
  for (const [band, list] of byBand) {
    out.set(band, createPlacementIndex(list));
  }
  return out;
}

/**
 * Sockets exposed by placed C12 pieces for magnetic cyclotomic snapping.
 */
export function paperWorldSockets(kind: PieceKind, pose: PiecePose): Socket[] {
  if (kind === 'Roof' || kind === 'RoofTriangle') {
    return [];
  }
  if (kind === 'Wall' || kind === 'Doorway') {
    const upperPos = vAdd(pose.pos, STOREY_VEC);
    const inwardTop = mApply(rotY(pose.yaw), {
      x: ZERO,
      y: STOREY_VEC.y,
      z: { a: -3n, b: 0n, k: 1 },
    });
    return [
      { kind: 'edge', mid: upperPos, yaw: wrapYaw(pose.yaw) },
      { kind: 'top', mid: vAdd(pose.pos, inwardTop), yaw: wrapYaw(pose.yaw) },
    ];
  }
  return worldSockets(kind, pose);
}

export function snapPaperPose(kind: PieceKind, socket: Socket, spin = 0): PiecePose {
  const base = snapPose(kind, socket, spin);
  if (kind === 'Roof' || kind === 'Floor') return { pos: base.pos, yaw: wrapYaw(base.yaw + 3 * spin) };
  if (kind === 'RoofTriangle' || kind === 'FloorTriangle') {
    return { pos: base.pos, yaw: wrapYaw(base.yaw + 4 * spin) };
  }
  if (kind === 'Wall' || kind === 'Doorway' || kind === 'DoorLeaf') {
    return { pos: base.pos, yaw: wrapYaw(base.yaw + (spin % 2 !== 0 ? 6 : 0)) };
  }
  return base;
}

export function sameEdgePose(a: PiecePose, b: PiecePose): boolean {
  const ay = wrapYaw(a.yaw);
  const by = wrapYaw(b.yaw);
  return vEq(a.pos, b.pos) && (ay === by || ay === wrapYaw(by + 6));
}

export function canSnapOpenSocket(
  existing: readonly HousePiece[],
  kind: PieceKind,
  rawPose: PiecePose,
  precomputedSlabIndices?: ReadonlyMap<number, PlacementIndex>,
): boolean {
  const pose: PiecePose = { pos: rawPose.pos, yaw: wrapYaw(rawPose.yaw) };
  if (isSlabPiece(kind)) {
    const targetY = toFloat(pose.pos.y);
    const testPose: PiecePose = { pos: vec(pose.pos.x, ZERO, pose.pos.z), yaw: pose.yaw };
    const tmpl = asGroundTemplateKind(kind);

    if (precomputedSlabIndices) {
      const band = elevationBandKey(targetY);
      const idx = precomputedSlabIndices.get(band);
      if (!idx) return true;
      return canPlaceWithIndex(idx, tmpl, testPose).ok;
    }

    const sameLevelAsPads: PlacedPiece[] = [];
    for (const p of existing) {
      if (!isSlabPiece(p.kind)) continue;
      if (Math.abs(toFloat(p.pose.pos.y) - targetY) < 0.5) {
        sameLevelAsPads.push({
          id: p.id,
          kind: asGroundTemplateKind(p.kind),
          pose: { pos: vec(p.pose.pos.x, ZERO, p.pose.pos.z), yaw: p.pose.yaw },
        });
      }
    }
    return canPlaceWithIndex(createPlacementIndex(sameLevelAsPads), tmpl, testPose).ok;
  }

  if (kind === 'Wall' || kind === 'Doorway') {
    return !existing.some(
      (p) => (p.kind === 'Wall' || p.kind === 'Doorway') && sameEdgePose(p.pose, pose),
    );
  }

  if (kind === 'DoorLeaf') {
    return !existing.some((p) => p.kind === 'DoorLeaf' && sameEdgePose(p.pose, pose));
  }

  if (kind === 'Stairs') {
    return !existing.some((p) => p.kind === 'Stairs' && vEq(p.pose.pos, pose.pos));
  }

  return !existing.some((p) => p.kind === kind && poseEq(p.pose, pose));
}

export function evaluatePaperPlacement(
  existing: readonly HousePiece[],
  kind: PieceKind,
  rawPose: PiecePose,
): {
  duplicate: boolean;
  replaceIds: string[];
} {
  const pose: PiecePose = { pos: rawPose.pos, yaw: wrapYaw(rawPose.yaw) };
  if (isSlabPiece(kind)) {
    return { duplicate: !canSnapOpenSocket(existing, kind, pose), replaceIds: [] };
  }

  const replaceIds: string[] = [];
  const isEdgeWall = kind === 'Wall' || kind === 'Doorway';

  for (const p of existing) {
    if (p.kind === kind && poseEq(p.pose, pose)) {
      if (kind === 'Doorway' || kind === 'DoorLeaf') {
        replaceIds.push(p.id);
        continue;
      }
      return { duplicate: true, replaceIds: [] };
    }
    if (isEdgeWall && (p.kind === 'Wall' || p.kind === 'Doorway' || p.kind === 'DoorLeaf')) {
      if (sameEdgePose(p.pose, pose)) {
        if (kind === 'Wall' || p.kind !== 'DoorLeaf') {
          replaceIds.push(p.id);
        }
      }
    }
    if (kind === 'DoorLeaf' && p.kind === 'DoorLeaf' && sameEdgePose(p.pose, pose)) {
      replaceIds.push(p.id);
    }
  }
  return { duplicate: false, replaceIds };
}

export interface HousePresetRecipe {
  readonly id: string;
  readonly name: string;
  readonly recommendedSkin: C12SkinThemeId;
  readonly recommendedInterior: InteriorStyleId;
  readonly build: () => HousePiece[];
}

function pushSnap(
  list: HousePiece[],
  id: string,
  kind: PieceKind,
  socket: Socket,
  spin = 0,
  opts?: { opening?: WallOpeningSpec; roofStyle?: RoofStyle },
): HousePiece {
  const pose = snapPaperPose(kind, socket, spin);
  const piece: HousePiece = {
    id,
    kind,
    pose,
    ...(opts?.opening ? { opening: opts.opening } : null),
    ...(opts?.roofStyle && opts.roofStyle !== 'flat' ? { roofStyle: opts.roofStyle } : null),
  };
  list.push(piece);
  return piece;
}

function buildCabinCruiserBoat(): HousePiece[] {
  const pieces: HousePiece[] = [];
  let seq = 1;

  const saloon: HousePiece = { id: `p_${seq++}`, kind: 'FoundationSquare', pose: latticePose(0, 0, 0) };
  pieces.push(saloon);
  const saloonEdges = worldSockets('FoundationSquare', saloon.pose).filter((s) => s.kind === 'edge');

  const helmBay = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', saloonEdges[2]!, 0);
  const helmEdges = worldSockets('FoundationSquare', helmBay.pose).filter((s) => s.kind === 'edge');

  const bowTri = pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', helmEdges[2]!, 0);
  const bowTriEdges = worldSockets('FoundationTriangle', bowTri.pose).filter((s) => s.kind === 'edge');
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', bowTriEdges[1]!, 0);
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', bowTriEdges[2]!, 0);

  const aftDeck = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', saloonEdges[0]!, 2);
  const aftEdges = worldSockets('FoundationSquare', aftDeck.pose).filter((s) => s.kind === 'edge');
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', aftEdges[0]!, 0);

  const bridgeWin: WallOpeningSpec = { widthM: 1.9, heightM: 1.15, sillM: 0.95, panelMode: 'casement' };
  const sideWin: WallOpeningSpec = { widthM: 1.4, heightM: 1.05, sillM: 0.95, panelMode: 'sash' };
  const cabinDoor: WallOpeningSpec = { widthM: 1.0, heightM: 2.1, sillM: 0, panelMode: 'hinged' };

  pushSnap(pieces, `p_${seq++}`, 'Doorway', helmEdges[2]!, 0, { opening: bridgeWin });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', helmEdges[2]!, 0, { opening: bridgeWin });

  pushSnap(pieces, `p_${seq++}`, 'Doorway', helmEdges[1]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', helmEdges[1]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'Doorway', helmEdges[3]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', helmEdges[3]!, 0, { opening: sideWin });

  pushSnap(pieces, `p_${seq++}`, 'Doorway', saloonEdges[1]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', saloonEdges[1]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'Doorway', saloonEdges[3]!, 0, { opening: sideWin });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', saloonEdges[3]!, 0, { opening: sideWin });

  pushSnap(pieces, `p_${seq++}`, 'Doorway', saloonEdges[0]!, 0, { opening: cabinDoor });
  pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', saloonEdges[0]!, 0, { opening: cabinDoor });

  const aftCell = worldSockets('FoundationSquare', aftDeck.pose).find((s) => s.kind === 'cell')!;
  pushSnap(pieces, `p_${seq++}`, 'Stairs', aftCell, 2);

  const helmTop = worldSockets('FoundationSquare', helmBay.pose).find((s) => s.kind === 'top')!;
  const saloonTop = worldSockets('FoundationSquare', saloon.pose).find((s) => s.kind === 'top')!;
  pushSnap(pieces, `p_${seq++}`, 'Floor', saloonTop, 0);
  pushSnap(pieces, `p_${seq++}`, 'Roof', helmTop, 0, { roofStyle: 'shed' });

  return pieces;
}

function buildCatamaranHouseboat(): HousePiece[] {
  const pieces: HousePiece[] = [];
  let seq = 1;

  const centerMid: HousePiece = { id: `p_${seq++}`, kind: 'FoundationSquare', pose: latticePose(0, 0, 0) };
  pieces.push(centerMid);
  const cmEdges = worldSockets('FoundationSquare', centerMid.pose).filter((s) => s.kind === 'edge');
  const centerFwd = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', cmEdges[2]!, 0);

  const portMid = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', cmEdges[3]!, 1);
  const stbdMid = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', cmEdges[1]!, 3);

  for (const midPad of [portMid, stbdMid]) {
    const mEdges = worldSockets('FoundationSquare', midPad.pose).filter((s) => s.kind === 'edge');
    const fwd = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', mEdges[2]!, 0);
    const aft = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', mEdges[0]!, 2);
    const fEdges = worldSockets('FoundationSquare', fwd.pose).filter((s) => s.kind === 'edge');
    const aEdges = worldSockets('FoundationSquare', aft.pose).filter((s) => s.kind === 'edge');
    pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', fEdges[2]!, 0);
    pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', aEdges[0]!, 0);
  }

  const cabinPads = [centerMid, centerFwd, portMid, stbdMid];
  const allGround = pieces.filter((p) => p.kind === 'FoundationSquare' || p.kind === 'FoundationTriangle');
  const winSpec: WallOpeningSpec = { widthM: 1.5, heightM: 1.15, sillM: 0.88, panelMode: 'sash' };
  const doorSpec: WallOpeningSpec = { widthM: 1.05, heightM: 2.1, sillM: 0, panelMode: 'hinged' };
  const hatchSpec: WallOpeningSpec = { widthM: 2.2, heightM: 2.15, sillM: 0, panelMode: 'overhead' };

  let doorCount = 0;
  for (const pad of cabinPads) {
    for (const edge of worldSockets('FoundationSquare', pad.pose).filter((s) => s.kind === 'edge')) {
      const sqProbe = snapPose('FoundationSquare', edge, 0);
      if (cabinPads.some((o) => o.id !== pad.id && poseEq(o.pose, sqProbe))) continue;

      const touchesDeck = allGround.some((o) => o.id !== pad.id && poseEq(o.pose, sqProbe));
      if (pad.id === centerMid.id && edge.yaw === 0) {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: hatchSpec });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: hatchSpec });
      } else if (touchesDeck && doorCount < 2) {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: doorSpec });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: doorSpec });
        doorCount++;
      } else {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: winSpec });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: winSpec });
      }
    }
  }

  for (const pad of cabinPads) {
    const top = worldSockets('FoundationSquare', pad.pose).find((s) => s.kind === 'top');
    if (top) pushSnap(pieces, `p_${seq++}`, 'Roof', top, 0, { roofStyle: 'flat' });
  }

  return pieces;
}

function buildHexRingLodge(): HousePiece[] {
  const pieces: HousePiece[] = [];
  let seq = 1;
  const first: HousePiece = {
    id: `p_${seq++}`,
    kind: 'FoundationTriangle',
    pose: latticePose(0, 0, 0),
  };
  pieces.push(first);

  let cur = first;
  for (let i = 1; i < 6; i++) {
    const edges = worldSockets(cur.kind, cur.pose).filter((s) => s.kind === 'edge');
    cur = pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', edges[1]!, 2);
  }

  const firstOuter = worldSockets(first.kind, first.pose).filter((s) => s.kind === 'edge')[0]!;
  const vestibule = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', firstOuter, 0);

  const foundations = pieces.filter(
    (p) => p.kind === 'FoundationTriangle' || p.kind === 'FoundationSquare',
  );
  let edgeIdx = 0;
  for (const f of foundations) {
    for (const edge of worldSockets(f.kind, f.pose).filter((s) => s.kind === 'edge')) {
      const triProbe = snapPose('FoundationTriangle', edge, 0);
      const sqProbe = snapPose('FoundationSquare', edge, 0);
      if (
        foundations.some(
          (other) => other.id !== f.id && (poseEq(other.pose, triProbe) || poseEq(other.pose, sqProbe)),
        )
      ) {
        continue;
      }
      if (f.id === vestibule.id && edgeIdx === 0) {
        const doorSpec: WallOpeningSpec = { ...DEFAULT_WALL_OPENING };
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: doorSpec });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: doorSpec });
      } else if (edgeIdx % 2 === 1) {
        const winSpec: WallOpeningSpec = {
          widthM: 1.25,
          heightM: 1.15,
          sillM: 0.88,
          panelMode: 'casement',
        };
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: winSpec });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: winSpec });
      } else {
        pushSnap(pieces, `p_${seq++}`, 'Wall', edge, 0);
      }
      edgeIdx++;
    }
  }

  for (const f of foundations) {
    const top = worldSockets(f.kind, f.pose).find((s) => s.kind === 'top');
    if (!top) continue;
    if (f.kind === 'FoundationTriangle') {
      pushSnap(pieces, `p_${seq++}`, 'RoofTriangle', top, 0, { roofStyle: 'gable' });
    } else {
      pushSnap(pieces, `p_${seq++}`, 'Roof', top, 0, { roofStyle: 'gable' });
    }
  }

  return pieces;
}

function buildBayWingCottage(): HousePiece[] {
  const pieces: HousePiece[] = [];
  let seq = 1;
  const sq0: HousePiece = { id: `p_${seq++}`, kind: 'FoundationSquare', pose: latticePose(0, 0, 0) };
  pieces.push(sq0);
  const sq0Edges = worldSockets('FoundationSquare', sq0.pose).filter((s) => s.kind === 'edge');
  const sq1 = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', sq0Edges[1]!, 3);
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', sq0Edges[3]!, 0);
  const sq1Edges = worldSockets('FoundationSquare', sq1.pose).filter((s) => s.kind === 'edge');
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', sq1Edges[1]!, 0);

  const pads = [...pieces];
  let sqOuterIdx = 0;
  let triOuterIdx = 0;
  for (const pad of pads) {
    for (const edge of worldSockets(pad.kind, pad.pose).filter((s) => s.kind === 'edge')) {
      const sqProbe = snapPose('FoundationSquare', edge, 0);
      const triProbe = snapPose('FoundationTriangle', edge, 0);
      const shared = pads.some(
        (o) => o.id !== pad.id && (poseEq(o.pose, sqProbe) || poseEq(o.pose, triProbe)),
      );
      if (shared) continue;
      if (pad.kind === 'FoundationSquare') {
        if (sqOuterIdx === 0) {
          const doorSpec: WallOpeningSpec = { widthM: 1.0, heightM: 2.1, sillM: 0, panelMode: 'hinged' };
          pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: doorSpec });
          pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: doorSpec });
          sqOuterIdx++;
          continue;
        }
        if (sqOuterIdx === 2) {
          const baySpec: WallOpeningSpec = { widthM: 2.4, heightM: 2.2, sillM: 0, panelMode: 'overhead' };
          pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: baySpec });
          pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: baySpec });
          sqOuterIdx++;
          continue;
        }
        sqOuterIdx++;
      } else {
        if (triOuterIdx % 2 === 0) {
          const sashSpec: WallOpeningSpec = { widthM: 1.2, heightM: 1.15, sillM: 0.9, panelMode: 'sash' };
          pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: sashSpec });
          pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: sashSpec });
          triOuterIdx++;
          continue;
        }
        triOuterIdx++;
      }
      pushSnap(pieces, `p_${seq++}`, 'Wall', edge, 0);
    }
  }

  for (const pad of pads) {
    const top = worldSockets(pad.kind, pad.pose).find((s) => s.kind === 'top');
    if (!top) continue;
    const roofKind: PieceKind = pad.kind === 'FoundationTriangle' ? 'RoofTriangle' : 'Roof';
    pushSnap(pieces, `p_${seq++}`, roofKind, top, 0, { roofStyle: 'gable' });
  }

  return pieces;
}

function buildCornerDinerLoft(): HousePiece[] {
  const pieces: HousePiece[] = [];
  let seq = 1;

  const p00: HousePiece = { id: `p_${seq++}`, kind: 'FoundationSquare', pose: latticePose(0, 0, 0) };
  pieces.push(p00);
  const e00 = worldSockets('FoundationSquare', p00.pose).filter((s) => s.kind === 'edge');
  const p10 = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', e00[1]!, 3);
  const p01 = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', e00[2]!, 0);
  const e10 = worldSockets('FoundationSquare', p10.pose).filter((s) => s.kind === 'edge');
  const p11 = pushSnap(pieces, `p_${seq++}`, 'FoundationSquare', e10[2]!, 0);
  const e01 = worldSockets('FoundationSquare', p01.pose).filter((s) => s.kind === 'edge');
  pushSnap(pieces, `p_${seq++}`, 'Street', e00[0]!, 2);
  pushSnap(pieces, `p_${seq++}`, 'Street', e10[0]!, 2);
  pushSnap(pieces, `p_${seq++}`, 'FoundationTriangle', e01[3]!, 0);

  const groundSquares = [p00, p10, p01, p11];
  const dinerWin: WallOpeningSpec = { widthM: 1.85, heightM: 1.25, sillM: 0.82, panelMode: 'sash' };
  const entryDoor: WallOpeningSpec = { widthM: 1.1, heightM: 2.15, sillM: 0, panelMode: 'hinged' };

  let frontDoorPlaced = false;
  for (const pad of groundSquares) {
    for (const edge of worldSockets('FoundationSquare', pad.pose).filter((s) => s.kind === 'edge')) {
      const probe = snapPose('FoundationSquare', edge, 0);
      if (groundSquares.some((o) => o.id !== pad.id && poseEq(o.pose, probe))) continue;
      if (edge.yaw === 0 && !frontDoorPlaced) {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: entryDoor });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: entryDoor });
        frontDoorPlaced = true;
      } else if (edge.yaw === 0 || edge.yaw === 3) {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: dinerWin });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: dinerWin });
      } else {
        pushSnap(pieces, `p_${seq++}`, 'Wall', edge, 0);
      }
    }
  }

  const stairCell = worldSockets('FoundationSquare', p11.pose).find((s) => s.kind === 'cell')!;
  pushSnap(pieces, `p_${seq++}`, 'Stairs', stairCell, 0);

  for (const pad of [p00, p10, p01]) {
    const top = worldSockets('FoundationSquare', pad.pose).find((s) => s.kind === 'top')!;
    const fl = pushSnap(pieces, `p_${seq++}`, 'Floor', top, 0);
    for (const edge of worldSockets('Floor', fl.pose).filter((s) => s.kind === 'edge')) {
      const probe = snapPose('FoundationSquare', edge, 0);
      const hasUpperPeer = [p00, p10, p01, p11].some(
        (o) =>
          o.id !== pad.id &&
          toFloat(o.pose.pos.x) === toFloat(probe.pos.x) &&
          toFloat(o.pose.pos.z) === toFloat(probe.pos.z),
      );
      if (hasUpperPeer) continue;
      if (edge.yaw === 0) {
        pushSnap(pieces, `p_${seq++}`, 'Doorway', edge, 0, { opening: dinerWin });
        pushSnap(pieces, `p_${seq++}`, 'DoorLeaf', edge, 0, { opening: dinerWin });
      } else {
        pushSnap(pieces, `p_${seq++}`, 'Wall', edge, 0);
      }
    }
    const roofTop = worldSockets('Floor', fl.pose).find((s) => s.kind === 'top')!;
    pushSnap(pieces, `p_${seq++}`, 'Roof', roofTop, 0, { roofStyle: 'flat' });
  }

  const p11Top = worldSockets('FoundationSquare', p11.pose).find((s) => s.kind === 'top')!;
  for (const edge of worldSockets('FoundationSquare', { pos: p11Top.mid, yaw: p11.pose.yaw }).filter(
    (s) => s.kind === 'edge',
  )) {
    if (edge.yaw === 3 || edge.yaw === 6) {
      const upperWall = pushSnap(pieces, `p_${seq++}`, 'Wall', edge, 0);
      if (edge.yaw === 6) {
        const capTop = paperWorldSockets('Wall', upperWall.pose).find((s) => s.kind === 'top');
        if (capTop) pushSnap(pieces, `p_${seq++}`, 'Roof', capTop, 0, { roofStyle: 'flat' });
      }
    }
  }

  return pieces;
}

export const HOUSE_PRESET_RECIPES: readonly HousePresetRecipe[] = [
  {
    id: 'cabin-cruiser',
    name: 'Cabin Cruiser Boat',
    recommendedSkin: 'marine',
    recommendedInterior: 'marine',
    build: buildCabinCruiserBoat,
  },
  {
    id: 'catamaran-houseboat',
    name: 'Catamaran Houseboat',
    recommendedSkin: 'marine',
    recommendedInterior: 'marine',
    build: buildCatamaranHouseboat,
  },
  {
    id: 'bay-cottage',
    name: 'Rambler Wing Villa',
    recommendedSkin: 'rambler',
    recommendedInterior: 'living',
    build: buildBayWingCottage,
  },
  {
    id: 'hex-lodge',
    name: 'Hex Ring Pavilion',
    recommendedSkin: 'shoji',
    recommendedInterior: 'living',
    build: buildHexRingLodge,
  },
  {
    id: 'diner-loft',
    name: 'Corner Diner & Loft',
    recommendedSkin: 'diner',
    recommendedInterior: 'diner',
    build: buildCornerDinerLoft,
  },
  {
    id: 'starter-pad',
    name: 'Single 3m Pad',
    recommendedSkin: 'rambler',
    recommendedInterior: 'none',
    build: () => [{ id: 'p_1', kind: 'FoundationSquare', pose: latticePose(0, 0, 0) }],
  },
];

function parseRoofStyle(raw: unknown, path: string): RoofStyle | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'flat' && raw !== 'shed' && raw !== 'gable') {
    throw new Error(`${path} must be "flat", "shed", or "gable".`);
  }
  return raw;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function validateExactScalar(raw: unknown, path: string): void {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error(`${path} must be an exact [a, b, k] tuple.`);
  }
  for (const [index, value] of [raw[0], raw[1]].entries()) {
    const validString = typeof value === 'string' && /^-?(?:0|[1-9][0-9]*)$/.test(value);
    const validNumber = typeof value === 'number' && Number.isSafeInteger(value);
    if (!validString && !validNumber) {
      throw new Error(`${path}[${index}] must be a decimal integer string or safe integer.`);
    }
  }
  if (!Number.isSafeInteger(raw[2]) || (raw[2] as number) < 0) {
    throw new Error(`${path}[2] (k) must be a non-negative safe integer.`);
  }
}

function parseRecipePose(raw: unknown, path: string) {
  if (!Array.isArray(raw) || raw.length !== 2 || !Array.isArray(raw[0]) || raw[0].length !== 3) {
    throw new Error(`${path} must be [[x, y, z], yaw].`);
  }
  for (let axis = 0; axis < 3; axis++) {
    validateExactScalar(raw[0][axis], `${path}[0][${axis}]`);
  }
  if (!Number.isInteger(raw[1])) {
    throw new Error(`${path}[1] (yaw) must be an integer C12 step.`);
  }
  return poseFromJSON(raw as unknown as Parameters<typeof poseFromJSON>[0]);
}

function parseOpening(raw: unknown, path: string): WallOpeningSpec {
  if (!isRecord(raw)) throw new Error(`${path} must be an object.`);
  for (const key of ['widthM', 'heightM', 'sillM'] as const) {
    const value = raw[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(`${path}.${key} must be finite.`);
    }
  }
  const mode = raw.panelMode;
  if (
    mode !== undefined &&
    mode !== 'hinged' &&
    mode !== 'overhead' &&
    mode !== 'sash' &&
    mode !== 'casement' &&
    mode !== 'open' &&
    mode !== 'sliding-up'
  ) {
    throw new Error(`${path}.panelMode is not a supported opening mode.`);
  }
  return clampWallOpening(raw as Partial<WallOpeningSpec>);
}

function parsePlacedProp(raw: unknown, path: string, usedIds: Set<string>): PlacedGlbProp {
  if (!isRecord(raw)) throw new Error(`${path} must be an object.`);
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    throw new Error(`${path}.id must be a non-empty string.`);
  }
  if (usedIds.has(raw.id)) {
    throw new Error(`${path}.id "${raw.id}" must be unique.`);
  }
  usedIds.add(raw.id);
  if (typeof raw.file !== 'string' || !/^[a-zA-Z0-9._-]+\.glb$/i.test(raw.file.trim())) {
    throw new Error(`${path}.file must be a valid .glb filename.`);
  }
  if (
    !Array.isArray(raw.position) ||
    raw.position.length !== 3 ||
    !raw.position.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    throw new Error(`${path}.position must be a finite [x, y, z] tuple.`);
  }
  const yawRad = typeof raw.yawRad === 'number' && Number.isFinite(raw.yawRad) ? raw.yawRad : 0;
  const scale =
    raw.scale !== undefined
      ? typeof raw.scale === 'number' && Number.isFinite(raw.scale) && raw.scale > 0.05 && raw.scale <= 10
        ? Number(raw.scale.toFixed(4))
        : 1
      : undefined;
  return {
    id: raw.id.trim(),
    file: raw.file.trim(),
    position: [
      Number((raw.position[0] as number).toFixed(4)),
      Number((raw.position[1] as number).toFixed(4)),
      Number((raw.position[2] as number).toFixed(4)),
    ],
    yawRad: Number(yawRad.toFixed(5)),
    ...(scale !== undefined && Math.abs(scale - 1) > 1e-4 ? { scale } : null),
    ...(raw.pinned === true ? { pinned: true } : null),
    ...(typeof raw.hostId === 'string' && raw.hostId.trim() ? { hostId: raw.hostId.trim() } : null),
  };
}

export function serializeHouseRecipe(
  name: string,
  pieces: readonly HousePiece[],
  props?: readonly PlacedGlbProp[],
): HouseRecipeJSON {
  const cleanProps =
    props && props.length > 0
      ? props.map((p) => ({
          id: p.id,
          file: p.file,
          position: [
            Number(p.position[0].toFixed(4)),
            Number(p.position[1].toFixed(4)),
            Number(p.position[2].toFixed(4)),
          ] as const,
          yawRad: Number(p.yawRad.toFixed(5)),
          ...(p.scale !== undefined && Math.abs(p.scale - 1) > 1e-4
            ? { scale: Number(p.scale.toFixed(4)) }
            : null),
          ...(p.pinned ? { pinned: true } : null),
          ...(p.hostId ? { hostId: p.hostId } : null),
        }))
      : undefined;

  return {
    version: 1,
    name: name.trim() || 'c12-house',
    pieces: pieces.map((p) => ({
      id: p.id,
      kind: p.kind,
      pose: poseToJSON(p.pose),
      ...(p.opening ? { opening: p.opening } : null),
      ...(p.roofStyle && p.roofStyle !== 'flat' ? { roofStyle: p.roofStyle } : null),
      ...(p.collisionPolicy && p.collisionPolicy !== 'stock-c12'
        ? { collisionPolicy: p.collisionPolicy }
        : null),
    })),
    ...(cleanProps ? { props: cleanProps } : null),
  };
}

export function deserializeHouseRecipe(raw: unknown): {
  name: string;
  pieces: HousePiece[];
  props: PlacedGlbProp[];
} {
  if (!isRecord(raw)) throw new Error('Recipe JSON must be an object.');
  if (raw.version !== 1) throw new Error('Recipe JSON version must be version 1.');
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    throw new Error('Recipe JSON name must be a non-empty string.');
  }
  if (!Array.isArray(raw.pieces)) throw new Error('Recipe JSON pieces must be an array.');

  const validKinds = new Set<string>(PIECE_KINDS);
  const ids = new Set<string>();
  const out: HousePiece[] = [];
  raw.pieces.forEach((item: unknown, idx: number) => {
    if (!isRecord(item)) throw new Error(`pieces[${idx}] must be an object.`);
    if (typeof item.id !== 'string' || !item.id.trim()) {
      throw new Error(`pieces[${idx}].id must be a non-empty string.`);
    }
    if (ids.has(item.id)) throw new Error(`pieces[${idx}].id must be unique; "${item.id}" is repeated.`);
    ids.add(item.id);
    if (typeof item.kind !== 'string' || !validKinds.has(item.kind)) {
      throw new Error(`pieces[${idx}].kind has unknown C12 PieceKind "${String(item.kind)}".`);
    }
    const kind = item.kind as PieceKind;
    if (item.opening !== undefined && kind !== 'Doorway' && kind !== 'DoorLeaf') {
      throw new Error(`pieces[${idx}].opening is only valid on Doorway or DoorLeaf.`);
    }
    const roofStyle = parseRoofStyle(item.roofStyle, `pieces[${idx}].roofStyle`);
    if (roofStyle && kind !== 'Roof' && kind !== 'RoofTriangle') {
      throw new Error(`pieces[${idx}].roofStyle is only valid on Roof or RoofTriangle.`);
    }
    const collisionPolicy = item.collisionPolicy;
    if (
      collisionPolicy !== undefined &&
      collisionPolicy !== 'stock-c12' &&
      collisionPolicy !== 'derived-convex-hull' &&
      collisionPolicy !== 'derived-trimesh'
    ) {
      throw new Error(`pieces[${idx}].collisionPolicy is not supported.`);
    }
    out.push({
      id: item.id,
      kind,
      pose: parseRecipePose(item.pose, `pieces[${idx}].pose`),
      ...(item.opening !== undefined
        ? { opening: parseOpening(item.opening, `pieces[${idx}].opening`) }
        : null),
      ...(roofStyle ? { roofStyle } : null),
      ...(collisionPolicy ? { collisionPolicy } : null),
    });
  });

  const propIds = new Set<string>();
  const propsOut: PlacedGlbProp[] = [];
  if (raw.props !== undefined) {
    if (!Array.isArray(raw.props)) throw new Error('Recipe JSON props must be an array when present.');
    raw.props.forEach((item: unknown, idx: number) => {
      propsOut.push(parsePlacedProp(item, `props[${idx}]`, propIds));
    });
  }

  return { name: raw.name.trim(), pieces: out, props: propsOut };
}

export function createSplineRoad(lengthM = 720, curveAmpM = 18, halfWidth = 4.5): RoadLike {
  if (!Number.isFinite(lengthM) || lengthM <= 0) {
    throw new RangeError('lengthM must be positive and finite.');
  }
  if (!Number.isFinite(curveAmpM)) {
    throw new RangeError('curveAmpM must be finite.');
  }
  if (!Number.isFinite(halfWidth) || halfWidth <= 0) {
    throw new RangeError('halfWidth must be positive and finite.');
  }

  const halfLen = lengthM * 0.5;
  const k = (Math.PI * 2) / Math.max(120, lengthM);
  const segments = 16384;
  const dz = lengthM / segments;
  const zValues = new Float64Array(segments + 1);
  const distances = new Float64Array(segments + 1);
  const speedAt = (z: number) => {
    const slope = curveAmpM * k * Math.cos((z + halfLen) * k);
    return Math.hypot(1, slope);
  };

  for (let i = 0; i <= segments; i++) zValues[i] = -halfLen + i * dz;
  zValues[segments] = halfLen;
  for (let i = 0; i < segments; i++) {
    const z0 = zValues[i]!;
    const z1 = zValues[i + 1]!;
    const midpoint = (z0 + z1) * 0.5;
    distances[i + 1] =
      distances[i]! + ((z1 - z0) / 6) * (speedAt(z0) + 4 * speedAt(midpoint) + speedAt(z1));
  }
  const actualLength = curveAmpM === 0 ? lengthM : distances[segments]!;

  return {
    halfWidth,
    length: actualLength,
    at(s: number) {
      if (!Number.isFinite(s)) throw new RangeError('Road distance s must be finite.');
      const clamped = Math.max(0, Math.min(actualLength, s));
      let lo = 0;
      let hi = segments;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (distances[mid]! <= clamped) lo = mid;
        else hi = mid;
      }
      const segmentLength = distances[hi]! - distances[lo]!;
      const t = segmentLength > 0 ? (clamped - distances[lo]!) / segmentLength : 0;
      let z = zValues[lo]! + (zValues[hi]! - zValues[lo]!) * t;
      if (clamped === 0) z = -halfLen;
      else if (clamped === actualLength) z = halfLen;
      const theta = (z + halfLen) * k;
      const x = curveAmpM * Math.sin(theta);
      const dxdz = curveAmpM * k * Math.cos(theta);
      const inv = 1 / Math.hypot(dxdz, 1);
      const tx = dxdz * inv;
      const tz = inv;
      return {
        s: clamped,
        pos: [x === 0 ? 0 : x, 0, z],
        tangent: [tx === 0 ? 0 : tx, 0, tz],
        left: [tz, 0, tx === 0 ? 0 : -tx],
      };
    },
  };
}

export interface ExposedSocketInfo {
  readonly index: number;
  readonly pieceId: string;
  readonly kind: Socket['kind'];
  readonly position: [number, number, number];
  readonly socketYaw: number;
  readonly snapCenter: [number, number, number];
  readonly snapYaw: number;
  readonly yawStep: number;
  readonly socket: Socket;
}

export type RecipeValidationResult =
  | { readonly valid: true; readonly recipe: HouseRecipeJSON; readonly pieceCount: number }
  | { readonly valid: false; readonly errors: readonly string[] };

/** Computes the 0-based C12 storey index for any placed architectural piece. */
export function getPieceStoreyIndex(piece: HousePiece): number {
  const {
    position: [, py],
  } = poseToFloat(piece.pose);
  if (piece.kind === 'Roof' || piece.kind === 'RoofTriangle') {
    return Math.max(0, Math.round((py - 3) / 3));
  }
  return Math.max(0, Math.round(py / 3));
}

/**
 * Lists deduplicated open C12 sockets compatible with `kind` at the given `snapSpin` step (`0..11`),
 * respecting exact Z[1/2, sqrt(3)] slab occupancy and ground-pad elevation constraints.
 */
export function listCompatibleSockets(
  pieces: readonly HousePiece[],
  kind: PieceKind,
  snapSpin = 0,
): ExposedSocketInfo[] {
  const needed = socketFor(kind);
  const spin = ((snapSpin % 12) + 12) % 12;
  const out: ExposedSocketInfo[] = [];
  const seenKeys = new Set<string>();
  const slabIndices = buildSlabElevationIndices(pieces);

  for (const p of pieces) {
    if (
      (kind === 'FoundationSquare' || kind === 'FoundationTriangle' || kind === 'Street') &&
      p.kind !== 'FoundationSquare' &&
      p.kind !== 'FoundationTriangle' &&
      p.kind !== 'Street'
    ) {
      continue;
    }
    for (const sock of paperWorldSockets(p.kind, p.pose)) {
      if (sock.kind !== needed) continue;
      const pose = snapPaperPose(kind, sock, spin);
      if (!canSnapOpenSocket(pieces, kind, pose, slabIndices)) continue;
      const { position, yaw: socketYaw } = poseToFloat({ pos: sock.mid, yaw: sock.yaw });
      const snapped = poseToFloat(pose);
      const posKey = `${snapped.position[0].toFixed(3)}:${snapped.position[1].toFixed(3)}:${snapped.position[2].toFixed(3)}`;
      const dedupe =
        sock.kind === 'top' || sock.kind === 'cell'
          ? posKey
          : kind === 'Wall' || kind === 'Doorway' || kind === 'DoorLeaf'
            ? `${posKey}:${pose.yaw % 6}`
            : `${posKey}:${pose.yaw}`;
      if (seenKeys.has(dedupe)) continue;
      seenKeys.add(dedupe);

      out.push({
        index: out.length,
        pieceId: p.id,
        kind: sock.kind,
        position,
        socketYaw,
        snapCenter: snapped.position,
        snapYaw: snapped.yaw,
        yawStep: sock.yaw,
        socket: sock,
      });
    }
  }
  return out;
}

/** Validates and canonicalizes a C12 recipe object or JSON string without side effects. */
export function validateHouseRecipe(recipe: HouseRecipeJSON | string): RecipeValidationResult {
  try {
    const raw = typeof recipe === 'string' ? JSON.parse(recipe) : recipe;
    const parsed = deserializeHouseRecipe(raw);
    return {
      valid: true,
      recipe: serializeHouseRecipe(parsed.name, parsed.pieces, parsed.props),
      pieceCount: parsed.pieces.length,
    };
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}
