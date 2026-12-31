import { airframeDrawings } from "../drawings.ts";
import * as THREE from 'three';
import type { ArchetypeGeometryResult, VehicleBuildContext } from '../buildContext.ts';
import {
  buildAeroPodAssembly,
  buildAirfoilTailSurface,
  buildArticulatedRotorAssembly,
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
import { buildChamferBox, qMm, revolveProfile, sweepTube } from '@khr3/cad/mesh';

/**
 * STOL Utility Bush Plane — 9-station click-clack taildragger fuselage,
 * sculpted radial/flat-six cowl with cheek cooling scoops & chin carburetor intake,
 * flush wrap-around windshield & side skylight greenhouse, A-pillar hinged cabin doors,
 * high-camber NACA 2414 braced wing with nested trailing-edge STOL flaps (`flap_l`, `flap_r`),
 * jury-braced V-lift struts, airfoil empennage, sprung main landing gear + steerable tailwheel,
 * and breakaway under-wing bush pods.
 */
const drawing = airframeDrawings["prop-plane"];

export function buildPropPlaneArchetype(ctx: VehicleBuildContext): ArchetypeGeometryResult {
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

  const baseY = qMm(0.68 + liftY);
  const wallT = 0.018;

  // 9-station high-wing STOL taildragger fuselage (`z = -3.12 .. +2.34 * fS`)
  const stations: HullStationSpec[] = [
    // s0: Tailpost stern wedge
    {
      z: drawing.tail * fS,
      yBot: baseY + 0.34,
      yChineLow: baseY + 0.42,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.72,
      yCrown: baseY + 0.78,
      wBelly: 0.06,
      wChineLow: 0.09,
      wBelt: 0.11,
      wShoulder: 0.09,
      wCrown: 0.06,
    },
    // s1: Mid tailcone
    {
      z: -1.95 * fS,
      yBot: baseY + 0.24,
      yChineLow: baseY + 0.36,
      yBelt: baseY + 0.58,
      yShoulder: baseY + 0.86,
      yCrown: baseY + 0.96,
      wBelly: 0.18,
      wChineLow: 0.27,
      wBelt: 0.31,
      wShoulder: 0.26,
      wCrown: 0.18,
    },
    // s2: Aft baggage bulkhead
    {
      z: -0.92 * fS,
      yBot: baseY + 0.12,
      yChineLow: baseY + 0.28,
      yBelt: baseY + 0.62,
      yShoulder: baseY + 1.08,
      yCrown: baseY + 1.24,
      wBelly: 0.34,
      wChineLow: 0.48,
      wBelt: 0.54,
      wShoulder: 0.48,
      wCrown: 0.38,
    },
    // s3: Cabin door aft pillar (`B-pillar` & wing rear spar carry-through)
    {
      z: -0.18 * fS,
      yBot: baseY + 0.06,
      yChineLow: baseY + 0.24,
      yBelt: baseY + 0.64,
      yShoulder: baseY + 1.2,
      yCrown: baseY + 1.36,
      wBelly: 0.44,
      wChineLow: 0.58,
      wBelt: 0.64,
      wShoulder: 0.58,
      wCrown: 0.48,
    },
    // s4: Cabin door forward hinge pillar (`A-pillar` & wing front spar carry-through)
    {
      z: 0.84 * fS,
      yBot: baseY + 0.06,
      yChineLow: baseY + 0.24,
      yBelt: baseY + 0.64,
      yShoulder: baseY + 1.18,
      yCrown: baseY + 1.34,
      wBelly: 0.44,
      wChineLow: 0.58,
      wBelt: 0.64,
      wShoulder: 0.56,
      wCrown: 0.46,
    },
    // s5: Engine firewall / lowered base of sloped windshield for crisp forward pilot visibility
    {
      z: 1.42 * fS,
      yBot: baseY + 0.12,
      yChineLow: baseY + 0.27,
      yBelt: baseY + 0.59,
      yShoulder: baseY + 0.79,
      yCrown: baseY + 0.86,
      wBelly: 0.36,
      wChineLow: 0.5,
      wBelt: 0.56,
      wShoulder: 0.48,
      wCrown: 0.34,
    },
    // s6: Mid engine cowling (tightened smoothly toward nose spinner)
    {
      z: 1.98 * fS,
      yBot: baseY + 0.2,
      yChineLow: baseY + 0.32,
      yBelt: baseY + 0.56,
      yShoulder: baseY + 0.71,
      yCrown: baseY + 0.77,
      wBelly: 0.24,
      wChineLow: 0.36,
      wBelt: 0.41,
      wShoulder: 0.34,
      wCrown: 0.22,
    },
    // s7: Forward propeller spinner collar lip (`z = 2.34 * fS`, matched tightly to r = 0.21 spinner collar at y = baseY + 0.53)
    {
      z: drawing.nose * fS,
      yBot: baseY + 0.31,
      yChineLow: baseY + 0.39,
      yBelt: baseY + 0.53,
      yShoulder: baseY + 0.67,
      yCrown: baseY + 0.74,
      wBelly: 0.12,
      wChineLow: 0.19,
      wBelt: 0.22,
      wShoulder: 0.19,
      wCrown: 0.12,
    },
  ];

  const hull = buildIndexedCraftHull(stations);

  // 1. Aft Tailcone (`s0..s2` full wrap) + Cabin Lower Belly & Rear Quarter Windows
  const tailCone = extractHullPanel(
    hull,
    'fuselage_tailcone',
    [{ s0: 0, s1: 2, strips: HULL_STRIPS.ALL }],
    wallT,
    mats.aft
  );
  chassisGroup.add(tailCone);
  chassisGroup.add(buildHullStationBulkhead(hull, 'tailpost_cap', 0, false, 0.012, mats.aft));
  registerPart(tailCone, 115, [0, qMm(baseY + 0.62), qMm(-1.95 * fS)]);

  const cabinTub = extractHullPanel(
    hull,
    'cabin_lower_tub',
    [
      { s0: 2, s1: 3, strips: [3, 4, 5, 6, 7, 8] },
      { s0: 3, s1: 4, strips: HULL_STRIPS.LOWER_BELLY_ONLY },
      { s0: 4, s1: 5, strips: HULL_STRIPS.SIDES_AND_BELLY },
    ],
    wallT,
    mats.mid
  );
  // Wing carry-through roof spar deck (`s2..s4` upper deck)
  const cabinRoof = extractHullPanel(
    hull,
    'cabin_wing_roof',
    [{ s0: 2, s1: 4, strips: HULL_STRIPS.UPPER_DECK }],
    wallT,
    mats.fore
  );
  chassisGroup.add(cabinTub, cabinRoof);
  registerPart(cabinTub, 145, [0, qMm(baseY + 0.38), qMm(0.24 * fS)]);
  registerPart(cabinRoof, 58, [0, qMm(baseY + 1.28), qMm(0.32 * fS)]);

  // 2. Sculpted Engine Cowling (`s5..s7`) + Solid Engine & Tailcone Firewalls + Chin Scoop & Cheek Louvers
  const engineCowl = extractHullPanel(
    hull,
    'engine_cowling',
    [{ s0: 5, s1: 7, strips: HULL_STRIPS.ALL }],
    wallT,
    mats.nose
  );
  chassisGroup.add(engineCowl);
  chassisGroup.add(
    buildHullStationBulkhead(hull, 'engine_firewall', 5, false, 0.018, mats.chassis),
    buildHullStationBulkhead(hull, 'cabin_tail_firewall', 2, true, 0.018, mats.chassis),
    buildHullStationBulkhead(hull, 'cowl_intake_baffle', 7, true, 0.016, mats.engine)
  );

  // Spaced 5 mm forward of `s7` (`z = 2.340 * fS`) so `nose_spinner_collar` matches the tightened cowl ring cleanly
  const spinnerCollar = revolveProfile(
    'nose_spinner_collar',
    [
      [0, 0.03 * fS],
      [0.19, 0.03 * fS],
      [0.21, -0.03 * fS],
      [0, -0.03 * fS],
    ],
    14,
    mats.collar,
    { pos: [0, baseY + 0.53, 2.375 * fS], rotateX: Math.PI / 2 }
  );
  const chinScoop = buildChamferBox('cowl_chin_scoop', [0.22, 0.12, 0.44 * fS], 0.024, mats.intake, {
    pos: [0, baseY + 0.22, 1.92 * fS],
  });
  chassisGroup.add(spinnerCollar, chinScoop);
  for (const s of [1, -1] as const) {
    chassisGroup.add(
      buildChamferBox(`cowl_cheek_intake_${s > 0 ? 'l' : 'r'}`, [0.06, 0.09, 0.34 * fS], 0.016, mats.intake, {
        pos: [s * 0.445, baseY + 0.55, 1.86 * fS],
      }),
      sweepTube(
        `cowl_exhaust_${s > 0 ? 'l' : 'r'}`,
        [
          [s * 0.22, baseY + 0.22, 1.72 * fS],
          [s * 0.25, baseY + 0.04, 1.54 * fS],
          [s * 0.25, baseY - 0.02, 1.38 * fS],
        ],
        0.028,
        5,
        7,
        mats.bell
      )
    );
  }
  registerPart(engineCowl, 140, [0, qMm(baseY + 0.53), qMm(1.88 * fS)]);

  // 3. Flush Windshield (`s4..s5` upper deck) + Aft Quarter Windows (`s2..s3` strips `2` & `9`)
  const windshield = extractHullPanel(
    hull,
    'windshield_glass',
    [
      { s0: 4, s1: 5, strips: HULL_STRIPS.UPPER_DECK },
      { s0: 2, s1: 3, strips: [2, 9] },
    ],
    0.008,
    mats.glass
  );
  chassisGroup.add(windshield);

  // 4. Hinged Left & Right Bush Cabin Doors (`door_fl`, `door_fr`, `s3..s4` strips `2,3` & `8,9`)
  for (const s of [1, -1] as const) {
    const dName = s > 0 ? 'door_fl' : 'door_fr';
    const hPt = hull.point(4, s > 0 ? 3 : 9);
    const doorPivot: [number, number, number] = [hPt[0], hPt[1], hPt[2]];
    const dGrp = new THREE.Group();
    dGrp.name = dName;
    dGrp.position.set(...doorPivot);

    dGrp.add(
      extractHullPanel(hull, `${dName}_panel`, [{ s0: 3, s1: 4, strips: s > 0 ? [3] : [8] }], wallT, mats.door, doorPivot),
      extractHullPanel(hull, `${dName}_glass`, [{ s0: 3, s1: 4, strips: s > 0 ? [2] : [9] }], 0.008, mats.glass, doorPivot)
    );
    chassisGroup.add(dGrp);
    registerPart(dGrp, 19, [doorPivot[0], doorPivot[1], qMm(doorPivot[2] - 0.48 * fS)], true);

    joints.push({
      nodeName: dName,
      connectedNodeName: 'Chassis',
      role: s > 0 ? 'door_fl' : 'door_fr',
      kind: 'revolute',
      axis: [0, 1, 0],
      limits: s > 0 ? [-1.15, 0] : [0, 1.15],
      stiffness: 65,
      damping: 12,
      massKg: 19,
      breakawayImpulseNs: 2400,
      colliderSize: [0.12, 0.92, qMm(0.98 * fS)],
    });
  }

  // 5. High-Mounted Cambered NACA 2414 STOL Wings + Integral Trailing-Edge Flaps + V-Braced Lift Struts
  const halfSpan = qMm(drawing.halfSpan * wS);
  const wingRootY = qMm(baseY + 1.24);
  const wingRootZ = qMm(0.34 * fS);

  for (const s of [1, -1] as const) {
    const sideTag = s > 0 ? 'l' : 'r';
    const flapName = s > 0 ? 'flap_l' : 'flap_r';
    const builtWing = buildNacaWingWithNestedFlap({
      wingName: `main_wing_${sideTag}`,
      flapName,
      side: s,
      rootOriginWorld: [qMm(s * 0.44), wingRootY, wingRootZ],
      stationsLocal: [
        { x: 0, y: 0, zLead: 0.72 * fS, zTrail: -0.66 * fS, thicknessRatio: 0.14 },
        { x: s * (halfSpan * 0.14), y: 0.02, zLead: 0.72 * fS, zTrail: -0.66 * fS, thicknessRatio: 0.14 },
        { x: s * (halfSpan * 0.68), y: 0.09, zLead: 0.68 * fS, zTrail: -0.6 * fS, thicknessRatio: 0.13 },
        { x: s * (halfSpan - 0.44), y: 0.14, zLead: 0.56 * fS, zTrail: -0.44 * fS, thicknessRatio: 0.11 },
      ],
      camberM: 0.028,
      camberP: 0.4,
      mats,
    });

    chassisGroup.add(builtWing.wingGroup, builtWing.flapGroup);
    registerPart(builtWing.wingGroup, 62, [qMm(s * halfSpan * 0.48), qMm(wingRootY + 0.06), wingRootZ]);
    registerPart(builtWing.flapGroup, 14, builtWing.flapPivotWorld, true);

    joints.push({
      nodeName: flapName,
      connectedNodeName: 'Chassis',
      role: s > 0 ? 'flap_l' : 'flap_r',
      kind: 'revolute',
      axis: builtWing.flapHingeAxis,
      limits: [-0.62, 0.35],
      stiffness: 95,
      damping: 16,
      massKg: 14,
      breakawayImpulseNs: 2800,
      colliderSize: builtWing.flapApproxSize,
    });

    // Twin V-braced streamline wing lift struts anchored at forward station-4 lower chine clevis (clearing open doors)
    const clevisPt = hull.point(4, s > 0 ? 4 : 8);
    const strutRoot: [number, number, number] = [qMm(clevisPt[0]), qMm(clevisPt[1] + 0.02), qMm(clevisPt[2])];
    const strutFwdAttach: [number, number, number] = [qMm(s * (0.44 + halfSpan * 0.48)), qMm(wingRootY + 0.03), qMm(wingRootZ + 0.34 * fS)];
    const strutAftAttach: [number, number, number] = [qMm(s * (0.44 + halfSpan * 0.48)), qMm(wingRootY + 0.02), qMm(wingRootZ - 0.24 * fS)];
    chassisGroup.add(
      sweepTube(`wing_strut_fwd_${sideTag}`, [strutRoot, strutFwdAttach], 0.026, 4, 8, mats.strut),
      sweepTube(`wing_strut_aft_${sideTag}`, [strutRoot, strutAftAttach], 0.022, 4, 8, mats.strut),
      sweepTube(
        `wing_jury_strut_${sideTag}`,
        [
          [
            (strutRoot[0] + strutFwdAttach[0]) * 0.55,
            (strutRoot[1] + strutFwdAttach[1]) * 0.55,
            (strutRoot[2] + strutFwdAttach[2]) * 0.55,
          ],
          [
            (strutRoot[0] + strutFwdAttach[0]) * 0.55,
            wingRootY + 0.01,
            wingRootZ + 0.06 * fS,
          ],
        ],
        0.014,
        2,
        6,
        mats.strut
      )
    );

    // Optional Under-Wing Bush Drop-Tank / Cargo Pods (`wingtipPods` toggle)
    const pylonSocket = s > 0 ? 'Socket_Pylon_L' : 'Socket_Pylon_R';
    const pylonPos: [number, number, number] = [qMm(s * (0.44 + halfSpan * 0.42)), qMm(wingRootY - 0.24), qMm(wingRootZ + 0.04 * fS)];
    addSocket(pylonSocket, pylonPos, 0x38bdf8);
    if (loadout.wingtipPods) {
      const podName = `wing_pod_${sideTag}`;
      const podGrp = buildAeroPodAssembly({
        name: podName,
        radius: 0.15,
        length: 1.18,
        strutHeight: 0.12,
        mats,
      });
      podGrp.position.set(...pylonPos);
      chassisGroup.add(podGrp);
      registerPart(podGrp, 24, pylonPos, true);
      joints.push({
        nodeName: podName,
        connectedNodeName: 'Chassis',
        role: 'bumper',
        kind: 'fixed',
        axis: [0, 1, 0],
        limits: [0, 0],
        stiffness: 0,
        damping: 0,
        massKg: 24,
        breakawayImpulseNs: 1600,
        colliderSize: [0.32, 0.34, 1.18],
      });
    } else {
      vacantSockets.push({ name: pylonSocket, position: pylonPos, size: [0.32, 0.34, 1.18] });
    }
  }

  // 6. Airfoil Tail Empennage (Dorsal Fillet + Swept Vertical Fin + Left/Right Horizontal Stabilizers)
  const vFin = buildAirfoilTailSurface({
    name: 'tail_vfin',
    vertical: true,
    span: 1.24,
    rootChord: 1.08 * fS,
    tipChord: 0.54 * fS,
    sweepBack: 0.46 * fS,
    mat: mats.fin,
    tipMat: mats.wingTip,
  });
  vFin.position.set(0, qMm(baseY + 0.72), qMm(-2.72 * fS));
  chassisGroup.add(vFin);

  for (const s of [1, -1] as const) {
    const hStab = buildAirfoilTailSurface({
      name: `tail_hstab_${s > 0 ? 'l' : 'r'}`,
      vertical: false,
      span: s * 1.44 * wS,
      rootChord: 0.84 * fS,
      tipChord: 0.52 * fS,
      sweepBack: 0.24 * fS,
      mat: mats.fin,
      tipMat: mats.wingTip,
    });
    hStab.position.set(qMm(s * 0.08), qMm(baseY + 0.68), qMm(-2.76 * fS));
    chassisGroup.add(hStab);
  }

  // 7. Taildragger Bush Landing Gear (Main Sprung Oleo Legs + Balloon Bush Wheels + Steerable Tailwheel)
  if (loadout.landingGear) {
    const mainWheelR = Math.max(0.05, qMm(loadout.wheelPuck.radius * 1.18));
    const tailWheelR = Math.max(0.05, qMm(loadout.wheelPuck.radius * 0.55));
    for (const s of [1, -1] as const) {
      const wx = qMm(s * 1.12 * wS);
      const wz = qMm(0.76 * fS);
      chassisGroup.add(
        buildOleoGearStrut({
          name: `main_gear_leg_${s > 0 ? 'l' : 'r'}`,
          topWorld: [qMm(s * 0.46), qMm(baseY + 0.14), qMm(0.68 * fS)],
          axleWorld: [wx, mainWheelR, wz],
          mats,
        })
      );
      addGearWheel(s > 0 ? 'wheel_fl' : 'wheel_fr', wx, mainWheelR, wz, false, true, 1.18);
    }
    chassisGroup.add(
      sweepTube(
        'tailwheel_spring_leaf',
        [
          [0, baseY + 0.34, -2.92 * fS],
          [0, tailWheelR + 0.06, -3.14 * fS],
          [0, tailWheelR, -3.22 * fS],
        ],
        0.022,
        5,
        6,
        mats.strut
      )
    );
    addGearWheel('wheel_tail', 0, tailWheelR, -3.22 * fS, true, false, 0.55);
  }

  // 8. Dual-Seat Bush Cabin Interior — raised & scooted forward atop a steep stepped riser on a flat deck, plus rear expedition cargo pack
  buildDetailedCockpit({
    chassisGroup,
    xSeat: 0.24,
    ySeat: baseY + 0.395,
    zSeat: 0.42 * fS,
    dual: true,
    seatStyle: loadout.seatStyle,
    mats,
    registerPart,
    addSocket,
    seatRiserHeight: 0.19,
    floorLength: qMm(1.82 * fS),
    floorZOffset: qMm(-0.22 * fS),
    dashYOffset: -0.07,
    dashZOffset: -0.04,
    omitAftBulkhead: true,
  });

  // Rear expedition cargo crate & avionics battery pack seated on the flat aft cabin deck in front of `cabin_tail_firewall`
  const cargoDeckY = qMm(baseY + 0.194);
  const cargoGrp = new THREE.Group();
  cargoGrp.name = 'cabin_aft_cargo';
  cargoGrp.position.set(0, cargoDeckY, qMm(-0.42 * fS));
  cargoGrp.add(
    buildChamferBox('aft_cargo_crate', [0.56, 0.24, 0.36 * fS], 0.02, mats.spine, { pos: [-0.08, 0.12, 0] }),
    buildChamferBox('aft_avionics_pack', [0.22, 0.18, 0.28 * fS], 0.016, mats.hub, { pos: [0.3, 0.09, -0.02 * fS] })
  );
  chassisGroup.add(cargoGrp);
  registerPart(cargoGrp, 20, [0, qMm(cargoDeckY + 0.12), qMm(-0.42 * fS)]);

  // 9. Nose Constant-Speed Tractor Propeller (`nose_prop`, aligned to lowered/tightened spinner collar at `y = baseY + 0.53`)
  const noseProp = buildArticulatedRotorAssembly({
    name: 'nose_prop',
    bladeCount: Math.max(2, Math.min(5, loadout.rotorBladeCount)),
    radius: 1.08,
    chord: 0.16,
    mats,
    hasSwashplate: false,
    spinnerHeight: 0.32,
  });
  addThrusterNode(
    {
      name: 'nose_prop',
      position: [0, qMm(baseY + 0.53), qMm(2.485 * fS)],
      rotation: [Math.PI / 2, 0, 0],
      maxThrust: Math.round(7800 * tScale),
      torqueRatio: 0.03,
      invertThrust: false,
      invertTorque: false,
      spinVisual: true,
      boostMultiplier: boostMult,
      idleSpin: 22,
      roleTag: 'propeller',
    },
    noseProp
  );

  // Keep BushFuselage_Col inboard of hinged door_fl/door_fr (x = ±0.536),
  // and BushWing_Col forward of trailing-edge flap_l/flap_r (zMax = 0.114*fS) & above under-wing pods (yMax = wingRootY - 0.023)
  const chassisBoxSize: [number, number, number] = [0.98, 1.32, qMm(5.3 * fS)];
  const chassisBoxCenter: [number, number, number] = [0, qMm(baseY + 0.68), qMm(-0.35 * fS)];
  chassisColliders.push(
    { name: 'BushFuselage_Col', size: chassisBoxSize, center: chassisBoxCenter },
    { name: 'BushWing_Col', size: [qMm(halfSpan * 1.9), 0.14, qMm(0.82 * fS)], center: [0, qMm(wingRootY + 0.1), qMm(0.61 * fS)] }
  );
  const aeroCenter: [number, number, number] = [0, qMm(wingRootY), qMm(0.06 * fS)];

  return {
    spanPoint: [halfSpan, wingRootY + 0.14, wingRootZ],
    nosePoint: [...hull.point(hull.stations.length - 1, 0)],
    chassisBoxSize,
    chassisBoxCenter,
    aeroCenter,
    flightTune: {
      ...spec.flightTune,
      wingArea: qMm((spec.flightTune?.wingArea ?? 16.8) * wS * fS),
    },
  };
}
