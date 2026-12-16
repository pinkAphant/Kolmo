import {
  buildCamberedSailGeometry,
  makeChamferBox,
  makeLathe,
  type Vec3,
} from "../cad/index.js";
import { VesselAssembly } from "./assembly.js";
import { addModularHull, buildHullLoft, stationOutline, type HullStation } from "./hullLoft.js";
import { deckWithHoles, rectangle, wallXY, wallYZ } from "./interiors.js";
import { addKitHydroRudder, makeKitPropellerGeometry } from "./kitParts.js";
import { DEFAULT_PALETTE, vesselMaterials } from "./materials.js";
import type { VesselRig, VesselSpec } from "./types.js";

export function buildClassicShip(): VesselRig {
  const spec: VesselSpec = {
    id: "classic",
    family: "classic",
    label: "Classic ship",
    description: "A timber three-mast square rigger with twelve open gun ports, stepped masts, fighting tops, billowed square sails, and stern gallery.",
    dimensions: { length: 17, width: 4.8, height: 13.4 },
    designMassKg: 68000,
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
  const stations: HullStation[] = [
    { z: -8, width: 1.38, chineWidth: 1.18, bottomY: -1.1, chineY: -0.72, sheerY: 1.48, deck: false },
    { z: -5.8, width: 2.2, chineWidth: 1.72, bottomY: -1.78, chineY: -1.05, sheerY: 1.24, deck: false },
    { z: -1.5, width: 2.42, chineWidth: 1.78, bottomY: -2.08, chineY: -1.22, sheerY: 1.06, deck: false },
    { z: 2.8, width: 1.98, chineWidth: 1.3, bottomY: -1.62, chineY: -0.85, sheerY: 1.24, deck: false },
    { z: 5.7, width: 0.92, chineWidth: 0.48, bottomY: -0.52, chineY: 0.08, sheerY: 1.54, deck: false },
    { z: 8, width: 0.04, chineWidth: 0.03, bottomY: 0.72, chineY: 1.02, sheerY: 1.82, deck: false },
  ];

  const loft = buildHullLoft({ id: "classic", stations, thickness: 0.12, subdivisions: 3 });
  addModularHull(a, loft, m, 12800, { rubRailRadius: 0.06, rubRailMaterial: m.wood });

  // Lower-hold cast-iron pig ballast seated deep on the oak keelson for strong GM roll stability, proud freeboard & dead-level trim
  a.box("lower-hold-iron-ballast", [0, -1.84, -3.05], [1.5, 0.24, 7.6], m.trim, "hull", 10400, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.88, 0],
  });
  a.box("aft-hold-trim-ballast", [0, -1.52, -6.35], [1.3, 0.26, 2.3], m.trim, "hull", 7600, {
    kitTag: "ballast",
    collider: false,
    explodeOffset: [0, -0.82, -0.32],
  });

  deckWithHoles("main-timber-deck", stationOutline(loft.stations, 0.03), [], 0.12, 1.12, m.teak, a, 1650);

  // Raised timber forecastle deck, catheads, forward rail, and carved gilded bow stemknee
  deckWithHoles(
    "forecastle-deck",
    [
      [-1.72, 2.75],
      [1.72, 2.75],
      [0.92, 5.65],
      [0.12, 7.65],
      [-0.12, 7.65],
      [-0.92, 5.65],
    ],
    [],
    0.11,
    1.76,
    m.teak,
    a,
    420,
    "upper",
    [0, 0.52, 0.25],
  );
  a.box("forecastle-breast-bulkhead", [0, 1.44, 2.75], [3.55, 0.64, 0.14], m.wood, "interior", 120, { collider: false });
  a.box("forecastle-rail-cap", [0, 2.34, 2.75], [3.5, 0.07, 0.11], m.wood, "hardware", 16, { collider: false });
  for (let i = 0; i < 7; i += 1) {
    const rx = -1.56 + i * 0.52;
    a.strut(`forecastle-baluster-${i}`, [rx, 1.81, 2.75], [rx, 2.32, 2.75], 0.03, m.wood, "hardware", 2.2, 0.025, 8);
  }
  // Carved bow kneehead & port/starboard anchor catheads
  a.strut("bow-cutwater-knee", [0, 0.65, 7.85], [0, 1.98, 9.15], 0.15, m.accent, "hardware", 65, 0.075, 8);
  for (const side of [-1, 1] as const) {
    a.strut(
      `anchor-cathead-${side < 0 ? "port" : "stbd"}`,
      [side * 0.92, 1.78, 5.3],
      [side * 1.72, 1.96, 5.85],
      0.085,
      m.wood,
      "hardware",
      24,
      0.072,
      8,
    );
  }

  // Continuous swept exterior rubbing wales along port & starboard topsides
  for (const side of [-1, 1] as const) {
    const tag = side < 0 ? "port" : "stbd";
    for (const [level, yShift, mat] of [
      [0, -0.28, m.accent],
      [1, -0.68, m.hullSecondary],
      [2, -1.04, m.accent],
    ] as const) {
      const walePts: Vec3[] = loft.stations
        .filter((_, idx) => idx % 2 === 0 || idx === loft.stations.length - 1)
        .map((st) => [
          side * (loft.surface.safeInteriorHalfW(st.z, st.sheerY + yShift, -0.028)),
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

  // Twelve open gun ports with stepped naval cannon carriages, lathe-turned barrels, and hinged port lids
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
    const tag = side < 0 ? "port" : "stbd";
    const holes = portZ.map((z) => rectangle(0.48, 0.54, [0, z + 1.25]));
    wallYZ(`gun-bulwark-${side}`, 0.98, 7.65, 0.12, [side * 2.08, 1.61, -1.25], holes, m.wood, a, 420, [side * 0.45, 0.25, 0]);
    // Bulwark hammock rail cap
    a.box(`bulwark-rail-cap-${tag}`, [side * 2.08, 2.13, -1.25], [0.18, 0.07, 7.7], m.hullSecondary, "hardware", 34, {
      collider: false,
      explodeOffset: [side * 0.48, 0.34, 0],
    });
    portZ.forEach((z, index) => {
      const x = side * 2.08;
      a.box(`gun-carriage-${tag}-${index}`, [side * 1.62, 1.28, z], [0.56, 0.31, 0.42], m.wood, "hardware", 42, {
        collider: false,
        explodeOffset: [side * 0.36, 0.34, 0],
      });
      const barrel = cannonBarrelTemplate.clone();
      barrel.rotateZ(side * -Math.PI / 2);
      a.add(`gun-barrel-${side}-${index}`, barrel, m.trim, "hardware", 85, {
        collider: false,
        position: [side * 1.39, 1.47, z],
        explodeOffset: [side * 0.52, 0.38, 0],
      });
      const lid = makeChamferBox([0.075, 0.48, 0.54], 0.012, {
        translate: [0, 0.24, 0],
        rotate: [0, 0, side * -0.88],
      });
      a.add(`gun-port-lid-${side}-${index}`, lid, m.hullSecondary, "interior", 12, {
        collider: false,
        position: [x, 1.74, z],
        explodeOffset: [side * 0.68, 0.44, 0],
      });
    });
  }
  cannonBarrelTemplate.dispose();

  // Quarterdeck & stern castle with ornate raked gallery, quarter badges, gilded cornices, and caged brass stern lantern
  wallXY(
    "stern-cabin-front-apertures",
    3.52,
    2.1,
    0.12,
    [0, 2.17, -4.95],
    [rectangle(0.76, 1.78, [0, -0.15]), rectangle(0.58, 0.54, [-1.14, 0.32]), rectangle(0.58, 0.54, [1.14, 0.32])],
    m.wood,
    a,
    140,
  );
  // Companionway stairs from main deck to quarterdeck
  for (const side of [-1, 1] as const) {
    for (let step = 0; step < 5; step += 1) {
      a.box(
        `quarterdeck-step-${side < 0 ? "port" : "stbd"}-${step}`,
        [side * 1.42, 1.38 + step * 0.34, -4.42 - step * 0.12],
        [0.48, 0.06, 0.24],
        m.teak,
        "interior",
        6,
        { collider: false },
      );
    }
    wallYZ(`stern-cabin-side-${side}`, 2.1, 2.75, 0.12, [side * 1.72, 2.17, -6.32], [rectangle(0.6, 0.95, [0, 0.15])], m.wood, a, 110);
    a.box(`stern-side-glass-${side}`, [side * 1.72, 2.32, -6.32], [0.025, 0.58, 0.92], m.glass, "glazing", 4, { collider: false });
    // Overhanging gilded quarter-gallery badge
    a.box(`quarter-gallery-pod-${side}`, [side * 1.84, 2.36, -6.88], [0.22, 0.92, 0.96], m.hullSecondary, "interior", 26, { collider: false });
    a.box(`quarter-gallery-trim-${side}`, [side * 1.88, 2.84, -6.88], [0.26, 0.08, 1.04], m.brass, "hardware", 8, { collider: false });
    // Poop deck side bulwark rails
    a.box(`poop-side-bulwark-${side}`, [side * 1.72, 3.6, -6.32], [0.11, 0.72, 2.8], m.wood, "interior", 32, { collider: false });
    a.box(`poop-side-cap-${side}`, [side * 1.72, 3.98, -6.32], [0.16, 0.07, 2.86], m.accent, "hardware", 10, { collider: false });
  }
  wallXY("stern-gallery-bulkhead", 3.36, 2.14, 0.12, [0, 2.2, -7.68], [rectangle(2.42, 0.86, [0, 0.26])], m.wood, a, 120);
  a.box("stern-gallery-glass", [0, 2.46, -7.68], [2.38, 0.82, 0.028], m.glass, "glazing", 9, { collider: false });
  for (const mx of [-0.92, -0.32, 0.32, 0.92]) {
    a.box(`stern-gallery-mullion-${mx}`, [mx, 2.46, -7.73], [0.055, 0.88, 0.065], m.brass, "hardware", 2.5, { collider: false });
  }
  // Ornate gilded stern cornice ledges & arched taffrail crown
  a.box("stern-lower-cornice", [0, 1.98, -7.76], [3.54, 0.11, 0.18], m.brass, "hardware", 16, { collider: false });
  a.box("stern-upper-cornice", [0, 3.24, -7.78], [3.62, 0.12, 0.24], m.brass, "hardware", 18, { collider: false });
  a.box("stern-taffrail-board", [0, 3.68, -7.7], [3.46, 0.78, 0.12], m.hullSecondary, "interior", 42, { collider: false });
  a.box("stern-taffrail-crown", [0, 4.12, -7.72], [3.58, 0.11, 0.18], m.brass, "hardware", 16, { collider: false });

  deckWithHoles("stern-cabin-roof", rectangle(3.64, 2.9, [0, -6.32]), [], 0.12, 3.26, m.teak, a, 150, "upper", [0, 0.6, -0.2]);
  a.box("stern-cabin-table", [0, 1.65, -6.2], [1.1, 0.12, 1.45], m.wood, "furniture", 55, { collider: true });

  // Properly framed octagonal brass stern lantern (dark iron/brass base, 4 cage ribs, domed roof cap, and warm glass core)
  const lanternBasePos: Vec3 = [0, 4.18, -7.92];
  a.strut("stern-lantern-bracket", [0, 3.82, -7.68], [0, 4.18, -7.92], 0.042, m.trim, "hardware", 8, 0.036, 8);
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
    position: lanternBasePos,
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
    position: lanternBasePos,
    explodeOffset: [0, 0.75, -0.55],
  });
  for (let r = 0; r < 4; r += 1) {
    const ang = (r * Math.PI) / 2 + Math.PI / 4;
    a.strut(
      `stern-lantern-rib-${r}`,
      [Math.cos(ang) * 0.16, 4.28, -7.92 + Math.sin(ang) * 0.16],
      [Math.cos(ang) * 0.19, 4.64, -7.92 + Math.sin(ang) * 0.19],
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
    position: lanternBasePos,
    explodeOffset: [0, 0.82, -0.55],
  });

  a.helmWheel("quarterdeck-ship-wheel", [0, 4.02, -5.25], m.wood, 0.44, 0.08, 8, true);
  a.box("quarterdeck-binnacle", [0, 3.68, -4.82], [0.34, 0.78, 0.34], m.brass, "hardware", 24, { collider: false });

  // Quarterdeck turned balusters
  for (let i = 0; i < 7; i += 1) {
    const rx = -1.56 + i * 0.52;
    a.strut(`poop-baluster-${i}`, [rx, 3.28, -4.88], [rx, 3.98, -4.88], 0.032, m.wood, "hardware", 2.5, 0.026, 8);
  }
  a.box("poop-rail-cap", [0, 4.0, -4.88], [3.48, 0.065, 0.11], m.wood, "hardware", 16, { collider: false });

  // Three stepped timber masts with doubling, fighting tops + top rails, crosstrees, shrouds + ratlines, and full billowing square sails
  const masts: { name: string; z: number; top: number; levels: number; baseHalfW: number }[] = [
    { name: "mizzen", z: -3.55, top: 10.6, levels: 2, baseHalfW: 2.15 },
    { name: "main", z: 0.1, top: 13.4, levels: 3, baseHalfW: 2.85 },
    { name: "fore", z: 3.65, top: 11.9, levels: 3, baseHalfW: 2.48 },
  ];
  masts.forEach(({ z, top, levels, baseHalfW }, mastIndex) => {
    const topPlatformY = 5.3 + (mastIndex === 1 ? 0.65 : mastIndex === 2 ? 0.25 : 0);
    const crosstreeY = topPlatformY + (mastIndex === 1 ? 3.9 : 3.25);
    // Lower mast + slightly forward-offset topmast doubling for authentic tall-ship silhouette
    a.strut(`mast-lower-${mastIndex}`, [0, 1.12, z], [0, topPlatformY + 0.85, z], 0.21, m.wood, "rigging", 360, 0.14, 12);
    a.strut(`mast-upper-${mastIndex}`, [0, topPlatformY + 0.2, z + 0.12], [0, top, z + 0.12], 0.125, m.wood, "rigging", 140, 0.055, 10);
    // Mast cap doubling collar
    a.box(`mast-cap-${mastIndex}`, [0, topPlatformY + 0.82, z + 0.06], [0.34, 0.18, 0.44], m.trim, "rigging", 18, { collider: false });
    // Fighting top platform + aft protective rim rail
    a.box(`fighting-top-${mastIndex}`, [0, topPlatformY, z + 0.06], [1.52, 0.11, 1.08], m.wood, "rigging", 55, {
      collider: false,
      explodeOffset: [0, 0.72, 0],
    });
    a.box(`fighting-top-rail-${mastIndex}`, [0, topPlatformY + 0.22, z - 0.44], [1.5, 0.08, 0.08], m.trim, "rigging", 8, { collider: false });
    if (levels >= 3) {
      a.box(`crosstrees-${mastIndex}`, [0, crosstreeY, z + 0.12], [1.05, 0.07, 0.56], m.wood, "rigging", 18, { collider: false });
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
        [-halfWidth - 0.34, yardY, yardZ],
        [halfWidth + 0.34, yardY, yardZ],
        0.086 - level * 0.015,
        m.wood,
        "rigging",
        75 - level * 18,
        0.048 - level * 0.008,
        10,
      );
      const squareSail = buildCamberedSailGeometry({
        tack: [-halfWidth * 0.88, cfg.baseY, yardZ - 0.08],
        clew: [halfWidth * 0.88, cfg.baseY, yardZ - 0.08],
        head: [-halfWidth, yardY - 0.06, yardZ],
        peak: [halfWidth, yardY - 0.06, yardZ],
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

    // 3-shroud fan + horizontal ratlines per side
    const gunwaleHalfX = Math.max(1.45, loft.surface.beamHalfAt(z) - 0.12);
    for (const side of [-1, 1] as const) {
      const shroudZs = [z + 0.36, z - 0.06, z - 0.48];
      shroudZs.forEach((sz, sIdx) => {
        a.strut(
          `shroud-${mastIndex}-${side}-${sIdx}`,
          [side * gunwaleHalfX, 1.38, sz],
          [side * 0.22, topPlatformY, z + (sIdx - 1) * 0.08],
          0.016,
          m.trim,
          "rigging",
          4,
          0.014,
          6,
        );
      });
      // Topmast backstay
      a.strut(
        `backstay-${mastIndex}-${side}`,
        [side * gunwaleHalfX, 1.38, z - 0.86],
        [0, top - 0.55, z + 0.12],
        0.014,
        m.trim,
        "rigging",
        4,
        0.014,
        6,
      );
      // Ratline rungs spanning forward-to-aft lower shrouds
      for (let r = 1; r <= 4; r += 1) {
        const f = r / 5;
        const rx = side * (gunwaleHalfX * (1 - f) + 0.22 * f);
        const ry = 1.38 * (1 - f) + topPlatformY * f;
        const zFwd = (z + 0.36) * (1 - f) + (z - 0.08) * f;
        const zAft = (z - 0.48) * (1 - f) + (z + 0.08) * f;
        a.strut(`ratline-${mastIndex}-${side}-${r}`, [rx, ry, zFwd], [rx, ry, zAft], 0.009, m.trim, "rigging", 0.6, 0.009, 5);
      }
    }
  });

  // Mizzen gaff spanker boom, gaff spar, and cambered fore-and-aft spanker sail sweeping over the quarterdeck
  a.strut("mizzen-spanker-boom", [0, 3.62, -3.65], [0, 3.88, -7.85], 0.062, m.wood, "rigging", 44, 0.042, 8);
  a.strut("mizzen-spanker-gaff", [0, 6.25, -3.65], [0, 7.65, -6.95], 0.052, m.wood, "rigging", 32, 0.036, 8);
  const spankerSail = buildCamberedSailGeometry({
    tack: [0, 3.72, -3.72],
    clew: [0.16, 3.94, -7.62],
    head: [0, 6.18, -3.72],
    peak: [0.12, 7.52, -6.82],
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

  // Bowsprit, dolphin striker, bobstay, forestays, twin cambered headsails (outer jib + inner staysail), and capstan
  a.strut("bowsprit", [0, 1.82, 5.75], [0, 3.35, 11.15], 0.155, m.wood, "rigging", 330, 0.068, 10);
  a.strut("bobstay", [0, 0.68, 7.82], [0, 2.86, 9.65], 0.022, m.trim, "rigging", 9, 0.02, 6);
  a.strut("forestay-outer", [0, 3.28, 11.0], [0, 11.4, 3.75], 0.018, m.trim, "rigging", 11, 0.018, 6);
  a.strut("forestay-inner", [0, 2.66, 9.05], [0, 9.3, 3.75], 0.017, m.trim, "rigging", 9, 0.017, 6);
  a.strut("main-topmast-stay", [0, 5.8, 3.65], [0, 12.8, 0.22], 0.016, m.trim, "rigging", 10, 0.016, 6);
  a.strut("mizzen-stay", [0, 5.6, 0.1], [0, 10.2, -3.45], 0.015, m.trim, "rigging", 8, 0.015, 6);

  const foreJib = buildCamberedSailGeometry({
    tack: [0, 3.22, 10.75],
    clew: [0.38, 2.48, 5.75],
    head: [0, 10.95, 3.85],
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
    tack: [0, 2.62, 8.85],
    clew: [0.28, 2.26, 4.65],
    head: [0, 8.95, 3.85],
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
    position: [0, 1.82, 4.55],
  });

  // Stock-pivoted hydrodynamic stern timber rudder & underwater bronze auxiliary screw
  addKitHydroRudder(a, "stern-timber-rudder", [0, 0.62, -8.08], m, {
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
    position: [0, -1.08, -7.52],
    actuation: { kind: "prop-spin", axis: "z", gain: 1.0 },
    explodeOffset: [0, -0.45, -0.55],
  });

  a.thrusterPair("towing-aux-forward", "towing-aux-reverse", [0, -0.82, -7.7], 14000, 1.4);
  a.anchors = { rider: [0, 1.1, -5.5], camera: [0, 3.2, 0] };
  a.features.push("twelve-gun-ports", "three-masts", "six-square-sails", "stern-cabin", "bowsprit", "hold-ballast");
  return a.finish();
}
