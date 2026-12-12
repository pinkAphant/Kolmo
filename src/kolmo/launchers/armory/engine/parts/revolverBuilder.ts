import * as THREE from 'three';
import { type ModularLoadout, type RevolverChassisId } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import {
  buildHollowTubeZ,
  extrudeFrontProfile,
  extrudeSideProfile,
  mergeClean,
  projectPrimitive,
} from './cadKernel.js';
import { RAIL_BASE_SKIRT_Y } from './picatinnyRail.js';

export interface AssemblyBuildContext {
  receiverNode: THREE.Group;
  receiverShellMeshes: THREE.Mesh[];
  topRailGroup: THREE.Group;
  opticMountGroup: THREE.Group;
  slotZ: number;
  railPos: [number, number, number];
  basePositions: Record<string, THREE.Vector3>;
  registerExplode: (node: THREE.Object3D, offset: [number, number, number]) => void;
}

export interface RevolverBuildResult {
  slideNode: THREE.Group;
  hammerNode: THREE.Group;
  chamberNode: THREE.Group;
  magNode: THREE.Group;
  extractorNode: THREE.Group;
  chamberCartridges: THREE.Group[];
  effectiveMuzzlePos: [number, number, number];
  boreRadius: number;
}

/**
 * Shared N-chamber (6-shot or 8-shot) fluted cylinder assembly with non-overlapping bores,
 * articulated extractor star, and per-chamber rounds.
 */
export function buildFlutedCylinderAssembly(params: {
  chamberCount: 6 | 8;
  outerRadius: number;
  lengthZ: number;
  chamberRadius: number;
  chamberOrbitR: number;
  isLauncher40mm: boolean;
  mats: ArmoryMaterials;
}): {
  cylGroup: THREE.Group;
  extractorNode: THREE.Group;
  chamberCartridges: THREE.Group[];
} {
  const { chamberCount, outerRadius, lengthZ, chamberRadius, chamberOrbitR, isLauncher40mm, mats } =
    params;
  const cylGroup = new THREE.Group();
  cylGroup.name = 'Slide_Blowback';
  cylGroup.userData.weaponRole = 'slide_blowback';

  const outerPts: [number, number][] = [];
  const sectorStep = (Math.PI * 2) / chamberCount;
  const subOffsets: [number, number][] = [
    [0.0, 1.0],
    [0.26, 0.985],
    [0.5, 0.865],
    [0.74, 0.985],
  ];
  for (let i = 0; i < chamberCount; i++) {
    const baseAng = Math.PI / 2 + i * sectorStep;
    for (const [frac, rMul] of subOffsets) {
      const a = baseAng + frac * sectorStep;
      outerPts.push([Math.cos(a) * outerRadius * rMul, Math.sin(a) * outerRadius * rMul]);
    }
  }

  const centerHoleR = outerRadius * 0.16;
  const holes: { kind: 'circle'; cx: number; cy: number; r: number; segments: number }[] = [
    { kind: 'circle', cx: 0, cy: 0, r: centerHoleR, segments: 8 },
  ];
  for (let i = 0; i < chamberCount; i++) {
    const ang = Math.PI / 2 + i * sectorStep;
    holes.push({
      kind: 'circle',
      cx: Math.cos(ang) * chamberOrbitR,
      cy: Math.sin(ang) * chamberOrbitR,
      r: chamberRadius,
      segments: 10,
    });
  }

  const bodyGeo = extrudeFrontProfile(outerPts, lengthZ, 0, holes, 3);
  const collarInnerR = Math.max(centerHoleR + 0.002, chamberOrbitR - chamberRadius + 0.0012);
  const collarOuterR = Math.min(outerRadius * 0.85, chamberOrbitR - 0.001);
  const cylGeos: THREE.BufferGeometry[] = [bodyGeo];
  if (collarOuterR > collarInnerR + 0.0015) {
    cylGeos.push(
      buildHollowTubeZ(
        collarOuterR,
        collarInnerR,
        lengthZ * 0.5,
        lengthZ * 0.5 + (isLauncher40mm ? 0.003 : 0.0016),
        chamberCount * 2,
        0,
        3
      )
    );
  }
  const bodyMesh = new THREE.Mesh(
    mergeClean(cylGeos, 3),
    isLauncher40mm ? mats.slideSteel : mats.darkGunmetal
  );
  bodyMesh.name = isLauncher40mm
    ? 'RotaryGL_6ShotDrum40mm'
    : `Revolver_${chamberCount}ShotFlutedCylinder`;
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  cylGroup.add(bodyMesh);

  // Articulated Extractor Star + Disjoint Central Push Rod (`extractorNode`)
  const extractorNode = new THREE.Group();
  extractorNode.name = 'Cylinder_ExtractorAssembly';
  const rimThick = isLauncher40mm ? 0.0028 : 0.0013;
  const starThick = isLauncher40mm ? 0.005 : 0.0024;
  // Seat extractor star flush behind cartridge rims (-lengthZ*0.5 - rimThick) so +Z faces never Z-fight
  const starCenterZ = -lengthZ * 0.5 - rimThick - starThick * 0.5;
  const starPts: [number, number][] = [];
  for (let i = 0; i < chamberCount * 2; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / chamberCount;
    const r = i % 2 === 0 ? chamberOrbitR * 0.88 : outerRadius * 0.22;
    starPts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const rodR = outerRadius * 0.125;
  const starGeo = extrudeFrontProfile(
    starPts,
    starThick,
    0,
    [{ kind: 'circle', cx: 0, cy: 0, r: rodR + 0.0004, segments: 8 }],
    3
  ).translate(0, 0, starCenterZ);
  const rodStartZ = -lengthZ * 0.5;
  const rodEndZ = lengthZ * 0.5 + (isLauncher40mm ? 0.036 : 0.031);
  const rodGeo = new THREE.CylinderGeometry(rodR, rodR, rodEndZ - rodStartZ, 8)
    .rotateX(Math.PI / 2)
    .translate(0, 0, (rodStartZ + rodEndZ) * 0.5);
  const tipLen = isLauncher40mm ? 0.012 : 0.007;
  const knurlTip = new THREE.CylinderGeometry(outerRadius * 0.175, outerRadius * 0.15, tipLen, 8)
    .rotateX(Math.PI / 2)
    .translate(0, 0, rodEndZ + tipLen * 0.5);
  const extractorMesh = new THREE.Mesh(
    mergeClean([starGeo, rodGeo, knurlTip], 3),
    mats.machinedRail
  );
  extractorMesh.name = 'Cylinder_RatchetAndExtractorRod';
  extractorNode.add(extractorMesh);
  cylGroup.add(extractorNode);

  // Individual Per-Chamber Cartridges
  const chamberCartridges: THREE.Group[] = [];
  const caseLen = lengthZ * 0.74;
  const caseR = chamberRadius * 0.92;
  const rimR = chamberRadius * 1.04;

  const sharedCaseGeo = mergeClean(
    [
      new THREE.CylinderGeometry(caseR, caseR * 0.99, caseLen, 8)
        .rotateX(Math.PI / 2)
        .translate(0, 0, -lengthZ * 0.5 + caseLen * 0.5),
      new THREE.CylinderGeometry(rimR, rimR, rimThick, 8)
        .rotateX(Math.PI / 2)
        .translate(0, 0, -lengthZ * 0.5 - rimThick * 0.5),
    ],
    3
  );
  const noseLen = lengthZ * 0.24;
  const sharedNoseGeo = projectPrimitive(
    new THREE.CylinderGeometry(caseR * 0.58, caseR * 0.92, noseLen, 8)
      .rotateX(Math.PI / 2)
      .translate(0, 0, -lengthZ * 0.5 + caseLen + noseLen * 0.5),
    3
  );

  for (let i = 0; i < chamberCount; i++) {
    const ang = Math.PI / 2 - i * sectorStep;
    const cartGroup = new THREE.Group();
    cartGroup.name = `ChamberCartridge_${i}`;
    cartGroup.position.set(Math.cos(ang) * chamberOrbitR, Math.sin(ang) * chamberOrbitR, 0);

    const caseMesh = new THREE.Mesh(
      sharedCaseGeo.clone(),
      isLauncher40mm ? mats.darkGunmetal : mats.brass
    );
    const tipMesh = new THREE.Mesh(
      sharedNoseGeo.clone(),
      isLauncher40mm ? mats.smokeCanisterAmber : mats.copperTip
    );
    cartGroup.add(caseMesh);
    cartGroup.add(tipMesh);
    cartGroup.userData.bulletTip = tipMesh;
    cylGroup.add(cartGroup);
    chamberCartridges.push(cartGroup);
  }
  sharedCaseGeo.dispose();
  sharedNoseGeo.dispose();

  return { cylGroup, extractorNode, chamberCartridges };
}

/**
 * Exact-fit 6-Shot Snub-Nose (.38/.357) & 8-Shot Magnum (.44 Mag)
 * built on Universal_FCU_AdapterTang (y = -0.0045) with monolithic L-arm swing-out crane.
 */
export function buildRevolverAssembly(
  loadout: ModularLoadout,
  mats: ArmoryMaterials,
  ctx: AssemblyBuildContext
): RevolverBuildResult {
  const chassis: RevolverChassisId = loadout.revolverChassis ?? 'magnum-long';
  const isSnub = chassis === 'snub-nose';
  const chamberCount: 6 | 8 = isSnub ? 6 : 8;
  const outerRadius = isSnub ? 0.0182 : 0.0218;
  const chamberOrbitR = isSnub ? 0.0102 : 0.0132;
  const chamberRadius = isSnub ? 0.0048 : 0.0044;
  const lengthZ = isSnub ? 0.048 : 0.056;
  const cylZ = isSnub ? 0.018 : 0.022;
  const cylCenterY = isSnub ? 0.022 : 0.0245;
  const boreY = cylCenterY + chamberOrbitR;
  const frameTopY = isSnub ? 0.046 : 0.053;
  const frameFrontZ = isSnub ? 0.062 : 0.068;
  const frameWidth = isSnub ? 0.0292 : 0.0324;
  const craneX = isSnub ? 0.0175 : 0.0205;
  const craneY = 0.0055;
  const barrelEndZ = isSnub ? 0.128 : 0.252;

  const usesTopRail = !isSnub || loadout.optic !== 'iron';
  const frameDeckY = usesTopRail ? frameTopY + RAIL_BASE_SKIRT_Y : frameTopY;
  if (usesTopRail) {
    ctx.topRailGroup.position.set(0, frameTopY, ctx.railPos[2]);
    ctx.receiverNode.add(ctx.topRailGroup);
    ctx.registerExplode(ctx.topRailGroup, [0, 0.045, 0]);

    ctx.opticMountGroup.position.set(0, frameTopY, ctx.railPos[2] + ctx.slotZ);
    ctx.receiverNode.add(ctx.opticMountGroup);
    ctx.registerExplode(ctx.opticMountGroup, [0, 0.095, 0]);
  } else {
    ctx.opticMountGroup.position.set(0, frameDeckY, 0.015);
    const notch = new THREE.Mesh(
      mergeClean(
        [
          new THREE.BoxGeometry(0.0038, 0.0034, 0.016).translate(-0.0044, 0.0017, -0.056),
          new THREE.BoxGeometry(0.0038, 0.0034, 0.016).translate(0.0044, 0.0017, -0.056),
        ],
        3
      ),
      mats.machinedRail
    );
    notch.name = 'Revolver_RearTopStrapSight';
    ctx.opticMountGroup.add(notch);

    const adsEye = new THREE.Object3D();
    adsEye.name = 'Socket_AdsEye';
    adsEye.position.set(0, 0.0028, -0.16);
    ctx.opticMountGroup.add(adsEye);

    ctx.receiverNode.add(ctx.opticMountGroup);
  }

  // 1. Solid Forged Window Frame mating flush at y = -0.0045
  const winRearZ = cylZ - lengthZ * 0.5 - 0.0036;
  const winFrontZ = cylZ + lengthZ * 0.5 + 0.0052;
  const winBotY = cylCenterY - outerRadius - 0.0016;
  const winTopY = cylCenterY + outerRadius + 0.0018;

  const frameOuterZY: [number, number][] = [
    [-0.08, -0.0045],
    [frameFrontZ, -0.0045],
    [frameFrontZ, frameDeckY],
    [-0.066, frameDeckY],
    [-0.075, frameDeckY - 0.015],
    [-0.08, 0.014],
  ];
  const cylWindowHoleZY: [number, number][] = [
    [winRearZ, winBotY],
    [winFrontZ, winBotY],
    [winFrontZ, winTopY],
    [winRearZ, winTopY],
  ];
  const frameMain = extrudeSideProfile(frameOuterZY, frameWidth, 0, [cylWindowHoleZY], 3);
  const thumbLatch = new THREE.BoxGeometry(0.0042, 0.009, 0.016).translate(
    frameWidth * 0.5 + 0.0021,
    cylCenterY + 0.005,
    -0.036
  );
  const frameMesh = new THREE.Mesh(mergeClean([frameMain, thumbLatch], 3), mats.receiverShell);
  frameMesh.name = 'Revolver_ForgedWindowFrame';
  frameMesh.castShadow = true;
  frameMesh.receiveShadow = true;
  ctx.receiverNode.add(frameMesh);
  ctx.receiverShellMeshes.push(frameMesh);

  // 2. Barrel + Exact-Fit Forcing Cone
  const barrelGroup = new THREE.Group();
  barrelGroup.name = isSnub ? 'Revolver_SnubBarrelGroup' : 'Revolver_MagnumVentedBarrelGroup';
  const forcingConeStartZ = cylZ + lengthZ * 0.5 + 0.002;
  const boreOuterR = isSnub ? 0.0098 : 0.0112;
  const boreInnerR = isSnub ? 0.0048 : 0.0056;

  const boreTube = buildHollowTubeZ(
    boreOuterR,
    boreInnerR,
    forcingConeStartZ,
    barrelEndZ,
    12,
    0.0008,
    3
  ).translate(0, boreY, 0);
  const bGeos: THREE.BufferGeometry[] = [boreTube];

  if (isSnub) {
    bGeos.push(
      extrudeSideProfile(
        [
          [frameFrontZ, 0.011],
          [barrelEndZ - 0.004, 0.0135],
          [barrelEndZ, boreY - boreOuterR],
          [frameFrontZ, boreY - boreOuterR],
        ],
        0.014,
        0,
        [],
        3
      ),
      extrudeSideProfile(
        [
          [barrelEndZ - 0.028, boreY + boreOuterR],
          [barrelEndZ - 0.002, boreY + boreOuterR],
          [barrelEndZ - 0.004, frameTopY + 0.0055],
          [barrelEndZ - 0.022, frameTopY + 0.001],
        ],
        0.0034,
        0,
        [],
        3
      )
    );
  } else {
    const lugLen = barrelEndZ - frameFrontZ - 0.002;
    const underLug = extrudeFrontProfile(
      [
        [-0.0102, 0.0086],
        [0.0102, 0.0086],
        [0.0124, 0.019],
        [0.0116, boreY - boreOuterR],
        [-0.0116, boreY - boreOuterR],
        [-0.0124, 0.019],
      ],
      lugLen,
      0,
      [],
      3
    ).translate(0, 0, frameFrontZ + lugLen * 0.5);
    bGeos.push(underLug);

    const ribTopY = frameDeckY;
    const ribHoles: [number, number][][] = [];
    for (let i = 0; i < 4; i++) {
      const rz = frameFrontZ + 0.018 + i * 0.038;
      ribHoles.push([
        [rz, boreY + boreOuterR + 0.0015],
        [rz + 0.024, boreY + boreOuterR + 0.0015],
        [rz + 0.024, ribTopY - 0.0026],
        [rz, ribTopY - 0.0026],
      ]);
    }
    bGeos.push(
      extrudeSideProfile(
        [
          [frameFrontZ, boreY + boreOuterR],
          [barrelEndZ - 0.002, boreY + boreOuterR],
          [barrelEndZ - 0.002, ribTopY],
          [frameFrontZ, ribTopY],
        ],
        0.0148,
        0,
        ribHoles,
        3
      ),
      extrudeSideProfile(
        [
          [barrelEndZ - 0.026, ribTopY],
          [barrelEndZ - 0.003, ribTopY],
          [barrelEndZ - 0.005, frameTopY + 0.0105],
          [barrelEndZ - 0.019, frameTopY + 0.0085],
        ],
        0.0038,
        0,
        [],
        3
      )
    );
  }

  const barrelMesh = new THREE.Mesh(mergeClean(bGeos, 3), mats.slideSteel);
  barrelMesh.name = 'Revolver_BarrelShroud';
  barrelMesh.castShadow = true;
  barrelMesh.receiveShadow = true;
  barrelGroup.add(barrelMesh);
  ctx.receiverNode.add(barrelGroup);
  ctx.registerExplode(barrelGroup, [0, 0.012, 0.095]);

  // 3. Monolithic L-Arm Swing-Out Crane (`Chamber_Breech`) + Parented Cylinder (`Slide_Blowback`)
  const chamberNode = new THREE.Group();
  chamberNode.name = 'Chamber_Breech';
  chamberNode.userData.weaponRole = 'chamber_breech';
  chamberNode.position.set(craneX, craneY, cylZ);

  const armDepth = 0.0044;
  const armZ = lengthZ * 0.5 + 0.0026;
  const dyArm = cylCenterY - craneY;
  const craneLProfile: [number, number][] = [
    [0.0026, -0.0028],
    [0.0026, 0.0032],
    [-craneX + 0.0032, 0.0032],
    [-craneX + 0.0032, dyArm + 0.0025],
    [-craneX - 0.0032, dyArm + 0.0025],
    [-craneX - 0.0032, -0.0028],
  ];
  const cranePinLen = 0.032;
  const craneMesh = new THREE.Mesh(
    mergeClean(
      [
        extrudeFrontProfile(craneLProfile, armDepth, 0, [], 3).translate(0, 0, armZ),
        new THREE.CylinderGeometry(0.0032, 0.0032, cranePinLen, 8)
          .rotateX(Math.PI / 2)
          .translate(0, 0, armZ + armDepth * 0.5 + cranePinLen * 0.5),
      ],
      3
    ),
    mats.machinedRail
  );
  craneMesh.name = 'Revolver_SwingOutCrane';
  chamberNode.add(craneMesh);
  ctx.receiverNode.add(chamberNode);
  ctx.basePositions.Chamber_Breech = chamberNode.position.clone();

  const { cylGroup: slideNode, extractorNode, chamberCartridges } = buildFlutedCylinderAssembly({
    chamberCount,
    outerRadius,
    lengthZ,
    chamberRadius,
    chamberOrbitR,
    isLauncher40mm: false,
    mats,
  });
  slideNode.position.set(-craneX, dyArm, 0);
  chamberNode.add(slideNode);
  ctx.basePositions.Slide_Blowback = slideNode.position.clone();
  ctx.registerExplode(slideNode, [0.068, 0, 0]);

  // 4. Exposed Spur Hammer (`Hammer_Revolute`)
  const hammerNode = new THREE.Group();
  hammerNode.name = 'Hammer_Revolute';
  hammerNode.userData.weaponRole = 'hammer';
  hammerNode.position.set(0, cylCenterY - 0.006, -0.058);
  hammerNode.add(
    new THREE.Mesh(
      extrudeSideProfile(
        [
          [-0.004, -0.004],
          [0.006, -0.004],
          [0.006, 0.024],
          [-0.015, 0.034],
          [-0.019, 0.028],
          [-0.005, 0.017],
        ],
        0.0074,
        0,
        [],
        3
      ),
      mats.internalMechanism
    )
  );
  ctx.receiverNode.add(hammerNode);
  ctx.basePositions.Hammer_Revolute = hammerNode.position.clone();

  // 5. Rear Breech Speedloader Node (`Magazine_Well`)
  const magNode = new THREE.Group();
  magNode.name = 'Magazine_Well';
  magNode.userData.weaponRole = 'magazine_well';
  magNode.position.set(-craneX, dyArm, -lengthZ * 0.5 - 0.0042);
  const starHub = new THREE.Mesh(
    projectPrimitive(new THREE.CylinderGeometry(0.0052, 0.0052, 0.0024, 8).rotateX(Math.PI / 2), 3),
    mats.brass
  );
  starHub.name = 'Revolver_SpeedloaderHub';
  magNode.add(starHub);
  chamberNode.add(magNode);
  ctx.basePositions.Magazine_Well = magNode.position.clone();

  return {
    slideNode,
    hammerNode,
    chamberNode,
    magNode,
    extractorNode,
    chamberCartridges,
    effectiveMuzzlePos: [0, boreY, barrelEndZ],
    boreRadius: boreOuterR,
  };
}

/**
 * Two-Handed 6-Shot 40mm Rotary Smoke & Grenade Launcher with non-overlapping 6-bore drum & crane.
 */
export function buildRotaryLauncherAssembly(
  mats: ArmoryMaterials,
  ctx: AssemblyBuildContext
): RevolverBuildResult {
  ctx.topRailGroup.position.set(...ctx.railPos);
  ctx.receiverNode.add(ctx.topRailGroup);
  ctx.registerExplode(ctx.topRailGroup, [0, 0.045, 0]);

  ctx.opticMountGroup.position.set(ctx.railPos[0], ctx.railPos[1], ctx.railPos[2] + ctx.slotZ);
  ctx.receiverNode.add(ctx.opticMountGroup);
  ctx.registerExplode(ctx.opticMountGroup, [0, 0.095, 0]);

  // Drum center y = 0.048, orbitR = 0.039 -> top chamber aligned at boreY = 0.087m, non-overlapping 17.5mm chambers!
  const cylCenterY = 0.048;
  const chamberOrbitR = 0.039;
  const chamberRadius = 0.0175;
  const outerRadius = 0.061;
  const spineTopY = ctx.railPos[1] + RAIL_BASE_SKIRT_Y; // 0.1168, flush under top rail!

  // Strictly partitioned frame solids:
  // - sideStrutL/R: x in [±0.010, ±0.016], z in [-0.080, 0.004], y in [-0.0045, spineTopY]
  // - lowerPack: x in [-0.010, +0.010] (between struts!), z in [-0.080, 0.004], y in [-0.0045, 0.018]
  // - rearBulkhead: z in [0.004, 0.018]
  // - frontBulkhead: z in [0.154, 0.168]
  // - topSpine: x in [-0.010, +0.010] at z in [-0.020, 0.004] + full 0.024 width at z in [0.004, 0.236], y in [0.1095, spineTopY]
  const lowerPack = new THREE.BoxGeometry(0.02, 0.0225, 0.084).translate(0, 0.00675, -0.038);
  const rearBulkhead = new THREE.CylinderGeometry(0.061, 0.061, 0.014, 16)
    .rotateX(Math.PI / 2)
    .translate(0, cylCenterY, 0.011);
  const frontBulkhead = new THREE.CylinderGeometry(0.061, 0.061, 0.014, 16)
    .rotateX(Math.PI / 2)
    .translate(0, cylCenterY, 0.161);
  const craneHingeKnuckle = buildHollowTubeZ(0.0105, 0.0068, 0.168, 0.18, 12, 0, 3).translate(
    0.052,
    0.016,
    0
  );
  const stockBridge = new THREE.BoxGeometry(0.044, 0.018, 0.016).translate(0, 0.044, -0.088); // z in [-0.096, -0.080]
  const topSpineH = spineTopY - 0.1095;
  const topSpine = new THREE.BoxGeometry(0.024, topSpineH, 0.232).translate(
    0,
    (spineTopY + 0.1095) * 0.5,
    0.12
  ); // z in [0.004, 0.236]
  const lowerUnderRailBridge = new THREE.BoxGeometry(0.024, 0.0068, 0.115).translate(
    0,
    0.0574,
    0.2425
  ); // y in [0.0540, 0.0608] & z in [0.185, 0.300], flush on underRail and clear of barrel!
  const sideStrutL = extrudeSideProfile(
    [
      [-0.08, -0.0045],
      [0.004, -0.0045],
      [0.004, spineTopY],
      [-0.02, spineTopY],
      [-0.08, 0.054],
    ],
    0.006,
    0,
    [],
    3
  ).translate(-0.013, 0, 0);
  const sideStrutR = sideStrutL.clone().translate(0.026, 0, 0);

  const reinforcedFrame = new THREE.Mesh(
    mergeClean(
      [
        lowerPack,
        rearBulkhead,
        frontBulkhead,
        craneHingeKnuckle,
        stockBridge,
        topSpine,
        lowerUnderRailBridge,
        sideStrutL,
        sideStrutR,
      ],
      3
    ),
    mats.receiverShell
  );
  reinforcedFrame.name = 'RotaryGL_HeavyBridgeFrame';
  reinforcedFrame.castShadow = true;
  reinforcedFrame.receiveShadow = true;
  ctx.receiverNode.add(reinforcedFrame);
  ctx.receiverShellMeshes.push(reinforcedFrame);

  // Disjoint 40mm Barrel Group (z in [0.168, 0.345])
  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'RotaryGL_40mmBarrelGroup';
  const collarGeo = buildHollowTubeZ(0.029, 0.0205, 0.168, 0.184, 14, 0, 3).translate(0, 0.087, 0);
  const barrelGeo = buildHollowTubeZ(0.0255, 0.0205, 0.184, 0.333, 14, 0, 3).translate(0, 0.087, 0);
  const muzzleRing = buildHollowTubeZ(0.028, 0.0205, 0.333, 0.345, 14, 0.0015, 3).translate(
    0,
    0.087,
    0
  );
  const bMesh = new THREE.Mesh(mergeClean([collarGeo, barrelGeo, muzzleRing], 3), mats.darkGunmetal);
  bMesh.castShadow = true;
  barrelGroup.add(bMesh);
  ctx.receiverNode.add(barrelGroup);
  ctx.registerExplode(barrelGroup, [0, 0.018, 0.11]);

  // Collapsible Stock (rods z in [-0.276, -0.096], buttpad z in [-0.292, -0.276])
  const stockGroup = new THREE.Group();
  stockGroup.name = 'RotaryGL_CollapsibleStock';
  const stockMesh = new THREE.Mesh(
    mergeClean(
      [
        new THREE.CylinderGeometry(0.0055, 0.0055, 0.18, 10)
          .rotateX(Math.PI / 2)
          .translate(-0.015, 0.044, -0.186),
        new THREE.CylinderGeometry(0.0055, 0.0055, 0.18, 10)
          .rotateX(Math.PI / 2)
          .translate(0.015, 0.044, -0.186),
        new THREE.BoxGeometry(0.044, 0.105, 0.016).translate(0, 0.018, -0.284),
      ],
      2
    ),
    mats.polymerGrip
  );
  stockMesh.castShadow = true;
  stockGroup.add(stockMesh);
  ctx.receiverNode.add(stockGroup);
  ctx.registerExplode(stockGroup, [0, 0, -0.095]);

  // Monolithic L-Arm Crane (`Chamber_Breech`)
  const craneX = 0.052;
  const craneY = 0.016;
  const dyCrane = cylCenterY - craneY;
  const chamberNode = new THREE.Group();
  chamberNode.name = 'Chamber_Breech';
  chamberNode.userData.weaponRole = 'chamber_breech';
  chamberNode.position.set(craneX, craneY, 0.085);
  const craneArmProfile: [number, number][] = [
    [0.006, -0.006],
    [0.006, 0.006],
    [-craneX + 0.007, 0.006],
    [-craneX + 0.007, dyCrane + 0.007],
    [-craneX - 0.007, dyCrane + 0.007],
    [-craneX - 0.007, -0.006],
  ];
  chamberNode.add(
    new THREE.Mesh(
      mergeClean(
        [
          extrudeFrontProfile(craneArmProfile, 0.006, 0, [], 3).translate(0, 0, 0.065),
          new THREE.CylinderGeometry(0.0065, 0.0065, 0.022, 12)
            .rotateX(Math.PI / 2)
            .translate(0, 0, 0.079),
        ],
        3
      ),
      mats.machinedRail
    )
  );
  ctx.receiverNode.add(chamberNode);
  ctx.basePositions.Chamber_Breech = chamberNode.position.clone();

  const { cylGroup: slideNode, extractorNode, chamberCartridges } = buildFlutedCylinderAssembly({
    chamberCount: 6,
    outerRadius,
    lengthZ: 0.122,
    chamberRadius,
    chamberOrbitR,
    isLauncher40mm: true,
    mats,
  });
  slideNode.position.set(-craneX, dyCrane, 0);
  chamberNode.add(slideNode);
  ctx.basePositions.Slide_Blowback = slideNode.position.clone();
  ctx.registerExplode(slideNode, [0.095, 0, 0]);

  const hammerNode = new THREE.Group();
  hammerNode.name = 'Hammer_Revolute';
  hammerNode.userData.weaponRole = 'hammer';
  hammerNode.position.set(0, 0.032, -0.012);
  hammerNode.add(
    new THREE.Mesh(
      projectPrimitive(new THREE.BoxGeometry(0.012, 0.026, 0.012).translate(0, 0.013, 0), 3),
      mats.internalMechanism
    )
  );
  ctx.receiverNode.add(hammerNode);
  ctx.basePositions.Hammer_Revolute = hammerNode.position.clone();

  const magNode = new THREE.Group();
  magNode.name = 'Magazine_Well';
  magNode.userData.weaponRole = 'magazine_well';
  magNode.position.set(-craneX, dyCrane, -0.069);
  magNode.add(
    new THREE.Mesh(
      projectPrimitive(new THREE.CylinderGeometry(0.009, 0.009, 0.003, 8).rotateX(Math.PI / 2), 3),
      mats.smokeCanisterAmber
    )
  );
  chamberNode.add(magNode);
  ctx.basePositions.Magazine_Well = magNode.position.clone();

  return {
    slideNode,
    hammerNode,
    chamberNode,
    magNode,
    extractorNode,
    chamberCartridges,
    effectiveMuzzlePos: [0, 0.087, 0.345],
    boreRadius: 0.0255,
  };
}
