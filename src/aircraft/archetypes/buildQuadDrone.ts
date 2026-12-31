import { airframeDrawings } from "../drawings.ts";
import * as THREE from 'three';
import type { ArchetypeGeometryResult, VehicleBuildContext } from '../buildContext.ts';
import {
  buildArticulatedRotorAssembly,
  buildDeLavalBellNozzle,
  buildTubularSkidGear,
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
 * Heavy Cargo Quadrotor — 6-station faceted avionics & battery monocoque hull,
 * hinged ventral payload bay doors, gimbaled forward LiDAR/EO dome, 4 carbon-truss
 * outrigger arms with brushless stator cans, annular protective rotor shrouds,
 * 4 counter-rotating NACA rotors, bowed tubular cargo skids, and optional aft auxiliary pusher bell.
 */
const drawing = airframeDrawings["quad-drone"];

export function buildQuadDroneArchetype(ctx: VehicleBuildContext): ArchetypeGeometryResult {
  const {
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
    addThrusterNode,
  } = ctx;

  const baseY = qMm(0.46 + liftY);
  const wallT = 0.015;

  const coreStations: HullStationSpec[] = [
    // s0: Aft power bus transom
    {
      z: drawing.tail * fS,
      yBot: baseY + 0.14,
      yChineLow: baseY + 0.21,
      yBelt: baseY + 0.31,
      yShoulder: baseY + 0.43,
      yCrown: baseY + 0.5,
      wBelly: 0.24,
      wChineLow: 0.34,
      wBelt: 0.4,
      wShoulder: 0.32,
      wCrown: 0.19,
    },
    // s1: Aft cargo bay hinge station
    {
      z: -0.48 * fS,
      yBot: baseY + 0.06,
      yChineLow: baseY + 0.16,
      yBelt: baseY + 0.32,
      yShoulder: baseY + 0.49,
      yCrown: baseY + 0.58,
      wBelly: 0.34,
      wChineLow: 0.48,
      wBelt: 0.56,
      wShoulder: 0.44,
      wCrown: 0.28,
    },
    // s2: Mid payload & battery core
    {
      z: 0.04 * fS,
      yBot: baseY + 0.04,
      yChineLow: baseY + 0.15,
      yBelt: baseY + 0.33,
      yShoulder: baseY + 0.52,
      yCrown: baseY + 0.62,
      wBelly: 0.38,
      wChineLow: 0.53,
      wBelt: 0.62,
      wShoulder: 0.48,
      wCrown: 0.3,
    },
    // s3: Forward cargo bay bulkhead
    {
      z: 0.52 * fS,
      yBot: baseY + 0.07,
      yChineLow: baseY + 0.17,
      yBelt: baseY + 0.33,
      yShoulder: baseY + 0.48,
      yCrown: baseY + 0.56,
      wBelly: 0.33,
      wChineLow: 0.46,
      wBelt: 0.54,
      wShoulder: 0.42,
      wCrown: 0.26,
    },
    // s4: Avionics nose cone
    {
      z: 0.96 * fS,
      yBot: baseY + 0.16,
      yChineLow: baseY + 0.22,
      yBelt: baseY + 0.31,
      yShoulder: baseY + 0.4,
      yCrown: baseY + 0.45,
      wBelly: 0.18,
      wChineLow: 0.27,
      wBelt: 0.32,
      wShoulder: 0.24,
      wCrown: 0.14,
    },
    // s5: Nose sensor bezel
    {
      z: drawing.nose * fS,
      yBot: baseY + 0.22,
      yChineLow: baseY + 0.26,
      yBelt: baseY + 0.31,
      yShoulder: baseY + 0.36,
      yCrown: baseY + 0.39,
      wBelly: 0.09,
      wChineLow: 0.14,
      wBelt: 0.17,
      wShoulder: 0.12,
      wCrown: 0.07,
    },
  ];

  const hull = buildIndexedCraftHull(coreStations);

  // 1. Upper Avionics Carapace & Side Frames (`s0..s5` upper & sides, leaving ventral cargo bay `s1..s3` strips `5,6` open!)
  const upperCarapace = extractHullPanel(
    hull,
    'drone_upper_carapace',
    [
      { s0: 0, s1: 5, strips: HULL_STRIPS.UPPER_DECK },
      { s0: 0, s1: 5, strips: [2, 3, 4, 7, 8, 9] },
      { s0: 0, s1: 1, strips: HULL_STRIPS.BELLY_KEEL },
      { s0: 3, s1: 5, strips: HULL_STRIPS.BELLY_KEEL },
    ],
    wallT,
    mats.mid
  );
  chassisGroup.add(upperCarapace);
  chassisGroup.add(buildHullStationBulkhead(hull, 'drone_aft_transom', 0, false, 0.014, mats.chassis));
  chassisGroup.add(buildHullStationBulkhead(hull, 'drone_nose_cap', 5, true, 0.014, mats.radomeTip));
  registerPart(upperCarapace, 118, [0, qMm(baseY + 0.36), 0]);

  // Top removable battery cartridge pack + GPS mast puck + forward EO/LiDAR sensor turret
  const batteryPack = buildChamferBox('battery_cartridge', [0.46, 0.14, 0.84 * fS], 0.025, mats.tank, {
    pos: [0, baseY + 0.65, -0.02 * fS],
  });
  const gpsMast = new THREE.Group();
  gpsMast.name = 'gps_mast';
  gpsMast.position.set(0, qMm(baseY + 0.72), qMm(-0.42 * fS));
  gpsMast.add(
    revolveProfile(
      'gps_stem',
      [
        [0, 0.13],
        [0.014, 0.13],
        [0.016, 0],
        [0, 0],
      ],
      8,
      mats.strut
    ),
    revolveProfile(
      'gps_puck',
      [
        [0, 0.175],
        [0.068, 0.17],
        [0.074, 0.135],
        [0, 0.135],
      ],
      12,
      mats.radomeTip
    )
  );
  const noseGimbal = new THREE.Group();
  noseGimbal.name = 'nose_eo_gimbal';
  noseGimbal.position.set(0, qMm(baseY + 0.16), qMm(0.94 * fS));
  noseGimbal.add(
    revolveProfile(
      'eo_turret_ball',
      [
        [0, 0.1],
        [0.085, 0.075],
        [0.105, 0],
        [0.085, -0.075],
        [0, -0.1],
      ],
      12,
      mats.radomeTip
    ),
    buildChamferBox('eo_optics_glass', [0.085, 0.055, 0.035], 0.008, mats.mfd, { pos: [0, -0.01, 0.095] })
  );
  chassisGroup.add(batteryPack, gpsMast, noseGimbal);

  // 2. Hinged Ventral Cargo Bay Drop-Ramp (`cargo_ramp`, `s1..s3` strips `5,6`, hinged at `s1` aft sill!)
  const rampHingePt = hull.point(1, 6);
  const rampPivot: [number, number, number] = [0, rampHingePt[1], rampHingePt[2]];
  const rampGroup = new THREE.Group();
  rampGroup.name = 'cargo_ramp';
  rampGroup.position.set(...rampPivot);
  rampGroup.add(
    extractHullPanel(
      hull,
      'cargo_ramp_door',
      [{ s0: 1, s1: 3, strips: HULL_STRIPS.BELLY_KEEL }],
      wallT,
      mats.ramp,
      rampPivot
    )
  );
  chassisGroup.add(rampGroup);
  registerPart(rampGroup, 14, [0, rampPivot[1], qMm(rampPivot[2] + 0.45 * fS)], true);
  joints.push({
    nodeName: 'cargo_ramp',
    connectedNodeName: 'Chassis',
    role: 'cargo_ramp',
    kind: 'revolute',
    axis: [1, 0, 0],
    limits: [-1.15, 0],
    stiffness: 55,
    damping: 10,
    massKg: 14,
    breakawayImpulseNs: 1800,
    colliderSize: [0.68, 0.08, qMm(0.96 * fS)],
  });

  // 3. Four Diagonal Outrigger Booms, Brushless Stator Cans, Annular Duct Shrouds, & 4 Counter-Rotating Rotors
  const armX = qMm(drawing.halfSpan * wS);
  const armZ = qMm(1.04 * fS);
  const rotorY = qMm(baseY + 0.56);
  const propRadius = qMm(0.64 * Math.min(wS, 1.28));

  const quadrants: {
    tag: string;
    sx: 1 | -1;
    sz: 1 | -1;
    invTorque: boolean;
  }[] = [
    { tag: 'fl', sx: 1, sz: 1, invTorque: false },
    { tag: 'fr', sx: -1, sz: 1, invTorque: true },
    { tag: 'rl', sx: 1, sz: -1, invTorque: true },
    { tag: 'rr', sx: -1, sz: -1, invTorque: false },
  ];

  for (const q of quadrants) {
    const mx = qMm(q.sx * armX);
    const mz = qMm(q.sz * armZ);
    const rootX = q.sx * 0.42;
    const rootZ = q.sz * 0.44 * fS;

    // Upper & lower carbon-truss boom tubes + motor pod nacelle
    const armGrp = new THREE.Group();
    armGrp.name = `quad_arm_${q.tag}`;
    armGrp.add(
      sweepTube(
        `arm_upper_${q.tag}`,
        [
          [rootX, baseY + 0.44, rootZ],
          [(rootX + mx) * 0.5, baseY + 0.47, (rootZ + mz) * 0.5],
          [mx, rotorY - 0.1, mz],
        ],
        0.032,
        5,
        8,
        mats.strut
      ),
      sweepTube(
        `arm_lower_${q.tag}`,
        [
          [rootX, baseY + 0.28, rootZ],
          [mx, rotorY - 0.16, mz],
        ],
        0.024,
        3,
        7,
        mats.chassis
      )
    );

    // Machined brushless motor stator can + LED navigation beacon
    const motorCan = revolveProfile(
      `motor_stator_${q.tag}`,
      [
        [0, 0.06],
        [0.125, 0.06],
        [0.135, 0.02],
        [0.135, -0.09],
        [0.105, -0.13],
        [0, -0.13],
      ],
      12,
      mats.engine,
      { pos: [mx, rotorY - 0.07, mz] }
    );
    const navPod = buildChamferBox(
      `arm_nav_${q.tag}`,
      [0.05, 0.045, 0.05],
      0.01,
      q.sx > 0 ? mats.navPort : mats.navStbd,
      { pos: [mx + q.sx * 0.06, rotorY - 0.18, mz + q.sz * 0.06] }
    );
    armGrp.add(motorCan, navPod);

    // Optional annular carbon ducted-fan shroud ring (`wingtipPods` toggle) — closed loop for outward normals
    if (loadout.wingtipPods) {
      const rIn = propRadius + 0.035;
      const rOut = rIn + 0.045;
      const duct = revolveProfile(
        `rotor_shroud_${q.tag}`,
        [
          [rIn, 0.085],
          [rOut, 0.065],
          [rOut + 0.01, 0],
          [rOut, -0.075],
          [rIn, -0.095],
          [rIn - 0.012, 0],
          [rIn, 0.085],
        ],
        18,
        mats.nacelle,
        { pos: [mx, rotorY - 0.01, mz] }
      );
      armGrp.add(duct);
    }

    chassisGroup.add(armGrp);
    registerPart(armGrp, 16, [qMm(mx * 0.72), qMm(baseY + 0.44), qMm(mz * 0.72)]);

    // Counter-rotating NACA rotor assembly
    const rotorName = `rotor_${q.tag}`;
    const rotorNode = buildArticulatedRotorAssembly({
      name: rotorName,
      bladeCount: Math.max(2, Math.min(6, loadout.rotorBladeCount)),
      radius: propRadius,
      chord: 0.125,
      mats,
      hasSwashplate: false,
      spinnerHeight: 0.085,
    });
    addThrusterNode(
      {
        name: rotorName,
        position: [mx, rotorY, mz],
        rotation: [0, 0, 0],
        maxThrust: Math.round(1450 * tScale),
        torqueRatio: 0.075,
        invertThrust: false,
        invertTorque: q.invTorque,
        spinVisual: true,
        boostMultiplier: boostMult,
        idleSpin: 26,
        roleTag: 'propeller',
      },
      rotorNode
    );
  }

  // 4. Optional Aft Auxiliary Cruise Pusher Thruster (`addRcsPods` toggle)
  if (loadout.addRcsPods) {
    const pusher = buildDeLavalBellNozzle({
      name: 'aux_pusher',
      exitRadius: 0.14,
      length: 0.28,
      mats,
      isRcs: true,
    });
    addThrusterNode(
      {
        name: 'aux_pusher',
        position: [0, qMm(baseY + 0.32), qMm(-0.96 * fS)],
        rotation: [Math.PI / 2, 0, 0],
        maxThrust: Math.round(1800 * tScale),
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: false,
        spinVisual: false,
        boostMultiplier: boostMult,
        roleTag: 'booster',
      },
      pusher
    );
  }

  // 5. Bowed Tubular Cargo Skids (pure skid landing gear — no wheels)
  for (const s of [1, -1] as const) {
    const skid = buildTubularSkidGear({
      name: `drone_skid_${s > 0 ? 'l' : 'r'}`,
      side: s,
      length: qMm(1.68 * fS),
      tubeRadius: 0.028,
      strutHeight: qMm(baseY + 0.1),
      inwardCant: 0.18,
      mats,
    });
    skid.position.set(qMm(s * 0.58 * wS), 0.02, 0);
    chassisGroup.add(skid);
  }

  addSocket('Socket_Payload_Bay', [0, qMm(baseY + 0.08), 0], 0xf59e0b);
  addSocket('Socket_Seat', [0, qMm(baseY + 0.42), qMm(0.18 * fS)], 0xe879f9);

  // Keep QuadFrame_Col bottom cleanly above hinged ventral cargo_ramp (yMax = baseY + 0.111)
  // and give the tubular skids dedicated low-profile runway contact colliders
  const chassisBoxSize: [number, number, number] = [qMm(2.15 * wS), 0.56, qMm(2.15 * fS)];
  const chassisBoxCenter: [number, number, number] = [0, qMm(baseY + 0.44), 0];
  chassisColliders.push(
    { name: 'QuadFrame_Col', size: chassisBoxSize, center: chassisBoxCenter },
    { name: 'DroneSkid_L_Col', size: [0.12, 0.08, qMm(1.56 * fS)], center: [qMm(0.58 * wS), 0.06, 0] },
    { name: 'DroneSkid_R_Col', size: [0.12, 0.08, qMm(1.56 * fS)], center: [qMm(-0.58 * wS), 0.06, 0] }
  );

  return {
    spanPoint: [armX, baseY + 0.32, armZ],
    nosePoint: [...hull.point(hull.stations.length - 1, 0)],
    chassisBoxSize,
    chassisBoxCenter,
    droneTune: {
      controlMode: 'VELOCITY',
      maxYawRate: 3.1,
      maxHorizSpeed: 30,
      maxVertSpeed: 13,
      maxTiltAngle: 0.58,
      airDragFactor: 0.14,
      TILT_P: 15.0,
      TILT_D: 3.2,
      YAW_VEL_P: 5.5,
      HORIZ_VEL_P: 1.45,
      VERT_VEL_P: 2.6,
    },
  };
}
