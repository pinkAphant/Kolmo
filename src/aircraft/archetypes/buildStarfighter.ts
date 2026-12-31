import { airframeDrawings } from "../drawings.ts";
import * as THREE from 'three';
import type { ArchetypeGeometryResult, VehicleBuildContext } from '../buildContext.ts';
import {
  buildAirfoilTailSurface,
  buildDeLavalBellNozzle,
  buildDetailedCockpit,
  buildOleoGearStrut,
} from "@khr3/cad/aero";
import {
  buildHullStationBulkhead,
  buildIndexedCraftHull,
  extractHullPanel,
  HULL_STRIPS,
  type HullStationSpec,
} from '../craftHull.ts';
import { buildChamferBox, qMm, revolveProfile, sweepTube } from '@khr3/cad/mesh';

/**
 * 6DOF Space Interceptor — 8-station hexagonal chined spacecraft hull,
 * forward-hinged armored framed canopy, 4 articulated split-dihedral strike wings (`flap_l`, `flap_r` + upper pair)
 * with outboard turbine nacelles & wingtip pulse-emitter barrels, 3 de Laval main fusion bells,
 * 2 forward retro-braking bells, and 12 orthogonal 6DOF RCS attitude bells.
 */
const drawing = airframeDrawings["starfighter"];

export function buildStarfighterArchetype(ctx: VehicleBuildContext): ArchetypeGeometryResult {
  const {
    spec,
    loadout,
    mats,
    fS,
    wS,
    liftY,
    tScale,
    boostMult,
    chassisGroup,
    joints,
    chassisColliders,
    registerPart,
    addSocket,
    addGearWheel,
    addThrusterNode,
  } = ctx;

  const baseY = qMm(0.68 + liftY);
  const wallT = 0.018;

  const stations: HullStationSpec[] = [
    // s0: Aft tri-drive reactor bulkhead
    {
      z: drawing.tail * fS,
      yBot: baseY + 0.08,
      yChineLow: baseY + 0.22,
      yBelt: baseY + 0.44,
      yShoulder: baseY + 0.68,
      yCrown: baseY + 0.82,
      wBelly: 0.52,
      wChineLow: 0.72,
      wBelt: 0.82,
      wShoulder: 0.68,
      wCrown: 0.42,
    },
    // s1: Cruciform wing spar saddle bay
    {
      z: -1.55 * fS,
      yBot: baseY + 0.06,
      yChineLow: baseY + 0.2,
      yBelt: baseY + 0.44,
      yShoulder: baseY + 0.72,
      yCrown: baseY + 0.88,
      wBelly: 0.54,
      wChineLow: 0.76,
      wBelt: 0.86,
      wShoulder: 0.7,
      wCrown: 0.4,
    },
    // s2: Canopy aft bulkhead / avionics core
    {
      z: -0.35 * fS,
      yBot: baseY + 0.08,
      yChineLow: baseY + 0.21,
      yBelt: baseY + 0.43,
      yShoulder: baseY + 0.74,
      yCrown: baseY + 0.98,
      wBelly: 0.44,
      wChineLow: 0.62,
      wBelt: 0.72,
      wShoulder: 0.46,
      wCrown: 0.24,
    },
    // s3: Cockpit center frame
    {
      z: 0.68 * fS,
      yBot: baseY + 0.11,
      yChineLow: baseY + 0.22,
      yBelt: baseY + 0.41,
      yShoulder: baseY + 0.68,
      yCrown: baseY + 0.92,
      wBelly: 0.36,
      wChineLow: 0.5,
      wBelt: 0.58,
      wShoulder: 0.38,
      wCrown: 0.2,
    },
    // s4: Forward canopy hinge sill
    {
      z: 1.54 * fS,
      yBot: baseY + 0.14,
      yChineLow: baseY + 0.23,
      yBelt: baseY + 0.38,
      yShoulder: baseY + 0.54,
      yCrown: baseY + 0.6,
      wBelly: 0.28,
      wChineLow: 0.4,
      wBelt: 0.46,
      wShoulder: 0.32,
      wCrown: 0.17,
    },
    // s5: Long chined nose spear
    {
      z: 2.68 * fS,
      yBot: baseY + 0.18,
      yChineLow: baseY + 0.24,
      yBelt: baseY + 0.33,
      yShoulder: baseY + 0.43,
      yCrown: baseY + 0.47,
      wBelly: 0.17,
      wChineLow: 0.25,
      wBelt: 0.3,
      wShoulder: 0.21,
      wCrown: 0.11,
    },
    // s6: Sensor prow wedge
    {
      z: drawing.nose * fS,
      yBot: baseY + 0.22,
      yChineLow: baseY + 0.26,
      yBelt: baseY + 0.31,
      yShoulder: baseY + 0.36,
      yCrown: baseY + 0.38,
      wBelly: 0.08,
      wChineLow: 0.12,
      wBelt: 0.15,
      wShoulder: 0.1,
      wCrown: 0.05,
    },
  ];

  const hull = buildIndexedCraftHull(stations);

  // 1. Armored Lower & Aft Reactor Core Hull (`s0..s2` full + `s2..s4` lower tub)
  const coreHull = extractHullPanel(
    hull,
    'starfighter_core_hull',
    [
      { s0: 0, s1: 2, strips: HULL_STRIPS.SIDES_AND_BELLY },
      { s0: 2, s1: 4, strips: HULL_STRIPS.LOWER_TUB },
    ],
    wallT,
    mats.chassis
  );
  const reactorSpine = extractHullPanel(
    hull,
    'starfighter_reactor_spine',
    [{ s0: 0, s1: 2, strips: HULL_STRIPS.UPPER_DECK }],
    wallT,
    mats.spine
  );
  chassisGroup.add(coreHull, reactorSpine);
  chassisGroup.add(
    buildHullStationBulkhead(hull, 'starfighter_aft_plate', 0, false, 0.016, mats.chassis),
    buildHullStationBulkhead(hull, 'sf_cockpit_aft_firewall', 2, true, 0.018, mats.chassis),
    buildHullStationBulkhead(hull, 'sf_cockpit_fwd_firewall', 4, false, 0.016, mats.chassis)
  );
  registerPart(coreHull, 340, [0, qMm(baseY + 0.38), qMm(-1.1 * fS)]);
  registerPart(reactorSpine, 110, [0, qMm(baseY + 0.78), qMm(-1.6 * fS)]);

  // Dorsal telemetry / tactical sensor dome behind canopy
  const sensorDome = revolveProfile(
    'dorsal_sensor_dome',
    [
      [0, 0.16],
      [0.14, 0.13],
      [0.19, 0.05],
      [0.2, 0],
      [0, 0],
    ],
    14,
    mats.hub,
    { pos: [0, baseY + 0.84, -0.82 * fS] }
  );
  chassisGroup.add(sensorDome);

  // 2. Chined Forward Nose Spear (`s4..s6`) + Nose Cap
  const noseSpear = extractHullPanel(
    hull,
    'starfighter_nose_spear',
    [{ s0: 4, s1: 6, strips: HULL_STRIPS.ALL }],
    wallT,
    mats.nose
  );
  chassisGroup.add(noseSpear);
  chassisGroup.add(buildHullStationBulkhead(hull, 'starfighter_prow_cap', 6, true, 0.014, mats.radomeTip));
  registerPart(noseSpear, 125, [0, qMm(baseY + 0.34), qMm(2.45 * fS)]);

  // 3. Framed Armored Cockpit Canopy (`canopy`, `s2..s4`, aft-hinged at `s2`!)
  const cHinge = hull.point(2, 0);
  const cPivot: [number, number, number] = [0, cHinge[1], cHinge[2]];
  const canopyGrp = new THREE.Group();
  canopyGrp.name = 'canopy';
  canopyGrp.position.set(...cPivot);
  const c2 = hull.point(2, 0);
  const c3 = hull.point(3, 0);
  const c4 = hull.point(4, 0);
  canopyGrp.add(
    extractHullPanel(hull, 'sf_canopy_glass', [{ s0: 2, s1: 4, strips: HULL_STRIPS.CANOPY_BUBBLE }], 0.009, mats.glass, cPivot),
    extractHullPanel(hull, 'sf_canopy_rails', [{ s0: 2, s1: 4, strips: [2, 9] }], wallT, mats.canopyFrame, cPivot),
    sweepTube(
      'sf_canopy_spine_bar',
      [
        [qMm(c2[0] - cPivot[0]), qMm(c2[1] - cPivot[1] + 0.015), qMm(c2[2] - cPivot[2] + 0.02)],
        [qMm(c3[0] - cPivot[0]), qMm(c3[1] - cPivot[1] + 0.015), qMm(c3[2] - cPivot[2])],
        [qMm(c4[0] - cPivot[0]), qMm(c4[1] - cPivot[1] + 0.015), qMm(c4[2] - cPivot[2] - 0.02)],
      ],
      0.016,
      4,
      6,
      mats.canopyFrame
    )
  );
  chassisGroup.add(canopyGrp);
  registerPart(canopyGrp, 32, [0, qMm(cPivot[1] - 0.08), qMm(cPivot[2] + 0.92 * fS)], true);
  joints.push({
    nodeName: 'canopy',
    connectedNodeName: 'Chassis',
    role: 'canopy',
    kind: 'revolute',
    axis: [1, 0, 0],
    limits: [-0.95, 0],
    stiffness: 75,
    damping: 14,
    massKg: 32,
    breakawayImpulseNs: 3600,
    colliderSize: [0.74, 0.26, qMm(1.68 * fS)],
  });

  // 4. Four Cruciform Split-Dihedral Strike Wings (Upper Fixed Pair + Lower Articulated Pair `flap_l`, `flap_r`)
  // Each wing carries an inboard turbine nacelle & an outboard wingtip pulse-emitter barrel!
  const foilSpan = qMm(drawing.halfSpan * wS);
  const foilConfigs: {
    name: string;
    side: 1 | -1;
    upper: boolean;
    dihedral: number;
    hingedRole?: 'flap_l' | 'flap_r';
  }[] = [
    { name: 'wing_ul', side: 1, upper: true, dihedral: 0.3 },
    { name: 'wing_ur', side: -1, upper: true, dihedral: 0.3 },
    { name: 'flap_l', side: 1, upper: false, dihedral: -0.22, hingedRole: 'flap_l' },
    { name: 'flap_r', side: -1, upper: false, dihedral: -0.22, hingedRole: 'flap_r' },
  ];

  for (const fc of foilConfigs) {
    const rootX = qMm(fc.side * 0.72);
    const rootY = qMm(baseY + (fc.upper ? 0.62 : 0.28));
    const rootZ = qMm(-1.58 * fS);

    const wingHolder = new THREE.Group();
    wingHolder.name = fc.name;
    wingHolder.position.set(rootX, rootY, rootZ);

    const wingCant = new THREE.Group();
    wingCant.name = `${fc.name}_cant`;
    wingCant.rotation.z = fc.side * fc.dihedral;
    wingHolder.add(wingCant);

    const foil = buildAirfoilTailSurface({
      name: `${fc.name}_panel`,
      vertical: false,
      span: fc.side * foilSpan,
      rootChord: 1.48 * fS,
      tipChord: 0.76 * fS,
      sweepBack: 0.38 * fS,
      thicknessRatio: 0.09,
      mat: fc.hingedRole ? mats.flap : mats.wing,
      tipMat: mats.wingTip,
    });
    wingCant.add(foil);

    // Inboard turbine nacelle cylinder
    const nacelle = revolveProfile(
      `${fc.name}_nacelle`,
      [
        [0, 0.68 * fS],
        [0.14, 0.68 * fS],
        [0.18, 0.42 * fS],
        [0.18, -0.58 * fS],
        [0.14, -0.72 * fS],
        [0, -0.72 * fS],
      ],
      12,
      mats.nacelle,
      { pos: [fc.side * 0.24, fc.upper ? 0.11 : -0.11, 0.04 * fS], rotateX: Math.PI / 2 }
    );
    wingCant.add(nacelle);

    // Wingtip pulse-emitter cannon pod + Cooling vanes + Nav strobe (`wingtipPods` toggle)
    if (loadout.wingtipPods) {
      const tipX = fc.side * (foilSpan + 0.04);
      const emitterPod = revolveProfile(
        `${fc.name}_emitter`,
        [
          [0, 1.15 * fS],
          [0.024, 1.15 * fS],
          [0.028, 0.45 * fS],
          [0.075, 0.38 * fS],
          [0.082, -0.52 * fS],
          [0.055, -0.62 * fS],
          [0, -0.62 * fS],
        ],
        10,
        mats.pylon,
        { pos: [tipX, 0, 0.12 * fS], rotateX: Math.PI / 2 }
      );
      const tipFlash = buildChamferBox(
        `${fc.name}_muzzle_tip`,
        [0.055, 0.055, 0.12],
        0.012,
        fc.side > 0 ? mats.navPort : mats.navStbd,
        { pos: [tipX, 0, 1.27 * fS + 0.064] }
      );
      wingCant.add(emitterPod, tipFlash);
    }

    chassisGroup.add(wingHolder);
    registerPart(wingHolder, 42, [qMm(rootX + fc.side * foilSpan * 0.56), rootY, rootZ], Boolean(fc.hingedRole));

    if (fc.hingedRole) {
      joints.push({
        nodeName: fc.name,
        connectedNodeName: 'Chassis',
        role: fc.hingedRole,
        kind: 'revolute',
        axis: [0, 0, 1],
        limits: fc.side > 0 ? [-0.38, 0.22] : [-0.22, 0.38],
        stiffness: 110,
        damping: 18,
        massKg: 42,
        breakawayImpulseNs: 3400,
        colliderSize: [qMm(foilSpan * 0.82), 0.14, qMm(1.05 * fS)],
      });
    }
  }

  // 5. Tricycle Oleo Landing Skids/Wheels
  if (loadout.landingGear) {
    const gearY = Math.max(0.05, qMm(loadout.wheelPuck.radius * 0.85));
    chassisGroup.add(
      buildOleoGearStrut({
        name: 'sf_gear_nose',
        topWorld: [0, qMm(baseY + 0.16), qMm(1.95 * fS)],
        axleWorld: [0, gearY, qMm(2.0 * fS)],
        mats,
      })
    );
    for (const s of [1, -1] as const) {
      chassisGroup.add(
        buildOleoGearStrut({
          name: `sf_gear_${s > 0 ? 'l' : 'r'}`,
          topWorld: [qMm(s * 0.72), qMm(baseY + 0.12), qMm(-1.35 * fS)],
          axleWorld: [qMm(s * 1.12 * wS), gearY, qMm(-1.35 * fS)],
          mats,
        })
      );
    }
    addGearWheel('wheel_nose', 0, gearY, 2.0 * fS, true, false, 0.85);
    addGearWheel('wheel_ml', 1.14 * wS, gearY, -1.35 * fS, false, true, 0.85);
    addGearWheel('wheel_mr', -1.14 * wS, gearY, -1.35 * fS, false, true, 0.85);
  }

  // 6. Single-Seat Spacecraft Cockpit
  buildDetailedCockpit({
    chassisGroup,
    xSeat: 0,
    ySeat: baseY + 0.21,
    zSeat: 0.42 * fS,
    dual: false,
    seatStyle: loadout.seatStyle,
    mats,
    registerPart,
    addSocket,
  });

  // 7. Three Main Aft Fusion De Laval Bells + Two Forward Retro Bells + Twelve Orthogonal 6DOF RCS Bells
  const mainDriveCoords: [string, [number, number, number], number][] = [
    ['main_bell_l', [0.48, baseY + 0.46, -2.94 * fS], 0.28],
    ['main_bell_r', [-0.48, baseY + 0.46, -2.94 * fS], 0.28],
    ['main_bell_c', [0, baseY + 0.52, -2.96 * fS], 0.24],
  ];
  for (const [bName, bPos, bRad] of mainDriveCoords) {
    const bell = buildDeLavalBellNozzle({
      name: bName,
      exitRadius: bRad,
      length: 0.54,
      mats,
    });
    addThrusterNode(
      {
        name: bName,
        position: [qMm(bPos[0]), qMm(bPos[1]), qMm(bPos[2])],
        rotation: [Math.PI / 2, 0, 0],
        maxThrust: Math.round(6400 * tScale),
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: false,
        spinVisual: false,
        boostMultiplier: boostMult,
        roleTag: 'booster',
      },
      bell
    );
  }

  for (const s of [1, -1] as const) {
    const retroName = s > 0 ? 'retro_nose_l' : 'retro_nose_r';
    const retro = buildDeLavalBellNozzle({
      name: retroName,
      exitRadius: 0.09,
      length: 0.2,
      mats,
      isRcs: true,
    });
    addThrusterNode(
      {
        name: retroName,
        position: [qMm(s * 0.42), qMm(baseY + 0.36), qMm(1.62 * fS)],
        rotation: [-Math.PI / 2, 0, 0],
        maxThrust: Math.round(3200 * tScale),
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: false,
        spinVisual: false,
        boostMultiplier: 1.4,
        roleTag: 'rcs',
      },
      retro
    );
  }

  // 12 Orthogonal Attitude & Strafe RCS Bells
  const rcsArray: [string, [number, number, number], [number, number, number]][] = [
    ['rcs_fore_up', [0, baseY + 0.14, 2.72 * fS], [0, 0, 0]],
    ['rcs_fore_dn', [0, baseY + 0.5, 2.72 * fS], [Math.PI, 0, 0]],
    ['rcs_aft_up', [0, baseY + 0.06, -2.55 * fS], [0, 0, 0]],
    ['rcs_aft_dn', [0, baseY + 0.86, -2.55 * fS], [Math.PI, 0, 0]],
    ['rcs_fore_l', [-0.32, baseY + 0.33, 2.65 * fS], [0, 0, -Math.PI / 2]],
    ['rcs_fore_r', [0.32, baseY + 0.33, 2.65 * fS], [0, 0, Math.PI / 2]],
    ['rcs_aft_l', [-0.84, baseY + 0.44, -2.55 * fS], [0, 0, -Math.PI / 2]],
    ['rcs_aft_r', [0.84, baseY + 0.44, -2.55 * fS], [0, 0, Math.PI / 2]],
    ['rcs_roll_ul', [1.85 * wS, baseY + 0.92, -1.62 * fS], [Math.PI, 0, 0]],
    ['rcs_roll_ur', [-1.85 * wS, baseY + 0.92, -1.62 * fS], [Math.PI, 0, 0]],
    ['rcs_roll_ll', [1.85 * wS, baseY + 0.02, -1.62 * fS], [0, 0, 0]],
    ['rcs_roll_lr', [-1.85 * wS, baseY + 0.02, -1.62 * fS], [0, 0, 0]],
  ];

  for (const [rName, rPos, rRot] of rcsArray) {
    const pod = buildDeLavalBellNozzle({
      name: rName,
      exitRadius: 0.065,
      length: 0.14,
      mats,
      isRcs: true,
    });
    addThrusterNode(
      {
        name: rName,
        position: [qMm(rPos[0]), qMm(rPos[1]), qMm(rPos[2])],
        rotation: rRot,
        maxThrust: Math.round(1650 * tScale),
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: false,
        spinVisual: false,
        boostMultiplier: 1.3,
        roleTag: 'rcs',
      },
      pod
    );
  }

  // Keep StarfighterCore_Col cleanly below hinged canopy (yMin = baseY + 0.563) and inboard of lower articulated wings (x = ±0.962)
  const chassisBoxSize: [number, number, number] = [1.44, 0.48, qMm(6.1 * fS)];
  const chassisBoxCenter: [number, number, number] = [0, qMm(baseY + 0.28), qMm(0.18 * fS)];
  chassisColliders.push(
    { name: 'StarfighterCore_Col', size: chassisBoxSize, center: chassisBoxCenter },
    { name: 'StarfighterSpine_Col', size: [0.86, 0.66, qMm(2.42 * fS)], center: [0, qMm(baseY + 0.85), qMm(-1.69 * fS)] },
    { name: 'CruciformWingSpan_Col', size: [qMm(foilSpan * 2.05), 0.18, qMm(1.25 * fS)], center: [0, qMm(baseY + 0.86), qMm(-1.58 * fS)] }
  );
  const aeroCenter: [number, number, number] = [0, qMm(baseY + 0.44), qMm(-0.68 * fS)];

  return {
    spanPoint: [0.72 + foilSpan * Math.cos(0.3), baseY + 0.62 + foilSpan * Math.sin(0.3), -1.96 * fS],
    nosePoint: [...hull.point(hull.stations.length - 1, 0)],
    chassisBoxSize,
    chassisBoxCenter,
    aeroCenter,
    flightTune: {
      ...spec.flightTune,
      wingArea: qMm((spec.flightTune?.wingArea ?? 14) * wS * fS),
    },
  };
}
