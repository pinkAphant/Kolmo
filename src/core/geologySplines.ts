import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { childSeed, mulberry32, roadFromPoints, type Road, type V3 } from "@khr3/roads";
import { FlatSpatialGrid } from "./spatialGrid";
import { fbmC2, getSeedBank } from "./topologies/noise";

interface CoastMacroParams {
  baseR: number;
  amp2: number;
  c2: number;
  s2: number;
  amp3: number;
  c3: number;
  s3: number;
  amp4: number;
  c4: number;
  s4: number;
  coveDirX: number;
  coveDirZ: number;
  coveDepth: number;
  offX: number;
  offZ: number;
}

const _coastParamsCache = new Map<number, CoastMacroParams>();

function getCoastMacroParams(sCont: number): CoastMacroParams {
  const hit = _coastParamsCache.get(sCont);
  if (hit) return hit;
  if (_coastParamsCache.size > 64) _coastParamsCache.clear();

  const rng = mulberry32((sCont ^ 0x6c8e9cf5) >>> 0);
  const baseR = 2145.0 + rng() * 145.0;
  const amp2 = 125.0 + rng() * 140.0;
  const phi2 = rng() * Math.PI * 2;
  const amp3 = 95.0 + rng() * 130.0;
  const phi3 = rng() * Math.PI * 2;
  const amp4 = 45.0 + rng() * 85.0;
  const phi4 = rng() * Math.PI * 2;
  const coveAngle = rng() * Math.PI * 2;
  const coveDepth = 250.0 + rng() * 110.0;

  const params: CoastMacroParams = {
    baseR,
    amp2,
    c2: Math.cos(phi2),
    s2: Math.sin(phi2),
    amp3,
    c3: Math.cos(phi3),
    s3: Math.sin(phi3),
    amp4,
    c4: Math.cos(phi4),
    s4: Math.sin(phi4),
    coveDirX: Math.cos(coveAngle),
    coveDirZ: Math.sin(coveAngle),
    coveDepth,
    offX: (rng() - 0.5) * 36.0,
    offZ: (rng() - 0.5) * 36.0,
  };
  _coastParamsCache.set(sCont, params);
  return params;
}

/**
 * Exact signed distance inland (metres) from the 4.5 km Island's procedural coastline (`> 0` on land, `<= 0` offshore).
 * Evaluates trig-free seeded Chebyshev peninsula/bay harmonics, multi-octave fBm coastline relief, and harbor cove indentation.
 * Shared between `evaluateIslandGeologyFast`, `generateIslandRingNodes2D`, and `getIslandAlpineRiver`.
 */
export function evaluateIslandCoastDistInland(sCont: number, x: number, z: number): number {
  const p = getCoastMacroParams(sCont);
  const r2 = x * x + z * z;
  const r = Math.sqrt(r2);
  const invR = r > 1e-6 ? 1 / r : 0;
  const ux = r > 1e-6 ? x * invR : 1;
  const uz = r > 1e-6 ? z * invR : 0;

  const cos2 = ux * ux - uz * uz;
  const sin2 = 2.0 * ux * uz;
  const cos3 = ux * cos2 - uz * sin2;
  const sin3 = uz * cos2 + ux * sin2;
  const cos4 = cos2 * cos2 - sin2 * sin2;
  const sin4 = 2.0 * cos2 * sin2;

  const harmonicLobes =
    p.amp2 * (cos2 * p.c2 + sin2 * p.s2) +
    p.amp3 * (cos3 * p.c3 + sin3 * p.s3) +
    p.amp4 * (cos4 * p.c4 + sin4 * p.s4);

  const coastMacro =
    fbmC2(sCont, x * 0.00064 + p.offX, z * 0.00064 + p.offZ, 4, 0.52) * 235.0;
  const coastBays =
    fbmC2(sCont + 97, ux * 2.15 - p.offZ * 0.08, uz * 2.15 + p.offX * 0.08, 3, 0.5) * 135.0;

  const coveCos = ux * p.coveDirX + uz * p.coveDirZ;
  let coveIndent = 0;
  if (coveCos > 0.8) {
    const angleDiff2 = 2.0 * (1.0 - coveCos);
    coveIndent = Math.exp(-angleDiff2 / 0.048) * p.coveDepth;
  }

  let coastR = p.baseR + harmonicLobes + coastMacro + coastBays - coveIndent;
  if (coastR < 1480.0) {
    coastR = 1480.0 - 110.0 * Math.tanh((1480.0 - coastR) / 110.0);
  } else if (coastR > 2460.0) {
    coastR = 2460.0 + 110.0 * Math.tanh((coastR - 2460.0) / 110.0);
  }
  return coastR - r;
}

/** Bisects exact shoreline radius `r` (`distInland === 0`) along direction `(dirX, dirZ)`. */
export function evaluateIslandShoreRadius(sCont: number, dirX: number, dirZ: number): number {
  const len = Math.hypot(dirX, dirZ) || 1;
  const ux = dirX / len;
  const uz = dirZ / len;
  let lo = 1220.0;
  let hi = 2660.0;
  for (let i = 0; i < 12; i++) {
    const mid = 0.5 * (lo + hi);
    if (evaluateIslandCoastDistInland(sCont, ux * mid, uz * mid) > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

export interface OrientedBasinSpec {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  rotCos: number;
  rotSin: number;
}

export interface IslandMacroLayout {
  readonly seedInt: number;
  readonly macroAngle: number;
  readonly mirrorSign: 1 | -1;
  readonly alpineDirX: number;
  readonly alpineDirZ: number;
  readonly hornPos: readonly [number, number, number];
  readonly secondaryPeakPos: readonly [number, number, number];
  readonly lake: OrientedBasinSpec;
  readonly desert: OrientedBasinSpec;
  readonly oasis: OrientedBasinSpec;
  readonly riverValleyDirX: number;
  readonly riverValleyDirZ: number;
  readonly coastalTownAngle: number;
  readonly coastalTownAnchor: readonly [number, number];
  readonly desertTownAnchor: readonly [number, number];
  readonly meadowSuburbAnchor: readonly [number, number];
  readonly lakeOverlookEnd: readonly [number, number];
  readonly lakeSpurDivTarget: readonly [number, number];
  readonly oasisOverlookEnd: readonly [number, number];
  readonly oasisSpurDivTarget: readonly [number, number];
  readonly boatSpawn: { readonly pos: [number, number, number]; readonly rotY: number };
  readonly ringWavePhase: number;
}

function rawMacroAzimuth(seedInt: number): number {
  return mulberry32(childSeed(seedInt, "island-macro-azimuth-v1"))() * Math.PI * 2;
}

function rawMacroParity(seedInt: number): number {
  return childSeed(seedInt, "island-macro-parity-v1") & 1;
}

const _REF_AZIMUTH_42 = rawMacroAzimuth(42);
const _REF_PARITY_42 = rawMacroParity(42);
const _macroLayoutCache = new Map<number, IslandMacroLayout>();

/**
 * Resolves the seed-deterministic macro geography of the 4.5 km Island:
 * - Uniform `[0, 2π)` tectonic cordillera rotation + chirality reflection
 * - Orographic windward Perched Glacial Cirque Lake + valley river corridor
 * - Leeward rain-shadow Desert Erg + Artesian Oasis lagoon
 * - Seeded coastal town anchors, overlook spur targets, and harbor cove boat berth.
 */
export function getIslandMacroLayout(seedInt: number): IslandMacroLayout {
  const hit = _macroLayoutCache.get(seedInt);
  if (hit) return hit;
  if (_macroLayoutCache.size > 64) _macroLayoutCache.clear();

  const bank = getSeedBank(seedInt);
  const coastParams = getCoastMacroParams(bank.sCont);
  const twoPi = Math.PI * 2;
  const macroAngle = (((rawMacroAzimuth(seedInt) - _REF_AZIMUTH_42) % twoPi) + twoPi) % twoPi;
  const mirrorSign: 1 | -1 = rawMacroParity(seedInt) === _REF_PARITY_42 ? 1 : -1;
  const cosA = Math.cos(macroAngle);
  const sinA = Math.sin(macroAngle);

  const toWorld = (lx: number, lz: number): [number, number] => {
    const mx = lx * mirrorSign;
    return [mx * cosA - lz * sinA, mx * sinA + lz * cosA];
  };

  const rng = mulberry32(childSeed(seedInt, "island-macro-sectors-v1"));
  const mtnShiftX = (rng() - 0.5) * 170.0;
  const mtnShiftZ = (rng() - 0.5) * 140.0;
  const peakScale = 0.9 + rng() * 0.24;

  const [hornWx, hornWz] = toWorld(-335 + mtnShiftX * 0.55, -695 + mtnShiftZ * 0.55);
  const hornWy = Math.round(472 * peakScale);
  const [secWx, secWz] = toWorld(295 + mtnShiftX * 0.55, -775 + mtnShiftZ * 0.55);
  const secWy = Math.round(382 * peakScale);
  const [alpDirX, alpDirZ] = toWorld(0, -1);

  // 1. Windward Glacial Cirque Lake sector (flanking alpine massif)
  const localLakeAngle = 2.74 + (rng() - 0.5) * 0.48;
  const [lakeDirX, lakeDirZ] = toWorld(Math.cos(localLakeAngle), Math.sin(localLakeAngle));
  const lakeWorldAngle = Math.atan2(lakeDirZ, lakeDirX);
  const lakeShoreR = evaluateIslandShoreRadius(bank.sCont, lakeDirX, lakeDirZ);
  const lakeRx = 390.0 + rng() * 88.0;
  const lakeRz = 325.0 + rng() * 76.0;
  const lakeMaxAxis = Math.max(lakeRx, lakeRz);
  const lakeDist = Math.min(
    lakeShoreR - (lakeMaxAxis + 420.0),
    Math.max(730.0, lakeShoreR * (0.44 + rng() * 0.07)),
  );
  const lakeRot = lakeWorldAngle + (rng() - 0.5) * 0.5;
  const lake: OrientedBasinSpec = {
    cx: Math.round(lakeDirX * lakeDist),
    cz: Math.round(lakeDirZ * lakeDist),
    rx: Math.round(lakeRx),
    rz: Math.round(lakeRz),
    rotCos: Math.cos(lakeRot),
    rotSin: Math.sin(lakeRot),
  };

  // River drains seaward from lake with slight valley deflection, while lake overlook spur sits on opposite moraine shoulder
  const riverAngle = lakeWorldAngle + (0.18 + rng() * 0.14) * mirrorSign;
  const riverValleyDirX = Math.cos(riverAngle);
  const riverValleyDirZ = Math.sin(riverAngle);

  const lakeOverlookLocalAngle = -0.52 * mirrorSign;
  const loCos = Math.cos(lakeOverlookLocalAngle);
  const loSin = Math.sin(lakeOverlookLocalAngle);
  // Point at 1.43x elliptical radius on the seaward-lateral moraine crest (away from river outlet)
  const lakeRadialX = lakeDirX * loCos - lakeDirZ * loSin;
  const lakeRadialZ = lakeDirX * loSin + lakeDirZ * loCos;
  const lakeOverlookDist = lakeMaxAxis * 1.42;
  const lakeOverlookEnd: [number, number] = [
    Math.round(lake.cx + lakeRadialX * lakeOverlookDist),
    Math.round(lake.cz + lakeRadialZ * lakeOverlookDist),
  ];
  const lakeSpurDivTarget: [number, number] = [
    Math.round(lake.cx + lakeRadialX * (lakeOverlookDist + 230.0)),
    Math.round(lake.cz + lakeRadialZ * (lakeOverlookDist + 230.0)),
  ];

  // 2. Leeward Rain-Shadow Desert Erg & Artesian Oasis sector
  const localDesertAngle = 0.56 + (rng() - 0.5) * 0.52;
  const [desDirX, desDirZ] = toWorld(Math.cos(localDesertAngle), Math.sin(localDesertAngle));
  const desWorldAngle = Math.atan2(desDirZ, desDirX);
  const desShoreR = evaluateIslandShoreRadius(bank.sCont, desDirX, desDirZ);
  const desDist = desShoreR * (0.51 + rng() * 0.08);
  const desRot = desWorldAngle + (rng() - 0.5) * 0.45;
  const desert: OrientedBasinSpec = {
    cx: Math.round(desDirX * desDist),
    cz: Math.round(desDirZ * desDist),
    rx: Math.round(1280.0 + rng() * 300.0),
    rz: Math.round(1140.0 + rng() * 260.0),
    rotCos: Math.cos(desRot),
    rotSin: Math.sin(desRot),
  };

  const oasisWorldAngle = desWorldAngle + (rng() - 0.5) * 0.22;
  const oasDirX = Math.cos(oasisWorldAngle);
  const oasDirZ = Math.sin(oasisWorldAngle);
  const oasShoreR = evaluateIslandShoreRadius(bank.sCont, oasDirX, oasDirZ);
  const oasRx = 152.0 + rng() * 32.0;
  const oasRz = 135.0 + rng() * 26.0;
  const oasMaxAxis = Math.max(oasRx, oasRz);
  const oasDist = Math.min(
    oasShoreR - 590.0,
    Math.max(660.0, oasShoreR * (0.47 + rng() * 0.07)),
  );
  const oasRot = oasisWorldAngle + (rng() - 0.5) * 0.6;
  const oasis: OrientedBasinSpec = {
    cx: Math.round(oasDirX * oasDist),
    cz: Math.round(oasDirZ * oasDist),
    rx: Math.round(oasRx),
    rz: Math.round(oasRz),
    rotCos: Math.cos(oasRot),
    rotSin: Math.sin(oasRot),
  };

  const oasOverlookRot = 0.28 * mirrorSign;
  const ooDirX = oasDirX * Math.cos(oasOverlookRot) - oasDirZ * Math.sin(oasOverlookRot);
  const ooDirZ = oasDirX * Math.sin(oasOverlookRot) + oasDirZ * Math.cos(oasOverlookRot);
  const oasOverlookDist = oasMaxAxis * 1.82;
  const oasisOverlookEnd: [number, number] = [
    Math.round(oasis.cx + ooDirX * oasOverlookDist),
    Math.round(oasis.cz + ooDirZ * oasOverlookDist),
  ];
  const oasisSpurDivTarget: [number, number] = [
    Math.round(oasis.cx + ooDirX * (oasOverlookDist + 240.0)),
    Math.round(oasis.cz + ooDirZ * (oasOverlookDist + 240.0)),
  ];

  // 3. Coastal Town, Desert Oasis Town, & Sunlit Meadow Suburb anchors along Ring Road
  const [ctDirX, ctDirZ] = toWorld(Math.cos(-0.22), Math.sin(-0.22));
  const coastalTownAngle = Math.atan2(ctDirZ, ctDirX);
  const ctShoreR = evaluateIslandShoreRadius(bank.sCont, ctDirX, ctDirZ);
  const coastalTownAnchor: [number, number] = [
    Math.round(ctDirX * (ctShoreR * 0.69)),
    Math.round(ctDirZ * (ctShoreR * 0.69)),
  ];

  const dtAngle = oasisWorldAngle - 0.22 * mirrorSign;
  const dtDirX = Math.cos(dtAngle);
  const dtDirZ = Math.sin(dtAngle);
  const dtShoreR = evaluateIslandShoreRadius(bank.sCont, dtDirX, dtDirZ);
  const desertTownAnchor: [number, number] = [
    Math.round(dtDirX * (dtShoreR * 0.71)),
    Math.round(dtDirZ * (dtShoreR * 0.71)),
  ];

  const [msDirX, msDirZ] = toWorld(Math.cos(1.52), Math.sin(1.52));
  const msShoreR = evaluateIslandShoreRadius(bank.sCont, msDirX, msDirZ);
  const meadowSuburbAnchor: [number, number] = [
    Math.round(msDirX * (msShoreR * 0.69)),
    Math.round(msDirZ * (msShoreR * 0.69)),
  ];

  // 4. Harbor Cove Boat Berth (55m offshore inside the seed's deep harbor cove)
  const coveShoreR = evaluateIslandShoreRadius(
    bank.sCont,
    coastParams.coveDirX,
    coastParams.coveDirZ,
  );
  const boatR = coveShoreR + 55.0;
  const boatSpawn = {
    pos: [
      Math.round(coastParams.coveDirX * boatR),
      0.55,
      Math.round(coastParams.coveDirZ * boatR),
    ] as [number, number, number],
    rotY: Number(Math.atan2(-coastParams.coveDirX, -coastParams.coveDirZ).toFixed(3)),
  };

  const layout: IslandMacroLayout = {
    seedInt,
    macroAngle,
    mirrorSign,
    alpineDirX: alpDirX,
    alpineDirZ: alpDirZ,
    hornPos: [Math.round(hornWx), hornWy, Math.round(hornWz)],
    secondaryPeakPos: [Math.round(secWx), secWy, Math.round(secWz)],
    lake,
    desert,
    oasis,
    riverValleyDirX,
    riverValleyDirZ,
    coastalTownAngle,
    coastalTownAnchor,
    desertTownAnchor,
    meadowSuburbAnchor,
    lakeOverlookEnd,
    lakeSpurDivTarget,
    oasisOverlookEnd,
    oasisSpurDivTarget,
    boatSpawn,
    ringWavePhase: rng() * Math.PI * 2,
  };
  _macroLayoutCache.set(seedInt, layout);
  return layout;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/* ── 1. Tectonic 3D Ridge-Backbone Arête Splines (Rust-Style Alpine Massif) ── */

interface AreteSegment {
  ax: number;
  az: number;
  ay: number;
  dx: number;
  dz: number;
  dy: number;
  invLen2: number;
  nx: number;
  nz: number;
  widthWindward: number;
  widthLeeward: number;
  sharpness: number;
}

export interface CirqueBasinSpec {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  rotCos: number;
  rotSin: number;
  depthM: number;
  floorMinY: number;
}

export interface IslandTectonicMassif {
  readonly segments: ReadonlyArray<AreteSegment>;
  readonly cirques: ReadonlyArray<CirqueBasinSpec>;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

function appendSplineArete(
  out: AreteSegment[],
  controlPts: readonly V3[],
  widthWindward: number,
  widthLeeward: number,
  sharpness: number,
  sampleStep = 85,
): void {
  const spline = roadFromPoints(controlPts, 4.0, sampleStep);
  const count = Math.max(2, Math.ceil(spline.length / sampleStep));
  let prev = spline.at(0).pos;
  for (let i = 1; i <= count; i++) {
    const s = Math.min(spline.length, (i / count) * spline.length);
    const cur = spline.at(s).pos;
    const dx = cur[0] - prev[0];
    const dz = cur[2] - prev[2];
    const dy = cur[1] - prev[1];
    const len2 = dx * dx + dz * dz;
    if (len2 > 1.0) {
      const invLen = 1 / Math.sqrt(len2);
      // Right-hand lateral normal (+Z tangent -> -X/+X)
      const nx = -dz * invLen;
      const nz = dx * invLen;
      // Taper ridge width slightly toward terminal foothills for natural spur noses
      const uMid = (i - 0.5) / count;
      const tipTaper = 0.72 + 0.28 * Math.sin(Math.PI * Math.min(1, Math.max(0.08, uMid)));
      out.push({
        ax: prev[0],
        az: prev[2],
        ay: prev[1],
        dx,
        dz,
        dy,
        invLen2: 1 / len2,
        nx,
        nz,
        widthWindward: widthWindward * tipTaper,
        widthLeeward: widthLeeward * tipTaper,
        sharpness,
      });
    }
    prev = cur;
  }
}

const _massifCache = new Map<number, IslandTectonicMassif>();

/**
 * Builds a seed-deterministic branched 3D Tectonic Ridge-Backbone Arête network
 * rotated, mirrored, and scaled into each seed's unique `IslandMacroLayout` alpine sector.
 */
export function getIslandTectonicMassif(seedInt: number): IslandTectonicMassif {
  const hit = _massifCache.get(seedInt);
  if (hit) return hit;
  if (_massifCache.size > 32) _massifCache.clear();

  const layout = getIslandMacroLayout(seedInt);
  const cosA = Math.cos(layout.macroAngle);
  const sinA = Math.sin(layout.macroAngle);
  const mir = layout.mirrorSign;

  const rng = mulberry32(childSeed(seedInt, "tectonic-arete-v3"));
  const spanScale = 0.9 + rng() * 0.2;
  const shiftX = (rng() - 0.5) * 140.0;
  const shiftZ = (rng() - 0.5) * 120.0;
  const peakScale = layout.hornPos[1] / 472.0;

  const jx = () => (rng() - 0.5) * 115;
  const jz = () => (rng() - 0.5) * 95;
  const jy = () => (rng() - 0.5) * 34;

  const pt = (lx: number, ly: number, lz: number): V3 => {
    const sx = (lx * spanScale + shiftX) * mir;
    const sz = lz * spanScale + shiftZ;
    return [
      sx * cosA - sz * sinA,
      Math.max(18, ly * peakScale),
      sx * sinA + sz * cosA,
    ];
  };

  const segments: AreteSegment[] = [];

  // 1. Primary Folded Alpine Cordillera Spine (with central Matterhorn horn & glacial saddle col)
  const hornLocal: [number, number, number] = [-335 + jx() * 0.35, 472 + jy(), -695 + jz() * 0.35];
  const eastLocal: [number, number, number] = [295 + jx() * 0.5, 382 + jy(), -775 + jz() * 0.5];
  const westLocal: [number, number, number] = [-965 + jx() * 0.45, 318 + jy() * 0.7, -420 + jz() * 0.45];

  const hornW = pt(hornLocal[0], hornLocal[1], hornLocal[2]);
  const eastW = pt(eastLocal[0], eastLocal[1], eastLocal[2]);
  const westW = pt(westLocal[0], westLocal[1], westLocal[2]);

  appendSplineArete(
    segments,
    [
      pt(-1410 + jx(), 62, -165 + jz()),
      westW,
      pt(-645 + jx() * 0.4, 348 + jy() * 0.5, -595 + jz() * 0.4),
      hornW,
      pt(-18 + jx() * 0.4, 286 + jy() * 0.5, -755 + jz() * 0.4),
      eastW,
      pt(845 + jx(), 158, -585 + jz()),
      pt(1210 + jx(), 48, -360 + jz()),
    ],
    760,
    540,
    1.55,
    80,
  );

  // 2. Sea-Cliff Knife Spur branching off Main Horn toward alpine ocean headlands
  appendSplineArete(
    segments,
    [
      [hornW[0], hornW[1] * 0.96, hornW[2]],
      pt(-515 + jx() * 0.5, 335, -1045 + jz() * 0.5),
      pt(-740 + jx() * 0.6, 198, -1370 + jz() * 0.6),
      pt(-920 + jx() * 0.6, 58, -1640 + jz() * 0.6),
    ],
    460,
    380,
    1.72,
    80,
  );

  // 3. Cirque Headwall Spur framing the Perched Glacial Lake valley flank
  appendSplineArete(
    segments,
    [
      [westW[0], westW[1] * 0.95, westW[2]],
      pt(-1185 + jx() * 0.4, 246, -95 + jz() * 0.4),
      pt(-1320 + jx() * 0.5, 148, 220 + jz() * 0.5),
    ],
    430,
    340,
    1.65,
    80,
  );

  // 4. Central Interior Buttress Arête descending between the Lake Valley and Rain-Shadow Desert Basin
  appendSplineArete(
    segments,
    [
      [hornW[0], hornW[1] * 0.92, hornW[2]],
      pt(-215 + jx() * 0.4, 294, -340 + jz() * 0.4),
      pt(-120 + jx() * 0.45, 168, -25 + jz() * 0.45),
      pt(-45 + jx() * 0.5, 68, 265 + jz() * 0.5),
    ],
    480,
    390,
    1.62,
    80,
  );

  // 5. Secondary Peak Crag Spur
  appendSplineArete(
    segments,
    [
      [eastW[0], eastW[1] * 0.94, eastW[2]],
      pt(485 + jx() * 0.5, 252, -1110 + jz() * 0.5),
      pt(680 + jx() * 0.6, 112, -1410 + jz() * 0.6),
    ],
    410,
    350,
    1.68,
    80,
  );

  const cirque1Center = pt(-145, 168, -1020);
  const cirque2Center = pt(-610, 112, -230);
  const c1Rot = layout.macroAngle + 0.32 * mir;
  const c2Rot = layout.macroAngle - 0.45 * mir;

  const cirques: CirqueBasinSpec[] = [
    {
      cx: cirque1Center[0],
      cz: cirque1Center[2],
      rx: 340,
      rz: 275,
      rotCos: Math.cos(c1Rot),
      rotSin: Math.sin(c1Rot),
      depthM: 92,
      floorMinY: 168,
    },
    {
      cx: cirque2Center[0],
      cz: cirque2Center[2],
      rx: 390,
      rz: 310,
      rotCos: Math.cos(c2Rot),
      rotSin: Math.sin(c2Rot),
      depthM: 84,
      floorMinY: 112,
    },
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of segments) {
    const pad = Math.max(s.widthWindward, s.widthLeeward) + 60;
    minX = Math.min(minX, s.ax - pad, s.ax + s.dx - pad);
    maxX = Math.max(maxX, s.ax + pad, s.ax + s.dx + pad);
    minZ = Math.min(minZ, s.az - pad, s.az + s.dz - pad);
    maxZ = Math.max(maxZ, s.az + pad, s.az + s.dz + pad);
  }

  const massif: IslandTectonicMassif = {
    segments,
    cirques,
    minX,
    maxX,
    minZ,
    maxZ,
  };
  _massifCache.set(seedInt, massif);
  return massif;
}

/**
 * Evaluates spline-guided tectonic mountain relief at `(x, z)` using smooth-max ridge union,
 * asymmetric windward/leeward cliff cross-sections, eroded multifractal crags, and glacial cirque carving.
 */
export function evaluateTectonicMassifRelief(
  massif: IslandTectonicMassif,
  x: number,
  z: number,
  erodedNoise01: number,
  strataDetailNoise: number,
): number {
  if (x < massif.minX || x > massif.maxX || z < massif.minZ || z > massif.maxZ) {
    return 0;
  }

  let bestH = 0;
  let secondH = 0;

  const segs = massif.segments;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    const px = x - s.ax;
    const pz = z - s.az;
    let t = (px * s.dx + pz * s.dz) * s.invLen2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;

    const qx = px - s.dx * t;
    const qz = pz - s.dz * t;
    const d2 = qx * qx + qz * qz;
    const maxW = s.widthWindward > s.widthLeeward ? s.widthWindward : s.widthLeeward;
    if (d2 >= maxW * maxW) continue;

    const d = Math.sqrt(d2);
    // Asymmetric windward vs leeward slope width (sharper steep headwall on leeward side!)
    const sideSign = qx * s.nx + qz * s.nz;
    const sideBlend = sideSign / (d + 28.0); // smooth [-1, 1] across the ridge crest!
    const effWidth =
      0.5 * (s.widthWindward + s.widthLeeward) +
      0.5 * (s.widthWindward - s.widthLeeward) * sideBlend;
    if (d >= effWidth) continue;

    const u = d / effWidth;
    // Crisp knife-edge arête crest (`1 - u^1.18`) with concave talus apron (`(1 - u)^2`)
    const oneMinusU = 1.0 - u;
    const areteProfile = oneMinusU * oneMinusU * (1.0 + 0.82 * u * (1.0 - Math.sqrt(u + 0.01)));
    const crestY = s.ay + s.dy * t;

    // Modulate flank ribs with directional eroded multifractal without turning crest into cones
    const ribMod = 0.72 + 0.44 * erodedNoise01 + 0.08 * strataDetailNoise * u;
    const segH = crestY * areteProfile * ribMod;

    if (segH > bestH) {
      secondH = bestH;
      bestH = segH;
    } else if (segH > secondH) {
      secondH = segH;
    }
  }

  if (bestH <= 0.01) return 0;

  // Polynomial smooth-max ridge union so spur junctions form clean pyramidal horns instead of creases
  let h = bestH;
  if (secondH > 0.01) {
    const k = 38.0;
    const diff = bestH - secondH;
    if (diff < k) {
      const u = 0.5 + (0.5 * diff) / k;
      h = secondH * (1 - u) + bestH * u + k * u * (1 - u) * 0.42;
    }
  }

  // Subtle sedimentary / metamorphic rock terrace benches on mid-altitude flanks
  if (h > 95.0) {
    const strataPhase = h * 0.042 + erodedNoise01 * 1.35;
    const frac = strataPhase - Math.floor(strataPhase);
    const stepLedge = (smoothstep(0.18, 0.74, frac) - frac) * 7.5;
    h += stepLedge * smoothstep(95, 220, h);
  }

  // Carve concave U-shaped glacial cirques tucked between the spurs
  for (let i = 0; i < massif.cirques.length; i++) {
    const c = massif.cirques[i]!;
    const dx = x - c.cx;
    const dz = z - c.cz;
    const lx = (dx * c.rotCos + dz * c.rotSin) / c.rx;
    const lz = (-dx * c.rotSin + dz * c.rotCos) / c.rz;
    const r2 = lx * lx + lz * lz;
    if (r2 < 1.0) {
      const bowl = (1.0 - r2) * (1.0 - r2);
      const carved = h - c.depthM * bowl;
      const floorClamp = Math.min(h, Math.max(c.floorMinY, carved));
      h = floorClamp;
    }
  }

  return Math.max(0, h);
}

/* ── 2. Monotonic Downhill Lake-to-Sea Alpine River Spline ────────────────── */

export interface RiverSampleNode {
  x: number;
  y: number; // Water surface elevation (monotonically non-increasing from 75.8m -> 0.0m)
  z: number;
  tx: number;
  tz: number;
  halfWidth: number;
  depth: number;
  grade: number;
}

export interface RiverCarveHit {
  inInfluence: boolean;
  bedY: number;
  waterY: number;
  bankBlend: number;
  channelMask: number;
}

export interface IslandRiverSpline {
  readonly road: Road;
  readonly samples: ReadonlyArray<RiverSampleNode>;
  evaluateCarve: (x: number, z: number, wildH: number, out?: RiverCarveHit) => RiverCarveHit;
}

const _riverHitScratch: RiverCarveHit = {
  inInfluence: false,
  bedY: 0,
  waterY: 0,
  bankBlend: 0,
  channelMask: 0,
};

const _riverCache = new Map<number, IslandRiverSpline>();

/**
 * Builds a deterministic `@khr3/roads` spline river draining the `+76.0 m` Perched Glacial Cirque Lake
 * (`layout.lake`) monotonically downhill through a carved valley gorge into the ocean (`0.0 m` at `sShore`).
 */
export function getIslandAlpineRiver(seedInt: number, lakeLevelY = 76.0): IslandRiverSpline {
  const cached = _riverCache.get(seedInt);
  if (cached) return cached;
  if (_riverCache.size > 32) _riverCache.clear();

  const bank = getSeedBank(seedInt);
  const layout = getIslandMacroLayout(seedInt);
  const rng = mulberry32(childSeed(seedInt, "alpine-river-v2"));
  const meander = (amp: number) => (rng() - 0.5) * amp;

  const vx = layout.riverValleyDirX;
  const vz = layout.riverValleyDirZ;
  const px = -vz;
  const pz = vx;

  // Compute lake radius along the river outlet direction `(vx, vz)`
  const lk = layout.lake;
  const lProjU = (vx * lk.rotCos + vz * lk.rotSin) / lk.rx;
  const lProjV = (-vx * lk.rotSin + vz * lk.rotCos) / lk.rz;
  const lakeRadialSpan = 1.0 / Math.max(1e-4, Math.hypot(lProjU, lProjV));

  // 1. Horizontal 2D river meander corridor from inside seaward lake bay out past max possible coastR (2,700 m)
  const startInsideBay = lakeRadialSpan * 0.72;
  const moraineLip = lakeRadialSpan * 1.06;
  const maxReach = 2250.0;
  const stationCount = 9;
  const corridorPts: V3[] = [
    [lk.cx + vx * startInsideBay, 0, lk.cz + vz * startInsideBay],
    [
      lk.cx + vx * moraineLip + px * meander(34),
      0,
      lk.cz + vz * moraineLip + pz * meander(34),
    ],
  ];
  for (let k = 1; k <= stationCount; k++) {
    const t = k / stationCount;
    const distFromLake = moraineLip + t * (maxReach - moraineLip);
    const latAmp = k < stationCount ? 68.0 * Math.sin(Math.PI * Math.min(1, t * 1.08)) : 0;
    const lat = (k % 2 === 0 ? 1 : -1) * (0.35 + rng() * 0.65) * latAmp + meander(22);
    corridorPts.push([
      lk.cx + vx * distFromLake + px * lat,
      0,
      lk.cz + vz * distFromLake + pz * lat,
    ]);
  }

  const corridor = roadFromPoints(corridorPts, 7.5, 6.0);

  // 2. Locate exact shoreline crossing `sShore` where `distInland(x, z) === 0` for this seed
  let sShore = corridor.length - 12.0;
  let prevS = 0;
  for (let s = 4.0; s <= corridor.length; s += 4.0) {
    const p = corridor.at(s).pos;
    const d = evaluateIslandCoastDistInland(bank.sCont, p[0], p[2]);
    if (d <= 0) {
      let lo = prevS;
      let hi = s;
      for (let it = 0; it < 8; it++) {
        const mid = 0.5 * (lo + hi);
        const mp = corridor.at(mid).pos;
        if (evaluateIslandCoastDistInland(bank.sCont, mp[0], mp[2]) > 0) lo = mid;
        else hi = mid;
      }
      sShore = Math.max(120.0, 0.5 * (lo + hi));
      break;
    }
    prevS = s;
  }

  // 3. Build 3D elevation-graded spline terminating cleanly at `sShore` (`y = 0.0 m`) + 8 m submerged surf tuck
  const scaleY = lakeLevelY / 76.0;
  const profileStations: ReadonlyArray<readonly [number, number]> = [
    [0.0, lakeLevelY - 0.05],
    [0.12, 73.2 * scaleY],
    [0.27, 58.5 * scaleY],
    [0.43, 42.0 * scaleY],
    [0.59, 26.5 * scaleY],
    [0.75, 13.8 * scaleY],
    [0.9, 3.8 * scaleY],
    [1.0, 0.0],
  ];
  const pts: V3[] = profileStations.map(([u, y]) => {
    const p = corridor.at(u * sShore).pos;
    return [p[0], y, p[2]];
  });
  const sEnd = Math.min(corridor.length, sShore + 8.0);
  const surfTuckPos = corridor.at(sEnd).pos;
  pts.push([surfTuckPos[0], -0.65, surfTuckPos[2]]);

  const road = roadFromPoints(pts, 7.5, 6.0);
  const step = 6.0;
  const rawSamples: RiverSampleNode[] = [];
  let prevY = lakeLevelY;

  for (let s = 0; s <= road.length + 1e-5; s += step) {
    const clampedS = Math.min(s, road.length);
    const smp = road.at(clampedS);
    const u = Math.min(1.0, clampedS / Math.max(1, road.length - 8.0));
    const distInland = evaluateIslandCoastDistInland(bank.sCont, smp.pos[0], smp.pos[2]);

    // Guarantee strict monotonic downhill elevation AND clamp <= 0.0 m the instant the river crosses the shoreline
    let waterY = Math.min(prevY, smp.pos[1]);
    if (distInland <= 0) {
      waterY = Math.min(waterY, Math.max(-0.65, distInland * 0.08));
    }
    prevY = waterY;

    // River widens naturally from 6.4m alpine spillway to 17m coastal estuary
    const halfWidth = 6.4 + smoothstep(0.05, 0.92, u) * 10.6;
    const depth = 2.1 + (1.0 - smoothstep(0.65, 1.0, u)) * 1.35;

    rawSamples.push({
      x: smp.pos[0],
      y: waterY,
      z: smp.pos[2],
      tx: smp.tangent[0],
      tz: smp.tangent[2],
      halfWidth,
      depth,
      grade: 0,
    });
    if (s >= road.length || distInland <= -8.0) break;
  }

  for (let i = 0; i < rawSamples.length; i++) {
    const a = rawSamples[Math.max(0, i - 1)]!;
    const b = rawSamples[Math.min(rawSamples.length - 1, i + 1)]!;
    const ds = Math.max(0.5, Math.hypot(b.x - a.x, b.z - a.z));
    rawSamples[i]!.grade = Math.max(0, (a.y - b.y) / ds);
  }

  const n = rawSamples.length;
  const cell = 72;
  const grid = new FlatSpatialGrid(cell, Math.max(64, n), n + 8);
  const segAx = new Float64Array(n);
  const segAz = new Float64Array(n);
  const segInvLen2 = new Float64Array(n);

  let minBoundX = Infinity;
  let maxBoundX = -Infinity;
  let minBoundZ = Infinity;
  let maxBoundZ = -Infinity;

  for (let i = 0; i < n; i++) {
    const p = rawSamples[i]!;
    grid.insertPoint(p.x, p.z, i);
    minBoundX = Math.min(minBoundX, p.x - 125);
    maxBoundX = Math.max(maxBoundX, p.x + 125);
    minBoundZ = Math.min(minBoundZ, p.z - 125);
    maxBoundZ = Math.max(maxBoundZ, p.z + 125);
    const next = rawSamples[Math.min(n - 1, i + 1)]!;
    const ax = next.x - p.x;
    const az = next.z - p.z;
    const len2 = ax * ax + az * az;
    segAx[i] = ax;
    segAz[i] = az;
    segInvLen2[i] = len2 > 1e-5 ? 1 / len2 : 0;
  }

  const evaluateCarve = (
    x: number,
    z: number,
    wildH: number,
    out: RiverCarveHit = _riverHitScratch,
  ): RiverCarveHit => {
    out.inInfluence = false;
    out.bedY = wildH;
    out.waterY = 0;
    out.bankBlend = 0;
    out.channelMask = 0;

    if (x < minBoundX || x > maxBoundX || z < minBoundZ || z > maxBoundZ) {
      return out;
    }

    const cx = Math.floor(x * grid.invCell);
    const cz = Math.floor(z * grid.invCell);
    let bestIdx = -1;
    let bestD2 = Infinity;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        let ptr = grid.getHead(cx + dx, cz + dz);
        while (ptr !== -1) {
          const idx = grid.getItem(ptr);
          const p = rawSamples[idx]!;
          const d2 = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = idx;
          }
          ptr = grid.getNext(ptr);
        }
      }
    }

    if (bestIdx < 0 || bestD2 > 105 * 105) return out;

    let minDist2 = bestD2;
    let interpY = rawSamples[bestIdx]!.y;
    let interpHw = rawSamples[bestIdx]!.halfWidth;
    let interpDepth = rawSamples[bestIdx]!.depth;

    for (let k = -1; k <= 0; k++) {
      const j0 = bestIdx + k;
      if (j0 < 0 || j0 >= n - 1) continue;
      const invL2 = segInvLen2[j0]!;
      if (invL2 <= 0) continue;
      const a = rawSamples[j0]!;
      const b = rawSamples[j0 + 1]!;
      const ax = segAx[j0]!;
      const az = segAz[j0]!;
      let u = ((x - a.x) * ax + (z - a.z) * az) * invL2;
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
      const qx = a.x + ax * u;
      const qz = a.z + az * u;
      const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
      if (d2 <= minDist2) {
        minDist2 = d2;
        interpY = a.y + (b.y - a.y) * u;
        interpHw = a.halfWidth + (b.halfWidth - a.halfWidth) * u;
        interpDepth = a.depth + (b.depth - a.depth) * u;
      }
    }

    const dist = Math.sqrt(minDist2);
    const gorgeOuter = interpHw + 56.0;
    if (dist >= gorgeOuter) return out;

    out.inInfluence = true;
    out.waterY = interpY;

    if (dist <= interpHw) {
      const norm = dist / interpHw;
      const thalweg = interpY - interpDepth * (1.0 - 0.72 * norm * norm);
      out.bedY = Math.min(wildH, thalweg);
      out.bankBlend = 1.0;
      out.channelMask = 1.0;
      return out;
    }

    // Smooth gorge wall & alluvial bank grading from channel edge (`interpHw`) out to `gorgeOuter`
    const bankEdgeY = interpY + 0.32;
    if (wildH > bankEdgeY) {
      const t = smoothstep(interpHw, gorgeOuter, dist);
      out.bedY = bankEdgeY + (wildH - bankEdgeY) * t;
      out.bankBlend = 1.0 - t;
    }
    out.channelMask = Math.max(0, 1.0 - (dist - interpHw) / 4.5);
    return out;
  };

  const built: IslandRiverSpline = {
    road,
    samples: rawSamples,
    evaluateCarve,
  };
  _riverCache.set(seedInt, built);
  return built;
}

/**
 * Constructs a 5-column flowing 3D Alpine River Ribbon `BufferGeometry` along `river.samples`
 * with `aFlowGrade` and `aRiverDepth` attributes for whitewater rapids and Beer-Lambert refraction.
 */
export function buildRiverRibbonGeometry(river: IslandRiverSpline): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const samples = river.samples;
  if (samples.length < 2) return geo;

  const cols = 5;
  const rows = samples.length;
  const total = rows * cols;
  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const grades = new Float32Array(total);
  const depths = new Float32Array(total);
  const latFactors = [-1.06, -0.55, 0.0, 0.55, 1.06];
  const depthFactors = [0.05, 0.72, 1.0, 0.72, 0.05];

  let arc = 0;
  for (let i = 0; i < rows; i++) {
    const s = samples[i]!;
    if (i > 0) {
      const p = samples[i - 1]!;
      arc += Math.hypot(s.x - p.x, s.z - p.z);
    }
    // Left perpendicular in XZ plane
    const lx = s.tz;
    const lz = -s.tx;
    const v = arc * 0.045;

    for (let c = 0; c < cols; c++) {
      const idx = i * cols + c;
      const lat = latFactors[c]! * s.halfWidth;
      positions[idx * 3] = s.x + lx * lat;
      positions[idx * 3 + 1] = s.y;
      positions[idx * 3 + 2] = s.z + lz * lat;
      uvs[idx * 2] = c / (cols - 1);
      uvs[idx * 2 + 1] = v;
      grades[idx] = s.grade;
      depths[idx] = s.depth * depthFactors[c]!;
    }
  }

  const indices: number[] = [];
  for (let i = 0; i < rows - 1; i++) {
    const r0 = i * cols;
    const r1 = (i + 1) * cols;
    for (let c = 0; c < cols - 1; c++) {
      const a = r0 + c;
      const b = a + 1;
      const d = r1 + c;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("aFlowGrade", new THREE.BufferAttribute(grades, 1));
  geo.setAttribute("aRiverDepth", new THREE.BufferAttribute(depths, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/* ── 3. Procedural Rust-Style Faceted Cliff & Crag Outcrops ───────────────── */

export interface CliffOutcropInstance {
  x: number;
  y: number;
  z: number;
  rotY: number;
  tiltZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  biome: "granite" | "sandstone" | "snow";
}

function toFlatNonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  nonIdx.computeVertexNormals();
  if (nonIdx !== geo) geo.dispose();
  return nonIdx;
}

/**
 * Builds a composite 5-part chiseled angular cliff outcrop geometry (`mergeGeometries` of 5 faceted
 * rock strata blocks across primary buttress, secondary ledges, and accent spire) pivoted at bottom-center
 * (`y = -0.35m` root skirt so outcrops embed cleanly into steep slopes with zero floating gaps).
 */
export function createFacetedCliffOutcropGeometry(): THREE.BufferGeometry {
  const mkRockBlock = (
    rx: number,
    ry: number,
    rz: number,
    ox: number,
    oy: number,
    oz: number,
    yaw: number,
    tilt: number,
    seedBias: number,
  ): THREE.BufferGeometry => {
    const g = new THREE.DodecahedronGeometry(1.0, 0);
    const pos = g.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      let vx = pos.getX(i);
      let vy = pos.getY(i);
      let vz = pos.getZ(i);
      // Flatten top & bottom strata cleavage planes for authentic chiseled Rust rock shelves
      if (vy > 0.42) vy = 0.42 + (vy - 0.42) * 0.32;
      if (vy < -0.55) vy = -0.55 + (vy + 0.55) * 0.25;
      // Deterministic angular facet shear
      const facetHash = Math.sin((vx * 3.1 + vy * 5.7 + vz * 4.3 + seedBias) * 7.13);
      const crunch = 0.9 + 0.14 * facetHash;
      vx *= rx * crunch;
      vy = (vy + 0.52) * ry; // Pivot near base (`y >= -0.25 * ry`)
      vz *= rz * crunch;
      pos.setXYZ(i, vx, vy, vz);
    }
    g.rotateZ(tilt);
    g.rotateY(yaw);
    g.translate(ox, oy, oz);
    return toFlatNonIndexed(g);
  };

  const parts = [
    // 1. Primary monolithic cliff buttress core
    mkRockBlock(1.05, 1.35, 0.82, 0.0, -0.22, 0.0, 0.15, 0.06, 1.1),
    // 2. Stepped mid-strata overhang shelf
    mkRockBlock(0.88, 0.85, 0.74, 0.52, 0.14, 0.22, 0.85, -0.1, 2.7),
    // 3. Left flank fractured buttress slab
    mkRockBlock(0.76, 1.05, 0.68, -0.58, -0.12, -0.18, -0.62, 0.12, 4.3),
    // 4. Upper crag crown spire
    mkRockBlock(0.54, 0.92, 0.52, -0.12, 0.72, 0.08, 1.4, -0.07, 6.9),
    // 5. Base talus wedging spur
    mkRockBlock(0.72, 0.52, 0.64, 0.24, -0.26, -0.46, 2.1, 0.08, 8.5),
  ];

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Deterministically chains multi-scale faceted cliff outcrops along steep slope breaks
 * (`slope > minSlope`) across mountains, river gorges, coastal sea-cliffs, and Forever Road mesas,
 * while strictly respecting road carriageway and settlement clearances.
 */
export function generateWorldCliffOutcrops(params: {
  seedInt: number;
  isHighway: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  gridStepM: number;
  maxOutcrops: number;
  sampleHeightAndRoad: (x: number, z: number) => {
    h: number;
    roadMask: number;
    desert: number;
    snow: number;
  };
}): CliffOutcropInstance[] {
  const {
    seedInt,
    isHighway,
    minX,
    maxX,
    minZ,
    maxZ,
    gridStepM,
    maxOutcrops,
    sampleHeightAndRoad,
  } = params;

  const outcrops: CliffOutcropInstance[] = [];
  const eps = 4.5;
  const minSlope = isHighway ? 0.44 : 0.48;

  for (let gz = minZ + gridStepM * 0.5; gz <= maxZ - gridStepM * 0.5; gz += gridStepM) {
    const iz = Math.round(gz / gridStepM);
    for (let gx = minX + gridStepM * 0.5; gx <= maxX - gridStepM * 0.5; gx += gridStepM) {
      if (outcrops.length >= maxOutcrops) return outcrops;
      const ix = Math.round(gx / gridStepM);
      const cellRng = mulberry32((seedInt ^ Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) | 0);
      if (cellRng() > 0.68) continue;

      const x = gx + (cellRng() - 0.5) * gridStepM * 0.72;
      const z = gz + (cellRng() - 0.5) * gridStepM * 0.72;

      const c = sampleHeightAndRoad(x, z);
      if (c.h < 1.2 || c.roadMask > 0.01) continue;

      const hR = sampleHeightAndRoad(x + eps, z);
      const hL = sampleHeightAndRoad(x - eps, z);
      const hU = sampleHeightAndRoad(x, z + eps);
      const hD = sampleHeightAndRoad(x, z - eps);
      if (hR.roadMask > 0.02 || hL.roadMask > 0.02 || hU.roadMask > 0.02 || hD.roadMask > 0.02) {
        continue;
      }

      const dhdx = (hR.h - hL.h) / (2 * eps);
      const dhdz = (hU.h - hD.h) / (2 * eps);
      const gradMag = Math.hypot(dhdx, dhdz);
      const normalY = 1 / Math.sqrt(1 + gradMag * gradMag);
      const slope = 1 - normalY;
      if (slope < minSlope) continue;

      // Align outcrop strike parallel to the cliff contour (`atan2(-dhdx, dhdz)`) so ledges step along the cliff face!
      const contourYaw = Math.atan2(-dhdx, dhdz) + (cellRng() - 0.5) * 0.28;
      const scaleBase = isHighway
        ? 6.5 + cellRng() * 9.5
        : c.h > 140
          ? 11.0 + cellRng() * 16.0
          : 6.5 + cellRng() * 10.5;
      const scaleX = scaleBase * (1.05 + cellRng() * 0.45);
      const scaleY = scaleBase * (0.75 + slope * 0.85);
      const scaleZ = scaleBase * (0.68 + cellRng() * 0.28);

      const biome: CliffOutcropInstance["biome"] = isHighway || c.desert > 0.52
        ? "sandstone"
        : c.snow > 0.42
          ? "snow"
          : "granite";

      outcrops.push({
        x,
        // Embed base slightly into slope so downslope side never reveals an air gap
        y: c.h - scaleBase * 0.22,
        z,
        rotY: contourYaw,
        tiltZ: (cellRng() - 0.5) * 0.14,
        scaleX,
        scaleY,
        scaleZ,
        biome,
      });
    }
  }

  return outcrops;
}
