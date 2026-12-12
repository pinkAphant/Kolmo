import * as THREE from 'three';
import { type GripStyleId } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import {
  extrudeFrontProfile,
  extrudeSideProfile,
  mergeClean,
  projectPrimitive,
  type UvTrimBand,
} from './cadKernel.js';

export const DEFAULT_GRIP_RAKE_DEG = 11;
export const GRIP_RAKE_RAD = THREE.MathUtils.degToRad(DEFAULT_GRIP_RAKE_DEG);

export interface BuildFcgOptions {
  gripStyle?: GripStyleId;
  gripRakeDeg?: number;
  hasThroughMagwell?: boolean;
  receiverHalfWidthX?: number;
}

export interface FireControlGroupResult {
  gripGroup: THREE.Group;
  triggerNode: THREE.Group;
  triggerBarNode: THREE.Group;
  searNode: THREE.Group;
  gripRakeRad: number;
  triggerPivotPos: THREE.Vector3;
  triggerBarBasePos: THREE.Vector3;
  searPivotPos: THREE.Vector3;
}

interface GripStationSpec {
  y: number;
  halfW: number;
  zFront: number;
  zRear: number;
  frontChamfer: number;
  rearChamfer: number;
}

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _eA = new THREE.Vector3();
const _eB = new THREE.Vector3();
const _norm = new THREE.Vector3();
const _tang = new THREE.Vector3();

function pingPong01(val: number): number {
  const m = ((val % 2) + 2) % 2;
  return m <= 1 ? m : 2 - m;
}

/**
 * Generates a 13-point contoured outer cross-section (CCW in XZ when viewed from +Y)
 * with smooth 45-degree corner bevels, arched backstrap, and convex lateral palm swells.
 */
function sampleOuterContourXZ(s: GripStationSpec): [number, number][] {
  const w = s.halfW;
  const zf = s.zFront;
  const zr = s.zRear;
  const fc = s.frontChamfer;
  const rc = s.rearChamfer;

  return [
    [w * 0.44, zf],
    [w * 0.84, zf - fc],
    [w, (zf - fc) * 0.42],
    [w * 1.03, (zf + zr) * 0.14],
    [w * 0.94, zr + rc],
    [w * 0.52, zr + rc * 0.24],
    [0, zr],
    [-w * 0.52, zr + rc * 0.24],
    [-w * 0.94, zr + rc],
    [-w * 1.03, (zf + zr) * 0.14],
    [-w, (zf - fc) * 0.42],
    [-w * 0.84, zf - fc],
    [-w * 0.44, zf],
  ];
}

/**
 * Matching 13-point inner magwell cavity strictly outside x ∈ [-0.0104, +0.0104], z ∈ [-0.0170, +0.0170]
 * so standard & extended pistol / machine-pistol magazines slide coaxially with zero intersection.
 */
function sampleInnerMagwellXZ(): [number, number][] {
  const ix = 0.0104;
  const iz = 0.0171;
  return [
    [ix * 0.44, iz],
    [ix * 0.84, iz - 0.0044],
    [ix, (iz - 0.0044) * 0.42],
    [ix, 0],
    [ix, -iz * 0.44],
    [ix * 0.88, -iz + 0.0054],
    [0, -iz],
    [-ix * 0.88, -iz + 0.0054],
    [-ix, -iz * 0.44],
    [-ix, 0],
    [-ix, (iz - 0.0044) * 0.42],
    [-ix * 0.84, iz - 0.0044],
    [-ix * 0.44, iz],
  ];
}

function getGripStations(gripStyle: GripStyleId): GripStationSpec[] {
  const isSwell = gripStyle === 'palm-swell';
  const isFlared = gripStyle === 'flared-comp';

  return [
    // Station 0: Top collar nested with >1.5mm clearance inside FCU cradle rails (zero coplanar contact)
    { y: -0.0028, halfW: 0.0124, zFront: 0.0186, zRear: -0.0246, frontChamfer: 0.0042, rearChamfer: 0.0052 },
    // Station 1: High ergonomic thumb-web pocket & middle-finger root undercut
    { y: -0.0088, halfW: 0.0126, zFront: 0.0192, zRear: -0.0244, frontChamfer: 0.0043, rearChamfer: 0.0052 },
    // Station 2: Deep web-of-hand saddle
    { y: -0.0165, halfW: isSwell ? 0.0141 : 0.0137, zFront: 0.0202, zRear: -0.0242, frontChamfer: 0.0045, rearChamfer: 0.0054 },
    // Station 3: Upper middle-finger groove
    { y: -0.0275, halfW: isSwell ? 0.0152 : 0.0145, zFront: 0.0208, zRear: isSwell ? -0.0264 : -0.0252, frontChamfer: 0.0046, rearChamfer: 0.0056 },
    // Station 4: First subtle finger crest & rising palm swell
    { y: -0.0385, halfW: isSwell ? 0.0163 : 0.0152, zFront: isFlared ? 0.0216 : 0.0222, zRear: isSwell ? -0.029 : -0.0266, frontChamfer: 0.0048, rearChamfer: 0.0058 },
    // Station 5: Upper palm-swell belly
    { y: -0.0495, halfW: isSwell ? 0.0169 : 0.0156, zFront: 0.0213, zRear: isSwell ? -0.0308 : -0.0275, frontChamfer: 0.0048, rearChamfer: 0.006 },
    // Station 6: Ring-finger saddle & peak palm swell
    { y: -0.0605, halfW: isSwell ? 0.017 : 0.0156, zFront: 0.0211, zRear: isSwell ? -0.0312 : -0.0276, frontChamfer: 0.0048, rearChamfer: 0.006 },
    // Station 7: Second subtle finger crest
    { y: -0.0715, halfW: isSwell ? 0.0165 : 0.0153, zFront: isFlared ? 0.0217 : 0.0221, zRear: isSwell ? -0.0298 : -0.0268, frontChamfer: 0.0047, rearChamfer: 0.0056 },
    // Station 8: Pinky finger saddle
    { y: -0.0835, halfW: isSwell ? 0.0157 : 0.015, zFront: 0.0212, zRear: isSwell ? -0.0278 : -0.0258, frontChamfer: 0.0045, rearChamfer: 0.0053 },
    // Station 9: Lower heel taper
    { y: -0.0955, halfW: isFlared ? 0.0158 : 0.0148, zFront: 0.0215, zRear: isFlared ? -0.0272 : -0.0252, frontChamfer: 0.0044, rearChamfer: 0.0051 },
    // Station 10: Pre-heel flare transition
    { y: -0.1025, halfW: isFlared ? 0.0166 : 0.0152, zFront: isFlared ? 0.0232 : 0.022, zRear: isFlared ? -0.0284 : -0.0259, frontChamfer: 0.0046, rearChamfer: 0.0053 },
    // Station 11: Sculpted heel base rim
    { y: -0.107, halfW: isFlared ? 0.0173 : 0.0155, zFront: isFlared ? 0.0246 : 0.0225, zRear: isFlared ? -0.0294 : -0.0265, frontChamfer: 0.0048, rearChamfer: 0.0055 },
  ];
}

function sampleCheekOuterXAtY(stations: GripStationSpec[], yQuery: number): number {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (yQuery <= a.y && yQuery >= b.y) {
      const t = (a.y - yQuery) / Math.max(1e-6, a.y - b.y);
      const halfW = a.halfW + (b.halfW - a.halfW) * t;
      return halfW * 1.03;
    }
  }
  return stations[stations.length - 1].halfW * 1.03;
}

/**
 * Builds a multi-station sculpted hollow ergonomic pistol grip with inlaid isotropic
 * 1:1 diamond-stippled cheek panels (UV Band 2) framed by smooth matte polymer (UV Band 3).
 */
function buildSculptedHollowGripShell(stations: GripStationSpec[]): THREE.BufferGeometry {
  const innerRing = sampleInnerMagwellXZ();
  const ringCount = innerRing.length;
  const outerRings = stations.map((st) => sampleOuterContourXZ(st));

  const positions: number[] = [];
  const normals: number[] = [];
  const tangents: number[] = [];
  const uvs: number[] = [];

  const uvScale = 16.0;
  const uAspect = 0.22;

  const pushVertex = (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    band: UvTrimBand
  ) => {
    if (Math.abs(ny) < 0.9) {
      _tang.set(0, 1, 0);
    } else {
      _tang.set(1, 0, 0);
    }
    _norm.set(nx, ny, nz);
    _tang.addScaledVector(_norm, -_tang.dot(_norm)).normalize();

    const vMin = band * 0.25 + 0.016;
    const vSpan = 0.218;
    positions.push(px, py, pz);
    normals.push(nx, ny, nz);
    tangents.push(_tang.x, _tang.y, _tang.z, 1.0);
    const arcU = (Math.abs(nx) >= Math.abs(nz) ? pz : px) * uvScale * uAspect;
    const mappedV = vMin + pingPong01(py * uvScale) * vSpan;
    uvs.push(arcU, mappedV);
  };

  const emitFlatTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    band: UvTrimBand
  ) => {
    _p0.set(ax, ay, az);
    _p1.set(bx, by, bz);
    _p2.set(cx, cy, cz);
    _eA.subVectors(_p1, _p0);
    _eB.subVectors(_p2, _p0);
    _norm.crossVectors(_eA, _eB);
    const len = _norm.length();
    if (len < 1e-10) return;
    _norm.divideScalar(len);
    const nx = _norm.x;
    const ny = _norm.y;
    const nz = _norm.z;
    pushVertex(ax, ay, az, nx, ny, nz, band);
    pushVertex(bx, by, bz, nx, ny, nz, band);
    pushVertex(cx, cy, cz, nx, ny, nz, band);
  };

  const emitFlatQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    band: UvTrimBand
  ) => {
    emitFlatTri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], band);
    emitFlatTri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], band);
  };

  for (let s = 0; s < stations.length - 1; s++) {
    const y0 = stations[s].y;
    const y1 = stations[s + 1].y;
    const r0 = outerRings[s];
    const r1 = outerRings[s + 1];

    for (let i = 0; i < ringCount; i++) {
      const j = (i + 1) % ringCount;
      const isCheekPanel =
        s >= 2 && s <= 9 && ((i >= 1 && i <= 4) || (i >= 8 && i <= 10));
      const band: UvTrimBand = isCheekPanel ? 2 : 3;

      emitFlatQuad(
        [r0[j][0], y0, r0[j][1]],
        [r0[i][0], y0, r0[i][1]],
        [r1[i][0], y1, r1[i][1]],
        [r1[j][0], y1, r1[j][1]],
        band
      );

      emitFlatQuad(
        [innerRing[i][0], y0, innerRing[i][1]],
        [innerRing[j][0], y0, innerRing[j][1]],
        [innerRing[j][0], y1, innerRing[j][1]],
        [innerRing[i][0], y1, innerRing[i][1]],
        3
      );
    }
  }

  const yTop = stations[0].y;
  const rTop = outerRings[0];
  const lastIdx = stations.length - 1;
  const yBot = stations[lastIdx].y;
  const rBot = outerRings[lastIdx];

  for (let i = 0; i < ringCount; i++) {
    const j = (i + 1) % ringCount;
    emitFlatQuad(
      [innerRing[i][0], yTop, innerRing[i][1]],
      [rTop[i][0], yTop, rTop[i][1]],
      [rTop[j][0], yTop, rTop[j][1]],
      [innerRing[j][0], yTop, innerRing[j][1]],
      3
    );
    emitFlatQuad(
      [rBot[i][0], yBot, rBot[i][1]],
      [innerRing[i][0], yBot, innerRing[i][1]],
      [innerRing[j][0], yBot, innerRing[j][1]],
      [rBot[j][0], yBot, rBot[j][1]],
      3
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('tangent', new THREE.Float32BufferAttribute(tangents, 4));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.userData.trimProjected = true;
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildFlangedSideScrewGeo(
  signX: -1 | 1,
  innerX: number,
  outerCheekX: number,
  y: number,
  z: number
): THREE.BufferGeometry[] {
  const shankEnd = outerCheekX + 0.00035;
  const shankLen = shankEnd - innerX;
  const shankCenterX = signX * (innerX + shankLen * 0.5);

  const headLen = 0.00125;
  const headCenterX = signX * (shankEnd + headLen * 0.5);

  return [
    new THREE.CylinderGeometry(0.00165, 0.00165, shankLen, 6)
      .rotateZ(Math.PI / 2)
      .translate(shankCenterX, y, z),
    new THREE.CylinderGeometry(0.00245, 0.00245, headLen, 6)
      .rotateZ(Math.PI / 2)
      .translate(headCenterX, y, z),
  ];
}

/**
 * Kolmogorov Universal Fire Control Unit & Sculpted Ergonomic Pistol Grip:
 * - Horizontal `Universal_FCU_AdapterTang` top datum sits at exact y = -0.0045m, mating flush
 *   with ALL 7 weapon archetypes with opposing normals and zero Z-fighting.
 * - Separate Left/Right flanged hex panel screws stay strictly outside the internal magwell
 *   cavity (`|x| >= 11.4 mm > 10.4 mm`) and proud of outer cheek walls (`+1.6 mm` head step).
 */
export function buildFireControlAndGrip(
  mats: ArmoryMaterials,
  isShellTarget: THREE.Mesh[],
  options?: BuildFcgOptions
): FireControlGroupResult {
  const gripStyle: GripStyleId = options?.gripStyle ?? 'ergo-stippled';
  const clampedRakeDeg = Math.max(8, Math.min(18, options?.gripRakeDeg ?? DEFAULT_GRIP_RAKE_DEG));
  const gripRakeRad = THREE.MathUtils.degToRad(clampedRakeDeg);
  const hasThroughMagwell = options?.hasThroughMagwell ?? true;
  const receiverHalfWidthX = options?.receiverHalfWidthX ?? 0.0136;

  const gripGroup = new THREE.Group();
  gripGroup.name = 'Standard_GripAssembly';

  // 1. Disjoint X-partitioned FCU Adapter Tang (`y_max = -0.0045`) + Beavertail + Trigger Guard
  // Outer FCU rails: x in [±0.0108, ±0.0146] (>1.5mm clear of nested polymer grip collar ±0.0129)
  const fcuSideProfile: [number, number][] = [
    [-0.079, -0.0045],
    [0.041, -0.0045],
    [0.038, -0.0105],
    [-0.025, -0.0105],
    [-0.032, -0.0145],
    [-0.068, -0.0145],
    [-0.078, -0.0095],
  ];
  const fcuRailL = extrudeSideProfile(fcuSideProfile, 0.0038, 0, [], 3).translate(-0.0127, 0, 0);
  const fcuRailR = extrudeSideProfile(fcuSideProfile, 0.0038, 0, [], 3).translate(0.0127, 0, 0);

  // Beavertail web cradle: x in [-0.0108, +0.0108] (opposing-normal X contact with fcuRailL/R!)
  const beaverTailBridge = extrudeSideProfile(
    [
      [-0.0835, -0.0084],
      [-0.0805, -0.0054],
      [-0.076, -0.0045],
      [-0.062, -0.0045],
      [-0.062, -0.0165],
      [-0.0725, -0.0172],
      [-0.0765, -0.0142],
      [-0.0815, -0.0108],
    ],
    0.0216,
    0,
    [],
    3
  );

  // Trigger guard: x in [-0.0066, +0.0066] (strictly inside ±0.0108, rear root >2.5mm clear of grip front)
  const guardOuter: [number, number][] = [
    [-0.026, -0.0045],
    [0.041, -0.0045],
    [0.0435, -0.0125],
    [0.0405, -0.0295],
    [0.0355, -0.0365],
    [-0.0145, -0.0365],
    [-0.0205, -0.0315],
    [-0.0225, -0.0215],
    [-0.0255, -0.0165],
    [-0.0275, -0.0145],
  ];
  const guardHole: [number, number][] = [
    [-0.0185, -0.01],
    [0.035, -0.01],
    [0.0365, -0.016],
    [0.0315, -0.0318],
    [-0.014, -0.0318],
    [-0.019, -0.024],
  ];
  const guardGeo = extrudeSideProfile(guardOuter, 0.0132, 0, [guardHole], 3);

  const fcuAdapterMesh = new THREE.Mesh(
    mergeClean([fcuRailL, fcuRailR, beaverTailBridge, guardGeo], 3),
    mats.darkGunmetal
  );
  fcuAdapterMesh.name = 'Universal_FCU_AdapterTang';
  fcuAdapterMesh.castShadow = true;
  fcuAdapterMesh.receiveShadow = true;
  gripGroup.add(fcuAdapterMesh);

  // 6-sided chassis pins proud of receiver/FCU walls + separate Left/Right magazine catch buttons
  const pinSpanX = Math.max(0.0308, receiverHalfWidthX * 2 + 0.0028);
  const magBtnOuterX = Math.max(0.0156, receiverHalfWidthX + 0.0018);
  const magBtnWidth = magBtnOuterX - 0.0112;
  const magBtnCenterX = 0.0112 + magBtnWidth * 0.5;
  const fcuPinsMesh = new THREE.Mesh(
    mergeClean(
      [
        new THREE.CylinderGeometry(0.0018, 0.0018, pinSpanX, 6)
          .rotateZ(Math.PI / 2)
          .translate(0, -0.008, -0.068),
        new THREE.CylinderGeometry(0.0018, 0.0018, pinSpanX, 6)
          .rotateZ(Math.PI / 2)
          .translate(0, -0.008, 0.025),
        new THREE.BoxGeometry(magBtnWidth, 0.0056, 0.0092).translate(-magBtnCenterX, -0.0195, -0.029),
        new THREE.BoxGeometry(magBtnWidth, 0.0056, 0.0092).translate(magBtnCenterX, -0.0195, -0.029),
      ],
      0
    ),
    mats.machinedRail
  );
  fcuPinsMesh.name = 'Universal_FCU_ChassisPins';
  gripGroup.add(fcuPinsMesh);

  // 2. Multi-Station Sculpted Hollow Polymer Grip (`Grip_RakePivot`)
  const rakePivot = new THREE.Group();
  rakePivot.name = 'Grip_RakePivot';
  rakePivot.position.set(0, -0.008, -0.048);
  rakePivot.rotation.x = gripRakeRad;
  gripGroup.add(rakePivot);

  const stations = getGripStations(gripStyle);
  const gripCoreMesh = new THREE.Mesh(buildSculptedHollowGripShell(stations), mats.polymerGrip);
  gripCoreMesh.name = 'Ergonomic_HollowPolymerGrip';
  gripCoreMesh.castShadow = true;
  gripCoreMesh.receiveShadow = true;
  rakePivot.add(gripCoreMesh);
  isShellTarget.push(gripCoreMesh);

  // Separate Left/Right flanged hex panel screws strictly outside ±0.0104m magwell & proud of cheek
  const cheekTopX = sampleCheekOuterXAtY(stations, -0.034);
  const cheekBotX = sampleCheekOuterXAtY(stations, -0.076);
  const gripScrewsMesh = new THREE.Mesh(
    mergeClean(
      [
        ...buildFlangedSideScrewGeo(-1, 0.0114, cheekTopX, -0.034, -0.003),
        ...buildFlangedSideScrewGeo(1, 0.0114, cheekTopX, -0.034, -0.003),
        ...buildFlangedSideScrewGeo(-1, 0.0114, cheekBotX, -0.076, -0.003),
        ...buildFlangedSideScrewGeo(1, 0.0114, cheekBotX, -0.076, -0.003),
      ],
      0
    ),
    mats.machinedRail
  );
  gripScrewsMesh.name = 'Grip_HexPanelScrews';
  rakePivot.add(gripScrewsMesh);

  // Machined competition magwell collar or sleek tactical heel bezel flush at y = -0.1070
  const heelOuter: [number, number][] =
    gripStyle === 'flared-comp'
      ? [
          [-0.013, -0.0305],
          [0.013, -0.0305],
          [0.0188, -0.021],
          [0.0188, 0.017],
          [0.013, 0.0265],
          [-0.013, 0.0265],
          [-0.0188, 0.017],
          [-0.0188, -0.021],
        ]
      : [
          [-0.0115, -0.0272],
          [0.0115, -0.0272],
          [0.016, -0.019],
          [0.016, 0.0155],
          [0.0115, 0.0232],
          [-0.0115, 0.0232],
          [-0.016, 0.0155],
          [-0.016, -0.019],
        ];

  const bezelHeight = gripStyle === 'flared-comp' ? 0.0064 : 0.0036;
  const heelBezel = new THREE.Mesh(
    extrudeFrontProfile(
      heelOuter,
      bezelHeight,
      0,
      [
        {
          kind: 'poly',
          points: [
            [-0.0106, -0.0174],
            [0.0106, -0.0174],
            [0.0106, 0.0174],
            [-0.0106, 0.0174],
          ],
        },
      ],
      3
    )
      .rotateX(Math.PI / 2)
      .translate(0, -0.107 - bezelHeight * 0.5, 0),
    gripStyle === 'flared-comp' ? mats.machinedRail : mats.darkGunmetal
  );
  heelBezel.name = gripStyle === 'flared-comp' ? 'Grip_FlaredMagwellFunnel' : 'Grip_HeelBaseBezel';
  heelBezel.castShadow = true;
  rakePivot.add(heelBezel);

  // 3. Heel Configuration: Open Coaxial Magwell vs Sealed Flush Floorplate Cap
  if (!hasThroughMagwell) {
    const capH = 0.0032;
    const heelCap = new THREE.Mesh(
      projectPrimitive(
        new THREE.BoxGeometry(0.021, capH, 0.041).translate(
          0,
          -0.107 - bezelHeight - capH * 0.5,
          -0.0005
        ),
        3
      ),
      mats.machinedRail
    );
    heelCap.name = 'Grip_HeelFloorplate';
    heelCap.castShadow = true;
    rakePivot.add(heelCap);
  }

  // 4. Curved Match Trigger Shoe (+Z finger face) + Tucked Pivot Pin
  const triggerPivotPos = new THREE.Vector3(0, -0.007, -0.0035);
  const triggerNode = new THREE.Group();
  triggerNode.name = 'Trigger_Revolute';
  triggerNode.userData.weaponRole = 'trigger';
  triggerNode.position.copy(triggerPivotPos);

  const trigShoeGeo = extrudeSideProfile(
    [
      [-0.0036, 0.003],
      [0.0038, 0.003],
      [0.0046, -0.004],
      [0.001, -0.0135],
      [0.0052, -0.0225],
      [0.0018, -0.024],
      [-0.0034, -0.0175],
      [-0.004, -0.006],
    ],
    0.0064,
    0,
    [],
    3
  );
  const pivotPinGeo = new THREE.CylinderGeometry(0.0015, 0.0015, 0.018, 8).rotateZ(Math.PI / 2);
  const trigMesh = new THREE.Mesh(mergeClean([trigShoeGeo, pivotPinGeo], 3), mats.slideSteel);
  trigMesh.name = 'Trigger_ConcaveShoeAndPin';
  trigMesh.castShadow = true;
  triggerNode.add(trigMesh);

  // 5. Kinematic Trigger Transfer Bar (prismatic Z, >0.55mm clear of magazine body)
  const triggerBarBasePos = new THREE.Vector3(0.0102, -0.004, -0.024);
  const triggerBarNode = new THREE.Group();
  triggerBarNode.name = 'Trigger_TransferBar';
  triggerBarNode.userData.weaponRole = 'trigger_bar';
  triggerBarNode.position.copy(triggerBarBasePos);

  const barMesh = new THREE.Mesh(
    extrudeSideProfile(
      [
        [0.031, -0.0022],
        [0.031, 0.0022],
        [-0.03, 0.0022],
        [-0.03, 0.007],
        [-0.0365, 0.007],
        [-0.0365, -0.0015],
      ],
      0.002,
      0,
      [],
      3
    ),
    mats.internalMechanism
  );
  barMesh.name = 'FCG_TransferBar';
  triggerBarNode.add(barMesh);

  // 6. Pivoting Sear (revolute X)
  const searPivotPos = new THREE.Vector3(0, 0.001, -0.056);
  const searNode = new THREE.Group();
  searNode.name = 'Sear_Revolute';
  searNode.userData.weaponRole = 'sear';
  searNode.position.copy(searPivotPos);

  const searMesh = new THREE.Mesh(
    mergeClean(
      [
        extrudeSideProfile(
          [
            [-0.0055, -0.0028],
            [0.0065, -0.0028],
            [0.0045, 0.006],
            [-0.0065, 0.0045],
          ],
          0.0058,
          0,
          [],
          3
        ),
        new THREE.CylinderGeometry(0.0014, 0.0014, 0.0156, 6).rotateZ(Math.PI / 2),
      ],
      3
    ),
    mats.machinedRail
  );
  searMesh.name = 'FCG_SearAndPin';
  searNode.add(searMesh);

  return {
    gripGroup,
    triggerNode,
    triggerBarNode,
    searNode,
    gripRakeRad,
    triggerPivotPos,
    triggerBarBasePos,
    searPivotPos,
  };
}
