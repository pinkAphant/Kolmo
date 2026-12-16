import {
  buildLoftedSolid,
  extrudeProfile,
  makeLathe,
  makeRing,
  type Vec2,
} from "../cad/index.js";
import { VesselAssembly } from "./assembly.js";
import { addModularHull, buildHullLoft, type HullStation } from "./hullLoft.js";
import { addKitHandlebar, addKitPwcSaddle } from "./kitParts.js";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.js";
import { VESSEL_PART_CATALOG } from "./partCatalog.js";
import type { VesselLoadout, VesselRig, VesselSpec } from "./types.js";

const STATIONS: HullStation[] = [
  { z: -1.65, width: 0.54, chineWidth: 0.42, bottomY: -0.34, chineY: -0.22, sheerY: 0.27 },
  { z: -1.05, width: 0.70, chineWidth: 0.53, bottomY: -0.45, chineY: -0.30, sheerY: 0.31, deck: false },
  { z: -0.35, width: 0.72, chineWidth: 0.55, bottomY: -0.47, chineY: -0.31, sheerY: 0.33, deck: false },
  { z: 0.32, width: 0.70, chineWidth: 0.53, bottomY: -0.45, chineY: -0.29, sheerY: 0.36, deck: false },
  { z: 0.92, width: 0.54, chineWidth: 0.39, bottomY: -0.30, chineY: -0.17, sheerY: 0.43 },
  { z: 1.65, width: 0.06, chineWidth: 0.045, bottomY: 0.06, chineY: 0.14, sheerY: 0.52 },
];

export function buildJetSki(loadout: VesselLoadout = {}): VesselRig {
  const selected: Record<string, string> = {};
  for (const socket of VESSEL_PART_CATALOG.jetski) {
    const variantId = loadout[socket.id] ?? socket.defaultVariantId;
    if (!socket.variants.some((variant) => variant.id === variantId)) {
      throw new Error(`jetski socket ${socket.id} has no compatible variant ${variantId}`);
    }
    selected[socket.id] = variantId;
  }
  for (const socketId of Object.keys(loadout)) {
    if (!(socketId in selected)) throw new Error(`jetski has no configurable socket ${socketId}`);
  }
  const saddleVariant = selected["rider-seat"]!;
  const nozzleVariant = selected.waterjet!;

  const spec: VesselSpec = {
    id: "jetski",
    family: "personal",
    label: "Jet ski",
    description: "Modular sit-down personal watercraft with low-bilge 3-cylinder marine engine, sculpted cowling, open footwells, and articulated waterjet.",
    dimensions: { length: 3.3, width: 1.44, height: 1.24 },
    designMassKg: 445,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ece9dc",
      hullSecondary: "#d2cfc1",
      lower: "#153a43",
      bootstripe: "#f55a34",
      accent: "#f55a34",
      trim: "#18272c",
      anodized: "#2e4b56",
      fabric: "#192f34",
      cushion: "#355258",
    },
  };

  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec, selected);
  const loft = buildHullLoft({ id: "jetski", stations: STATIONS, thickness: 0.036, subdivisions: 3 });
  addModularHull(a, loft, m, 186, { rubRailRadius: 0.025 });

  a.features.push("footwells", "saddle", "handlebar", "intake-grate", "ride-plate", "pump-nozzle", "bilge-engine");

  // Low-bilge 3-cylinder marine engine block & forward fuel/battery cell keep CoM low & forward to eliminate backflip torque
  a.box("bilge-marine-engine", [0, -0.31, 0.12], [0.36, 0.24, 0.62], m.anodized, "propulsion", 116, {
    kitTag: "engine",
    collider: false,
    explodeOffset: [0, -0.44, 0.04],
  });
  a.box("forward-fuel-battery-cell", [0, -0.33, 0.64], [0.34, 0.18, 0.44], m.trim, "propulsion", 68, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.46, 0.24],
  });

  // Sealed inner cockpit sub-deck floor enclosing the bilge cleanly beneath the footwells and center tunnel
  const subDeckPts: Vec2[] = [
    [-0.50, -1.04],
    [0.50, -1.04],
    [0.57, -0.35],
    [0.54, 0.34],
    [0.42, 0.88],
    [-0.42, 0.88],
    [-0.54, 0.34],
    [-0.57, -0.35],
  ];
  // XZ plane maps [x, y2d] -> [x, depth, -y2d], so negate z coordinates
  const subDeckGeo = extrudeProfile(
    subDeckPts.map(([x, z]) => [x, -z] as Vec2),
    [],
    0.056,
    "XZ",
    0.092,
  );
  a.add("cockpit-subdeck-floor", subDeckGeo, m.hullSecondary, "deck", 12, {
    kitTag: "deck",
    collider: true,
    explodeOffset: [0, 0.16, 0],
  });

  // Full-width stern reboarding deck platform + non-skid mat flush under cleats & transom gunwale
  const sternDeckPts: Vec2[] = [
    [-0.51, -1.62],
    [0.51, -1.62],
    [0.64, -0.98],
    [-0.64, -0.98],
  ];
  const sternDeckGeo = extrudeProfile(
    sternDeckPts.map(([x, z]) => [x, -z] as Vec2),
    [],
    0.056,
    "XZ",
    0.256,
  );
  a.add("stern-reboarding-deck", sternDeckGeo, m.hull, "deck", 9.5, {
    kitTag: "deck",
    collider: true,
    explodeOffset: [0, 0.34, -0.26],
  });
  a.box("stern-reboarding-mat", [0, 0.289, -1.32], [0.68, 0.012, 0.48], m.rubber, "deck", 1.2, {
    kitTag: "deck",
    collider: false,
    explodeOffset: [0, 0.42, -0.28],
  });
  // Transverse step bulkhead closing the transition from footwells up to the stern reboarding deck
  a.box("aft-footwell-bulkhead", [0, 0.175, -1.01], [1.14, 0.21, 0.075], m.hull, "deck", 4.2, {
    kitTag: "deck",
    collider: false,
    explodeOffset: [0, 0.26, -0.18],
  });

  // Sculpted full-height center engine-tunnel cowling connecting cockpit floor seamlessly to saddle & steering console
  const tunnelCowling = buildLoftedSolid([
    [
      [-0.27, 0.08, -1.02],
      [0.27, 0.08, -1.02],
      [0.23, 0.24, -1.02],
      [0.19, 0.33, -1.02],
      [-0.19, 0.33, -1.02],
      [-0.23, 0.24, -1.02],
    ],
    [
      [-0.28, 0.08, -0.35],
      [0.28, 0.08, -0.35],
      [0.24, 0.25, -0.35],
      [0.2, 0.34, -0.35],
      [-0.2, 0.34, -0.35],
      [-0.24, 0.25, -0.35],
    ],
    [
      [-0.28, 0.08, 0.32],
      [0.28, 0.08, 0.32],
      [0.25, 0.28, 0.32],
      [0.21, 0.39, 0.32],
      [-0.21, 0.39, 0.32],
      [-0.25, 0.28, 0.32],
    ],
    [
      [-0.3, 0.08, 0.88],
      [0.3, 0.08, 0.88],
      [0.32, 0.34, 0.88],
      [0.26, 0.44, 0.88],
      [-0.26, 0.44, 0.88],
      [-0.32, 0.34, 0.88],
    ],
  ]);
  a.add("center-engine-tunnel", tunnelCowling, m.hull, "deck", 14.5, {
    kitTag: "console",
    collider: true,
    explodeOffset: [0, 0.28, 0],
  });

  // Molded side gunwale coaming bolsters, footwell non-skid trays, rear sponsons, and mooring cleats
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    const bolster = buildLoftedSolid([
      [
        [side * 0.53, 0.08, -1.02],
        [side * 0.65, 0.08, -1.02],
        [side * 0.66, 0.29, -1.02],
        [side * 0.55, 0.31, -1.02],
      ],
      [
        [side * 0.55, 0.08, -0.35],
        [side * 0.68, 0.08, -0.35],
        [side * 0.68, 0.31, -0.35],
        [side * 0.57, 0.33, -0.35],
      ],
      [
        [side * 0.53, 0.08, 0.32],
        [side * 0.66, 0.08, 0.32],
        [side * 0.66, 0.34, 0.32],
        [side * 0.54, 0.36, 0.32],
      ],
      [
        [side * 0.4, 0.08, 0.88],
        [side * 0.52, 0.08, 0.88],
        [side * 0.52, 0.41, 0.88],
        [side * 0.39, 0.43, 0.88],
      ],
    ]);
    a.add(`gunwale-bolster-${tag}`, bolster, m.hull, "deck", 5.8, {
      kitTag: "deck",
      collider: false,
      explodeOffset: [side * 0.42, 0.28, 0],
    });
    a.box(`footwell-tray-${tag}`, [side * 0.41, 0.128, -0.14], [0.24, 0.026, 1.62], m.rubber, "interior", 2.6, {
      kitTag: "deck",
      collider: true,
      explodeOffset: [side * 0.34, 0.3, -0.05],
    });
    for (let rib = 0; rib < 4; rib += 1) {
      a.box(
        `footwell-grip-${tag}-${rib}`,
        [side * 0.41, 0.145, -0.72 + rib * 0.34],
        [0.18, 0.01, 0.12],
        m.trim,
        "interior",
        0.15,
        { kitTag: "deck", collider: false, explodeOffset: [side * 0.38, 0.36, -0.05] },
      );
    }
    const sponson = extrudeProfile(
      [
        [-0.38, -0.03],
        [0.38, -0.02],
        [0.32, 0.048],
        [-0.36, 0.052],
      ],
      [],
      0.048,
      "XY",
      0,
      { cornerRadiusM: 0.012, bevelM: 0.008 },
    );
    sponson.rotateY(Math.PI / 2);
    a.add(`aft-sponson-${tag}`, sponson, m.accent, "hardware", 2.2, {
      kitTag: "fender",
      collider: false,
      position: [side * 0.60, -0.16, -1.16],
      explodeOffset: [side * 0.62, -0.12, -0.22],
    });
    a.cleat(`stern-cleat-${tag}`, [side * 0.42, 0.284, -1.42], m.metal, 0.13);
  }

  // Sculpted bow storage hood + intake cowling + side mirrors with stalks
  const bowHood = buildLoftedSolid([
    [
      [-0.34, 0.41, 0.72],
      [0.34, 0.41, 0.72],
      [0.25, 0.65, 0.72],
      [0, 0.70, 0.72],
      [-0.25, 0.65, 0.72],
    ],
    [
      [-0.26, 0.44, 1.08],
      [0.26, 0.44, 1.08],
      [0.19, 0.61, 1.08],
      [0, 0.65, 1.08],
      [-0.19, 0.61, 1.08],
    ],
    [
      [-0.12, 0.49, 1.44],
      [0.12, 0.49, 1.44],
      [0.09, 0.56, 1.44],
      [0, 0.58, 1.44],
      [-0.09, 0.56, 1.44],
    ],
  ]);
  a.add("bow-storage-hood", bowHood, m.accent, "deck", 8.0, {
    kitTag: "hull-bow",
    collider: true,
    explodeOffset: [0, 0.52, 0.38],
  });

  // Steering tower cowling seated directly into center tunnel + digital instrument visor & backlit screen
  const consoleGeometry = extrudeProfile(
    [
      [-0.28, 0],
      [0.30, 0],
      [0.22, 0.61],
      [-0.04, 0.71],
      [-0.25, 0.38],
    ],
    [],
    0.40,
    "XY",
    0,
    { cornerRadiusM: 0.035, bevelM: 0.018 },
  );
  consoleGeometry.rotateY(Math.PI / 2);
  a.add("steering-console", consoleGeometry, m.hull, "interior", 10.5, {
    kitTag: "console",
    collider: true,
    position: [0, 0.33, 0.62],
    explodeOffset: [0, 0.48, 0.18],
  });
  a.strut("steering-column-stem", [0, 0.94, 0.55], [0, 1.10, 0.55], 0.034, m.anodized, "hardware", 1.4, 0.03, 10, {
    kitTag: "steering",
    explodeOffset: [0, 0.66, 0.15],
  });
  a.box("gauge-visor", [0, 0.96, 0.50], [0.29, 0.16, 0.09], m.trim, "hardware", 0.9, {
    kitTag: "console",
    collider: false,
    rotation: [-0.28, 0, 0],
    explodeOffset: [0, 0.6, 0.12],
  });
  a.box("instrument-display", [0, 0.955, 0.452], [0.23, 0.11, 0.018], m.lampMast, "glazing", 0.35, {
    kitTag: "glazing",
    collider: false,
    rotation: [-0.28, 0, 0],
    explodeOffset: [0, 0.64, 0.08],
  });

  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    a.strut(
      `wing-mirror-stalk-${tag}`,
      [side * 0.17, 0.80, 0.72],
      [side * 0.32, 0.83, 0.72],
      0.022,
      m.trim,
      "hardware",
      0.25,
      0.018,
      8,
      { kitTag: "console", explodeOffset: [side * 0.44, 0.42, 0.2] },
    );
    a.box(`wing-mirror-pod-${tag}`, [side * 0.34, 0.83, 0.72], [0.11, 0.075, 0.16], m.trim, "hardware", 0.45, {
      kitTag: "console",
      collider: false,
      rotation: [0, side * -0.22, 0],
      explodeOffset: [side * 0.52, 0.42, 0.2],
    });
    a.box(`wing-mirror-glass-${tag}`, [side * 0.35, 0.83, 0.638], [0.082, 0.052, 0.012], m.glass, "glazing", 0.1, {
      kitTag: "glazing",
      collider: false,
      rotation: [0, side * -0.22, 0],
      explodeOffset: [side * 0.56, 0.42, 0.16],
    });
  }

  // Reusable shared steerable handlebar kit (locally pivoted around steering column)
  addKitHandlebar(a, [0, 1.08, 0.52], m, { spanM: 0.92, gainRad: 0.36 });

  // Reusable shared PWC saddle kit (with variant mass difference preserved)
  const sport = saddleVariant === "sport-saddle";
  addKitPwcSaddle(a, m, {
    sport,
    socketId: "rider-seat",
    variantId: saddleVariant,
  });

  // Under-hull machined intake grate, cast ride plate, axial waterjet pump, spinning impeller, & articulated steering nozzle
  for (let index = 0; index < 7; index += 1) {
    a.box(
      `intake-slat-${index}`,
      [-0.21 + index * 0.07, -0.458, -0.28],
      [0.02, 0.016, 0.48],
      m.metal,
      "propulsion",
      0.24,
      { kitTag: "propulsion", collider: false, explodeOffset: [0, -0.5, -0.1] },
    );
  }
  a.box("ride-plate", [0, -0.355, -1.32], [0.58, 0.028, 0.56], m.anodized, "propulsion", 18, {
    kitTag: "propulsion",
    collider: false,
    explodeOffset: [0, -0.52, -0.32],
  });

  const pumpProfile: Vec2[] = [
    [0.02, 0],
    [0.135, 0],
    [0.135, 0.24],
    [0.118, 0.36],
    [0.104, 0.44],
    [0.02, 0.44],
  ];
  const pump = makeLathe(pumpProfile, 16);
  pump.rotateX(-Math.PI / 2);
  a.add("jet-pump", pump, m.metal, "propulsion", 22, {
    kitTag: "propulsion",
    collider: false,
    position: [0, -0.27, -1.12],
    explodeOffset: [0, -0.34, -0.45],
  });

  const impellerHub = makeLathe(
    [
      [0, 0],
      [0.042, 0.01],
      [0.036, 0.11],
      [0, 0.13],
    ],
    12,
  );
  impellerHub.rotateX(-Math.PI / 2);
  a.add("jet-impeller", impellerHub, m.brass, "propulsion", 2.4, {
    kitTag: "propeller",
    collider: false,
    position: [0, -0.27, -1.42],
    actuation: { kind: "prop-spin", axis: "z", gain: 1.4 },
    explodeOffset: [0, -0.34, -0.58],
  });

  const highFlow = nozzleVariant === "high-flow-nozzle";
  const nozzle = highFlow ? makeRing(0.155, 0.108, 0.23, 18) : makeRing(0.138, 0.094, 0.19, 16);
  nozzle.translate(0, 0, -0.095);
  a.add("steering-nozzle", nozzle, m.anodized, "propulsion", highFlow ? 4.6 : 3.2, {
    kitTag: "rudder",
    collider: false,
    position: [0, -0.27, highFlow ? -1.49 : -1.50],
    socketId: "waterjet",
    variantId: nozzleVariant,
    actuation: { kind: "steer-yaw", axis: "y", gain: -0.36 },
    explodeOffset: [0, -0.34, -0.74],
  });

  a.navLamps([-0.24, 0.56, 1.16], [0.24, 0.56, 1.16], m, 0.72);

  a.socket({ id: "rider-seat", position: [0, 0.64, -0.34], normal: [0, 1, 0], kind: "rider", clearanceM: 0.02 });
  a.socket({ id: "IK_Hips_Helm", position: [0, 0.64, -0.34], normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.socket({ id: "helm-grips", position: [0, 1.11, 0.55], normal: [0, 0, 1], kind: "helm", clearanceM: 0.03 });
  a.socket({ id: "waterjet", position: [0, -0.27, -1.69], normal: [0, 0, -1], kind: "motor", clearanceM: 0 });
  a.anchors = { rider: [0, 0.64, -0.34], camera: [0, 0.9, 0] };

  const maxThrust = highFlow ? 8400 : 7200;
  // Reaction line of thrust passes through [-0.15 m] vertically aligned with low-bilge CoM while submerged below waterline
  a.thrusterPair("forward-jet", "reverse-jet", [0, -0.15, -1.62], maxThrust, 1.8);
  a.rudder({
    id: "waterjet-vectored-rudder",
    partId: "steering-nozzle",
    position: [0, -0.24, -1.58],
    areaM2: highFlow ? 0.068 : 0.058,
    aspectRatio: 1.75,
    maxDeflectionRad: 0.36,
    propWashShare: 0.92,
    propDiskAreaM2: highFlow ? 0.038 : 0.028,
    submersionRadiusM: 0.22,
    steerSign: 1,
  });
  return a.finish();
}
