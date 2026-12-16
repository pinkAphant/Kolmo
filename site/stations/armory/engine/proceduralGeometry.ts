import * as THREE from 'three';
import {
  AmmoCrafterSpec,
  CustomCadPartSpec,
  IkAnchorId,
  ImportedPartTag,
  ImportedRoleId,
  InspectablePartMeta,
  ModularLoadout,
  MovablePartId,
  VacantSocketPreviewSpec,
  WeaponArchetypeId,
  WeaponSocketId,
} from '../types/physicsSchema';
import { ArmoryMaterials } from './materials';
import { DEFAULT_AMMO_CRAFTER, WEAPON_ARCHETYPES } from './weaponSpecs';
import {
  buildCustomCadPartGroup,
  buildHelicalSpringZ,
  buildHollowTubeZ,
  buildSafeLathe,
  extrudeFrontProfile,
  extrudeSideProfile,
  mergeClean,
  projectPrimitive,
} from './parts/cadKernel';
import { buildFireControlAndGrip } from './parts/fireControlGroup';
import { buildBoxMagazine, buildRifleBoxMagazine } from './parts/magazineBuilder';
import { buildMuzzleAttachment } from './parts/muzzleDevices';
import {
  buildPicatinnyOptic,
  buildPicatinnyRailMesh,
  buildUnderbarrelAttachment,
  getOpticClampLengthM,
  RAIL_BASE_SKIRT_Y,
  RAIL_PITCH,
} from './parts/picatinnyRail';
import { buildBoltRifleAssembly } from './parts/boltRifleBuilder';
import { buildPistolVariantAssembly } from './parts/pistolVariants';
import { buildRevolverAssembly, buildRotaryLauncherAssembly } from './parts/revolverBuilder';

export { buildPicatinnyRailMesh, buildPicatinnyOptic, buildUnderbarrelAttachment };
export { buildMuzzleAttachment };
export { extrudeSideProfile };

export interface ExplodableAssemblyPart {
  node: THREE.Object3D;
  basePos: THREE.Vector3;
  explodeOffset: THREE.Vector3;
}

export interface BuiltWeaponRig {
  root: THREE.Group;
  receiverNode: THREE.Group;
  receiverShellMeshes: THREE.Mesh[];
  slideNode: THREE.Group | null;
  pumpNode: THREE.Group | null;
  hammerNode: THREE.Group | null;
  triggerNode: THREE.Group;
  triggerBarNode: THREE.Group;
  searNode: THREE.Group;
  recoilSpringNode: THREE.Mesh | null;
  chamberNode: THREE.Group | null;
  magNode: THREE.Group | null;
  extractorNode: THREE.Group | null;
  chamberCartridges: THREE.Group[];
  customCadNode: THREE.Group | null;
  scopeCameraAnchor: THREE.Object3D | null;
  adsEyeAnchor: THREE.Object3D | null;
  scopeOcularMesh: THREE.Mesh | null;
  laserEmitterNode: THREE.Object3D | null;
  basePositions: Record<string, THREE.Vector3>;
  movableParts: Partial<Record<MovablePartId, THREE.Object3D>>;
  ikNodes: Record<IkAnchorId, THREE.Object3D>;
  socketNodes: Partial<Record<WeaponSocketId, THREE.Object3D>>;
  vacantSockets: VacantSocketPreviewSpec[];
  opticMountGroup: THREE.Group;
  assemblyParts: ExplodableAssemblyPart[];
  railSlotCount: number;
  buildDroppedMagMesh: () => THREE.Group;
  dispose: () => void;
}

function tagMovableSubtree(node: THREE.Object3D, partId: MovablePartId): void {
  node.userData.movablePartId = partId;
  node.traverse((child) => {
    child.userData.movablePartId = partId;
  });
}

export function countObjectTriangles(node: THREE.Object3D): number {
  let tris = 0;
  node.traverse((child) => {
    if (child instanceof THREE.Mesh && child.geometry) {
      const g = child.geometry;
      if (g.index) tris += Math.round(g.index.count / 3);
      else tris += Math.round((g.attributes.position?.count ?? 0) / 3);
    }
  });
  return tris;
}

export function tagInspectableSubtree(
  node: THREE.Object3D,
  meta: Omit<InspectablePartMeta, 'triCount'>
): void {
  const fullMeta: InspectablePartMeta = {
    ...meta,
    triCount: countObjectTriangles(node),
  };
  node.userData.inspectMeta = fullMeta;
  node.traverse((child) => {
    child.userData.inspectMeta = fullMeta;
  });
}

export function inferImportedRoleFromName(rawName: string): ImportedRoleId {
  const lower = rawName.toLowerCase();
  if (/wheel|tire|rim|tyre|caster/.test(lower)) return 'wheel_shapecast';
  if (/slide|bolt|carrier/.test(lower)) return 'slide_bolt';
  if (/pump|forend/.test(lower)) return 'pump_forend';
  if (/trig/.test(lower)) return 'trigger';
  if (/mag|clip|drum|warhead/.test(lower)) return 'magazine';
  if (/door|cover|hatch|flap|gate|hood|trunk|bonnet/.test(lower)) return 'hinged_door';
  if (/under|lower.*rail|bottom.*rail|laser/.test(lower)) return 'bottom_rail';
  if (/optic|sight|scope|top.*rail|picatinny|spoiler|roof/.test(lower)) return 'top_rail';
  if (/muzzle|suppressor|silencer|comp|flash|exhaust/.test(lower)) return 'muzzle';
  if (/grip|handle|steer/.test(lower)) return 'grip';
  if (/barrel|bore|axle|shaft/.test(lower)) return 'barrel';
  if (/receiver|frame|body|chassis|hull/.test(lower)) return 'receiver_body';
  return 'untagged';
}

export interface EnumeratedImportedSegment {
  segmentId: string;
  mesh: THREE.Mesh;
  defaultTag: ImportedPartTag;
}

/**
 * Deterministically enumerates every mesh segment in an imported .glb (including `tripo_part_0`, etc.)
 * so 3D viewport tagging and KHR .glb export map 1:1 by `segmentId`.
 */
export function enumerateImportedSegments(root: THREE.Object3D): EnumeratedImportedSegment[] {
  root.updateMatrixWorld(true);
  const results: EnumeratedImportedSegment[] = [];
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  let index = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const segmentId = `seg_${index}`;
    const fallbackName = `part_${index}`;
    const originalName =
      obj.name?.trim() ||
      (obj.parent && obj.parent !== root && obj.parent.name?.trim() ? obj.parent.name.trim() : '') ||
      fallbackName;
    box.setFromObject(obj);
    box.getSize(size);
    const role = inferImportedRoleFromName(originalName);
    const triCount = countObjectTriangles(obj);

    results.push({
      segmentId,
      mesh: obj,
      defaultTag: {
        segmentId,
        originalName,
        customName: originalName,
        role,
        triCount,
        bboxSizeM: [
          Number(Math.max(0.002, size.x).toFixed(4)),
          Number(Math.max(0.002, size.y).toFixed(4)),
          Number(Math.max(0.002, size.z).toFixed(4)),
        ],
      },
    });
    index++;
  });

  return results;
}

/**
 * Builds the modular low-poly faceted launcher rig mapped onto the 4-band UV trim sheet atlas.
 */
export function buildWeaponRig(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout,
  mats: ArmoryMaterials,
  customCadPart?: CustomCadPartSpec | null
): BuiltWeaponRig {
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const root = new THREE.Group();
  root.name = `Launcher_${archetypeId}`;

  const receiverNode = new THREE.Group();
  receiverNode.name = 'Receiver';
  root.add(receiverNode);

  const receiverShellMeshes: THREE.Mesh[] = [];
  const basePositions: Record<string, THREE.Vector3> = {};
  const movableParts: Partial<Record<MovablePartId, THREE.Object3D>> = {};
  const assemblyParts: ExplodableAssemblyPart[] = [];

  const registerExplode = (node: THREE.Object3D, offset: [number, number, number]) => {
    assemblyParts.push({
      node,
      basePos: node.position.clone(),
      explodeOffset: new THREE.Vector3(...offset),
    });
  };

  const smgChassis = loadout.smgChassis ?? 'mp5-roller';
  const isMacSmg = archetypeId === 'smg' && smgChassis === 'mac-ingram';
  const isTommySmg = archetypeId === 'smg' && smgChassis === 'thompson-1928';

  const pistolChassis = loadout.pistolChassis ?? 'service-9';
  const revolverChassis = loadout.revolverChassis ?? 'magnum-long';
  const rifleChassis = loadout.rifleChassis ?? 'field-walnut';
  const receiverHalfWidthX =
    archetypeId === 'pistol'
      ? pistolChassis === 'heavy-handcannon'
        ? 0.0168
        : 0.0136
      : archetypeId === 'revolver'
        ? revolverChassis === 'snub-nose'
          ? 0.0146
          : 0.0162
        : archetypeId === 'bolt-rifle'
          ? 0.0166
          : archetypeId === 'rotary-gl'
            ? 0.016
            : archetypeId === 'shotgun'
              ? 0.0196
              : archetypeId === 'smg'
                ? 0.0182
                : 0.0146;

  // 1. Shared ergonomic grip and fire control unit
  const fcg = buildFireControlAndGrip(mats, receiverShellMeshes, {
    gripStyle: loadout.gripStyle,
    gripRakeDeg: loadout.gripRakeDeg,
    hasThroughMagwell: archetypeId === 'pistol' || isMacSmg,
    receiverHalfWidthX,
  });
  const isStandaloneCustom = customCadPart?.mode === 'standalone';
  if (!isStandaloneCustom) {
    receiverNode.add(fcg.gripGroup);
    receiverNode.add(fcg.triggerNode);
    receiverNode.add(fcg.triggerBarNode);
    receiverNode.add(fcg.searNode);
  }
  basePositions.Standard_GripAssembly = fcg.gripGroup.position.clone();
  basePositions.Trigger_Revolute = fcg.triggerPivotPos.clone();
  basePositions.Trigger_TransferBar = fcg.triggerBarBasePos.clone();
  basePositions.Sear_Revolute = fcg.searPivotPos.clone();
  if (!isStandaloneCustom) {
    registerExplode(fcg.gripGroup, [0, -0.055, -0.02]);
    movableParts.Standard_GripAssembly = fcg.gripGroup;
    movableParts.Trigger_Revolute = fcg.triggerNode;
    tagMovableSubtree(fcg.gripGroup, 'Standard_GripAssembly');
    tagMovableSubtree(fcg.triggerNode, 'Trigger_Revolute');
    tagInspectableSubtree(fcg.gripGroup, {
      partKey: 'Standard_GripAssembly',
      displayName: 'Shared Universal Grip',
      subtitle: 'Modular Backstrap & Rake',
      mountKind: 'grip',
      movablePartId: 'Standard_GripAssembly',
      anchorBias: 'bottom',
    });
    tagInspectableSubtree(fcg.triggerNode, {
      partKey: 'Trigger_Revolute',
      displayName: 'Trigger Shoe',
      subtitle: 'Single / Double Action',
      mountKind: 'mechanism',
      movablePartId: 'Trigger_Revolute',
      anchorBias: 'bottom',
    });
    tagInspectableSubtree(fcg.triggerBarNode, {
      partKey: 'Trigger_TransferBar',
      displayName: 'Transfer Bar',
      subtitle: 'Prismatic Linkage',
      mountKind: 'mechanism',
      anchorBias: 'top',
    });
    tagInspectableSubtree(fcg.searNode, {
      partKey: 'Sear_Revolute',
      displayName: 'Sear Catch',
      subtitle: 'Revolute Release',
      mountKind: 'mechanism',
      anchorBias: 'top',
    });
  }

  // Top 21.2mm Picatinny Rail + Clamped Optic
  const usesTopPicatinnyOptic =
    (archetypeId !== 'pistol' || loadout.optic !== 'iron' || pistolChassis === 'heavy-handcannon') &&
    (archetypeId !== 'revolver' || revolverChassis !== 'snub-nose' || loadout.optic !== 'iron') &&
    (archetypeId !== 'bolt-rifle' || loadout.optic !== 'iron' || rifleChassis === 'precision-marksman');

  const effectiveRailLengthM = isMacSmg
    ? 0.13
    : archetypeId === 'pistol' && pistolChassis === 'heavy-handcannon'
      ? 0.09
      : archetypeId === 'pistol' && pistolChassis === 'subcompact-snub'
        ? 0.056
        : archetypeId === 'revolver' && revolverChassis === 'snub-nose'
          ? 0.07
          : cfg.railLengthM;
  const effectiveRailPos: [number, number, number] = isMacSmg
    ? [0, 0.062, 0.04]
    : archetypeId === 'revolver' && revolverChassis === 'snub-nose'
      ? [0, 0.046, 0.018]
      : cfg.railPos;

  const topRailGroup = new THREE.Group();
  topRailGroup.name = 'TopPicatinnyAssembly';
  const { mesh: topRailMesh, slotCount, slotZPositions } = buildPicatinnyRailMesh(
    effectiveRailLengthM,
    mats,
    'PicatinnyRail_Top_21_2mm'
  );
  if (usesTopPicatinnyOptic) {
    topRailGroup.add(topRailMesh);
  } else {
    topRailMesh.geometry.dispose();
  }

  const opticMountGroup = new THREE.Group();
  opticMountGroup.name = 'OpticMount';
  const clampHalfLen = getOpticClampLengthM(loadout.optic) * 0.5;
  const railHalfSpan = slotCount * RAIL_PITCH * 0.5;
  const validSlots = slotZPositions.filter(
    (z) => z - clampHalfLen >= -railHalfSpan - 0.0005 && z + clampHalfLen <= railHalfSpan + 0.0005
  );
  const usableSlots = validSlots.length > 0 ? validSlots : [0];
  const clampedSlot = Math.max(
    0,
    Math.min(usableSlots.length - 1, Math.floor(usableSlots.length / 2) + loadout.opticRailSlot)
  );
  const slotZ = usableSlots[clampedSlot] ?? 0;
  if (usesTopPicatinnyOptic) {
    opticMountGroup.add(buildPicatinnyOptic(loadout.optic, mats));
  }

  // Inverted Lower 21.2mm Picatinny Rail + Clamped Underbarrel Attachment
  const effectiveUnderRailPos: [number, number, number] | null = isMacSmg
    ? [0, -0.0057, 0.116]
    : isTommySmg
      ? loadout.underbarrel !== 'none'
        ? [0, 0.008, 0.335]
        : null
      : archetypeId === 'pistol' && pistolChassis === 'subcompact-snub'
        ? [0, -0.011, 0.072]
        : archetypeId === 'pistol' && pistolChassis === 'heavy-handcannon'
          ? [0, -0.011, 0.128]
          : archetypeId === 'revolver' && revolverChassis === 'snub-nose'
            ? null
            : archetypeId === 'bolt-rifle' &&
                rifleChassis === 'field-walnut' &&
                loadout.underbarrel === 'none'
              ? null
              : cfg.underRailPos;
  const effectiveUnderRailLen = isMacSmg
    ? 0.06
    : isTommySmg
      ? 0.054
      : archetypeId === 'pistol' && pistolChassis === 'subcompact-snub'
        ? 0.044
        : archetypeId === 'pistol' && pistolChassis === 'heavy-handcannon'
          ? 0.072
          : cfg.underRailLengthM;

  let underRailGroupRef: THREE.Group | null = null;
  let underAttachRef: THREE.Group | null = null;
  let tommyForegripMeshRef: THREE.Mesh | null = null;

  if (!isStandaloneCustom && effectiveUnderRailPos) {
    const underRailGroup = new THREE.Group();
    underRailGroup.name = 'UnderPicatinnyAssembly';
    underRailGroup.position.set(...effectiveUnderRailPos);
    const { mesh: underMesh } = buildPicatinnyRailMesh(
      effectiveUnderRailLen,
      mats,
      'PicatinnyRail_Under_21_2mm'
    );
    underMesh.rotation.z = Math.PI;
    underRailGroup.add(underMesh);
    receiverNode.add(underRailGroup);
    underRailGroupRef = underRailGroup;

    const underAttach = buildUnderbarrelAttachment(loadout.underbarrel, mats);
    if (underAttach) {
      underAttach.name = 'UnderbarrelMount';
      underAttach.position.set(...effectiveUnderRailPos);
      receiverNode.add(underAttach);
      basePositions.UnderbarrelMount = underAttach.position.clone();
      movableParts.UnderbarrelMount = underAttach;
      tagMovableSubtree(underAttach, 'UnderbarrelMount');
      registerExplode(underAttach, [0, -0.065, 0.02]);
      underAttachRef = underAttach;
    } else {
      // Keep bottom rail mount interactive & selectable even when empty (`Clean`)!
      basePositions.UnderbarrelMount = underRailGroup.position.clone();
      movableParts.UnderbarrelMount = underRailGroup;
      tagMovableSubtree(underRailGroup, 'UnderbarrelMount');
    }
  }

  let slideNode: THREE.Group | null = null;
  let pumpNode: THREE.Group | null = null;
  let hammerNode: THREE.Group | null = null;
  let chamberNode: THREE.Group | null = null;
  let magNode: THREE.Group | null = null;
  let extractorNode: THREE.Group | null = null;
  let chamberCartridges: THREE.Group[] = [];
  let recoilSpringNode: THREE.Mesh | null = null;
  let pistolRailBridgeRef: THREE.Group | null = null;
  let customMuzzlePos: [number, number, number] | null = null;
  let customBoreRadius: number | null = null;

  const magVariant = loadout.magazine;
  const buildCtx = {
    receiverNode,
    receiverShellMeshes,
    topRailGroup,
    opticMountGroup,
    slotZ,
    railPos: effectiveRailPos,
    basePositions,
    registerExplode,
  };

  // =========================================================================
  // ARCHETYPE A: BLOWBACK SEMI-AUTO PISTOL FAMILY (service-9 | subcompact-snub | heavy-handcannon)
  // =========================================================================
  if (isStandaloneCustom) {
    // Standalone 2D-to-3D CAD Part Mode
  } else if (archetypeId === 'pistol') {
    const res = buildPistolVariantAssembly(loadout, fcg.gripRakeRad, mats, buildCtx);
    slideNode = res.slideNode;
    hammerNode = res.hammerNode;
    chamberNode = res.chamberNode;
    magNode = res.magNode;
    recoilSpringNode = res.recoilSpringNode;
    pistolRailBridgeRef = res.railBridgeNode;
    customMuzzlePos = res.effectiveMuzzlePos;
    customBoreRadius = res.boreRadius;
  }
  // =========================================================================
  // ARCHETYPE A2: REVOLVER FAMILY (snub-nose 6-cyl | magnum-long 8-cyl)
  // =========================================================================
  else if (archetypeId === 'revolver') {
    const res = buildRevolverAssembly(loadout, mats, buildCtx);
    slideNode = res.slideNode;
    hammerNode = res.hammerNode;
    chamberNode = res.chamberNode;
    magNode = res.magNode;
    extractorNode = res.extractorNode;
    chamberCartridges = res.chamberCartridges;
    customMuzzlePos = res.effectiveMuzzlePos;
    customBoreRadius = res.boreRadius;
  }
  // =========================================================================
  // ARCHETYPE E: BOLT-ACTION MARKSMAN RIFLE (field-walnut | precision-marksman)
  // =========================================================================
  else if (archetypeId === 'bolt-rifle') {
    const res = buildBoltRifleAssembly(loadout, mats, buildCtx);
    slideNode = res.slideNode;
    hammerNode = res.hammerNode;
    magNode = res.magNode;
    customMuzzlePos = res.effectiveMuzzlePos;
    customBoreRadius = res.boreRadius;
  }
  // =========================================================================
  // ARCHETYPE F: ROTARY 40MM SMOKE & GRENADE LAUNCHER
  // =========================================================================
  else if (archetypeId === 'rotary-gl') {
    const res = buildRotaryLauncherAssembly(mats, buildCtx);
    slideNode = res.slideNode;
    hammerNode = res.hammerNode;
    chamberNode = res.chamberNode;
    magNode = res.magNode;
    extractorNode = res.extractorNode;
    chamberCartridges = res.chamberCartridges;
    customMuzzlePos = res.effectiveMuzzlePos;
    customBoreRadius = res.boreRadius;
  }

  // =========================================================================
  // ARCHETYPE B: PUMP-ACTION SHOTGUN
  // =========================================================================
  else if (archetypeId === 'shotgun') {
    topRailGroup.position.set(...cfg.railPos);
    receiverNode.add(topRailGroup);
    registerExplode(topRailGroup, [0, 0.045, 0]);

    opticMountGroup.position.set(cfg.railPos[0], cfg.railPos[1], cfg.railPos[2] + slotZ);
    receiverNode.add(opticMountGroup);
    registerExplode(opticMountGroup, [0, 0.095, 0]);

    const railDeckY = cfg.railPos[1] + RAIL_BASE_SKIRT_Y; // 0.0438, flush under top rail!
    const recProfileSolid: [number, number][] = [
      [-0.08, -0.0045],
      [0.14, -0.0045],
      [0.14, railDeckY],
      [-0.068, railDeckY],
      [-0.08, 0.035],
    ];
    const portCutoutHole: [number, number][] = [
      [0.022, 0.0085],
      [0.098, 0.0085],
      [0.098, 0.0365],
      [0.022, 0.0365],
    ];
    // Solid +X wall, ported -X wall, full-length roof up to z=0.140, rear cap, and CNC front trunnion bulkhead at z=0.140!
    const wallLeftSolid = extrudeSideProfile(recProfileSolid, 0.0052, 0, [], 3).translate(0.017, 0, 0);
    const wallRightPorted = extrudeSideProfile(
      recProfileSolid,
      0.0052,
      0,
      [portCutoutHole],
      3
    ).translate(-0.017, 0, 0);
    const roofBotY = 0.0395;
    const roofH = railDeckY - roofBotY;
    const wallTop = new THREE.BoxGeometry(0.0288, roofH, 0.208).translate(
      0,
      roofBotY + roofH * 0.5,
      0.036
    );
    const frontBulkhead = extrudeFrontProfile(
      [
        [-0.0144, -0.0045],
        [0.0144, -0.0045],
        [0.0144, roofBotY],
        [-0.0144, roofBotY],
      ],
      0.008,
      0,
      [
        { kind: 'circle', cx: 0, cy: 0.03, r: 0.009, segments: 12 },
        { kind: 'circle', cx: 0, cy: 0.004, r: 0.0084, segments: 12 },
        {
          kind: 'poly',
          points: [
            [-0.014, 0.0068],
            [-0.0106, 0.0068],
            [-0.0106, 0.0132],
            [-0.014, 0.0132],
          ],
        },
        {
          kind: 'poly',
          points: [
            [0.0106, 0.0068],
            [0.014, 0.0068],
            [0.014, 0.0132],
            [0.0106, 0.0132],
          ],
        },
      ],
      3
    ).translate(0, 0, 0.136);
    const rearCap = new THREE.BoxGeometry(0.0288, 0.0395, 0.006).translate(0, 0.01525, -0.077);

    const recMesh = new THREE.Mesh(
      mergeClean([wallLeftSolid, wallRightPorted, wallTop, frontBulkhead, rearCap], 3),
      mats.receiverShell
    );
    recMesh.name = 'Shotgun_HollowReceiverShell';
    recMesh.castShadow = true;
    receiverNode.add(recMesh);
    receiverShellMeshes.push(recMesh);

    // Oiled Walnut Buttstock dovetailed cleanly behind receiver at z = -0.080
    const stockGroup = new THREE.Group();
    stockGroup.name = 'Shotgun_StockAssembly';
    stockGroup.add(
      new THREE.Mesh(
        extrudeSideProfile(
          [
            [-0.08, 0.034],
            [-0.08, -0.0045],
            [-0.086, -0.012],
            [-0.275, -0.05],
            [-0.275, 0.018],
            [-0.12, 0.026],
          ],
          0.027,
          0,
          [],
          1
        ),
        mats.woodForend
      )
    );
    stockGroup.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.03, 0.07, 0.014).translate(0, -0.016, -0.282), 2),
        mats.polymerGrip
      )
    );
    receiverNode.add(stockGroup);
    registerExplode(stockGroup, [0, 0, -0.08]);

    // Disjoint-station 12-gon 12ga Barrel + Mag Tube + Tactical Figure-8 Rail Clamp Collar + Brass Front Bead
    const barrelGroup = new THREE.Group();
    barrelGroup.name = 'Shotgun_HollowBarrelAndMagTube';

    const bGeoRear = buildHollowTubeZ(0.0122, 0.009, 0.14, 0.422, 12, 0, 3).translate(0, 0.03, 0);
    const bGeoFront = buildHollowTubeZ(0.0122, 0.009, 0.488, 0.56, 12, 0.001, 3).translate(0, 0.03, 0);
    const tubeGeoRear = buildHollowTubeZ(0.0106, 0.0084, 0.14, 0.422, 12, 0, 3).translate(0, 0.004, 0);
    const tubeGeoFront = buildHollowTubeZ(0.0106, 0.0084, 0.488, 0.51, 12, 0, 3).translate(0, 0.004, 0);
    const endCap = new THREE.CylinderGeometry(0.012, 0.012, 0.02, 12)
      .rotateX(Math.PI / 2)
      .translate(0, 0.004, 0.52);

    const clampGeo = extrudeFrontProfile(
      [
        [-0.0145, -0.0084],
        [0.0145, -0.0084],
        [0.0145, 0.0422],
        [-0.0145, 0.0422],
      ],
      0.066,
      0,
      [
        { kind: 'circle', cx: 0, cy: 0.03, r: 0.009, segments: 12 },
        { kind: 'circle', cx: 0, cy: 0.004, r: 0.0084, segments: 12 },
      ],
      3
    ).translate(0, 0, 0.455);

    const ribGeo = extrudeSideProfile(
      [
        [0.14, 0.0422],
        [0.545, 0.0422],
        [0.545, 0.047],
        [0.14, railDeckY],
      ],
      0.0068,
      0,
      [],
      0
    );

    const bMesh = new THREE.Mesh(
      mergeClean([bGeoRear, bGeoFront, tubeGeoRear, tubeGeoFront, endCap, clampGeo, ribGeo], 3),
      mats.darkGunmetal
    );
    bMesh.castShadow = true;
    barrelGroup.add(bMesh);

    const beadSight = new THREE.Mesh(
      projectPrimitive(new THREE.CylinderGeometry(0.0022, 0.0022, 0.004, 8).translate(0, 0.049, 0.534), 3),
      mats.brass
    );
    barrelGroup.add(beadSight);
    receiverNode.add(barrelGroup);
    registerExplode(barrelGroup, [0, 0.015, 0.1]);

    // Ribbed corncob walnut pump forend (UV Band 0 turned grooves)
    pumpNode = new THREE.Group();
    pumpNode.name = 'Pump_Action';
    pumpNode.userData.weaponRole = 'pump_action';
    pumpNode.position.set(0, 0.004, 0.305);

    const pumpPts: [number, number][] = [
      [0.0114, -0.084],
      [0.021, -0.076],
      [0.021, 0.076],
      [0.0114, 0.084],
    ];
    const forendMesh = new THREE.Mesh(
      buildSafeLathe(pumpPts, 12, true, 0, 14.0),
      mats.woodForend
    );
    forendMesh.name = 'Pump_OctagonalCorncobForend';
    forendMesh.castShadow = true;
    pumpNode.add(forendMesh);

    const actionBars = mergeClean(
      [
        new THREE.BoxGeometry(0.0026, 0.0052, 0.215).translate(-0.0124, 0.006, -0.175),
        new THREE.BoxGeometry(0.0026, 0.0052, 0.215).translate(0.0124, 0.006, -0.175),
      ],
      3
    );
    pumpNode.add(new THREE.Mesh(actionBars, mats.machinedRail));
    receiverNode.add(pumpNode);
    basePositions.Pump_Action = pumpNode.position.clone();
    registerExplode(pumpNode, [0, -0.035, 0.06]);

    slideNode = new THREE.Group();
    slideNode.name = 'Slide_Blowback';
    slideNode.userData.weaponRole = 'slide_blowback';
    slideNode.position.set(0, 0.024, 0.068);
    slideNode.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.024, 0.022, 0.082), 3),
        mats.slideSteel
      )
    );
    receiverNode.add(slideNode);
    basePositions.Slide_Blowback = slideNode.position.clone();

    hammerNode = new THREE.Group();
    hammerNode.name = 'Hammer_Revolute';
    hammerNode.userData.weaponRole = 'hammer';
    hammerNode.position.set(0, 0.006, -0.008);
    hammerNode.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.007, 0.028, 0.011).translate(0, 0.013, 0), 3),
        mats.machinedRail
      )
    );
    receiverNode.add(hammerNode);
    basePositions.Hammer_Revolute = hammerNode.position.clone();

    // Articulated Bottom Shell Loading Gate (`Chamber_Breech`, strictly ahead of trigger guard +0.0435)
    chamberNode = new THREE.Group();
    chamberNode.name = 'Chamber_Breech';
    chamberNode.userData.weaponRole = 'chamber_breech';
    chamberNode.position.set(0, -0.0045, 0.045);
    chamberNode.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.021, 0.0028, 0.058).translate(0, 0, 0.029), 3),
        mats.slideSteel
      )
    );
    receiverNode.add(chamberNode);
    basePositions.Chamber_Breech = chamberNode.position.clone();

    magNode = new THREE.Group();
    magNode.name = 'Magazine_Well';
    magNode.userData.weaponRole = 'magazine_well';
    magNode.position.set(0, 0.0068, 0.078);
    magNode.add(
      new THREE.Mesh(
        projectPrimitive(
          new THREE.CylinderGeometry(0.0084, 0.0084, 0.058, 10).rotateX(Math.PI / 2),
          3
        ),
        mats.shotgunHullRed
      )
    );
    receiverNode.add(magNode);
    basePositions.Magazine_Well = magNode.position.clone();
  }

  // Archetype C: Compact SMG (`mp5-roller` | `mac-ingram` | `thompson-1928`)
  else if (archetypeId === 'smg') {
    const recRearZ = isMacSmg ? -0.088 : -0.075;
    const recFrontZ = isMacSmg ? 0.162 : 0.192;
    const zInnerRear = recRearZ + 0.004;
    const wallTopY = 0.0568;

    const wallOuterZY: [number, number][] = [
      [zInnerRear, -0.0045],
      [recFrontZ, -0.0045],
      [recFrontZ, wallTopY],
      [zInnerRear, wallTopY],
    ];
    const chargeSlotHole: [number, number][] = [
      [recFrontZ - 0.11, 0.036],
      [recFrontZ - 0.015, 0.036],
      [recFrontZ - 0.015, 0.045],
      [recFrontZ - 0.11, 0.045],
    ];
    const ejectPortHole: [number, number][] = [
      [isMacSmg ? 0.03 : 0.045, 0.023],
      [isMacSmg ? 0.106 : 0.12, 0.023],
      [isMacSmg ? 0.106 : 0.12, 0.048],
      [isMacSmg ? 0.03 : 0.045, 0.048],
    ];

    const frontTrunnion = extrudeFrontProfile(
      [
        [-0.013, 0.0005],
        [0.013, 0.0005],
        [0.013, wallTopY],
        [-0.013, wallTopY],
      ],
      0.006,
      0,
      [{ kind: 'circle', cx: 0, cy: 0.024, r: 0.0052, segments: 12 }],
      3
    ).translate(0, 0, recFrontZ - 0.003);

    const recGeos: THREE.BufferGeometry[] = [
      new THREE.BoxGeometry(0.0364, wallTopY - -0.0045, 0.008).translate(
        0,
        (wallTopY + -0.0045) * 0.5,
        recRearZ
      ),
      frontTrunnion,
      extrudeSideProfile(wallOuterZY, 0.0052, 0, [chargeSlotHole], 3).translate(0.0156, 0, 0),
      extrudeSideProfile(wallOuterZY, 0.0052, 0, [ejectPortHole], 3).translate(-0.0156, 0, 0),
    ];

    if (isMacSmg) {
      const floorLen = recFrontZ - -0.02;
      recGeos.push(
        new THREE.BoxGeometry(0.026, 0.005, floorLen).translate(
          0,
          -0.002,
          (-0.02 + recFrontZ) * 0.5
        )
      );
    } else {
      const rearFloorLen = 0.072 - zInnerRear;
      const frontFloorLen = recFrontZ - 0.118;
      recGeos.push(
        new THREE.BoxGeometry(0.026, 0.005, rearFloorLen).translate(
          0,
          -0.002,
          (zInnerRear + 0.072) * 0.5
        ),
        new THREE.BoxGeometry(0.026, 0.005, frontFloorLen).translate(
          0,
          -0.002,
          (0.118 + recFrontZ) * 0.5
        ),
        new THREE.BoxGeometry(0.0042, 0.025, 0.046).translate(-0.0146, -0.017, 0.095),
        new THREE.BoxGeometry(0.0042, 0.025, 0.046).translate(0.0146, -0.017, 0.095),
        new THREE.BoxGeometry(0.025, 0.025, 0.0042).translate(0, -0.017, 0.1159),
        new THREE.BoxGeometry(0.025, 0.025, 0.0042).translate(0, -0.017, 0.0741)
      );
    }

    const recMesh = new THREE.Mesh(
      mergeClean(recGeos, 3),
      isTommySmg ? mats.darkGunmetal : mats.receiverShell
    );
    recMesh.name = 'SMG_HollowMonolithicReceiver';
    recMesh.castShadow = true;
    receiverNode.add(recMesh);
    receiverShellMeshes.push(recMesh);

    // Barrel & Variant Forend Assembly
    const frontGroup = new THREE.Group();
    frontGroup.name = 'SMG_HollowHandguardAndBarrel';

    if (isMacSmg) {
      const stubBarrel = new THREE.Mesh(
        buildHollowTubeZ(0.0105, 0.0052, recFrontZ, 0.215, 12, 0.0008, 0).translate(0, 0.024, 0),
        mats.darkGunmetal
      );
      stubBarrel.castShadow = true;
      frontGroup.add(stubBarrel);
    } else if (isTommySmg) {
      // Finned barrel (stepped radial cooling fins in UV Band 0) + wood foregrip
      const tommyBarrelPts: [number, number][] = [
        [0.0052, recFrontZ],
        [0.0145, recFrontZ],
        [0.0145, 0.295],
        [0.0102, 0.3],
        [0.0094, 0.39],
        [0.0052, 0.39],
        [0.0052, recFrontZ],
      ];
      const finnedBarrel = new THREE.Mesh(
        buildSafeLathe(tommyBarrelPts, 12, true, 0, 18.0).translate(0, 0.024, 0),
        mats.darkGunmetal
      );
      finnedBarrel.castShadow = true;
      frontGroup.add(finnedBarrel);

      // Sculpted Walnut Horizontal Mount Bar + Finger-Grooved Vertical Foregrip (mates flush at recFrontZ = 0.192)
      const tommyWoodProfile: [number, number][] = [
        [recFrontZ, 0.0095],
        [0.3, 0.0095],
        [0.295, -0.004],
        [0.278, -0.006],
        [0.284, -0.088],
        [0.272, -0.098],
        [0.242, -0.096],
        [0.236, -0.068],
        [0.242, -0.044],
        [0.238, -0.022],
        [0.244, -0.006],
        [recFrontZ, -0.002],
      ];
      const woodGripMesh = new THREE.Mesh(
        extrudeSideProfile(tommyWoodProfile, 0.024, 0, [], 1),
        mats.woodForend
      );
      woodGripMesh.name = 'SMG_WalnutVerticalForegrip';
      woodGripMesh.castShadow = true;
      frontGroup.add(woodGripMesh);
      tommyForegripMeshRef = woodGripMesh;

      if (loadout.underbarrel !== 'none') {
        const barrelAccessoryCollar = new THREE.Mesh(
          extrudeFrontProfile(
            [
              [-0.0098, 0.0092],
              [0.0098, 0.0092],
              [0.0128, 0.018],
              [0.0128, 0.0368],
              [-0.0128, 0.0368],
              [-0.0128, 0.018],
            ],
            0.062,
            0,
            [{ kind: 'circle', cx: 0, cy: 0.024, r: 0.0103, segments: 12 }],
            3
          ).translate(0, 0, 0.335),
          mats.machinedRail
        );
        barrelAccessoryCollar.name = 'SMG_BarrelAccessoryClampCollar';
        barrelAccessoryCollar.castShadow = true;
        frontGroup.add(barrelAccessoryCollar);
      }
    } else {
      // Roller-Delayed Free-Floated Barrel + Tapered Stippled Polymer Forend + Cocking Tube
      const barrelMesh = new THREE.Mesh(
        buildHollowTubeZ(0.0086, 0.0052, recFrontZ, 0.39, 12, 0.0008, 3).translate(0, 0.024, 0),
        mats.darkGunmetal
      );
      barrelMesh.castShadow = true;
      frontGroup.add(barrelMesh);

      const mp5ForendOuter: [number, number][] = [
        [-0.015, 0.001],
        [0.015, 0.001],
        [0.02, 0.013],
        [0.018, 0.036],
        [-0.018, 0.036],
        [-0.02, 0.013],
      ];
      const mp5ForendHole = [
        {
          kind: 'poly' as const,
          points: [
            [-0.011, 0.006],
            [0.011, 0.006],
            [0.014, 0.014],
            [0.013, 0.0332],
            [-0.013, 0.0332],
            [-0.014, 0.014],
          ] as [number, number][],
        },
      ];
      const mp5Forend = new THREE.Mesh(
        extrudeFrontProfile(mp5ForendOuter, 0.154, 0, mp5ForendHole, 2).translate(0, 0, 0.269),
        mats.polymerGrip
      );
      mp5Forend.name = 'SMG_TropicalPolymerForend';
      mp5Forend.castShadow = true;
      frontGroup.add(mp5Forend);

      const cockingTube = new THREE.Mesh(
        projectPrimitive(
          new THREE.CylinderGeometry(0.0072, 0.0072, 0.16, 12)
            .rotateX(Math.PI / 2)
            .translate(0, 0.043, 0.272),
          3
        ),
        mats.slideSteel
      );
      cockingTube.name = 'SMG_UpperCockingTube';
      frontGroup.add(cockingTube);
    }

    receiverNode.add(frontGroup);
    registerExplode(frontGroup, [0, 0, 0.085]);

    // Variant Rear Stock Assembly (strictly behind rear cap recRearZ - 0.004)
    const stockGroup = new THREE.Group();
    stockGroup.name = 'SMG_StockAssembly';
    if (isMacSmg) {
      const wireGeo = mergeClean(
        [
          new THREE.BoxGeometry(0.0045, 0.0055, 0.11).translate(-0.014, 0.032, -0.147),
          new THREE.BoxGeometry(0.0045, 0.0055, 0.11).translate(0.014, 0.032, -0.147),
          new THREE.BoxGeometry(0.032, 0.052, 0.006).translate(0, 0.012, -0.205),
        ],
        3
      );
      stockGroup.add(new THREE.Mesh(wireGeo, mats.slideSteel));
    } else if (isTommySmg) {
      const walnutStockGeo = extrudeSideProfile(
        [
          [-0.079, 0.038],
          [-0.079, -0.004],
          [-0.095, -0.018],
          [-0.285, -0.078],
          [-0.285, -0.004],
          [-0.145, 0.022],
        ],
        0.026,
        0,
        [],
        1
      );
      const wStock = new THREE.Mesh(walnutStockGeo, mats.woodForend);
      wStock.castShadow = true;
      stockGroup.add(wStock);
    } else {
      const stockGeo = mergeClean(
        [
          new THREE.BoxGeometry(0.006, 0.009, 0.166).translate(-0.0165, 0.032, -0.162),
          new THREE.BoxGeometry(0.006, 0.009, 0.166).translate(0.0165, 0.032, -0.162),
          new THREE.BoxGeometry(0.024, 0.094, 0.014).translate(0, 0.006, -0.252),
        ],
        2
      );
      stockGroup.add(new THREE.Mesh(stockGeo, mats.polymerGrip));
    }
    receiverNode.add(stockGroup);
    registerExplode(stockGroup, [0, 0, -0.075]);

    slideNode = new THREE.Group();
    slideNode.name = 'Slide_Blowback';
    slideNode.userData.weaponRole = 'slide_blowback';
    slideNode.position.set(0, 0.036, isMacSmg ? 0.055 : 0.092);
    // Support-hand (+X left-side) knurled charging handle seated flush onto steel bolt carrier (+0.0115)
    const boltGeo = mergeClean(
      [
        projectPrimitive(new THREE.BoxGeometry(0.023, 0.024, isMacSmg ? 0.078 : 0.094), 3),
        new THREE.CylinderGeometry(0.0036, 0.0036, 0.016, 10)
          .rotateZ(Math.PI / 2)
          .translate(0.0195, 0.005, 0.02),
        new THREE.CylinderGeometry(0.0066, 0.0066, 0.012, 12)
          .rotateZ(Math.PI / 2)
          .translate(0.0335, 0.005, 0.02),
      ],
      3
    );
    slideNode.add(new THREE.Mesh(boltGeo, mats.slideSteel));
    receiverNode.add(slideNode);
    basePositions.Slide_Blowback = slideNode.position.clone();
    registerExplode(slideNode, [0, 0.02, -0.065]);

    recoilSpringNode = new THREE.Mesh(
      buildHelicalSpringZ(0.0055, 0.001, isMacSmg ? 0.088 : 0.112, 14),
      mats.machinedRail
    );
    recoilSpringNode.position.set(0, 0.036, isMacSmg ? -0.074 : -0.07);
    recoilSpringNode.name = 'SMG_BoltReturnSpring';
    receiverNode.add(recoilSpringNode);

    const coverLen = recFrontZ - (recRearZ - 0.004);
    const coverTopY = effectiveRailPos[1] + RAIL_BASE_SKIRT_Y; // 0.0608, flush under top rail!
    const coverH = coverTopY - wallTopY; // 0.0040m
    chamberNode = new THREE.Group();
    chamberNode.name = 'Chamber_Breech';
    chamberNode.userData.weaponRole = 'chamber_breech';
    chamberNode.position.set(0, 0.058, recFrontZ);
    chamberNode.add(
      new THREE.Mesh(
        projectPrimitive(
          new THREE.BoxGeometry(0.0364, coverH, coverLen).translate(
            0,
            (wallTopY + coverTopY) * 0.5 - 0.058,
            -coverLen * 0.5
          ),
          3
        ),
        isTommySmg ? mats.darkGunmetal : mats.slideSteel
      )
    );
    topRailGroup.position.set(
      effectiveRailPos[0],
      effectiveRailPos[1] - 0.058,
      effectiveRailPos[2] - recFrontZ
    );
    chamberNode.add(topRailGroup);
    registerExplode(topRailGroup, [0, 0.045, 0]);

    opticMountGroup.position.set(
      effectiveRailPos[0],
      effectiveRailPos[1] - 0.058,
      effectiveRailPos[2] - recFrontZ + slotZ
    );
    chamberNode.add(opticMountGroup);
    registerExplode(opticMountGroup, [0, 0.095, 0]);

    receiverNode.add(chamberNode);
    basePositions.Chamber_Breech = chamberNode.position.clone();

    hammerNode = new THREE.Group();
    hammerNode.name = 'Hammer_Revolute';
    hammerNode.userData.weaponRole = 'hammer';
    hammerNode.position.set(0, 0.008, -0.012);
    hammerNode.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.0085, 0.025, 0.011).translate(0, 0.012, 0), 3),
        mats.machinedRail
      )
    );
    receiverNode.add(hammerNode);
    basePositions.Hammer_Revolute = hammerNode.position.clone();

    if (isMacSmg) {
      // Feeds up through the coaxial hollow grip
      const macMagChannel = new THREE.Group();
      macMagChannel.name = 'MAC_GripMagChannel';
      macMagChannel.position.set(0, -0.008, -0.048);
      macMagChannel.rotation.x = fcg.gripRakeRad;
      receiverNode.add(macMagChannel);

      magNode = new THREE.Group();
      magNode.name = 'Magazine_Well';
      magNode.userData.weaponRole = 'magazine_well';
      magNode.position.set(0, 0, 0);
      magNode.add(buildBoxMagazine(true, magVariant, mats, true));
      macMagChannel.add(magNode);
      basePositions.Magazine_Well = magNode.position.clone();
      registerExplode(magNode, [0, -0.12, 0]);
    } else {
      magNode = new THREE.Group();
      magNode.name = 'Magazine_Well';
      magNode.userData.weaponRole = 'magazine_well';
      magNode.position.set(0, -0.006, 0.095);
      magNode.add(buildBoxMagazine(true, magVariant, mats, false));
      receiverNode.add(magNode);
      basePositions.Magazine_Well = magNode.position.clone();
      registerExplode(magNode, [0, -0.11, 0]);
    }
  }

  // Archetype D: Breach-load rocket launcher
  // Tube sits at y = +0.032 above the FCU; wood heatshield sits behind grip (z in [-0.305, -0.112])
  else {
    topRailGroup.position.set(...cfg.railPos);
    receiverNode.add(topRailGroup);
    registerExplode(topRailGroup, [0, 0.045, 0]);

    opticMountGroup.position.set(cfg.railPos[0], cfg.railPos[1], cfg.railPos[2] + slotZ);
    receiverNode.add(opticMountGroup);
    registerExplode(opticMountGroup, [0, 0.095, 0]);

    // Smooth 14-gon Hollow Venturi Launch Tube centered at y = +0.032
    const tubePts: [number, number][] = [
      [0.036, -0.45],
      [0.043, -0.45],
      [0.045, -0.435],
      [0.025, -0.33],
      [0.029, -0.24],
      [0.029, 0.365],
      [0.035, 0.395],
      [0.023, 0.395],
      [0.023, -0.33],
      [0.036, -0.45],
    ];
    const tubeMesh = new THREE.Mesh(buildSafeLathe(tubePts, 14, true, 3), mats.oliveTube);
    tubeMesh.name = 'RPG_HollowVenturiLaunchTube';
    tubeMesh.position.set(0, 0.032, 0);
    tubeMesh.castShadow = true;
    receiverNode.add(tubeMesh);
    receiverShellMeshes.push(tubeMesh);

    // Smooth 14-gon Tapered Oiled Walnut Shoulder Heatshield BEHIND the grip (z in [-0.305, -0.112])
    const shieldPts: [number, number][] = [
      [0.0295, -0.305],
      [0.0365, -0.29],
      [0.0365, -0.126],
      [0.0295, -0.112],
    ];
    const heatGuard = new THREE.Mesh(
      buildSafeLathe(shieldPts, 14, true, 1, 9.0),
      mats.woodForend
    );
    heatGuard.name = 'RPG_ShoulderWoodHeatshield';
    heatGuard.position.set(0, 0.032, 0);
    heatGuard.castShadow = true;
    receiverNode.add(heatGuard);

    // Machined Steel Under-Tube Trigger Pack Receiver & Rail Saddles (mates flush at y = -0.0045, 0.0668, -0.0048)
    const rpgTopDeckY = cfg.railPos[1] + RAIL_BASE_SKIRT_Y; // 0.0668
    const bossesGeo = mergeClean(
      [
        new THREE.BoxGeometry(0.0168, rpgTopDeckY - 0.06, 0.146).translate(
          0,
          (0.06 + rpgTopDeckY) * 0.5,
          0.14
        ),
        new THREE.BoxGeometry(0.0196, 0.0138, 0.098).translate(0, 0.0021, 0.24),
        new THREE.BoxGeometry(0.0292, 0.0135, 0.194).translate(0, 0.00225, 0.017),
      ],
      3
    );
    const housingMesh = new THREE.Mesh(bossesGeo, mats.darkGunmetal);
    housingMesh.name = 'RPG_SteelTriggerHousingAndSaddles';
    housingMesh.castShadow = true;
    receiverNode.add(housingMesh);

    // Forward Stabilizer Grip (ahead of trigger housing at z in [0.116, 0.154])
    const foreGrip = new THREE.Mesh(
      extrudeSideProfile(
        [
          [0.122, -0.0045],
          [0.154, -0.0045],
          [0.144, -0.084],
          [0.116, -0.08],
        ],
        0.022,
        0,
        [],
        2
      ),
      mats.polymerGrip
    );
    foreGrip.castShadow = true;
    receiverNode.add(foreGrip);

    // Hinged Rear Venturi Breech Lock Collar (`Chamber_Breech`, revolute X) seated cleanly behind wood heatshield
    chamberNode = new THREE.Group();
    chamberNode.name = 'Chamber_Breech';
    chamberNode.userData.weaponRole = 'chamber_breech';
    chamberNode.position.set(0, 0.058, -0.342);
    const breechCollar = extrudeFrontProfile(
      [
        [-0.031, -0.022],
        [-0.025, -0.022],
        [-0.024, -0.004],
        [0.024, -0.004],
        [0.025, -0.022],
        [0.031, -0.022],
        [0.032, 0.0],
        [0.018, 0.008],
        [-0.018, 0.008],
        [-0.032, 0.0],
      ],
      0.036,
      0,
      [],
      3
    ).translate(0, 0, 0.018);
    chamberNode.add(new THREE.Mesh(breechCollar, mats.slideSteel));
    receiverNode.add(chamberNode);
    basePositions.Chamber_Breech = chamberNode.position.clone();

    hammerNode = new THREE.Group();
    hammerNode.name = 'Hammer_Revolute';
    hammerNode.userData.weaponRole = 'hammer';
    hammerNode.position.set(0, 0.002, -0.01);
    hammerNode.add(
      new THREE.Mesh(
        projectPrimitive(new THREE.BoxGeometry(0.0085, 0.026, 0.011).translate(0, 0.012, 0), 3),
        mats.machinedRail
      )
    );
    receiverNode.add(hammerNode);
    basePositions.Hammer_Revolute = hammerNode.position.clone();

    magNode = new THREE.Group();
    magNode.name = 'Magazine_Well';
    magNode.userData.weaponRole = 'magazine_well';
    magNode.position.set(0, 0.032, 0.4);

    const warheadPts: [number, number][] = [
      [0.008, -0.14],
      [0.014, -0.04],
      [0.043, 0.055],
      [0.041, 0.095],
      [0.016, 0.168],
      [0.007, 0.196],
    ];
    magNode.add(new THREE.Mesh(buildSafeLathe(warheadPts, 14, true, 3), mats.warheadOlive));
    const fuzePts: [number, number][] = [
      [0.007, 0.196],
      [0.0062, 0.214],
      [0.0001, 0.222],
    ];
    magNode.add(new THREE.Mesh(buildSafeLathe(fuzePts, 12, true, 3), mats.machinedRail));
    const finGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      finGeos.push(
        new THREE.BoxGeometry(0.0028, 0.026, 0.046)
          .rotateZ(ang)
          .translate(Math.cos(ang) * 0.018, Math.sin(ang) * 0.018, -0.11)
      );
    }
    magNode.add(new THREE.Mesh(mergeClean(finGeos, 3), mats.darkGunmetal));
    receiverNode.add(magNode);
    basePositions.Magazine_Well = magNode.position.clone();
    registerExplode(magNode, [0, 0, 0.14]);
  }

  const effectiveMuzzlePos: [number, number, number] =
    customMuzzlePos ?? (isMacSmg ? [0, 0.024, 0.215] : cfg.muzzlePos);

  // Click-clack Hollow-Bore Muzzle Attachment (Pistol, Revolver, Shotgun, SMG, Bolt-Rifle)
  let muzzleGroupRef: THREE.Group | null = null;
  if (!isStandaloneCustom && archetypeId !== 'rpg' && archetypeId !== 'rotary-gl') {
    const boreR =
      customBoreRadius ??
      (archetypeId === 'shotgun' ? 0.0122 : archetypeId === 'smg' ? 0.0086 : 0.007);
    const muzzleGroup = buildMuzzleAttachment(loadout.muzzle, boreR, mats);
    muzzleGroup.name = 'MuzzleMount';
    muzzleGroup.position.set(...effectiveMuzzlePos);
    receiverNode.add(muzzleGroup);
    basePositions.MuzzleMount = muzzleGroup.position.clone();
    movableParts.MuzzleMount = muzzleGroup;
    tagMovableSubtree(muzzleGroup, 'MuzzleMount');
    registerExplode(muzzleGroup, [0, 0, 0.14]);
    muzzleGroupRef = muzzleGroup;
  }

  if (!isStandaloneCustom) {
    basePositions.OpticMount = opticMountGroup.position.clone();
    movableParts.OpticMount = opticMountGroup;
    tagMovableSubtree(opticMountGroup, 'OpticMount');

    // Tag parent Chamber_Breech BEFORE child Slide_Blowback / Magazine_Well (revolver & rotary-gl crane parenting!)
    if (chamberNode) {
      movableParts.Chamber_Breech = chamberNode;
      tagMovableSubtree(chamberNode, 'Chamber_Breech');
    }
    if (slideNode) {
      movableParts.Slide_Blowback = slideNode;
      tagMovableSubtree(slideNode, 'Slide_Blowback');
    }
    if (pumpNode) {
      movableParts.Pump_Action = pumpNode;
      tagMovableSubtree(pumpNode, 'Pump_Action');
    }
    if (magNode) {
      movableParts.Magazine_Well = magNode;
      tagMovableSubtree(magNode, 'Magazine_Well');
    }

    // 3D part & mount metadata tagging (general -> specific)
    receiverNode.children.forEach((child) => {
      if (
        child.name.includes('Frame') ||
        child.name.includes('Receiver') ||
        child.name.includes('Tube') ||
        child.name.includes('TriggerHousing') ||
        child.name.includes('StockBed')
      ) {
        tagInspectableSubtree(child, {
          partKey: 'Receiver_Body',
          displayName:
            archetypeId === 'pistol'
              ? 'Receiver Frame'
              : archetypeId === 'revolver'
                ? 'Forged Window Frame'
                : archetypeId === 'bolt-rifle'
                  ? 'Rifle Receiver & Stock'
                  : archetypeId === 'rotary-gl'
                    ? 'Rotary Bridge Frame'
                    : archetypeId === 'shotgun'
                      ? 'Shotgun Receiver Body'
                      : archetypeId === 'smg'
                        ? 'SMG Receiver Body'
                        : 'Venturi Launch Tube',
          subtitle: 'Chassis & Surface Finish',
          mountKind: 'body',
          anchorBias: 'top',
        });
      } else if (
        child.name.includes('Stock') ||
        child.name.includes('Heatshield')
      ) {
        tagInspectableSubtree(child, {
          partKey: 'Stock_Assembly',
          displayName:
            archetypeId === 'rpg' ? 'Walnut Shoulder Heatshield' : 'Buttstock Assembly',
          subtitle: 'Shoulder Stock',
          mountKind: 'body',
          anchorBias: 'top',
        });
      } else if (
        child.name.includes('Barrel') ||
        child.name.includes('Handguard')
      ) {
        tagInspectableSubtree(child, {
          partKey: 'Barrel_Assembly',
          displayName: 'Hollow Barrel Assembly',
          subtitle: 'Hollow Rifled Bore',
          mountKind: 'muzzle',
          movablePartId: muzzleGroupRef ? 'MuzzleMount' : undefined,
          anchorBias: 'top',
        });
      }
    });

    if (recoilSpringNode) {
      tagInspectableSubtree(recoilSpringNode, {
        partKey: 'Recoil_Spring',
        displayName: 'Helical Return Spring',
        subtitle: 'Coiled Return Spring',
        mountKind: 'mechanism',
        anchorBias: 'top',
      });
    }

    if (hammerNode) {
      tagInspectableSubtree(hammerNode, {
        partKey: 'Hammer_Revolute',
        displayName: 'Combat Hammer',
        subtitle: 'Revolute Striker',
        mountKind: 'mechanism',
        anchorBias: 'top',
      });
    }

    if (chamberNode) {
      tagInspectableSubtree(chamberNode, {
        partKey: 'Chamber_Breech',
        displayName:
          archetypeId === 'revolver' || archetypeId === 'rotary-gl'
            ? 'Swing-Out Crane Yoke'
            : archetypeId === 'shotgun'
              ? 'Shell Loading Gate'
              : archetypeId === 'smg'
                ? 'Hinged Top Cover'
                : archetypeId === 'rpg'
                  ? 'Venturi Breech Collar'
                  : 'Chamber Breech Hood',
        subtitle: 'Articulated Breech',
        mountKind: 'mechanism',
        movablePartId: 'Chamber_Breech',
        anchorBias: 'top',
      });
    }

    if (slideNode) {
      tagInspectableSubtree(slideNode, {
        partKey: 'Slide_Blowback',
        displayName:
          archetypeId === 'pistol'
            ? 'Reciprocating Slide'
            : archetypeId === 'revolver'
              ? revolverChassis === 'snub-nose'
                ? '6-Round Fluted Cylinder'
                : '8-Round Magnum Cylinder'
              : archetypeId === 'rotary-gl'
                ? '6-Shot 40mm Drum'
                : archetypeId === 'bolt-rifle'
                  ? 'Turn-Bolt Carrier'
                  : 'Bolt Carrier',
        subtitle: 'Primary Action Carrier',
        mountKind: 'mechanism',
        movablePartId: 'Slide_Blowback',
        anchorBias: 'top',
      });
    }

    if (pumpNode) {
      tagInspectableSubtree(pumpNode, {
        partKey: 'Pump_Action',
        displayName: 'Corncob Pump Forend',
        subtitle: 'Sliding Action Forend',
        mountKind: 'mechanism',
        movablePartId: 'Pump_Action',
        anchorBias: 'bottom',
      });
    }

    // Stamp standalone Pistol_RailBridgeMount + Top Optic Rail & Optic Mount AFTER chamberNode
    if (pistolRailBridgeRef) {
      tagInspectableSubtree(pistolRailBridgeRef, {
        partKey: 'Pistol_RailBridgeMount',
        displayName: 'Optic Bridge Mount',
        subtitle: 'Bolt-On Frame Riser',
        mountKind: 'top-rail',
        movablePartId: 'OpticMount',
        anchorBias: 'top',
      });
    }
    const topSubtitle =
      loadout.optic === 'iron'
        ? 'MIL-STD-1913 · Iron Sights'
        : `MIL-STD-1913 · ${loadout.optic}`;
    tagInspectableSubtree(topRailGroup, {
      partKey: 'Top_Optic_Rail',
      displayName: 'Top 21.2mm Optic Rail',
      subtitle: topSubtitle,
      mountKind: 'top-rail',
      movablePartId: 'OpticMount',
      anchorBias: 'top',
    });
    tagInspectableSubtree(opticMountGroup, {
      partKey: 'Top_Optic_Rail',
      displayName: loadout.optic === 'iron' ? 'Top Iron Sights' : 'Top 21.2mm Optic',
      subtitle: topSubtitle,
      mountKind: 'top-rail',
      movablePartId: 'OpticMount',
      anchorBias: 'top',
    });

    // Stamp Bottom 21.2mm Rail, Underbarrel Attachment & Tommy Foregrip
    const bottomSubtitle =
      loadout.underbarrel === 'none'
        ? 'MIL-STD-1913 Underbarrel'
        : `MIL-STD-1913 · ${loadout.underbarrel}`;
    if (underRailGroupRef) {
      tagInspectableSubtree(underRailGroupRef, {
        partKey: 'Bottom_Picatinny_Rail',
        displayName: 'Bottom 21.2mm Rail Mount',
        subtitle: bottomSubtitle,
        mountKind: 'bottom-rail',
        movablePartId: 'UnderbarrelMount',
        anchorBias: 'bottom',
      });
    }
    if (underAttachRef) {
      tagInspectableSubtree(underAttachRef, {
        partKey: 'Bottom_Picatinny_Rail',
        displayName: 'Underbarrel Attachment',
        subtitle: bottomSubtitle,
        mountKind: 'bottom-rail',
        movablePartId: 'UnderbarrelMount',
        anchorBias: 'bottom',
      });
    }
    if (tommyForegripMeshRef) {
      tagInspectableSubtree(tommyForegripMeshRef, {
        partKey: 'Bottom_Picatinny_Rail',
        displayName: 'Walnut Tommy Foregrip',
        subtitle: 'Underbarrel Mount',
        mountKind: 'bottom-rail',
        anchorBias: 'bottom',
      });
    }

    if (muzzleGroupRef) {
      tagInspectableSubtree(muzzleGroupRef, {
        partKey: 'MuzzleMount',
        displayName: loadout.muzzle === 'standard' ? 'Muzzle Crown' : 'Muzzle Device',
        subtitle: 'Threaded Muzzle',
        mountKind: 'muzzle',
        movablePartId: 'MuzzleMount',
        anchorBias: 'front',
      });
    }

    if (magNode) {
      tagInspectableSubtree(magNode, {
        partKey: 'Magazine_Well',
        displayName:
          archetypeId === 'rpg'
            ? '85mm Rocket'
            : archetypeId === 'shotgun'
              ? '12ga Shell Carrier'
              : 'Detachable Magazine',
        subtitle: 'Feed Assembly',
        mountKind: 'magazine',
        movablePartId: 'Magazine_Well',
        anchorBias: 'bottom',
      });
    }
  }

  let customCadNode: THREE.Group | null = null;
  if (customCadPart && customCadPart.outerZY.length >= 3) {
    customCadNode = buildCustomCadPartGroup(customCadPart, mats);
    receiverNode.add(customCadNode);
    basePositions.CustomCadPart = customCadNode.position.clone();
    movableParts.CustomCadPart = customCadNode;
    tagMovableSubtree(customCadNode, 'CustomCadPart');
    tagInspectableSubtree(customCadNode, {
      partKey: 'CustomCadPart',
      displayName: customCadPart.name || '2D Extruded Part',
      subtitle: '2D Extruded Profile',
      mountKind: 'mechanism',
      movablePartId: 'CustomCadPart',
      anchorBias: 'top',
    });
    registerExplode(customCadNode, [0, 0.06, 0.03]);
  }

  // Fallback sweep: ensure zero untagged meshes anywhere in receiverNode (e.g. RPG foregrip)
  receiverNode.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !obj.userData.inspectMeta) {
      tagInspectableSubtree(obj, {
        partKey: 'Receiver_Body',
        displayName: archetypeId === 'rpg' ? 'Forward Stabilizer Grip' : 'Receiver Body',
        subtitle: 'Receiver Housing',
        mountKind: 'body',
        anchorBias: 'bottom',
      });
    }
  });

  const ikNodes = {} as Record<IkAnchorId, THREE.Object3D>;
  for (const anchor of cfg.anchors) {
    const empty = new THREE.Object3D();
    empty.name = anchor.id;
    empty.position.set(...anchor.defaultLocalPos);
    empty.userData.isIkAnchor = true;

    if (anchor.id === 'Socket_Muzzle' && archetypeId !== 'rpg' && archetypeId !== 'rotary-gl') {
      const extraLen =
        loadout.muzzle === 'suppressor'
          ? 0.132
          : loadout.muzzle === 'compensator' || loadout.muzzle === 'tri-lug'
            ? 0.038
            : 0.011;
      empty.position.set(effectiveMuzzlePos[0], effectiveMuzzlePos[1], effectiveMuzzlePos[2] + extraLen);
    }

    if (anchor.parentNode === 'Pump_Action' && pumpNode) {
      pumpNode.add(empty);
    } else if (anchor.parentNode === 'Trigger_Revolute') {
      fcg.triggerNode.add(empty);
    } else {
      receiverNode.add(empty);
    }
    ikNodes[anchor.id] = empty;
  }

  const socketNodes: Partial<Record<WeaponSocketId, THREE.Object3D>> = {
    Socket_Muzzle: ikNodes.Socket_Muzzle,
    Socket_Eject: ikNodes.Socket_Eject,
  };
  const registerSocket = (
    id: WeaponSocketId,
    parent: THREE.Object3D,
    pos: [number, number, number]
  ) => {
    const existing = root.getObjectByName(id);
    if (existing) {
      socketNodes[id] = existing;
      return existing;
    }
    const socket = new THREE.Object3D();
    socket.name = id;
    socket.position.set(...pos);
    socket.scale.set(1, 1, 1);
    socket.userData.isWeaponSocket = true;
    parent.add(socket);
    socketNodes[id] = socket;
    return socket;
  };

  registerSocket('Socket_Optic_Rail', receiverNode, [
    effectiveRailPos[0],
    effectiveRailPos[1],
    effectiveRailPos[2] + slotZ,
  ]);
  registerSocket(
    'Socket_Underbarrel',
    receiverNode,
    effectiveUnderRailPos ?? [0, -0.011, 0.14]
  );
  registerSocket(
    'Socket_Magazine',
    receiverNode,
    magNode ? [magNode.position.x, magNode.position.y, magNode.position.z] : [0, -0.055, -0.048]
  );
  const primaryPalmAnchor = cfg.anchors.find((a) => a.id === 'IK_Palm_Primary');
  registerSocket(
    'Socket_Grip_Primary',
    receiverNode,
    primaryPalmAnchor ? primaryPalmAnchor.defaultLocalPos : [0, -0.068, -0.052]
  );
  const forendAnchor = cfg.anchors.find((a) => a.id === 'IK_Palm_Forend');
  registerSocket(
    'Socket_Handguard_L',
    pumpNode ?? receiverNode,
    forendAnchor ? forendAnchor.defaultLocalPos : [0.018, -0.02, 0.14]
  );

  const vacantSockets: VacantSocketPreviewSpec[] = [];
  if (!isStandaloneCustom && usesTopPicatinnyOptic && loadout.optic === 'iron') {
    vacantSockets.push({
      id: 'Socket_Optic_Rail',
      label: 'Vacant Optic Rail',
      mountKind: 'top-rail',
      position: [effectiveRailPos[0], effectiveRailPos[1] + 0.014, effectiveRailPos[2] + slotZ],
      size: [0.024, 0.022, 0.064],
    });
  }
  if (!isStandaloneCustom && archetypeId !== 'rpg' && archetypeId !== 'rotary-gl' && loadout.muzzle === 'standard') {
    vacantSockets.push({
      id: 'Socket_Muzzle',
      label: 'Vacant Muzzle Thread',
      mountKind: 'muzzle',
      position: [effectiveMuzzlePos[0], effectiveMuzzlePos[1], effectiveMuzzlePos[2] + 0.026],
      size: [0.024, 0.024, 0.046],
    });
  }
  if (!isStandaloneCustom && effectiveUnderRailPos && loadout.underbarrel === 'none') {
    vacantSockets.push({
      id: 'Socket_Underbarrel',
      label: 'Vacant Underbarrel Rail',
      mountKind: 'bottom-rail',
      position: [effectiveUnderRailPos[0], effectiveUnderRailPos[1] - 0.014, effectiveUnderRailPos[2]],
      size: [0.024, 0.022, 0.052],
    });
  }

  // Resolve PiP Scope & Bore-True Laser anchors directly from built optic/underbarrel nodes
  let scopeCameraAnchor: THREE.Object3D | null = null;
  let adsEyeAnchor: THREE.Object3D | null = null;
  let scopeOcularMesh: THREE.Mesh | null = null;
  let laserEmitterNode: THREE.Object3D | null = null;

  root.traverse((obj) => {
    if (obj.name === 'Socket_ScopeCamera') scopeCameraAnchor = obj;
    else if (obj.name === 'Socket_AdsEye') adsEyeAnchor = obj;
    else if (obj.name === 'Socket_LaserEmitter') laserEmitterNode = obj;
    if (obj instanceof THREE.Mesh && obj.userData.isScopeOcular) {
      scopeOcularMesh = obj;
    }
  });
  if (laserEmitterNode) {
    socketNodes.Socket_LaserEmitter = laserEmitterNode;
  }
  if (!adsEyeAnchor) {
    const fallbackEye = new THREE.Object3D();
    fallbackEye.name = 'Socket_AdsEye_Fallback';
    fallbackEye.position.set(0, effectiveRailPos[1] + 0.014, effectiveRailPos[2] - 0.22);
    receiverNode.add(fallbackEye);
    adsEyeAnchor = fallbackEye;
  }

  const buildDroppedMagMesh = (): THREE.Group => {
    if (archetypeId === 'shotgun') {
      const g = new THREE.Group();
      g.add(
        new THREE.Mesh(
          projectPrimitive(
            new THREE.CylinderGeometry(0.0086, 0.0086, 0.06, 6).rotateX(Math.PI / 2),
            3
          ),
          mats.shotgunHullRed
        )
      );
      return g;
    }
    if (archetypeId === 'rpg') {
      const g = new THREE.Group();
      g.add(
        new THREE.Mesh(
          projectPrimitive(
            new THREE.CylinderGeometry(0.015, 0.015, 0.14, 6).rotateX(Math.PI / 2),
            3
          ),
          mats.darkGunmetal
        )
      );
      return g;
    }
    if (archetypeId === 'bolt-rifle') {
      return buildRifleBoxMagazine(magVariant, mats);
    }
    if (archetypeId === 'revolver' || archetypeId === 'rotary-gl') {
      const g = new THREE.Group();
      const r = archetypeId === 'rotary-gl' ? 0.019 : 0.0055;
      const len = archetypeId === 'rotary-gl' ? 0.085 : 0.036;
      g.add(
        new THREE.Mesh(
          projectPrimitive(new THREE.CylinderGeometry(r, r, len, 6).rotateX(Math.PI / 2), 3),
          archetypeId === 'rotary-gl' ? mats.smokeCanisterAmber : mats.brass
        )
      );
      return g;
    }
    return buildBoxMagazine(
      archetypeId === 'smg',
      magVariant,
      mats,
      archetypeId === 'pistol' || isMacSmg
    );
  };

  const dispose = () => {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
  };

  return {
    root,
    receiverNode,
    receiverShellMeshes,
    slideNode,
    pumpNode,
    hammerNode,
    triggerNode: fcg.triggerNode,
    triggerBarNode: fcg.triggerBarNode,
    searNode: fcg.searNode,
    recoilSpringNode,
    chamberNode,
    magNode,
    extractorNode,
    chamberCartridges,
    customCadNode,
    scopeCameraAnchor,
    adsEyeAnchor,
    scopeOcularMesh,
    laserEmitterNode,
    basePositions,
    movableParts,
    ikNodes,
    socketNodes,
    vacantSockets,
    opticMountGroup,
    assemblyParts,
    railSlotCount: usableSlots.length,
    buildDroppedMagMesh,
    dispose,
  };
}

export interface AmmoLodGeometrySet {
  projectileLod0: THREE.BufferGeometry;
  projectileLod1: THREE.BufferGeometry;
  projectileLod2: THREE.BufferGeometry;
  casingLod0: THREE.BufferGeometry;
  casingLod1: THREE.BufferGeometry;
  casingLod2: THREE.BufferGeometry;
  /** Exact casing base-to-mouth height in SI meters so upright cartridges stand flush on Y=0 */
  caseLengthM: number;
  /** Local Z offset for upright casing center above pedestal (`caseLengthM * 0.5`) */
  uprightCaseZ: number;
  /** Local Z offset for upright projectile seated cleanly into the casing mouth */
  uprightProjZ: number;
  /** Total assembled cartridge height in SI meters */
  totalHeightM: number;
  triCounts: { lod0: number; lod1: number; lod2: number };
  dispose: () => void;
}

function countGeoTris(g: THREE.BufferGeometry): number {
  if (g.index) return Math.round(g.index.count / 3);
  return Math.round((g.attributes.position?.count ?? 0) / 3);
}

function computeAmmoDimensionsAndBuilders(
  archetypeId: WeaponArchetypeId,
  crafterSpec: AmmoCrafterSpec
) {
  const rScale = Math.max(0.65, Math.min(1.75, crafterSpec.caliberScale));
  const lScale = Math.max(0.7, Math.min(1.65, crafterSpec.lengthScale));
  const payload = crafterSpec.payload;

  let baseR = 0.0046;
  let projL = 0.015;
  let caseL = 0.019;

  if (payload === 'warhead-85mm') {
    baseR = 0.024;
    projL = 0.096;
    caseL = 0.072;
  } else if (payload === 'grenade-40mm') {
    baseR = 0.0195;
    projL = 0.052;
    caseL = 0.046;
  } else if (payload === 'hull-12ga') {
    baseR = 0.0094;
    projL = 0.02;
    caseL = 0.056;
  } else if (payload === 'rifle-762') {
    baseR = 0.006;
    projL = 0.026;
    caseL = 0.051;
  } else if (payload === 'spire-556') {
    baseR = 0.0048;
    projL = 0.019;
    caseL = 0.042;
  } else if (payload === 'magnum-44') {
    baseR = 0.0056;
    projL = 0.018;
    caseL = 0.0326;
  } else if (payload === 'acp-45') {
    baseR = 0.0058;
    projL = 0.0165;
    caseL = 0.0228;
  } else if (archetypeId === 'rpg' && payload === 'parabellum-9mm') {
    baseR = 0.0046;
    projL = 0.015;
    caseL = 0.019;
  }

  const R = baseR * rScale;
  const L = projL * lScale;
  const cL = caseL * lScale;
  const maxRadiusM = payload === 'warhead-85mm' ? R * 1.25 : R * 1.22;

  const makeProjectile = (sides: number): THREE.BufferGeometry => {
    let pts: [number, number][];
    if (payload === 'warhead-85mm') {
      pts = [
        [0.0001, -L * 0.5],
        [R * 0.46, -L * 0.5],
        [R * 0.52, -L * 0.22],
        [R * 1.25, L * 0.08],
        [R * 1.18, L * 0.28],
        [R * 0.36, L * 0.62],
        [R * 0.14, L * 0.72],
        [0.0001, L * 0.75],
      ];
    } else if (payload === 'grenade-40mm') {
      pts = [
        [0.0001, -L * 0.48],
        [R * 0.96, -L * 0.48],
        [R * 0.98, L * 0.08],
        [R * 0.84, L * 0.36],
        [R * 0.48, L * 0.54],
        [0.0001, L * 0.6],
      ];
    } else if (payload === 'spire-556' || payload === 'rifle-762') {
      const neckR = R * 0.64;
      pts = [
        [0.0001, -L * 0.5],
        [neckR * 0.84, -L * 0.5],
        [neckR, -L * 0.34],
        [neckR, L * 0.02],
        [neckR * 0.68, L * 0.36],
        [0.0001, L * 0.66],
      ];
    } else if (payload === 'hull-12ga') {
      pts = [
        [0.0001, -L * 0.45],
        [R * 0.92, -L * 0.45],
        [R * 0.92, L * 0.18],
        [R * 0.72, L * 0.42],
        [0.0001, L * 0.5],
      ];
    } else if (payload === 'acp-45' || payload === 'magnum-44') {
      pts = [
        [0.0001, -L * 0.46],
        [R, -L * 0.46],
        [R, L * 0.08],
        [R * 0.78, L * 0.38],
        [R * 0.42, L * 0.46],
        [R * 0.26, L * 0.34],
        [0.0001, L * 0.34],
      ];
    } else {
      pts = [
        [0.0001, -L * 0.46],
        [R, -L * 0.46],
        [R, L * 0.06],
        [R * 0.78, L * 0.38],
        [0.0001, L * 0.56],
      ];
    }
    return buildSafeLathe(pts, sides, true, 3);
  };

  const makeCasing = (sides: number): THREE.BufferGeometry => {
    const cR = R * 1.06;
    if (payload === 'spire-556' || payload === 'rifle-762') {
      const neckR = R * 0.7;
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [cR * 1.04, -cL * 0.5],
        [cR * 1.04, -cL * 0.44],
        [cR * 0.88, -cL * 0.4],
        [cR, -cL * 0.34],
        [cR * 0.96, cL * 0.18],
        [neckR, cL * 0.32],
        [neckR, cL * 0.5],
        [neckR * 0.84, cL * 0.5],
        [neckR * 0.84, cL * 0.24],
        [0.0001, cL * 0.24],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    if (payload === 'hull-12ga' || payload === 'grenade-40mm') {
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [cR * 1.12, -cL * 0.5],
        [cR * 1.12, -cL * 0.45],
        [cR * 1.02, -cL * 0.44],
        [cR, cL * 0.5],
        [cR * 0.88, cL * 0.5],
        [cR * 0.88, cL * 0.28],
        [0.0001, cL * 0.28],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    if (payload === 'warhead-85mm') {
      const stemR = R * 0.48;
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [stemR * 1.18, -cL * 0.5],
        [stemR * 0.94, -cL * 0.32],
        [stemR, cL * 0.5],
        [stemR * 0.82, cL * 0.5],
        [0.0001, cL * 0.25],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    const rimMul = payload === 'magnum-44' ? 1.16 : 1.06;
    const pts: [number, number][] = [
      [0.0001, -cL * 0.5],
      [cR * rimMul, -cL * 0.5],
      [cR * rimMul, -cL * 0.42],
      [cR * 0.9, -cL * 0.36],
      [cR, -cL * 0.28],
      [cR * 0.98, cL * 0.5],
      [cR * 0.84, cL * 0.5],
      [cR * 0.84, cL * 0.2],
      [0.0001, cL * 0.2],
    ];
    return buildSafeLathe(pts, sides, true, 3);
  };

  const uprightCaseZ = cL * 0.5;
  const uprightProjZ = cL + L * 0.24;
  const totalHeightM =
    cL + L * (payload === 'warhead-85mm' ? 0.99 : payload === 'spire-556' ? 0.9 : 0.78);

  return {
    cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    maxRadiusM,
    makeProjectile,
    makeCasing,
  };
}

/**
 * Parametric cartridge generator (`LOD0` N-gon up to 20-gon, `LOD1` 6-gon, `LOD2` 3-gon)
 * used by the instanced 1,200-casing runtime pool.
 */
export function buildAmmoLodSet(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  crafterSpec: AmmoCrafterSpec = DEFAULT_AMMO_CRAFTER
): AmmoLodGeometrySet {
  const n0 = Math.max(3, Math.min(20, Math.round(radialSides)));
  const { cL, uprightCaseZ, uprightProjZ, totalHeightM, makeProjectile, makeCasing } =
    computeAmmoDimensionsAndBuilders(archetypeId, crafterSpec);

  const projectileLod0 = makeProjectile(n0);
  const projectileLod1 = makeProjectile(6);
  const projectileLod2 = makeProjectile(3);

  const casingLod0 = makeCasing(n0);
  const casingLod1 = makeCasing(6);
  const casingLod2 = makeCasing(3);

  return {
    projectileLod0,
    projectileLod1,
    projectileLod2,
    casingLod0,
    casingLod1,
    casingLod2,
    caseLengthM: cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    triCounts: {
      lod0: countGeoTris(projectileLod0) + countGeoTris(casingLod0),
      lod1: countGeoTris(projectileLod1) + countGeoTris(casingLod1),
      lod2: countGeoTris(projectileLod2) + countGeoTris(casingLod2),
    },
    dispose: () => {
      projectileLod0.dispose();
      projectileLod1.dispose();
      projectileLod2.dispose();
      casingLod0.dispose();
      casingLod1.dispose();
      casingLod2.dispose();
    },
  };
}

export interface AmmoLodChainStep {
  lodIndex: number;
  sides: number; // 20..3 for 3D N-gon lathe, 2 for alpha-cutout billboard quad
  isBillboard: boolean;
  label: string;
  projectileGeo: THREE.BufferGeometry | null;
  casingGeo: THREE.BufferGeometry | null;
  billboardGeo: THREE.BufferGeometry | null;
  triCount: number;
  lodSwitchDistanceM: number;
}

export interface AmmoLodChainSet {
  steps: AmmoLodChainStep[];
  caseLengthM: number;
  uprightCaseZ: number;
  uprightProjZ: number;
  totalHeightM: number;
  maxRadiusM: number;
  dispose: () => void;
}

/**
 * Generates the full descending `for`-loop cartridge LOD chain from `maxSides` (`20`-gon max)
 * through intermediate N-gons (`20, 16, 12, 8, 6, 4, 3`) down to a `2`-gon (`2`-triangle)
 * alpha-cutout silhouette billboard.
 */
export function buildAmmoLodChain(
  archetypeId: WeaponArchetypeId,
  maxSides: number,
  crafterSpec: AmmoCrafterSpec = DEFAULT_AMMO_CRAFTER
): AmmoLodChainSet {
  const heroSides = Math.max(4, Math.min(20, Math.round(maxSides)));
  const { cL, uprightCaseZ, uprightProjZ, totalHeightM, maxRadiusM, makeProjectile, makeCasing } =
    computeAmmoDimensionsAndBuilders(archetypeId, crafterSpec);

  const canonicalSteps = [20, 16, 12, 8, 6, 4, 3, 2];
  const sideTargets: number[] = [heroSides];
  for (let i = 0; i < canonicalSteps.length; i++) {
    const cand = canonicalSteps[i];
    if (cand < heroSides) {
      sideTargets.push(cand);
    }
  }

  const steps: AmmoLodChainStep[] = [];
  const baseSwitchDist = Math.max(0.22, totalHeightM * 4.5);

  for (let i = 0; i < sideTargets.length; i++) {
    const sides = sideTargets[i];
    const lodSwitchDistanceM = i === 0 ? 0 : Number((baseSwitchDist * i * 0.72).toFixed(3));
    if (sides === 2) {
      const billboardGeo = new THREE.PlaneGeometry(maxRadiusM * 2.24, totalHeightM).translate(
        0,
        totalHeightM * 0.5,
        0
      );
      steps.push({
        lodIndex: i,
        sides: 2,
        isBillboard: true,
        label: '2-gon Alpha Billboard',
        projectileGeo: null,
        casingGeo: null,
        billboardGeo,
        triCount: countGeoTris(billboardGeo),
        lodSwitchDistanceM,
      });
    } else {
      const projectileGeo = makeProjectile(sides);
      const casingGeo = makeCasing(sides);
      steps.push({
        lodIndex: i,
        sides,
        isBillboard: false,
        label: i === 0 ? `${sides}-gon Hero` : `${sides}-gon LOD${i}`,
        projectileGeo,
        casingGeo,
        billboardGeo: null,
        triCount: countGeoTris(projectileGeo) + countGeoTris(casingGeo),
        lodSwitchDistanceM,
      });
    }
  }

  return {
    steps,
    caseLengthM: cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    maxRadiusM,
    dispose: () => {
      for (let i = 0; i < steps.length; i++) {
        steps[i].projectileGeo?.dispose();
        steps[i].casingGeo?.dispose();
        steps[i].billboardGeo?.dispose();
      }
    },
  };
}
