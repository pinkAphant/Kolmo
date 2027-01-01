import * as THREE from "three";
import { type Vec2, type Vec3 } from "@khr3/cad/mesh";
import { hullStations, type HullDimensions, type HullPieceZone, type HullStation } from "@khr3/cad/hull";
import { stationSection, type HullLoft } from "./hullSurface.ts";
import { computeSurfaceOffsets } from "@khr3/cad";
import { SolidGeometry, stockChoice, type Vec3 as SolidVec3 } from "../../cad/solidRecorder.ts";
import type { VesselAssembly } from "./assembly.ts";
import type { VesselMaterials, VesselMaterialSlot } from "./materials.ts";
import { makeSweptTube } from "../../cad/meshSolids.ts";

/** Project the stock deck drawing into the edited station frame, before CAD.
 * Fittings keep their gauge. Only panel spans and mounting points follow the plan. */
export function deckPlan(a: VesselAssembly, stock: HullStation[], dims: HullDimensions) {
  const { beamScale: beam = 1, lengthScale: length = 1, heightScale: depth = 1 } = dims;
  const stations = hullStations(stock, dims);
  const bow = stations[stations.length - 1]!;
  const widest = stations.reduce((p, s) => p.width >= s.width ? p : s);
  const keel = stock.reduce((p, s) => p.bottomY <= s.bottomY ? p : s);
  const drop = keel.bottomY - keel.sheerY;
  a.constructionPoints = {
    lengthScale: { stockLengthM: stock.at(-1)!.z - stock[0].z, position: [0, bow.sheerY, bow.z], tangent: [0, 0, bow.z / length] },
    beamScale: { position: [widest.width, widest.sheerY, widest.z], tangent: [widest.width / beam, 0, 0] },
    heightScale: { position: [0, keel.sheerY + drop * depth, keel.z * length], tangent: [0, drop, 0] },
  };
  // Only the submerged section changes depth. Leave the superstructure at its authored height.
  a.spec.dimensions.height += (1 - depth) * drop;
  const point = ([x, y, z]: Vec3): Vec3 => [x * beam, y, z * length];
  // Rigid fittings follow a mounting station as a group. Keep the shaft, nozzle,
  // socket and thrust offsets in that frame, including points past the transom.
  const bottomMount = (station: HullStation) => {
    const shift = (station.bottomY - station.sheerY) * (depth - 1);
    return ([x, y, z]: Vec3): Vec3 => [x * beam, y + shift, z * length];
  };
  const submerged = bottomMount(keel);
  const stern = bottomMount(stock[0]!);
  const footprint = (points: readonly Vec2[]): Vec2[] => points.map(([x, z]) => [x * beam, z * length]);
  const front = (points: readonly Vec2[]): Vec2[] => points.map(([x, y]) => [x * beam, y]);
  const side = (points: readonly Vec2[]): Vec2[] => points.map(([y, z]) => [y, z * length]);
  const path = (points: readonly Vec3[]) => points.map(point);
  const loft = (rings: readonly (readonly Vec3[])[]) => rings.map(path);
  return { stations, point, submerged, stern, path, footprint, front, side, loft, beam, length };
}

export interface AddModularHullOptions {
  /** Include swept sheer gunwale rub-rails along port & starboard sheer lines (default `true`). */
  rubRails?: boolean;
  rubRailRadius?: number;
  rubRailMaterial?: THREE.Material;
  /** Add internal shipwright transverse hull frames inside open hulls (default `false`). */
  interiorRibs?: number;
  ribMaterial?: THREE.Material;
  /** Use multi-cell longitudinal hydrostatics (default `true`). */
  multiCellHydro?: boolean;
  /** Attach `loft.waterMaskGeometry` to prevent interior ocean wave clipping (default `true`). */
  waterMask?: boolean;
}

/**
 * Adds a hull loft as CAD: one control surface with a panel per paint zone, thickened inward like
 * the loft's shell, plus transparent hold volumes that fill the shell up to its inner skin. The
 * hold volumes are the buoyancy cells, split along the hull as the loft's displacement cells are.
 */
export function addModularHull(
  assembly: VesselAssembly,
  loft: HullLoft,
  materials: VesselMaterials,
  totalHullMassKg: number,
  options: AddModularHullOptions = {},
): void {

  const pieceSpecs: {
    zone: HullPieceZone;
    partId: string;
    kitTag: string;
    matSlot: VesselMaterialSlot;
    role: "hull" | "deck";
    massFrac: number;
    explode: Vec3;
    collider: boolean;
  }[] = [
    { zone: "bottom", partId: `${loft.id}-keel-bottom`, kitTag: "keel_bottom", matSlot: "lower", role: "hull", massFrac: 0.36, explode: [0, -0.44, 0], collider: true },
    { zone: "strake-port", partId: `${loft.id}-port-bootstripe`, kitTag: "port_bootstripe", matSlot: "bootstripe", role: "hull", massFrac: 0.08, explode: [0.36, -0.14, 0], collider: false },
    { zone: "strake-stbd", partId: `${loft.id}-stbd-bootstripe`, kitTag: "stbd_bootstripe", matSlot: "bootstripe", role: "hull", massFrac: 0.08, explode: [-0.36, -0.14, 0], collider: false },
    { zone: "topside-port", partId: `${loft.id}-port-topside`, kitTag: "port_topside", matSlot: "hull", role: "hull", massFrac: 0.17, explode: [0.52, 0.08, 0], collider: true },
    { zone: "topside-stbd", partId: `${loft.id}-stbd-topside`, kitTag: "stbd_topside", matSlot: "hull", role: "hull", massFrac: 0.17, explode: [-0.52, 0.08, 0], collider: true },
    { zone: "transom", partId: `${loft.id}-transom-module`, kitTag: "transom", matSlot: "hullSecondary", role: "hull", massFrac: 0.06, explode: [0, 0.04, -0.5], collider: true },
    { zone: "bow", partId: `${loft.id}-bow-stem`, kitTag: "bow_stem", matSlot: "hullSecondary", role: "hull", massFrac: 0.03, explode: [0, 0.08, 0.5], collider: true },
    { zone: "deck", partId: `${loft.id}-deck-cap`, kitTag: "deck", matSlot: "deck", role: "deck", massFrac: 0.05, explode: [0, 0.46, 0.14], collider: true },
  ];

  // One surface for every zone, so the panels share their inward offsets at each seam.
  const positions: Vec3[] = [];
  const index = new Map<string, number>();
  const at = (p: readonly number[]) => {
    const key = p.map(v => v.toFixed(7)).join(",");
    let i = index.get(key);
    if (i === undefined) { i = positions.push([p[0]!, p[1]!, p[2]!]) - 1; index.set(key, i); }
    return i;
  };
  const triangles: [number, number, number][] = [];
  const faceTags: string[] = [];
  for (const panel of loft.panels) {
    const ids = panel.face.map(at);
    for (let k = 1; k + 1 < ids.length; k++) {
      const tri: [number, number, number] = [ids[0]!, ids[k]!, ids[k + 1]!];
      if (new Set(tri).size < 3) continue;
      triangles.push(tri);
      faceTags.push(panel.zone);
    }
  }
  assembly.surfaces.set(loft.id, { positions: positions as SolidVec3[], triangles, faceTags });

  const zones = new Set(faceTags);
  const activeSpecs = pieceSpecs.filter((spec) => zones.has(spec.zone));
  const totalFrac = activeSpecs.reduce((acc, spec) => acc + spec.massFrac, 0) || 1;
  for (const spec of activeSpecs) {
    const points = triangles.flatMap((t, i) => faceTags[i] === spec.zone ? t.map(k => positions[k]! as SolidVec3) : []);
    assembly.add(spec.partId, SolidGeometry.of({ kind: "panel", surface: loft.id, tag: spec.zone, thickness: loft.thickness, points }),
      materials[spec.matSlot], spec.role, totalHullMassKg * (spec.massFrac / totalFrac), {
        kitTag: spec.kitTag, collider: spec.collider, explodeOffset: spec.explode,
      });
  }

  if (options.rubRails !== false && loft.stations.length >= 3) {
    const r = options.rubRailRadius ?? THREE.MathUtils.clamp(assembly.spec.dimensions.width * 0.015, 0.014, 0.042);
    const railMat = options.rubRailMaterial ?? materials.rubber;
    for (const side of [-1, 1] as const) {
      const pts: Vec3[] = loft.stations.map((st) =>
        ([side * (st.width + r * 0.45), st.sheerY - r * 0.25, st.z]),
      );
      const tag = side > 0 ? "port" : "stbd";
      assembly.add(
        `${loft.id}-${tag}-rubrail`,
        makeSweptTube(pts, r, { tubularSegments: Math.max(14, pts.length * 2), radialSegments: 7 }),
        railMat,
        "fender",
        Math.max(0.6, totalHullMassKg * 0.012),
        { kitTag: "fender", collider: false, explodeOffset: [side * 0.64, 0.18, 0] },
      );
    }
  }

  if (options.interiorRibs && options.interiorRibs > 0) {
    const count = options.interiorRibs;
    const ribMat = options.ribMaterial ?? materials.wood;
    const zSpan = loft.surface.zMax - loft.surface.zMin;
    for (let i = 1; i <= count; i += 1) {
      const z = loft.surface.zMin + (zSpan * (i + 0.5)) / (count + 1);
      const st = loft.surface.stationAt(z);
      const yBot = st.bottomY + loft.thickness + 0.012;
      const yMid = st.chineY + loft.thickness * 0.7;
      const yTop = st.sheerY - 0.03;
      const wMid = loft.surface.safeInteriorHalfW(z, yMid, loft.thickness + 0.012);
      const wTop = loft.surface.safeInteriorHalfW(z, yTop, loft.thickness + 0.012);
      const ribPts: Vec3[] = (
        [
          [-wTop, yTop, z],
          [-wMid, yMid, z],
          [0, yBot, z],
          [wMid, yMid, z],
          [wTop, yTop, z],
        ] as Vec3[]
      );
      assembly.add(
        `${loft.id}-rib-frame-${i}`,
        makeSweptTube(ribPts, Math.max(0.011, loft.thickness * 0.52), { tubularSegments: 10, radialSegments: 6 }),
        ribMat,
        "interior",
        Math.max(0.3, totalHullMassKg * 0.006),
        { collider: false, explodeOffset: [0, 0.36, 0] },
      );
    }
  }

  // The hold fills the shell to its inner skin. The skin moves inward along the stock drawing's
  // offsets, which keeps every hold point a smooth function of the dimensions.
  const offsets = computeSurfaceOffsets(positions.map(p => [...p] as [number, number, number]), triangles);
  const sections = loft.stations.map(stationSection);
  const inward = stockChoice(sections.map(section => section.map(p => {
    const i = index.get(p.map(v => v.toFixed(7)).join(","));
    if (i === undefined) throw new Error(`Hull section point [${p.join(", ")}] is not on the hull surface`);
    return offsets[i]!;
  })));
  const inner = (s: number) => sections[s]!.map((p, k): Vec3 => {
    const d = inward[s]![k]!;
    return [p[0] + d[0] * loft.thickness, p[1] + d[1] * loft.thickness, p[2] + d[2] * loft.thickness];
  });
  const cells = options.multiCellHydro === false ? 1 : Math.min(4, Math.max(1, sections.length - 1));
  for (let c = 0; c < cells; c += 1) {
    const i0 = Math.floor((c * (sections.length - 1)) / cells);
    const i1 = Math.max(i0 + 1, Math.floor(((c + 1) * (sections.length - 1)) / cells));
    const rings = Array.from({ length: i1 - i0 + 1 }, (_, k) => inner(i0 + k)) as SolidVec3[][];
    assembly.volume(`${loft.id}-hold-${c}`, SolidGeometry.of({ kind: "loft", rings }), "displacement");
  }
}
