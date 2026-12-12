import * as THREE from 'three';
import {
  boxPart,
  filletedPlate,
  loftSections,
} from '../cad';
import {
  buildBenchSeatPart,
  buildBucketSeatPart,
  buildControlLeverPart,
  buildSteeringWheelPart,
} from '../../cad/cockpitParts';
import { VEHICLE_GAUGE } from '../vehicleSpecs';
import type { VehicleBuildContext } from './buildContext';

/**
 * Builds the cabin interior using Kolmo's shared CAD cockpit parts:
 * surface-inset dashboard, rearview mirror, shared steering wheel, pedals,
 * shared control lever (shifter), and shared bucket/bench seats with KHR IK anchors.
 */
export function buildInteriorAssembly(ctx: VehicleBuildContext): void {
  const {
    loadout, grid, surface, mats, flatShading, chassisGroup, ikDots,
    floorT, floorInnerTopY, wallT, firewallCabFaceZ, isPickup,
    registerPart, makeSocket,
  } = ctx;
  const { W, floorY, beltY, roofY, zRoofFront, zCabBack, xWellIn } = grid;

  const dashMat = mats.panel('interior_dash');
  const seatMat = mats.panel('interior_seat');
  const steerMat = mats.panel('interior_wheel');

  // Surface-conforming Dashboard (strictly inset inside `safeInteriorHalfW` so zero shards poke through A-pillars)
  const dashDepth = VEHICLE_GAUGE.dashboardDepthM;
  const dashHeight = VEHICLE_GAUGE.dashboardHeightM;
  const dashZFront = firewallCabFaceZ - 0.008;
  const dashZRear = dashZFront - dashDepth;
  const dashZ = (dashZFront + dashZRear) * 0.5;
  const dashYBot = beltY - dashHeight;
  const dashYTop = beltY - wallT - 0.015;
  const dashY = (dashYBot + dashYTop) * 0.5;
  const dashClear = wallT + 0.022;

  const dash = loftSections(
    'dashboard',
    {
      z: dashZRear,
      yBot: dashYBot + 0.02,
      yTop: dashYTop - 0.01,
      halfWBot: surface.safeInteriorHalfW(dashZRear, dashYBot + 0.02, dashClear) * 0.96,
      halfWTop: surface.safeInteriorHalfW(dashZRear, dashYTop - 0.01, dashClear) * 0.92,
    },
    {
      z: dashZFront,
      yBot: dashYBot,
      yTop: dashYTop,
      halfWBot: surface.safeInteriorHalfW(dashZFront, dashYBot, dashClear),
      halfWTop: surface.safeInteriorHalfW(dashZFront, dashYTop, dashClear) * 0.96,
    },
    dashMat,
    flatShading,
  );
  chassisGroup.add(dash);
  registerPart('dashboard', dash, 14, [0, dashY, dashZ]);

  // Sleek contoured Rearview Mirror
  const rv = new THREE.Group();
  rv.name = 'mirror_rearview';
  const rvDrop = 0.085;
  rv.position.set(0, roofY - rvDrop, zRoofFront - 0.045);
  const rvHousingH = 0.048;
  const rvStemBot = rvHousingH * 0.45;
  const rvStemTop = rvDrop - wallT;
  const rvStemH = Math.max(0.02, rvStemTop - rvStemBot);
  rv.add(
    filletedPlate('mirror_rearview_body', [0.195, rvHousingH, 0.020], [0, 0, 0], mats.trim, 0.34, flatShading),
    filletedPlate('mirror_rearview_plane', [0.180, rvHousingH * 0.80, 0.005], [0, 0, -0.011], mats.mirror, 0.32, false),
    boxPart('mirror_rearview_stem', [0.011, rvStemH, 0.011], [0, rvStemBot + rvStemH * 0.5, 0.004], mats.trim, flatShading),
    filletedPlate('mirror_rearview_mount', [0.036, 0.008, 0.028], [0, rvStemTop - 0.004, 0.006], mats.trim, 0.3, flatShading),
  );
  chassisGroup.add(rv);
  registerPart('mirror_rearview', rv, 0.3, [0, roofY - rvDrop, zRoofFront - 0.045]);

  // Shared CAD Steering Wheel + Column + Hand IK
  const driverX = Math.min(W * 0.21, Math.max(0.16, xWellIn - 0.16));
  const steerZ = dashZ - 0.2;
  const steerY = beltY - 0.04;
  const steerBuilt = buildSteeringWheelPart({
    name: 'steering_wheel',
    position: [driverX, steerY, steerZ],
    tiltX: 0.38,
    radius: 0.16,
    tubeRadius: 0.022,
    columnLength: 0.22,
    spokes: 2,
    rimMaterial: steerMat,
    spokeMaterial: dashMat,
    columnMaterial: mats.trim,
    flatShading,
  });
  chassisGroup.add(steerBuilt.group);
  registerPart('steering_wheel', steerBuilt.group, 2.5, [driverX, steerY, steerZ]);
  ikDots.push(
    { name: 'IK_Hand_Steer_L', position: steerBuilt.leftHandWorldOffset, color: 0x38bdf8 },
    { name: 'IK_Hand_Steer_R', position: steerBuilt.rightHandWorldOffset, color: 0x38bdf8 },
  );

  // Driver Pedals + Foot IK
  const pedalZ = dashZ - 0.04;
  const pedalY = floorInnerTopY + 0.08;
  const pedalMountY = Math.max(pedalY + 0.12, dashY - dashHeight * 0.45);
  const pedalMountZ = firewallCabFaceZ - 0.03;
  const pedals = new THREE.Group();
  pedals.name = 'pedals';
  const addPedalAssembly = (name: string, px: number, py: number, pz: number, w: number, h: number) => {
    const pad = boxPart(name, [w, h, 0.018], [px, py, pz], mats.trim, flatShading);
    pad.rotation.x = -0.45;
    const dy = pedalMountY - py;
    const dz = pedalMountZ - pz;
    const armLen = Math.hypot(dy, dz);
    const arm = boxPart(`${name}_arm`, [0.014, armLen, 0.014], [px, (py + pedalMountY) * 0.5, (pz + pedalMountZ) * 0.5], mats.trim, flatShading);
    arm.rotation.x = Math.atan2(dz, dy);
    pedals.add(pad, arm);
  };
  addPedalAssembly('pedal_throttle', driverX - 0.075, pedalY, pedalZ, 0.055, 0.11);
  addPedalAssembly('pedal_brake', driverX + 0.045, pedalY + 0.015, pedalZ - 0.015, 0.085, 0.075);
  pedals.add(
    boxPart('pedal_bracket', [0.18, 0.024, 0.04], [driverX - 0.015, pedalMountY, pedalMountZ], mats.trim, flatShading),
    makeSocket('IK_Foot_R', [driverX - 0.075, pedalY, pedalZ - 0.02]),
    makeSocket('IK_Foot_L', [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03]),
  );
  chassisGroup.add(pedals);
  registerPart('pedals', pedals, 1.5, [driverX, pedalY, pedalZ]);
  ikDots.push(
    { name: 'IK_Foot_R', position: [driverX - 0.075, pedalY, pedalZ - 0.02], color: 0x4ade80 },
    { name: 'IK_Foot_L', position: [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03], color: 0x4ade80 },
  );

  // Shared CAD Control Lever (Shifter) + Hand IK
  const shifterZ = dashZ - 0.28;
  const shifterBaseY = floorY + floorT;
  const shifterPivot = buildControlLeverPart({
    name: 'shifter',
    socketName: 'IK_Hand_Shifter',
    position: [0, shifterBaseY, shifterZ],
    shaftHeight: 0.32,
    baseMaterial: dashMat,
    shaftMaterial: mats.trim,
    knobMaterial: steerMat,
    flatShading,
  });
  chassisGroup.add(shifterPivot);
  registerPart('shifter', shifterPivot, 1.2, [0, shifterBaseY + 0.2, shifterZ]);
  ikDots.push({ name: 'IK_Hand_Shifter', position: [0, shifterBaseY + 0.38, shifterZ], color: 0xf59e0b });

  // Shared CAD Front & Optional Rear Seats + Hip IK
  const seatZ = Math.min(dashZ - 0.4, Math.max(zCabBack + 0.28, dashZ - 0.6));
  const seatSpanW = Math.min(W - 0.4, xWellIn * 1.92);
  const seatY = floorY + 0.18;
  const cushionH = VEHICLE_GAUGE.seatCushionThicknessM;
  const cushionD = VEHICLE_GAUGE.seatCushionDepthM;
  const pedestalFloorY = floorY + floorT;
  const maxHeadRoom = Math.max(0.34, roofY - 0.09 - seatY);
  const backH = Math.min(0.46, maxHeadRoom * 0.74);

  const sharedSeatParams = {
    cushionH,
    cushionD,
    backH,
    maxHeadRoom,
    pedestalFloorY,
    pedestalWidthFraction: VEHICLE_GAUGE.seatPedestalWidthFraction,
    pedestalDepthFraction: VEHICLE_GAUGE.seatPedestalDepthFraction,
    seatMaterial: seatMat,
    trimMaterial: mats.trim,
    flatShading,
  };

  if (loadout.seatStyle === 'bench') {
    const bench = buildBenchSeatPart({
      ...sharedSeatParams,
      name: 'seat_bench',
      spanWidth: seatSpanW,
      seatY,
      seatZ,
      occupantX: driverX,
      leftSocketName: 'IK_Hips_Driver',
      rightSocketName: 'IK_Hips_Passenger',
    });
    chassisGroup.add(bench);
    registerPart('seat_bench', bench, 32, [0, seatY + 0.2, seatZ]);
  } else {
    const bucketW = Math.min(0.42, seatSpanW * 0.45);
    const sxAbs = Math.min(driverX, seatSpanW * 0.5 - bucketW * 0.5);
    for (const s of [-1, 1] as const) {
      const sName = s > 0 ? 'seat_fl' : 'seat_fr';
      const sx = s * sxAbs;
      const sg = buildBucketSeatPart({
        ...sharedSeatParams,
        name: sName,
        width: bucketW,
        xCenter: sx,
        seatY,
        seatZ,
        socketName: s > 0 ? 'IK_Hips_Driver' : 'IK_Hips_Passenger',
      });
      chassisGroup.add(sg);
      registerPart(sName, sg, 18, [sx, seatY + 0.24, seatZ]);
    }
  }
  ikDots.push(
    { name: 'IK_Hips_Driver', position: [driverX, seatY + 0.11, seatZ], color: 0xe879f9 },
    { name: 'IK_Hips_Passenger', position: [-driverX, seatY + 0.11, seatZ], color: 0xe879f9 },
  );

  const rearSeatZ = zCabBack + 0.38;
  if (!isPickup && seatZ - rearSeatZ >= 0.52) {
    const rearBench = buildBenchSeatPart({
      ...sharedSeatParams,
      name: 'seat_rear_bench',
      spanWidth: seatSpanW,
      seatY,
      seatZ: rearSeatZ,
      occupantX: driverX,
      leftSocketName: 'IK_Hips_Rear_L',
      rightSocketName: 'IK_Hips_Rear_R',
      pedestalMaterial: seatMat,
      includeHeadrest: false,
    });
    chassisGroup.add(rearBench);
    registerPart('seat_rear_bench', rearBench, 26, [0, seatY + 0.2, rearSeatZ]);
    ikDots.push(
      { name: 'IK_Hips_Rear_L', position: [driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
      { name: 'IK_Hips_Rear_R', position: [-driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
    );
  }
}
