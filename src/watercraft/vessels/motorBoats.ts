import { deckPlan, type HullDimensions } from "./hullLoft.ts";
import {
  buildLatticeQuadShellGeometry as buildQuadShellGeometry,
  extrudeProfileGeometry as extrudeProfile,
  type ShellFace,
  type Vec3,
} from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { addModularHull, buildHullLoft, type HullStation } from "./hullLoft.ts";
import { addKitBenchSeat, addKitBucketSeat, addKitOutboardMotor } from "./kitParts.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

export function buildFishingBoat(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "fishing",
    family: "motorboat",
    label: "Fishing boat",
    description: "A 5.2 m center-console skiff with bow casting deck, livewell, tubular grab arch, bolstered pedestal seats, and steerable outboard.",
    dimensions: { length: 5.2 * (dims.lengthScale ?? 1), width: 1.96 * (dims.beamScale ?? 1), height: 1.55 },
    designMassKg: 696,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#e8e3ce",
      hullSecondary: "#d1cbb4",
      lower: "#254e54",
      bootstripe: "#42776c",
      accent: "#42776c",
      deck: "#c2bca7",
      fabric: "#2b4a4e",
      cushion: "#dfd9c7",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [
    { z: -2.6, width: 0.78, chineWidth: 0.63, bottomY: -0.42, chineY: -0.28, sheerY: 0.58 },
    { z: -1.65, width: 0.95, chineWidth: 0.72, bottomY: -0.52, chineY: -0.33, sheerY: 0.6, deck: false },
    { z: -0.55, width: 0.99, chineWidth: 0.73, bottomY: -0.55, chineY: -0.33, sheerY: 0.62, deck: false },
    { z: 0.45, width: 0.97, chineWidth: 0.68, bottomY: -0.54, chineY: -0.31, sheerY: 0.65, deck: false },
    { z: 1.5, width: 0.72, chineWidth: 0.45, bottomY: -0.32, chineY: -0.15, sheerY: 0.7 },
    { z: 2.6, width: 0.06, chineWidth: 0.04, bottomY: 0.12, chineY: 0.3, sheerY: 0.76 },
  ];

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "fishing", stations, thickness: 0.048, subdivisions: 3 });
  addModularHull(a, loft, m, 365, { rubRailRadius: 0.028 });

  a.box("bilge-fuel-tank", plan.submerged([0, -0.36, 0.25]), [0.68 * plan.beam, 0.22, 1.35 * plan.length], m.anodized, "propulsion", 72, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.46, 0],
  });

  a.box("cockpit-sole", plan.point([0, 0.015, -0.48]), [1.34 * plan.beam, 0.05, 2.68 * plan.length], m.deck, "deck", 34, { collider: true, walkable: true });
  a.box("bow-casting-deck", plan.point([0, 0.31, 1.28]), [1.14 * plan.beam, 0.055, 0.96 * plan.length], m.deck, "deck", 22, { collider: true });
  a.box("bow-locker-hatch", plan.point([0, 0.348, 1.28]), [0.64 * plan.beam, 0.024, 0.56 * plan.length], m.hullSecondary, "deck", 5.5, {
    collider: false,
    explodeOffset: [0, 0.56, 0.25],
  });
  a.box("bow-anchor-roller", plan.point([0, 0.77, 2.52]), [0.11, 0.045, 0.34 * plan.length], m.metal, "hardware", 2.4, { collider: false });
  a.box("stern-livewell-box", plan.point([0, 0.24, -2.06]), [0.76 * plan.beam, 0.42, 0.44 * plan.length], m.hullSecondary, "interior", 18, { collider: true });
  a.box("stern-livewell-lid", plan.point([0, 0.462, -2.06]), [0.58 * plan.beam, 0.026, 0.34 * plan.length], m.teak, "deck", 3.2, {
    collider: false,
    explodeOffset: [0, 0.52, -0.25],
  });

  const consoleBody = extrudeProfile(
    [
      [-0.27, 0],
      [0.27, 0],
      [0.25, 0.74],
      [0.06, 0.98],
      [-0.23, 0.94],
    ],
    [],
    0.62,
    "XY",
    0,
    { cornerRadiusM: 0.03, bevelM: 0.016 },
  );
  consoleBody.rotateY(Math.PI / 2);
  a.add("center-console", consoleBody, m.hull, "interior", 42, {
    kitTag: "console",
    collider: true,
    position: plan.point([0, 0.04, 0.22]),
  });
  a.box("console-access-door", plan.point([0.315, 0.42, 0.24]), [0.022, 0.52, 0.36 * plan.length], m.hullSecondary, "interior", 3.2, {
    kitTag: "console",
    collider: false,
    explodeOffset: [0.46, 0.22, 0],
  });
  a.box("console-dash-panel", plan.point([0, 0.87, -0.045]), [0.5 * plan.beam, 0.22, 0.03], m.trim, "interior", 2.4, {
    kitTag: "console",
    collider: false,
    rotation: [0.24, 0, 0],
  });
  a.box("sonar-display", plan.point([0.09, 1.07, 0.16]), [0.22 * plan.beam, 0.14, 0.08], m.trim, "hardware", 1.8, { kitTag: "console", collider: false });
  a.box("sonar-screen", plan.point([0.09, 1.07, 0.116]), [0.18, 0.1, 0.014], m.lampMast, "glazing", 0.3, { kitTag: "glazing", collider: false });
  a.box("console-windscreen", plan.point([0, 1.19, 0.22]), [0.56 * plan.beam, 0.36, 0.38 * plan.length], m.glass, "glazing", 3.6, { kitTag: "glazing", collider: false });
  a.tube(
    "console-grab-arch",
    plan.path([
      [-0.32, 0.74, 0.02],
      [-0.32, 1.38, 0.06],
      [-0.24, 1.44, 0.26],
      [0.24, 1.44, 0.26],
      [0.32, 1.38, 0.06],
      [0.32, 0.74, 0.02],
    ]),
    0.016,
    m.metal,
    "hardware",
    4.2,
    { kitTag: "rail", tubularSegments: 22, radialSegments: 7, explodeOffset: [0, 0.72, 0.08] },
  );
  a.helmWheel("helm-wheel", plan.point([-0.11, 0.86, -0.09]), m.metal, 0.17, 0.34, 5);
  a.box("throttle-binnacle", plan.point([0.16, 0.91, -0.03]), [0.07, 0.12, 0.11], m.anodized, "hardware", 1.4, {
    kitTag: "steering",
    collider: false,
  });

  for (const [index, x] of [-0.46, 0.46].entries()) {
    addKitBucketSeat(a, `angler-seat-${index}`, plan.point([x, 0.04, -1.32]), m, {
      scale: 0.92,
      pedestalHeightM: 0.34,
      headrest: false,
      massKg: 13,
    });
  }

  const rods: [number, number][] = [
    [-0.86, -1.78],
    [0.86, -1.78],
    [-0.89, 0.62],
    [0.89, 0.62],
  ];
  rods.forEach(([x, z], index) =>
    a.strut(`rod-holder-${index}`, plan.point([x, 0.57, z]), plan.point([x * 1.03, 0.89, z - 0.09]), 0.026, m.metal, "hardware", 0.45, 0.031, 8),
  );
  const cleatCoords: [number, number][] = [
    [-0.68, -2.28],
    [0.68, -2.28],
    [-0.56, 1.72],
    [0.56, 1.72],
  ];
  cleatCoords.forEach(([x, z], index) => a.cleat(`cleat-${index}`, plan.point([x, 0.62, z]), m.metal, 0.16));
  a.navLamps(plan.point([0.42, 0.72, 2.02]), plan.point([-0.42, 0.72, 2.02]), m, 0.85);

  addKitOutboardMotor(a, m, (-2.74) * plan.length, 0.05, 2800, "small");

  a.socket({ id: "IK_Hips_Helm", position: plan.point([0, 0.05, -0.35]), normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.socket({ id: "Socket_Turret", position: plan.point([0, 0.64, 1.35]), normal: [0, 1, 0], kind: "fitting", clearanceM: 0.02 });
  a.anchors = { helm: plan.point([0, 0.05, -0.35]), rider: plan.point([0, 0.05, -0.35]), camera: plan.point([0, 0.6, 0]) };
  a.features.push("small-outboard", "center-console", "four-rod-holders", "self-draining-sole");
  return a.finish();
}

export function buildSpeedBoat(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "speed",
    family: "motorboat",
    label: "Speed boat",
    description: "A 7.4 m deep-V performance runabout with bolstered racing buckets, framed windscreen, sunpad, trim tabs, and steerable outboard.",
    dimensions: { length: 7.4 * (dims.lengthScale ?? 1), width: 2.36 * (dims.beamScale ?? 1), height: 1.55 },
    designMassKg: 1416,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ebeef0",
      hullSecondary: "#cdd5da",
      lower: "#132938",
      bootstripe: "#ee4832",
      accent: "#ee4832",
      deck: "#d6dce0",
      teak: "#a97d4f",
      fabric: "#17252c",
      cushion: "#e6e2d6",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [
    { z: -3.7, width: 0.96, chineWidth: 0.84, bottomY: -0.62, chineY: -0.38, sheerY: 0.48 },
    { z: -2.5, width: 1.16, chineWidth: 0.9, bottomY: -0.76, chineY: -0.43, sheerY: 0.5 },
    { z: -1.35, width: 1.19, chineWidth: 0.84, bottomY: -0.84, chineY: -0.43, sheerY: 0.52, deck: false },
    { z: -0.2, width: 1.17, chineWidth: 0.75, bottomY: -0.87, chineY: -0.41, sheerY: 0.55, deck: false },
    { z: 1.25, width: 0.91, chineWidth: 0.5, bottomY: -0.63, chineY: -0.25, sheerY: 0.62, deck: false },
    { z: 2.65, width: 0.48, chineWidth: 0.22, bottomY: -0.2, chineY: 0.08, sheerY: 0.68 },
    { z: 3.7, width: 0.035, chineWidth: 0.025, bottomY: 0.28, chineY: 0.42, sheerY: 0.71 },
  ];

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "speed", stations, thickness: 0.054, subdivisions: 3 });
  addModularHull(a, loft, m, 760, { rubRailRadius: 0.03, rubRailMaterial: m.anodized });

  a.box("bilge-fuel-ballast-cell", plan.submerged([0, -0.62, 0.72]), [0.86 * plan.beam, 0.26, 1.95 * plan.length], m.anodized, "propulsion", 235, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.52, 0.12],
  });

  a.box("cockpit-sole", plan.point([0, -0.03, 0.05]), [1.46 * plan.beam, 0.058, 2.58 * plan.length], m.teak, "deck", 46, { collider: true, walkable: true });
  a.box("foredeck-center-strake", plan.point([0, 0.695, 2.32]), [0.14, 0.03, 1.55 * plan.length], m.accent, "deck", 3.5, { collider: false });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`foredeck-hatch-${tag}`, plan.point([side * 0.28, 0.675, 1.98]), [0.32 * plan.beam, 0.024, 0.42 * plan.length], m.glass, "glazing", 2.1, {
      kitTag: "glazing",
      collider: false,
      explodeOffset: [side * 0.25, 0.55, 0.25],
    });
    a.tube(
      `bow-rail-${tag}`,
      plan.path([
        [side * 0.68, 0.65, 1.45],
        [side * 0.56, 0.75, 2.08],
        [side * 0.34, 0.77, 2.82],
        [side * 0.14, 0.73, 3.26],
      ]),
      0.016,
      m.metal,
      "hardware",
      2.2,
      { kitTag: "rail", tubularSegments: 18, radialSegments: 7 },
    );
  }

  a.box("helm-dash-pod", plan.point([-0.46, 0.44, 0.92]), [0.64 * plan.beam, 0.34, 0.42 * plan.length], m.trim, "interior", 14, { kitTag: "console", collider: true });
  a.box("copilot-dash-pod", plan.point([0.46, 0.44, 0.92]), [0.64 * plan.beam, 0.34, 0.42 * plan.length], m.trim, "interior", 12, { kitTag: "console", collider: true });
  a.box("helm-gauge-cluster", plan.point([-0.46, 0.53, 0.705]), [0.44 * plan.beam, 0.14, 0.02], m.lampMast, "glazing", 0.5, {
    kitTag: "glazing",
    collider: false,
  });
  a.helmWheel("sport-helm-wheel", plan.point([-0.46, 0.48, 0.65]), m.metal, 0.18, 0.26, 3);
  a.box("sport-throttle-lever", plan.point([-0.08, 0.46, 0.56]), [0.08, 0.16, 0.18], m.anodized, "hardware", 2.0, {
    kitTag: "steering",
    collider: false,
  });

  const windscreenFaces: [Vec3, Vec3, Vec3, Vec3][] = [
    [[-0.86, 0.58, 1.05], [0.86, 0.58, 1.05], [0.71, 1.02, 0.82], [-0.71, 1.02, 0.82]],
    [[-0.92, 0.56, 0.22], [-0.86, 0.58, 1.05], [-0.71, 1.02, 0.82], [-0.76, 0.88, 0.18]],
    [[0.86, 0.58, 1.05], [0.92, 0.56, 0.22], [0.76, 0.88, 0.18], [0.71, 1.02, 0.82]],
  ];
  a.add("aperture-windscreen", buildQuadShellGeometry(windscreenFaces.map(([p, q, r, s]): ShellFace => [plan.point(p), plan.point(q), plan.point(r), plan.point(s)]), 0.011), m.glass, "glazing", 13, {
    kitTag: "glazing",
    collider: false,
    explodeOffset: [0, 0.64, 0.18],
  });
  a.tube(
    "windscreen-top-frame",
    plan.path([
      [-0.76, 0.885, 0.18],
      [-0.71, 1.025, 0.82],
      [0, 1.045, 0.86],
      [0.71, 1.025, 0.82],
      [0.76, 0.885, 0.18],
    ]),
    0.016,
    m.anodized,
    "hardware",
    2.6,
    { kitTag: "rail", tubularSegments: 20, radialSegments: 7, explodeOffset: [0, 0.72, 0.2] },
  );

  for (const [index, x] of [-0.46, 0.46].entries()) {
    addKitBucketSeat(a, `racing-bucket-${index}`, plan.point([x, 0.01, 0.18]), m, {
      scale: 1.04,
      headrest: true,
      massKg: 15,
    });
  }
  addKitBenchSeat(a, "aft-bench", plan.point([0, 0.0, -1.02]), 1.46 * plan.beam, 0.52, m, {
    heightM: 0.32,
    backrestHeightM: 0.28,
    facing: "forward",
    massKg: 35,
  });

  a.box("engine-hatch", plan.point([0, 0.52, -2.28]), [1.66 * plan.beam, 0.08, 1.62 * plan.length], m.hull, "deck", 34, { collider: true });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`sunpad-cushion-${tag}`, plan.point([side * 0.4, 0.585, -2.24]), [0.72 * plan.beam, 0.065, 1.38 * plan.length], m.cushion, "furniture", 6.5, {
      kitTag: "seat",
      collider: false,
      explodeOffset: [side * 0.22, 0.55, -0.18],
    });
    a.box(`intake-scoop-${tag}`, plan.point([side * 0.54, 0.62, -2.86]), [0.22 * plan.beam, 0.08, 0.38 * plan.length], m.accent, "hardware", 1.8, {
      collider: false,
    });
  }

  a.box("swim-platform", plan.point([0, 0.14, -3.52]), [1.68 * plan.beam, 0.06, 0.42 * plan.length], m.teak, "deck", 18, { collider: true });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`trim-tab-${tag}`, plan.stern([side * 0.64, -0.44, -3.72]), [0.36 * plan.beam, 0.02, 0.32 * plan.length], m.metal, "propulsion", 2.2, {
      collider: false,
    });
    a.strut(
      `trim-actuator-${tag}`,
      plan.stern([side * 0.64, -0.16, -3.66]),
      plan.stern([side * 0.64, -0.43, -3.78]),
      0.018,
      m.anodized,
      "propulsion",
      0.9,
      0.014,
      8,
    );
    a.cleat(`stern-cleat-${tag}`, plan.point([side * 0.84, 0.51, -3.32]), m.metal, 0.18);
    a.cleat(`bow-cleat-${tag}`, plan.point([side * 0.62, 0.66, 2.15]), m.metal, 0.18);
  }
  a.navLamps(plan.point([0.54, 0.69, 2.48]), plan.point([-0.54, 0.69, 2.48]), m, 0.95);

  addKitOutboardMotor(a, m, (-3.9) * plan.length, 0.05, 11800, "performance");

  a.socket({ id: "IK_Hips_Helm", position: plan.point([-0.46, 0.1, 0.2]), normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.anchors = { helm: plan.point([-0.46, 0.05, -0.25]), rider: plan.point([-0.46, 0.12, 0.2]), camera: plan.point([0, 0.6, 0]) };
  a.features.push("deep-v", "racing-buckets", "trim-tabs", "high-output");
  return a.finish();
}
