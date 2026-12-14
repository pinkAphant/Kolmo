import * as THREE from "three";
import {
  assertSceneIdentityWorldScale,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrImplicitShape,
  type KhrJointDriveSpec,
  type KhrJointSpec,
  type KhrSocketPose,
} from "@khr3/core";
import { sanitizeShaderMaterials } from "./glbPhysicsExporter.ts";
import { createArmoryMaterials, enforceFlatShadingOnOpaqueMaterials } from "./materials.ts";
import type { ModularLoadout, WeaponArchetypeId, WeaponJointSpec } from "./physicsSchema.ts";
import { buildWeaponRig } from "./proceduralGeometry.ts";
import {
  DEFAULT_LOADOUT,
  RECEIVER_COLLIDER_SPECS,
  WEAPON_ARCHETYPES,
} from "./weaponSpecs.ts";

export type ArmorySupportedArchetypeId = WeaponArchetypeId;

const ID_QUAT: [number, number, number, number] = [0, 0, 0, 1];
/** +90° X rotation aligning Rapier/KHR +Y cylinder/capsule primitives along the weapon's +Z bore axis. */
const Z_ALIGNED_CYL_QUAT: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();

function axisVectorFromIndex(axisIdx: 0 | 1 | 2): [number, number, number] {
  if (axisIdx === 0) return [1, 0, 0];
  if (axisIdx === 1) return [0, 1, 0];
  return [0, 0, 1];
}

function implicitShapeFromJointSpec(spec: WeaponJointSpec): KhrImplicitShape {
  const [sx, sy, sz] = spec.colliderExtents;
  if (spec.colliderShape === "cylinder") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "cylinder", height: h, radiusTop: r, radiusBottom: r };
  }
  if (spec.colliderShape === "capsule") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "capsule", height: h, radiusTop: r, radiusBottom: r };
  }
  return {
    type: "box",
    size: [
      Number(Math.max(0.002, sx).toFixed(4)),
      Number(Math.max(0.002, sy).toFixed(4)),
      Number(Math.max(0.002, sz).toFixed(4)),
    ],
  };
}

function readScenePose(node: THREE.Object3D): {
  position: [number, number, number];
  quaternion: [number, number, number, number];
} {
  node.getWorldPosition(_tmpPos);
  node.getWorldQuaternion(_tmpQuat);
  if (_tmpQuat.lengthSq() > 0) _tmpQuat.normalize();
  else _tmpQuat.identity();
  return {
    position: [_tmpPos.x, _tmpPos.y, _tmpPos.z],
    quaternion: [_tmpQuat.x, _tmpQuat.y, _tmpQuat.z, _tmpQuat.w],
  };
}

/**
 * Compiles any of the 7 articulated CAD weapon archetypes (`pistol`, `revolver`, `smg`,
 * `shotgun`, `bolt-rifle`, `rotary-gl`, `rpg`) from `src/firearms/` into a strict `[1, 1, 1]` SI
 * `KhrAssetBundle` with `Receiver`, articulated `Slide` (`prismatic` blowback/bolt/pump where
 * applicable), and canonical `Socket_Hand_R`, `grip_primary`, `Socket_Muzzle`, `muzzle`,
 * `Socket_AdsEye`, and `Socket_Eject`.
 *
 * Pure Three.js / Node-safe (zero DOM or React imports).
 */
export function compileArmoryWeaponBundle(
  archetypeId: WeaponArchetypeId = "pistol",
  loadoutOverrides?: Partial<ModularLoadout>,
): KhrAssetBundle {
  const spec = WEAPON_ARCHETYPES[archetypeId];
  const recColliderSpec = RECEIVER_COLLIDER_SPECS[archetypeId];
  const loadout: ModularLoadout = {
    ...DEFAULT_LOADOUT,
    pistolChassis: "service-9",
    optic: archetypeId === "pistol" ? "iron" : DEFAULT_LOADOUT.optic,
    muzzle: archetypeId === "pistol" ? "standard" : DEFAULT_LOADOUT.muzzle,
    underbarrel: archetypeId === "pistol" ? "none" : DEFAULT_LOADOUT.underbarrel,
    ...loadoutOverrides,
  };

  const mats = createArmoryMaterials(loadout.finish ?? "parkerized", { useTrimTextures: false });
  const rig = buildWeaponRig(archetypeId, loadout, mats);
  const scene = rig.root;
  scene.name = `Kolmo_Armory_${archetypeId}`;

  sanitizeShaderMaterials(scene);
  enforceFlatShadingOnOpaqueMaterials(scene);
  // Dispose every palette/shader material not attached to the compiled scene
  mats.disposeUnattached(scene);

  const primaryActionNode = rig.slideNode ?? rig.chamberNode ?? rig.magNode;
  if (!primaryActionNode) {
    throw new Error(`Armory archetype "${archetypeId}" produced no primary articulated node`);
  }
  primaryActionNode.name = "Slide";

  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  const receiverPose = readScenePose(rig.receiverNode);
  const receiverBody: KhrBodySpec = {
    nodeName: "Receiver",
    object: rig.receiverNode,
    isKinematic: false,
    hasExplicitMotion: true,
    hasExplicitCom: false,
    hasExplicitInertia: false,
    hasExplicitInertiaOrientation: false,
    mass: recColliderSpec.massKg,
    centerOfMass: [0, 0, 0],
    inertiaDiagonal: [0, 0, 0],
    inertiaOrientation: ID_QUAT,
    linearVelocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    gravityFactor: 1,
    localPosition: receiverPose.position,
    localQuaternion: receiverPose.quaternion,
    colliders: [
      {
        shape: { type: "box", size: [...recColliderSpec.size] },
        localPosition: [0, 0.01, recColliderSpec.size[2] * 0.2],
        localQuaternion: ID_QUAT,
        friction: 0.6,
        restitution: 0.1,
      },
    ],
    joint: null,
    role: "receiver",
  };

  const slideSpec =
    spec.joints.find((j) => j.semanticRole === "slide_blowback") ??
    spec.joints.find((j) => j.semanticRole === "chamber_breech") ??
    spec.joints[0]!;

  const buildArticulatedBody = (
    nodeName: string,
    object: THREE.Object3D,
    jSpec: WeaponJointSpec,
    jointIndex: number,
    role: string,
  ): KhrBodySpec => {
    const pose = readScenePose(object);
    const axisIndex = jSpec.axis[0];
    const axis = axisVectorFromIndex(axisIndex);
    const drive: KhrJointDriveSpec = {
      type: jSpec.drive.type,
      mode: jSpec.drive.mode,
      axis: axisIndex,
      positionTarget: jSpec.drive.positionTarget,
      velocityTarget: jSpec.drive.velocityTarget,
      stiffness: jSpec.drive.stiffness,
      damping: jSpec.drive.damping,
    };
    const joint: KhrJointSpec = {
      index: jointIndex,
      nodeName,
      connectedNodeName: "Receiver",
      kind: jSpec.jointType,
      axis,
      limits: [jSpec.limits.min, jSpec.limits.max],
      limitStiffness: jSpec.limits.stiffness,
      limitDamping: jSpec.limits.damping,
      enableCollision: false,
      drive,
      drives: [drive],
      anchor1: [...pose.position],
      anchor2: [0, 0, 0],
      role,
    };
    const colliderQuat: [number, number, number, number] =
      jSpec.colliderShape === "cylinder" || jSpec.colliderShape === "capsule"
        ? Z_ALIGNED_CYL_QUAT
        : ID_QUAT;
    return {
      nodeName,
      object,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: false,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: jSpec.massKg,
      centerOfMass: [0, 0, 0],
      inertiaDiagonal: [0, 0, 0],
      inertiaOrientation: ID_QUAT,
      linearVelocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      gravityFactor: 1,
      localPosition: pose.position,
      localQuaternion: pose.quaternion,
      colliders: [
        {
          shape: implicitShapeFromJointSpec(jSpec),
          localPosition: [0, 0, 0],
          localQuaternion: colliderQuat,
          friction: 0.42,
          restitution: 0.15,
        },
      ],
      joint,
      role,
    };
  };

  const bodies: KhrBodySpec[] = [
    receiverBody,
    buildArticulatedBody("Slide", primaryActionNode, slideSpec, 0, "slide"),
  ];

  if (archetypeId === "shotgun" && rig.pumpNode) {
    const pumpSpec = spec.joints.find((j) => j.semanticRole === "pump_action");
    if (pumpSpec) {
      bodies.push(buildArticulatedBody("Pump_Action", rig.pumpNode, pumpSpec, 1, "pump_action"));
    }
  }

  const sockets: Record<string, [number, number, number]> = {};
  const socketPoses: Record<string, KhrSocketPose> = {};

  const recordSocket = (key: string, node: THREE.Object3D | null | undefined, parentPartName = "Receiver"): void => {
    if (!node) return;
    const pose = readScenePose(node);
    sockets[key] = pose.position;
    socketPoses[key] = {
      name: key,
      position: pose.position,
      quaternion: pose.quaternion,
      parentPartName,
    };
  };

  const handNode = rig.socketNodes.Socket_Hand_R ?? rig.socketNodes.Socket_Grip_Primary ?? rig.ikNodes.IK_Palm_Primary;
  const muzzleNode = rig.socketNodes.Socket_Muzzle ?? rig.ikNodes.Socket_Muzzle;
  const ejectNode = rig.socketNodes.Socket_Eject ?? rig.ikNodes.Socket_Eject;
  const adsEyeNode = rig.adsEyeAnchor ?? scene.getObjectByName("Socket_AdsEye");

  recordSocket("Socket_Hand_R", handNode);
  recordSocket("grip_primary", handNode);
  recordSocket("Socket_Grip_Primary", rig.socketNodes.Socket_Grip_Primary ?? handNode);
  recordSocket("Socket_Muzzle", muzzleNode);
  recordSocket("muzzle", muzzleNode);
  recordSocket("Socket_AdsEye", adsEyeNode);
  recordSocket("Socket_Eject", ejectNode);
  recordSocket("Socket_Optic_Rail", rig.socketNodes.Socket_Optic_Rail);
  recordSocket("Socket_Underbarrel", rig.socketNodes.Socket_Underbarrel);
  recordSocket("Socket_Magazine", rig.socketNodes.Socket_Magazine);
  recordSocket(
    "Socket_Handguard_L",
    rig.socketNodes.Socket_Handguard_L,
    archetypeId === "shotgun" && rig.pumpNode ? "Pump_Action" : "Receiver",
  );
  if (rig.socketNodes.Socket_LaserEmitter) {
    recordSocket("Socket_LaserEmitter", rig.socketNodes.Socket_LaserEmitter);
  }
  for (const [ikId, ikObj] of Object.entries(rig.ikNodes)) {
    if (!socketPoses[ikId]) {
      recordSocket(
        ikId,
        ikObj,
        archetypeId === "shotgun" && ikId === "IK_Palm_Forend" && rig.pumpNode ? "Pump_Action" : "Receiver",
      );
    }
  }

  let totalDynamicMass = 0;
  let wx = 0;
  let wy = 0;
  let wz = 0;
  for (const b of bodies) {
    totalDynamicMass += b.mass;
    const colPos = b.colliders[0]?.localPosition;
    wx += (b.localPosition[0] + (colPos?.[0] ?? 0)) * b.mass;
    wy += (b.localPosition[1] + (colPos?.[1] ?? 0)) * b.mass;
    wz += (b.localPosition[2] + (colPos?.[2] ?? 0)) * b.mass;
  }
  const invM = totalDynamicMass > 0 ? 1 / totalDynamicMass : 0;

  return {
    scene,
    bodies,
    wheels: [],
    propellers: [],
    sockets,
    socketPoses,
    totalDynamicMass,
    centerOfMass: [wx * invM, wy * invM, wz * invM],
  };
}
