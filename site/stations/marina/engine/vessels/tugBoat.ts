import { makeRing, type Vec3 } from "../cad/index.js";
import { VesselAssembly } from "./assembly.js";
import { addModularHull, buildHullLoft, stationOutline, type HullStation } from "./hullLoft.js";
import { addOpenDoor, addStairFlight, deckWithHoles, rectangle, wallXY, wallYZ } from "./interiors.js";
import {
  addKitBenchSeat,
  addKitBucketSeat,
  addKitHBitt,
  addKitHelmStation,
  addKitHydroRudder,
  addKitPortlight,
  addKitTowingWinch,
  makeKitPropellerGeometry,
} from "./kitParts.js";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.js";
import type { VesselRig, VesselSpec } from "./types.js";

export function buildTugBoat(): VesselRig {
  const spec: VesselSpec = {
    id: "tug",
    family: "workboat",
    label: "Tug boat",
    description: "A 17.5 m heavy ocean-going harbor tug with ballasted deep-draft bilge, twin Kort nozzles, lower crew quarters, inboard companionway stairs, walk-around pilothouse, and towing winch.",
    dimensions: { length: 17.5, width: 6.4, height: 8.2 },
    designMassKg: 46500,
    boardable: true,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#dbb93b",
      hullSecondary: "#c4a12c",
      lower: "#1f3a44",
      bootstripe: "#d95333",
      deck: "#5a7074",
      accent: "#d95333",
      anodized: "#33484e",
      fabric: "#30494d",
      wood: "#78492a",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);

  const stations: HullStation[] = [
    { z: -8.75, width: 2.65, chineWidth: 2.30, bottomY: -1.68, chineY: -1.18, sheerY: 1.42, deck: false },
    { z: -5.60, width: 3.12, chineWidth: 2.68, bottomY: -2.08, chineY: -1.36, sheerY: 1.42, deck: false },
    { z: -1.20, width: 3.20, chineWidth: 2.74, bottomY: -2.20, chineY: -1.42, sheerY: 1.42, deck: false },
    { z: 3.20, width: 2.94, chineWidth: 2.36, bottomY: -1.96, chineY: -1.22, sheerY: 1.54, deck: false },
    { z: 6.40, width: 1.88, chineWidth: 1.24, bottomY: -1.16, chineY: -0.52, sheerY: 1.72, deck: false },
    { z: 8.75, width: 0.22, chineWidth: 0.14, bottomY: 0.12, chineY: 0.58, sheerY: 1.90, deck: false },
  ];

  const loft = buildHullLoft({ id: "tug", stations, thickness: 0.14, subdivisions: 3 });
  addModularHull(a, loft, m, 15800, { rubRailRadius: 0.095, rubRailMaterial: m.rubber });

  // Deep cast-iron keel ballast + twin lower engine-room marine diesels guarantee strong positive metacentric GM_T
  a.box("cast-iron-keel-ballast", [0, -1.96, -0.35], [1.85, 0.30, 10.6], m.anodized, "hull", 12800, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.85, 0],
  });
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    a.box(`marine-diesel-engine-${tag}`, [side * 1.08, -1.34, -1.35], [0.92, 0.88, 3.10], m.metal, "propulsion", 5200, {
      kitTag: "engine",
      collider: false,
      explodeOffset: [side * 0.45, -0.62, -0.15],
    });
  }

  // Main working steel deck (wide 1.4 m starboard/port gangways + 5.1 m open aft towing deck)
  deckWithHoles("working-main-deck", stationOutline(loft.stations, 0.03), [], 0.12, 1.42, m.deck, a, 1750);

  // Lower deckhouse (x = -1.68..+1.68, z = -3.65..+2.85, y = 1.42..3.76)
  wallXY(
    "lower-stern-aperture-wall",
    3.36,
    2.34,
    0.11,
    [0, 2.59, -3.65],
    [rectangle(0.88, 1.96, [-0.62, -0.13])],
    m.hull,
    a,
    185,
  );
  wallXY(
    "lower-forward-wall",
    3.36,
    2.34,
    0.11,
    [0, 2.59, 2.85],
    [rectangle(2.15, 0.72, [0, 0.42])],
    m.hull,
    a,
    185,
  );
  a.box("lower-forward-glass", [0, 3.01, 2.85], [2.12, 0.70, 0.024], m.glass, "glazing", 10, {
    kitTag: "glazing",
    collider: false,
  });

  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    wallYZ(
      `lower-side-${side}`,
      2.34,
      6.50,
      0.11,
      [side * 1.68, 2.59, -0.40],
      [rectangle(0.68, 1.45, [0.12, -1.45]), rectangle(0.68, 1.45, [0.12, 1.05])],
      m.hull,
      a,
      210,
    );
    for (const [wIdx, wz] of [-1.85, 0.65].entries()) {
      a.box(`lower-glass-${tag}-${wIdx}`, [side * 1.68, 2.71, wz], [0.022, 0.66, 1.42], m.glass, "glazing", 7, {
        kitTag: "glazing",
        collider: false,
      });
    }
    for (const [pIdx, pz] of [-4.2, -0.8, 2.4, 4.6].entries()) {
      const st = loft.surface.stationAt(pz);
      addKitPortlight(a, `hull-portlight-${tag}-${pIdx}`, [side * (st.width * 0.94), 0.76, pz], side, m, 0.20);
    }
  }
  addOpenDoor(a, "lower-door-panel", [-1.06, 1.42, -3.72], 0.86, 1.94, -1, m.accent, m.brass);
  a.socket({ id: "lower-door", position: [-0.62, 1.48, -3.72], normal: [0, 0, -1], kind: "door", clearanceM: 0.08 });

  // Lower crew quarters interior: bunk berth, mess table, reusable crew bench, and steel gear locker
  a.box("lower-crew-bunk-frame", [-1.02, 1.66, 0.95], [1.06, 0.44, 2.10], m.wood, "furniture", 62, {
    kitTag: "seat",
    collider: true,
  });
  a.box("lower-crew-bunk-mattress", [-1.02, 1.94, 0.95], [1.02, 0.14, 2.04], m.cushion, "furniture", 24, {
    kitTag: "seat",
    collider: true,
  });
  addKitBenchSeat(a, "lower-mess-bench", [0.96, 1.42, -1.25], 1.75, 0.62, m, {
    facing: "stbd",
    massKg: 48,
  });
  a.box("lower-mess-table", [0.34, 2.12, -1.25], [0.68, 0.06, 1.45], m.wood, "furniture", 28, {
    collider: true,
  });
  a.strut("lower-mess-pedestal", [0.34, 1.42, -1.25], [0.34, 2.09, -1.25], 0.055, m.metal, "furniture", 9, 0.05, 10);
  a.box("lower-gear-locker", [1.14, 2.08, 1.85], [0.84, 1.32, 0.92], m.anodized, "furniture", 78, {
    collider: true,
  });

  // Upper bridge wing deck & pilothouse floor (y = 3.82 m)
  deckWithHoles("pilothouse-floor", rectangle(4.72, 6.90, [0, -0.55]), [], 0.10, 3.82, m.deck, a, 310, "upper");

  // 100% inboard portside exterior companionway stairs (x = -2.14 m, width = 0.86 m -> strictly inside ±3.10 m hull beam!)
  addStairFlight(a, "pilot", {
    start: [-2.14, 1.42, -6.35],
    width: 0.86,
    run: 2.38,
    rise: 2.40,
    steps: 12,
    material: m.metal,
    stringerMaterial: m.anodized,
    upperLevel: "upper",
  });

  // Walk-around bridge wing perimeter safety rails (leaving stair arrival gap open on port aft corner)
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    const rx = side * 2.28;
    const zStart = side < 0 ? -3.45 : -3.92;
    const railPts: Vec3[] = [
      [rx, 4.74, zStart],
      [rx, 4.74, -0.55],
      [rx, 4.74, 2.82],
      [side * 0.95, 4.74, 2.82],
    ];
    a.tube(`bridge-wing-rail-${tag}`, railPts, 0.024, m.metal, "hardware", 14, {
      kitTag: "rail",
      tubularSegments: 20,
      radialSegments: 7,
    });
    for (const pz of [zStart, -1.65, 0.65, 2.82]) {
      a.strut(`bridge-wing-post-${tag}-${pz}`, [rx, 3.82, pz], [rx, 4.74, pz], 0.022, m.metal, "hardware", 2.4, 0.022, 8, {
        kitTag: "rail",
      });
    }
  }

  // Upper pilothouse cabin (x = -1.62..+1.62, z = -2.85..+2.15, y = 3.82..5.94)
  wallXY(
    "upper-stern-aperture-wall",
    3.24,
    2.12,
    0.09,
    [0, 4.88, -2.85],
    [rectangle(0.84, 1.82, [0.58, -0.11]), rectangle(0.95, 0.78, [-0.72, 0.26])],
    m.hull,
    a,
    115,
  );
  a.box("upper-aft-window-glass", [-0.72, 5.14, -2.85], [0.92, 0.75, 0.02], m.glass, "glazing", 4.5, {
    kitTag: "glazing",
    collider: false,
  });
  wallXY(
    "upper-forward-window-wall",
    3.24,
    2.12,
    0.09,
    [0, 4.88, 2.15],
    [rectangle(2.72, 0.98, [0, 0.24])],
    m.hull,
    a,
    110,
  );
  a.box("upper-forward-glass", [0, 5.12, 2.15], [2.68, 0.95, 0.022], m.glass, "glazing", 11, {
    kitTag: "glazing",
    collider: false,
  });
  for (const mx of [-0.90, 0, 0.90]) {
    a.box(`upper-fwd-mullion-${mx}`, [mx, 5.12, 2.19], [0.045, 0.98, 0.038], m.anodized, "hardware", 1.4, {
      collider: false,
    });
  }

  for (const side of [-1, 1] as const) {
    wallYZ(
      `upper-side-window-wall-${side}`,
      2.12,
      5.00,
      0.09,
      [side * 1.62, 4.88, -0.35],
      [rectangle(0.98, 4.16, [0.24, 0])],
      m.hull,
      a,
      115,
    );
    a.box(`upper-glass-${side}`, [side * 1.62, 5.12, -0.35], [0.022, 0.95, 4.12], m.glass, "glazing", 12, {
      kitTag: "glazing",
      collider: false,
    });
    for (const mz of [-1.72, -0.35, 1.02]) {
      a.box(`upper-mullion-${side}-${mz}`, [side * 1.65, 5.12, mz], [0.038, 0.98, 0.048], m.anodized, "hardware", 1.4, {
        collider: false,
      });
    }
  }

  a.box("pilothouse-brow-visor", [0, 5.82, 2.38], [3.48, 0.09, 0.44], m.accent, "hardware", 24, {
    kitTag: "superstructure",
    collider: false,
  });
  addOpenDoor(a, "upper-door-panel", [0.16, 3.82, -2.91], 0.82, 1.80, -1, m.accent, m.brass);
  a.socket({ id: "upper-door", position: [0.58, 3.86, -2.92], normal: [0, 0, -1], kind: "door", clearanceM: 0.08 });
  a.features.push("two-access-doors-only", "working-deck", "towing-winch", "heavy-fenders", "keel-ballasted");

  deckWithHoles("pilothouse-roof", rectangle(3.48, 5.28, [0, -0.35]), [], 0.09, 5.98, m.hull, a, 175, "upper", [0, 0.58, 0]);

  // Pilothouse helm station (wooden ship's wheel + brass engine order telegraph + captain seat)
  addKitHelmStation(a, "pilot-helm", [0, 3.82, 1.48], m, {
    widthM: 2.15,
    heightM: 0.92,
    depthM: 0.62,
    wheelRadiusM: 0.30,
    woodenWheel: true,
    spokes: 8,
    telegraph: true,
    massKg: 95,
  });
  addKitBucketSeat(a, "pilot-captain-chair", [0, 3.82, 0.28], m, {
    scale: 1.12,
    pedestalHeightM: 0.34,
    massKg: 26,
  });

  // Twin tall raked diesel exhaust stacks + signal mast + searchlight + navigation lamps
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    const sx = side * 1.18;
    a.strut(`exhaust-casing-${tag}`, [sx, 3.82, -3.22], [sx, 7.18, -3.48], 0.24, m.accent, "hardware", 72, 0.21, 12, {
      kitTag: "mast",
    });
    a.strut(`exhaust-flue-${tag}`, [sx, 7.14, -3.48], [sx, 7.62, -3.62], 0.14, m.trim, "hardware", 14, 0.13, 10, {
      kitTag: "mast",
    });
  }
  a.strut("signal-mast", [0, 5.98, -0.35], [0, 8.06, -0.52], 0.072, m.metal, "rigging", 28, 0.042, 10, {
    kitTag: "mast",
  });
  a.strut("signal-yardarm", [-1.25, 7.36, -0.46], [1.25, 7.36, -0.46], 0.032, m.metal, "rigging", 8, 0.026, 8, {
    kitTag: "mast",
  });
  a.box("masthead-lamp", [0, 8.14, -0.52], [0.15, 0.18, 0.15], m.lampMast, "glazing", 1.4, {
    kitTag: "glazing",
    collider: false,
  });
  a.navLamps([-1.78, 5.66, 1.05], [1.78, 5.66, 1.05], m, 1.6);

  // Heavy aft towing winch + fore & aft H-bitts + steel tow arches
  addKitTowingWinch(a, "towing-winch", [0, 1.42, -5.85], m, 1.46);
  addKitHBitt(a, "bow", [0, 1.66, 5.95], m, 1.38);
  addKitHBitt(a, "stern", [0, 1.42, -7.82], m, 1.38);
  a.tube(
    "aft-tow-arch",
    [
      [-2.15, 1.42, -6.95],
      [-1.75, 2.02, -6.95],
      [0, 2.08, -6.95],
      [1.75, 2.02, -6.95],
      [2.15, 1.42, -6.95],
    ],
    0.055,
    m.anodized,
    "hardware",
    64,
    { kitTag: "rail", tubularSegments: 20, radialSegments: 8 },
  );

  // Heavy molded tire fenders (5 per side), bow pushing beard fender, twin Kort nozzles, 4-blade screws, & twin rudders
  const screwGeo = makeKitPropellerGeometry(4, 0.54, 0.15);
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    for (const [index, z] of [-6.8, -3.6, -0.4, 2.6, 5.2].entries()) {
      const st = loft.surface.stationAt(z);
      const tire = makeRing(0.54, 0.25, 0.24, 16);
      tire.rotateY(Math.PI / 2);
      a.add(`tire-fender-${side}-${index}`, tire, m.rubber, "fender", 34, {
        kitTag: "fender",
        collider: false,
        position: [side * (st.width + 0.13), st.sheerY - 0.56, z],
        explodeOffset: [side * 0.88, 0.1, 0],
      });
    }
    a.strut(
      `gunwale-bulwark-rail-${tag}`,
      [side * 2.52, 1.64, -8.15],
      [side * 2.86, 1.78, 3.65],
      0.048,
      m.metal,
      "hardware",
      54,
      0.048,
      8,
      { kitTag: "rail" },
    );

    const sx = side * 1.28;
    const kort = makeRing(0.68, 0.57, 0.64, 20);
    a.add(`kort-nozzle-${tag}`, kort, m.accent, "propulsion", 115, {
      kitTag: "propulsion",
      collider: false,
      position: [sx, -1.28, -7.85],
      explodeOffset: [side * 0.48, -0.52, -0.68],
    });
    a.add(`bronze-screw-${tag}`, screwGeo.clone(), m.brass, "propulsion", 68, {
      kitTag: "propeller",
      collider: false,
      position: [sx, -1.28, -7.85],
      actuation: { kind: "prop-spin", axis: "z", gain: side < 0 ? 1.0 : -1.0 },
      explodeOffset: [side * 0.48, -0.52, -0.88],
    });

    addKitHydroRudder(a, `kort-rudder-${tag}`, [sx, -0.76, -8.42], m, {
      rootChord: 0.68,
      tipChord: 0.52,
      span: 1.08,
      thicknessRatio: 0.14,
      material: m.lower,
      massKg: 58,
      maxDeflectionRad: 0.42,
      propWashShare: 0.55,
      propDiskAreaM2: Math.PI * 0.54 ** 2,
      explodeOffset: [side * 0.48, -0.58, -1.06],
    });

    a.thrusterPair(`forward-screw-${side}`, `reverse-screw-${side}`, [sx, -1.02, -7.95], 54000, 1.5);
  }
  screwGeo.dispose();

  const bowFenderPts: Vec3[] = [
    [-1.92, 1.62, 6.15],
    [-1.18, 1.76, 7.62],
    [0, 1.84, 8.72],
    [1.18, 1.76, 7.62],
    [1.92, 1.62, 6.15],
  ];
  a.tube("bow-pushing-fender", bowFenderPts, 0.28, m.rubber, "fender", 195, {
    kitTag: "fender",
    tubularSegments: 24,
    radialSegments: 10,
    explodeOffset: [0, 0.22, 0.92],
  });

  a.socket({ id: "IK_Hips_Helm", position: [0, 3.86, 0.82], normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.socket({ id: "Socket_Turret", position: [0, 1.72, 4.85], normal: [0, 1, 0], kind: "fitting", clearanceM: 0.04 });
  a.anchors = {
    board: [2.22, 1.46, -7.25],
    helm: [0, 3.86, 0.82],
    helmStanding: [0.46, 3.86, -0.35],
    exit: [3.95, 1.46, -7.25],
    camera: [0, 3.2, -0.4],
  };
  return a.finish();
}
