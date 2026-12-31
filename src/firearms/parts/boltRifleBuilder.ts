import * as THREE from "three";
import {
    buildHollowTubeZ,
    buildMachinedBlock,
    buildStrutBetween,
    buildTurnedKnobAt,
    extrudeSideProfile,
    mergeClean,
} from "@khr3/cad/fabrication";
import { makeSocket } from "@khr3/cad/mesh";
import type { ModularLoadout, RifleChassisId } from "../physicsSchema.ts";
import type { ArmoryMaterials } from "../materials.ts";
import { buildRifleBoxMagazine } from "./magazineBuilder.ts";
import { RAIL_BASE_SKIRT_Y } from "./picatinnyRail.ts";
import type { AssemblyBuildContext } from "./revolverBuilder.ts";

export interface BoltRifleBuildResult {
  slideNode: THREE.Group;
  hammerNode: THREE.Group;
  magNode: THREE.Group;
  effectiveMuzzlePos: [number, number, number];
  boreRadius: number;
}

export function buildBoltRifleAssembly(
  loadout: ModularLoadout,
  mats: ArmoryMaterials,
  ctx: AssemblyBuildContext,
): BoltRifleBuildResult {
  const chassis: RifleChassisId = loadout.rifleChassis ?? "field-walnut";
  const isPrecision = chassis === "precision-marksman";
  const hasOptic = loadout.optic !== "iron";

  if (hasOptic || isPrecision) {
    ctx.topRailGroup.position.set(...ctx.railPos);
    ctx.receiverNode.add(ctx.topRailGroup);
    ctx.registerExplode(ctx.topRailGroup, [0, 0.045, 0]);

    ctx.opticMountGroup.position.set(ctx.railPos[0], ctx.railPos[1], ctx.railPos[2] + ctx.slotZ);
    ctx.receiverNode.add(ctx.opticMountGroup);
    ctx.registerExplode(ctx.opticMountGroup, [0, 0.095, 0]);
  } else {
    ctx.opticMountGroup.position.set(0, 0.0365, 0.205);
    const tangentLeaf = new THREE.Mesh(
      mergeClean(
        [
          buildMachinedBlock(0.015, 0.0046, 0.04, 0.0004, 3).translate(0, 0.0023, 0),
          buildMachinedBlock(0.0038, 0.006, 0.008, 0.0004, 3).translate(-0.0054, 0.0076, -0.011),
          buildMachinedBlock(0.0038, 0.006, 0.008, 0.0004, 3).translate(0.0054, 0.0076, -0.011),
        ],
        3,
      ),
      mats.darkGunmetal,
    );
    tangentLeaf.name = "BoltRifle_TangentRearIronSight";
    ctx.opticMountGroup.add(tangentLeaf);

    const adsEye = makeSocket("Socket_AdsEye", [0, 0.0077, -0.385]);
    ctx.opticMountGroup.add(adsEye);

    ctx.receiverNode.add(ctx.opticMountGroup);
  }

  const recRear = buildHollowTubeZ(0.0165, 0.0112, -0.082, 0.036, 12, 0, 3).translate(0, 0.024, 0);
  const recFrontRing = buildHollowTubeZ(0.0172, 0.0112, 0.118, 0.174, 12, 0, 3).translate(
    0,
    0.024,
    0,
  );
  const leftSideBridge = extrudeSideProfile(
    [
      [0.036, 0.012],
      [0.118, 0.012],
      [0.118, 0.037],
      [0.036, 0.037],
    ],
    0.0052,
    0,
    [],
    3,
  ).translate(0.0138, 0, 0);
  const lowerReceiverTang = buildMachinedBlock(0.0244, 0.0165, 0.252, 0.0005, 3).translate(
    0,
    0.00375,
    0.046,
  );

  const magWellH = 0.017;
  const magWellCenterY = -0.0045 - magWellH * 0.5;
  const magWellL = buildMachinedBlock(0.0044, magWellH, 0.074, 0.0004, 3).translate(
    -0.0144,
    magWellCenterY,
    0.084,
  );
  const magWellR = buildMachinedBlock(0.0044, magWellH, 0.074, 0.0004, 3).translate(
    0.0144,
    magWellCenterY,
    0.084,
  );
  const magWellF = buildMachinedBlock(0.0244, magWellH, 0.0055, 0.0004, 3).translate(
    0,
    magWellCenterY,
    0.11825,
  );
  const magWellB = buildMachinedBlock(0.0244, magWellH, 0.0055, 0.0004, 3).translate(
    0,
    magWellCenterY,
    0.04975,
  );

  const recGeos: THREE.BufferGeometry[] = [
    recRear,
    recFrontRing,
    leftSideBridge,
    lowerReceiverTang,
    magWellL,
    magWellR,
    magWellF,
    magWellB,
  ];
  if (hasOptic || isPrecision) {
    const saddleTopY = ctx.railPos[1] + RAIL_BASE_SKIRT_Y;
    const saddleBotY = 0.0345;
    recGeos.push(
      buildMachinedBlock(0.0156, saddleTopY - saddleBotY, 0.174, 0.0005, 3).translate(
        0,
        (saddleTopY + saddleBotY) * 0.5,
        0.035,
      ),
    );
  }

  const recMesh = new THREE.Mesh(mergeClean(recGeos, 3), mats.receiverShell);
  recMesh.name = "BoltRifle_TubularSteelReceiver";
  recMesh.castShadow = true;
  recMesh.receiveShadow = true;
  ctx.receiverNode.add(recMesh);
  ctx.receiverShellMeshes.push(recMesh);

  const stockGroup = new THREE.Group();
  stockGroup.name = isPrecision ? "BoltRifle_PrecisionChassisStock" : "BoltRifle_WalnutFieldStock";
  const stockMat = isPrecision ? mats.polymerGrip : mats.woodForend;
  const stockBand: 1 | 2 = isPrecision ? 2 : 1;

  const fullStockProfileZY: [number, number][] = isPrecision
    ? [
        [-0.31, -0.068],
        [-0.125, -0.022],
        [-0.084, -0.0012],
        [0.045, -0.0012],
        [0.046, -0.0225],
        [0.123, -0.0225],
        [0.132, -0.006],
        [0.305, -0.0008],
        [0.395, -0.0008],
        [0.448, 0.004],
        [0.466, 0.0105],
        [0.175, 0.0105],
        [-0.084, 0.0105],
        [-0.125, 0.026],
        [-0.225, 0.027],
        [-0.31, 0.018],
      ]
    : [
        [-0.306, -0.064],
        [-0.12, -0.024],
        [-0.084, -0.0012],
        [0.045, -0.0012],
        [0.046, -0.0225],
        [0.123, -0.0225],
        [0.134, -0.007],
        [0.305, -0.0008],
        [0.395, -0.0008],
        [0.448, 0.004],
        [0.465, 0.0105],
        [0.175, 0.0105],
        [-0.084, 0.0105],
        [-0.135, 0.023],
        [-0.235, 0.022],
        [-0.306, 0.015],
      ];

  const stockCutouts: [number, number][][] = isPrecision
    ? [
        [
          [-0.265, -0.04],
          [-0.165, -0.018],
          [-0.165, 0.006],
          [-0.265, 0.002],
        ],
      ]
    : [];

  const stockBodyGeo = extrudeSideProfile(
    fullStockProfileZY,
    0.0292,
    0.0022,
    stockCutouts,
    stockBand,
  );
  const stockBody = new THREE.Mesh(stockBodyGeo, stockMat);
  stockBody.castShadow = true;
  stockBody.receiveShadow = true;
  stockGroup.add(stockBody);

  const rearStockZ = isPrecision ? -0.31 : -0.306;
  const buttPadDepth = 0.014;
  const hardwareGeos: THREE.BufferGeometry[] = [
    buildMachinedBlock(0.032, 0.082, buttPadDepth, 0.0008, 3).translate(
      0,
      -0.024,
      rearStockZ - buttPadDepth * 0.5,
    ),
    buildMachinedBlock(0.035, 0.027, 0.015, 0.0006, 3).translate(0, 0.0165, 0.415),
    new THREE.CylinderGeometry(0.0032, 0.0032, 0.007, 8).translate(0, -0.0043, 0.415),
  ];
  const stockHardware = new THREE.Mesh(mergeClean(hardwareGeos, 3), mats.darkGunmetal);
  stockGroup.add(stockHardware);
  ctx.receiverNode.add(stockGroup);
  ctx.registerExplode(stockGroup, [0, -0.035, -0.065]);

  const barrelGroup = new THREE.Group();
  barrelGroup.name = "BoltRifle_BarrelGroup";
  const barrelRear = buildHollowTubeZ(0.0124, 0.0052, 0.174, 0.36, 12, 0, 3).translate(0, 0.024, 0);
  const barrelFront = buildHollowTubeZ(0.0098, 0.0052, 0.36, 0.68, 12, 0.0012, 3).translate(
    0,
    0.024,
    0,
  );
  const frontRamp = extrudeSideProfile(
    [
      [0.64, 0.0325],
      [0.67, 0.0325],
      [0.666, 0.0385],
      [0.648, 0.0385],
    ],
    0.0072,
    0,
    [],
    3,
  );
  const frontPost = buildMachinedBlock(0.0022, 0.006, 0.0045, 0.0003, 3).translate(0, 0.0415, 0.658);
  const frontHood = buildHollowTubeZ(0.0082, 0.0065, 0.647, 0.667, 12, 0, 3).translate(0, 0.044, 0);

  const bMesh = new THREE.Mesh(
    mergeClean([barrelRear, barrelFront, frontRamp, frontPost, frontHood], 3),
    mats.darkGunmetal,
  );
  bMesh.castShadow = true;
  barrelGroup.add(bMesh);
  ctx.receiverNode.add(barrelGroup);
  ctx.registerExplode(barrelGroup, [0, 0.014, 0.12]);

  const slideNode = new THREE.Group();
  slideNode.name = "Slide_Blowback";
  slideNode.userData.weaponRole = "slide_blowback";
  slideNode.position.set(0, 0.024, 0.01);

  const boltShroud = new THREE.CylinderGeometry(0.0112, 0.0104, 0.024, 12)
    .rotateX(Math.PI / 2)
    .translate(0, 0, -0.094);
  const boltRearShaft = new THREE.CylinderGeometry(0.0098, 0.0098, 0.017, 12)
    .rotateX(Math.PI / 2)
    .translate(0, 0, -0.0735);
  const boltCollar = new THREE.CylinderGeometry(0.0114, 0.0114, 0.018, 12)
    .rotateX(Math.PI / 2)
    .translate(0, 0, -0.056);
  const boltCyl = new THREE.CylinderGeometry(0.0098, 0.0098, 0.157, 12)
    .rotateX(Math.PI / 2)
    .translate(0, 0, 0.0315);

  const handleRoot: [number, number, number] = [-0.0108, 0.0005, -0.056];
  const handleTip: [number, number, number] = [-0.036, -0.0155, -0.065];
  const knobR = 0.0092;
  const neckR = 0.0036;
  const hdx = handleTip[0] - handleRoot[0];
  const hdy = handleTip[1] - handleRoot[1];
  const hdz = handleTip[2] - handleRoot[2];
  const hLen = Math.hypot(hdx, hdy, hdz);
  const stemEndT = Math.max(0.25, 1 - (knobR * 1.35) / hLen);
  const stemNeckEnd: [number, number, number] = [
    handleRoot[0] + hdx * stemEndT,
    handleRoot[1] + hdy * stemEndT,
    handleRoot[2] + hdz * stemEndT,
  ];
  const handleStem = buildStrutBetween(handleRoot, stemNeckEnd, 0.0046, neckR * 1.12, 14, 3);
  const handleKnob = buildTurnedKnobAt(handleRoot, handleTip, knobR, neckR, 14, 3);

  const boltMesh = new THREE.Mesh(
    mergeClean([boltShroud, boltRearShaft, boltCollar, boltCyl, handleStem, handleKnob], 3),
    mats.slideSteel,
  );
  boltMesh.name = "BoltRifle_TurnBoltAndKnob";
  boltMesh.castShadow = true;
  slideNode.add(boltMesh);
  ctx.receiverNode.add(slideNode);
  ctx.basePositions.Slide_Blowback = slideNode.position.clone();
  ctx.registerExplode(slideNode, [0, 0.028, -0.1]);

  const hammerNode = new THREE.Group();
  hammerNode.name = "Hammer_Revolute";
  hammerNode.userData.weaponRole = "hammer";
  hammerNode.position.set(0, 0.024, -0.098);
  hammerNode.add(
    new THREE.Mesh(
      extrudeSideProfile(
        [
          [-0.02, -0.003],
          [-0.0085, -0.003],
          [-0.0085, 0.009],
          [-0.015, 0.011],
          [-0.021, 0.004],
        ],
        0.0072,
        0,
        [],
        3,
      ),
      mats.machinedRail,
    ),
  );
  ctx.receiverNode.add(hammerNode);
  ctx.basePositions.Hammer_Revolute = hammerNode.position.clone();

  const magNode = new THREE.Group();
  magNode.name = "Magazine_Well";
  magNode.userData.weaponRole = "magazine_well";
  magNode.position.set(0, -0.0045, 0.084);
  magNode.add(buildRifleBoxMagazine(loadout.magazine, mats));
  ctx.receiverNode.add(magNode);
  ctx.basePositions.Magazine_Well = magNode.position.clone();
  ctx.registerExplode(magNode, [0, -0.11, 0]);

  return {
    slideNode,
    hammerNode,
    magNode,
    effectiveMuzzlePos: [0, 0.024, 0.68],
    boreRadius: 0.0098,
  };
}
