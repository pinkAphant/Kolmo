import * as THREE from "three";
import type { GripStyleId } from "../physicsSchema.ts";
import type { ArmoryMaterials } from "../materials.ts";
import {
    buildMachinedBlock,
    buildStrutBetween,
    extrudeFrontProfile,
    extrudeSideProfile,
    mergeClean,
} from "../fabrication.ts";
import { loftSolid } from "../../cad/solidRecorder.ts";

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
  gripRakeRad: number;
  triggerPivotPos: THREE.Vector3;
}

interface GripStationSpec {
  y: number;
  halfW: number;
  zFront: number;
  zRear: number;
  frontChamfer: number;
  rearChamfer: number;
}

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

function getGripStations(gripStyle: GripStyleId): GripStationSpec[] {
  const isSwell = gripStyle === "palm-swell";
  const isFlared = gripStyle === "flared-comp";

  return [
    { y: -0.0028, halfW: 0.0124, zFront: 0.0186, zRear: -0.0246, frontChamfer: 0.0042, rearChamfer: 0.0052 },
    { y: -0.0088, halfW: 0.0126, zFront: 0.0192, zRear: -0.0244, frontChamfer: 0.0043, rearChamfer: 0.0052 },
    { y: -0.0165, halfW: isSwell ? 0.0141 : 0.0137, zFront: 0.0202, zRear: -0.0242, frontChamfer: 0.0045, rearChamfer: 0.0054 },
    { y: -0.0275, halfW: isSwell ? 0.0152 : 0.0145, zFront: 0.0208, zRear: isSwell ? -0.0264 : -0.0252, frontChamfer: 0.0046, rearChamfer: 0.0056 },
    { y: -0.0385, halfW: isSwell ? 0.0163 : 0.0152, zFront: isFlared ? 0.0216 : 0.0222, zRear: isSwell ? -0.029 : -0.0266, frontChamfer: 0.0048, rearChamfer: 0.0058 },
    { y: -0.0495, halfW: isSwell ? 0.0169 : 0.0156, zFront: 0.0213, zRear: isSwell ? -0.0308 : -0.0275, frontChamfer: 0.0048, rearChamfer: 0.006 },
    { y: -0.0605, halfW: isSwell ? 0.017 : 0.0156, zFront: 0.0211, zRear: isSwell ? -0.0312 : -0.0276, frontChamfer: 0.0048, rearChamfer: 0.006 },
    { y: -0.0715, halfW: isSwell ? 0.0165 : 0.0153, zFront: isFlared ? 0.0217 : 0.0221, zRear: isSwell ? -0.0298 : -0.0268, frontChamfer: 0.0047, rearChamfer: 0.0056 },
    { y: -0.0835, halfW: isSwell ? 0.0157 : 0.015, zFront: 0.0212, zRear: isSwell ? -0.0278 : -0.0258, frontChamfer: 0.0045, rearChamfer: 0.0053 },
    { y: -0.0955, halfW: isFlared ? 0.0158 : 0.0148, zFront: 0.0215, zRear: isFlared ? -0.0272 : -0.0252, frontChamfer: 0.0044, rearChamfer: 0.0051 },
    { y: -0.1025, halfW: isFlared ? 0.0166 : 0.0152, zFront: isFlared ? 0.0232 : 0.022, zRear: isFlared ? -0.0284 : -0.0259, frontChamfer: 0.0046, rearChamfer: 0.0053 },
    { y: -0.107, halfW: isFlared ? 0.0173 : 0.0155, zFront: isFlared ? 0.0246 : 0.0225, zRear: isFlared ? -0.0294 : -0.0265, frontChamfer: 0.0048, rearChamfer: 0.0055 },
  ];
}

function sampleCheekOuterXAtY(stations: GripStationSpec[], yQuery: number): number {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i]!;
    const b = stations[i + 1]!;
    if (yQuery <= a.y && yQuery >= b.y) {
      const t = (a.y - yQuery) / Math.max(1e-6, a.y - b.y);
      const halfW = a.halfW + (b.halfW - a.halfW) * t;
      return halfW * 1.03;
    }
  }
  return stations[stations.length - 1]!.halfW * 1.03;
}

/** The grip's outer stations lofted into one solid. The magwell cavity it used to hollow out is filled. */
function buildSculptedHollowGripShell(stations: GripStationSpec[]): THREE.BufferGeometry {
  return loftSolid(stations.map((st) => sampleOuterContourXZ(st).map(([x, z]): [number, number, number] => [x, st.y, z])));
}

function buildFlangedSideScrewGeo(
  signX: -1 | 1,
  innerX: number,
  outerCheekX: number,
  y: number,
  z: number,
): THREE.BufferGeometry[] {
  const shankEnd = outerCheekX + 0.00035;
  const headLen = 0.00125;

  return [
    buildStrutBetween([signX * innerX, y, z], [signX * shankEnd, y, z], 0.00165, 0.00165, 6, 0),
    buildStrutBetween(
      [signX * shankEnd, y, z],
      [signX * (shankEnd + headLen), y, z],
      0.00245,
      0.00245,
      6,
      0,
    ),
  ];
}

export function buildFireControlAndGrip(
  mats: ArmoryMaterials,
  isShellTarget: THREE.Mesh[],
  options?: BuildFcgOptions,
): FireControlGroupResult {
  const gripStyle: GripStyleId = options?.gripStyle ?? "ergo-stippled";
  const clampedRakeDeg = Math.max(8, Math.min(18, options?.gripRakeDeg ?? DEFAULT_GRIP_RAKE_DEG));
  const gripRakeRad = THREE.MathUtils.degToRad(clampedRakeDeg);
  const hasThroughMagwell = options?.hasThroughMagwell ?? true;
  const receiverHalfWidthX = options?.receiverHalfWidthX ?? 0.0136;

  const gripGroup = new THREE.Group();
  gripGroup.name = "Standard_GripAssembly";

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
    3,
  );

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
    mats.darkGunmetal,
  );
  fcuAdapterMesh.name = "Universal_FCU_AdapterTang";
  fcuAdapterMesh.castShadow = true;
  fcuAdapterMesh.receiveShadow = true;
  gripGroup.add(fcuAdapterMesh);

  const pinSpanX = Math.max(0.0308, receiverHalfWidthX * 2 + 0.0028);
  const magBtnOuterX = Math.max(0.0156, receiverHalfWidthX + 0.0018);
  const magBtnWidth = magBtnOuterX - 0.0112;
  const magBtnCenterX = 0.0112 + magBtnWidth * 0.5;
  const fcuPinsMesh = new THREE.Mesh(
    mergeClean(
      [
        buildStrutBetween([-pinSpanX * 0.5, -0.008, -0.068], [pinSpanX * 0.5, -0.008, -0.068], 0.0018, 0.0018, 6, 0),
        buildStrutBetween([-pinSpanX * 0.5, -0.008, 0.025], [pinSpanX * 0.5, -0.008, 0.025], 0.0018, 0.0018, 6, 0),
        buildMachinedBlock(magBtnWidth, 0.0056, 0.0092, 0.0004, 0).translate(-magBtnCenterX, -0.0195, -0.029),
        buildMachinedBlock(magBtnWidth, 0.0056, 0.0092, 0.0004, 0).translate(magBtnCenterX, -0.0195, -0.029),
      ],
      0,
    ),
    mats.machinedRail,
  );
  fcuPinsMesh.name = "Universal_FCU_ChassisPins";
  gripGroup.add(fcuPinsMesh);

  const rakePivot = new THREE.Group();
  rakePivot.name = "Grip_RakePivot";
  rakePivot.position.set(0, -0.008, -0.048);
  rakePivot.rotation.x = gripRakeRad;
  gripGroup.add(rakePivot);

  const stations = getGripStations(gripStyle);
  const gripCoreMesh = new THREE.Mesh(buildSculptedHollowGripShell(stations), mats.polymerGrip);
  gripCoreMesh.name = "Ergonomic_HollowPolymerGrip";
  gripCoreMesh.castShadow = true;
  gripCoreMesh.receiveShadow = true;
  rakePivot.add(gripCoreMesh);
  isShellTarget.push(gripCoreMesh);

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
      0,
    ),
    mats.machinedRail,
  );
  gripScrewsMesh.name = "Grip_HexPanelScrews";
  rakePivot.add(gripScrewsMesh);

  const heelOuter: [number, number][] =
    gripStyle === "flared-comp"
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

  const bezelHeight = gripStyle === "flared-comp" ? 0.0064 : 0.0036;
  const heelBezel = new THREE.Mesh(
    extrudeFrontProfile(
      heelOuter,
      bezelHeight,
      0,
      [
        {
          kind: "poly",
          points: [
            [-0.0106, -0.0174],
            [0.0106, -0.0174],
            [0.0106, 0.0174],
            [-0.0106, 0.0174],
          ],
        },
      ],
      3,
    )
      .rotateX(Math.PI / 2)
      .translate(0, -0.107 - bezelHeight * 0.5, 0),
    gripStyle === "flared-comp" ? mats.machinedRail : mats.darkGunmetal,
  );
  heelBezel.name = gripStyle === "flared-comp" ? "Grip_FlaredMagwellFunnel" : "Grip_HeelBaseBezel";
  heelBezel.castShadow = true;
  rakePivot.add(heelBezel);

  if (!hasThroughMagwell) {
    const capH = 0.0032;
    const heelCap = new THREE.Mesh(
      buildMachinedBlock(0.021, capH, 0.041, 0.0004, 3).translate(
        0,
        -0.107 - bezelHeight - capH * 0.5,
        -0.0005,
      ),
      mats.machinedRail,
    );
    heelCap.name = "Grip_HeelFloorplate";
    heelCap.castShadow = true;
    rakePivot.add(heelCap);
  }

  const triggerPivotPos = new THREE.Vector3(0, -0.007, -0.0035);
  const triggerNode = new THREE.Group();
  triggerNode.name = "Trigger_Revolute";
  triggerNode.userData.weaponRole = "trigger";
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
    3,
  );
  const pivotPinGeo = buildStrutBetween([-0.009, 0, 0], [0.009, 0, 0], 0.0015, 0.0015, 8, 3);
  const trigMesh = new THREE.Mesh(mergeClean([trigShoeGeo, pivotPinGeo], 3), mats.slideSteel);
  trigMesh.name = "Trigger_ConcaveShoeAndPin";
  trigMesh.castShadow = true;
  triggerNode.add(trigMesh);

  return {
    gripGroup,
    triggerNode,
    gripRakeRad,
    triggerPivotPos,
  };
}
