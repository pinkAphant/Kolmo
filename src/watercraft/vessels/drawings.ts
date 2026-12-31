import type { HullStation } from "@khr3/cad/hull";

/** Full lengths and beams are measured between the defining stations. */
export const hullDrawings: Record<string, HullStation[]> = {
  canoe: [-2.3, -1.55, -0.65, 0.65, 1.55, 2.3].map((z, index) => {
    const widths = [0.026, 0.39, 0.48, 0.48, 0.39, 0.026];
    return {
      z,
      width: widths[index]!,
      chineWidth: widths[index]! * 0.68,
      bottomY: -0.24 + Math.abs(z) * 0.075,
      chineY: -0.13 + Math.abs(z) * 0.04,
      sheerY: 0.36 + (Math.abs(z) / 2.3) ** 2 * 0.065,
      deck: false,
    };
  }),
  kayak: [-2.05, -1.45, -0.75, 0, 0.75, 1.45, 2.05].map((z, index) => {
    const widths = [0.016, 0.26, 0.36, 0.37, 0.35, 0.25, 0.016];
    return {
      z,
      width: widths[index]!,
      chineWidth: widths[index]! * 0.7,
      bottomY: -0.17 + Math.abs(z) * 0.06,
      chineY: -0.1 + Math.abs(z) * 0.035,
      sheerY: 0.28,
      deck: false,
    };
  }),
  fishing: [
    { z: -2.6, width: 0.78, chineWidth: 0.63, bottomY: -0.42, chineY: -0.28, sheerY: 0.58 },
    { z: -1.65, width: 0.95, chineWidth: 0.72, bottomY: -0.52, chineY: -0.33, sheerY: 0.6, deck: false },
    { z: -0.55, width: 0.99, chineWidth: 0.73, bottomY: -0.55, chineY: -0.33, sheerY: 0.62, deck: false },
    { z: 0.45, width: 0.97, chineWidth: 0.68, bottomY: -0.54, chineY: -0.31, sheerY: 0.65, deck: false },
    { z: 1.5, width: 0.72, chineWidth: 0.45, bottomY: -0.32, chineY: -0.15, sheerY: 0.7 },
    { z: 2.6, width: 0.06, chineWidth: 0.04, bottomY: 0.12, chineY: 0.3, sheerY: 0.76 },
  ],
  speed: [
    { z: -3.7, width: 0.96, chineWidth: 0.84, bottomY: -0.62, chineY: -0.38, sheerY: 0.48 },
    { z: -2.5, width: 1.16, chineWidth: 0.9, bottomY: -0.76, chineY: -0.43, sheerY: 0.5 },
    { z: -1.35, width: 1.19, chineWidth: 0.84, bottomY: -0.84, chineY: -0.43, sheerY: 0.52, deck: false },
    { z: -0.2, width: 1.17, chineWidth: 0.75, bottomY: -0.87, chineY: -0.41, sheerY: 0.55, deck: false },
    { z: 1.25, width: 0.91, chineWidth: 0.5, bottomY: -0.63, chineY: -0.25, sheerY: 0.62, deck: false },
    { z: 2.65, width: 0.48, chineWidth: 0.22, bottomY: -0.2, chineY: 0.08, sheerY: 0.68 },
    { z: 3.7, width: 0.035, chineWidth: 0.025, bottomY: 0.28, chineY: 0.42, sheerY: 0.71 },
  ],
  classic: [
    { z: -8, width: 1.38, chineWidth: 1.18, bottomY: -1.1, chineY: -0.72, sheerY: 1.48, deck: false },
    { z: -5.8, width: 2.2, chineWidth: 1.72, bottomY: -1.78, chineY: -1.05, sheerY: 1.24, deck: false },
    { z: -1.5, width: 2.42, chineWidth: 1.78, bottomY: -2.08, chineY: -1.22, sheerY: 1.06, deck: false },
    { z: 2.8, width: 1.98, chineWidth: 1.3, bottomY: -1.62, chineY: -0.85, sheerY: 1.24, deck: false },
    { z: 5.7, width: 0.92, chineWidth: 0.48, bottomY: -0.52, chineY: 0.08, sheerY: 1.54, deck: false },
    { z: 8, width: 0.04, chineWidth: 0.03, bottomY: 0.72, chineY: 1.02, sheerY: 1.82, deck: false },
  ],
  tug: [
    { z: -8.75, width: 2.65, chineWidth: 2.30, bottomY: -1.68, chineY: -1.18, sheerY: 1.42, deck: false },
    { z: -5.60, width: 3.12, chineWidth: 2.68, bottomY: -2.08, chineY: -1.36, sheerY: 1.42, deck: false },
    { z: -1.20, width: 3.20, chineWidth: 2.74, bottomY: -2.20, chineY: -1.42, sheerY: 1.42, deck: false },
    { z: 3.20, width: 2.94, chineWidth: 2.36, bottomY: -1.96, chineY: -1.22, sheerY: 1.54, deck: false },
    { z: 6.40, width: 1.88, chineWidth: 1.24, bottomY: -1.16, chineY: -0.52, sheerY: 1.72, deck: false },
    { z: 8.75, width: 0.22, chineWidth: 0.14, bottomY: 0.12, chineY: 0.58, sheerY: 1.90, deck: false },
  ],
  yacht: [
    { z: -6, width: 1.62, chineWidth: 1.42, bottomY: -0.86, chineY: -0.62, sheerY: 1.15, deck: false },
    { z: -4.2, width: 2.02, chineWidth: 1.65, bottomY: -1.12, chineY: -0.72, sheerY: 1.18, deck: false },
    { z: -0.8, width: 2.1, chineWidth: 1.55, bottomY: -1.24, chineY: -0.76, sheerY: 1.2, deck: false },
    { z: 2.6, width: 1.62, chineWidth: 1.05, bottomY: -0.86, chineY: -0.47, sheerY: 1.27, deck: false },
    { z: 4.65, width: 0.76, chineWidth: 0.38, bottomY: -0.18, chineY: 0.16, sheerY: 1.38, deck: false },
    { z: 6, width: 0.045, chineWidth: 0.035, bottomY: 0.66, chineY: 0.9, sheerY: 1.48, deck: false },
  ],
  sailboat: [
    { z: -3.5, width: 0.79, chineWidth: 0.64, bottomY: -0.48, chineY: -0.33, sheerY: 0.45 },
    { z: -2.35, width: 1.13, chineWidth: 0.82, bottomY: -0.68, chineY: -0.39, sheerY: 0.5, deck: false },
    { z: -1.45, width: 1.21, chineWidth: 0.85, bottomY: -0.74, chineY: -0.42, sheerY: 0.51, deck: false },
    { z: -0.55, width: 1.22, chineWidth: 0.83, bottomY: -0.76, chineY: -0.43, sheerY: 0.52 },
    { z: 1.25, width: 0.94, chineWidth: 0.58, bottomY: -0.58, chineY: -0.27, sheerY: 0.6 },
    { z: 2.7, width: 0.42, chineWidth: 0.21, bottomY: -0.15, chineY: 0.07, sheerY: 0.68 },
    { z: 3.5, width: 0.035, chineWidth: 0.025, bottomY: 0.28, chineY: 0.42, sheerY: 0.72 },
  ],
  pwc: [
  { z: -1.65, width: 0.54, chineWidth: 0.42, bottomY: -0.34, chineY: -0.22, sheerY: 0.27 },
  { z: -1.05, width: 0.70, chineWidth: 0.53, bottomY: -0.45, chineY: -0.30, sheerY: 0.31, deck: false },
  { z: -0.35, width: 0.72, chineWidth: 0.55, bottomY: -0.47, chineY: -0.31, sheerY: 0.33, deck: false },
  { z: 0.32, width: 0.70, chineWidth: 0.53, bottomY: -0.45, chineY: -0.29, sheerY: 0.36, deck: false },
  { z: 0.92, width: 0.54, chineWidth: 0.39, bottomY: -0.30, chineY: -0.17, sheerY: 0.43 },
  { z: 1.65, width: 0.06, chineWidth: 0.045, bottomY: 0.06, chineY: 0.14, sheerY: 0.52 },
],
};

export const personalDrawings = {
  bodyboard: [1.05, 0.58, 0.056],
  surfboard: [2.15, 0.56, 0.072],
  tube: [0.9, 0.9, 0.15],
} as const;

export function vesselDimensions(id: string) {
  if (Object.hasOwn(personalDrawings, id)) return personalDrawings[id as keyof typeof personalDrawings];
  const stations = hullDrawings[id];
  const keel = stations.reduce((p, s) => p.bottomY <= s.bottomY ? p : s);
  return [stations.at(-1)!.z - stations[0].z, 2 * Math.max(...stations.map(s => s.width)), keel.sheerY - keel.bottomY];
}
