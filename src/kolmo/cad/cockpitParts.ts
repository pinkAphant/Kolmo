import * as THREE from "three";
import {
  boxPart,
  extrudeProfile,
  filletedPlate,
  finalizeGeometry,
  makePlaneBasis3D,
} from "../garage/cad/cadOps";

export type Vec3 = [number, number, number];

export function makeIkSocket(name: string, pos: Vec3): THREE.Object3D {
  const socket = new THREE.Object3D();
  socket.name = name;
  socket.position.set(pos[0], pos[1], pos[2]);
  return socket;
}

export interface SteeringWheelOptions {
  readonly name?: string;
  readonly position: Vec3;
  readonly tiltX?: number;
  readonly radius?: number;
  readonly tubeRadius?: number;
  readonly columnLength?: number;
  /** Number of spokes (2 = classic horizontal bar, 3 = sport/marine 3-spoke, 4 = ship helm). */
  readonly spokes?: 2 | 3 | 4;
  readonly rimMaterial: THREE.Material;
  readonly spokeMaterial: THREE.Material;
  readonly columnMaterial: THREE.Material;
  readonly flatShading?: boolean;
}

/**
 * Shared procedural CAD steering wheel / marine helm wheel with column shaft and hand IK sockets.
 * Used identically across Garage cars/trucks and Marina runabouts/skiffs/tugs.
 */
export function buildSteeringWheelPart(opts: SteeringWheelOptions): {
  readonly group: THREE.Group;
  readonly leftHandWorldOffset: Vec3;
  readonly rightHandWorldOffset: Vec3;
} {
  const {
    name = "steering_wheel",
    position,
    tiltX = 0.38,
    radius = 0.16,
    tubeRadius = 0.022,
    columnLength = 0.22,
    spokes = 2,
    rimMaterial,
    spokeMaterial,
    columnMaterial,
    flatShading = true,
  } = opts;

  const group = new THREE.Group();
  group.name = name;
  group.position.set(position[0], position[1], position[2]);
  group.rotation.x = tiltX;

  const rim = new THREE.Mesh(
    finalizeGeometry(new THREE.TorusGeometry(radius, tubeRadius, 6, 14), {
      flatShading,
      forceBoxUVs: true,
    }),
    rimMaterial,
  );
  rim.name = `${name}_rim`;

  const colShaft = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.02, 0.024, columnLength, 6), {
      flatShading,
      forceBoxUVs: true,
    }),
    columnMaterial,
  );
  colShaft.name = `${name}_column`;
  colShaft.rotation.x = Math.PI / 2;
  colShaft.position.z = columnLength * 0.5;

  const hub = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.044, 0.048, 0.036, 8), {
      flatShading,
      forceBoxUVs: true,
    }),
    spokeMaterial,
  );
  hub.name = `${name}_hub`;
  hub.rotation.x = Math.PI / 2;

  group.add(rim, colShaft, hub);

  if (spokes === 2) {
    group.add(
      boxPart(`${name}_spoke`, [radius * 1.88, 0.026, 0.02], [0, 0, 0], spokeMaterial, flatShading),
    );
  } else {
    const spokeLen = radius - 0.02;
    for (let i = 0; i < spokes; i++) {
      const ang = (i / spokes) * Math.PI * 2 + (spokes === 3 ? -Math.PI * 0.5 : Math.PI * 0.25);
      const spoke = boxPart(
        `${name}_spoke_${i}`,
        [0.022, spokeLen, 0.018],
        [Math.cos(ang) * (spokeLen * 0.5), Math.sin(ang) * (spokeLen * 0.5), 0],
        spokeMaterial,
        flatShading,
      );
      spoke.rotation.z = ang - Math.PI * 0.5;
      group.add(spoke);
    }
  }

  const handX = radius * 0.96;
  const handY = radius * 0.18;
  group.add(
    makeIkSocket("IK_Hand_Steer_L", [handX, handY, 0]),
    makeIkSocket("IK_Hand_Steer_R", [-handX, handY, 0]),
  );

  const handDy = handY * Math.cos(tiltX);
  const handDz = handY * Math.sin(tiltX);
  return {
    group,
    leftHandWorldOffset: [position[0] + handX, position[1] + handDy, position[2] + handDz],
    rightHandWorldOffset: [position[0] - handX, position[1] + handDy, position[2] + handDz],
  };
}

export interface HandlebarOptions {
  readonly name?: string;
  readonly position: Vec3;
  readonly width?: number;
  readonly sweepBack?: number;
  readonly stemHeight?: number;
  readonly barMaterial: THREE.Material;
  readonly gripMaterial: THREE.Material;
  readonly flatShading?: boolean;
}

/**
 * Shared procedural CAD twin-grip handlebar assembly (PWC / jet-ski, ATV, hovercraft, bike)
 * exposing the exact same `IK_Hand_Steer_L/R` socket contract as `buildSteeringWheelPart`.
 */
export function buildHandlebarPart(opts: HandlebarOptions): {
  readonly group: THREE.Group;
  readonly leftHandWorldOffset: Vec3;
  readonly rightHandWorldOffset: Vec3;
} {
  const {
    name = "handlebar",
    position,
    width = 0.62,
    sweepBack = 0.08,
    stemHeight = 0.22,
    barMaterial,
    gripMaterial,
    flatShading = true,
  } = opts;

  const group = new THREE.Group();
  group.name = name;
  group.position.set(position[0], position[1], position[2]);

  const stem = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.022, 0.028, stemHeight, 8), {
      flatShading,
      forceBoxUVs: true,
    }),
    barMaterial,
  );
  stem.name = `${name}_stem`;
  stem.position.set(0, -stemHeight * 0.5, 0.02);
  stem.rotation.x = 0.22;

  const clamp = filletedPlate(`${name}_clamp`, [0.11, 0.044, 0.055], [0, 0, 0], barMaterial, 0.25, flatShading);
  group.add(stem, clamp);

  const halfSpan = width * 0.5;
  const armLen = Math.hypot(halfSpan * 0.72, sweepBack);
  const sweepYaw = Math.atan2(sweepBack, halfSpan * 0.72);
  const gripLen = Math.min(0.15, halfSpan * 0.48);

  for (const side of [-1, 1] as const) {
    const tag = side > 0 ? "l" : "r";
    const arm = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.014, 0.015, armLen, 8), {
        flatShading,
        forceBoxUVs: true,
      }),
      barMaterial,
    );
    arm.name = `${name}_arm_${tag}`;
    arm.rotation.z = Math.PI * 0.5;
    arm.rotation.y = side * sweepYaw;
    arm.position.set(side * halfSpan * 0.36, 0.008, -sweepBack * 0.5);

    const grip = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.021, 0.021, gripLen, 8), {
        flatShading,
        forceBoxUVs: true,
      }),
      gripMaterial,
    );
    grip.name = `${name}_grip_${tag}`;
    grip.rotation.z = Math.PI * 0.5;
    grip.rotation.y = side * sweepYaw;
    grip.position.set(side * (halfSpan - gripLen * 0.45), 0.012, -sweepBack);

    const trigger = boxPart(
      `${name}_lever_${tag}`,
      [0.085, 0.014, 0.022],
      [side * (halfSpan - gripLen * 0.7), -0.014, -sweepBack + 0.036],
      barMaterial,
      flatShading,
    );
    group.add(arm, grip, trigger);
  }

  const handX = halfSpan - gripLen * 0.42;
  group.add(
    makeIkSocket("IK_Hand_Steer_L", [handX, 0.012, -sweepBack]),
    makeIkSocket("IK_Hand_Steer_R", [-handX, 0.012, -sweepBack]),
  );

  return {
    group,
    leftHandWorldOffset: [position[0] + handX, position[1] + 0.012, position[2] - sweepBack],
    rightHandWorldOffset: [position[0] - handX, position[1] + 0.012, position[2] - sweepBack],
  };
}

export interface ControlLeverOptions {
  readonly name?: string;
  readonly socketName?: string;
  readonly position: Vec3;
  readonly shaftHeight?: number;
  readonly bootSize?: Vec3;
  readonly baseMaterial: THREE.Material;
  readonly shaftMaterial: THREE.Material;
  readonly knobMaterial: THREE.Material;
  readonly tHandle?: boolean;
  readonly flatShading?: boolean;
}

/**
 * Shared procedural CAD control lever: car floor shifter, marine throttle binnacle, or flight stick.
 */
export function buildControlLeverPart(opts: ControlLeverOptions): THREE.Group {
  const {
    name = "shifter",
    socketName = "IK_Hand_Shifter",
    position,
    shaftHeight = 0.32,
    bootSize = [0.11, 0.06, 0.14],
    baseMaterial,
    shaftMaterial,
    knobMaterial,
    tHandle = false,
    flatShading = true,
  } = opts;

  const group = new THREE.Group();
  group.name = name;
  group.position.set(position[0], position[1], position[2]);

  const boot = boxPart(`${name}_boot`, bootSize, [0, bootSize[1] * 0.5, 0], baseMaterial, flatShading);
  const stick = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.011, 0.014, shaftHeight, 6), {
      flatShading,
      forceBoxUVs: true,
    }),
    shaftMaterial,
  );
  stick.name = `${name}_stick`;
  stick.position.y = bootSize[1] * 0.65 + shaftHeight * 0.5;

  const topY = bootSize[1] * 0.65 + shaftHeight + 0.015;
  const knob = tHandle
    ? filletedPlate(`${name}_knob`, [0.11, 0.032, 0.038], [0, topY, 0], knobMaterial, 0.32, flatShading)
    : (() => {
        const k = new THREE.Mesh(
          finalizeGeometry(new THREE.OctahedronGeometry(0.03, 0), {
            flatShading,
            forceBoxUVs: true,
          }),
          knobMaterial,
        );
        k.name = `${name}_knob`;
        k.position.y = topY;
        return k;
      })();

  group.add(boot, stick, knob, makeIkSocket(socketName, [0, topY + 0.01, 0]));
  return group;
}

export interface SeatGeometryParams {
  readonly cushionH: number;
  readonly cushionD: number;
  readonly backH: number;
  readonly maxHeadRoom: number;
  readonly pedestalFloorY: number;
  readonly pedestalWidthFraction?: number;
  readonly pedestalDepthFraction?: number;
  readonly includeHeadrest?: boolean;
  readonly seatMaterial: THREE.Material;
  readonly trimMaterial: THREE.Material;
  readonly flatShading?: boolean;
}

function buildSeatCushion(
  name: string,
  w: number,
  xCenter: number,
  yCenter: number,
  zCenter: number,
  p: SeatGeometryParams,
): THREE.Mesh {
  return extrudeProfile(
    name,
    [
      [-p.cushionD * 0.5, -p.cushionH * 0.5],
      [p.cushionD * 0.5, -p.cushionH * 0.42],
      [p.cushionD * 0.5, p.cushionH * 0.52],
      [-p.cushionD * 0.5, p.cushionH * 0.42],
    ],
    [],
    makePlaneBasis3D([xCenter - w * 0.5, yCenter, zCenter], [0, 0, 1], [0, 1, 0]),
    w,
    p.seatMaterial,
    { cornerRadiusM: 0.022, cornerSegs: 2, flatShading: p.flatShading ?? true },
  );
}

function buildSeatBack(
  name: string,
  w: number,
  xCenter: number,
  yBot: number,
  zCenter: number,
  p: SeatGeometryParams,
): THREE.Mesh {
  return extrudeProfile(
    name,
    [
      [-0.046, 0],
      [0.052, 0],
      [0.012, p.backH * 0.58],
      [-0.014, p.backH],
      [-0.072, p.backH * 0.96],
      [-0.064, p.backH * 0.42],
    ],
    [],
    makePlaneBasis3D([xCenter - w * 0.5, yBot, zCenter], [0, 0, 1], [0, 1, 0]),
    w,
    p.seatMaterial,
    { cornerRadiusM: 0.022, cornerSegs: 2, flatShading: p.flatShading ?? true },
  );
}

function buildHeadrest(
  prefix: string,
  w: number,
  xCenter: number,
  yBackTop: number,
  zBackTop: number,
  p: SeatGeometryParams,
): THREE.Group {
  const flatShading = p.flatShading ?? true;
  const headH = Math.min(0.115, Math.max(0.078, p.maxHeadRoom - p.backH - 0.035));
  const hw = Math.min(0.2, w * 0.54);
  const postGap = 0.022;
  const postLen = postGap + 0.028;
  const hg = new THREE.Group();
  hg.name = `${prefix}_headrest_group`;

  for (const ps of [-1, 1] as const) {
    const post = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.006, 0.006, postLen, 6), {
        flatShading,
        forceBoxUVs: true,
      }),
      p.trimMaterial,
    );
    post.name = `${prefix}_headrest_post_${ps > 0 ? "l" : "r"}`;
    post.position.set(xCenter + ps * hw * 0.28, yBackTop + postGap * 0.5, zBackTop);
    post.rotation.x = -0.14;
    hg.add(post);
  }
  const pad = extrudeProfile(
    `${prefix}_headrest`,
    [
      [-0.034, 0],
      [0.038, 0.006],
      [0.03, headH],
      [-0.038, headH * 0.92],
    ],
    [],
    makePlaneBasis3D([xCenter - hw * 0.5, yBackTop + postGap, zBackTop], [0, 0, 1], [0, 1, 0]),
    hw,
    p.seatMaterial,
    { cornerRadiusM: 0.018, cornerSegs: 2, flatShading },
  );
  hg.add(pad);
  return hg;
}

export interface BucketSeatOptions extends SeatGeometryParams {
  readonly name: string;
  readonly width: number;
  readonly xCenter: number;
  readonly seatY: number;
  readonly seatZ: number;
  readonly socketName: string;
  /** Cylindrical marine pedestal post instead of rectangular automotive seat rails. */
  readonly marinePost?: boolean;
}

/**
 * Shared procedural CAD bucket / captain's bolster seat with pedestal, side bolsters,
 * contoured backrest, optional twin-post headrest, and `IK_Hips_*` anchor socket.
 */
export function buildBucketSeatPart(opts: BucketSeatOptions): THREE.Group {
  const flatShading = opts.flatShading ?? true;
  const bolsterW = 0.048;
  const pedTopY = opts.seatY - opts.cushionH * 0.5;
  const pedH = Math.max(0.04, pedTopY - opts.pedestalFloorY);
  const pedCenterY = opts.pedestalFloorY + pedH * 0.5;
  const pedWFrac = opts.pedestalWidthFraction ?? 0.72;
  const pedDFrac = opts.pedestalDepthFraction ?? 0.68;

  const group = new THREE.Group();
  group.name = opts.name;

  if (opts.marinePost) {
    const post = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.038, 0.044, pedH, 10), {
        flatShading,
        forceBoxUVs: true,
      }),
      opts.trimMaterial,
    );
    post.name = `${opts.name}_post`;
    post.position.set(opts.xCenter, pedCenterY, opts.seatZ);
    const flange = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.11, 0.125, 0.024, 10), {
        flatShading,
        forceBoxUVs: true,
      }),
      opts.trimMaterial,
    );
    flange.name = `${opts.name}_flange`;
    flange.position.set(opts.xCenter, opts.pedestalFloorY + 0.012, opts.seatZ);
    group.add(post, flange);
  } else {
    group.add(
      filletedPlate(
        `${opts.name}_pedestal`,
        [opts.width * pedWFrac, pedH, opts.cushionD * pedDFrac],
        [opts.xCenter, pedCenterY, opts.seatZ],
        opts.trimMaterial,
        0.12,
        flatShading,
      ),
    );
  }

  group.add(
    buildSeatCushion(`${opts.name}_base`, opts.width - bolsterW * 0.8, opts.xCenter, opts.seatY, opts.seatZ, opts),
    filletedPlate(
      `${opts.name}_bolster_l`,
      [bolsterW, opts.cushionH * 1.18, opts.cushionD * 0.92],
      [opts.xCenter + (opts.width - bolsterW) * 0.5, opts.seatY + 0.016, opts.seatZ],
      opts.seatMaterial,
      0.36,
      flatShading,
    ),
    filletedPlate(
      `${opts.name}_bolster_r`,
      [bolsterW, opts.cushionH * 1.18, opts.cushionD * 0.92],
      [opts.xCenter - (opts.width - bolsterW) * 0.5, opts.seatY + 0.016, opts.seatZ],
      opts.seatMaterial,
      0.36,
      flatShading,
    ),
    buildSeatBack(
      `${opts.name}_back`,
      opts.width - 0.03,
      opts.xCenter,
      opts.seatY + 0.04,
      opts.seatZ - 0.16,
      opts,
    ),
    makeIkSocket(opts.socketName, [opts.xCenter, opts.seatY + opts.cushionH, opts.seatZ]),
  );

  if (opts.includeHeadrest !== false) {
    group.add(
      buildHeadrest(opts.name, opts.width, opts.xCenter, opts.seatY + 0.04 + opts.backH, opts.seatZ - 0.2, opts),
    );
  }
  return group;
}

export interface BenchSeatOptions extends SeatGeometryParams {
  readonly name: string;
  readonly spanWidth: number;
  readonly seatY: number;
  readonly seatZ: number;
  readonly occupantX: number;
  readonly leftSocketName: string;
  readonly rightSocketName: string;
  readonly pedestalMaterial?: THREE.Material;
}

/**
 * Shared procedural CAD bench seat (pickup cab bench, sedan rear bench, boat stern lounge).
 */
export function buildBenchSeatPart(opts: BenchSeatOptions): THREE.Group {
  const flatShading = opts.flatShading ?? true;
  const pedTopY = opts.seatY - opts.cushionH * 0.5;
  const pedH = Math.max(0.04, pedTopY - opts.pedestalFloorY);
  const pedCenterY = opts.pedestalFloorY + pedH * 0.5;
  const pedWFrac = opts.pedestalWidthFraction ?? 0.72;
  const pedDFrac = opts.pedestalDepthFraction ?? 0.68;

  const group = new THREE.Group();
  group.name = opts.name;
  group.add(
    filletedPlate(
      `${opts.name}_pedestal`,
      [opts.spanWidth * pedWFrac, pedH, opts.cushionD * pedDFrac],
      [0, pedCenterY, opts.seatZ],
      opts.pedestalMaterial ?? opts.trimMaterial,
      0.12,
      flatShading,
    ),
    buildSeatCushion(`${opts.name}_cushion`, opts.spanWidth, 0, opts.seatY, opts.seatZ, opts),
    buildSeatBack(
      `${opts.name}_back`,
      Math.max(0.3, opts.spanWidth - 0.02),
      0,
      opts.seatY + 0.04,
      opts.seatZ - 0.17,
      opts,
    ),
    makeIkSocket(opts.leftSocketName, [opts.occupantX, opts.seatY + opts.cushionH, opts.seatZ]),
    makeIkSocket(opts.rightSocketName, [-opts.occupantX, opts.seatY + opts.cushionH, opts.seatZ]),
  );

  if (opts.includeHeadrest !== false) {
    const yBackTop = opts.seatY + 0.04 + opts.backH;
    const zBackTop = opts.seatZ - 0.21;
    group.add(
      buildHeadrest(`${opts.name}_l`, 0.38, opts.occupantX, yBackTop, zBackTop, opts),
      buildHeadrest(`${opts.name}_r`, 0.38, -opts.occupantX, yBackTop, zBackTop, opts),
    );
  }
  return group;
}

export interface GaugeClusterOptions {
  readonly name?: string;
  readonly position: Vec3;
  readonly dialCount?: 2 | 3;
  readonly housingMaterial: THREE.Material;
  readonly bezelMaterial: THREE.Material;
  readonly faceMaterial: THREE.Material;
  readonly flatShading?: boolean;
}

/**
 * Shared procedural CAD instrument gauge pod (car dash cluster, marine helm gauges, cockpit dials).
 */
export function buildGaugeClusterPart(opts: GaugeClusterOptions): THREE.Group {
  const {
    name = "gauge_cluster",
    position,
    dialCount = 2,
    housingMaterial,
    bezelMaterial,
    faceMaterial,
    flatShading = true,
  } = opts;
  const group = new THREE.Group();
  group.name = name;
  group.position.set(position[0], position[1], position[2]);

  const width = dialCount === 3 ? 0.34 : 0.24;
  group.add(
    filletedPlate(`${name}_housing`, [width, 0.11, 0.09], [0, 0, 0], housingMaterial, 0.26, flatShading),
  );
  const spacing = dialCount === 3 ? 0.105 : 0.11;
  const startX = -((dialCount - 1) * spacing) * 0.5;
  for (let i = 0; i < dialCount; i++) {
    const dx = startX + i * spacing;
    const bezel = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.044, 0.044, 0.018, 12), {
        flatShading,
        forceBoxUVs: true,
      }),
      bezelMaterial,
    );
    bezel.name = `${name}_bezel_${i}`;
    bezel.rotation.x = Math.PI * 0.5;
    bezel.position.set(dx, 0, -0.046);

    const face = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 12), {
        flatShading: false,
        forceBoxUVs: true,
      }),
      faceMaterial,
    );
    face.name = `${name}_face_${i}`;
    face.rotation.x = Math.PI * 0.5;
    face.position.set(dx, 0, -0.05);
    group.add(bezel, face);
  }
  return group;
}
