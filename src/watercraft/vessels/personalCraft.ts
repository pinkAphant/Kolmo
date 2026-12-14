import {
  buildLoftedSolid,
  makeLathe,
  makeRing,
  makeSweptTube,
  type Vec3,
} from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { convexCell } from "./hullLoft.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

function shapedBoardVertices(length: number, width: number, thickness: number, rocker = 0.03): Vec3[] {
  const stations = [
    { z: -length / 2, width: width * 0.12, lift: rocker * 0.45 },
    { z: -length * 0.36, width: width * 0.45, lift: 0 },
    { z: 0, width: width * 0.5, lift: -rocker * 0.15 },
    { z: length * 0.36, width: width * 0.43, lift: rocker * 0.35 },
    { z: length / 2, width: width * 0.06, lift: rocker },
  ];
  return stations.flatMap(
    (station) =>
      [
        [0, station.lift + thickness / 2, station.z],
        [station.width, station.lift, station.z],
        [0, station.lift - thickness / 2, station.z],
        [-station.width, station.lift, station.z],
      ] as Vec3[],
  );
}

function surfboardOutlineHalfW(u: number, maxHalfW: number): number {
  if (u >= 0.995) return maxHalfW * 0.03;
  if (u <= 0.005) return maxHalfW * 0.38;
  const tailTaper = Math.pow(Math.min(1, u / 0.54), 0.48);
  const noseTaper = u <= 0.54 ? 1 : Math.pow(Math.max(0.002, (1 - u) / 0.46), 0.72);
  return Math.max(0.008, maxHalfW * (0.38 + 0.62 * tailTaper) * noseTaper);
}

function bodyboardOutlineHalfW(u: number, maxHalfW: number): number {
  if (u <= 0.58) {
    const t = u / 0.58;
    return maxHalfW * (0.74 + 0.26 * Math.sin((t * Math.PI) / 2));
  }
  const t = (u - 0.58) / 0.42;
  return maxHalfW * (1 - 0.46 * t * t);
}

export function buildBodyboard(): VesselRig {
  const length = 1.05;
  const width = 0.58;
  const thickness = 0.056;
  const spec: VesselSpec = {
    id: "bodyboard",
    family: "personal",
    label: "Bodyboard",
    description: "Closed-cell bodyboard with lofted chine rails, HDPE slick bottom skin, graduated tail channels, nose bulbs, and leash plug.",
    dimensions: { length, width, height: 0.085 },
    designMassKg: 3.1,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#f0683e",
      hullSecondary: "#d9532b",
      lower: "#f6f3e8",
      deck: "#f4d154",
      accent: "#1c3840",
      rubber: "#141d20",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);

  const stationCount = 13;
  const maxHalfW = width * 0.5;
  const coreRings: Vec3[][] = [];
  const slickRings: Vec3[][] = [];

  for (let i = 0; i < stationCount; i += 1) {
    const u = i / (stationCount - 1);
    const z = -length * 0.5 + u * length;
    const hw = bodyboardOutlineHalfW(u, maxHalfW);
    const rocker = 0.012 * Math.pow(Math.max(0, (0.35 - u) / 0.35), 2) + 0.042 * Math.pow(Math.max(0, (u - 0.55) / 0.45), 2.1);
    const th = thickness * (0.78 + 0.22 * Math.sin(Math.PI * Math.min(0.96, 0.08 + u * 0.84)));
    const yBot = rocker - th * 0.36;
    const yChine = rocker + th * 0.08;
    const yTop = rocker + th * 0.56;

    coreRings.push([
      [-hw * 0.82, yBot, z],
      [hw * 0.82, yBot, z],
      [hw, yChine, z],
      [hw * 0.88, yTop, z],
      [0, yTop + 0.004, z],
      [-hw * 0.88, yTop, z],
      [-hw, yChine, z],
    ]);

    slickRings.push([
      [-hw * 0.8, yBot - 0.0055, z],
      [hw * 0.8, yBot - 0.0055, z],
      [hw * 0.82, yBot - 0.0005, z],
      [-hw * 0.82, yBot - 0.0005, z],
    ]);
  }

  a.add("shaped-core", buildLoftedSolid(coreRings), m.deck, "hull", 2.1, {
    collider: true,
    explodeOffset: [0, 0.25, 0],
  });
  a.add("hdpe-slick-bottom", buildLoftedSolid(slickRings), m.lower, "hull", 0.65, {
    collider: false,
    explodeOffset: [0, -0.35, 0],
  });

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`tail-channel-skeg-${tag}`, [side * 0.14, -0.023, -0.31], [0.022, 0.008, 0.34], m.hull, "propulsion", 0.08, {
      collider: false,
      explodeOffset: [side * 0.28, -0.42, -0.15],
    });
    a.box(`nose-grip-bulb-${tag}`, [side * 0.115, 0.057, 0.44], [0.065, 0.014, 0.11], m.hull, "hardware", 0.06, {
      collider: false,
      rotation: [-0.09, 0, 0],
      explodeOffset: [side * 0.24, 0.42, 0.18],
    });
  }

  const plug = makeLathe(
    [
      [0, 0],
      [0.02, 0],
      [0.02, 0.014],
      [0.013, 0.016],
      [0, 0.016],
    ],
    12,
  );
  a.add("leash-plug", plug, m.rubber, "hardware", 0.04, {
    collider: false,
    position: [0.08, 0.036, 0.26],
    explodeOffset: [0.1, 0.48, 0.12],
  });

  const dispVerts = shapedBoardVertices(length, width, thickness * 1.15, 0.035);
  a.displacement(convexCell("bodyboard-foam-displacement", dispVerts));
  a.anchors = { rider: [0, thickness / 2 + 0.04, -length * 0.1], camera: [0, 0.1, 0] };
  return a.finish();
}

export function buildSurfboard(): VesselRig {
  const length = 2.15;
  const width = 0.56;
  const thickness = 0.072;
  const spec: VesselSpec = {
    id: "surfboard",
    family: "personal",
    label: "Surfboard",
    description: "Rockered lofted surfboard split by a cedar wood stringer with grooved traction pad, kicktail, and thruster NACA fins.",
    dimensions: { length, width, height: 0.29 },
    designMassKg: 5.1,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ece7d3",
      hullSecondary: "#dad3bb",
      lower: "#e5dfc9",
      deck: "#f2eee0",
      wood: "#7e4928",
      accent: "#cc4e34",
      anodized: "#26404a",
      rubber: "#182124",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);

  const stationCount = 16;
  const maxHalfW = width * 0.5;
  const stringerHalfW = 0.0085;
  const portRings: Vec3[][] = [];
  const stbdRings: Vec3[][] = [];
  const stringerRings: Vec3[][] = [];

  const rockerAt = (u: number): number =>
    0.028 * Math.pow(Math.max(0, (0.38 - u) / 0.38), 2) + 0.082 * Math.pow(Math.max(0, (u - 0.52) / 0.48), 2.15);

  for (let i = 0; i < stationCount; i += 1) {
    const u = i / (stationCount - 1);
    const z = -length * 0.5 + u * length;
    const hw = Math.max(stringerHalfW + 0.006, surfboardOutlineHalfW(u, maxHalfW));
    const rocker = rockerAt(u);
    const env = Math.sin(Math.PI * Math.min(0.97, 0.06 + u * 0.88));
    const th = thickness * (0.42 + 0.58 * Math.pow(env, 0.65));
    const yBot = rocker - th * 0.45;
    const yRailLow = rocker - th * 0.14;
    const yRailHigh = rocker + th * 0.18;
    const yCrown = rocker + th * 0.55;

    stringerRings.push([
      [-stringerHalfW, yBot - 0.0006, z],
      [stringerHalfW, yBot - 0.0006, z],
      [stringerHalfW, yCrown + 0.0008, z],
      [-stringerHalfW, yCrown + 0.0008, z],
    ]);

    portRings.push([
      [stringerHalfW + 0.0025, yBot, z],
      [hw * 0.68, yBot + th * 0.04, z],
      [hw, yRailLow, z],
      [hw * 0.96, yRailHigh, z],
      [hw * 0.62, yCrown - th * 0.08, z],
      [stringerHalfW + 0.0025, yCrown, z],
    ]);

    stbdRings.push([
      [-stringerHalfW - 0.0025, yCrown, z],
      [-hw * 0.62, yCrown - th * 0.08, z],
      [-hw * 0.96, yRailHigh, z],
      [-hw, yRailLow, z],
      [-hw * 0.68, yBot + th * 0.04, z],
      [-stringerHalfW - 0.0025, yBot, z],
    ]);
  }

  a.add("cedar-stringer", buildLoftedSolid(stringerRings), m.wood, "hull", 0.65, {
    collider: true,
    explodeOffset: [0, 0.05, 0],
  });
  a.add("shaped-core-port", buildLoftedSolid(portRings), m.hull, "hull", 1.85, {
    collider: true,
    explodeOffset: [0.42, 0.08, 0],
  });
  a.add("shaped-core-stbd", buildLoftedSolid(stbdRings), m.hull, "hull", 1.85, {
    collider: true,
    explodeOffset: [-0.42, 0.08, 0],
  });

  const padZ = -length * 0.34;
  const padY = rockerAt(0.16) + thickness * 0.38;
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`traction-pad-${tag}`, [side * 0.068, padY, padZ], [0.11, 0.009, 0.3], m.rubber, "deck", 0.09, {
      collider: false,
      explodeOffset: [side * 0.2, 0.42, -0.15],
    });
  }
  a.box("traction-kicktail", [0, padY + 0.012, -length * 0.44], [0.21, 0.026, 0.055], m.accent, "deck", 0.07, {
    collider: false,
    explodeOffset: [0, 0.48, -0.22],
  });

  const plug = makeLathe(
    [
      [0, 0],
      [0.018, 0],
      [0.018, 0.014],
      [0, 0.015],
    ],
    12,
  );
  a.add("leash-plug", plug, m.rubber, "hardware", 0.03, {
    collider: false,
    position: [0, padY - 0.004, -length * 0.47],
    explodeOffset: [0, 0.52, -0.28],
  });

  const finBottomY = rockerAt(0.17) - thickness * 0.28;
  a.box("center-fin-box", [0, finBottomY + 0.008, -length * 0.33], [0.028, 0.02, 0.22], m.anodized, "hardware", 0.1, {
    collider: false,
    explodeOffset: [0, -0.28, -0.15],
  });
  a.foil(
    "single-fin",
    { rootChord: 0.165, tipChord: 0.065, span: 0.195, thicknessRatio: 0.095, sweepM: 0.11, spanSteps: 5, chordSamples: 8 },
    m.accent,
    "propulsion",
    0.18,
    {
      position: [0, finBottomY, -length * 0.34],
      explodeOffset: [0, -0.5, -0.2],
    },
  );
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.foil(
      `side-bite-fin-${tag}`,
      {
        rootChord: 0.11,
        tipChord: 0.048,
        span: 0.115,
        thicknessRatio: 0.09,
        sweepM: 0.065,
        cantM: side * 0.018,
        spanSteps: 4,
        chordSamples: 7,
      },
      m.anodized,
      "propulsion",
      0.09,
      {
        position: [side * 0.165, finBottomY + 0.012, -length * 0.24],
        rotation: [0, side * -0.05, 0],
        explodeOffset: [side * 0.32, -0.42, -0.14],
      },
    );
  }

  a.rudder({
    id: "surfboard-dorsal-fin-carve",
    partId: "single-fin",
    position: [0, finBottomY - 0.095, -length * 0.34],
    areaM2: 0.022,
    aspectRatio: 1.7,
    maxDeflectionRad: 0.24,
    propWashShare: 0,
    propDiskAreaM2: 0.01,
    submersionRadiusM: 0.14,
    steerSign: 1,
  });

  const dispVerts = shapedBoardVertices(length, width, thickness * 1.12, 0.065);
  a.displacement(convexCell("surfboard-foam-displacement", dispVerts));
  a.anchors = { rider: [0, thickness / 2 + 0.04, -length * 0.1], camera: [0, 0.1, 0] };
  a.features.push("single-fin", "rockered-core");
  return a.finish();
}

export function buildInnerTube(): VesselRig {
  const spec: VesselSpec = {
    id: "tube",
    family: "personal",
    label: "Inner tube",
    description: "Twelve-chamber modular inflatable torus with welded seam collars, four molded grab handles, tow grommet, and open center.",
    dimensions: { length: 1.24, width: 1.24, height: 0.32 },
    designMassKg: 6.4,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#ee6644",
      hullSecondary: "#f3c548",
      lower: "#ee6644",
      accent: "#286e82",
      trim: "#1b282c",
      rubber: "#141d20",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);

  const majorR = 0.45;
  const minorR = 0.15;
  const segments = 12;

  for (let index = 0; index < segments; index += 1) {
    const start = (index / segments) * Math.PI * 2;
    const end = ((index + 1) / segments) * Math.PI * 2;
    const mid = (start + end) * 0.5;

    const arc0 = start + 0.011;
    const arc1 = end - 0.011;
    const arcPts: Vec3[] = Array.from({ length: 5 }, (_, k) => {
      const ang = arc0 + ((arc1 - arc0) * k) / 4;
      return [Math.cos(ang) * majorR, 0, Math.sin(ang) * majorR];
    });
    const chamberGeo = makeSweptTube(arcPts, minorR, { tubularSegments: 8, radialSegments: 12 });
    const chamberMat = index % 3 === 0 ? m.hull : index % 3 === 1 ? m.hullSecondary : m.accent;
    a.add(`torus-chamber-${index}`, chamberGeo, chamberMat, "fender", 0.42, {
      collider: false,
      explodeOffset: [Math.cos(mid) * 0.46, 0.06, Math.sin(mid) * 0.46],
    });

    const collar = makeRing(minorR + 0.008, minorR - 0.014, 0.016, 12);
    collar.rotateY(-start);
    a.add(`seam-collar-${index}`, collar, m.trim, "hardware", 0.05, {
      collider: false,
      position: [Math.cos(start) * majorR, 0, Math.sin(start) * majorR],
      explodeOffset: [Math.cos(start) * 0.58, 0.18, Math.sin(start) * 0.58],
    });

    const vertices: Vec3[] = [];
    for (const y of [-0.15, 0.15]) {
      for (const radius of [0.3, 0.6]) {
        vertices.push(
          [Math.cos(start) * radius, y, Math.sin(start) * radius],
          [Math.cos(end) * radius, y, Math.sin(end) * radius],
        );
      }
    }
    a.displacement(convexCell(`tube-cell-${index}`, vertices));
  }

  for (let h = 0; h < 4; h += 1) {
    const theta = (h * 0.5 + 0.25) * Math.PI;
    const span = 0.16;
    const handlePts: Vec3[] = [
      [Math.cos(theta - span) * majorR, minorR * 0.88, Math.sin(theta - span) * majorR],
      [Math.cos(theta - span * 0.45) * (majorR + 0.015), minorR + 0.048, Math.sin(theta - span * 0.45) * (majorR + 0.015)],
      [Math.cos(theta + span * 0.45) * (majorR + 0.015), minorR + 0.048, Math.sin(theta + span * 0.45) * (majorR + 0.015)],
      [Math.cos(theta + span) * majorR, minorR * 0.88, Math.sin(theta + span) * majorR],
    ];
    a.tube(`grab-handle-${h}`, handlePts, 0.016, m.rubber, "hardware", 0.16, {
      tubularSegments: 14,
      radialSegments: 7,
      explodeOffset: [Math.cos(theta) * 0.62, 0.42, Math.sin(theta) * 0.62],
    });
  }

  const towRing = makeRing(0.042, 0.024, 0.016, 12);
  towRing.rotateX(Math.PI / 2);
  a.add("bow-tow-grommet", towRing, m.metal, "hardware", 0.12, {
    collider: false,
    position: [0, 0, majorR + minorR + 0.025],
    explodeOffset: [0, 0.1, 0.72],
  });

  const valve = makeLathe(
    [
      [0, 0],
      [0.018, 0],
      [0.018, 0.016],
      [0.012, 0.018],
      [0.012, 0.036],
      [0, 0.038],
    ],
    10,
  );
  a.add("inflation-valve", valve, m.rubber, "hardware", 0.03, {
    collider: false,
    position: [-majorR, minorR * 0.96, 0],
    explodeOffset: [-0.65, 0.45, 0],
  });

  a.anchors = { rider: [0, 0.18, -0.45], camera: [0, 0.1, 0] };
  return a.finish();
}
