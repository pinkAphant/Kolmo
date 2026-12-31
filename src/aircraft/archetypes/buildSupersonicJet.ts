import { airframeDrawings } from "../drawings.ts";
import * as THREE from 'three';
import type { ArchetypeGeometryResult, VehicleBuildContext } from '../buildContext.ts';
import {
  buildAeroPodAssembly,
  buildAirfoilTailSurface,
  buildDeLavalBellNozzle,
  buildDetailedCockpit,
  buildNacaWingWithNestedFlap,
  buildOleoGearStrut,
} from "@khr3/cad/aero";
import {
  buildHullStationBulkhead,
  buildIndexedCraftHull,
  extractHullPanel,
  HULL_STRIPS,
  type HullStationSpec,
} from '../craftHull.ts';
import { buildChamferBox, loftClosedSectionRings, qMm, sweepTube, type Vec3 } from '@khr3/cad/mesh';

/**
 * Delta Supersonic Spaceplane — 9-station chined area-ruled fuselage from sharp needle radome
 * & dielectric nose cone through aft-hinged framed bubble canopy, diverterless twin supersonic
 * shock-ramp intake ducts, cranked-arrow NACA 0008 delta wings with swept trailing-edge elevons,
 * twin outward-canted breakaway vertical tails, tricycle oleo landing gear, twin de Laval
 * afterburner bells, and 8 proud orbital 0g RCS thrusters.
 */
const drawing = airframeDrawings["supersonic-jet"];

export function buildSupersonicJetArchetype(ctx: VehicleBuildContext): ArchetypeGeometryResult {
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
    vacantSockets,
    registerPart,
    addSocket,
    addGearWheel,
    addThrusterNode,
  } = ctx;

  const baseY = qMm(0.62 + liftY);
  const wallT = 0.018;

  const stations: HullStationSpec[] = [
    // s0: Aft twin-nozzle transom
    {
      z: drawing.tail * fS,
      yBot: baseY + 0.14,
      yChineLow: baseY + 0.24,
      yBelt: baseY + 0.36,
      yShoulder: baseY + 0.52,
      yCrown: baseY + 0.62,
      wBelly: 0.56,
      wChineLow: 0.78,
      wBelt: 0.86,
      wShoulder: 0.72,
      wCrown: 0.44,
    },
    // s1: Aft turbine bay
    {
      z: -2.15 * fS,
      yBot: baseY + 0.08,
      yChineLow: baseY + 0.2,
      yBelt: baseY + 0.36,
      yShoulder: baseY + 0.58,
      yCrown: baseY + 0.72,
      wBelly: 0.62,
      wChineLow: 0.84,
      wBelt: 0.94,
      wShoulder: 0.74,
      wCrown: 0.42,
    },
    // s2: Mid fuel & avionics spine
    {
      z: -0.95 * fS,
      yBot: baseY + 0.06,
      yChineLow: baseY + 0.18,
      yBelt: baseY + 0.35,
      yShoulder: baseY + 0.6,
      yCrown: baseY + 0.76,
      wBelly: 0.58,
      wChineLow: 0.8,
      wBelt: 0.9,
      wShoulder: 0.68,
      wCrown: 0.38,
    },
    // s3: Canopy aft hinge bulkhead
    {
      z: 0.28 * fS,
      yBot: baseY + 0.07,
      yChineLow: baseY + 0.19,
      yBelt: baseY + 0.36,
      yShoulder: baseY + 0.64,
      yCrown: baseY + 0.96,
      wBelly: 0.48,
      wChineLow: 0.66,
      wBelt: 0.76,
      wShoulder: 0.44,
      wCrown: 0.22,
    },
    // s4: Pilot cockpit peak
    {
      z: 1.05 * fS,
      yBot: baseY + 0.08,
      yChineLow: baseY + 0.19,
      yBelt: baseY + 0.35,
      yShoulder: baseY + 0.61,
      yCrown: baseY + 0.98,
      wBelly: 0.42,
      wChineLow: 0.58,
      wBelt: 0.68,
      wShoulder: 0.42,
      wCrown: 0.21,
    },
    // s5: Forward windshield sill
    {
      z: 2.08 * fS,
      yBot: baseY + 0.11,
      yChineLow: baseY + 0.2,
      yBelt: baseY + 0.33,
      yShoulder: baseY + 0.52,
      yCrown: baseY + 0.58,
      wBelly: 0.32,
      wChineLow: 0.45,
      wBelt: 0.54,
      wShoulder: 0.36,
      wCrown: 0.18,
    },
    // s6: Chined radar forebody
    {
      z: 2.95 * fS,
      yBot: baseY + 0.15,
      yChineLow: baseY + 0.21,
      yBelt: baseY + 0.3,
      yShoulder: baseY + 0.4,
      yCrown: baseY + 0.44,
      wBelly: 0.18,
      wChineLow: 0.27,
      wBelt: 0.34,
      wShoulder: 0.23,
      wCrown: 0.11,
    },
    // s7: Radome dielectric seam
    {
      z: 3.55 * fS,
      yBot: baseY + 0.18,
      yChineLow: baseY + 0.21,
      yBelt: baseY + 0.26,
      yShoulder: baseY + 0.31,
      yCrown: baseY + 0.33,
      wBelly: 0.08,
      wChineLow: 0.13,
      wBelt: 0.16,
      wShoulder: 0.11,
      wCrown: 0.05,
    },
    // s8: Sharp nose cone tip
    {
      z: drawing.nose * fS,
      yBot: baseY + 0.21,
      yChineLow: baseY + 0.22,
      yBelt: baseY + 0.24,
      yShoulder: baseY + 0.26,
      yCrown: baseY + 0.27,
      wBelly: 0.02,
      wChineLow: 0.035,
      wBelt: 0.045,
      wShoulder: 0.03,
      wCrown: 0.015,
    },
  ];

  const hull = buildIndexedCraftHull(stations);

  // 1. Ventral Heat-Shield Undertray & Lower Fuselage Chines (`s0..s6` lower tub)
  const undertray = extractHullPanel(
    hull,
    'jet_heatshield_undertray',
    [
      { s0: 0, s1: 3, strips: HULL_STRIPS.SIDES_AND_BELLY },
      { s0: 3, s1: 5, strips: HULL_STRIPS.LOWER_TUB },
    ],
    wallT,
    mats.undertray
  );
  chassisGroup.add(undertray);
  chassisGroup.add(
    buildHullStationBulkhead(hull, 'jet_aft_transom', 0, false, 0.016, mats.chassis),
    buildHullStationBulkhead(hull, 'jet_cockpit_aft_firewall', 3, true, 0.018, mats.chassis),
    buildHullStationBulkhead(hull, 'jet_cockpit_fwd_firewall', 5, false, 0.016, mats.chassis)
  );
  registerPart(undertray, 410, [0, qMm(baseY + 0.28), qMm(-0.85 * fS)]);

  // 2. Dorsal Avionics Spine (`s0..s3` upper deck)
  const dorsalSpine = extractHullPanel(
    hull,
    'jet_dorsal_spine',
    [{ s0: 0, s1: 3, strips: HULL_STRIPS.UPPER_DECK }],
    wallT,
    mats.spine
  );
  chassisGroup.add(dorsalSpine);
  registerPart(dorsalSpine, 165, [0, qMm(baseY + 0.72), qMm(-1.45 * fS)]);

  // 3. Chined Radar Forebody (`s5..s7`) + Dielectric Radome Tip (`s7..s8`) + Mach Pitot Boom
  const forebody = extractHullPanel(
    hull,
    'jet_radome',
    [{ s0: 5, s1: 7, strips: HULL_STRIPS.ALL }],
    wallT,
    mats.nose
  );
  const radomeTip = extractHullPanel(
    hull,
    'jet_radome_tip',
    [{ s0: 7, s1: 8, strips: HULL_STRIPS.ALL }],
    0.012,
    mats.radomeTip
  );
  const pitotProbe = sweepTube(
    'nose_pitot_boom',
    [
      [0, baseY + 0.24, 3.88 * fS],
      [0, baseY + 0.24, 4.32 * fS],
    ],
    0.011,
    2,
    6,
    mats.chrome
  );
  chassisGroup.add(forebody, radomeTip, pitotProbe);
  chassisGroup.add(buildHullStationBulkhead(hull, 'jet_nose_tip_cap', 8, true, 0.01, mats.radomeTip));
  registerPart(forebody, 115, [0, qMm(baseY + 0.34), qMm(2.95 * fS)]);

  // 4. Aft-Hinged Clamshell Bubble Canopy (`canopy`, `s3..s5` strips `0,1,2,9,10,11`, hinged at `s3`!)
  const canopyHinge = hull.point(3, 0);
  const canopyPivot: [number, number, number] = [0, canopyHinge[1], canopyHinge[2]];
  const canopyGroup = new THREE.Group();
  canopyGroup.name = 'canopy';
  canopyGroup.position.set(...canopyPivot);

  const canopyBubble = extractHullPanel(
    hull,
    'canopy_bubble',
    [{ s0: 3, s1: 5, strips: HULL_STRIPS.CANOPY_BUBBLE }],
    0.009,
    mats.glass,
    canopyPivot
  );
  const canopySideRails = extractHullPanel(
    hull,
    'canopy_sill_frame',
    [{ s0: 3, s1: 5, strips: [2, 9] }],
    wallT,
    mats.canopyFrame,
    canopyPivot
  );
  const canopyArch = sweepTube(
    'canopy_bow_frame',
    ([2, 1, 0, 11, 10] as const).map((r) => {
      const pt = hull.point(4, r);
      return [qMm(pt[0] - canopyPivot[0]), qMm(pt[1] - canopyPivot[1] - 0.012), qMm(pt[2] - canopyPivot[2])];
    }),
    0.018,
    6,
    6,
    mats.canopyFrame
  );
  canopyGroup.add(canopyBubble, canopySideRails, canopyArch);
  chassisGroup.add(canopyGroup);
  registerPart(canopyGroup, 34, [0, qMm(canopyPivot[1] - 0.1), qMm(canopyPivot[2] + 0.85 * fS)], true);

  joints.push({
    nodeName: 'canopy',
    connectedNodeName: 'Chassis',
    role: 'canopy',
    kind: 'revolute',
    axis: [1, 0, 0],
    limits: [-0.92, 0],
    stiffness: 75,
    damping: 14,
    massKg: 34,
    breakawayImpulseNs: 3600,
    colliderSize: [0.86, 0.44, qMm(1.75 * fS)],
  });

  // 5. Twin Supersonic Diverterless Shock-Ramp Intake Nacelles (`intake_duct_l`, `intake_duct_r`)
  for (const s of [1, -1] as const) {
    const sideTag = s > 0 ? 'l' : 'r';
    const makeIntakeRing = (z: number, xIn: number, xOut: number, yLo: number, yHi: number): Vec3[] =>
      s > 0
        ? [
            [xIn, yHi, z],
            [xOut - 0.04, yHi, z],
            [xOut, (yHi + yLo) * 0.5, z],
            [xOut - 0.05, yLo, z],
            [xIn, yLo, z],
          ]
        : [
            [-xIn, yLo, z],
            [-(xOut - 0.05), yLo, z],
            [-xOut, (yHi + yLo) * 0.5, z],
            [-(xOut - 0.04), yHi, z],
            [-xIn, yHi, z],
          ];

    const duct = loftClosedSectionRings(
      `intake_duct_${sideTag}`,
      [
        makeIntakeRing(-2.65 * fS, 0.68, 1.12, baseY + 0.16, baseY + 0.52),
        makeIntakeRing(-0.95 * fS, 0.68, 1.24, baseY + 0.14, baseY + 0.56),
        makeIntakeRing(0.55 * fS, 0.62, 1.18, baseY + 0.15, baseY + 0.54),
      ],
      mats.nacelle
    );
    const lip = loftClosedSectionRings(
      `intake_lip_${sideTag}`,
      [
        makeIntakeRing(0.55 * fS, 0.62, 1.18, baseY + 0.15, baseY + 0.54),
        makeIntakeRing(0.88 * fS, 0.58, 1.06, baseY + 0.18, baseY + 0.5),
      ],
      mats.intake
    );
    chassisGroup.add(duct, lip);
  }

  // 6. Cranked-Arrow Supersonic NACA 0008 Delta Wings + Swept Trailing-Edge Elevons (`flap_l`, `flap_r`)
  const halfSpan = qMm(drawing.halfSpan * wS);
  for (const s of [1, -1] as const) {
    const sideTag = s > 0 ? 'l' : 'r';
    const flapName = s > 0 ? 'flap_l' : 'flap_r';
    const delta = buildNacaWingWithNestedFlap({
      wingName: `delta_wing_${sideTag}`,
      flapName,
      side: s,
      rootOriginWorld: [qMm(s * 0.86), qMm(baseY + 0.31), 0],
      stationsLocal: [
        // LEX root strake -> cranked delta -> outboard wingtip
        { x: 0, y: 0, zLead: 0.72 * fS, zTrail: -2.95 * fS, thicknessRatio: 0.085 },
        { x: s * (halfSpan * 0.18), y: -0.01, zLead: -0.15 * fS, zTrail: -2.92 * fS, thicknessRatio: 0.08 },
        { x: s * ((halfSpan - 0.86) * (2.484 / 2.59)), y: -0.04, zLead: -1.52 * fS, zTrail: -2.86 * fS, thicknessRatio: 0.075 },
        { x: s * (halfSpan - 0.86), y: -0.06, zLead: -2.05 * fS, zTrail: -2.82 * fS, thicknessRatio: 0.068 },
      ],
      camberM: 0.008,
      camberP: 0.4,
      mats,
    });

    chassisGroup.add(delta.wingGroup, delta.flapGroup);
    registerPart(delta.wingGroup, 115, [qMm(s * halfSpan * 0.48), qMm(baseY + 0.28), qMm(-1.65 * fS)]);
    registerPart(delta.flapGroup, 20, delta.flapPivotWorld, true);

    joints.push({
      nodeName: flapName,
      connectedNodeName: 'Chassis',
      role: s > 0 ? 'flap_l' : 'flap_r',
      kind: 'revolute',
      axis: delta.flapHingeAxis,
      limits: [-0.55, 0.55],
      stiffness: 115,
      damping: 18,
      massKg: 20,
      breakawayImpulseNs: 3800,
      colliderSize: delta.flapApproxSize,
    });

    // Twin Outward-Canted Breakaway Vertical Stabilizers (`canted_tail_l`, `canted_tail_r`)
    const ctName = `canted_tail_${sideTag}`;
    const ctGrp = buildAirfoilTailSurface({
      name: ctName,
      vertical: true,
      cantAngleRad: s * 0.32,
      span: 1.12,
      rootChord: 1.18,
      tipChord: 0.52,
      sweepBack: 0.54,
      thicknessRatio: 0.085,
      mat: mats.fin,
      tipMat: mats.wingTip,
    });
    ctGrp.position.set(qMm(s * 0.64), qMm(baseY + 0.56), qMm(-2.52 * fS));
    chassisGroup.add(ctGrp);
    registerPart(ctGrp, 24, [qMm(s * 0.78), qMm(baseY + 1.02), qMm(-2.68 * fS)], true);
    joints.push({
      nodeName: ctName,
      connectedNodeName: 'Chassis',
      role: 'static_part',
      kind: 'fixed',
      axis: [0, 1, 0],
      limits: [0, 0],
      stiffness: 0,
      damping: 0,
      massKg: 24,
      breakawayImpulseNs: 2200,
      colliderSize: [0.34, 1.12, 1.08],
    });

    // Breakaway Wingtip Ordnance/Sensor Rails (`wingtip_rail_l/r` at `Socket_Pylon_L/R`)
    const pylonSocket = s > 0 ? 'Socket_Pylon_L' : 'Socket_Pylon_R';
    const pylonPos: [number, number, number] = [qMm(s * (halfSpan + 0.06)), qMm(baseY + 0.25), qMm(-2.22 * fS)];
    addSocket(pylonSocket, pylonPos, 0x38bdf8);
    if (loadout.wingtipPods) {
      const railName = `wingtip_rail_${sideTag}`;
      const railGrp = buildAeroPodAssembly({
        name: railName,
        radius: 0.068,
        length: 1.42,
        strutHeight: 0,
        mats,
      });
      railGrp.position.set(...pylonPos);
      chassisGroup.add(railGrp);
      registerPart(railGrp, 18, pylonPos, true);
      joints.push({
        nodeName: railName,
        connectedNodeName: 'Chassis',
        role: 'bumper',
        kind: 'fixed',
        axis: [0, 1, 0],
        limits: [0, 0],
        stiffness: 0,
        damping: 0,
        massKg: 18,
        breakawayImpulseNs: 1400,
        colliderSize: [0.16, 0.16, 1.42],
      });
    } else {
      vacantSockets.push({ name: pylonSocket, position: pylonPos, size: [0.16, 0.16, 1.42] });
    }
  }

  // 7. Tricycle Oleo Landing Gear
  if (loadout.landingGear) {
    const noseWheelY = Math.max(0.05, qMm(loadout.wheelPuck.radius * 0.85));
    const mainWheelY = Math.max(0.05, qMm(loadout.wheelPuck.radius));
    chassisGroup.add(
      buildOleoGearStrut({
        name: 'jet_oleo_nose',
        topWorld: [0, qMm(baseY + 0.12), qMm(2.0 * fS)],
        axleWorld: [0, noseWheelY, qMm(2.05 * fS)],
        mats,
      })
    );
    for (const s of [1, -1] as const) {
      chassisGroup.add(
        buildOleoGearStrut({
          name: `jet_oleo_${s > 0 ? 'l' : 'r'}`,
          topWorld: [qMm(s * 0.88), qMm(baseY + 0.16), qMm(-1.15 * fS)],
          axleWorld: [qMm(s * 1.16 * wS), mainWheelY, qMm(-1.15 * fS)],
          mats,
        })
      );
    }
    addGearWheel('wheel_nose', 0, noseWheelY, 2.05 * fS, true, false, 0.85);
    addGearWheel('wheel_ml', 1.18 * wS, mainWheelY, -1.15 * fS, false, true, 1.0);
    addGearWheel('wheel_mr', -1.18 * wS, mainWheelY, -1.15 * fS, false, true, 1.0);
  }

  // 8. Single-Seat Ejection Cockpit
  buildDetailedCockpit({
    chassisGroup,
    xSeat: 0,
    ySeat: baseY + 0.18,
    zSeat: 0.92 * fS,
    dual: false,
    seatStyle: loadout.seatStyle,
    mats,
    registerPart,
    addSocket,
  });

  // 9. Twin De Laval Afterburner Nozzles (`jet_nozzle_l/r`) + 8 Proud Orbital RCS Nozzles
  for (const s of [1, -1] as const) {
    const nName = s > 0 ? 'jet_nozzle_l' : 'jet_nozzle_r';
    const bell = buildDeLavalBellNozzle({
      name: nName,
      exitRadius: 0.32,
      length: 0.58,
      mats,
    });
    addThrusterNode(
      {
        name: nName,
        position: [qMm(s * 0.44), qMm(baseY + 0.36), qMm(-3.24 * fS)],
        rotation: [Math.PI / 2, 0, 0],
        maxThrust: Math.round(9200 * tScale),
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

  if (loadout.addRcsPods) {
    const rcsSpecs: [string, [number, number, number], [number, number, number]][] = [
      ['rcs_nose_up', [0, baseY + 0.115, 2.85 * fS], [0, 0, 0]],
      ['rcs_nose_dn', [0, baseY + 0.475, 2.85 * fS], [Math.PI, 0, 0]],
      ['rcs_tail_up', [0, baseY + 0.095, -2.85 * fS], [0, 0, 0]],
      ['rcs_tail_dn', [0, baseY + 0.685, -2.85 * fS], [Math.PI, 0, 0]],
      ['rcs_nose_l', [-0.36, baseY + 0.28, 2.75 * fS], [0, 0, -Math.PI / 2]],
      ['rcs_nose_r', [0.36, baseY + 0.28, 2.75 * fS], [0, 0, Math.PI / 2]],
      ['rcs_wing_l_up', [halfSpan * 0.85, baseY + 0.22, -2.1 * fS], [0, 0, 0]],
      ['rcs_wing_r_up', [-halfSpan * 0.85, baseY + 0.22, -2.1 * fS], [0, 0, 0]],
    ];
    for (const [rName, rPos, rRot] of rcsSpecs) {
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
          maxThrust: Math.round(1400 * tScale),
          torqueRatio: 0,
          invertThrust: false,
          invertTorque: false,
          spinVisual: false,
          boostMultiplier: 1.2,
          roleTag: 'rcs',
        },
        pod
      );
    }
  }

  // Keep JetBody_Col below hinged canopy (yMin = baseY + 0.436) & canted tails (yMin = baseY + 0.525),
  // and DeltaWing_Col forward of swept trailing-edge elevons flap_l/flap_r (zMax = -2.205*fS)
  const chassisBoxSize: [number, number, number] = [1.68, 0.42, qMm(6.2 * fS)];
  const chassisBoxCenter: [number, number, number] = [0, qMm(baseY + 0.17), qMm(-0.35 * fS)];
  chassisColliders.push(
    { name: 'JetBody_Col', size: chassisBoxSize, center: chassisBoxCenter },
    { name: 'JetNose_Col', size: [0.56, 0.26, qMm(1.57 * fS)], center: [0, qMm(baseY + 0.26), qMm(3.535 * fS)] },
    { name: 'DeltaWing_Col', size: [qMm(halfSpan * 1.85), 0.18, qMm(1.64 * fS)], center: [0, qMm(baseY + 0.28), qMm(-1.3 * fS)] }
  );
  const aeroCenter: [number, number, number] = [0, qMm(baseY + 0.32), qMm(-0.85 * fS)];

  return {
    spanPoint: [halfSpan, baseY + 0.25, -2.4 * fS],
    nosePoint: [...hull.point(hull.stations.length - 1, 0)],
    chassisBoxSize,
    chassisBoxCenter,
    aeroCenter,
    flightTune: {
      ...spec.flightTune,
      wingArea: qMm((spec.flightTune?.wingArea ?? 22) * wS * fS),
    },
  };
}
