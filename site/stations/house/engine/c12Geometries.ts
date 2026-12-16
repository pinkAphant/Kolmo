import * as THREE from 'three';
import {
  PIECE_KINDS,
  SIDE_METRES,
  STOREY_METRES,
  type PieceKind,
} from '@khr3/c12';
import { DEFAULT_WALL_OPENING, type RoofStyle, type WallOpeningSpec } from '../types/houseSchema';
import {
  cadBox,
  cadCylinder,
  cadExtrudePolygon,
  cadTriFrustum,
  finalizeCadPart,
  mergeCadParts,
  mm,
  orderedC12TriangleXZ,
} from './cad/cadOps';
import {
  C12_SKIN_THEMES,
  createRgb555CadMaterial,
  type C12SkinPalette,
  type C12SkinThemeId,
} from './cad/rgb555Materials';

const S = SIDE_METRES; // 3.000 m
const H = STOREY_METRES; // 3.000 m
export const ROOF_RIDGE_M = H * 0.5; // 1.500 m half-storey pitch rise
export const FOUNDATION_PLINTH_DEPTH_M = 0.22; // 220 mm ground datum offset

const STAIR_WIDTH_M = 1.35;
const STAIR_RUN_M = S - 0.3;

export const C12_PHYSICS_SPEC = Object.freeze({
  paperColliderThicknessM: 0.08,
  foundationDepthM: FOUNDATION_PLINTH_DEPTH_M,
  floorDepthM: 0.14,
  surface: Object.freeze({
    friction: 0.68,
    restitution: 0.05,
  }),
  stairs: Object.freeze({
    stepsCount: 12,
    widthM: STAIR_WIDTH_M,
    offsetXM: -0.68,
    runM: STAIR_RUN_M,
    landingWidthM: S - STAIR_WIDTH_M - 0.2,
    landingOffsetXM: 0.72,
    rampThicknessM: 0.09,
    rampLengthM: Math.hypot(STAIR_RUN_M, H),
    rampCenterYM: H * 0.5,
    rampSlopeRad: -Math.atan2(H, STAIR_RUN_M),
  }),
});

export function clampWallOpening(raw?: Partial<WallOpeningSpec> & { panelMode?: string }): WallOpeningSpec {
  const base = { ...DEFAULT_WALL_OPENING, ...raw };
  const widthM = Number(Math.min(2.64, Math.max(0.35, base.widthM)).toFixed(3));
  const sillM = Number(Math.min(2.35, Math.max(0, base.sillM)).toFixed(3));
  const heightM = Number(Math.min(H - 0.14 - sillM, Math.max(0.35, base.heightM)).toFixed(3));
  const rawMode = String(base.panelMode);
  const panelMode: WallOpeningSpec['panelMode'] =
    rawMode === 'sliding-up'
      ? sillM > 0.25
        ? 'sash'
        : 'overhead'
      : rawMode === 'overhead' || rawMode === 'sash' || rawMode === 'casement' || rawMode === 'open'
        ? rawMode
        : 'hinged';
  return {
    widthM,
    heightM,
    sillM,
    panelMode,
  };
}

function getPalette(themeId: C12SkinThemeId = 'rambler'): C12SkinPalette {
  return C12_SKIN_THEMES[themeId] ?? C12_SKIN_THEMES.rambler;
}

/**
 * Extrudes an equilateral C12 triangular ring (`outerInsetM` to `innerInsetM`) between `[yBottom, yTop]`
 * so outer gunwales and inner inlaid decks sit co-level at `y = 0.000` with zero overlapping triangles.
 */
function cadTriRing(
  yBottom: number,
  yTop: number,
  outerInsetM: number,
  innerInsetM: number,
  colorHex: string | number,
): THREE.BufferGeometry {
  const outer = orderedC12TriangleXZ(outerInsetM);
  const inner = orderedC12TriangleXZ(innerInsetM);

  const shape = new THREE.Shape();
  // In Shape XY -> after rotateX(-PI/2): X -> +X, Y -> -Z, extrude Z -> +Y
  shape.moveTo(outer[0][0], -outer[0][1]);
  shape.lineTo(outer[1][0], -outer[1][1]);
  shape.lineTo(outer[2][0], -outer[2][1]);
  shape.closePath();

  const hole = new THREE.Path();
  hole.moveTo(inner[0][0], -inner[0][1]);
  hole.lineTo(inner[2][0], -inner[2][1]);
  hole.lineTo(inner[1][0], -inner[1][1]);
  hole.closePath();
  shape.holes.push(hole);

  const g = new THREE.ExtrudeGeometry(shape, {
    steps: 1,
    depth: Math.max(mm(4), yTop - yBottom),
    bevelEnabled: false,
  });
  g.rotateX(-Math.PI * 0.5);
  g.translate(0, yBottom, 0);
  return finalizeCadPart(g, colorHex);
}

/**
 * 3.000 m × 3.000 m C12 Square Foundation Plinth / Watercraft Midship Hull Bay (`y ∈ [-0.220, 0.000]`).
 * Every sub-part occupies a strictly disjoint volume so zero coplanar faces ever Z-fight.
 */
function buildFoundationSquareGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plankH = mm(16);
  const subBottom = -mm(52);

  // Disjointperimeter rim frame at top walking surface `y ∈ [-16mm, 0mm]`
  const rimW = mm(110);
  parts.push(cadBox(S, plankH, rimW, 0, -plankH * 0.5, S * 0.5 - rimW * 0.5, pal.plinthTrim));
  parts.push(cadBox(S, plankH, rimW, 0, -plankH * 0.5, -S * 0.5 + rimW * 0.5, pal.plinthTrim));
  parts.push(cadBox(rimW, plankH, S - rimW * 2, -S * 0.5 + rimW * 0.5, -plankH * 0.5, 0, pal.plinthTrim));
  parts.push(cadBox(rimW, plankH, S - rimW * 2, S * 0.5 - rimW * 0.5, -plankH * 0.5, 0, pal.plinthTrim));

  // 8 inlaid deck planks flush at `y = 0.000` with 12 mm caulked reveals exposing `-16 mm` seam bed below
  const innerSpan = S - rimW * 2;
  const plankCount = 8;
  const pitch = innerSpan / plankCount;
  const plankW = pitch - mm(12);
  for (let i = 0; i < plankCount; i++) {
    const cx = -innerSpan * 0.5 + pitch * (i + 0.5);
    parts.push(cadBox(plankW, plankH, innerSpan - mm(12), cx, -plankH * 0.5, 0, pal.deckPrimary));
  }

  // Structural seam bed strictly below planks: `y ∈ [-52mm, -16mm]`
  parts.push(cadBox(S - mm(6), mm(36), S - mm(6), 0, -mm(34), 0, pal.deckSeam));

  if (pal.hullRaked) {
    // Disjoint chined watercraft hull bands (`[-112..-52]`, `[-152..-112]` boot-stripe, `[-220..-152]` bilge)
    parts.push(cadBox(S - mm(24), mm(60), S - mm(24), 0, -mm(82), 0, pal.plinthBase));
    parts.push(cadBox(S - mm(56), mm(40), S - mm(56), 0, -mm(132), 0, pal.plinthTrim));
    parts.push(cadBox(S - mm(150), mm(68), S - mm(120), 0, -mm(186), 0, pal.plinthBase));
  } else {
    // Disjoint masonry plinth (`y ∈ [-188mm, -52mm]`): 4 corner piers + recessed center core + stepped base footing
    const pierH = mm(136);
    const pierCy = subBottom - pierH * 0.5; // -120mm
    const pierW = mm(240);
    const pierOff = S * 0.5 - mm(130);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(cadBox(pierW, pierH, pierW, sx * pierOff, pierCy, sz * pierOff, pal.plinthTrim));
      }
    }
    const coreSpan = S - mm(500);
    parts.push(cadBox(coreSpan, pierH, S - mm(80), 0, pierCy, 0, pal.plinthBase));
    parts.push(cadBox(mm(210), pierH, coreSpan, -(S * 0.5 - mm(145)), pierCy, 0, pal.plinthBase));
    parts.push(cadBox(mm(210), pierH, coreSpan, S * 0.5 - mm(145), pierCy, 0, pal.plinthBase));
    // Stepped footing plate `y ∈ [-220mm, -188mm]`
    parts.push(cadBox(S - mm(16), mm(32), S - mm(16), 0, -mm(204), 0, pal.plinthTrim));
  }

  return mergeCadParts(parts);
}

/**
 * Exact 3.000 m Equilateral C12 Triangle Foundation / Raked Watercraft Bow & Transom Chine (`y ∈ [-0.220, 0.000]`).
 * Uses extruded triangular gunwale rings + 16 mm caulk channel so zero surfaces overlap.
 */
function buildFoundationTriangleGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Top walking surface `y ∈ [-14mm, 0mm]`: outer gunwale ring + 16mm caulk reveal + inner teak/deck triangle
  parts.push(cadTriRing(-mm(14), 0, 0, mm(92), pal.plinthTrim));
  parts.push(cadTriRing(-mm(14), 0, mm(108), mm(292), pal.deckPrimary));
  parts.push(cadTriFrustum(-mm(14), 0, mm(308), mm(308), pal.deckPrimary));

  // Seam substrate strictly below top surface: `y ∈ [-52mm, -14mm]`
  parts.push(cadTriFrustum(-mm(52), -mm(14), mm(4), mm(8), pal.deckSeam));

  if (pal.hullRaked) {
    // Disjoint raked boat prow frustums (`[-112..-52]`, `[-152..-112]` boot-stripe, `[-220..-152]` deep V-stem)
    parts.push(cadTriFrustum(-mm(112), -mm(52), mm(12), mm(96), pal.plinthBase));
    parts.push(cadTriFrustum(-mm(152), -mm(112), mm(96), mm(148), pal.plinthTrim));
    parts.push(cadTriFrustum(-mm(220), -mm(152), mm(148), mm(265), pal.plinthBase));
  } else {
    parts.push(cadTriFrustum(-mm(188), -mm(52), mm(28), mm(28), pal.plinthBase));
    parts.push(cadTriFrustum(-mm(220), -mm(188), mm(10), mm(10), pal.plinthTrim));
  }

  return mergeCadParts(parts);
}

const WALL_PILASTER_INSET_M = mm(78); // leaves exact 30° C12 cyclotomic V-miter clearance at both ends

/**
 * Adds 30°-mitered cyclotomic end-stiles inside `[-1.498, -1.422]` and `[+1.422, +1.498]` (`y ∈ [2mm, H-2mm]`).
 * Even inside 60° equilateral triangle corners, adjacent walls meet along the 30° bisector without overlapping!
 */
function pushCyclotomicWallPilasters(parts: THREE.BufferGeometry[], pal: C12SkinPalette): void {
  const xInner = S * 0.5 - WALL_PILASTER_INSET_M; // 1.422 m
  const xTip = S * 0.5 - mm(2); // 1.498 m (2 mm shadow reveal at vertex)
  const zHalf = mm(42);
  const hSpan = H - mm(4);

  for (const sx of [-1, 1]) {
    const pts: Array<[number, number]> =
      sx > 0
        ? [
            [xInner, -zHalf],
            [xTip, 0],
            [xInner, zHalf],
          ]
        : [
            [-xInner, zHalf],
            [-xTip, 0],
            [-xInner, -zHalf],
          ];
    parts.push(
      cadExtrudePolygon(pts, hSpan, pal.wallTrim, (g) => {
        g.rotateX(-Math.PI * 0.5);
        g.translate(0, mm(2), 0);
      }),
    );
  }
}

/**
 * Disjoint architectural wall span across `[x0..x1] × [y0..y1]`:
 * - Structural core occupies `z ∈ [-36mm, +24mm]`
 * - Exterior cladding/skirt/frieze occupy `z > +24mm` in non-overlapping Y bands
 * - Interior baseboard/dado/crown occupy `z < -36mm` in non-overlapping Y bands
 */
function pushWallSpanSegment(
  parts: THREE.BufferGeometry[],
  x0: number,
  x1: number,
  y0Raw: number,
  y1Raw: number,
  pal: C12SkinPalette,
): void {
  const y0 = Math.max(mm(2), y0Raw);
  const y1 = Math.min(H - mm(2), y1Raw);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < mm(24) || h < mm(24)) return;
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;

  // Structural core: `z ∈ [-36mm, +24mm]` (thickness 60mm, center -6mm)
  parts.push(cadBox(w, h, mm(60), cx, cy, -mm(6), pal.wallInterior));

  const wClad = Math.max(mm(18), w - mm(2));
  let extY0 = y0;
  let extY1 = y1;

  // Bottom exterior skirt & interior baseboard (replace cladding band at bottom)
  if (y0 <= mm(12) && h > mm(240)) {
    const skirtH = mm(132);
    parts.push(cadBox(wClad, skirtH, mm(22), cx, y0 + skirtH * 0.5, mm(35), pal.plinthTrim));
    parts.push(cadBox(wClad, mm(120), mm(12), cx, y0 + mm(60), -mm(42), pal.wallTrim));
    extY0 = y0 + skirtH;
  }

  // Top exterior frieze & interior crown molding (replace cladding band at top)
  if (y1 >= H - mm(12) && extY1 - extY0 > mm(220)) {
    const friezeH = mm(124);
    parts.push(cadBox(wClad, friezeH, mm(22), cx, y1 - friezeH * 0.5, mm(35), pal.wallTrim));
    parts.push(cadBox(wClad, mm(96), mm(12), cx, y1 - mm(48), -mm(42), pal.wallTrim));
    extY1 = y1 - friezeH;
  }

  // Disjoint exterior clapboard / bulkhead strakes (`z ∈ [+24mm, +40mm]` + batten `[+24mm, +45mm]`)
  const cladSpan = extY1 - extY0;
  if (cladSpan > mm(24)) {
    const coursePitch = mm(330);
    const count = Math.max(1, Math.round(cladSpan / coursePitch));
    const stepH = cladSpan / count;
    const battenH = Math.min(mm(16), stepH * 0.25);
    for (let i = 0; i < count; i++) {
      const sy0 = extY0 + i * stepH;
      const strakeH = stepH - battenH;
      const scy = sy0 + battenH + strakeH * 0.5;
      const tone = scy < mm(880) ? pal.wallExteriorAccent : pal.wallExterior;
      parts.push(cadBox(wClad, battenH, mm(21), cx, sy0 + battenH * 0.5, mm(34.5), pal.wallTrim));
      if (strakeH > mm(10)) {
        parts.push(cadBox(wClad, strakeH, mm(16), cx, scy, mm(32), tone));
      }
    }
  }

  // Interior dado chair-rail strictly on `-Z` face (`z ∈ [-46mm, -36mm]`)
  if (y0 < mm(840) && y1 > mm(960)) {
    parts.push(cadBox(wClad, mm(46), mm(10), cx, mm(900), -mm(41), pal.wallTrim));
  }
}

/** 3.000 m × 3.000 m 3D Architectural / Bulkhead Wall with non-overlapping C12 V-miter pilasters. */
function buildSolidWallGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  pushCyclotomicWallPilasters(parts, pal);
  const innerHalf = S * 0.5 - WALL_PILASTER_INSET_M;
  pushWallSpanSegment(parts, -innerHalf, innerHalf, mm(2), H - mm(2), pal);
  return mergeCadParts(parts);
}

/**
 * 3D Parametric Cutout Wall (`Doorway`) with volume-disjoint jambs, exterior/interior casing trim,
 * threshold / sloped windowsill, lintel pediment, and fixed upper glazed transom when `panelMode === 'sash'`.
 */
export function createParametricCutoutWallGeo(
  raw?: Partial<WallOpeningSpec>,
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const pal = getPalette(themeId);
  const { widthM, heightM, sillM, panelMode } = clampWallOpening(raw);
  const parts: THREE.BufferGeometry[] = [];

  pushCyclotomicWallPilasters(parts, pal);

  const innerHalf = S * 0.5 - WALL_PILASTER_INSET_M;
  const x0 = Math.max(-innerHalf + mm(24), -widthM * 0.5);
  const x1 = Math.min(innerHalf - mm(24), widthM * 0.5);
  const effW = x1 - x0;
  const y0 = Math.max(mm(2), sillM);
  const y1 = Math.min(H - mm(24), sillM + heightM);
  const effH = y1 - y0;

  const casingOutW = mm(64);
  const jambThick = mm(28);

  // Left & right full-height wall piers outside `[x0 - casingOutW, x1 + casingOutW]`?
  // Keep structural piers right up to `x0` and `x1`, and place casings strictly proud of cladding (`z > +46mm` & `z < -48mm`)!
  if (x0 - -innerHalf > mm(24)) {
    pushWallSpanSegment(parts, -innerHalf, x0, mm(2), H - mm(2), pal);
  }
  if (innerHalf - x1 > mm(24)) {
    pushWallSpanSegment(parts, x1, innerHalf, mm(2), H - mm(2), pal);
  }

  // Lintel header wall above opening `[x0 + 2mm .. x1 - 2mm] × [y1 .. H - 2mm]`
  if (H - mm(2) - y1 > mm(24)) {
    pushWallSpanSegment(parts, x0 + mm(2), x1 - mm(2), y1, H - mm(2), pal);
  }

  // Apron wall below window sill `[x0 + 2mm .. x1 - 2mm] × [2mm .. y0]`
  if (y0 - mm(2) > mm(24)) {
    pushWallSpanSegment(parts, x0 + mm(2), x1 - mm(2), mm(2), y0, pal);
  }

  // Disjoint interior opening jamb liners (`z ∈ [-48mm, +46mm]` = 94mm deep, strictly INSIDE `[x0..x1] × [y0..y1]`)
  const sillPlateH = sillM > mm(25) ? mm(32) : mm(14);
  const jambY0 = y0 + sillPlateH;
  const sideJambH = Math.max(mm(40), y1 - jambY0);
  parts.push(cadBox(jambThick, sideJambH, mm(94), x0 + jambThick * 0.5, jambY0 + sideJambH * 0.5, -mm(1), pal.doorFrame));
  parts.push(cadBox(jambThick, sideJambH, mm(94), x1 - jambThick * 0.5, jambY0 + sideJambH * 0.5, -mm(1), pal.doorFrame));
  parts.push(
    cadBox(
      Math.max(mm(40), effW - jambThick * 2),
      jambThick,
      mm(94),
      (x0 + x1) * 0.5,
      y1 - jambThick * 0.5,
      -mm(1),
      pal.doorFrame,
    ),
  );

  // Exterior (`z ∈ [+46mm, +64mm]`) and interior (`z ∈ [-62mm, -48mm]`) casing trim — strictly proud & disjoint
  const headerH = mm(68);
  const maxCasingSpan = Math.min(S - mm(160), effW + casingOutW * 2);
  const sideCasingW = Math.max(mm(24), (maxCasingSpan - effW) * 0.5);

  for (const isExt of [true, false]) {
    const cz = isExt ? mm(55) : -mm(55);
    const cd = isExt ? mm(18) : mm(14);
    parts.push(cadBox(sideCasingW, effH, cd, x0 - sideCasingW * 0.5, y0 + effH * 0.5, cz, pal.wallTrim));
    parts.push(cadBox(sideCasingW, effH, cd, x1 + sideCasingW * 0.5, y0 + effH * 0.5, cz, pal.wallTrim));
    if (y1 + headerH <= H - mm(4)) {
      parts.push(
        cadBox(
          effW + sideCasingW * 2 + (isExt ? mm(24) : 0),
          headerH,
          isExt ? mm(24) : mm(14),
          (x0 + x1) * 0.5,
          y1 + headerH * 0.5,
          isExt ? mm(58) : -mm(55),
          pal.wallTrim,
        ),
      );
    }
  }

  // Sill / Threshold strictly inside `[y0 .. y0 + sillPlateH]`
  if (sillM > mm(25)) {
    parts.push(
      cadBox(
        effW + sideCasingW * 2 + mm(20),
        sillPlateH,
        mm(142),
        (x0 + x1) * 0.5,
        y0 + sillPlateH * 0.5,
        mm(4),
        pal.doorFrame,
      ),
    );
  } else {
    parts.push(cadBox(effW, sillPlateH, mm(112), (x0 + x1) * 0.5, y0 + sillPlateH * 0.5, -mm(1), pal.hardwareMetal));
  }

  // Fixed upper glazed transom sash when `panelMode === 'sash'` (`z = +18mm`, disjoint stiles/rails/pane)
  if (panelMode === 'sash') {
    const innerTop = y1 - jambThick;
    const upperH = Math.max(mm(120), (innerTop - jambY0) * 0.48);
    const upperY0 = innerTop - upperH;
    const upperCy = upperY0 + upperH * 0.5;
    const frameW = Math.max(mm(120), effW - jambThick * 2 - mm(4));
    const rail = mm(34);
    const fCx = (x0 + x1) * 0.5;

    parts.push(cadBox(rail, upperH, mm(24), fCx - frameW * 0.5 + rail * 0.5, upperCy, mm(18), pal.doorFrame));
    parts.push(cadBox(rail, upperH, mm(24), fCx + frameW * 0.5 - rail * 0.5, upperCy, mm(18), pal.doorFrame));
    parts.push(cadBox(frameW - rail * 2, rail, mm(24), fCx, innerTop - rail * 0.5, mm(18), pal.doorFrame));
    parts.push(cadBox(frameW - rail * 2, rail, mm(24), fCx, upperY0 + rail * 0.5, mm(18), pal.doorFrame));

    const paneW = Math.max(mm(40), frameW - rail * 2);
    const paneH = Math.max(mm(40), upperH - rail * 2);
    parts.push(cadBox(mm(18), paneH, mm(20), fCx, upperCy, mm(18), pal.doorFrame));
    const halfPaneW = Math.max(mm(16), (paneW - mm(18)) * 0.5);
    parts.push(cadBox(halfPaneW, paneH, mm(10), fCx - mm(9) - halfPaneW * 0.5, upperCy, mm(18), pal.glassTint));
    parts.push(cadBox(halfPaneW, paneH, mm(10), fCx + mm(9) + halfPaneW * 0.5, upperCy, mm(18), pal.glassTint));
  }

  return mergeCadParts(parts);
}

/**
 * Volume-disjoint 3D CAD Panel Leaf builder (`hinged` door, `casement` window, `sash` window, `overhead` bay door).
 */
function buildFramedLeafBox(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  spec: WallOpeningSpec,
  pal: C12SkinPalette,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const w = xMax - xMin;
  const h = yMax - yMin;
  const cx = (xMin + xMax) * 0.5;
  const cy = (yMin + yMax) * 0.5;
  const thick = mm(44);

  if (spec.panelMode === 'overhead') {
    const sections = 5;
    const secH = h / sections;
    const stileW = mm(60);
    const innerW = Math.max(mm(80), w - stileW * 2);
    parts.push(cadBox(stileW, h, thick, xMin + stileW * 0.5, cy, 0, pal.doorFrame));
    parts.push(cadBox(stileW, h, thick, xMax - stileW * 0.5, cy, 0, pal.doorFrame));

    for (let i = 0; i < sections; i++) {
      const sy0 = yMin + i * secH;
      const railH = mm(30);
      const bodyH = Math.max(mm(24), secH - railH);
      const bodyCy = sy0 + railH + bodyH * 0.5;
      parts.push(cadBox(innerW, railH, thick, cx, sy0 + railH * 0.5, 0, pal.doorFrame));

      if (i === sections - 2 && h > 1.2) {
        const mullions = 3;
        const mW = mm(24);
        const bayW = (innerW - mW * (mullions - 1)) / mullions;
        for (let b = 0; b < mullions; b++) {
          const bx = xMin + stileW + b * (bayW + mW) + bayW * 0.5;
          parts.push(cadBox(Math.max(mm(20), bayW), bodyH, mm(14), bx, bodyCy, 0, pal.glassTint));
          if (b < mullions - 1) {
            parts.push(cadBox(mW, bodyH, mm(32), bx + bayW * 0.5 + mW * 0.5, bodyCy, 0, pal.doorFrame));
          }
        }
      } else {
        parts.push(cadBox(innerW, bodyH, mm(26), cx, bodyCy, 0, pal.doorPanel));
        if (innerW > mm(120) && bodyH > mm(60)) {
          parts.push(cadBox(innerW - mm(64), bodyH * 0.52, mm(8), cx, bodyCy, mm(17), pal.doorAccent));
          parts.push(cadBox(innerW - mm(64), bodyH * 0.52, mm(8), cx, bodyCy, -mm(17), pal.doorAccent));
        }
      }
    }
    parts.push(cadBox(mm(220), mm(24), mm(22), cx, yMin + mm(70), mm(33), pal.hardwareMetal));
    return mergeCadParts(parts);
  }

  if (spec.panelMode === 'sash' || spec.sillM > 0.25) {
    const isSash = spec.panelMode === 'sash';
    const effYMax = isSash ? yMin + h * 0.56 : yMax;
    const effH = effYMax - yMin;
    const effCy = (yMin + effYMax) * 0.5;
    const zOff = isSash ? -mm(10) : 0;
    const stile = mm(46);

    const innerW = Math.max(mm(60), w - stile * 2);
    const innerH = Math.max(mm(60), effH - stile * 2);

    parts.push(cadBox(stile, effH, mm(34), xMin + stile * 0.5, effCy, zOff, pal.doorFrame));
    parts.push(cadBox(stile, effH, mm(34), xMax - stile * 0.5, effCy, zOff, pal.doorFrame));
    parts.push(cadBox(innerW, stile, mm(34), cx, yMin + stile * 0.5, zOff, pal.doorFrame));
    parts.push(cadBox(innerW, stile, mm(34), cx, effYMax - stile * 0.5, zOff, pal.doorFrame));

    // Cross muntins + 4 disjoint glass quadrants (zero coplanar crossing!)
    const mT = mm(20);
    parts.push(cadBox(mT, innerH, mm(24), cx, effCy, zOff, pal.doorFrame));
    const qW = Math.max(mm(16), (innerW - mT) * 0.5);
    const qH = Math.max(mm(16), (innerH - mT) * 0.5);
    for (const sx of [-1, 1]) {
      const qx = cx + sx * (mT * 0.5 + qW * 0.5);
      parts.push(cadBox(qW, mT, mm(22), qx, effCy, zOff, pal.doorFrame));
      for (const sy of [-1, 1]) {
        const qy = effCy + sy * (mT * 0.5 + qH * 0.5);
        parts.push(cadBox(qW, qH, mm(10), qx, qy, zOff, pal.glassTint));
      }
    }

    if (isSash) {
      parts.push(cadBox(mm(110), mm(20), mm(18), cx, yMin + stile * 0.55, zOff - mm(26), pal.hardwareMetal));
    } else {
      const latchX = spec.panelMode === 'casement' ? xMin + stile * 0.55 : xMax - stile * 0.55;
      parts.push(cadBox(mm(22), mm(82), mm(18), latchX, effCy, zOff - mm(26), pal.hardwareMetal));
    }
    return mergeCadParts(parts);
  }

  // Architectural Hinged Door Leaf: disjoint stiles, rails, raised panel, 4-pane upper lite & lever hardware
  const stileW = Math.min(mm(94), w * 0.16);
  const topRailH = mm(104);
  const botRailH = mm(172);
  const midRailH = mm(108);
  const innerW = Math.max(mm(70), w - stileW * 2);
  const midY = yMin + h * 0.46;

  parts.push(cadBox(stileW, h, thick, xMin + stileW * 0.5, cy, 0, pal.doorPanel));
  parts.push(cadBox(stileW, h, thick, xMax - stileW * 0.5, cy, 0, pal.doorPanel));
  parts.push(cadBox(innerW, botRailH, thick, cx, yMin + botRailH * 0.5, 0, pal.doorPanel));
  parts.push(cadBox(innerW, topRailH, thick, cx, yMax - topRailH * 0.5, 0, pal.doorPanel));
  parts.push(cadBox(innerW, midRailH, thick, cx, midY, 0, pal.doorPanel));

  const lowY0 = yMin + botRailH;
  const lowY1 = midY - midRailH * 0.5;
  if (lowY1 - lowY0 > mm(60)) {
    const lcy = (lowY0 + lowY1) * 0.5;
    const lh = lowY1 - lowY0;
    parts.push(cadBox(innerW, lh, mm(22), cx, lcy, 0, pal.doorAccent));
    if (innerW > mm(90) && lh > mm(90)) {
      parts.push(cadBox(innerW - mm(68), lh - mm(68), mm(8), cx, lcy, mm(15), pal.doorPanel));
      parts.push(cadBox(innerW - mm(68), lh - mm(68), mm(8), cx, lcy, -mm(15), pal.doorPanel));
    }
  }

  const upY0 = midY + midRailH * 0.5;
  const upY1 = yMax - topRailH;
  if (upY1 - upY0 > mm(60)) {
    const ucy = (upY0 + upY1) * 0.5;
    const uh = upY1 - upY0;
    const mT = mm(20);
    parts.push(cadBox(mT, uh, mm(26), cx, ucy, 0, pal.doorFrame));
    const qW = Math.max(mm(16), (innerW - mT) * 0.5);
    const qH = Math.max(mm(16), (uh - mT) * 0.5);
    for (const sx of [-1, 1]) {
      const qx = cx + sx * (mT * 0.5 + qW * 0.5);
      parts.push(cadBox(qW, mT, mm(24), qx, ucy, 0, pal.doorFrame));
      for (const sy of [-1, 1]) {
        const qy = ucy + sy * (mT * 0.5 + qH * 0.5);
        parts.push(cadBox(qW, qH, mm(12), qx, qy, 0, pal.glassTint));
      }
    }
  }

  const isRightHinged = spec.panelMode === 'casement';
  const handleX = isRightHinged ? xMin + stileW * 0.55 : xMax - stileW * 0.55;
  const handleY = Math.min(yMax - mm(140), Math.max(yMin + mm(140), midY));

  for (const sz of [-1, 1]) {
    const leverDir = isRightHinged ? 1 : -1;
    parts.push(cadBox(mm(34), mm(130), mm(8), handleX, handleY, sz * (thick * 0.5 + mm(4)), pal.hardwareMetal));
    parts.push(
      cadCylinder(
        mm(9),
        mm(9),
        mm(32),
        6,
        handleX,
        handleY,
        sz * (thick * 0.5 + mm(24)),
        pal.hardwareMetal,
        { rx: Math.PI * 0.5 },
      ),
    );
    parts.push(
      cadBox(
        mm(94),
        mm(18),
        mm(18),
        handleX + leverDir * mm(38),
        handleY,
        sz * (thick * 0.5 + mm(44)),
        pal.hardwareMetal,
      ),
    );
  }

  return mergeCadParts(parts);
}

/** 3D CAD panel leaf in placed edge coordinates. */
export function createPlacedPanelLeafGeo(
  raw?: Partial<WallOpeningSpec>,
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const spec = clampWallOpening(raw);
  const pal = getPalette(themeId);
  const pad = 0.015;
  return buildFramedLeafBox(
    -spec.widthM * 0.5 + pad,
    spec.widthM * 0.5 - pad,
    spec.sillM + pad,
    spec.sillM + spec.heightM - pad,
    spec,
    pal,
  );
}

/** 3D CAD panel leaf in local KHR joint pivot space. */
export function createJointLocalPanelGeo(
  raw?: Partial<WallOpeningSpec>,
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const spec = clampWallOpening(raw);
  const pal = getPalette(themeId);
  const leafW = Math.max(0.24, spec.widthM - 0.03);
  const leafH = Math.max(0.24, spec.heightM - 0.03);
  if (spec.panelMode === 'sash') {
    return buildFramedLeafBox(-leafW * 0.5, leafW * 0.5, -leafH * 0.5, leafH * 0.5, spec, pal);
  }
  if (spec.panelMode === 'overhead') {
    return buildFramedLeafBox(-leafW * 0.5, leafW * 0.5, -leafH, 0, spec, pal);
  }
  if (spec.panelMode === 'casement') {
    return buildFramedLeafBox(-leafW, 0, 0, leafH, spec, pal);
  }
  return buildFramedLeafBox(0, leafW, 0, leafH, spec, pal);
}

/**
 * Upper-storey 3.000 m × 3.000 m structural floor slab (`y ∈ [-0.140, 0.000]`).
 * Underside joists are inset by 56 mm from the perimeter so they never poke through lower-storey walls.
 */
function buildSquareFloorGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plankH = mm(14);
  const subH = mm(34); // y ∈ [-48mm, -14mm]
  const joistH = mm(92); // y ∈ [-140mm, -48mm]

  const plankCount = 8;
  const span = S - mm(8);
  const pitch = span / plankCount;
  for (let i = 0; i < plankCount; i++) {
    const cx = -span * 0.5 + pitch * (i + 0.5);
    parts.push(cadBox(pitch - mm(10), plankH, span, cx, -plankH * 0.5, 0, pal.floorPrimary));
  }
  parts.push(cadBox(S - mm(12), subH, S - mm(12), 0, -plankH - subH * 0.5, 0, pal.deckSeam));

  const jOuter = S - mm(112);
  const rimT = mm(68);
  const jCy = -mm(48) - joistH * 0.5;
  parts.push(cadBox(jOuter, joistH, rimT, 0, jCy, jOuter * 0.5 - rimT * 0.5, pal.floorJoist));
  parts.push(cadBox(jOuter, joistH, rimT, 0, jCy, -jOuter * 0.5 + rimT * 0.5, pal.floorJoist));
  parts.push(cadBox(rimT, joistH, jOuter - rimT * 2, -jOuter * 0.5 + rimT * 0.5, jCy, 0, pal.floorJoist));
  parts.push(cadBox(rimT, joistH, jOuter - rimT * 2, jOuter * 0.5 - rimT * 0.5, jCy, 0, pal.floorJoist));
  for (const jz of [-0.68, 0, 0.68]) {
    parts.push(cadBox(jOuter - rimT * 2 - mm(4), joistH, mm(54), 0, jCy, jz, pal.floorJoist));
  }

  return mergeCadParts(parts);
}

/** Equilateral 3.000 m C12 Triangle upper floor deck (`y ∈ [-0.140, 0.000]`, strictly disjoint layers). */
function buildTriangleFloorGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(cadTriRing(-mm(14), 0, mm(4), mm(96), pal.floorPrimary));
  parts.push(cadTriFrustum(-mm(14), 0, mm(112), mm(112), pal.floorPrimary));
  parts.push(cadTriFrustum(-mm(48), -mm(14), mm(8), mm(12), pal.deckSeam));
  parts.push(cadTriFrustum(-mm(140), -mm(48), mm(58), mm(64), pal.floorJoist));
  return mergeCadParts(parts);
}

/** 3D CAD Staircase rising 3.000 m across 12 bullnose treads, twin stringers, landing deck & balustrade. */
function buildStairsGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const { stepsCount, widthM, offsetXM, runM, landingWidthM, landingOffsetXM } = C12_PHYSICS_SPEC.stairs;
  const parts: THREE.BufferGeometry[] = [];
  const stepH = H / stepsCount;
  const stepD = runM / stepsCount;
  const zStart = -S * 0.5 + 0.15;

  // Disjoint side landing gallery (`y ∈ [-140mm, 0mm]`)
  parts.push(cadBox(landingWidthM, mm(48), S - mm(12), landingOffsetXM, -mm(24), 0, pal.floorPrimary));
  parts.push(cadBox(landingWidthM - mm(40), mm(92), S - mm(112), landingOffsetXM, -mm(94), 0, pal.floorJoist));

  // Twin sloped carriage stringers outside tread width
  const slopeLen = Math.hypot(runM, H);
  const pitch = -Math.atan2(H, runM);
  const strT = mm(52);
  const strX0 = offsetXM - widthM * 0.5 + strT * 0.5;
  const strX1 = offsetXM + widthM * 0.5 - strT * 0.5;
  parts.push(cadBox(strT, mm(170), slopeLen, strX0, H * 0.5 - mm(76), zStart + runM * 0.5, pal.stairStringer, { rx: pitch }));
  parts.push(cadBox(strT, mm(170), slopeLen, strX1, H * 0.5 - mm(76), zStart + runM * 0.5, pal.stairStringer, { rx: pitch }));

  // 12 solid bullnose treads + closed risers strictly between stringers
  const innerTreadW = widthM - strT * 2 - mm(4);
  for (let i = 0; i < stepsCount; i++) {
    const z0 = zStart + i * stepD;
    const yTop = (i + 1) * stepH;
    const treadH = mm(36);
    const riserH = stepH - treadH;
    parts.push(cadBox(innerTreadW, riserH, mm(22), offsetXM, i * stepH + riserH * 0.5, z0 + mm(16), pal.stairStringer));
    parts.push(cadBox(innerTreadW, treadH, stepD + mm(16), offsetXM, yTop - treadH * 0.5, z0 + stepD * 0.5, pal.stairTread));
  }

  // Interior balustrade mounted cleanly atop inner stringer `strX1`
  const railX = strX1;
  const railH = mm(860);
  parts.push(cadBox(mm(58), railH, mm(58), railX, mm(20) + railH * 0.5, zStart + mm(40), pal.wallTrim));
  parts.push(cadBox(mm(58), railH - mm(40), mm(58), railX, H + (railH - mm(80)) * 0.5, zStart + runM - mm(30), pal.wallTrim));
  for (let b = 2; b < stepsCount; b += 2) {
    const bz = zStart + b * stepD + stepD * 0.5;
    const by = (b + 1) * stepH;
    parts.push(cadBox(mm(24), railH - mm(44), mm(24), railX, by + (railH - mm(44)) * 0.5, bz, pal.stairStringer));
  }
  parts.push(
    cadBox(
      mm(48),
      mm(42),
      slopeLen,
      railX,
      H * 0.5 + railH,
      zStart + runM * 0.5,
      pal.doorPanel,
      { rx: pitch },
    ),
  );

  return mergeCadParts(parts);
}

/** 3.000 m × 3.000 m Crowned Roadway / Quay Module (`y ∈ [-0.220, +0.036]`, volume-disjoint curbs & bed). */
function buildStreetGeo(pal: C12SkinPalette): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const curbW = mm(180);
  const roadSpanZ = S - curbW * 2;

  // Sub-base causeway plinth (`y ∈ [-220mm, -48mm]`)
  parts.push(cadBox(S - mm(16), mm(172), S - mm(16), 0, -mm(134), 0, pal.plinthBase));
  // Asphalt roadway slab strictly between curbs (`y ∈ [-48mm, 0mm]`)
  parts.push(cadBox(S, mm(48), roadSpanZ, 0, -mm(24), 0, pal.streetSurface));
  // Raised granite curbs (`y ∈ [-48mm, +36mm]`)
  parts.push(cadBox(S, mm(84), curbW, 0, -mm(6), S * 0.5 - curbW * 0.5, pal.streetCurb));
  parts.push(cadBox(S, mm(84), curbW, 0, -mm(6), -S * 0.5 + curbW * 0.5, pal.streetCurb));
  // Center raised lane markings (`y ∈ [0mm, +10mm]`)
  parts.push(cadBox(mm(860), mm(10), mm(110), -mm(680), mm(5), 0, pal.streetMark));
  parts.push(cadBox(mm(860), mm(10), mm(110), mm(680), mm(5), 0, pal.streetMark));
  return mergeCadParts(parts);
}

/**
 * 3D CAD Roof Assembly (`flat`, `shed`, or `gable`) for Square (`Roof`) and Equilateral Triangle (`RoofTriangle`).
 * Base sits at `y >= +2 mm` so roof soffits never Z-fight with wall tops (`y <= 2.998 m`) or upper floor slabs.
 */
export function createRoofGeo(
  kind: 'Roof' | 'RoofTriangle',
  style: RoofStyle = 'flat',
  themeId: C12SkinThemeId = 'rambler',
): THREE.BufferGeometry {
  const pal = getPalette(themeId);
  const parts: THREE.BufferGeometry[] = [];

  if (kind === 'Roof') {
    if (style === 'flat') {
      // Fascia deck slab `y ∈ [2mm, 86mm]` + parapet walls strictly above in `y ∈ [86mm, 236mm]`
      parts.push(cadBox(S, mm(84), S, 0, mm(44), 0, pal.roofFascia));
      const pW = mm(120);
      const pH = mm(150);
      const pCy = mm(86) + pH * 0.5;
      parts.push(cadBox(S, pH, pW, 0, pCy, S * 0.5 - pW * 0.5, pal.roofFascia));
      parts.push(cadBox(S, pH, pW, 0, pCy, -S * 0.5 + pW * 0.5, pal.roofFascia));
      parts.push(cadBox(pW, pH, S - pW * 2, -S * 0.5 + pW * 0.5, pCy, 0, pal.roofFascia));
      parts.push(cadBox(pW, pH, S - pW * 2, S * 0.5 - pW * 0.5, pCy, 0, pal.roofFascia));
      // Recessed roof membrane pan strictly inside parapets (`y ∈ [86mm, 108mm]`)
      parts.push(cadBox(S - pW * 2, mm(22), S - pW * 2, 0, mm(97), 0, pal.roofPrimary));
      return mergeCadParts(parts);
    }

    if (style === 'shed') {
      const pitch = Math.atan2(ROOF_RIDGE_M, S);
      const slopeLen = Math.hypot(S, ROOF_RIDGE_M) + mm(120);
      const deckT = mm(88);
      const nY = Math.cos(pitch);
      const nZ = Math.sin(pitch);
      const baseCy = ROOF_RIDGE_M * 0.5 + mm(56);

      parts.push(cadBox(S + mm(80), deckT, slopeLen, 0, baseCy, 0, pal.roofPrimary, { rx: pitch }));

      // 7 standing-seam batten ribs translated cleanly along slope normal `(+nZ, +nY)`
      const ribH = mm(32);
      const offN = deckT * 0.5 + ribH * 0.5;
      const seams = 7;
      for (let i = 0; i < seams; i++) {
        const sx = -S * 0.44 + ((S * 0.88) * i) / (seams - 1);
        parts.push(
          cadBox(
            mm(30),
            ribH,
            slopeLen - mm(16),
            sx,
            baseCy + offN * nY,
            offN * nZ,
            pal.roofSeam,
            { rx: pitch },
          ),
        );
      }

      // Left & right triangular shed cheek walls strictly below deck (`y ∈ [2mm .. deck underside]`)
      for (const sx of [-1, 1]) {
        parts.push(
          cadExtrudePolygon(
            [
              [-S * 0.5 + mm(20), mm(2)],
              [S * 0.5 - mm(20), mm(2)],
              [-S * 0.5 + mm(20), ROOF_RIDGE_M + mm(10)],
            ],
            mm(72),
            pal.wallExterior,
            (g) => {
              g.rotateY(Math.PI * 0.5);
              g.translate(sx * (S * 0.5 - mm(54)) - mm(36), 0, 0);
            },
          ),
        );
      }
      return mergeCadParts(parts);
    }

    // Gable roof: twin pitched slopes meeting cleanly at a central ridge beam + gable tympanums
    const halfRun = S * 0.5;
    const pitch = Math.atan2(ROOF_RIDGE_M, halfRun);
    const deckT = mm(84);
    const nY = Math.cos(pitch);
    const nZ = Math.sin(pitch);
    // Shorten each slope slightly at ridge (`z = ±36mm`) so left & right slopes never interpenetrate at the apex!
    const zInner = mm(38);
    const zOuter = halfRun + mm(60);
    const runSpan = zOuter - zInner;
    const slopeLen = runSpan / Math.cos(pitch);
    const midRun = (zInner + zOuter) * 0.5;
    const midRise = ROOF_RIDGE_M * (1 - midRun / halfRun) + mm(56);

    parts.push(cadBox(S + mm(80), deckT, slopeLen, 0, midRise, midRun, pal.roofPrimary, { rx: pitch }));
    parts.push(cadBox(S + mm(80), deckT, slopeLen, 0, midRise, -midRun, pal.roofPrimary, { rx: -pitch }));
    // Central ridge cap bridging `[-zInner .. +zInner]`
    parts.push(cadBox(S + mm(96), mm(96), mm(136), 0, ROOF_RIDGE_M + mm(74), 0, pal.roofSeam));

    const ribH = mm(30);
    const offN = deckT * 0.5 + ribH * 0.5;
    const seams = 7;
    for (let i = 0; i < seams; i++) {
      const sx = -S * 0.44 + ((S * 0.88) * i) / (seams - 1);
      parts.push(
        cadBox(mm(28), ribH, slopeLen - mm(16), sx, midRise + offN * nY, midRun + offN * nZ, pal.roofSeam, { rx: pitch }),
      );
      parts.push(
        cadBox(mm(28), ribH, slopeLen - mm(16), sx, midRise + offN * nY, -midRun - offN * nZ, pal.roofSeam, { rx: -pitch }),
      );
    }

    // Left & right gable end triangular tympanums strictly below roof slopes + proud louver vent
    for (const sx of [-1, 1]) {
      const wallX = sx * (S * 0.5 - mm(56));
      parts.push(
        cadExtrudePolygon(
          [
            [-S * 0.5 + mm(24), mm(2)],
            [S * 0.5 - mm(24), mm(2)],
            [0, ROOF_RIDGE_M + mm(6)],
          ],
          mm(72),
          pal.wallExterior,
          (g) => {
            g.rotateY(Math.PI * 0.5);
            g.translate(wallX - mm(36), 0, 0);
          },
        ),
      );
      parts.push(cadBox(mm(24), mm(320), mm(260), wallX + sx * mm(48), ROOF_RIDGE_M * 0.44, 0, pal.roofFascia));
    }
    return mergeCadParts(parts);
  }

  // RoofTriangle (`flat`, `shed`, or `gable` 3-hip spire) — strictly disjoint vertical frustums
  if (style === 'flat') {
    parts.push(cadTriFrustum(mm(2), mm(76), 0, 0, pal.roofFascia));
    parts.push(cadTriRing(mm(76), mm(156), 0, mm(104), pal.roofFascia));
    parts.push(cadTriFrustum(mm(76), mm(104), mm(104), mm(104), pal.roofPrimary));
    return mergeCadParts(parts);
  }

  if (style === 'shed') {
    // Disjoint stepped architectural triangular pitch wedge
    parts.push(cadTriFrustum(mm(2), mm(86), -mm(16), 0, pal.roofFascia));
    parts.push(cadTriFrustum(mm(86), ROOF_RIDGE_M * 0.62, mm(340), mm(6), pal.roofPrimary));
    parts.push(cadTriFrustum(ROOF_RIDGE_M * 0.62, ROOF_RIDGE_M * 0.72, mm(390), mm(340), pal.roofSeam));
    return mergeCadParts(parts);
  }

  // `gable` on RoofTriangle: crisp 3-hip pyramidal spire (`[2..88]`, `[88..ROOF_RIDGE_M]`, `[ROOF_RIDGE_M..+180]`)
  parts.push(cadTriFrustum(mm(2), mm(88), -mm(18), 0, pal.roofFascia));
  parts.push(cadTriFrustum(mm(88), ROOF_RIDGE_M, mm(830), -mm(10), pal.roofPrimary));
  parts.push(cadCylinder(mm(44), mm(112), mm(180), 6, 0, ROOF_RIDGE_M + mm(90), 0, pal.roofSeam));
  return mergeCadParts(parts);
}

/**
 * Invisible 2.90m × 0.44m × 0.62m oriented edge-catcher box so direct cursor aiming on
 * C12 edge lips feels immediate from both steep top-down and low grazing camera angles.
 */
export function createEdgeSocketColliderGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(S - 0.1, 0.44, 0.62);
  g.translate(0, 0.14, 0);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export function createC12GeometryLibrary(
  defaultOpening: WallOpeningSpec = DEFAULT_WALL_OPENING,
  themeId: C12SkinThemeId = 'rambler',
): Record<PieceKind, THREE.BufferGeometry> {
  const pal = getPalette(themeId);
  return {
    FoundationSquare: buildFoundationSquareGeo(pal),
    FoundationTriangle: buildFoundationTriangleGeo(pal),
    Street: buildStreetGeo(pal),
    Wall: buildSolidWallGeo(pal),
    Doorway: createParametricCutoutWallGeo(defaultOpening, themeId),
    DoorLeaf: createPlacedPanelLeafGeo(defaultOpening, themeId),
    Floor: buildSquareFloorGeo(pal),
    FloorTriangle: buildTriangleFloorGeo(pal),
    Roof: createRoofGeo('Roof', 'flat', themeId),
    RoofTriangle: createRoofGeo('RoofTriangle', 'flat', themeId),
    Stairs: buildStairsGeo(pal),
  };
}

export function createC12MaterialLibrary(
  themeId: C12SkinThemeId = 'rambler',
): Record<PieceKind, THREE.MeshStandardMaterial> {
  const pal = getPalette(themeId);
  const out = {} as Record<PieceKind, THREE.MeshStandardMaterial>;
  for (const kind of PIECE_KINDS) {
    const isMetalHeavy = kind === 'Roof' || kind === 'RoofTriangle' || pal.id === 'industrial';
    const isPolished = kind === 'DoorLeaf' || pal.id === 'diner';
    out[kind] = createRgb555CadMaterial({
      roughness: Math.min(0.95, Math.max(0.32, pal.roughness + (isPolished ? -0.14 : isMetalHeavy ? -0.08 : 0.04))),
      metalness: Math.min(0.65, Math.max(0.02, pal.metalness + (isMetalHeavy ? 0.14 : 0))),
      inkStrength: kind === 'Street' ? 0.2 : 0.3,
    });
  }
  return out;
}

export const PIECE_LABELS: Record<PieceKind, string> = {
  FoundationSquare: 'Square Pad',
  FoundationTriangle: 'Tri Pad',
  Street: 'Street',
  Wall: 'Wall',
  Doorway: 'Cutout Wall',
  DoorLeaf: 'Panel Leaf',
  Floor: 'Square Floor',
  FloorTriangle: 'Tri Floor',
  Roof: 'Square Roof',
  RoofTriangle: 'Tri Roof',
  Stairs: 'Stairs',
};
