import * as THREE from "three";
import { buildCadHelmControls, buildCadPropellerGeometry, buildCadSeat } from "@khr3/cad/fittings";
import {
    buildLoftedSolid,
    extrudeProfileGeometry as extrudeProfile,
    makeChamferBox,
    makeLathe,
    makeNacaFoil,
    makeRing,
    makeSweptTube,
    makeTaperedStrut,
    snapMacroVec3,
    type Vec3,
} from "@khr3/cad/mesh";
import type { VesselAssembly } from "./assembly.ts";
import type { VesselMaterials } from "./materials.ts";

function addCadGroupMeshes(
  a: VesselAssembly,
  group: THREE.Group,
  role: "furniture" | "hardware",
  opts: {
    kitTag: string;
    position: Vec3;
    yOffset?: number;
    rotationY?: number;
    firstMassKg: number;
    partMassKg: number;
    firstCollider?: boolean;
    socketId?: string;
    actuation?: { kind: "steer-yaw"; axis: "y"; gain: number };
    explodeFirst: Vec3;
    explodeRest: Vec3;
    materialFor?: (mesh: THREE.Mesh, isFirst: boolean) => THREE.Material;
  },
): void {
  let isFirst = true;
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const geo = child.geometry;
    geo.rotateX(child.rotation.x);
    geo.rotateY(child.rotation.y);
    geo.rotateZ(child.rotation.z);
    geo.translate(child.position.x, child.position.y + (opts.yOffset ?? 0), child.position.z);
    if (opts.rotationY) geo.rotateY(opts.rotationY);
    const mat = opts.materialFor ? opts.materialFor(child, isFirst) : (child.material as THREE.Material);
    a.add(child.name, geo, mat, role, isFirst ? opts.firstMassKg : opts.partMassKg, {
      kitTag: opts.kitTag,
      collider: isFirst ? Boolean(opts.firstCollider) : false,
      socketId: isFirst ? opts.socketId : undefined,
      position: opts.position,
      actuation: opts.actuation,
      explodeOffset: isFirst ? opts.explodeFirst : opts.explodeRest,
    });
    isFirst = false;
  }
}

/**
 * Builds a reusable 3- or 4-blade hydrofoil marine propeller screw centered on `[0, 0, 0]`
 * with its rotation shaft aligned along local `Z` for live `prop-spin` actuation.
 */
export function makeKitPropellerGeometry(
  blades: 3 | 4,
  radiusM: number,
  hubRadiusM = radiusM * 0.28,
): THREE.BufferGeometry {
  return buildCadPropellerGeometry({ blades, radiusM, hubRadiusM });
}

/**
 * Reusable bolstered cockpit / captain bucket seat assembly (optional pedestal, molded shell,
 * contoured seat pan cushion, and bolstered headrest).
 */
export function addKitBucketSeat(
  a: VesselAssembly,
  idPrefix: string,
  basePosition: Vec3,
  m: VesselMaterials,
  opts: {
    scale?: number;
    pedestalHeightM?: number;
    headrest?: boolean;
    massKg?: number;
    socketId?: string;
    collider?: boolean;
  } = {},
): void {
  const s = opts.scale ?? 1;
  const pedH = opts.pedestalHeightM ?? 0;
  const [bx, by, bz] = snapMacroVec3(basePosition);
  const seatBaseY = by + pedH;
  const collider = opts.collider ?? true;
  const totalMass = opts.massKg ?? 14 * s;
  const side = Math.abs(bx) > 0.08 ? Math.sign(bx) : 0;

  if (pedH > 0.04) {
    a.strut(
      `${idPrefix}-pedestal`,
      [bx, by, bz],
      [bx, seatBaseY + 0.02 * s, bz],
      0.046 * s,
      m.metal,
      "furniture",
      totalMass * 0.18,
      0.04 * s,
      10,
      { kitTag: "seat", explodeOffset: [side * 0.24, 0.32, 0] },
    );
  }

  const { group: seatGrp } = buildCadSeat({
    kind: "bucket",
    name: idPrefix,
    width: 0.46 * s,
    depth: 0.44 * s,
    backHeight: 0.5 * s,
    bolster: true,
    headrest: opts.headrest !== false,
    material: m.hullSecondary,
    bolsterMaterial: m.accent,
  });
  addCadGroupMeshes(a, seatGrp, "furniture", {
    kitTag: "seat",
    position: [bx, seatBaseY, bz],
    yOffset: 0.08 * s,
    firstMassKg: totalMass * 0.56,
    partMassKg: totalMass * 0.12,
    firstCollider: collider,
    socketId: opts.socketId,
    explodeFirst: [side * 0.28, 0.46, 0],
    explodeRest: [side * 0.28, 0.56, 0],
    materialFor: (child, isFirst) =>
      isFirst ? m.hullSecondary : child.name.endsWith("_headrest") ? m.accent : m.cushion,
  });
}

/**
 * Reusable crew / salon / cockpit bench seat assembly (base box, top cushion, and angled backrest).
 */
export function addKitBenchSeat(
  a: VesselAssembly,
  idPrefix: string,
  baseCenter: Vec3,
  widthM: number,
  depthM: number,
  m: VesselMaterials,
  opts: {
    heightM?: number;
    backrestHeightM?: number;
    facing?: "forward" | "aft" | "port" | "stbd";
    massKg?: number;
  } = {},
): void {
  const [cx, cy, cz] = snapMacroVec3(baseCenter);
  const h = opts.heightM ?? 0.34;
  const backH = opts.backrestHeightM ?? 0.32;
  const facing = opts.facing ?? "forward";
  const mass = opts.massKg ?? Math.max(16, widthM * 22);
  const alongZ = facing === "port" || facing === "stbd";
  const sx = alongZ ? depthM : widthM;
  const sz = alongZ ? widthM : depthM;

  a.box(`${idPrefix}-base`, [cx, cy + h * 0.5, cz], [sx, h, sz], m.hullSecondary, "furniture", mass * 0.62, {
    kitTag: "seat",
    collider: true,
  });
  const rotY =
    facing === "aft" ? Math.PI : facing === "port" ? Math.PI * 0.5 : facing === "stbd" ? -Math.PI * 0.5 : 0;
  const { group: benchGrp } = buildCadSeat({
    kind: "bench",
    name: idPrefix,
    width: widthM,
    depth: depthM,
    backHeight: backH,
    bolster: false,
    headrest: false,
    material: m.cushion,
    frameMaterial: m.fabric,
  });
  addCadGroupMeshes(a, benchGrp, "furniture", {
    kitTag: "seat",
    position: [cx, cy + h, cz],
    rotationY: rotY,
    firstMassKg: mass * 0.2,
    partMassKg: mass * 0.18,
    firstCollider: false,
    explodeFirst: [0, 0.28, 0],
    explodeRest: [0, 0.36, 0],
    materialFor: (_child, isFirst) => (isFirst ? m.cushion : m.fabric),
  });
}

/**
 * Reusable sculpted two-tone personal watercraft saddle + bolster strap + passenger grab loop.
 */
export function addKitPwcSaddle(
  a: VesselAssembly,
  m: VesselMaterials,
  opts: {
    sport: boolean;
    lengthScale?: number;
    beamScale?: number;
    socketId?: string;
    variantId?: string;
  },
): void {
  const { sport, lengthScale = 1, beamScale = 1 } = opts;
  const stations: { z: number; halfW: number; baseY: number; topY: number; crown: number }[] = sport
    ? [
        { z: -0.92, halfW: 0.14, baseY: 0.46, topY: 0.54, crown: 0.02 },
        { z: -0.58, halfW: 0.19, baseY: 0.46, topY: 0.57, crown: 0.035 },
        { z: -0.22, halfW: 0.18, baseY: 0.46, topY: 0.56, crown: 0.03 },
        { z: 0.08, halfW: 0.16, baseY: 0.46, topY: 0.58, crown: 0.028 },
        { z: 0.32, halfW: 0.12, baseY: 0.47, topY: 0.55, crown: 0.02 },
      ]
    : [
        { z: -0.98, halfW: 0.17, baseY: 0.46, topY: 0.59, crown: 0.03 },
        { z: -0.62, halfW: 0.22, baseY: 0.46, topY: 0.66, crown: 0.045 },
        { z: -0.28, halfW: 0.21, baseY: 0.46, topY: 0.62, crown: 0.038 },
        { z: 0.06, halfW: 0.19, baseY: 0.46, topY: 0.61, crown: 0.035 },
        { z: 0.34, halfW: 0.14, baseY: 0.47, topY: 0.57, crown: 0.022 },
      ];

  const rings: Vec3[][] = stations.map(({ z: station, halfW: radius, baseY, topY, crown }) => {
    const z = station * lengthScale, halfW = radius * beamScale;
    return [
    [-halfW * 0.88, baseY, z],
    [halfW * 0.88, baseY, z],
    [halfW, (baseY + topY) * 0.52, z],
    [halfW * 0.72, topY, z],
    [0, topY + crown, z],
    [-halfW * 0.72, topY, z],
    [-halfW, (baseY + topY) * 0.52, z],
    ];
  });

  a.box("saddle-pedestal", [0, 0.37, -0.34 * lengthScale], [0.38 * beamScale, 0.18, 1.26 * lengthScale], m.trim, "furniture", 8.5, {
    kitTag: "seat",
    collider: true,
    explodeOffset: [0, 0.36, -0.08],
  });
  a.add("profiled-saddle", buildLoftedSolid(rings), m.fabric, "furniture", sport ? 4.8 : 7.2, {
    kitTag: "seat",
    collider: false,
    socketId: opts.socketId,
    variantId: opts.variantId,
    explodeOffset: [0, 0.62, -0.1],
  });
  a.box(
    "saddle-bolster-strap",
    [0, sport ? 0.56 : 0.62, -0.46],
    [sport ? 0.35 : 0.41, 0.035, 0.11],
    m.cushion,
    "furniture",
    0.4,
    { kitTag: "seat", collider: false, explodeOffset: [0, 0.72, -0.12] },
  );
  a.tube(
    "rear-grab-bar",
    [
      [-0.15, 0.41, -0.94],
      [-0.16, 0.47, -1.12],
      [0, 0.49, -1.17],
      [0.16, 0.47, -1.12],
      [0.15, 0.41, -0.94],
    ],
    0.016,
    m.anodized,
    "hardware",
    0.9,
    { kitTag: "rail", tubularSegments: 16, radialSegments: 7, explodeOffset: [0, 0.5, -0.36] },
  );
}

/**
 * Reusable steerable PWC / tender handlebar kit where every sub-component (swept bar,
 * center clamp pad, port/starboard grips, and finger throttle/brake triggers) is
 * locally constructed around the shared steering column pivot (`barPivot`) so yaw
 * actuation rotates cleanly as one rigid unit without drift.
 */
export function addKitHandlebar(
  a: VesselAssembly,
  pivot: Vec3,
  m: VesselMaterials,
  opts: {
    spanM?: number;
    gainRad?: number;
    idPrefix?: string;
  } = {},
): void {
  const barPivot = snapMacroVec3(pivot);
  const halfSpan = (opts.spanM ?? 0.92) * 0.5;
  const gain = opts.gainRad ?? 0.36;
  const prefix = opts.idPrefix ? `${opts.idPrefix}-` : "";

  const { group: barGrp } = buildCadHelmControls({
    kind: "handlebar",
    name: `${prefix}handlebar`,
    span: halfSpan * 2,
    material: m.anodized,
    accentMaterial: m.accent,
    gripMaterial: m.rubber,
  });
  addCadGroupMeshes(a, barGrp, "hardware", {
    kitTag: "steering",
    position: barPivot,
    firstMassKg: 1.2,
    partMassKg: 0.35,
    actuation: { kind: "steer-yaw", axis: "y", gain },
    explodeFirst: [0, 0.72, 0.15],
    explodeRest: [0, 0.76, 0.15],
  });
}

/**
 * Reusable bridge / flybridge / pilothouse helm station kit (console cabinet, angled instrument
 * dash, multifunction display glass, spoked helm wheel, and throttle or brass engine telegraph).
 */
export function addKitHelmStation(
  a: VesselAssembly,
  idPrefix: string,
  deckBaseCenter: Vec3,
  m: VesselMaterials,
  opts: {
    widthM?: number;
    heightM?: number;
    depthM?: number;
    wheelRadiusM?: number;
    wheelOffsetX?: number;
    woodenWheel?: boolean;
    spokes?: number;
    telegraph?: boolean;
    massKg?: number;
  } = {},
): void {
  const [cx, baseY, cz] = snapMacroVec3(deckBaseCenter);
  const w = opts.widthM ?? 1.45;
  const h = opts.heightM ?? 0.82;
  const d = opts.depthM ?? 0.54;
  const wheelX = cx + (opts.wheelOffsetX ?? 0);
  const mass = opts.massKg ?? 58;

  a.box(`${idPrefix}-console`, [cx, baseY + h * 0.5, cz], [w, h, d], m.trim, "interior", mass, {
    kitTag: "console",
    collider: true,
  });
  a.box(
    `${idPrefix}-dash-panel`,
    [cx, baseY + h + 0.08, cz - d * 0.22],
    [w * 0.86, 0.22, 0.05],
    m.anodized,
    "interior",
    mass * 0.08,
    { kitTag: "console", collider: false, rotation: [0.34, 0, 0] },
  );
  a.box(
    `${idPrefix}-mfd-screen`,
    [wheelX, baseY + h + 0.09, cz - d * 0.25],
    [Math.min(0.46, w * 0.38), 0.15, 0.02],
    m.lampMast,
    "glazing",
    0.8,
    { kitTag: "glazing", collider: false, rotation: [0.34, 0, 0] },
  );

  const wheelR = opts.wheelRadiusM ?? 0.23;
  a.helmWheel(
    `${idPrefix}-wheel`,
    [wheelX, baseY + h * 0.84, cz - d * 0.56],
    opts.woodenWheel ? m.wood : m.metal,
    wheelR,
    0.28,
    opts.spokes ?? (opts.woodenWheel ? 6 : 5),
    Boolean(opts.woodenWheel),
  );

  if (opts.telegraph) {
    const tx = cx + Math.min(w * 0.36, 0.58);
    a.strut(
      `${idPrefix}-telegraph-pedestal`,
      [tx, baseY + h, cz - d * 0.05],
      [tx, baseY + h + 0.34, cz - d * 0.05],
      0.038,
      m.brass,
      "hardware",
      4.5,
      0.052,
      10,
      { kitTag: "steering" },
    );
    const dial = makeLathe(
      [
        [0, -0.04],
        [0.095, -0.04],
        [0.095, 0.04],
        [0, 0.04],
      ],
      14,
    );
    dial.rotateZ(Math.PI / 2);
    a.add(`${idPrefix}-telegraph-head`, dial, m.brass, "hardware", 2.4, {
      kitTag: "steering",
      collider: false,
      position: [tx, baseY + h + 0.4, cz - d * 0.05],
    });
  } else {
    const bx = wheelX + Math.min(0.32, w * 0.24);
    a.box(
      `${idPrefix}-throttle-binnacle`,
      [bx, baseY + h + 0.07, cz - d * 0.3],
      [0.085, 0.14, 0.16],
      m.anodized,
      "hardware",
      1.8,
      { kitTag: "steering", collider: false },
    );
  }
}

/**
 * Reusable local-stock-pivoted NACA-00xx hydrodynamic rudder blade (+ optional vertical stock
 * post and tiller arm) that automatically registers a `HydroRudderSpec` on the assembly.
 */
export function addKitHydroRudder(
  a: VesselAssembly,
  id: string,
  stockTopPivot: Vec3,
  m: VesselMaterials,
  opts: {
    rootChord: number;
    tipChord: number;
    span: number;
    thicknessRatio?: number;
    sweepM?: number;
    material?: THREE.Material;
    massKg?: number;
    maxDeflectionRad?: number;
    propWashShare?: number;
    propDiskAreaM2?: number;
    stockTopY?: number;
    tillerLengthM?: number;
    explodeOffset?: Vec3;
  },
): void {
  const pivot = snapMacroVec3(stockTopPivot);
  const maxDeflect = opts.maxDeflectionRad ?? 0.44;
  const visualYawGain = -maxDeflect;

  const blade = makeNacaFoil({
    rootChord: opts.rootChord,
    tipChord: opts.tipChord,
    span: opts.span,
    thicknessRatio: opts.thicknessRatio ?? 0.13,
    sweepM: opts.sweepM ?? opts.rootChord * 0.16,
    spanSteps: 4,
    chordSamples: 8,
  });
  blade.translate(0, 0, -opts.rootChord * 0.24);

  const side = Math.abs(pivot[0]) > 0.06 ? Math.sign(pivot[0]) : 0;
  const explode = opts.explodeOffset ?? [side * 0.36, -0.46, -0.68];

  a.add(id, blade, opts.material ?? m.lower, "propulsion", opts.massKg ?? 18, {
    kitTag: "rudder",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: visualYawGain },
    explodeOffset: explode,
  });

  if (opts.stockTopY !== undefined && opts.stockTopY > pivot[1] + 0.04) {
    const stockH = opts.stockTopY - pivot[1];
    const stockGeo = makeTaperedStrut([0, -opts.span * 0.18, 0], [0, stockH, 0], 0.032, 0.028, 10);
    a.add(`${id}-stock`, stockGeo, m.metal, "hardware", Math.max(1.5, stockH * 4.2), {
      kitTag: "rudder",
      collider: false,
      position: pivot,
      actuation: { kind: "steer-yaw", axis: "y", gain: visualYawGain },
      explodeOffset: [explode[0], 0.22, explode[2] * 0.7],
    });
  }

  if (opts.tillerLengthM && opts.tillerLengthM > 0.12) {
    const tl = opts.tillerLengthM;
    const tillerY = opts.stockTopY ?? pivot[1];
    const tillerGeo = makeSweptTube(
      [
        [0, 0, 0],
        [0.04 * tl, 0.04, 0.34 * tl],
        [0.12 * tl, 0.03, 0.68 * tl],
        [0.18 * tl, 0.06, tl],
      ],
      0.022,
      { tubularSegments: 16, radialSegments: 7 },
    );
    a.add(`${id}-tiller`, tillerGeo, m.wood, "hardware", 2.2, {
      kitTag: "steering",
      collider: false,
      position: [pivot[0], tillerY, pivot[2]],
      actuation: { kind: "steer-yaw", axis: "y", gain: visualYawGain },
      explodeOffset: [0, 0.45, -0.45],
    });
  }

  const meanChord = 0.5 * (opts.rootChord + opts.tipChord);
  const areaM2 = Math.max(0.012, meanChord * opts.span);
  const aspectRatio = Math.max(0.6, opts.span / Math.max(0.05, meanChord));
  a.rudder({
    id: `${id}-hydro`,
    partId: id,
    position: [pivot[0], pivot[1] - opts.span * 0.48, pivot[2]],
    areaM2,
    aspectRatio,
    maxDeflectionRad: maxDeflect,
    propWashShare: opts.propWashShare ?? 0.7,
    propDiskAreaM2: opts.propDiskAreaM2 ?? 0.18,
    submersionRadiusM: Math.max(0.12, opts.span * 0.5),
    steerSign: 1,
  });
}

/**
 * Reusable steerable modular outboard motor kit where EVERY steered part (cowl, top cap,
 * mid-section leg, anti-cavitation plate, gearcase torpedo, and skeg fin) is locally offset
 * around the shared vertical swivel pivot `[0, y, z]` and registers hydrodynamic rudder steering.
 */
export function addKitOutboardMotor(
  a: VesselAssembly,
  m: VesselMaterials,
  z: number,
  y: number,
  thrust: number,
  power: "small" | "performance",
  transomBottomY?: number,
): void {
  const perf = power === "performance";
  const s = perf ? 1.24 : 0.92;
  const pivot = snapMacroVec3([0, y, z]);
  const screwRadius = 0.175 * s;
  // Align the plate with the keel and leave one plate thickness over the blade tips.
  const plateThickness = 0.018;
  const plateOffset = screwRadius + 1.5 * plateThickness;
  const propDrop = transomBottomY === undefined ? (perf ? 0.62 : 0.38)
    : pivot[1] - transomBottomY + plateOffset;
  const propY = pivot[1] - propDrop;
  const screwCenter: [number, number, number] = [0, propY, pivot[2] - 0.23 * s];
  const maxDeflect = 0.38;
  const yawGain = -maxDeflect;

  a.box(
    `${power}-transom-clamp`,
    [0, pivot[1] + 0.22 * s, pivot[2] + 0.13 * s],
    [0.24 * s, 0.24 * s, 0.12 * s],
    m.anodized,
    "propulsion",
    7 * s,
    { kitTag: "propulsion", collider: false, explodeOffset: [0, -0.08, -0.35] },
  );
  a.strut(
    `${power}-trim-ram`,
    [0, pivot[1] + 0.08 * s, pivot[2] + 0.11 * s],
    [0, pivot[1] + 0.28 * s, pivot[2] + 0.01 * s],
    0.032 * s,
    m.metal,
    "propulsion",
    2.2,
    0.026 * s,
    8,
    { kitTag: "propulsion", explodeOffset: [0, -0.14, -0.42] },
  );

  const cowlRings: Vec3[][] = [
    [
      [-0.19 * s, 0.28 * s, -0.25 * s],
      [0.19 * s, 0.28 * s, -0.25 * s],
      [0.21 * s, 0.28 * s, 0.16 * s],
      [-0.21 * s, 0.28 * s, 0.16 * s],
    ],
    [
      [-0.22 * s, 0.48 * s, -0.29 * s],
      [0.22 * s, 0.48 * s, -0.29 * s],
      [0.23 * s, 0.48 * s, 0.19 * s],
      [-0.23 * s, 0.48 * s, 0.19 * s],
    ],
    [
      [-0.17 * s, 0.67 * s, -0.24 * s],
      [0.17 * s, 0.67 * s, -0.24 * s],
      [0.18 * s, 0.65 * s, 0.15 * s],
      [-0.18 * s, 0.65 * s, 0.15 * s],
    ],
  ];
  a.add(
    `${power}-outboard-cowl`,
    buildLoftedSolid(cowlRings),
    perf ? m.trim : m.hullSecondary,
    "propulsion",
    perf ? 92 : 38,
    {
      kitTag: "propulsion",
      collider: false,
      position: pivot,
      socketId: "Socket_Outboard",
      actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
      explodeOffset: [0, 0.34, -0.56],
    },
  );

  const capGeo = makeChamferBox([0.31 * s, 0.06 * s, 0.37 * s], 0.014 * s);
  capGeo.translate(0, 0.69 * s, -0.04 * s);
  a.add(`${power}-outboard-cap`, capGeo, m.accent, "propulsion", perf ? 7 : 3.5, {
    kitTag: "propulsion",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
    explodeOffset: [0, 0.52, -0.58],
  });

  const legSpan = Math.max(0.28, 0.28 * s + propDrop);
  const legGeo = makeNacaFoil({
    rootChord: 0.24 * s,
    tipChord: 0.18 * s,
    span: legSpan,
    thicknessRatio: 0.26,
    sweepM: 0.06 * s,
    spanSteps: 3,
    chordSamples: 7,
  });
  legGeo.translate(0, 0.28 * s, -0.02 * s);
  a.add(`${power}-outboard-leg`, legGeo, m.anodized, "propulsion", perf ? 20 : 10, {
    kitTag: "rudder",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
    explodeOffset: [0, -0.24, -0.56],
  });

  const cavGeo = makeChamferBox([0.24 * s, plateThickness, 0.32 * s], 0.004);
  cavGeo.translate(0, -propDrop + plateOffset, -0.1 * s);
  a.add(`${power}-cavitation-plate`, cavGeo, m.anodized, "propulsion", 2.0, {
    kitTag: "propulsion",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
    explodeOffset: [0, -0.32, -0.62],
  });

  const gearcase = makeLathe(
    [
      [0, -0.14 * s],
      [0.056 * s, -0.13 * s],
      [0.064 * s, 0.03 * s],
      [0.034 * s, 0.14 * s],
      [0, 0.17 * s],
    ],
    12,
  );
  gearcase.rotateX(Math.PI / 2);
  gearcase.translate(0, -propDrop, -0.08 * s);
  a.add(`${power}-gearcase-torpedo`, gearcase, m.anodized, "propulsion", perf ? 10 : 5.5, {
    kitTag: "propulsion",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
    explodeOffset: [0, -0.38, -0.64],
  });

  const skegGeo = makeNacaFoil({
    rootChord: 0.18 * s,
    tipChord: 0.09 * s,
    span: 0.17 * s,
    thicknessRatio: 0.1,
    sweepM: 0.05 * s,
    spanSteps: 2,
    chordSamples: 6,
  });
  skegGeo.translate(0, -propDrop - 0.04 * s, -0.09 * s);
  a.add(`${power}-skeg-fin`, skegGeo, m.anodized, "propulsion", 1.8, {
    kitTag: "rudder",
    collider: false,
    position: pivot,
    actuation: { kind: "steer-yaw", axis: "y", gain: yawGain },
    explodeOffset: [0, -0.5, -0.64],
  });

  a.add(
    `${power}-propeller`,
    makeKitPropellerGeometry(3, screwRadius, 0.046 * s),
    perf ? m.metal : m.brass,
    "propulsion",
    perf ? 4.5 : 2.5,
    {
      kitTag: "propeller",
      collider: false,
      position: screwCenter,
      actuation: { kind: "prop-spin", axis: "z", gain: 1.0, steerYawGain: yawGain },
      explodeOffset: [0, -0.38, -0.82],
    },
  );

  a.socket({
    id: "Socket_Outboard",
    position: [0, pivot[1] + 0.24, pivot[2] + 0.16],
    normal: [0, 0, -1],
    kind: "motor",
    clearanceM: 0,
  });
  a.thrusterPair(
    "forward-propeller",
    "reverse-propeller",
    screwCenter,
    screwRadius,
    thrust,
    perf ? 1.5 : 1.4,
  );
  a.rudder({
    id: `${power}-outboard-rudder`,
    partId: `${power}-skeg-fin`,
    position: [0, propY - 0.04 * s, pivot[2] - 0.12 * s],
    areaM2: perf ? 0.095 : 0.055,
    aspectRatio: 1.9,
    maxDeflectionRad: maxDeflect,
    propWashShare: 0.9,
    propDiskAreaM2: Math.PI * screwRadius ** 2,
    submersionRadiusM: 0.22 * s,
    steerSign: 1,
  });
}

/**
 * Reusable heavy marine towing H-bitt bollard assembly.
 */
export function addKitHBitt(
  a: VesselAssembly,
  tag: string,
  deckPos: Vec3,
  m: VesselMaterials,
  scale = 1,
): void {
  const [cx, dy, cz] = snapMacroVec3(deckPos);
  const halfX = 0.24 * scale;
  const h = 0.48 * scale;
  const postR = 0.058 * scale;
  a.strut(
    `bitt-post-port-${tag}`,
    [cx + halfX, dy, cz],
    [cx + halfX, dy + h, cz],
    postR,
    m.anodized,
    "hardware",
    14 * scale,
    postR,
    10,
    { kitTag: "cleat" },
  );
  a.strut(
    `bitt-post-stbd-${tag}`,
    [cx - halfX, dy, cz],
    [cx - halfX, dy + h, cz],
    postR,
    m.anodized,
    "hardware",
    14 * scale,
    postR,
    10,
    { kitTag: "cleat" },
  );
  a.strut(
    `bitt-crossbar-${tag}`,
    [cx - halfX * 1.52, dy + h * 0.72, cz],
    [cx + halfX * 1.52, dy + h * 0.72, cz],
    0.044 * scale,
    m.metal,
    "hardware",
    9 * scale,
    0.044 * scale,
    10,
    { kitTag: "cleat" },
  );
}

/**
 * Reusable heavy deck towing winch assembly (port/starboard cheek plates, lathe cable drum, and brake band).
 */
export function addKitTowingWinch(
  a: VesselAssembly,
  idPrefix: string,
  deckPos: Vec3,
  m: VesselMaterials,
  scale = 1,
): void {
  const [cx, dy, cz] = snapMacroVec3(deckPos);
  const cheekX = 0.46 * scale;
  const cheekH = 0.72 * scale;
  for (const side of [-1, 1] as const) {
    a.box(
      `${idPrefix}-cheek-${side > 0 ? "port" : "stbd"}`,
      [cx + side * cheekX, dy + cheekH * 0.5, cz],
      [0.11 * scale, cheekH, 0.66 * scale],
      m.anodized,
      "hardware",
      52 * scale,
      { kitTag: "winch", collider: true },
    );
  }
  const drum = makeLathe(
    [
      [0, -0.38 * scale],
      [0.34 * scale, -0.38 * scale],
      [0.25 * scale, -0.3 * scale],
      [0.25 * scale, 0.3 * scale],
      [0.34 * scale, 0.38 * scale],
      [0, 0.38 * scale],
    ],
    16,
  );
  drum.rotateZ(Math.PI / 2);
  a.add(`${idPrefix}-drum`, drum, m.metal, "hardware", 165 * scale, {
    kitTag: "winch",
    collider: true,
    position: [cx, dy + cheekH * 0.54, cz],
  });
}

/**
 * Reusable circular hull portlight assembly (flanged metal bezel ring + inset tinted glazing).
 */
export function addKitPortlight(
  a: VesselAssembly,
  idPrefix: string,
  pos: Vec3,
  side: -1 | 1,
  m: VesselMaterials,
  radiusM = 0.16,
): void {
  const [px, py, pz] = snapMacroVec3(pos);
  const ring = makeRing(radiusM, radiusM * 0.72, 0.042, 14);
  ring.rotateY(Math.PI / 2);
  a.add(`${idPrefix}-frame`, ring, m.metal, "hardware", 1.3, {
    kitTag: "cleat",
    collider: false,
    position: [px, py, pz],
    explodeOffset: [side * 0.65, 0.05, 0],
  });
  a.box(
    `${idPrefix}-glass`,
    [px - side * 0.01, py, pz],
    [0.015, radiusM * 1.32, radiusM * 1.32],
    m.glass,
    "glazing",
    0.5,
    {
      kitTag: "glazing",
      collider: false,
      explodeOffset: [side * 0.72, 0.05, 0],
    },
  );
}
