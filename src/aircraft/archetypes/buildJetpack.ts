import * as THREE from 'three';
import type { ArchetypeGeometryResult, VehicleBuildContext } from '../cad/buildContext.ts';
import { buildDeLavalBellNozzle } from '../cad/cadAeroParts.ts';
import {
  buildHullStationBulkhead,
  buildIndexedCraftHull,
  extractHullPanel,
  HULL_STRIPS,
  type HullStationSpec,
} from '../cad/cadHull.ts';
import { buildChamferBox, qMm, revolveProfile, sweepTube } from '../cad/cadOps.ts';

/**
 * Twin-Bell Vector Jetpack — 4-station interlocking dorsal carapace & avionics hood +
 * twin revolved dome-ended cryogenic propellant cylinders with forged saddle straps & feed manifolds +
 * compact lower thermal bumper pads + hinged pilot control yokes + 2 gimbaled de Laval rocket bells + 6 attitude RCS pods.
 */
export function buildJetpackArchetype(ctx: VehicleBuildContext): ArchetypeGeometryResult {
  const {
    spec,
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

  const baseY = qMm(0.16 + liftY);
  const wallT = 0.014;

  const stations: HullStationSpec[] = [
    // s0: Aft twin-tank shroud carapace
    {
      z: -0.25 * fS,
      yBot: baseY + 0.14,
      yChineLow: baseY + 0.28,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.88,
      yCrown: baseY + 1.04,
      wBelly: 0.2 * wS,
      wChineLow: 0.29 * wS,
      wBelt: 0.33 * wS,
      wShoulder: 0.31 * wS,
      wCrown: 0.22 * wS,
    },
    // s1: Mid turbopump manifold core
    {
      z: -0.1 * fS,
      yBot: baseY + 0.12,
      yChineLow: baseY + 0.26,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.92,
      yCrown: baseY + 1.08,
      wBelly: 0.24 * wS,
      wChineLow: 0.33 * wS,
      wBelt: 0.37 * wS,
      wShoulder: 0.34 * wS,
      wCrown: 0.25 * wS,
    },
    // s2: Pilot backplate spine
    {
      z: 0.08 * fS,
      yBot: baseY + 0.12,
      yChineLow: baseY + 0.26,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.9,
      yCrown: baseY + 1.05,
      wBelly: 0.23 * wS,
      wChineLow: 0.3 * wS,
      wBelt: 0.32 * wS,
      wShoulder: 0.3 * wS,
      wCrown: 0.22 * wS,
    },
    // s3: Contoured pilot lumbar & shoulder harness plate
    {
      z: 0.15 * fS,
      yBot: baseY + 0.14,
      yChineLow: baseY + 0.28,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.86,
      yCrown: baseY + 0.98,
      wBelly: 0.18 * wS,
      wChineLow: 0.25 * wS,
      wBelt: 0.27 * wS,
      wShoulder: 0.25 * wS,
      wCrown: 0.17 * wS,
    },
  ];

  const hull = buildIndexedCraftHull(stations);

  // 1. Interlocking Dorsal Armor Carapace (`jetpack_backplate`) + Upper Avionics Cowl (`jetpack_cowl`)
  const backplate = extractHullPanel(
    hull,
    'jetpack_backplate',
    [{ s0: 0, s1: 3, strips: HULL_STRIPS.SIDES_AND_BELLY }],
    wallT,
    mats.chassis
  );
  chassisGroup.add(backplate);
  chassisGroup.add(buildHullStationBulkhead(hull, 'jetpack_aft_plate', 0, false, 0.012, mats.spine));
  chassisGroup.add(buildHullStationBulkhead(hull, 'jetpack_harness_pad', 3, true, 0.014, mats.bolster));
  registerPart(backplate, 52, [0, qMm(baseY + 0.52), qMm(-0.04 * fS)]);

  const cowl = extractHullPanel(
    hull,
    'jetpack_cowl',
    [{ s0: 0, s1: 3, strips: HULL_STRIPS.UPPER_DECK }],
    wallT,
    mats.nose
  );
  chassisGroup.add(cowl);
  registerPart(cowl, 16, [0, qMm(baseY + 0.96), qMm(-0.04 * fS)]);

  for (const s of [1, -1] as const) {
    chassisGroup.add(
      sweepTube(
        `shoulder_arch_${s > 0 ? 'l' : 'r'}`,
        [
          [s * 0.18 * wS, baseY + 0.92, 0.12 * fS],
          [s * 0.2 * wS, baseY + 0.98, 0.24 * fS],
          [s * 0.18 * wS, baseY + 0.78, 0.3 * fS],
          [s * 0.17 * wS, baseY + 0.62, 0.2 * fS],
        ],
        0.028,
        8,
        7,
        mats.bolster
      )
    );
  }
  chassisGroup.add(
    buildChamferBox('jetpack_telemetry_bar', [0.22 * wS, 0.045, 0.03], 0.008, mats.mfd, {
      pos: [0, baseY + 0.96, -0.26 * fS],
    })
  );

  // 2. Twin Revolved Cryogenic Propellant Cylinders (`cryo_tank_l/r`), Saddle Clamps, Turbopump & Feed Pipes
  const tankR = 0.135 * wS;
  for (const s of [1, -1] as const) {
    const sideTag = s > 0 ? 'l' : 'r';
    const tx = s * 0.2 * wS;
    const tz = -0.14 * fS;
    const tankMesh = revolveProfile(
      `cryo_tank_${sideTag}`,
      [
        [0, 0.44],
        [tankR * 0.55, 0.42],
        [tankR * 0.9, 0.36],
        [tankR, 0.28],
        [tankR, -0.28],
        [tankR * 0.9, -0.36],
        [tankR * 0.55, -0.42],
        [0, -0.44],
      ],
      14,
      mats.tank,
      { pos: [tx, baseY + 0.54, tz] }
    );
    chassisGroup.add(tankMesh);

    for (const cy of [baseY + 0.74, baseY + 0.34]) {
      chassisGroup.add(
        revolveProfile(
          `tank_band_${sideTag}_${Math.round(cy * 100)}`,
          [
            [tankR * 0.98, 0.024],
            [tankR * 1.07, 0.024],
            [tankR * 1.07, -0.024],
            [tankR * 0.98, -0.024],
            [tankR * 0.98, 0.024],
          ],
          14,
          mats.collar,
          { pos: [tx, cy, tz] }
        )
      );
    }

    const outX = s * 0.42 * wS;
    chassisGroup.add(
      sweepTube(
        `cryo_feed_${sideTag}`,
        [
          [tx, baseY + 0.14, tz],
          [s * 0.28 * wS, baseY + 0.18, tz],
          [outX, baseY + 0.36, tz],
        ],
        0.024,
        7,
        7,
        mats.chrome
      )
    );
    chassisGroup.add(
      buildChamferBox(`thruster_outrigger_${sideTag}`, [0.22 * wS, 0.09, 0.14], 0.018, mats.strut, {
        pos: [s * 0.32 * wS, baseY + 0.42, tz],
        rot: [0, 0, -s * 0.24],
      })
    );
    // Compact ventral thermal bumper pad tucked cleanly beneath each propellant cylinder (no wheels or stand)
    chassisGroup.add(
      buildChamferBox(`tank_bumper_pad_${sideTag}`, [0.14 * wS, 0.05, 0.18], 0.012, mats.chassis, {
        pos: [tx, qMm(baseY + 0.05), tz],
      })
    );
  }

  const pump = revolveProfile(
    'engine',
    [
      [0, 0.18],
      [0.085, 0.16],
      [0.095, 0],
      [0.075, -0.16],
      [0, -0.18],
    ],
    12,
    mats.engine,
    { pos: [0, baseY + 0.44, -0.24 * fS] }
  );
  chassisGroup.add(pump);

  // 3. Hinged Left & Right Pilot Control Arms (`door_fl`, `door_fr`) with Forearm Pads & Trigger Grips
  for (const s of [1, -1] as const) {
    const aName = s > 0 ? 'door_fl' : 'door_fr';
    const arm = new THREE.Group();
    arm.name = aName;
    arm.position.set(qMm(s * 0.31 * wS), qMm(baseY + 0.62), qMm(0.14 * fS));

    arm.add(
      sweepTube(
        `${aName}_boom`,
        [
          [0, 0, 0],
          [s * 0.02, -0.02, 0.22],
          [0, 0, 0.44],
        ],
        0.022,
        6,
        7,
        mats.canopyFrame
      )
    );
    arm.add(
      buildChamferBox(`${aName}_armrest`, [0.09, 0.028, 0.18], 0.008, mats.bolster, {
        pos: [0, 0.022, 0.2],
      })
    );
    arm.add(
      sweepTube(
        `${aName}_grip`,
        [
          [0, 0.01, 0.43],
          [0, 0.08, 0.45],
          [0, 0.14, 0.44],
        ],
        0.018,
        5,
        7,
        mats.stick
      )
    );
    arm.add(
      buildChamferBox(`${aName}_hud_mini`, [0.07, 0.045, 0.018], 0.004, mats.mfd, {
        pos: [-s * 0.03, 0.08, 0.39],
        rot: [-0.35, 0, 0],
      })
    );

    chassisGroup.add(arm);
    registerPart(arm, 6, [arm.position.x, arm.position.y, qMm(arm.position.z + 0.22)], true);
    joints.push({
      nodeName: aName,
      connectedNodeName: 'Chassis',
      role: s > 0 ? 'door_fl' : 'door_fr',
      kind: 'revolute',
      axis: [1, 0, 0],
      limits: [-0.65, 0.35],
      stiffness: 60,
      damping: 12,
      massKg: 6,
      breakawayImpulseNs: 1200,
      colliderSize: [0.1, 0.14, 0.46],
    });
    addSocket(s > 0 ? 'IK_Hand_Yoke_L' : 'IK_Hand_Yoke_R', [qMm(s * 0.31 * wS), qMm(baseY + 0.7), qMm(0.58 * fS)], 0x38bdf8);
  }

  addSocket('Socket_Seat', [0, qMm(baseY + 0.48), qMm(0.24 * fS)], 0xe879f9);
  addSocket('IK_Hips_Pilot', [0, qMm(baseY + 0.48), qMm(0.24 * fS)], 0xe879f9);
  addSocket('Socket_Exit', [0.85, qMm(baseY + 0.3), qMm(0.24 * fS)], 0x4ade80);

  // 4. Twin De Laval Main Lift/Cruise Rocket Bells + 6 Attitude RCS Bells
  for (const s of [1, -1] as const) {
    const bName = s > 0 ? 'jetpack_bell_l' : 'jetpack_bell_r';
    const bell = buildDeLavalBellNozzle({
      name: bName,
      exitRadius: 0.15,
      length: 0.32,
      mats,
    });
    addThrusterNode(
      {
        name: bName,
        position: [qMm(s * 0.42 * wS), qMm(baseY + 0.36), qMm(-0.14 * fS)],
        rotation: [0.12, 0, -s * 0.08],
        maxThrust: Math.round(1400 * tScale),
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

  const jpRcs: [string, [number, number, number], [number, number, number]][] = [
    ['jp_aft_push', [0, baseY + 0.72, -0.28 * fS], [Math.PI / 2, 0, 0]],
    ['jp_fore_retro', [0, baseY + 0.92, 0.16 * fS], [-Math.PI / 2, 0, 0]],
    ['jp_yaw_l', [-0.34 * wS, baseY + 0.86, -0.16 * fS], [0, 0, -Math.PI / 2]],
    ['jp_yaw_r', [0.34 * wS, baseY + 0.86, -0.16 * fS], [0, 0, Math.PI / 2]],
    ['jp_pitch_f', [0, baseY + 0.24, 0.28 * fS], [0, 0, 0]],
    ['jp_pitch_r', [0, baseY + 0.24, -0.34 * fS], [0, 0, 0]],
  ];
  for (const [rName, rPos, rRot] of jpRcs) {
    const pod = buildDeLavalBellNozzle({
      name: rName,
      exitRadius: 0.052,
      length: 0.11,
      mats,
      isRcs: true,
    });
    addThrusterNode(
      {
        name: rName,
        position: [qMm(rPos[0]), qMm(rPos[1]), qMm(rPos[2])],
        rotation: rRot,
        maxThrust: Math.round(520 * tScale),
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: false,
        spinVisual: false,
        boostMultiplier: 1.35,
        roleTag: 'rcs',
      },
      pod
    );
  }

  // Keep Jetpack_Col cleanly aft of hinged pilot control arms door_fl/door_fr (zMin = 0.142 * fS)
  const chassisBoxSize: [number, number, number] = [qMm(0.82 * wS), 0.96, qMm(0.4 * fS)];
  const chassisBoxCenter: [number, number, number] = [0, qMm(baseY + 0.5), qMm(-0.1 * fS)];
  chassisColliders.push({ name: 'Jetpack_Col', size: chassisBoxSize, center: chassisBoxCenter });

  return {
    chassisBoxSize,
    chassisBoxCenter,
    droneTune: {
      controlMode: 'VELOCITY',
      maxYawRate: 3.0,
      maxHorizSpeed: 28,
      maxVertSpeed: 12,
      maxTiltAngle: 0.65,
      airDragFactor: 0.18,
      TILT_P: 15,
      TILT_D: 3.2,
      YAW_VEL_P: 4.5,
      HORIZ_VEL_P: 1.4,
      VERT_VEL_P: 2.5,
    },
    flightTune: { ...spec.flightTune },
  };
}
