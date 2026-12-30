import { deckPlan, type HullDimensions } from "./hullLoft.ts";
import {
  buildCamberedSailGeometry,
  buildLoftedSolid,
  makeLathe,
  type Vec3,
} from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { addModularHull, buildHullLoft, type HullStation } from "./hullLoft.ts";
import { addKitHydroRudder, makeKitPropellerGeometry } from "./kitParts.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

export function buildSailboat(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "sailboat",
    family: "sailing",
    label: "Sailboat",
    description: "Ballasted 7 m sloop with NACA fin keel, torpedo bulb, coachroof cabin, cambered working sails, and auxiliary prop.",
    dimensions: { length: 7 * (dims.lengthScale ?? 1), width: 2.45 * (dims.beamScale ?? 1), height: 10.2 },
    designMassKg: 2644,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ede9d8",
      hullSecondary: "#d6d0bc",
      lower: "#1d3f58",
      bootstripe: "#b84835",
      deck: "#c8a97b",
      teak: "#a67b4e",
      accent: "#b84835",
      sail: "#f4eed8",
      wood: "#7e4d2b",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [
    { z: -3.5, width: 0.79, chineWidth: 0.64, bottomY: -0.48, chineY: -0.33, sheerY: 0.45 },
    { z: -2.35, width: 1.13, chineWidth: 0.82, bottomY: -0.68, chineY: -0.39, sheerY: 0.5, deck: false },
    { z: -1.45, width: 1.21, chineWidth: 0.85, bottomY: -0.74, chineY: -0.42, sheerY: 0.51, deck: false },
    { z: -0.55, width: 1.22, chineWidth: 0.83, bottomY: -0.76, chineY: -0.43, sheerY: 0.52 },
    { z: 1.25, width: 0.94, chineWidth: 0.58, bottomY: -0.58, chineY: -0.27, sheerY: 0.6 },
    { z: 2.7, width: 0.42, chineWidth: 0.21, bottomY: -0.15, chineY: 0.07, sheerY: 0.68 },
    { z: 3.5, width: 0.035, chineWidth: 0.025, bottomY: 0.28, chineY: 0.42, sheerY: 0.72 },
  ];

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "sailboat", stations, thickness: 0.062, subdivisions: 3 });
  addModularHull(a, loft, m, 700, { rubRailRadius: 0.026, rubRailMaterial: m.wood });

  a.box("cockpit-sole", plan.point([0, -0.03, -1.78]), [1.14 * plan.beam, 0.055, 1.92 * plan.length], m.teak, "deck", 28, { collider: true, walkable: true });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`cockpit-bench-${tag}`, plan.point([side * 0.52, 0.22, -1.78]), [0.36 * plan.beam, 0.26, 1.84 * plan.length], m.teak, "furniture", 18, {
      kitTag: "seat",
      collider: true,
    });
    a.box(`cockpit-coaming-${tag}`, plan.point([side * 0.76, 0.54, -1.72]), [0.09, 0.14, 1.92 * plan.length], m.hull, "deck", 9, { collider: false });
  }

  const cabinTrunk = buildLoftedSolid(plan.loft([
    [
      [-0.76, 0.51, -0.68],
      [0.76, 0.51, -0.68],
      [0.64, 1.04, -0.58],
      [0, 1.11, -0.58],
      [-0.64, 1.04, -0.58],
    ],
    [
      [-0.72, 0.54, 0.35],
      [0.72, 0.54, 0.35],
      [0.58, 1.02, 0.35],
      [0, 1.08, 0.35],
      [-0.58, 1.02, 0.35],
    ],
    [
      [-0.48, 0.59, 1.52],
      [0.48, 0.59, 1.52],
      [0.36, 0.84, 1.44],
      [0, 0.88, 1.44],
      [-0.36, 0.84, 1.44],
    ],
  ]));
  a.add("faceted-cabin", cabinTrunk, m.hull, "interior", 125, {
    kitTag: "superstructure",
    collider: true,
    explodeOffset: [0, 0.52, 0.08],
  });
  a.box("companionway-hatch", plan.point([0, 1.09, -0.24]), [0.58 * plan.beam, 0.05, 0.68 * plan.length], m.teak, "interior", 8, {
    collider: false,
    explodeOffset: [0, 0.68, -0.05],
  });
  a.box("companionway-washboard", plan.point([0, 0.78, -0.64]), [0.54 * plan.beam, 0.44, 0.04], m.wood, "interior", 5, { collider: false });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    for (const [idx, pz] of [-0.15, 0.68].entries()) {
      a.box(`cabin-portlight-frame-${tag}-${idx}`, plan.point([side * 0.66, 0.82, pz]), [0.035, 0.16, 0.46 * plan.length], m.anodized, "hardware", 1.1, {
        collider: false,
        rotation: [0, side * -0.08, side * 0.22],
      });
      a.box(`cabin-portlight-glass-${tag}-${idx}`, plan.point([side * 0.672, 0.82, pz]), [0.018, 0.11, 0.41 * plan.length], m.glass, "glazing", 0.4, {
        kitTag: "glazing",
        collider: false,
        rotation: [0, side * -0.08, side * 0.22],
      });
    }
    a.tube(
      `cabin-grabrail-${tag}`,
      plan.path([
        [side * 0.42, 1.07, -0.35],
        [side * 0.38, 1.11, 0.35],
        [side * 0.3, 0.98, 1.12],
      ]),
      0.016,
      m.wood,
      "hardware",
      1.6,
      { kitTag: "rail", tubularSegments: 14, radialSegments: 7 },
    );
  }

  a.foil(
    "ballasted-keel",
    { rootChord: 1.02, tipChord: 0.62, span: 1.48, thicknessRatio: 0.13, sweepM: 0.24, spanSteps: 4, chordSamples: 8 },
    m.lower,
    "hull",
    400,
    {
      kitTag: "ballast",
      collider: true,
      position: plan.submerged([0, -0.62, -0.44]),
      explodeOffset: [0, -0.58, 0],
    },
  );
  const bulb = makeLathe(
    [
      [0, -0.62],
      [0.08, -0.55],
      [0.155, -0.22],
      [0.165, 0.16],
      [0.12, 0.46],
      [0.04, 0.62],
      [0, 0.66],
    ],
    14,
  );
  bulb.rotateX(Math.PI / 2);
  a.add("keel-ballast", bulb, m.anodized, "hull", 380, {
    kitTag: "ballast",
    collider: true,
    position: plan.submerged([0, -2.08, -0.66]),
    explodeOffset: [0, -0.82, 0],
  });
  a.box("aux-inboard-diesel", plan.stern([0, -0.38, -2.28]), [0.46 * plan.beam, 0.34, 0.62 * plan.length], m.trim, "propulsion", 420, {
    kitTag: "engine",
    collider: false,
    explodeOffset: [0, -0.22, -0.32],
  });
  a.box("aft-bilge-trim-tank", plan.stern([0, -0.34, -2.92]), [0.68 * plan.beam, 0.24, 0.56 * plan.length], m.anodized, "hull", 340, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.26, -0.42],
  });

  addKitHydroRudder(a, "rudder-blade", plan.stern([0, -0.32, -3.14]), m, {
    rootChord: 0.44,
    tipChord: 0.28,
    span: 1.06,
    thicknessRatio: 0.12,
    sweepM: 0.12,
    material: m.lower,
    massKg: 24,
    maxDeflectionRad: 0.42,
    propWashShare: 0.65,
    propDiskAreaM2: Math.PI * 0.14 ** 2,
    stockTopY: 0.74,
    tillerLengthM: 0.96,
    explodeOffset: [0, -0.45, -0.55],
  });

  a.socket({ id: "mast-step", position: plan.point([0, 1.05, 0.5]), normal: [0, 1, 0], kind: "mast", clearanceM: 0 });
  a.strut("mast", plan.point([0, 1.02, 0.5]), plan.point([0, 9.28, 0.5]), 0.072, m.metal, "rigging", 60, 0.04, 12, { kitTag: "mast" });
  for (const [tier, sy, span] of [
    [0, 4.45, 0.88],
    [1, 6.85, 0.62],
  ] as const) {
    a.strut(`spreader-port-${tier}`, plan.point([0.05, sy, 0.5]), plan.point([span, sy, 0.44]), 0.022, m.metal, "rigging", 1.1, 0.016, 8, { kitTag: "mast" });
    a.strut(`spreader-stbd-${tier}`, plan.point([-span, sy, 0.44]), plan.point([-0.05, sy, 0.5]), 0.016, m.metal, "rigging", 1.1, 0.022, 8, { kitTag: "mast" });
  }
  a.box("masthead-lamp", plan.point([0, 9.34, 0.5]), [0.09, 0.11, 0.09], m.lampMast, "glazing", 0.5, { kitTag: "glazing", collider: false });

  a.socket({ id: "boom-gooseneck", position: plan.point([0, 1.65, 0.46]), normal: [0, 0, -1], kind: "mast", clearanceM: 0 });
  a.strut("boom", plan.point([0, 1.65, 0.42]), plan.point([0, 1.65, -2.68]), 0.048, m.metal, "rigging", 18, 0.036, 10, { kitTag: "mast" });
  a.strut("boom-vang", plan.point([0, 1.18, 0.44]), plan.point([0, 1.63, -0.45]), 0.02, m.anodized, "rigging", 2.4, 0.016, 8, { kitTag: "mast" });

  const mainsail = buildCamberedSailGeometry({
    tack: plan.point([0.02, 1.72, 0.39]),
    clew: plan.point([0.22, 1.74, -2.58]),
    head: plan.point([0.02, 8.92, 0.46]),
    camberM: 0.34,
    billowDir: [1, 0.05, -0.12],
    roachM: 0.24,
    cols: 8,
    rows: 11,
    thicknessM: 0.008,
  });
  a.add("mainsail", mainsail, m.sail, "sail", 14, {
    kitTag: "sail",
    collider: false,
    explodeOffset: [0.55, 0.38, -0.15],
  });

  const jib = buildCamberedSailGeometry({
    tack: plan.point([-0.01, 0.86, 3.22]),
    clew: plan.point([0.52, 1.52, 0.36]),
    head: plan.point([0, 8.38, 0.56]),
    camberM: 0.28,
    billowDir: [1, 0.04, -0.18],
    roachM: 0.08,
    cols: 7,
    rows: 10,
    thicknessM: 0.007,
  });
  a.add("jib", jib, m.sail, "sail", 10, {
    kitTag: "sail",
    collider: false,
    explodeOffset: [-0.48, 0.34, 0.28],
  });

  const rigging: [Vec3, Vec3][] = [
    [[-1.06, 0.54, 0.15], [0, 8.95, 0.5]],
    [[1.06, 0.54, 0.15], [0, 8.95, 0.5]],
    [[0, 0.73, 3.34], [0, 8.52, 0.52]],
    [[0, 0.49, -3.32], [0, 9.18, 0.5]],
  ];
  rigging.forEach(([start, end], index) =>
    a.strut(`standing-rig-${index}`, plan.point(start), plan.point(end), 0.009, m.metal, "rigging", 0.8, 0.009, 6, { kitTag: "mast" }),
  );

  a.tube(
    "bow-pulpit",
    plan.path([
      [-0.44, 0.66, 2.55],
      [-0.36, 1.12, 2.75],
      [0, 1.18, 3.45],
      [0.36, 1.12, 2.75],
      [0.44, 0.66, 2.55],
    ]),
    0.016,
    m.metal,
    "hardware",
    3.8,
    { kitTag: "rail", tubularSegments: 18, radialSegments: 7 },
  );

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    const winch = makeLathe(
      [
        [0, 0],
        [0.075, 0],
        [0.075, 0.03],
        [0.056, 0.04],
        [0.056, 0.11],
        [0.07, 0.13],
        [0, 0.135],
      ],
      12,
    );
    a.add(`sheet-winch-${tag}`, winch, m.brass, "hardware", 3.2, {
      kitTag: "winch",
      collider: false,
      position: plan.point([side * 0.76, 0.61, -1.35]),
    });
    a.cleat(`stern-cleat-${tag}`, plan.point([side * 0.68, 0.48, -3.18]), m.metal, 0.17);
    a.cleat(`bow-cleat-${tag}`, plan.point([side * 0.34, 0.68, 2.72]), m.metal, 0.17);
  }
  a.navLamps(plan.point([0.26, 0.72, 2.96]), plan.point([-0.26, 0.72, 2.96]), m, 0.8);

  a.add("aux-folding-prop", makeKitPropellerGeometry(3, 0.14, 0.038), m.brass, "propulsion", 2.4, {
    kitTag: "propeller",
    collider: false,
    position: plan.stern([0, -0.44, -2.55]),
    actuation: { kind: "prop-spin", axis: "z", gain: 1.0 },
  });

  a.thrusterPair("auxiliary-forward", "auxiliary-reverse", plan.stern([0, -0.38, -2.85]), 1800, 1.35);
  a.socket({ id: "IK_Hips_Helm", position: plan.point([0.4, 0.1, -2.25]), normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.anchors = { helm: plan.point([0.4, 0.05, -2.15]), rider: plan.point([0.4, 0.08, -2.15]), camera: plan.point([0, 1.2, 0]) };
  a.features.push("ballast", "mast-and-boom", "working-sails", "four-stays", "auxiliary-engine");
  return a.finish();
}
