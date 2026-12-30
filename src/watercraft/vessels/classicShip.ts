import { deckPlan, type HullDimensions } from "./hullLoft.ts";
import {
  buildCamberedSailGeometry,
  makeChamferBox,
  makeLathe,
  type Vec3,
} from "../../cad/index.ts";
import { VesselAssembly } from "./assembly.ts";
import { addModularHull, buildHullLoft, stationOutline, type HullStation } from "./hullLoft.ts";
import { deckWithHoles, rectangle, wallXY, wallYZ } from "./interiors.ts";
import { addKitHydroRudder, makeKitPropellerGeometry } from "./kitParts.ts";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.ts";
import type { VesselRig, VesselSpec } from "./types.ts";

export function buildClassicShip(_loadout?: unknown, dims: HullDimensions = {}): VesselRig {
  const spec: VesselSpec = {
    id: "classic",
    family: "classic",
    label: "Classic ship",
    description: "A timber three-mast square rigger with twelve open gun ports, stepped masts, fighting tops, billowed square sails, and stern gallery.",
    dimensions: { length: 17 * (dims.lengthScale ?? 1), width: 4.8 * (dims.beamScale ?? 1), height: 13.4 },
    designMassKg: 41320,
    boardable: false,
    palette: {
      ...DEFAULT_PALETTE,
      hull: "#6b4228",
      hullSecondary: "#52311d",
      lower: "#252f30",
      bootstripe: "#c2923d",
      deck: "#ab8252",
      teak: "#9c7346",
      wood: "#683e24",
      sail: "#e5d9b6",
      accent: "#c2923d",
      brass: "#d4a44a",
      trim: "#1d2426",
    },
  };
  const m = vesselMaterials(spec);
  const a = new VesselAssembly(spec);
  const stockStations: HullStation[] = [
    { z: -8, width: 1.38, chineWidth: 1.18, bottomY: -1.1, chineY: -0.72, sheerY: 1.48, deck: false },
    { z: -5.8, width: 2.2, chineWidth: 1.72, bottomY: -1.78, chineY: -1.05, sheerY: 1.24, deck: false },
    { z: -1.5, width: 2.42, chineWidth: 1.78, bottomY: -2.08, chineY: -1.22, sheerY: 1.06, deck: false },
    { z: 2.8, width: 1.98, chineWidth: 1.3, bottomY: -1.62, chineY: -0.85, sheerY: 1.24, deck: false },
    { z: 5.7, width: 0.92, chineWidth: 0.48, bottomY: -0.52, chineY: 0.08, sheerY: 1.54, deck: false },
    { z: 8, width: 0.04, chineWidth: 0.03, bottomY: 0.72, chineY: 1.02, sheerY: 1.82, deck: false },
  ];

  const plan = deckPlan(a, stockStations, dims);
  const { stations } = plan;
  const loft = buildHullLoft({ id: "classic", stations, thickness: 0.12, subdivisions: 3 });
  addModularHull(a, loft, m, 12800, { rubRailRadius: 0.06, rubRailMaterial: m.wood });

  a.box("lower-hold-iron-ballast", plan.submerged([0, -1.84, -3.05]), [1.5 * plan.beam, 0.24, 7.6 * plan.length], m.trim, "hull", 10400, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.88, 0],
  });
  a.box("aft-hold-trim-ballast", plan.submerged([0, -1.52, -6.35]), [1.3 * plan.beam, 0.26, 2.3 * plan.length], m.trim, "hull", 7600, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.82, -0.32],
  });

  deckWithHoles("main-timber-deck", stationOutline(loft.stations, 0.03), [], 0.12, 1.12, m.teak, a, 1650);

  deckWithHoles(
    "forecastle-deck",
    plan.footprint([
      [-1.72, 2.75],
      [1.72, 2.75],
      [0.92, 5.65],
      [0.12, 7.65],
      [-0.12, 7.65],
      [-0.92, 5.65],
    ]),
    [],
    0.11,
    1.76,
    m.teak,
    a,
    420,
    "upper",
    [0, 0.52, 0.25],
  );
  a.box("forecastle-breast-bulkhead", plan.point([0, 1.44, 2.75]), [3.55 * plan.beam, 0.64, 0.14], m.wood, "interior", 120, { collider: false });
  a.box("forecastle-rail-cap", plan.point([0, 2.34, 2.75]), [3.5 * plan.beam, 0.07, 0.11], m.wood, "hardware", 16, { collider: false });
  for (let i = 0; i < 7; i += 1) {
    const rx = -1.56 + i * 0.52;
    a.strut(`forecastle-baluster-${i}`, plan.point([rx, 1.81, 2.75]), plan.point([rx, 2.32, 2.75]), 0.03, m.wood, "hardware", 2.2, 0.025, 8);
  }
  a.strut("bow-cutwater-knee", plan.point([0, 0.65, 7.85]), plan.point([0, 1.98, 9.15]), 0.15, m.accent, "hardware", 65, 0.075, 8);
  for (const side of [-1, 1] as const) {
    a.strut(
      `anchor-cathead-${side > 0 ? "port" : "stbd"}`,
      plan.point([side * 0.92, 1.78, 5.3]),
      plan.point([side * 1.72, 1.96, 5.85]),
      0.085,
      m.wood,
      "hardware",
      24,
      0.072,
      8,
    );
  }

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    for (const [level, yShift, mat] of [
      [0, -0.28, m.accent],
      [1, -0.68, m.hullSecondary],
      [2, -1.04, m.accent],
    ] as const) {
      const walePts: Vec3[] = loft.stations
        .filter((_, idx) => idx % 2 === 0 || idx === loft.stations.length - 1)
        .map((st) => [
          side * loft.surface.safeInteriorHalfW(st.z, st.sheerY + yShift, -0.028),
          st.sheerY + yShift,
          st.z,
        ]);
      a.tube(`rubbing-wale-${tag}-${level}`, walePts, 0.052, mat, "hull", 120, {
        tubularSegments: 22,
        radialSegments: 6,
        explodeOffset: [side * 0.62, 0.04, 0],
      });
    }
  }

  const portZ = [-4.4, -3.15, -1.9, -0.65, 0.6, 1.85];
  const cannonBarrelTemplate = makeLathe(
    [
      [0, 0],
      [0.105, 0.03],
      [0.095, 0.15],
      [0.088, 0.55],
      [0.072, 0.98],
      [0.086, 1.04],
      [0.052, 1.06],
      [0.052, 0.95],
      [0, 0.95],
    ],
    10,
  );
  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "port" : "stbd";
    const holes = portZ.map((z) => rectangle(0.48, 0.54, [0, z + 1.25]));
    wallYZ(`gun-bulwark-${side}`, 0.98, 7.65 * plan.length, 0.12, plan.point([side * 2.08, 1.61, -1.25]), (holes).map(plan.side), m.wood, a, 420, [side * 0.45, 0.25, 0]);
    a.box(`bulwark-rail-cap-${tag}`, plan.point([side * 2.08, 2.13, -1.25]), [0.18, 0.07, 7.7 * plan.length], m.hullSecondary, "hardware", 34, {
      collider: false,
      explodeOffset: [side * 0.48, 0.34, 0],
    });
    portZ.forEach((z, index) => {
      const x = side * 2.08;
      a.box(`gun-carriage-${tag}-${index}`, plan.point([side * 1.62, 1.28, z]), [0.56 * plan.beam, 0.31, 0.42 * plan.length], m.wood, "hardware", 42, {
        collider: false,
        explodeOffset: [side * 0.36, 0.34, 0],
      });
      const barrel = cannonBarrelTemplate.clone();
      barrel.rotateZ(side * -Math.PI / 2);
      a.add(`gun-barrel-${side}-${index}`, barrel, m.trim, "hardware", 85, {
        collider: false,
        position: plan.point([side * 1.39, 1.47, z]),
        explodeOffset: [side * 0.52, 0.38, 0],
      });
      const lid = makeChamferBox([0.075, 0.48, 0.54], 0.012, {
        translate: [0, 0.24, 0],
        rotate: [0, 0, side * -0.88],
      });
      a.add(`gun-port-lid-${side}-${index}`, lid, m.hullSecondary, "interior", 12, {
        collider: false,
        position: plan.point([x, 1.74, z]),
        explodeOffset: [side * 0.68, 0.44, 0],
      });
    });
  }
  cannonBarrelTemplate.dispose();

  wallXY(
    "stern-cabin-front-apertures",
    3.52 * plan.beam,
    2.1,
    0.12,
    plan.point([0, 2.17, -4.95]),
    ([rectangle(0.76, 1.78, [0, -0.15]), rectangle(0.58, 0.54, [-1.14, 0.32]), rectangle(0.58, 0.54, [1.14, 0.32])]).map(plan.front),
    m.wood,
    a,
    140,
  );
  for (const side of [-1, 1] as const) {
    for (let step = 0; step < 5; step += 1) {
      a.box(
        `quarterdeck-step-${side > 0 ? "port" : "stbd"}-${step}`,
        plan.point([side * 1.42, 1.38 + step * 0.34, -4.42 - step * 0.12]),
        [0.48 * plan.beam, 0.06, 0.24 * plan.length],
        m.teak,
        "interior",
        6,
        { collider: false },
      );
    }
    wallYZ(`stern-cabin-side-${side}`, 2.1, 2.75 * plan.length, 0.12, plan.point([side * 1.72, 2.17, -6.32]), ([rectangle(0.6, 0.95, [0, 0.15])]).map(plan.side), m.wood, a, 110);
    a.box(`stern-side-glass-${side}`, plan.point([side * 1.72, 2.32, -6.32]), [0.025, 0.58, 0.92 * plan.length], m.glass, "glazing", 4, { collider: false });
    a.box(`quarter-gallery-pod-${side}`, plan.point([side * 1.84, 2.36, -6.88]), [0.22 * plan.beam, 0.92, 0.96 * plan.length], m.hullSecondary, "interior", 26, { collider: false });
    a.box(`quarter-gallery-trim-${side}`, plan.point([side * 1.88, 2.84, -6.88]), [0.26 * plan.beam, 0.08, 1.04 * plan.length], m.brass, "hardware", 8, { collider: false });
    a.box(`poop-side-bulwark-${side}`, plan.point([side * 1.72, 3.6, -6.32]), [0.11, 0.72, 2.8 * plan.length], m.wood, "interior", 32, { collider: false });
    a.box(`poop-side-cap-${side}`, plan.point([side * 1.72, 3.98, -6.32]), [0.16, 0.07, 2.86 * plan.length], m.accent, "hardware", 10, { collider: false });
  }
  wallXY("stern-gallery-bulkhead", 3.36 * plan.beam, 2.14, 0.12, plan.point([0, 2.2, -7.68]), ([rectangle(2.42, 0.86, [0, 0.26])]).map(plan.front), m.wood, a, 120);
  a.box("stern-gallery-glass", plan.point([0, 2.46, -7.68]), [2.38 * plan.beam, 0.82, 0.028], m.glass, "glazing", 9, { collider: false });
  for (const mx of [-0.92, -0.32, 0.32, 0.92]) {
    a.box(`stern-gallery-mullion-${mx}`, plan.point([mx, 2.46, -7.73]), [0.055, 0.88, 0.065], m.brass, "hardware", 2.5, { collider: false });
  }
  a.box("stern-lower-cornice", plan.point([0, 1.98, -7.76]), [3.54 * plan.beam, 0.11, 0.18], m.brass, "hardware", 16, { collider: false });
  a.box("stern-upper-cornice", plan.point([0, 3.24, -7.78]), [3.62 * plan.beam, 0.12, 0.24 * plan.length], m.brass, "hardware", 18, { collider: false });
  a.box("stern-taffrail-board", plan.point([0, 3.68, -7.7]), [3.46 * plan.beam, 0.78, 0.12], m.hullSecondary, "interior", 42, { collider: false });
  a.box("stern-taffrail-crown", plan.point([0, 4.12, -7.72]), [3.58 * plan.beam, 0.11, 0.18], m.brass, "hardware", 16, { collider: false });

  deckWithHoles("stern-cabin-roof", plan.footprint(rectangle(3.64, 2.9, [0, -6.32])), [], 0.12, 3.26, m.teak, a, 150, "upper", [0, 0.6, -0.2]);
  a.box("stern-cabin-table", plan.point([0, 1.65, -6.2]), [1.1 * plan.beam, 0.12, 1.45 * plan.length], m.wood, "furniture", 55, { collider: true });

  const lanternBasePos: Vec3 = [0, 4.18, -7.92];
  a.strut("stern-lantern-bracket", plan.point([0, 3.82, -7.68]), plan.point([0, 4.18, -7.92]), 0.042, m.trim, "hardware", 8, 0.036, 8);
  const lanternBase = makeLathe(
    [
      [0, -0.06],
      [0.09, -0.04],
      [0.18, 0.06],
      [0.18, 0.11],
      [0, 0.11],
    ],
    8,
  );
  a.add("stern-lantern-base", lanternBase, m.brass, "hardware", 5, {
    collider: false,
    position: plan.point(lanternBasePos),
    explodeOffset: [0, 0.72, -0.55],
  });
  const lanternGlass = makeLathe(
    [
      [0, 0.11],
      [0.14, 0.12],
      [0.17, 0.44],
      [0, 0.45],
    ],
    8,
  );
  a.add("stern-lantern-glass", lanternGlass, m.lampMast, "glazing", 3, {
    collider: false,
    position: plan.point(lanternBasePos),
    explodeOffset: [0, 0.75, -0.55],
  });
  for (let r = 0; r < 4; r += 1) {
    const ang = (r * Math.PI) / 2 + Math.PI / 4;
    a.strut(
      `stern-lantern-rib-${r}`,
      plan.point([Math.cos(ang) * 0.16, 4.28, -7.92 + Math.sin(ang) * 0.16]),
      plan.point([Math.cos(ang) * 0.19, 4.64, -7.92 + Math.sin(ang) * 0.19]),
      0.015,
      m.trim,
      "hardware",
      0.8,
      0.015,
      6,
    );
  }
  const lanternRoof = makeLathe(
    [
      [0, 0.45],
      [0.23, 0.45],
      [0.16, 0.58],
      [0.06, 0.66],
      [0.025, 0.78],
      [0, 0.82],
    ],
    8,
  );
  a.add("stern-lantern-roof", lanternRoof, m.trim, "hardware", 5, {
    collider: false,
    position: plan.point(lanternBasePos),
    explodeOffset: [0, 0.82, -0.55],
  });

  a.helmWheel("quarterdeck-ship-wheel", plan.point([0, 4.02, -5.25]), m.wood, 0.44, 0.08, 8, true);
  a.box("quarterdeck-binnacle", plan.point([0, 3.68, -4.82]), [0.34 * plan.beam, 0.78, 0.34 * plan.length], m.brass, "hardware", 24, { collider: false });

  for (let i = 0; i < 7; i += 1) {
    const rx = -1.56 + i * 0.52;
    a.strut(`poop-baluster-${i}`, plan.point([rx, 3.28, -4.88]), plan.point([rx, 3.98, -4.88]), 0.032, m.wood, "hardware", 2.5, 0.026, 8);
  }
  a.box("poop-rail-cap", plan.point([0, 4.0, -4.88]), [3.48 * plan.beam, 0.065, 0.11], m.wood, "hardware", 16, { collider: false });

  const masts: { name: string; z: number; top: number; levels: number; baseHalfW: number }[] = [
    { name: "mizzen", z: -3.55, top: 10.6, levels: 2, baseHalfW: 2.15 },
    { name: "main", z: 0.1, top: 13.4, levels: 3, baseHalfW: 2.85 },
    { name: "fore", z: 3.65, top: 11.9, levels: 3, baseHalfW: 2.48 },
  ];
  masts.forEach(({ z, top, levels, baseHalfW }, mastIndex) => {
    const topPlatformY = 5.3 + (mastIndex === 1 ? 0.65 : mastIndex === 2 ? 0.25 : 0);
    const crosstreeY = topPlatformY + (mastIndex === 1 ? 3.9 : 3.25);
    a.strut(`mast-lower-${mastIndex}`, plan.point([0, 1.12, z]), plan.point([0, topPlatformY + 0.85, z]), 0.21, m.wood, "rigging", 360, 0.14, 12);
    a.strut(`mast-upper-${mastIndex}`, plan.point([0, topPlatformY + 0.2, z + 0.12]), plan.point([0, top, z + 0.12]), 0.125, m.wood, "rigging", 140, 0.055, 10);
    a.box(`mast-cap-${mastIndex}`, plan.point([0, topPlatformY + 0.82, z + 0.06]), [0.34 * plan.beam, 0.18, 0.44 * plan.length], m.trim, "rigging", 18, { collider: false });
    a.box(`fighting-top-${mastIndex}`, plan.point([0, topPlatformY, z + 0.06]), [1.52 * plan.beam, 0.11, 1.08 * plan.length], m.wood, "rigging", 55, {
      collider: false,
      explodeOffset: [0, 0.72, 0],
    });
    a.box(`fighting-top-rail-${mastIndex}`, plan.point([0, topPlatformY + 0.22, z - 0.44]), [1.5 * plan.beam, 0.08, 0.08], m.trim, "rigging", 8, { collider: false });
    if (levels >= 3) {
      a.box(`crosstrees-${mastIndex}`, plan.point([0, crosstreeY, z + 0.12]), [1.05 * plan.beam, 0.07, 0.56 * plan.length], m.wood, "rigging", 18, { collider: false });
    }

    const levelHeights = [
      { baseY: 2.25, height: mastIndex === 1 ? 3.25 : 2.95, camber: 0.68 },
      { baseY: topPlatformY + 0.42, height: mastIndex === 1 ? 2.95 : 2.55, camber: 0.56 },
      { baseY: crosstreeY + 0.22, height: mastIndex === 1 ? 2.2 : 1.95, camber: 0.42 },
    ];
    for (let level = 0; level < levels; level += 1) {
      const cfg = levelHeights[level]!;
      const halfWidth = baseHalfW * (level === 0 ? 1 : level === 1 ? 0.78 : 0.56);
      const yardY = cfg.baseY + cfg.height;
      const yardZ = z + (level === 0 ? 0.2 : 0.24);
      a.strut(
        `yard-${mastIndex}-${level}`,
        plan.point([-halfWidth - 0.34, yardY, yardZ]),
        plan.point([halfWidth + 0.34, yardY, yardZ]),
        0.086 - level * 0.015,
        m.wood,
        "rigging",
        75 - level * 18,
        0.048 - level * 0.008,
        10,
      );
      const squareSail = buildCamberedSailGeometry({
        tack: plan.point([-halfWidth * 0.88, cfg.baseY, yardZ - 0.08]),
        clew: plan.point([halfWidth * 0.88, cfg.baseY, yardZ - 0.08]),
        head: plan.point([-halfWidth, yardY - 0.06, yardZ]),
        peak: plan.point([halfWidth, yardY - 0.06, yardZ]),
        camberM: cfg.camber,
        billowDir: [0, 0.08, 1],
        roachM: 0.16,
        cols: 9,
        rows: 7,
        thicknessM: 0.012,
      });
      a.add(`square-sail-${mastIndex}-${level}`, squareSail, m.sail, "sail", 38 - level * 8, {
        collider: false,
        explodeOffset: [0, 0.65 + level * 0.22, 0.35],
      });
    }

    const gunwaleHalfX = Math.max(1.45, (loft.surface.beamHalfAt(z * plan.length) - 0.12) / plan.beam);
    for (const side of [-1, 1] as const) {
      const shroudZs = [z + 0.36, z - 0.06, z - 0.48];
      shroudZs.forEach((sz, sIdx) => {
        a.strut(
          `shroud-${mastIndex}-${side}-${sIdx}`,
          plan.point([side * gunwaleHalfX, 1.38, sz]),
          plan.point([side * 0.22, topPlatformY, z + (sIdx - 1) * 0.08]),
          0.016,
          m.trim,
          "rigging",
          4,
          0.014,
          6,
        );
      });
      a.strut(
        `backstay-${mastIndex}-${side}`,
        plan.point([side * gunwaleHalfX, 1.38, z - 0.86]),
        plan.point([0, top - 0.55, z + 0.12]),
        0.014,
        m.trim,
        "rigging",
        4,
        0.014,
        6,
      );
      for (let r = 1; r <= 4; r += 1) {
        const f = r / 5;
        const rx = side * (gunwaleHalfX * (1 - f) + 0.22 * f);
        const ry = 1.38 * (1 - f) + topPlatformY * f;
        const zFwd = (z + 0.36) * (1 - f) + (z - 0.08) * f;
        const zAft = (z - 0.48) * (1 - f) + (z + 0.08) * f;
        a.strut(`ratline-${mastIndex}-${side}-${r}`, plan.point([rx, ry, zFwd]), plan.point([rx, ry, zAft]), 0.009, m.trim, "rigging", 0.6, 0.009, 5);
      }
    }
  });

  a.strut("mizzen-spanker-boom", plan.point([0, 3.62, -3.65]), plan.point([0, 3.88, -7.85]), 0.062, m.wood, "rigging", 44, 0.042, 8);
  a.strut("mizzen-spanker-gaff", plan.point([0, 6.25, -3.65]), plan.point([0, 7.65, -6.95]), 0.052, m.wood, "rigging", 32, 0.036, 8);
  const spankerSail = buildCamberedSailGeometry({
    tack: plan.point([0, 3.72, -3.72]),
    clew: plan.point([0.16, 3.94, -7.62]),
    head: plan.point([0, 6.18, -3.72]),
    peak: plan.point([0.12, 7.52, -6.82]),
    camberM: 0.42,
    billowDir: [1, 0.04, 0],
    roachM: 0.12,
    cols: 7,
    rows: 7,
    thicknessM: 0.012,
  });
  a.add("mizzen-spanker-sail", spankerSail, m.sail, "sail", 24, {
    collider: false,
    explodeOffset: [0.35, 0.6, -0.45],
  });

  a.strut("bowsprit", plan.point([0, 1.82, 5.75]), plan.point([0, 3.35, 11.15]), 0.155, m.wood, "rigging", 330, 0.068, 10);
  a.strut("bobstay", plan.point([0, 0.68, 7.82]), plan.point([0, 2.86, 9.65]), 0.022, m.trim, "rigging", 9, 0.02, 6);
  a.strut("forestay-outer", plan.point([0, 3.28, 11.0]), plan.point([0, 11.4, 3.75]), 0.018, m.trim, "rigging", 11, 0.018, 6);
  a.strut("forestay-inner", plan.point([0, 2.66, 9.05]), plan.point([0, 9.3, 3.75]), 0.017, m.trim, "rigging", 9, 0.017, 6);
  a.strut("main-topmast-stay", plan.point([0, 5.8, 3.65]), plan.point([0, 12.8, 0.22]), 0.016, m.trim, "rigging", 10, 0.016, 6);
  a.strut("mizzen-stay", plan.point([0, 5.6, 0.1]), plan.point([0, 10.2, -3.45]), 0.015, m.trim, "rigging", 8, 0.015, 6);

  const foreJib = buildCamberedSailGeometry({
    tack: plan.point([0, 3.22, 10.75]),
    clew: plan.point([0.38, 2.48, 5.75]),
    head: plan.point([0, 10.95, 3.85]),
    camberM: 0.44,
    billowDir: [1, 0.04, 0.15],
    roachM: 0.09,
    cols: 7,
    rows: 8,
    thicknessM: 0.01,
  });
  a.add("fore-jib-sail", foreJib, m.sail, "sail", 24, {
    collider: false,
    explodeOffset: [0.42, 0.55, 0.45],
  });
  const foreStaysail = buildCamberedSailGeometry({
    tack: plan.point([0, 2.62, 8.85]),
    clew: plan.point([0.28, 2.26, 4.65]),
    head: plan.point([0, 8.95, 3.85]),
    camberM: 0.34,
    billowDir: [1, 0.04, 0.14],
    roachM: 0.08,
    cols: 6,
    rows: 7,
    thicknessM: 0.01,
  });
  a.add("fore-staysail", foreStaysail, m.sail, "sail", 18, {
    collider: false,
    explodeOffset: [0.35, 0.5, 0.32],
  });

  const capstan = makeLathe(
    [
      [0, 0],
      [0.36, 0],
      [0.34, 0.12],
      [0.21, 0.22],
      [0.19, 0.68],
      [0.35, 0.78],
      [0.35, 0.9],
      [0, 0.92],
    ],
    12,
  );
  a.add("capstan", capstan, m.wood, "hardware", 155, {
    collider: true,
    position: plan.point([0, 1.82, 4.55]),
  });

  addKitHydroRudder(a, "stern-timber-rudder", plan.point([0, 0.62, -8.08]), m, {
    rootChord: 0.78,
    tipChord: 0.92,
    span: 2.15,
    thicknessRatio: 0.16,
    sweepM: 0.08,
    material: m.wood,
    massKg: 160,
    maxDeflectionRad: 0.36,
    propWashShare: 0.65,
    propDiskAreaM2: Math.PI * 0.34 ** 2,
    explodeOffset: [0, -0.35, -0.7],
  });
  a.add("auxiliary-bronze-screw", makeKitPropellerGeometry(4, 0.34, 0.095), m.brass, "propulsion", 36, {
    kitTag: "propeller",
    collider: false,
    position: plan.stern([0, -1.08, -7.52]),
    actuation: { kind: "prop-spin", axis: "z", gain: 1.0 },
    explodeOffset: [0, -0.45, -0.55],
  });

  a.thrusterPair("towing-aux-forward", "towing-aux-reverse", plan.stern([0, -0.82, -7.7]), 14000, 1.4);
  a.anchors = { rider: plan.point([0, 1.1, -5.5]), camera: plan.point([0, 3.2, 0]) };
  a.features.push("twelve-gun-ports", "three-masts", "six-square-sails", "stern-cabin", "bowsprit", "hold-ballast");
  return a.finish();
}
