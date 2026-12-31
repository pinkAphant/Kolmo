import { personalDrawings } from "./drawings.ts";
import { type HullDimensions } from "@khr3/cad/hull";
import { buildLoftedSolid, makeLathe, makeRing, type Vec3 } from "@khr3/cad/mesh";
import { indexedDrawing, panelGeometry, recordPanel } from "@khr3/cad/drawing";
import { VesselAssembly } from "./assembly.ts";
import { convexCell } from "@khr3/cad/hull";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

/** Register skin strips before passing the same rings to CAD for solid caps. */
function boardSkins(parts: Record<string, Vec3[][]>) {
  const drawing = indexedDrawing([...new Set(Object.values(parts).flat(2))]);
  for (const [tag, rings] of Object.entries(parts)) {
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i-1]!, b = rings[i]!;
      for (let j = 0; j < a.length; j++) {
        const next = (j+1) % a.length;
        drawing.add(tag, [a[j]!, a[next]!, b[next]!, b[j]!]);
      }
    }
  }
  return (tag: string) => {
    const geometry = buildLoftedSolid(parts[tag]!, { snapToLattice: false });
    recordPanel(geometry, drawing.source, tag);
    return geometry;
  };
}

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

export function buildBodyboard(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const length = personalDrawings.bodyboard[0] * (dims.lengthScale ?? 1);
  const width = personalDrawings.bodyboard[1] * (dims.beamScale ?? 1);
  const thickness = personalDrawings.bodyboard[2] * (dims.heightScale ?? 1);
  const spec: VesselSpec = {
    id: "bodyboard",
    family: "personal",
    label: "Bodyboard",
    description: "Closed-cell bodyboard with lofted chine rails, HDPE slick bottom skin, graduated tail channels, nose bulbs, and leash plug.",
    dimensions: { length, width, height: 0.085 + thickness - 0.056 },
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

    const left: Vec3 = [-hw * 0.82, yBot, z], right: Vec3 = [hw * 0.82, yBot, z];
    coreRings.push([
      left, right,
      [hw, yChine, z],
      [hw * 0.88, yTop, z],
      [0, yTop + 0.004, z],
      [-hw * 0.88, yTop, z],
      [-hw, yChine, z],
    ]);

    slickRings.push([
      [-hw * 0.8, yBot - 0.0055, z],
      [hw * 0.8, yBot - 0.0055, z],
      right, left,
    ]);
  }

  const skin = boardSkins({ core: coreRings, slick: slickRings });
  a.add("shaped-core", skin("core"), m.deck, "hull", 2.1, {
    collider: true,
    explodeOffset: [0, 0.25, 0],
  });
  a.add("hdpe-slick-bottom", skin("slick"), m.lower, "hull", 0.65, {
    collider: false,
    explodeOffset: [0, -0.35, 0],
  });

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    a.box(`tail-channel-skeg-${tag}`, [side * width * (0.14 / 0.58), -thickness * (0.023 / 0.056), -length * (0.31 / 1.05)], [0.022, 0.008, 0.34], m.hull, "propulsion", 0.08, {
      collider: false,
      explodeOffset: [side * 0.28, -0.42, -0.15],
    });
    a.box(`nose-grip-bulb-${tag}`, [side * width * (0.115 / 0.58), 0.057 + (thickness - 0.056) * 0.56, length * (0.44 / 1.05)], [0.065, 0.014, 0.11], m.hull, "hardware", 0.06, {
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
    position: [width * (0.08 / 0.58), 0.036 + (thickness - 0.056) * 0.56, length * (0.26 / 1.05)],
    explodeOffset: [0.1, 0.48, 0.12],
  });

  const dispVerts = shapedBoardVertices(length, width, thickness * 1.15, 0.035);
  a.displacement(convexCell("bodyboard-foam-displacement", dispVerts));
  a.constructionPoints = {
    beamScale: { position: [width / 2, 0, 0], tangent: [width / (2 * (dims.beamScale ?? 1)), 0, 0] },
    lengthScale: { position: [0, 0, length / 2], tangent: [0, 0, length / (2 * (dims.lengthScale ?? 1))] },
    heightScale: { position: [0, thickness / 2, 0], tangent: [0, thickness / (2 * (dims.heightScale ?? 1)), 0] },
  };
  a.anchors = { rider: [0, thickness / 2 + 0.04, -length * 0.1], camera: [0, 0.1, 0] };
  return a.finish();
}

export function buildSurfboard(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const length = personalDrawings.surfboard[0] * (dims.lengthScale ?? 1);
  const width = personalDrawings.surfboard[1] * (dims.beamScale ?? 1);
  const thickness = personalDrawings.surfboard[2] * (dims.heightScale ?? 1);
  const spec: VesselSpec = {
    id: "surfboard",
    family: "personal",
    label: "Surfboard",
    description: "Rockered lofted surfboard split by a cedar wood stringer with grooved traction pad, kicktail, and thruster NACA fins.",
    dimensions: { length, width, height: 0.29 + thickness - 0.072 },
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

    const spine: Vec3[] = [
      [-stringerHalfW, yBot, z],
      [stringerHalfW, yBot, z],
      [stringerHalfW, yCrown, z],
      [-stringerHalfW, yCrown, z],
    ];
    stringerRings.push(spine);

    portRings.push([
      spine[1]!,
      [hw * 0.68, yBot + th * 0.04, z],
      [hw, yRailLow, z],
      [hw * 0.96, yRailHigh, z],
      [hw * 0.62, yCrown - th * 0.08, z],
      spine[2]!,
    ]);

    stbdRings.push([
      spine[3]!,
      [-hw * 0.62, yCrown - th * 0.08, z],
      [-hw * 0.96, yRailHigh, z],
      [-hw, yRailLow, z],
      [-hw * 0.68, yBot + th * 0.04, z],
      spine[0]!,
    ]);
  }

  const skin = boardSkins({ spine: stringerRings, port: portRings, starboard: stbdRings });
  a.add("cedar-stringer", skin("spine"), m.wood, "hull", 0.65, {
    collider: true,
    explodeOffset: [0, 0.05, 0],
  });
  a.add("shaped-core-port", skin("port"), m.hull, "hull", 1.85, {
    collider: true,
    explodeOffset: [0.42, 0.08, 0],
  });
  a.add("shaped-core-stbd", skin("starboard"), m.hull, "hull", 1.85, {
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
        position: [side * width * (0.165 / 0.56), finBottomY + 0.012, -length * 0.24],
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
  a.constructionPoints = {
    beamScale: { position: [width / 2, 0, 0], tangent: [width / (2 * (dims.beamScale ?? 1)), 0, 0] },
    lengthScale: { position: [0, 0, length / 2], tangent: [0, 0, length / (2 * (dims.lengthScale ?? 1))] },
    heightScale: { position: [0, thickness / 2, 0], tangent: [0, thickness / (2 * (dims.heightScale ?? 1)), 0] },
  };
  a.anchors = { rider: [0, thickness / 2 + 0.04, -length * 0.1], camera: [0, 0.1, 0] };
  a.features.push("single-fin", "rockered-core");
  return a.finish();
}

export function buildInnerTube(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const majorR = personalDrawings.tube[0] / 2;
  const minorR = personalDrawings.tube[2] * (dims.heightScale ?? 1);
  const rx = majorR * (dims.beamScale ?? 1), rz = majorR * (dims.lengthScale ?? 1);
  const spec: VesselSpec = {
    id: "tube",
    family: "personal",
    label: "Inner tube",
    description: "Twelve-chamber modular inflatable torus with welded seam collars, four molded grab handles, tow grommet, and open center.",
    // Include the stock valve and collar allowances in the catalog envelope.
    dimensions: { length: 2 * (rz + minorR) + 0.04, width: 2 * (rx + minorR) + 0.04, height: 2 * minorR + 0.02 },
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

  a.constructionPoints = {
    beamScale: { position: [rx + minorR, 0, 0], tangent: [majorR, 0, 0] },
    lengthScale: { position: [0, 0, rz + minorR], tangent: [0, 0, majorR] },
    heightScale: { position: [-rx, minorR, 0], tangent: [0, 0.15, 0] },
  };
  // One closed centerline. Every eighth station is shared by two chamber skins.
  const segments = 12, strips = 8, sides = 12;
  const rings = Array.from({ length: segments * strips }, (_, i) => {
    const angle = i * 2 * Math.PI / (segments * strips);
    const c = Math.cos(angle), s = Math.sin(angle);
    const speed = Math.hypot(rx * s, rz * c);
    return Array.from({ length: sides }, (_, j): Vec3 => {
      const phase = j * 2 * Math.PI / sides, radius = minorR * Math.cos(phase);
      return [rx * c + radius * rz * c / speed, minorR * Math.sin(phase), rz * s + radius * rx * s / speed];
    });
  });
  const drawing = indexedDrawing(rings.flat());
  rings.forEach((ring, i) => {
    const next = rings[(i + 1) % rings.length]!;
    ring.forEach((p, j) => {
      const k = (j + 1) % sides;
      drawing.add(String(Math.floor(i / strips)), [p, ring[k]!, next[k]!, next[j]!]);
    });
  });

  for (let index = 0; index < segments; index += 1) {
    const start = (index / segments) * Math.PI * 2;
    const end = ((index + 1) / segments) * Math.PI * 2;
    const mid = (start + end) * 0.5;

    const chamberGeo = panelGeometry(drawing.source, String(index));
    const chamberMat = index % 3 === 0 ? m.hull : index % 3 === 1 ? m.hullSecondary : m.accent;
    a.add(`torus-chamber-${index}`, chamberGeo, chamberMat, "fender", 0.42, {
      collider: false,
      explodeOffset: [Math.cos(mid) * 0.46, 0.06, Math.sin(mid) * 0.46],
    });

    const collar = makeRing(minorR + 0.008, minorR - 0.014, 0.016, 12);
    collar.rotateY(Math.atan2(-rx * Math.sin(start), rz * Math.cos(start)));
    a.add(`seam-collar-${index}`, collar, m.trim, "hardware", 0.05, {
      collider: false,
      position: [Math.cos(start) * rx, 0, Math.sin(start) * rz],
      explodeOffset: [Math.cos(start) * 0.58, 0.18, Math.sin(start) * 0.58],
    });

    const vertices = [...rings[index * strips]!, ...rings[((index + 1) % segments) * strips]!];
    a.displacement(convexCell(`tube-cell-${index}`, vertices));
  }

  for (let h = 0; h < 4; h += 1) {
    const theta = (h * 0.5 + 0.25) * Math.PI;
    const span = 0.16;
    const handlePts: Vec3[] = [
      [Math.cos(theta - span) * rx, minorR * 0.88, Math.sin(theta - span) * rz],
      [Math.cos(theta - span * 0.45) * (rx + 0.015), minorR + 0.048, Math.sin(theta - span * 0.45) * (rz + 0.015)],
      [Math.cos(theta + span * 0.45) * (rx + 0.015), minorR + 0.048, Math.sin(theta + span * 0.45) * (rz + 0.015)],
      [Math.cos(theta + span) * rx, minorR * 0.88, Math.sin(theta + span) * rz],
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
    position: [0, 0, rz + minorR + 0.025],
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
    position: [-rx, minorR * 0.96, 0],
    explodeOffset: [-0.65, 0.45, 0],
  });

  a.anchors = { rider: [0, minorR + 0.03, -rz], camera: [0, 0.1, 0] };
  return a.finish();
}
