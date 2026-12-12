import * as THREE from 'three';
import { type ModularLoadout, type PistolChassisId } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import {
  buildHelicalSpringZ,
  buildHollowTubeZ,
  extrudeFrontProfile,
  extrudeSideProfile,
  mergeClean,
  projectPrimitive,
} from './cadKernel.js';
import { buildBoxMagazine } from './magazineBuilder.js';
import { RAIL_BASE_SKIRT_Y } from './picatinnyRail.js';
import { type AssemblyBuildContext } from './revolverBuilder.js';

export interface PistolBuildResult {
  slideNode: THREE.Group;
  hammerNode: THREE.Group;
  chamberNode: THREE.Group;
  magNode: THREE.Group;
  recoilSpringNode: THREE.Mesh;
  railBridgeNode: THREE.Group | null;
  effectiveMuzzlePos: [number, number, number];
  boreRadius: number;
  portDoorPos: [number, number, number];
  portDoorSize: [number, number];
}

/**
 * Modular Semi-Auto Pistol Chassis Family sharing Universal_FCU_AdapterTang (y = -0.0045),
 * Standard_GripAssembly, Trigger_Revolute, and MIL-STD-1913 rails:
 * - 'service-9': Balanced 9mm service sidearm
 * - 'subcompact-snub': Ultra-compact snubnose carry pistol
 * - 'heavy-handcannon': Gas-operated .50 heavy polygonal-barrel hand cannon
 *
 * Strictly enforces Click-Clack Kolmogorov separation:
 * - `Pistol_HollowFrame` is ALWAYS a clean standalone dust-cover frame.
 * - `Pistol_RailBridgeMount` is a separate bolt-on CNC C-saddle mounted only when an optic is equipped.
 */
export function buildPistolVariantAssembly(
  loadout: ModularLoadout,
  gripRakeRad: number,
  mats: ArmoryMaterials,
  ctx: AssemblyBuildContext
): PistolBuildResult {
  const chassis: PistolChassisId = loadout.pistolChassis ?? 'service-9';
  const isSubcompact = chassis === 'subcompact-snub';
  const isHandcannon = chassis === 'heavy-handcannon';

  const pistolUsesFrameOptic = loadout.optic !== 'iron' || isHandcannon;
  const frameFrontZ = isSubcompact ? 0.104 : isHandcannon ? 0.184 : 0.138;
  const barrelEndZ = isSubcompact ? 0.112 : isHandcannon ? 0.198 : 0.148;
  const barrelY = isHandcannon ? 0.025 : 0.022;
  const halfW = isHandcannon ? 0.0174 : 0.0154;

  // Top Optic Rail placement
  const railY = isHandcannon ? 0.044 : ctx.railPos[1];
  const railZ = isHandcannon ? 0.124 : isSubcompact ? 0.056 : ctx.railPos[2];
  let railBridgeNode: THREE.Group | null = null;

  if (pistolUsesFrameOptic) {
    if (!isHandcannon) {
      // Standalone Bolt-On CNC Optic Bridge Mount (clamps onto dust-cover frame with 0.8mm slide clearance)
      railBridgeNode = new THREE.Group();
      railBridgeNode.name = 'Pistol_RailBridgeMount';

      const bridgeLenZ = isSubcompact ? 0.05 : 0.07;
      const deckTopY = railY + RAIL_BASE_SKIRT_Y; // Mates dead-flush against PicatinnyRail bottom!
      const deckBotY = railY - 0.0048; // Clears reciprocating slide top (0.0355) by 1.7mm!
      const clampBotY = -0.0038;
      const clampInX = halfW + 0.0008;
      const clampOutX = halfW + 0.0038;
      const legThickX = clampOutX - clampInX;
      const legCenterX = (clampInX + clampOutX) * 0.5;
      const halfSpanZ = bridgeLenZ * 0.5;
      const winHalfZ = bridgeLenZ * 0.28;

      const topDeckGeo = extrudeFrontProfile(
        [
          [-clampOutX, deckBotY],
          [clampOutX, deckBotY],
          [clampOutX, deckTopY - 0.0022],
          [clampOutX - 0.0022, deckTopY],
          [-(clampOutX - 0.0022), deckTopY],
          [-clampOutX, deckTopY - 0.0022],
        ],
        bridgeLenZ,
        0,
        [],
        3
      ).translate(0, 0, railZ);

      const legOutlineZY: [number, number][] = [
        [railZ - halfSpanZ, clampBotY],
        [railZ + halfSpanZ, clampBotY],
        [railZ + halfSpanZ, deckBotY],
        [railZ - halfSpanZ, deckBotY],
      ];
      const legWindowHoleZY: [number, number][] = [
        [railZ - winHalfZ, 0.0085],
        [railZ + winHalfZ, 0.0085],
        [railZ + winHalfZ - 0.0035, deckBotY - 0.0035],
        [railZ - winHalfZ + 0.0035, deckBotY - 0.0035],
      ];
      const leftLegGeo = extrudeSideProfile(
        legOutlineZY,
        legThickX,
        0,
        [legWindowHoleZY],
        3
      ).translate(-legCenterX, 0, 0);
      const rightLegGeo = extrudeSideProfile(
        legOutlineZY,
        legThickX,
        0,
        [legWindowHoleZY],
        3
      ).translate(legCenterX, 0, 0);

      const bridgeSaddle = new THREE.Mesh(
        mergeClean([topDeckGeo, leftLegGeo, rightLegGeo], 3),
        mats.machinedRail
      );
      bridgeSaddle.name = 'BridgeMount_CFrameSaddle';
      bridgeSaddle.castShadow = true;
      bridgeSaddle.receiveShadow = true;
      railBridgeNode.add(bridgeSaddle);

      // Proud hex clamp bolts on side bosses (opposing-normal contact on ±clampOutX)
      const boltZOffset = bridgeLenZ * 0.31;
      const headLen = 0.0018;
      const headCenterX = clampOutX + headLen * 0.5;
      const bridgeBolts = new THREE.Mesh(
        mergeClean(
          [
            new THREE.CylinderGeometry(0.0024, 0.0024, headLen, 6)
              .rotateZ(Math.PI / 2)
              .translate(-headCenterX, 0.0025, railZ - boltZOffset),
            new THREE.CylinderGeometry(0.0024, 0.0024, headLen, 6)
              .rotateZ(Math.PI / 2)
              .translate(headCenterX, 0.0025, railZ - boltZOffset),
            new THREE.CylinderGeometry(0.0024, 0.0024, headLen, 6)
              .rotateZ(Math.PI / 2)
              .translate(-headCenterX, 0.0025, railZ + boltZOffset),
            new THREE.CylinderGeometry(0.0024, 0.0024, headLen, 6)
              .rotateZ(Math.PI / 2)
              .translate(headCenterX, 0.0025, railZ + boltZOffset),
          ],
          0
        ),
        mats.darkGunmetal
      );
      bridgeBolts.name = 'BridgeMount_HexClampBolts';
      railBridgeNode.add(bridgeBolts);

      ctx.receiverNode.add(railBridgeNode);
      ctx.registerExplode(railBridgeNode, [0, 0.038, 0]);
    }

    ctx.topRailGroup.position.set(0, railY, railZ);
    ctx.receiverNode.add(ctx.topRailGroup);
    ctx.registerExplode(ctx.topRailGroup, [0, 0.068, 0]);

    ctx.opticMountGroup.position.set(0, railY, railZ + ctx.slotZ);
    ctx.receiverNode.add(ctx.opticMountGroup);
    ctx.registerExplode(ctx.opticMountGroup, [0, 0.105, 0]);
  } else {
    ctx.opticMountGroup.position.set(0, railY, railZ);
    const dovetailPlate = new THREE.Mesh(
      projectPrimitive(
        new THREE.BoxGeometry(0.015, 0.0026, 0.014).translate(
          0,
          barrelY + 0.0135 + 0.0013 - railY,
          -0.048 - railZ
        ),
        3
      ),
      mats.machinedRail
    );
    dovetailPlate.name = 'Pistol_RearOpticDovetailCover';
    ctx.opticMountGroup.add(dovetailPlate);

    const adsEye = new THREE.Object3D();
    adsEye.name = 'Socket_AdsEye';
    adsEye.position.set(0, barrelY + 0.0135 + 0.0023 - railY, -0.15 - railZ);
    ctx.opticMountGroup.add(adsEye);

    ctx.receiverNode.add(ctx.opticMountGroup);
  }

  // 1. Standalone Dust-Cover Frame mating dead-flush at y = -0.0045 with Universal_FCU_AdapterTang
  // Strictly partitioned in X/Y/Z (>= 0.85mm clear of magazine & >= 0.6mm inside slide cavity).
  const wallThick = isHandcannon ? 0.003 : 0.002;
  const innerWallX = isHandcannon ? 0.0102 : 0.0096;
  const wallCenterX = innerWallX + wallThick * 0.5;
  const dustFloorBotY = -0.0098;
  const dustFloorLenZ = frameFrontZ - 0.005 - 0.042;
  const frameParts: THREE.BufferGeometry[] = [
    extrudeSideProfile(
      [
        [-0.08, -0.0045],
        [frameFrontZ, -0.0045],
        [frameFrontZ + 0.003, 0.0095],
        [-0.082, 0.0095],
      ],
      wallThick,
      0,
      [],
      isHandcannon ? 3 : 2
    ).translate(-wallCenterX, 0, 0),
    extrudeSideProfile(
      [
        [-0.08, -0.0045],
        [frameFrontZ, -0.0045],
        [frameFrontZ + 0.003, 0.0095],
        [-0.082, 0.0095],
      ],
      wallThick,
      0,
      [],
      isHandcannon ? 3 : 2
    ).translate(wallCenterX, 0, 0),
    new THREE.BoxGeometry(innerWallX * 2, -0.0045 - dustFloorBotY, dustFloorLenZ).translate(
      0,
      (-0.0045 + dustFloorBotY) * 0.5,
      0.042 + dustFloorLenZ * 0.5
    ),
    new THREE.BoxGeometry(innerWallX * 2, 0.0095 - dustFloorBotY, 0.005).translate(
      0,
      (0.0095 + dustFloorBotY) * 0.5,
      frameFrontZ - 0.0025
    ),
  ];

  const frameMesh = new THREE.Mesh(mergeClean(frameParts, isHandcannon ? 3 : 2), mats.receiverShell);
  frameMesh.name = 'Pistol_HollowFrame';
  frameMesh.castShadow = true;
  frameMesh.receiveShadow = true;
  ctx.receiverNode.add(frameMesh);
  ctx.receiverShellMeshes.push(frameMesh);

  // 2. Barrel + Guide Rod + Coiled Recoil Spring
  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'Pistol_HollowBarrelGroup';

  if (isHandcannon) {
    const shroudTopY = railY + RAIL_BASE_SKIRT_Y; // 0.0428, dead-flush under top rail!
    const shroudProfile: [number, number][] = [
      [-0.0166, 0.0098],
      [0.0166, 0.0098],
      [0.0166, 0.022],
      [0.0112, shroudTopY],
      [-0.0112, shroudTopY],
      [-0.0166, 0.022],
    ];
    // Fixed front polygonal barrel block sits ahead of reciprocating slide (z in [0.077, 0.194])
    const shroudGeo = extrudeFrontProfile(
      shroudProfile,
      0.117,
      0,
      [{ kind: 'circle', cx: 0, cy: barrelY, r: 0.0068, segments: 12 }],
      3
    ).translate(0, 0, 0.1355);
    const boreRearNeck = buildHollowTubeZ(0.0095, 0.0064, 0.036, 0.077, 12, 0, 3).translate(
      0,
      barrelY,
      0
    );
    const boreMuzzleCrown = buildHollowTubeZ(
      0.0095,
      0.0064,
      0.194,
      barrelEndZ,
      12,
      0.0008,
      3
    ).translate(0, barrelY, 0);
    const frontRamp = extrudeSideProfile(
      [
        [0.17, shroudTopY],
        [0.19, shroudTopY],
        [0.188, 0.0525],
        [0.172, 0.046],
      ],
      0.0042,
      0,
      [],
      3
    );
    const hcBarrel = new THREE.Mesh(
      mergeClean([shroudGeo, boreRearNeck, boreMuzzleCrown, frontRamp], 3),
      mats.slideSteel
    );
    hcBarrel.name = 'HandCannon_PolygonalHeavyBarrel';
    hcBarrel.castShadow = true;
    barrelGroup.add(hcBarrel);
  } else {
    // Mates face-to-face against Chamber_Breech front (z = 0.036) with opposing normals
    const hollowBarrel = new THREE.Mesh(
      buildHollowTubeZ(0.007, 0.0045, 0.036, barrelEndZ, 12, 0.0008, 3),
      mats.machinedRail
    );
    hollowBarrel.position.set(0, barrelY, 0);
    hollowBarrel.name = 'Pistol_HollowBarrel';
    hollowBarrel.castShadow = true;
    barrelGroup.add(hollowBarrel);
  }

  const springLen = isSubcompact ? 0.056 : isHandcannon ? 0.118 : 0.086;
  const guideRod = new THREE.Mesh(
    projectPrimitive(
      new THREE.CylinderGeometry(0.0024, 0.0024, springLen + 0.004, 6).rotateX(Math.PI / 2),
      3
    ),
    mats.machinedRail
  );
  guideRod.position.set(0, 0.011, 0.042 + springLen * 0.5);
  barrelGroup.add(guideRod);

  const recoilSpringNode = new THREE.Mesh(
    buildHelicalSpringZ(0.004, 0.0008, springLen, 12),
    mats.internalMechanism
  );
  recoilSpringNode.position.set(0, 0.011, 0.042);
  recoilSpringNode.name = 'Pistol_HelicalRecoilSpring';
  barrelGroup.add(recoilSpringNode);
  ctx.receiverNode.add(barrelGroup);
  ctx.registerExplode(barrelGroup, [0, 0.015, 0.09]);

  // 3. Chamber Breech Block
  const chamberNode = new THREE.Group();
  chamberNode.name = 'Chamber_Breech';
  chamberNode.userData.weaponRole = 'chamber_breech';
  chamberNode.position.set(0, barrelY, 0.018);
  chamberNode.add(
    new THREE.Mesh(
      extrudeFrontProfile(
        [
          [-0.0088, -0.0074],
          [0.0088, -0.0074],
          [0.0088, 0.0092],
          [-0.0088, 0.0092],
        ],
        0.036,
        0,
        [{ kind: 'circle', cx: 0, cy: 0, r: isHandcannon ? 0.0064 : 0.005, segments: 8 }],
        3
      ),
      mats.machinedRail
    )
  );
  ctx.receiverNode.add(chamberNode);
  ctx.basePositions.Chamber_Breech = chamberNode.position.clone();

  // 4. Reciprocating Faceted Hollow Inverted-U Slide (strictly disjoint Z stations)
  const slideNode = new THREE.Group();
  slideNode.name = 'Slide_Blowback';
  slideNode.userData.weaponRole = 'slide_blowback';
  slideNode.position.set(0, barrelY, 0.028);

  const topY = isHandcannon ? 0.0185 : 0.0135;
  const shoulderY = isHandcannon ? 0.012 : 0.0085;
  const botY = isHandcannon ? -0.015 : -0.013;
  const innerW = halfW - 0.0032;

  const slideOuter: [number, number][] = [
    [-halfW, botY],
    [halfW, botY],
    [halfW, shoulderY],
    [halfW - 0.0044, topY],
    [-(halfW - 0.0044), topY],
    [-halfW, shoulderY],
  ];
  const slideHollowU: [number, number][] = [
    [-halfW, botY],
    [-innerW, botY],
    [-innerW, shoulderY + 0.001],
    [innerW, shoulderY + 0.001],
    [innerW, botY],
    [halfW, botY],
    [halfW, shoulderY],
    [halfW - 0.0044, topY],
    [-(halfW - 0.0044), topY],
    [-halfW, shoulderY],
  ];

  const frontSpan = isSubcompact ? 0.062 : isHandcannon ? 0.036 : 0.094;
  const frontCenterZ = 0.012 + frontSpan * 0.5;
  const muzzleBushingCenterZ = 0.012 + frontSpan + 0.004; // z in [0.012 + frontSpan, 0.020 + frontSpan]

  // Strictly partitioned Z stations:
  // [-0.107, -0.101] backplate -> [-0.101, -0.030] serrated rear -> [-0.030, +0.012] port bridge -> [+0.012, +0.012 + frontSpan] front
  const slideGeos: THREE.BufferGeometry[] = [
    extrudeFrontProfile(slideHollowU, 0.071, 0, [], 0).translate(0, 0, -0.0655),
    extrudeFrontProfile(slideHollowU, frontSpan, 0, [], 3).translate(0, 0, frontCenterZ),
    extrudeFrontProfile(
      [
        [innerW, botY],
        [halfW, botY],
        [halfW, shoulderY],
        [halfW - 0.0044, topY],
        [halfW - 0.0062, topY],
        [halfW - 0.0062, shoulderY + 0.001],
        [innerW, shoulderY + 0.001],
      ],
      0.042,
      0,
      [],
      3
    ).translate(0, 0, -0.009),
    new THREE.BoxGeometry(halfW - innerW, 0.006, 0.042).translate(
      -(innerW + halfW) * 0.5,
      botY + 0.003,
      -0.009
    ),
    extrudeFrontProfile(
      [
        [-halfW, botY],
        [-0.005, botY],
        [-0.005, 0.0045],
        [0.005, 0.0045],
        [0.005, botY],
        [halfW, botY],
        [halfW, shoulderY],
        [halfW - 0.0044, topY],
        [-(halfW - 0.0044), topY],
        [-halfW, shoulderY],
      ],
      0.006,
      0,
      [],
      3
    ).translate(0, 0, -0.104),
    new THREE.BoxGeometry(0.004, 0.0046, 0.008).translate(-0.0056, topY + 0.0023, -0.095),
    new THREE.BoxGeometry(0.004, 0.0046, 0.008).translate(0.0056, topY + 0.0023, -0.095),
  ];

  if (!isHandcannon) {
    slideGeos.push(
      extrudeFrontProfile(
        slideOuter,
        0.008,
        0,
        [
          { kind: 'circle', cx: 0, cy: 0.0, r: 0.0074, segments: 12 },
          { kind: 'circle', cx: 0, cy: -0.011, r: 0.0028, segments: 8 },
        ],
        3
      ).translate(0, 0, muzzleBushingCenterZ),
      new THREE.BoxGeometry(0.003, 0.0046, 0.01).translate(
        0,
        topY + 0.0023,
        0.012 + frontSpan - 0.006
      )
    );
  }

  const slideMain = new THREE.Mesh(mergeClean(slideGeos, 3), mats.slideSteel);
  slideMain.name = 'Slide_HollowMachinedBody';
  slideMain.castShadow = true;
  slideMain.receiveShadow = true;
  slideNode.add(slideMain);
  ctx.receiverNode.add(slideNode);
  ctx.basePositions.Slide_Blowback = slideNode.position.clone();
  ctx.registerExplode(slideNode, [0, 0.032, -0.065]);

  // 5. Combat Hammer
  const hammerNode = new THREE.Group();
  hammerNode.name = 'Hammer_Revolute';
  hammerNode.userData.weaponRole = 'hammer';
  hammerNode.position.set(0, 0.008, -0.064);
  hammerNode.add(
    new THREE.Mesh(
      extrudeSideProfile(
        [
          [-0.004, -0.004],
          [0.005, -0.004],
          [0.0045, 0.018],
          [-0.0135, 0.024],
          [-0.015, 0.018],
          [-0.0035, 0.01],
        ],
        0.007,
        0,
        [],
        3
      ),
      mats.internalMechanism
    )
  );
  ctx.receiverNode.add(hammerNode);
  ctx.basePositions.Hammer_Revolute = hammerNode.position.clone();

  // 6. Coaxially Tilted Magazine Channel + Detachable Magazine
  const magChannel = new THREE.Group();
  magChannel.name = 'Magazine_Channel';
  magChannel.position.set(0, -0.008, -0.048);
  magChannel.rotation.x = gripRakeRad;
  ctx.receiverNode.add(magChannel);

  const magNode = new THREE.Group();
  magNode.name = 'Magazine_Well';
  magNode.userData.weaponRole = 'magazine_well';
  magNode.position.set(0, 0, 0);
  magNode.add(buildBoxMagazine(false, loadout.magazine, mats, true));
  magChannel.add(magNode);
  ctx.basePositions.Magazine_Well = magNode.position.clone();
  ctx.registerExplode(magNode, [0, -0.11, 0]);

  return {
    slideNode,
    hammerNode,
    chamberNode,
    magNode,
    recoilSpringNode,
    railBridgeNode,
    effectiveMuzzlePos: [0, barrelY, barrelEndZ],
    boreRadius: isHandcannon ? 0.0095 : 0.007,
    portDoorPos: [-(halfW + 0.0002), barrelY - 0.0065, 0.019],
    portDoorSize: [0.04, 0.013],
  };
}
