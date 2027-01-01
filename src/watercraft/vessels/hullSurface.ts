/**
 * The hull loft as CAD geometry.
 *
 * This follows `@khr3/cad/hull`'s hull surface and `buildHullLoft` station for station and panel
 * for panel, with two changes. It does not snap to the mesh lattice, because snapped stations step
 * instead of following the dimensions. And each clamp keeps the branch it takes at the stock
 * dimensions, because a CAD document needs every point to be a smooth function of the vessel's
 * length, beam and depth.
 */
import type { HullPieceZone, HullStation, MarineHullSurface } from "@khr3/cad/hull";
import type { Vec3 } from "@khr3/cad/mesh";
import { stockChoice, stockClamp, stockMax, stockMin } from "../../cad/solidRecorder.ts";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const v0 = (p2 - p0) * 0.5, v1 = (p3 - p1) * 0.5;
  const raw = (2 * p1 - 2 * p2 + v0 + v1) * t ** 3 + (-3 * p1 + 3 * p2 - 2 * v0 - v1) * t ** 2 + v0 * t + p1;
  const lo = stockMin(p1, p2), hi = stockMax(p1, p2), pad = (hi - lo) * 0.08;
  return stockClamp(raw, lo - pad, hi + pad);
}

function marineHullSurface(controls: HullStation[], thicknessM: number): MarineHullSurface {
  const n = controls.length;
  const zMin = controls[0]!.z, zMax = controls[n - 1]!.z;
  const stationAt = (zQuery: number): HullStation => {
    const z = stockClamp(zQuery, zMin, zMax);
    let idx = 0;
    while (idx + 1 < n - 1 && controls[idx + 1]!.z < z) idx += 1;
    idx = stockChoice(idx);
    const s1 = controls[idx]!, s2 = controls[Math.min(n - 1, idx + 1)]!;
    const s0 = controls[Math.max(0, idx - 1)]!, s3 = controls[Math.min(n - 1, idx + 2)]!;
    const t = stockClamp((z - s1.z) / Math.max(1e-6, s2.z - s1.z), 0, 1);
    const curve = (key: "width" | "chineWidth" | "bottomY" | "sheerY" | "chineY") => catmullRom1D(s0[key], s1[key], s2[key], s3[key], t);
    const width = stockMax(0.012, curve("width"));
    const chineWidth = stockClamp(curve("chineWidth"), 0.008, width * 0.98);
    const bottomY = curve("bottomY"), sheerY = curve("sheerY");
    const chineY = stockClamp(curve("chineY"), bottomY + 0.005, sheerY - 0.01);
    return { z, width, chineWidth, bottomY, chineY, sheerY, deck: s1.deck !== false && s2.deck !== false };
  };
  return {
    zMin, zMax, stationAt,
    beamHalfAt: z => stationAt(z).width,
    chineHalfAt: z => stationAt(z).chineWidth,
    bottomYAt: z => stationAt(z).bottomY,
    chineYAt: z => stationAt(z).chineY,
    sheerYAt: z => stationAt(z).sheerY,
    safeInteriorHalfW: (z, y, clearanceM = thicknessM + 0.018) => {
      const st = stationAt(z);
      const band = stockChoice(y <= st.bottomY ? -1 : y <= st.chineY ? 0 : 1);
      let outerW: number;
      if (band < 0) outerW = st.chineWidth * 0.16;
      else if (band === 0) outerW = lerp(st.chineWidth * 0.16, st.chineWidth, (y - st.bottomY) / stockMax(0.01, st.chineY - st.bottomY));
      else outerW = lerp(st.chineWidth, st.width, stockClamp((y - st.chineY) / stockMax(0.01, st.sheerY - st.chineY), 0, 1));
      return stockMax(0.03, outerW - clearanceM);
    },
  };
}

export interface HullPanel { zone: HullPieceZone; band: number; face: Vec3[] }
export interface HullLoft {
  id: string;
  stations: HullStation[];
  surface: MarineHullSurface;
  panels: HullPanel[];
  thickness: number;
}

function clampStation(st: HullStation): HullStation {
  const width = stockMax(1 / 128, st.width);
  const chineWidth = stockClamp(st.chineWidth, 1 / 128, width);
  const sheerY = stockMax(st.bottomY + 2 / 128, st.sheerY);
  const chineY = stockClamp(st.chineY, st.bottomY + 1 / 128, sheerY - 1 / 128);
  return { z: st.z, width, chineWidth, bottomY: st.bottomY, chineY, sheerY, deck: st.deck };
}

function resample(controls: HullStation[], surface: MarineHullSurface, subs: number): HullStation[] {
  const out: HullStation[] = [];
  for (let i = 0; i + 1 < controls.length; i += 1) {
    const a = controls[i]!, b = controls[i + 1]!;
    const spanDeck = a.deck !== false && b.deck !== false;
    for (let k = 0; k < subs; k += 1) {
      const st = clampStation(surface.stationAt(lerp(a.z, b.z, k / subs)));
      out.push({ ...st, deck: spanDeck ? undefined : false });
    }
  }
  const last = controls.at(-1)!;
  out.push(clampStation({ ...surface.stationAt(last.z), deck: last.deck }));
  return out;
}

/** The 13-point multi-chine section of `@khr3/cad/hull`, keel first, port then starboard. */
export function stationSection(station: HullStation): Vec3[] {
  const { z, width, chineWidth, bottomY, chineY, sheerY } = station;
  const deadriseH = stockMax(0.008, chineY - bottomY);
  const topsideH = stockMax(0.015, sheerY - chineY);
  const safeWidth = stockMax(width, 6 / 1024);
  const safeChineW = stockMax(chineWidth, 5 / 1024);
  const keelW = stockMax(2 / 1024, stockMin(safeChineW * 0.24, safeWidth * 0.18));
  const strakeW = stockMax(keelW + 2 / 1024, lerp(keelW, safeChineW, 0.58));
  const garboardY = stockMax(bottomY + 2 / 1024, bottomY + deadriseH * 0.24);
  const strakeY = stockMax(garboardY + 2 / 1024, bottomY + deadriseH * 0.66);
  const safeChineY = stockMax(strakeY + 2 / 1024, chineY);
  const bootY = stockMax(safeChineY + 2 / 1024, safeChineY + topsideH * 0.28);
  const bootW = stockMax(safeChineW, lerp(safeChineW, safeWidth, 0.34));
  const midFlareY = stockMax(bootY + 2 / 1024, safeChineY + topsideH * 0.68);
  const midFlareW = stockMax(bootW, lerp(safeChineW, safeWidth, 0.76));
  const safeSheerY = stockMax(midFlareY + 2 / 1024, sheerY);
  return [
    [0, bottomY, z], [keelW, garboardY, z], [strakeW, strakeY, z], [safeChineW, safeChineY, z],
    [bootW, bootY, z], [midFlareW, midFlareY, z], [safeWidth, safeSheerY, z],
    [-safeWidth, safeSheerY, z], [-midFlareW, midFlareY, z], [-bootW, bootY, z],
    [-safeChineW, safeChineY, z], [-strakeW, strakeY, z], [-keelW, garboardY, z],
  ];
}

function segmentZone(segment: number): HullPieceZone {
  if (segment === 6) return "deck";
  if (segment === 3) return "strake-port";
  if (segment === 9) return "strake-stbd";
  if (segment === 4 || segment === 5) return "topside-port";
  if (segment === 7 || segment === 8) return "topside-stbd";
  return "bottom";
}

export function buildHullLoft({ id, stations: input, thickness = 0.045, subdivisions = 3 }: {
  id: string; stations: HullStation[]; thickness?: number; subdivisions?: number;
}): HullLoft {
  if (input.length < 2) throw new Error("Hull loft needs at least two stations");
  const controls = [...input].sort((a, b) => a.z - b.z).map(clampStation);
  const surface = marineHullSurface(controls, thickness);
  const stations = subdivisions > 1 ? resample(controls, surface, Math.round(subdivisions)) : controls;
  const sections = stations.map(stationSection);
  const panels: HullPanel[] = [];
  for (let band = 0; band + 1 < sections.length; band += 1) {
    const a = sections[band]!, b = sections[band + 1]!;
    const hasDeck = !(stations[band]!.deck === false || stations[band + 1]!.deck === false);
    for (let segment = 0; segment < a.length; segment += 1) {
      const zone = segmentZone(segment);
      if (zone === "deck" && !hasDeck) continue;
      const next = (segment + 1) % a.length;
      panels.push({ zone, band, face: [a[segment]!, a[next]!, b[next]!, b[segment]!] });
    }
  }
  const cap = (ring: Vec3[], zone: HullPieceZone, band: number) => {
    const station = stations[band]!;
    const center: Vec3 = [0, (station.bottomY + station.sheerY) / 2, station.z];
    ring.forEach((point, index) => panels.push({ zone, band, face: [center, point, ring[(index + 1) % ring.length]!] }));
  };
  cap([...sections[0]!].reverse(), "transom", 0);
  cap(sections.at(-1)!, "bow", sections.length - 1);
  return { id, stations, surface, panels, thickness };
}

/** The deck outline at each station, port side aft to fore then starboard back. */
export function stationOutline(stations: HullStation[], insetM = 0): [number, number][] {
  const side = (station: HullStation): [number, number] => [stockMax(0.015, station.width - insetM), station.z];
  return [...stations.map(side), ...[...stations].reverse().map(st => { const [x, z] = side(st); return [-x, z] as [number, number]; })];
}
