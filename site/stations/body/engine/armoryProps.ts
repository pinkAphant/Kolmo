import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  buildArmoryWeaponRig,
  type ModularLoadout,
  type WeaponArchetypeId,
} from '@khr3/launchers/three';
import { ArmoryArchetypePropId, TestWeaponPropId, WeaponIkAnchorId } from '../types/bodySchema';
import { disposeObjectTree } from './materials';

export interface BuiltArmoryProp {
  id: TestWeaponPropId;
  label: string;
  root: THREE.Group;
  anchors: Partial<Record<WeaponIkAnchorId, THREE.Object3D>>;
  twoHanded: boolean;
  dispose: () => void;
}

const ALL_ANCHOR_IDS: readonly WeaponIkAnchorId[] = [
  'IK_Palm_Primary',
  'IK_Palm_Forend',
  'IK_Palm_Secondary',
  'IK_Index_Trigger',
  'IK_Thumb_Safety',
  'Socket_Grip_R',
  'Socket_Grip_Offhand_L',
  'IK_Thumb_Primary',
  'IK_Index_Primary',
  'IK_Middle_Primary',
  'IK_Ring_Primary',
  'IK_Pinky_Primary',
  'IK_Little_Primary',
  'IK_Thumb_Secondary',
  'IK_Index_Secondary',
  'IK_Middle_Secondary',
  'IK_Ring_Secondary',
  'IK_Pinky_Secondary',
  'IK_Little_Secondary',
  'Socket_Muzzle',
  'Socket_Eject',
  'Socket_LaserEmitter',
  'Socket_AdsEye',
];

const SOCKET_ID_TO_ANCHOR: Record<string, WeaponIkAnchorId> = {
  grip_primary: 'IK_Palm_Primary',
  grip_secondary: 'IK_Palm_Secondary',
  finger_thumb_primary: 'IK_Thumb_Primary',
  finger_index_primary: 'IK_Index_Primary',
  finger_middle_primary: 'IK_Middle_Primary',
  finger_ring_primary: 'IK_Ring_Primary',
  finger_pinky_primary: 'IK_Pinky_Primary',
  finger_little_primary: 'IK_Pinky_Primary',
  finger_thumb_secondary: 'IK_Thumb_Secondary',
  finger_index_secondary: 'IK_Index_Secondary',
  finger_middle_secondary: 'IK_Middle_Secondary',
  finger_ring_secondary: 'IK_Ring_Secondary',
  finger_pinky_secondary: 'IK_Pinky_Secondary',
  finger_little_secondary: 'IK_Pinky_Secondary',
};

export function collectArmoryAnchors(root: THREE.Object3D): Partial<Record<WeaponIkAnchorId, THREE.Object3D>> {
  const anchors: Partial<Record<WeaponIkAnchorId, THREE.Object3D>> = {};
  root.traverse((obj) => {
    for (const aid of ALL_ANCHOR_IDS) {
      if (obj.name === aid || obj.userData?.socketId === aid) {
        anchors[aid] = obj;
      }
    }
    const sid = obj.userData?.socketId;
    if (typeof sid === 'string') {
      const mapped = SOCKET_ID_TO_ANCHOR[sid];
      if (mapped && !anchors[mapped]) {
        anchors[mapped] = obj;
      }
    }
  });
  if (!anchors.IK_Pinky_Primary && anchors.IK_Little_Primary) {
    anchors.IK_Pinky_Primary = anchors.IK_Little_Primary;
  }
  if (!anchors.IK_Little_Primary && anchors.IK_Pinky_Primary) {
    anchors.IK_Little_Primary = anchors.IK_Pinky_Primary;
  }
  if (!anchors.IK_Pinky_Secondary && anchors.IK_Little_Secondary) {
    anchors.IK_Pinky_Secondary = anchors.IK_Little_Secondary;
  }
  if (!anchors.IK_Little_Secondary && anchors.IK_Pinky_Secondary) {
    anchors.IK_Little_Secondary = anchors.IK_Pinky_Secondary;
  }
  if (!anchors.IK_Palm_Primary && anchors.Socket_Grip_R) {
    anchors.IK_Palm_Primary = anchors.Socket_Grip_R;
  }
  if (!anchors.IK_Palm_Forend) {
    anchors.IK_Palm_Forend = anchors.IK_Palm_Secondary ?? anchors.Socket_Grip_Offhand_L;
  }
  return anchors;
}

/**
 * Builds a real procedural 3D `@khr3/launchers/three` armory rig (`+Z` forward, SI `[1,1,1]`)
 * with full trim-sheet PBR materials, articulated mechanism subtrees, modular attachments,
 * and canonical `IK_Palm_Primary`, `IK_Palm_Forend`, `IK_Index_Trigger`, `Socket_Muzzle`,
 * and `Socket_AdsEye` anchors.
 */
export function buildProceduralArmoryProp(
  id: ArmoryArchetypePropId,
  loadout?: Partial<ModularLoadout>
): BuiltArmoryProp {
  const defaultLoadout: Partial<ModularLoadout> =
    id === 'smg'
      ? { optic: 'red-dot', underbarrel: 'vertical-grip', muzzle: 'compensator' }
      : id === 'bolt-rifle'
        ? { optic: 'zoom-scope', muzzle: 'suppressor' }
        : id === 'shotgun'
          ? { optic: 'holographic', muzzle: 'standard' }
          : { optic: 'iron', muzzle: 'standard' };

  const built = buildArmoryWeaponRig(id as WeaponArchetypeId, {
    loadout: { ...defaultLoadout, ...loadout },
  });
  built.root.updateMatrixWorld(true);
  const anchors: Partial<Record<WeaponIkAnchorId, THREE.Object3D>> = {
    ...built.ikNodes,
    ...collectArmoryAnchors(built.root),
  };
  const twoHanded =
    id !== 'pistol' &&
    id !== 'revolver' &&
    Boolean(anchors.IK_Palm_Forend || anchors.IK_Palm_Secondary || anchors.Socket_Grip_Offhand_L);

  return {
    id,
    label: built.archetype.name,
    root: built.root,
    anchors,
    twoHanded,
    dispose: () => built.dispose(),
  };
}

/**
 * Loads any `.glb` exported from `threejs-khr-armory` / `@khr3/launchers` and extracts its
 * `IK_Palm_Primary`, `IK_Palm_Forend`, `IK_Index_Trigger`, `IK_Thumb_Safety`, `Socket_Muzzle`,
 * and `Socket_AdsEye` anchors.
 */
export async function loadCustomArmoryGlbProp(name: string, buffer: ArrayBuffer): Promise<BuiltArmoryProp> {
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(buffer.slice(0), '');
  const root = new THREE.Group();
  root.name = `ArmoryProp_Custom_${name}`;
  root.add(gltf.scene);
  root.updateMatrixWorld(true);

  const anchors = collectArmoryAnchors(root);

  return {
    id: 'custom-glb',
    label: name,
    root,
    anchors,
    twoHanded: Boolean(anchors.IK_Palm_Forend || anchors.IK_Palm_Secondary || anchors.Socket_Grip_Offhand_L),
    dispose: () => disposeObjectTree(root),
  };
}
