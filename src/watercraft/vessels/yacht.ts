import { deckPlan, type HullDimensions } from "./hullLoft.ts";
import { type Vec3 } from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { addModularHull, buildHullLoft, stationOutline, type HullStation } from "./hullLoft.ts";
import { addOpenDoor, addStairFlight, deckWithHoles, rectangle, wallXY, wallYZ } from "./interiors.ts";
import {
  addKitBenchSeat,
  addKitBucketSeat,
  addKitHelmStation,
  addKitHydroRudder,
  addKitPortlight,
  makeKitPropellerGeometry,
} from "./kitParts.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

export function buildYacht(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "yacht",
    family: "yacht",
    label: "Yacht",
    description: "A 12 m boardable motor yacht with twin inboard diesels, furnished lower stateroom, glazed salon, galley, teak decks, radar arch, and flybridge helm.",
    dimensions: { length: 12 * (dims.lengthScale ?? 1), width: 4.2 * (dims.beamScale ?? 1), height: 4.85 },
    designMassKg: 5835,
    boardable: true,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ebeae0",
      hullSecondary: "#d6d4c7",
      lower: "#153a4e",
      bootstripe: "#c89b3c",
      deck: "#bfa074",
      teak: "#a5794d",
      accent: "#c89b3c",
      fabric: "#36575c",
      cushion: "#e6e1d3",
      wood: "#7c4c2d",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [
    { z: -6, width: 1.62, chineWidth: 1.42, bottomY: -0.86, chineY: -0.62, sheerY: 1.15, deck: false },
    { z: -4.2, width: 2.02, chineWidth: 1.65, bottomY: -1.12, chineY: -0.72, sheerY: 1.18, deck: false },
    { z: -0.8, width: 2.1, chineWidth: 1.55, bottomY: -1.24, chineY: -0.76, sheerY: 1.2, deck: false },
    { z: 2.6, width: 1.62, chineWidth: 1.05, bottomY: -0.86, chineY: -0.47, sheerY: 1.27, deck: false },
    { z: 4.65, width: 0.76, chineWidth: 0.38, bottomY: -0.18, chineY: 0.16, sheerY: 1.38, deck: false },
    { z: 6, width: 0.045, chineWidth: 0.035, bottomY: 0.66, chineY: 0.9, sheerY: 1.48, deck: false },
  ];

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "yacht", stations, thickness: 0.085, subdivisions: 3 });
  addModularHull(a, loft, m, 2750, { rubRailRadius: 0.038, rubRailMaterial: m.metal });

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`inboard-diesel-${tag}`, plan.submerged([side * 0.72, -0.86, -2.35]), [0.58 * plan.beam, 0.52, 1.45 * plan.length], m.anodized, "propulsion", 640, {
      kitTag: "engine",
      collider: false,
      explodeOffset: [side * 0.36, -0.52, -0.15],
    });
  }

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    for (const [idx, z] of [-0.5, 1.1, 2.5].entries()) {
      const st = loft.surface.stationAt(z * plan.length);
      addKitPortlight(a, `hull-portlight-${tag}-${idx}`, [side * (st.width * 0.91), 0.42, z * plan.length], side, m, 0.16);
    }
  }
  a.box("transom-swim-platform", plan.point([0, 0.24, -6.38]), [2.95 * plan.beam, 0.11, 0.76 * plan.length], m.teak, "deck", 85, {
    collider: true,
    walkable: true,
    explodeOffset: [0, -0.1, -0.65],
  });

  const stairHole = rectangle(0.92, 2.25, [0.65, -0.4]);
  deckWithHoles("main-deck-apertures", stationOutline(loft.stations, 0.02), ([stairHole]).map(plan.footprint), 0.09, 1.2, m.teak, a, 410);
  a.features.push("real-stair-aperture", "full-interior", "walkable-decks", "flybridge");
  deckWithHoles("lower-cabin-sole", plan.footprint(rectangle(2.55, 5.6, [0, -0.3])), [], 0.07, -0.43, m.wood, a, 110, "lower");

  addStairFlight(a, "lower", {
    start: plan.point([0.65, -0.43, -1.52]),
    width: 0.86 * plan.beam,
    run: 2.2 * plan.length,
    rise: 1.63,
    steps: 9,
    material: m.teak,
    stringerMaterial: m.metal,
    upperLevel: "main",
  });

  const sideWindows = [rectangle(0.66, 1.38, [0.005, -1.2]), rectangle(0.66, 1.38, [0.005, 0.5])];
  wallYZ("starboard-salon-window-wall", 2.05, 4.5 * plan.length, 0.075, plan.point([-1.25, 2.225, -0.15]), (sideWindows).map(plan.side), m.hull, a, 92, [-0.48, 0.35, 0]);
  wallYZ("port-salon-window-wall", 2.05, 4.5 * plan.length, 0.075, plan.point([1.25, 2.225, -0.15]), (sideWindows).map(plan.side), m.hull, a, 92, [0.48, 0.35, 0]);
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    for (const [index, z] of [-1.35, 0.35].entries()) {
      a.box(`salon-glass-${side}-${index}`, plan.point([side * 1.25, 2.23, z]), [0.018, 0.64, 1.35 * plan.length], m.glass, "glazing", 3, {
        kitTag: "glazing",
        collider: false,
        explodeOffset: [side * 0.66, 0.4, 0],
      });
      a.box(`salon-mullion-${tag}-${index}`, plan.point([side * 1.265, 2.23, z]), [0.03, 0.66, 0.04], m.anodized, "hardware", 0.9, {
        collider: false,
        explodeOffset: [side * 0.72, 0.42, 0],
      });
    }
  }
  wallXY("aft-salon-door-wall", 2.5 * plan.beam, 2.05, 0.075, plan.point([0, 2.225, -2.4]), ([rectangle(0.84, 1.86, [0, -0.075])]).map(plan.front), m.hull, a, 45, [0, 0.35, -0.35]);
  addOpenDoor(a, "salon-door-panel", plan.point([-0.42, 1.2, -2.44]), 0.82 * plan.beam, 1.86, -1, m.wood, m.metal);
  wallXY("forward-salon-window-wall", 2.5 * plan.beam, 2.05, 0.075, plan.point([0, 2.225, 2.1]), ([rectangle(1.84, 0.68, [0, 0.25])]).map(plan.front), m.hull, a, 45, [0, 0.35, 0.35]);
  a.box("forward-salon-glass", plan.point([0, 2.475, 2.1]), [1.82 * plan.beam, 0.66, 0.018], m.glass, "glazing", 4.5, {
    kitTag: "glazing",
    collider: false,
    explodeOffset: [0, 0.5, 0.52],
  });
  a.box("forward-brow-visor", plan.point([0, 2.94, 2.16]), [2.44 * plan.beam, 0.09, 0.28 * plan.length], m.trim, "hardware", 8, { collider: false });

  deckWithHoles("salon-roof-and-flybridge-sole", plan.footprint(rectangle(2.7, 4.8, [0, -0.1])), [], 0.09, 3.3, m.hull, a, 148, "flybridge", [0, 0.62, 0]);
  addStairFlight(a, "flybridge", {
    start: plan.point([1.62, 1.2, -3.75]),
    width: 0.68 * plan.beam,
    run: 2.35 * plan.length,
    rise: 2.1,
    steps: 11,
    material: m.teak,
    stringerMaterial: m.metal,
    upperLevel: "flybridge",
  });
  deckWithHoles("flybridge-aft-landing", plan.footprint(rectangle(0.8, 1.0, [1.75, -0.9])), [], 0.08, 3.3, m.teak, a, 30, "flybridge");

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`radar-arch-leg-${tag}`, plan.point([side * 1.24, 3.88, -1.05]), [0.12, 1.15, 0.36 * plan.length], m.hull, "hardware", 14, {
      kitTag: "mast",
      collider: false,
      rotation: [-0.16, 0, side * -0.08],
      explodeOffset: [side * 0.45, 0.85, -0.15],
    });
  }
  a.box("radar-arch-crossbeam", plan.point([0, 4.46, -1.14]), [2.42 * plan.beam, 0.11, 0.42 * plan.length], m.hull, "hardware", 18, {
    kitTag: "mast",
    collider: false,
    explodeOffset: [0, 0.95, -0.15],
  });
  a.box("radar-pedestal", plan.point([0, 4.58, -1.14]), [0.22, 0.16, 0.22], m.hullSecondary, "hardware", 3.5, {
    kitTag: "mast",
    collider: false,
    explodeOffset: [0, 1.04, -0.15],
  });
  a.box("radar-open-array", plan.point([0, 4.71, -1.14]), [1.06 * plan.beam, 0.075, 0.16], m.hull, "hardware", 4.2, {
    kitTag: "mast",
    collider: false,
    actuation: { kind: "radar-spin", axis: "y", gain: 1.8 },
    explodeOffset: [0, 1.14, -0.15],
  });
  a.navLamps(plan.point([1.31, 4.38, -1.02]), plan.point([-1.31, 4.38, -1.02]), m, 1.25);

  addKitBenchSeat(a, "salon-sofa", plan.point([-0.75, 1.20, -0.55]), 1.55 * plan.beam, 0.65, m, {
    heightM: 0.36,
    backrestHeightM: 0.48,
    facing: "port",
    massKg: 58,
  });
  a.strut("salon-table-pedestal", plan.point([-0.55, 1.2, 0.85]), plan.point([-0.55, 1.63, 0.85]), 0.045, m.metal, "furniture", 3.5, 0.04, 10);
  a.box("salon-table", plan.point([-0.55, 1.66, 0.85]), [0.54 * plan.beam, 0.06, 0.88 * plan.length], m.wood, "furniture", 11, { collider: true });

  a.box("galley-counter", plan.point([0.73, 1.64, 1.35]), [0.72 * plan.beam, 0.88, 1.15 * plan.length], m.wood, "furniture", 62, { collider: true });
  a.box("galley-worktop", plan.point([0.73, 2.11, 1.35]), [0.75 * plan.beam, 0.05, 1.18 * plan.length], m.metal, "furniture", 12, { collider: true });
  a.box("galley-faucet-riser", plan.point([0.96, 2.23, 1.35]), [0.04, 0.19, 0.12], m.brass, "hardware", 0.9, { collider: false });

  a.box("lower-berth-frame", plan.point([-0.58, -0.25, 1.4]), [1.34 * plan.beam, 0.36, 1.85 * plan.length], m.wood, "furniture", 48, { kitTag: "seat", collider: true });
  a.box("lower-berth-mattress", plan.point([-0.58, -0.01, 1.4]), [1.3 * plan.beam, 0.15, 1.81 * plan.length], m.cushion, "furniture", 22, { kitTag: "seat", collider: true });
  a.box("lower-berth-headboard", plan.point([-0.58, 0.24, 2.28]), [1.32 * plan.beam, 0.36, 0.08], m.fabric, "furniture", 8, { kitTag: "seat", collider: false });
  a.box("lower-storage", plan.point([0.92, 0.05, 1.55]), [0.55 * plan.beam, 0.96, 1.25 * plan.length], m.wood, "furniture", 40, { collider: true });

  addKitHelmStation(a, "flybridge-helm", plan.point([0, 3.30, 1.05]), m, {
    widthM: 1.32,
    heightM: 0.70,
    depthM: 0.56,
    wheelRadiusM: 0.21,
    spokes: 5,
    massKg: 48,
  });
  a.box("flybridge-windscreen", plan.point([0, 4.14, 1.24]), [2.42 * plan.beam, 0.32, 0.04], m.glass, "glazing", 9, {
    kitTag: "glazing",
    collider: false,
    rotation: [-0.28, 0, 0],
  });
  addKitBucketSeat(a, "flybridge-captain-seat", plan.point([-0.58, 3.30, 0.28]), m, {
    scale: 0.95,
    pedestalHeightM: 0.22,
    massKg: 14,
  });
  addKitBenchSeat(a, "flybridge-lounge", plan.point([0, 3.30, -1.68]), 1.58 * plan.beam, 0.58, m, {
    heightM: 0.34,
    backrestHeightM: 0.28,
    facing: "forward",
    massKg: 38,
  });

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    const railPts: Vec3[] = stations.map((st) => [side * (st.width - 0.06), st.sheerY + 0.64, st.z]);
    railPts.forEach((pt, idx) => {
      a.strut(`rail-post-${tag}-${idx}`, [pt[0], pt[1] - 0.64, pt[2]], pt, 0.02, m.metal, "hardware", 1.1, 0.018, 8, {
        kitTag: "rail",
      });
    });
    a.tube(`rail-top-${tag}`, railPts, 0.019, m.metal, "hardware", 5.5, { kitTag: "rail", tubularSegments: 24, radialSegments: 7 });
    a.cleat(`stern-cleat-${tag}`, plan.point([side * 1.46, 1.21, -5.55]), m.metal, 0.26);
    a.cleat(`bow-cleat-${tag}`, plan.point([side * 0.66, 1.21, 4.45]), m.metal, 0.26);
  }

  const screwGeo = makeKitPropellerGeometry(4, 0.28, 0.08);
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    const sx = side * 0.72;
    a.strut(`prop-shaft-${tag}`, plan.submerged([sx, -0.72, -3.9]), plan.stern([sx, -0.96, -5.42]), 0.032, m.metal, "propulsion", 14, 0.032, 8);
    a.strut(`shaft-strut-${tag}`, plan.stern([sx, -0.64, -5.22]), plan.stern([sx, -0.96, -5.28]), 0.036, m.brass, "propulsion", 8, 0.03, 8);
    a.add(`bronze-screw-${tag}`, screwGeo.clone(), m.brass, "propulsion", 16, {
      kitTag: "propeller",
      collider: false,
      position: plan.stern([sx, -0.97, -5.48]),
      actuation: { kind: "prop-spin", axis: "z", gain: side < 0 ? 1.0 : -1.0 },
      explodeOffset: [side * 0.35, -0.45, -0.65],
    });
    addKitHydroRudder(a, `rudder-${tag}`, plan.stern([sx, -0.68, -5.82]), m, {
      rootChord: 0.42,
      tipChord: 0.28,
      span: 0.56,
      thicknessRatio: 0.13,
      material: m.brass,
      massKg: 18,
      maxDeflectionRad: 0.38,
      propWashShare: 0.55,
      propDiskAreaM2: Math.PI * 0.28 ** 2,
      explodeOffset: [side * 0.35, -0.5, -0.78],
    });
    a.thrusterPair(`forward-${side}`, `reverse-${side}`, plan.stern([sx, -0.78, -5.65]), 14000, 1.45);
  }
  screwGeo.dispose();

  a.socket({ id: "IK_Hips_Helm", position: plan.point([0, 3.3, 0.45]), normal: [0, 1, 0], kind: "helm", clearanceM: 0.03 });
  a.socket({ id: "Socket_Turret", position: plan.point([0, 3.34, -0.6]), normal: [0, 1, 0], kind: "fitting", clearanceM: 0.04 });
  a.anchors = {
    board: plan.point([0, 1.23, -4.8]),
    helm: plan.point([0, 3.33, 0.43]),
    helmStanding: plan.point([0, 3.33, 0.15]),
    exit: plan.point([2.85, 1.23, -4.8]),
    camera: plan.point([0, 2, 0]),
  };
  return a.finish();
}
