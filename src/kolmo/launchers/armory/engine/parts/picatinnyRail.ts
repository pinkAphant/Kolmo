import * as THREE from 'three';
import {
  type OpticAttachmentId,
  type UnderbarrelAttachmentId,
} from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import {
  buildSafeLathe,
  extrudeFrontProfile,
  extrudeSideProfile,
  mergeClean,
  projectPrimitive,
} from './cadKernel.js';

/** Shared MIL-STD-1913 XY datum constants in SI meters. */
export const RAIL_HALF_BASE = 0.0076;
export const RAIL_BASE_SKIRT_Y = -0.0012;
export const RAIL_SPINE_Y = 0.0026;
export const RAIL_EAR_X = 0.0106;
export const RAIL_EAR_Y = 0.0052;
export const RAIL_CROWN_X = 0.0086;
export const RAIL_CROWN_Y = 0.0076;
export const RAIL_PITCH = 0.01;
export const RAIL_LUG_LEN = 0.005;
export const CLAMP_DECK_Y = 0.0128;
export const CLAMP_SEAT_Y = CLAMP_DECK_Y;
export const CLAMP_OUTER_X = 0.0138;
export const CLAMP_OUTER_Y = RAIL_SPINE_Y + 0.0002;

/** Lug sits dead-flush on top of RAIL_SPINE_Y (opposing normals +Y vs -Y, zero coplanar overlap). */
const LUG_PROFILE: [number, number][] = [
  [-RAIL_HALF_BASE, RAIL_SPINE_Y],
  [RAIL_HALF_BASE, RAIL_SPINE_Y],
  [RAIL_EAR_X, RAIL_EAR_Y],
  [RAIL_CROWN_X, RAIL_CROWN_Y],
  [-RAIL_CROWN_X, RAIL_CROWN_Y],
  [-RAIL_EAR_X, RAIL_EAR_Y],
];

/**
 * 21.2 mm MIL-STD-1913 Picatinny rail.
 * Datum y = 0 is the nominal host surface; spine includes a 1.2 mm bedding skirt
 * (`RAIL_BASE_SKIRT_Y = -0.0012`) so host risers/receivers mate dead-flush at `RAIL_BASE_SKIRT_Y`.
 */
export function buildPicatinnyRailMesh(
  lengthM: number,
  mats: ArmoryMaterials,
  name = 'PicatinnyRail_21_2mm'
): { mesh: THREE.Mesh; slotCount: number; slotZPositions: number[] } {
  const slotCount = Math.max(3, Math.floor(lengthM / RAIL_PITCH));
  const actualLen = slotCount * RAIL_PITCH;

  const geos: THREE.BufferGeometry[] = [];

  const spineGeo = extrudeFrontProfile(
    [
      [-RAIL_HALF_BASE, RAIL_BASE_SKIRT_Y],
      [RAIL_HALF_BASE, RAIL_BASE_SKIRT_Y],
      [RAIL_HALF_BASE, RAIL_SPINE_Y],
      [-RAIL_HALF_BASE, RAIL_SPINE_Y],
    ],
    actualLen,
    0,
    [],
    3
  );
  geos.push(spineGeo);

  const lugBase = extrudeFrontProfile(LUG_PROFILE, RAIL_LUG_LEN, 0, [], 3);
  const startZ = -((slotCount - 1) * RAIL_PITCH) * 0.5;
  const slotZPositions: number[] = [];

  for (let i = 0; i < slotCount; i++) {
    const zLug = startZ + i * RAIL_PITCH;
    const lg = lugBase.clone();
    lg.translate(0, 0, zLug);
    lg.userData.trimProjected = true;
    geos.push(lg);
    if (i < slotCount - 1) {
      slotZPositions.push(zLug + RAIL_PITCH * 0.5);
    }
  }
  lugBase.dispose();

  const mesh = new THREE.Mesh(mergeClean(geos, 3), mats.machinedRail);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  return { mesh, slotCount, slotZPositions };
}

export function getOpticClampLengthM(optic: OpticAttachmentId): number {
  if (optic === 'iron') return 0.018;
  if (optic === 'red-dot') return 0.044;
  if (optic === 'holographic') return 0.056;
  if (optic === 'zoom-scope') return 0.088;
  return 0.072;
}

/**
 * Non-overlapping MIL-STD-1913 Dovetail C-Clamp Saddle:
 * 1. Monolithic `-X` fixed jaw & upper deck (`CLAMP_DECK_Y`) with machined `0.4 mm` clearance
 *    around the Picatinny dovetail ears and a recessed `+X` jaw pocket.
 * 2. Center cross-slot recoil stop key at `z = 0` (`width = 14.0 mm < 15.2 mm` spine, `z = 4.0 mm` in `5.0 mm` trough)
 *    flush against the clamp ceiling (`throatY`) with opposing normals and zero rail Z-fighting.
 * 3. Separate `+X` `ClampJawPlate` recessed `1.2 mm` in Z and `0.5 mm` in X/Y so zero faces share planes.
 */
export function buildPicatinnyDovetailClamp(
  clampLengthZ: number,
  mats: ArmoryMaterials,
  namePrefix: string
): THREE.Group {
  const g = new THREE.Group();
  g.name = `${namePrefix}_DovetailClamp`;

  const throatY = RAIL_CROWN_Y + 0.0004; // 0.0080
  const jawPocketX = RAIL_EAR_X + 0.0004; // 0.0110
  const jawPocketTopY = CLAMP_DECK_Y - 0.0024; // 0.0104

  const mainJawProfile: [number, number][] = [
    [-(RAIL_HALF_BASE + 0.0004), RAIL_SPINE_Y + 0.0004],
    [-(RAIL_EAR_X + 0.0004), RAIL_EAR_Y],
    [-(RAIL_CROWN_X + 0.0004), throatY],
    [jawPocketX, throatY],
    [jawPocketX, jawPocketTopY],
    [CLAMP_OUTER_X, jawPocketTopY],
    [CLAMP_OUTER_X, CLAMP_DECK_Y],
    [-CLAMP_OUTER_X, CLAMP_DECK_Y],
    [-CLAMP_OUTER_X, CLAMP_OUTER_Y],
  ];

  const keyBottomY = RAIL_SPINE_Y + 0.0004;
  const keyHeight = throatY - keyBottomY;
  const jawGeos: THREE.BufferGeometry[] = [
    extrudeFrontProfile(mainJawProfile, clampLengthZ, 0, [], 3),
    new THREE.BoxGeometry(
      (RAIL_HALF_BASE - 0.0006) * 2,
      keyHeight,
      Math.min(clampLengthZ - 0.004, 0.004)
    ).translate(0, (keyBottomY + throatY) * 0.5, 0),
  ];

  const mainJaw = new THREE.Mesh(mergeClean(jawGeos, 3), mats.darkGunmetal);
  mainJaw.name = `${namePrefix}_FixedJawBody`;
  mainJaw.castShadow = true;
  mainJaw.receiveShadow = true;
  g.add(mainJaw);

  const clampPlateProfile: [number, number][] = [
    [RAIL_CROWN_X + 0.0004, throatY - 0.0005],
    [RAIL_EAR_X + 0.0004, RAIL_EAR_Y],
    [RAIL_HALF_BASE + 0.0004, RAIL_SPINE_Y + 0.0004],
    [CLAMP_OUTER_X - 0.0006, CLAMP_OUTER_Y],
    [CLAMP_OUTER_X - 0.0006, jawPocketTopY - 0.0005],
    [jawPocketX + 0.0005, jawPocketTopY - 0.0005],
  ];
  const clampPlate = new THREE.Mesh(
    extrudeFrontProfile(clampPlateProfile, Math.max(0.008, clampLengthZ - 0.0024), 0, [], 3),
    mats.darkGunmetal
  );
  clampPlate.name = `${namePrefix}_ClampJawPlate`;
  clampPlate.castShadow = true;
  clampPlate.receiveShadow = true;
  g.add(clampPlate);

  // Recoil cross-bolt + hex thumb nut with proud step clearances (zero coplanar endcaps)
  const fasteners = new THREE.Mesh(
    mergeClean(
      [
        new THREE.CylinderGeometry(0.0018, 0.0018, 0.0352, 6)
          .rotateZ(Math.PI / 2)
          .translate(0, RAIL_EAR_Y, 0),
        new THREE.CylinderGeometry(0.0036, 0.0036, 0.0032, 6)
          .rotateZ(Math.PI / 2)
          .translate(-0.0154, RAIL_EAR_Y, 0),
      ],
      0
    ),
    mats.machinedRail
  );
  fasteners.name = `${namePrefix}_ClampFasteners`;
  g.add(fasteners);

  return g;
}

function attachAnchor(parent: THREE.Group, name: string, x: number, y: number, z: number): void {
  const anchor = new THREE.Object3D();
  anchor.name = name;
  anchor.position.set(x, y, z);
  parent.add(anchor);
}

/**
 * Crisp flat-shaded Picatinny optics seated dead-flush onto `CLAMP_DECK_Y` (opposing normals,
 * zero coplanar overlap), unobstructed reticle windows, and exact Socket_AdsEye / Socket_ScopeCamera anchors.
 */
export function buildPicatinnyOptic(
  optic: OpticAttachmentId,
  mats: ArmoryMaterials
): THREE.Group {
  const g = new THREE.Group();
  g.name = `Optic_${optic}`;

  if (optic === 'iron') {
    const clampLen = getOpticClampLengthM('iron');
    g.add(buildPicatinnyDovetailClamp(clampLen, mats, 'RearIron'));

    const earProfile: [number, number][] = [
      [-0.0102, CLAMP_DECK_Y],
      [0.0102, CLAMP_DECK_Y],
      [0.0102, 0.0258],
      [0.0064, 0.0258],
      [0.0064, 0.0162],
      [-0.0064, 0.0162],
      [-0.0064, 0.0258],
      [-0.0102, 0.0258],
    ];
    const ears = new THREE.Mesh(
      extrudeFrontProfile(earProfile, 0.011, 0, [], 3),
      mats.slideSteel
    );
    ears.name = 'Iron_ApertureEars';
    ears.castShadow = true;
    g.add(ears);

    const ring = new THREE.Mesh(
      extrudeFrontProfile(
        [
          [-0.0052, -0.0048],
          [0.0052, -0.0048],
          [0.0052, 0.0052],
          [-0.0052, 0.0052],
        ],
        0.0024,
        0,
        [{ kind: 'circle', cx: 0, cy: 0, r: 0.0034, segments: 6 }],
        3
      ),
      mats.emissiveAccent
    );
    ring.position.set(0, 0.021, 0);
    ring.name = 'Iron_ApertureRing';
    g.add(ring);
    attachAnchor(g, 'Socket_AdsEye', 0, 0.021, -0.14);
    return g;
  }

  if (optic === 'red-dot') {
    const clampLen = getOpticClampLengthM('red-dot');
    g.add(buildPicatinnyDovetailClamp(clampLen, mats, 'RedDot'));

    const deckTopY = 0.0186;
    const deck = new THREE.Mesh(
      extrudeFrontProfile(
        [
          [-0.0128, CLAMP_DECK_Y],
          [0.0128, CLAMP_DECK_Y],
          [0.0132, deckTopY],
          [-0.0132, deckTopY],
        ],
        clampLen - 0.002,
        0,
        [],
        3
      ),
      mats.slideSteel
    );
    deck.name = 'RedDot_Chassis';
    deck.castShadow = true;
    g.add(deck);

    const hoodProfile: [number, number][] = [
      [-0.013, deckTopY],
      [-0.013, 0.0338],
      [-0.008, 0.0386],
      [0.008, 0.0386],
      [0.013, 0.0338],
      [0.013, deckTopY],
      [0.0104, deckTopY],
      [0.0104, 0.0326],
      [0.007, 0.036],
      [-0.007, 0.036],
      [-0.0104, 0.0326],
      [-0.0104, deckTopY],
    ];
    const hood = new THREE.Mesh(extrudeFrontProfile(hoodProfile, 0.016, 0, [], 3), mats.slideSteel);
    hood.position.z = 0.008;
    hood.name = 'RedDot_BeveledHood';
    hood.castShadow = true;
    g.add(hood);

    const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.0198, 0.016), mats.redDotShader);
    lens.position.set(0, 0.0276, 0.008);
    lens.name = 'RedDot_Lens';
    lens.userData.opticLensType = 'red-dot';
    g.add(lens);
    attachAnchor(g, 'Socket_AdsEye', 0, 0.0276, -0.13);
    return g;
  }

  if (optic === 'holographic') {
    const clampLen = getOpticClampLengthM('holographic');
    g.add(buildPicatinnyDovetailClamp(clampLen, mats, 'Holo'));

    const baseTopY = 0.0212;
    const baseDeck = new THREE.Mesh(
      extrudeFrontProfile(
        [
          [-0.0146, CLAMP_DECK_Y],
          [0.0146, CLAMP_DECK_Y],
          [0.0156, baseTopY],
          [-0.0156, baseTopY],
        ],
        clampLen - 0.002,
        0,
        [],
        3
      ),
      mats.darkGunmetal
    );
    baseDeck.name = 'Holo_BaseDeck';
    baseDeck.castShadow = true;
    g.add(baseDeck);

    const batHousing = new THREE.Mesh(
      projectPrimitive(
        new THREE.CylinderGeometry(0.0036, 0.0036, 0.0332, 8)
          .rotateZ(Math.PI / 2)
          .translate(0, 0.017, 0.0195),
        3
      ),
      mats.darkGunmetal
    );
    batHousing.name = 'Holo_TransverseBatteryHousing';
    g.add(batHousing);

    const outerHoodProfile: [number, number][] = [
      [-0.0164, baseTopY],
      [-0.0164, 0.0412],
      [-0.011, 0.0466],
      [0.011, 0.0466],
      [0.0164, 0.0412],
      [0.0164, baseTopY],
      [0.0132, baseTopY],
      [0.0132, 0.0398],
      [0.0094, 0.0434],
      [-0.0094, 0.0434],
      [-0.0132, 0.0398],
      [-0.0132, baseTopY],
    ];
    const outerHood = new THREE.Mesh(
      extrudeFrontProfile(outerHoodProfile, 0.036, 0, [], 3),
      mats.slideSteel
    );
    outerHood.position.z = -0.006;
    outerHood.name = 'Holo_ProtectiveHood';
    outerHood.castShadow = true;
    g.add(outerHood);

    const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.0252, 0.0212), mats.holoShader);
    lens.position.set(0, 0.0325, -0.004);
    lens.name = 'Holographic_Lens';
    lens.userData.opticLensType = 'holographic';
    g.add(lens);
    attachAnchor(g, 'Socket_AdsEye', 0, 0.0325, -0.14);
    return g;
  }

  if (optic === 'zoom-scope') {
    const clampLen = getOpticClampLengthM('zoom-scope');
    g.add(buildPicatinnyDovetailClamp(clampLen, mats, 'ZoomScope'));

    const ringProfile: [number, number][] = [
      [-0.0118, CLAMP_DECK_Y],
      [0.0118, CLAMP_DECK_Y],
      [0.019, 0.027],
      [0.019, 0.044],
      [0.0115, 0.0535],
      [-0.0115, 0.0535],
      [-0.019, 0.044],
      [-0.019, 0.027],
    ];
    const ringA = extrudeFrontProfile(
      ringProfile,
      0.014,
      0,
      [{ kind: 'circle', cx: 0, cy: 0.0355, r: 0.0152, segments: 14 }],
      3
    ).translate(0, 0, -0.03);
    const ringB = extrudeFrontProfile(
      ringProfile,
      0.014,
      0,
      [{ kind: 'circle', cx: 0, cy: 0.0355, r: 0.0152, segments: 14 }],
      3
    ).translate(0, 0, 0.03);
    const ringsMesh = new THREE.Mesh(mergeClean([ringA, ringB], 3), mats.darkGunmetal);
    ringsMesh.name = 'ZoomScope_Twin30mmRings';
    ringsMesh.castShadow = true;
    g.add(ringsMesh);

    const tubePts: [number, number][] = [
      [0.0162, -0.108],
      [0.0205, -0.106],
      [0.0205, -0.072],
      [0.0155, -0.062],
      [0.0148, -0.056],
      [0.0148, 0.046],
      [0.0235, 0.078],
      [0.0235, 0.128],
      [0.0202, 0.128],
      [0.0202, 0.112],
    ];
    const scopeTube = new THREE.Mesh(buildSafeLathe(tubePts, 14, true, 3), mats.darkGunmetal);
    scopeTube.position.set(0, 0.0355, 0);
    scopeTube.name = 'ZoomScope_MainTube30mm';
    scopeTube.castShadow = true;
    g.add(scopeTube);

    const saddleProfile: [number, number][] = [
      [-0.0124, CLAMP_DECK_Y],
      [0.0124, CLAMP_DECK_Y],
      [0.0175, 0.024],
      [0.0175, 0.047],
      [0.012, 0.0525],
      [-0.012, 0.0525],
      [-0.0175, 0.047],
      [-0.0175, 0.024],
    ];
    const turretGeos = [
      extrudeFrontProfile(
        saddleProfile,
        0.024,
        0,
        [{ kind: 'circle', cx: 0, cy: 0.0355, r: 0.0152, segments: 14 }],
        3
      ),
      new THREE.CylinderGeometry(0.0102, 0.0108, 0.011, 12).translate(0, 0.058, 0),
      new THREE.CylinderGeometry(0.0092, 0.0098, 0.01, 12)
        .rotateZ(Math.PI / 2)
        .translate(-0.0225, 0.0355, 0),
      new THREE.CylinderGeometry(0.0086, 0.0092, 0.009, 12)
        .rotateZ(Math.PI / 2)
        .translate(0.022, 0.0355, 0),
      new THREE.CylinderGeometry(0.0182, 0.0182, 0.012, 14)
        .rotateX(Math.PI / 2)
        .translate(0, 0.0355, -0.055),
      new THREE.BoxGeometry(0.004, 0.01, 0.006).translate(0, 0.0587, -0.055),
    ];
    const turrets = new THREE.Mesh(mergeClean(turretGeos, 3), mats.machinedRail);
    turrets.name = 'ZoomScope_TurretsAndThrowLever';
    turrets.castShadow = true;
    g.add(turrets);

    const lensRear = new THREE.Mesh(new THREE.CircleGeometry(0.0168, 14), mats.zoomScopeShader);
    lensRear.position.set(0, 0.0355, -0.1072);
    lensRear.rotation.y = Math.PI;
    lensRear.name = 'ZoomScope_OcularLens';
    lensRear.userData.opticLensType = 'zoom-scope';
    lensRear.userData.isScopeOcular = true;
    g.add(lensRear);

    const lensFront = new THREE.Mesh(
      projectPrimitive(new THREE.CircleGeometry(0.0198, 14), 3),
      mats.emissiveAccent
    );
    lensFront.position.set(0, 0.0355, 0.122);
    lensFront.name = 'ZoomScope_ObjectiveLens';
    lensFront.userData.opticLensType = 'zoom-scope';
    lensFront.userData.isScopeObjective = true;
    g.add(lensFront);

    attachAnchor(g, 'Socket_ScopeCamera', 0, 0.0355, 0.132);
    attachAnchor(g, 'Socket_AdsEye', 0, 0.0355, -0.162);
    return g;
  }

  // Thermal IR FLIR Scope seated dead-flush onto CLAMP_DECK_Y
  const clampLen = getOpticClampLengthM('thermal-ir');
  g.add(buildPicatinnyDovetailClamp(clampLen, mats, 'ThermalIR'));

  const flirHousingProfile: [number, number][] = [
    [-0.0155, CLAMP_DECK_Y],
    [0.0155, CLAMP_DECK_Y],
    [0.021, 0.022],
    [0.021, 0.046],
    [0.015, 0.0525],
    [-0.015, 0.0525],
    [-0.021, 0.046],
    [-0.021, 0.022],
  ];
  const flirBox = extrudeFrontProfile(flirHousingProfile, 0.068, 0, [], 3);
  const keypad = new THREE.BoxGeometry(0.018, 0.0042, 0.034).translate(0, 0.0546, -0.005);
  const batCap = new THREE.CylinderGeometry(0.0095, 0.0095, 0.009, 8)
    .rotateZ(Math.PI / 2)
    .translate(0.0255, 0.032, 0.012);
  const flirMain = new THREE.Mesh(mergeClean([flirBox, keypad, batCap], 3), mats.slideSteel);
  flirMain.name = 'ThermalIR_FlirHousing';
  flirMain.castShadow = true;
  g.add(flirMain);

  const objPts: [number, number][] = [
    [0.0165, 0.034],
    [0.022, 0.052],
    [0.022, 0.082],
    [0.0185, 0.082],
  ];
  const objShroud = new THREE.Mesh(buildSafeLathe(objPts, 12, true, 3), mats.darkGunmetal);
  objShroud.position.set(0, 0.034, 0);
  objShroud.name = 'ThermalIR_GermaniumShroud';
  objShroud.castShadow = true;
  g.add(objShroud);

  const eyePts: [number, number][] = [
    [0.014, -0.074],
    [0.0175, -0.072],
    [0.0165, -0.034],
    [0.0135, -0.034],
  ];
  const eyeCup = new THREE.Mesh(buildSafeLathe(eyePts, 12, true, 2), mats.polymerGrip);
  eyeCup.position.set(0, 0.034, 0);
  eyeCup.name = 'ThermalIR_RubberEyecup';
  g.add(eyeCup);

  const lensRear = new THREE.Mesh(new THREE.CircleGeometry(0.0146, 14), mats.thermalIrShader);
  lensRear.position.set(0, 0.034, -0.0732);
  lensRear.rotation.y = Math.PI;
  lensRear.name = 'ThermalIR_Eyepiece';
  lensRear.userData.opticLensType = 'thermal-ir';
  lensRear.userData.isScopeOcular = true;
  g.add(lensRear);

  const lensFront = new THREE.Mesh(
    projectPrimitive(new THREE.CircleGeometry(0.018, 14), 3),
    mats.darkGunmetal
  );
  lensFront.position.set(0, 0.034, 0.079);
  lensFront.name = 'ThermalIR_GermaniumLens';
  lensFront.userData.opticLensType = 'thermal-ir';
  lensFront.userData.isScopeObjective = true;
  g.add(lensFront);

  attachAnchor(g, 'Socket_ScopeCamera', 0, 0.034, 0.088);
  attachAnchor(g, 'Socket_AdsEye', 0, 0.034, -0.155);

  return g;
}

/**
 * Crisp flat-shaded Underbarrel Attachments mounted via an inverted 21.2 mm Picatinny C-Clamp
 * seated dead-flush at `-CLAMP_DECK_Y`.
 * For `laser-lam`, builds a hollow 8-gon bezel (`inner r = 5.0 mm`) around an 8-gon `LAM_EmitterAperture`
 * with `Socket_LaserEmitter` co-located at `(0, -0.024, 0.0342)` so the laser beam shares exact vertices!
 */
export function buildUnderbarrelAttachment(
  kind: UnderbarrelAttachmentId,
  mats: ArmoryMaterials
): THREE.Group | null {
  if (kind === 'none') return null;

  const g = new THREE.Group();
  g.name = `Underbarrel_${kind}`;

  const clampLen = kind === 'laser-lam' ? 0.054 : kind === 'angled-grip' ? 0.06 : 0.044;
  const clamp = buildPicatinnyDovetailClamp(clampLen, mats, 'Under');
  // R_y(pi) * R_z(pi) maps (x, y, z) -> (x, -y, -z) with det = +1: keeps monolithic jaw on -X & outward normals!
  clamp.rotation.set(0, Math.PI, Math.PI);
  g.add(clamp);

  if (kind === 'laser-lam') {
    const body = new THREE.Mesh(
      extrudeFrontProfile(
        [
          [-0.013, -CLAMP_DECK_Y],
          [0.013, -CLAMP_DECK_Y],
          [0.013, -0.032],
          [0.009, -0.0355],
          [-0.009, -0.0355],
          [-0.013, -0.032],
        ],
        0.05,
        0,
        [],
        2
      ),
      mats.polymerGrip
    );
    body.name = 'LAM_Housing';
    body.castShadow = true;
    g.add(body);

    const bezelOuter: [number, number][] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      bezelOuter.push([Math.cos(a) * 0.0076, Math.sin(a) * 0.0076]);
    }
    const bezel = new THREE.Mesh(
      extrudeFrontProfile(
        bezelOuter,
        0.0092,
        0,
        [{ kind: 'circle', cx: 0, cy: 0, r: 0.005, segments: 8 }],
        3
      ),
      mats.machinedRail
    );
    bezel.position.set(0, -0.024, 0.0296); // z in [0.0250, 0.0342], dead-flush against LAM_Housing z = 0.0250
    bezel.name = 'LAM_Bezel';
    bezel.castShadow = true;
    g.add(bezel);

    const emitter = new THREE.Mesh(
      projectPrimitive(new THREE.CircleGeometry(0.005, 8), 3),
      mats.emissiveAccent
    );
    emitter.position.set(0, -0.024, 0.0342);
    emitter.name = 'LAM_EmitterAperture';
    g.add(emitter);

    attachAnchor(g, 'Socket_LaserEmitter', 0, -0.024, 0.0342);
  } else if (kind === 'angled-grip') {
    const afg = new THREE.Mesh(
      extrudeSideProfile(
        [
          [-0.028, -CLAMP_DECK_Y],
          [0.028, -CLAMP_DECK_Y],
          [0.026, -0.026],
          [-0.014, -0.045],
          [-0.028, -0.041],
        ],
        0.023,
        0,
        [],
        2
      ),
      mats.polymerGrip
    );
    afg.name = 'AFG_AngledForegrip';
    afg.castShadow = true;
    g.add(afg);
  } else {
    const pts: [number, number][] = [
      [0.0001, -0.075],
      [0.009, -0.075],
      [0.0125, -0.068],
      [0.0125, 0],
    ];
    const vg = new THREE.Mesh(buildSafeLathe(pts, 8, false, 2), mats.polymerGrip);
    vg.position.set(0, -CLAMP_DECK_Y, 0);
    vg.name = 'VFG_VerticalStub';
    vg.castShadow = true;
    g.add(vg);
  }

  return g;
}
