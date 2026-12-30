import { deckPlan, type HullDimensions } from "./hullLoft.ts";
import * as THREE from "three";
import { ellipseProfile, extrudeProfileGeometry as extrudeProfile, type Vec2, type Vec3 } from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { addModularHull, buildHullLoft, stationOutline, type HullStation } from "./hullLoft.ts";
import { addKitHydroRudder } from "./kitParts.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

function addCanoePaddle(a: VesselAssembly, woodMat: THREE.Material, accentMat: THREE.Material, center: Vec3): void {
  const [x, y, z] = center;
  a.strut("paddle-shaft", [x - 0.56, y, z - 0.1], [x + 0.52, y, z + 0.1], 0.015, woodMat, "hardware", 0.55, 0.015, 8);
  a.strut("paddle-t-grip", [x - 0.57, y, z - 0.16], [x - 0.55, y, z - 0.04], 0.017, accentMat, "hardware", 0.12, 0.017, 8);
  const blade = extrudeProfile(
    [
      [-0.26, -0.055],
      [0.18, -0.095],
      [0.34, 0],
      [0.18, 0.095],
      [-0.26, 0.055],
    ],
    [],
    0.016,
    "XY",
    0,
    { cornerRadiusM: 0.025, bevelM: 0.004 },
  );
  blade.rotateX(Math.PI / 2);
  blade.rotateY(-0.18);
  a.add("paddle-blade", blade, woodMat, "hardware", 0.38, {
    collider: false,
    position: [x + 0.78, y, z + 0.15],
    explodeOffset: [0.35, 0.52, 0.12],
  });
  a.features.push("paddle");
}

function addKayakPaddle(
  a: VesselAssembly,
  shaftMat: THREE.Material,
  bladeMat: THREE.Material,
  ringMat: THREE.Material,
  center: Vec3,
): void {
  const [x, y, z] = center;
  a.strut("paddle-shaft", [x - 0.74, y, z - 0.08], [x + 0.74, y, z + 0.08], 0.015, shaftMat, "hardware", 0.6, 0.015, 8);
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.strut(
      `paddle-drip-ring-${tag}`,
      [x + side * 0.58, y, z + side * 0.062],
      [x + side * 0.605, y, z + side * 0.065],
      0.028,
      ringMat,
      "hardware",
      0.05,
      0.028,
      10,
    );
    const blade = extrudeProfile(
      [
        [-0.22, -0.045],
        [0.14, -0.095],
        [0.26, 0.015],
        [0.12, 0.085],
        [-0.22, 0.045],
      ],
      [],
      0.014,
      "XY",
      0,
      { cornerRadiusM: 0.02, bevelM: 0.003 },
    );
    blade.rotateX(side > 0 ? Math.PI / 2 : Math.PI * 0.22);
    if (side < 0) blade.rotateZ(Math.PI);
    blade.rotateY(-0.11);
    a.add(`kayak-blade-${tag}`, blade, bladeMat, "hardware", 0.24, {
      collider: false,
      position: [x + side * 0.94, y, z + side * 0.1],
      explodeOffset: [side * 0.45, 0.52, 0.08],
    });
  }
  a.features.push("paddle");
}

export function buildCanoe(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "canoe",
    family: "paddle",
    label: "Canoe",
    description: "Open double-ended touring canoe with internal ash ribs, fitted deck plates, contoured portage yoke, seats, and paddle.",
    dimensions: { length: 4.6 * (dims.lengthScale ?? 1), width: 0.96 * (dims.beamScale ?? 1), height: 0.62 },
    designMassKg: 85,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#b84d2f",
      hullSecondary: "#993d24",
      lower: "#6e2e1d",
      bootstripe: "#dfbd84",
      deck: "#cfa872",
      teak: "#b58953",
      wood: "#7c4c2b",
      accent: "#dfbd84",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [-2.3, -1.55, -0.65, 0.65, 1.55, 2.3].map((z, index) => {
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
  });

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "canoe", stations, thickness: 0.022, subdivisions: 4 });
  addModularHull(a, loft, m, 31, {
    rubRailRadius: 0.019,
    rubRailMaterial: m.wood,
    interiorRibs: 7,
    ribMaterial: m.teak,
  });

  a.box("canoe-keel-ballast", plan.submerged([0, -0.15, 0]), [0.34 * plan.beam, 0.08, 2.2 * plan.length], m.lower, "hull", 38, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.45, 0],
  });

  for (const endSign of [-1, 1] as const) {
    const tag = endSign < 0 ? "stern" : "bow";
    const zBase = endSign * 1.82 * plan.length;
    const zTip = endSign * 2.26 * plan.length;
    const wBase = loft.surface.beamHalfAt(zBase) * 0.94;
    const yDeck = loft.surface.sheerYAt(zBase) - 0.012;
    const plate = extrudeProfile(
      [
        [-wBase, -zBase],
        [wBase, -zBase],
        [0, -zTip],
      ],
      [],
      0.024,
      "XZ",
      yDeck,
      { cornerRadiusM: 0.012, bevelM: 0.005 },
    );
    a.add(`deck-plate-${tag}`, plate, m.wood, "deck", 1.1, {
      collider: true,
      explodeOffset: [0, 0.44, endSign * 0.28],
    });
    const wHandle = loft.surface.safeInteriorHalfW(endSign * 1.72 * plan.length, yDeck - 0.02, 0.02);
    a.strut(
      `carry-handle-${tag}`,
      [-wHandle, yDeck - 0.015, endSign * 1.72 * plan.length],
      [wHandle, yDeck - 0.015, endSign * 1.72 * plan.length],
      0.014,
      m.teak,
      "hardware",
      0.3,
      0.014,
      8,
    );
  }

  for (const [index, z] of [-1.42, 1.42].entries()) {
    const w = loft.surface.safeInteriorHalfW(z * plan.length, 0.33, 0.012) * 2;
    a.box(`thwart-${index}`, plan.point([0, 0.33, z]), [w, 0.036, 0.072], m.wood, "interior", 1.2, { collider: true });
  }

  const yokeW = loft.surface.safeInteriorHalfW(0, 0.335, 0.012);
  const yokeGeo = extrudeProfile(
    [
      [-yokeW, -0.04],
      [-0.22, -0.055],
      [-0.08, -0.025],
      [0.08, -0.025],
      [0.22, -0.055],
      [yokeW, -0.04],
      [yokeW, 0.04],
      [0.18, 0.065],
      [0, 0.035],
      [-0.18, 0.065],
      [-yokeW, 0.04],
    ],
    [],
    0.036,
    "XZ",
    0.335,
    { bevelM: 0.004 },
  );
  a.add("center-yoke", yokeGeo, m.wood, "interior", 1.8, {
    collider: true,
    explodeOffset: [0, 0.55, 0],
  });

  for (const [index, z] of [-0.84, 0.84].entries()) {
    const seatW = loft.surface.safeInteriorHalfW(z * plan.length, 0.16, 0.018) * 2;
    a.box(`seat-${index}`, plan.point([0, 0.16, z]), [seatW, 0.034, 0.3], m.teak, "furniture", 2.1, { collider: true });
    for (const side of [-1, 1] as const) {
      const hx = side * (seatW * 0.45);
      a.strut(`seat-hanger-${index}-${side}`, [hx, 0.175, z * plan.length], [hx * 1.08, 0.34, z * plan.length], 0.012, m.wood, "hardware", 0.2, 0.012, 6);
    }
    a.socket({ id: `paddler-${index}`, position: plan.point([0, 0.19, z]), normal: [0, 1, 0], kind: "seat", clearanceM: 0.02 });
  }

  addCanoePaddle(a, m.wood, m.teak, plan.point([0.06, 0.24, 0.08]));
  a.anchors = { rider: plan.point([0, 0.19, -0.84]), camera: plan.point([0, 0.4, 0]) };
  a.features.push("double-ended", "open-interior", "two-thwarts");
  return a.finish();
}

export function buildKayak(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "kayak",
    family: "paddle",
    label: "Kayak",
    description: "Closed-deck sea kayak with elliptical coaming, watertight oval hatches, bucket seat, drop-skeg rudder, and feathered paddle.",
    dimensions: { length: 4.1 * (dims.lengthScale ?? 1), width: 0.74 * (dims.beamScale ?? 1), height: 0.48 },
    designMassKg: 77,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#e8b434",
      hullSecondary: "#cf9b22",
      lower: "#7c5c16",
      bootstripe: "#1d353a",
      deck: "#f4cb4d",
      accent: "#e45735",
      fabric: "#1b3134",
      rubber: "#141d20",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [-2.05, -1.45, -0.75, 0, 0.75, 1.45, 2.05].map((z, index) => {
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
  });

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "kayak", stations, thickness: 0.016, subdivisions: 4 });
  addModularHull(a, loft, m, 16.5, { rubRailRadius: 0.011, rubRailMaterial: m.rubber });

  a.box("kayak-keel-ballast", plan.submerged([0, -0.095, -0.14]), [0.28 * plan.beam, 0.065, 1.65 * plan.length], m.lower, "hull", 46, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.4, 0],
  });

  const outline: Vec2[] = stationOutline(loft.stations, 0.008).map(([x, z]) => [x, -z]);
  const cockpitHole: Vec2[] = plan.footprint(ellipseProfile(0.255, 0.48, [0, 0.28], 24));
  const deck = extrudeProfile(outline, [cockpitHole], 0.024, "XZ", 0.292);
  a.add("perforated-deck", deck, m.deck, "deck", 4.8, {
    collider: true,
    walkable: false,
    explodeOffset: [0, 0.48, 0],
  });

  const coamingRing: Vec3[] = Array.from({ length: 24 }, (_, idx) => {
    const ang = (idx / 24) * Math.PI * 2;
    return [Math.cos(ang) * 0.272, 0.318, -0.28 - Math.sin(ang) * 0.505];
  });
  a.tube("cockpit-coaming-rim", plan.path(coamingRing), 0.018, m.rubber, "hardware", 1.1, {
    closed: true,
    tubularSegments: 32,
    radialSegments: 8,
    explodeOffset: [0, 0.64, 0],
  });

  for (const [tag, hz, rx, rz] of [
    ["bow", 1.05, 0.14, 0.21],
    ["stern", -1.24, 0.15, 0.23],
  ] as const) {
    const hatch = extrudeProfile(plan.footprint(ellipseProfile(rx, rz, [0, -hz], 18)), [], 0.016, "XZ", 0.31, {
      bevelM: 0.004,
    });
    a.add(`hatch-cover-${tag}`, hatch, m.rubber, "hardware", 0.55, {
      collider: false,
      explodeOffset: [0, 0.66, hz * 0.2],
    });
  }

  for (const endSign of [-1, 1] as const) {
    const tag = endSign < 0 ? "stern" : "bow";
    a.box(`toggle-handle-${tag}`, plan.point([0, 0.305, endSign * 1.94]), [0.09, 0.022, 0.032], m.rubber, "hardware", 0.12, {
      collider: false,
    });
  }

  a.box("seat-pan", plan.point([0, 0.02, -0.36]), [0.39 * plan.beam, 0.05, 0.38 * plan.length], m.fabric, "furniture", 1.5, { collider: true });
  a.box("seat-back", plan.point([0, 0.17, -0.62]), [0.36 * plan.beam, 0.26, 0.045], m.fabric, "furniture", 1.1, {
    collider: true,
    rotation: [-0.15, 0, 0],
  });
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`thigh-brace-${tag}`, plan.point([side * 0.21, 0.24, -0.04]), [0.075, 0.035, 0.22 * plan.length], m.rubber, "furniture", 0.25, {
      collider: false,
    });
    a.box(`foot-brace-${side}`, plan.point([side * 0.2, 0.08, 0.44]), [0.095, 0.05, 0.07], m.anodized, "hardware", 0.25, {
      collider: false,
    });
  }

  a.strut("stern-rudder-bracket", plan.point([0, 0.24, -1.96]), plan.point([0, 0.06, -2.06]), 0.018, m.anodized, "hardware", 0.25, 0.016, 8, {
    kitTag: "rudder",
    explodeOffset: [0, -0.1, -0.35],
  });
  addKitHydroRudder(a, "stern-skeg-rudder", plan.point([0, 0.06, -2.06]), m, {
    rootChord: 0.13,
    tipChord: 0.075,
    span: 0.24,
    thicknessRatio: 0.11,
    sweepM: 0.04,
    material: m.accent,
    massKg: 0.55,
    maxDeflectionRad: 0.44,
    propWashShare: 0.35,
    propDiskAreaM2: 0.04,
    explodeOffset: [0, -0.28, -0.45],
  });

  addKayakPaddle(a, m.anodized, m.accent, m.rubber, plan.point([0, 0.36, 0.44]));

  a.socket({ id: "paddler-seat", position: plan.point([0, 0.06, -0.36]), normal: [0, 1, 0], kind: "seat", clearanceM: 0.02 });
  a.anchors = { rider: plan.point([0, 0.08, -0.36]), camera: plan.point([0, 0.35, 0]) };
  a.features.push("cockpit-aperture", "decked-bow", "foot-braces");
  return a.finish();
}
