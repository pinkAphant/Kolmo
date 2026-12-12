import * as THREE from 'three';
import { type MagazineVariantId } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import { buildSafeLathe, extrudeFrontProfile, mergeClean, projectPrimitive } from './cadKernel.js';

/**
 * Low-poly modular magazine builder supporting:
 * - Standard stick / double-stack magazine
 * - Extended stick magazine
 * - 50-Round Drum Cylinder (16-gon canister + winding key + non-overlapping feed tower)
 */
export function buildBoxMagazine(
  isSmg: boolean,
  variant: MagazineVariantId | boolean,
  mats: ArmoryMaterials,
  isGripFed: boolean = !isSmg
): THREE.Group {
  const resolvedVariant: MagazineVariantId =
    typeof variant === 'boolean' ? (variant ? 'extended' : 'standard') : variant;

  const mg = new THREE.Group();
  mg.name =
    resolvedVariant === 'drum'
      ? 'Magazine_50RdDrum'
      : isSmg
        ? 'SMG_StickMagazine'
        : 'Pistol_DoubleStackMagazine';

  const zLen = isSmg ? 0.034 : 0.029;
  const w = isSmg ? 0.021 : 0.0175;
  const wallT = 0.0016;

  const feedLipL = extrudeFrontProfile(
    [
      [-w * 0.5, -0.007],
      [-w * 0.5 + wallT, -0.007],
      [-w * 0.5 + wallT, 0.0022],
      [-w * 0.3, 0.0052],
      [-w * 0.5, 0.0032],
    ],
    zLen * 0.72,
    0,
    [],
    3
  ).translate(0, 0, -zLen * 0.14);

  const feedLipR = extrudeFrontProfile(
    [
      [w * 0.5 - wallT, -0.007],
      [w * 0.5, -0.007],
      [w * 0.5, 0.0032],
      [w * 0.3, 0.0052],
      [w * 0.5 - wallT, 0.0022],
    ],
    zLen * 0.72,
    0,
    [],
    3
  ).translate(0, 0, -zLen * 0.14);

  if (resolvedVariant === 'drum') {
    const towerTopY = -0.007;
    const towerBotY = isGripFed ? -0.118 : -0.026;
    const towerH = towerTopY - towerBotY;
    const drumR = isGripFed ? 0.056 : 0.064;
    const drumDepthZ = 0.038; // Proud of zLen (0.029..0.034) -> zero coplanar Z caps
    const drumCenterY = towerBotY - drumR + 0.012;

    const towerGeo = new THREE.BoxGeometry(w, towerH, zLen).translate(
      0,
      (towerTopY + towerBotY) * 0.5,
      0
    );

    const drumShellGeo = new THREE.CylinderGeometry(drumR, drumR, drumDepthZ, 16)
      .rotateX(Math.PI / 2)
      .translate(0, drumCenterY, 0);
    const hubLen = 0.003;
    const drumHubFront = new THREE.CylinderGeometry(drumR * 0.38, drumR * 0.38, hubLen, 12)
      .rotateX(Math.PI / 2)
      .translate(0, drumCenterY, drumDepthZ * 0.5 + hubLen * 0.5);
    const drumHubRear = new THREE.CylinderGeometry(drumR * 0.38, drumR * 0.38, hubLen, 12)
      .rotateX(Math.PI / 2)
      .translate(0, drumCenterY, -drumDepthZ * 0.5 - hubLen * 0.5);
    const winderKeyGeo = new THREE.BoxGeometry(drumR * 0.95, 0.007, 0.005).translate(
      0,
      drumCenterY,
      drumDepthZ * 0.5 + hubLen + 0.0025
    );

    const drumMesh = new THREE.Mesh(
      mergeClean([towerGeo, feedLipL, feedLipR, drumShellGeo, drumHubFront, drumHubRear], 3),
      mats.darkGunmetal
    );
    drumMesh.name = 'Magazine_DrumCanisterAndTower';
    drumMesh.castShadow = true;
    mg.add(drumMesh);

    const winderMesh = new THREE.Mesh(mergeClean([winderKeyGeo], 3), mats.slideSteel);
    winderMesh.name = 'Magazine_DrumWindingKey';
    mg.add(winderMesh);
  } else {
    const isExtended = resolvedVariant === 'extended';
    const h = (isSmg ? 0.165 : 0.112) + (isExtended ? 0.055 : 0);

    const bodyGeo = new THREE.BoxGeometry(w, h - 0.007, zLen).translate(
      0,
      -0.007 - (h - 0.007) * 0.5,
      0
    );

    const padGeo = extrudeFrontProfile(
      [
        [-w * 0.6, -h - 0.0095],
        [w * 0.6, -h - 0.0095],
        [w * 0.64, -h],
        [-w * 0.64, -h],
      ],
      zLen + 0.006,
      0,
      [],
      2
    );

    const magBody = new THREE.Mesh(
      mergeClean([bodyGeo, feedLipL, feedLipR, padGeo], 3),
      mats.darkGunmetal
    );
    magBody.name = 'Magazine_SteelBodyAndFeedLips';
    magBody.castShadow = true;
    mg.add(magBody);
  }

  // Seated top brass cartridge + copper FMJ ogive (flush opposing-normal contact at z = 0.007)
  const casingGeo = projectPrimitive(
    new THREE.CylinderGeometry(0.0043, 0.0043, 0.018, 10)
      .rotateX(Math.PI / 2)
      .translate(0, 0.0012, -0.002),
    3
  );
  const casing = new THREE.Mesh(casingGeo, mats.brass);
  casing.name = 'Magazine_TopCartridgeBrass';
  mg.add(casing);

  const bulletPts: [number, number][] = [
    [0.0041, 0.007],
    [0.0035, 0.012],
    [0.0001, 0.0175],
  ];
  const tip = new THREE.Mesh(
    buildSafeLathe(bulletPts, 10, true, 3).translate(0, 0.0012, 0),
    mats.copperTip
  );
  tip.name = 'Magazine_TopCartridgeTip';
  mg.add(tip);

  return mg;
}

/**
 * 7.62×51mm Bolt-Action Rifle Detachable Steel Box Magazine (5rd flush / 8rd extended).
 */
export function buildRifleBoxMagazine(
  variant: MagazineVariantId,
  mats: ArmoryMaterials
): THREE.Group {
  const mg = new THREE.Group();
  const isExtended = variant === 'extended' || variant === 'drum';
  mg.name = isExtended ? 'Rifle_8RdExtendedMagazine' : 'Rifle_5RdFlushMagazine';

  const w = 0.022;
  const zLen = 0.066;
  const bodyH = isExtended ? 0.088 : 0.046;
  const wallT = 0.0018;

  const feedLipL = extrudeFrontProfile(
    [
      [-w * 0.5, -0.006],
      [-w * 0.5 + wallT, -0.006],
      [-w * 0.5 + wallT, 0.003],
      [-w * 0.28, 0.006],
      [-w * 0.5, 0.004],
    ],
    zLen * 0.8,
    0,
    [],
    3
  ).translate(0, 0, -zLen * 0.06);

  const feedLipR = extrudeFrontProfile(
    [
      [w * 0.5 - wallT, -0.006],
      [w * 0.5, -0.006],
      [w * 0.5, 0.004],
      [w * 0.28, 0.006],
      [w * 0.5 - wallT, 0.003],
    ],
    zLen * 0.8,
    0,
    [],
    3
  ).translate(0, 0, -zLen * 0.06);

  const bodyGeo = new THREE.BoxGeometry(w, bodyH, zLen).translate(0, -0.006 - bodyH * 0.5, 0);
  const ribThick = 0.0018;
  const ribL = new THREE.BoxGeometry(ribThick, bodyH * 0.78, 0.012).translate(
    -w * 0.5 - ribThick * 0.5,
    -0.008 - bodyH * 0.45,
    0.006
  );
  const ribR = new THREE.BoxGeometry(ribThick, bodyH * 0.78, 0.012).translate(
    w * 0.5 + ribThick * 0.5,
    -0.008 - bodyH * 0.45,
    0.006
  );
  const floorPlate = extrudeFrontProfile(
    [
      [-w * 0.58, -0.006 - bodyH - 0.0085],
      [w * 0.58, -0.006 - bodyH - 0.0085],
      [w * 0.62, -0.006 - bodyH],
      [-w * 0.62, -0.006 - bodyH],
    ],
    zLen + 0.006,
    0,
    [],
    3
  );

  const magMesh = new THREE.Mesh(
    mergeClean([bodyGeo, ribL, ribR, feedLipL, feedLipR, floorPlate], 3),
    mats.darkGunmetal
  );
  magMesh.name = 'RifleMag_StampedSteelBox';
  magMesh.castShadow = true;
  mg.add(magMesh);

  // Top seated 7.62×51mm bottleneck brass round + copper spire-point tip (flush at z = 0.016)
  const caseGeo = projectPrimitive(
    new THREE.CylinderGeometry(0.0056, 0.0058, 0.044, 10)
      .rotateX(Math.PI / 2)
      .translate(0, 0.0022, -0.006),
    3
  );
  mg.add(new THREE.Mesh(caseGeo, mats.brass));

  const tipPts: [number, number][] = [
    [0.0041, 0.016],
    [0.0038, 0.023],
    [0.0001, 0.033],
  ];
  mg.add(
    new THREE.Mesh(buildSafeLathe(tipPts, 10, true, 3).translate(0, 0.0022, 0), mats.copperTip)
  );

  return mg;
}
