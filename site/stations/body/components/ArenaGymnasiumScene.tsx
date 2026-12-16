import { configureSharedKtx2Renderer } from '@khr3/core';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bvh, CameraControlsImpl, Grid, useAnimations } from '@react-three/drei';
import { CuboidCollider, RigidBody, type RapierRigidBody } from '@react-three/rapier';
import {
  disposeKhrBundle,
  loadKhrGlb,
  type KhrAssetBundle,
} from 'station-khr3';
import { KhrAssembly, PhysicsWorld, type KhrAssemblyHandle } from 'station-khr3/react';
import {
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  WEAPON_ARCHETYPES,
  advanceFixedSimulation,
  audioSynth,
  buildArmoryWeaponRig,
  createEmptySimEvents,
  createInitialSimState,
  triggerSimFire,
  triggerSimRack,
  triggerSimReload,
  type BuiltStandaloneArmoryRig,
  type FixedArmorySimState,
  type ModularLoadout,
} from '@khr3/launchers/three';
import {
  Ecctrl,
  EcctrlAnimationStateController,
  useEcctrlAnimationStore,
  type EcctrlAnimationState,
  type EcctrlHandle,
} from '@pinkaphant/ecctrl';
import { EcctrlCameraControls, type EcctrlCameraControlsHandle } from '@pinkaphant/ecctrl/camera';
import { ArmoryArchetypePropId, BuiltBodyRig, RagdollSegmentId } from '../types/bodySchema';
import { bodyEyeOffsetY, bodyRestCenterY, fitBodySiToHeight } from '../engine/anthropometrics';
import { buildProceduralArmoryProp, type BuiltArmoryProp } from '../engine/armoryProps';
import { exportBodyRagdollGlb } from '../engine/bodyExporter';
import { createBodyFingerPoser } from '../engine/fingerPoser';
import { createEmbodiedArmPoser } from '../engine/embodiedArms';
import { applyExpressionWeightsToMeshes } from '../engine/vrmSkeleton';
import { loadSampleBasemeshRig } from '../engine/sampleAssets';
import { countRunningBlades } from '../engine/prosthetics';
import { createSpringBoneSolver } from '../engine/springBoneSolver';
import { DEFAULT_ANTHROPOMETRICS, useBodyStore } from '../store/useBodyStore';
import { SceneLighting } from './SceneLighting';
import { SceneAssets } from './SceneAssets';

const STATE_TO_CLIP: Record<EcctrlAnimationState, string> = {
  IDLE: 'Idle_Loop',
  WALK: 'Walk_Loop',
  RUN: 'Jog_Fwd_Loop',
  JUMP_START: 'Jump_Start',
  JUMP_IDLE: 'Jump_Loop',
  JUMP_FALL: 'Jump_Loop',
  JUMP_LAND: 'Jump_Land',
};

const HOTKEY_WEAPONS: readonly ArmoryArchetypePropId[] = [
  'pistol',
  'revolver',
  'smg',
  'shotgun',
  'bolt-rifle',
  'rotary-gl',
  'rpg',
];

interface DummySpawnSpec {
  readonly id: string;
  readonly name: string;
  readonly position: [number, number, number];
  readonly rotationY: number;
}

const ARENA_DUMMY_SPECS: readonly DummySpawnSpec[] = [
  { id: 'dummy-01', name: 'Target-01', position: [-2.4, 0, 7.5], rotationY: Math.PI },
  { id: 'dummy-02', name: 'Target-02', position: [2.6, 0, 9.2], rotationY: Math.PI },
  { id: 'dummy-03', name: 'Target-03', position: [0.0, 0.96, 8.2], rotationY: Math.PI },
  { id: 'dummy-04', name: 'Target-04', position: [-0.8, 0, 14.5], rotationY: Math.PI },
];

interface DummyRuntimeState {
  ragdolled: boolean;
  hp: number;
  hitSegment: RagdollSegmentId;
  impulseVec: [number, number, number];
}

interface BuiltTargetDummy {
  spec: DummySpawnSpec;
  rig: BuiltBodyRig;
  hitboxes: THREE.Mesh[];
  dispose: () => void;
}

const _raycaster = new THREE.Raycaster();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _poleR = new THREE.Vector3();
const _poleL = new THREE.Vector3();
const _charWorldQuat = new THREE.Quaternion();
const _tracerMid = new THREE.Vector3();
const _tracerDir = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);

const TRACER_POOL_SIZE = 8;

interface TracerSlot {
  active: boolean;
  ttl: number;
  maxTtl: number;
  start: THREE.Vector3;
  end: THREE.Vector3;
}

interface ArenaShotInfo {
  readonly archetypeId: ArmoryArchetypePropId;
  readonly magAmmo: number;
  readonly magCapacity: number;
  readonly muzzleOrigin: readonly [number, number, number];
}

interface DirectLauncherHandle {
  readonly archetypeId: ArmoryArchetypePropId;
  readonly simState: FixedArmorySimState;
  readonly scene: THREE.Object3D | null;
  fireOnce(): boolean;
  setFullAuto(active: boolean): void;
  rack(): void;
  reload(): boolean;
}

const SHOOTER_MOUSE_BUTTONS = {
  left: CameraControlsImpl.ACTION.NONE,
  middle: CameraControlsImpl.ACTION.NONE,
  right: CameraControlsImpl.ACTION.NONE,
  wheel: CameraControlsImpl.ACTION.NONE,
};

function createMonolithicHeadCuller(rig: BuiltBodyRig) {
  const skel = rig.skeleton;
  const headBones = new Set<number>();
  if (rig.bones.head) {
    rig.bones.head.traverse((o) => {
      if ((o as THREE.Bone).isBone) {
        const idx = skel.bones.indexOf(o as THREE.Bone);
        if (idx >= 0) headBones.add(idx);
      }
    });
  }
  skel.bones.forEach((b, idx) => {
    if (/head|eye|jaw|hair|skull|face|teeth|tongue/i.test(b.name) && !/neck/i.test(b.name)) {
      headBones.add(idx);
    }
  });

  const records: Array<{
    mesh: THREE.Mesh;
    origMat: THREE.Material | THREE.Material[];
    origIdx: THREE.BufferAttribute | null;
    origGroups: Array<{ start: number; count: number; materialIndex: number }>;
    culledMat: THREE.Material[];
    partIdx: THREE.BufferAttribute;
    partGroups: Array<{ start: number; count: number; materialIndex: number }>;
  }> = [];

  rig.root.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh || !sm.geometry) return;
    const geo = sm.geometry;
    const si = geo.getAttribute('skinIndex');
    const sw = geo.getAttribute('skinWeight');
    const pos = geo.getAttribute('position');
    if (!si || !sw || !pos) return;

    const headW = (vi: number) => {
      let w = 0;
      for (let k = 0; k < 4; k++) {
        if (headBones.has(Math.round(si.getComponent(vi, k)))) w += sw.getComponent(vi, k);
      }
      return w;
    };

    const origMats = Array.isArray(sm.material) ? sm.material : [sm.material];
    const origIdx = geo.getIndex();
    const triCount = origIdx ? Math.floor(origIdx.count / 3) : Math.floor(pos.count / 3);
    const origGroups =
      geo.groups.length > 0
        ? geo.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex ?? 0 }))
        : [{ start: 0, count: triCount * 3, materialIndex: 0 }];

    const bodyByMat: number[][] = origMats.map(() => []);
    const headByMat: number[][] = origMats.map(() => []);
    let headCount = 0;
    for (const grp of origGroups) {
      const mIdx = Math.min(origMats.length - 1, Math.max(0, grp.materialIndex));
      const end = Math.min(triCount * 3, grp.start + grp.count);
      for (let k = grp.start; k + 2 < end; k += 3) {
        const a = origIdx ? origIdx.getX(k) : k;
        const b = origIdx ? origIdx.getX(k + 1) : k + 1;
        const c = origIdx ? origIdx.getX(k + 2) : k + 2;
        if (headW(a) > 0.45 || headW(b) > 0.45 || headW(c) > 0.45) {
          headByMat[mIdx].push(a, b, c);
          headCount++;
        } else {
          bodyByMat[mIdx].push(a, b, c);
        }
      }
    }
    if (headCount === 0) return;

    const culledMat = [
      ...origMats,
      ...origMats.map((m) => {
        const c = m.clone();
        c.colorWrite = false;
        c.depthWrite = false;
        return c;
      }),
    ];
    const flat: number[] = [];
    const partGroups: Array<{ start: number; count: number; materialIndex: number }> = [];
    for (let mIdx = 0; mIdx < origMats.length; mIdx++) {
      if (bodyByMat[mIdx].length > 0) {
        partGroups.push({ start: flat.length, count: bodyByMat[mIdx].length, materialIndex: mIdx });
        for (const v of bodyByMat[mIdx]) flat.push(v);
      }
      if (headByMat[mIdx].length > 0) {
        partGroups.push({ start: flat.length, count: headByMat[mIdx].length, materialIndex: origMats.length + mIdx });
        for (const v of headByMat[mIdx]) flat.push(v);
      }
    }
    const Ctor = pos.count > 65535 ? Uint32Array : Uint16Array;
    records.push({
      mesh: sm,
      origMat: sm.material,
      origIdx,
      origGroups,
      culledMat,
      partIdx: new THREE.BufferAttribute(new Ctor(flat), 1),
      partGroups,
    });
  });

  let active = false;
  const setCulled = (culled: boolean) => {
    if (culled === active) return;
    active = culled;
    for (const r of records) {
      r.mesh.geometry.setIndex(culled ? r.partIdx : r.origIdx);
      r.mesh.geometry.clearGroups();
      for (const g of culled ? r.partGroups : r.origGroups) {
        r.mesh.geometry.addGroup(g.start, g.count, g.materialIndex);
      }
      r.mesh.material = culled ? r.culledMat : r.origMat;
    }
  };
  return {
    setCulled,
    dispose() {
      setCulled(false);
      for (const r of records) {
        const base = Array.isArray(r.origMat) ? r.origMat.length : 1;
        for (let i = base; i < r.culledMat.length; i++) r.culledMat[i].dispose();
      }
    },
  };
}

const EcctrlAnimatedBody: React.FC<{
  rig: BuiltBodyRig;
  ecctrlRef: React.RefObject<EcctrlHandle | null>;
  launcherRef: React.RefObject<DirectLauncherHandle | null>;
  perspective: 'first' | 'third';
  arenaWeapon: ArmoryArchetypePropId;
  loadout: Partial<ModularLoadout>;
}> = ({ rig, ecctrlRef, launcherRef, perspective, arenaWeapon, loadout }) => {
  const { camera, gl } = useThree();
  useEffect(() => {
    configureSharedKtx2Renderer(gl);
  }, [gl]);
  const ecctrlProxyRef = useRef<EcctrlHandle | null>(null);
  const { ref: animationRootRef, actions, mixer } = useAnimations(rig.clips);
  const animationState = useEcctrlAnimationStore((state) => state.animationState);
  const prevActionNameRef = useRef('Idle_Loop');
  const [canPlayNext, setCanPlayNext] = useState(true);
  const thirdPersonHolderRef = useRef<THREE.Group | null>(null);
  const thirdPersonPropRef = useRef<BuiltArmoryProp | null>(null);

  const springSolver = useMemo(
    () => createSpringBoneSolver(rig.root, rig.springChains, rig.springColliders),
    [rig]
  );
  const fingerPoser = useMemo(() => createBodyFingerPoser(rig.bones), [rig]);
  const forearmRollBones = useMemo(
    () => ({
      left: (rig.root.getObjectByName('leftForearmRoll') as THREE.Bone | undefined) ?? rig.bones.leftLowerArm,
      right: (rig.root.getObjectByName('rightForearmRoll') as THREE.Bone | undefined) ?? rig.bones.rightLowerArm,
      axis: (rig.rollConstraints[0]?.rollAxis ?? 'X') as 'X' | 'Y' | 'Z',
    }),
    [rig]
  );
  const poseEmbodiedArms = useMemo(
    () => createEmbodiedArmPoser(rig, fingerPoser, forearmRollBones),
    [rig, fingerPoser, forearmRollBones]
  );

  const headCuller = useMemo(() => createMonolithicHeadCuller(rig), [rig]);
  useEffect(() => {
    headCuller.setCulled(perspective === 'first');
  }, [headCuller, perspective]);
  useEffect(() => () => headCuller.dispose(), [headCuller]);

  // Mount matching 3rd-person armory prop for 3P follow mode
  const loadoutKey = JSON.stringify(loadout);
  useEffect(() => {
    const holder = thirdPersonHolderRef.current;
    if (thirdPersonPropRef.current) {
      if (holder && thirdPersonPropRef.current.root.parent === holder) {
        holder.remove(thirdPersonPropRef.current.root);
      }
      thirdPersonPropRef.current.dispose();
      thirdPersonPropRef.current = null;
    }
    if (!holder) return;
    const built = buildProceduralArmoryProp(arenaWeapon, loadout);
    thirdPersonPropRef.current = built;
    holder.add(built.root);
    return () => {
      if (thirdPersonPropRef.current) {
        if (thirdPersonPropRef.current.root.parent === holder) {
          holder.remove(thirdPersonPropRef.current.root);
        }
        thirdPersonPropRef.current.dispose();
        thirdPersonPropRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arenaWeapon, loadoutKey]);

  useEffect(() => {
    const idle = actions.Idle_Loop;
    if (!idle) return;
    idle.reset().play();
    prevActionNameRef.current = 'Idle_Loop';
    return () => {
      mixer.stopAllAction();
      rig.skeleton.pose();
      rig.root.position.set(0, 0, 0);
      rig.root.quaternion.identity();
      rig.root.scale.set(1, 1, 1);
      rig.root.updateMatrixWorld(true);
    };
  }, [actions, mixer, rig]);

  useEffect(() => {
    const nextActionName = STATE_TO_CLIP[animationState];
    const nextAction = actions[nextActionName];
    if (!nextAction) return;

    const previousActionName = prevActionNameRef.current;
    const previousAction = actions[previousActionName];
    if (nextActionName !== previousActionName && canPlayNext) {
      if (nextActionName === STATE_TO_CLIP.JUMP_START || nextActionName === STATE_TO_CLIP.JUMP_LAND) {
        setCanPlayNext(false);
        nextAction.timeScale = 1.6;
        nextAction.reset();
        if (previousAction) nextAction.crossFadeFrom(previousAction, 0.1, true);
        nextAction.setLoop(THREE.LoopOnce, 1).play();
        nextAction.clampWhenFinished = true;
      } else {
        nextAction.timeScale = 1;
        nextAction.reset();
        if (previousAction) nextAction.crossFadeFrom(previousAction, 0.2, true);
        nextAction.setLoop(THREE.LoopRepeat, Infinity).play();
      }
      prevActionNameRef.current = nextActionName;
    }

    if (
      !canPlayNext &&
      previousActionName === STATE_TO_CLIP.JUMP_START &&
      animationState !== 'JUMP_IDLE' &&
      animationState !== 'JUMP_START'
    ) {
      setCanPlayNext(true);
    }
    if (
      !canPlayNext &&
      previousActionName === STATE_TO_CLIP.JUMP_LAND &&
      animationState !== 'IDLE' &&
      animationState !== 'JUMP_LAND'
    ) {
      setCanPlayNext(true);
    }
  }, [animationState, actions, canPlayNext]);

  useEffect(() => {
    const onFinished = (event: THREE.AnimationMixerEventMap['finished']) => {
      const clipName = event.action.getClip().name;
      if (!canPlayNext && (clipName === STATE_TO_CLIP.JUMP_START || clipName === STATE_TO_CLIP.JUMP_LAND)) {
        setCanPlayNext(true);
      }
    };
    mixer.addEventListener('finished', onFinished);
    return () => mixer.removeEventListener('finished', onFinished);
  }, [mixer, canPlayNext]);

  const playerSi = useMemo(
    () => fitBodySiToHeight(rig.anthropometrics.heightM),
    [rig.anthropometrics.heightM]
  );
  const restY = bodyRestCenterY(playerSi);

  useFrame((_, rawDt) => {
    ecctrlProxyRef.current = ecctrlRef.current;
    const dt = Math.min(rawDt, 0.05);
    rig.root.updateMatrixWorld(true);

    const holder = thirdPersonHolderRef.current;
    const prop = thirdPersonPropRef.current;
    const h = rig.anthropometrics.heightM;
    const twoHanded = arenaWeapon !== 'pistol' && arenaWeapon !== 'revolver';
    let primaryAnchor: THREE.Object3D | null = null;
    let supportAnchor: THREE.Object3D | null = null;

    if (holder) holder.visible = perspective === 'third' && Boolean(prop);
    if (perspective === 'third' && holder && prop) {
      camera.getWorldDirection(_camForward);
      const localPitch = Math.max(-0.55, Math.min(0.65, -Math.asin(THREE.MathUtils.clamp(_camForward.y, -0.95, 0.95))));
      holder.position.set(-0.075 * h, 0.76 * h, 0.19 * h);
      holder.rotation.set(localPitch, 0, 0);
      holder.updateMatrixWorld(true);
      primaryAnchor = prop.anchors.IK_Palm_Primary ?? prop.anchors.Socket_Grip_R ?? null;
      supportAnchor =
        prop.anchors.IK_Palm_Forend ??
        prop.anchors.IK_Palm_Secondary ??
        prop.anchors.Socket_Grip_Offhand_L ??
        null;
    } else if (perspective === 'first') {
      const launcherScene = launcherRef.current?.scene;
      primaryAnchor =
        launcherScene?.getObjectByName('IK_Palm_Primary') ??
        launcherScene?.getObjectByName('Socket_Grip_R') ??
        null;
      supportAnchor =
        launcherScene?.getObjectByName('IK_Palm_Forend') ??
        launcherScene?.getObjectByName('IK_Palm_Secondary') ??
        launcherScene?.getObjectByName('Socket_Grip_Offhand_L') ??
        null;
    }

    rig.root.getWorldQuaternion(_charWorldQuat);
    const rootPos = rig.root.getWorldPosition(_camRight);
    _poleR.set(-0.24 * h, 0.64 * h, -0.1 * h).applyQuaternion(_charWorldQuat).add(rootPos);
    _poleL.set(0.22 * h, 0.63 * h, -0.09 * h).applyQuaternion(_charWorldQuat).add(rootPos);
    poseEmbodiedArms(
      primaryAnchor,
      supportAnchor,
      twoHanded,
      _poleR,
      _poleL,
      arenaWeapon === 'pistol' || arenaWeapon === 'revolver'
        ? 'pistol_grip'
        : arenaWeapon === 'shotgun'
          ? 'forend_pump'
          : 'forend_vertical',
      0.35,
      dt,
      perspective === 'third' ? prop?.anchors : undefined
    );

    const s = useBodyStore.getState();
    applyExpressionWeightsToMeshes(rig.expressionTargets, s.expressionWeights);
    const yawRad = THREE.MathUtils.degToRad(s.eyeGazeYawDeg);
    const pitchRad = THREE.MathUtils.degToRad(-s.eyeGazePitchDeg);
    if (rig.bones.leftEye) rig.bones.leftEye.rotation.set(pitchRad, yawRad, 0);
    if (rig.bones.rightEye) rig.bones.rightEye.rotation.set(pitchRad, yawRad, 0);
    springSolver.step(dt, {
      enabled: s.springEnabled,
      stiffnessMul: s.springStiffnessMul,
      dragMul: s.springDragMul,
      gravityMul: s.springGravityMul,
    });
  });

  const bodyOffsetZ = perspective === 'first' ? 0.015 * rig.anthropometrics.heightM : 0;

  return (
    <>
      <EcctrlAnimationStateController ecctrl={ecctrlProxyRef} />
      <group ref={animationRootRef} position={[0, -restY, bodyOffsetZ]}>
        <primitive object={rig.root} dispose={null} />
        <group ref={thirdPersonHolderRef} />
      </group>
    </>
  );
};

const StandingDummyActor: React.FC<{ dummy: BuiltTargetDummy }> = ({ dummy }) => {
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  useEffect(() => {
    const mixer = new THREE.AnimationMixer(dummy.rig.root);
    mixerRef.current = mixer;
    const idle = dummy.rig.clips.find((c) => c.name === 'Idle_Loop') ?? dummy.rig.clips[0];
    if (idle) {
      mixer.clipAction(idle).reset().play();
    }
    return () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(dummy.rig.root);
    };
  }, [dummy]);

  useFrame((_, rawDt) => {
    mixerRef.current?.update(Math.min(rawDt, 0.05));
  });

  return (
    <group position={dummy.spec.position} rotation={[0, dummy.spec.rotationY, 0]}>
      <primitive object={dummy.rig.root} dispose={null} />
    </group>
  );
};

const RagdolledDummyActor: React.FC<{
  bundle: KhrAssetBundle;
  position: [number, number, number];
  rotationY: number;
  hitSegment: RagdollSegmentId;
  impulseVec: [number, number, number];
}> = ({ bundle, position, rotationY, hitSegment, impulseVec }) => {
  const asmRef = useRef<KhrAssemblyHandle | null>(null);
  const appliedRef = useRef(false);

  useFrame(() => {
    if (appliedRef.current || !asmRef.current) return;
    const body =
      asmRef.current.getBody(hitSegment) ??
      asmRef.current.getBody('Ragdoll_Torso') ??
      asmRef.current.getBody('Ragdoll_Pelvis');
    if (!body) return;
    appliedRef.current = true;
    body.applyImpulse({ x: impulseVec[0], y: impulseVec[1], z: impulseVec[2] }, true);
  });

  return (
    <KhrAssembly
      ref={asmRef}
      bundle={bundle}
      position={[position[0], position[1] + 0.06, position[2]]}
      rotation={[0, rotationY, 0]}
    />
  );
};

const BallisticTracerPool: React.FC<{ slotsRef: React.RefObject<TracerSlot[]> }> = ({ slotsRef }) => {
  const meshRefs = useRef<Array<THREE.Mesh | null>>([]);
  const geo = useMemo(() => new THREE.CylinderGeometry(0.009, 0.004, 1, 5, 1, true), []);
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    []
  );
  useEffect(
    () => () => {
      geo.dispose();
      mat.dispose();
    },
    [geo, mat]
  );

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const slots = slotsRef.current;
    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      const slot = slots[i];
      const mesh = meshRefs.current[i];
      if (!slot || !mesh) continue;
      if (!slot.active) {
        mesh.visible = false;
        continue;
      }
      slot.ttl -= dt;
      if (slot.ttl <= 0) {
        slot.active = false;
        mesh.visible = false;
        continue;
      }
      _tracerDir.subVectors(slot.end, slot.start);
      const len = _tracerDir.length();
      if (len < 0.05) {
        slot.active = false;
        mesh.visible = false;
        continue;
      }
      _tracerMid.addVectors(slot.start, slot.end).multiplyScalar(0.5);
      _tracerDir.divideScalar(len);
      mesh.visible = true;
      mesh.position.copy(_tracerMid);
      mesh.quaternion.setFromUnitVectors(_upY, _tracerDir);
      mesh.scale.set(1, len, 1);
    }
  });

  return (
    <group name="ArenaTracerPool">
      {Array.from({ length: TRACER_POOL_SIZE }, (_, idx) => (
        <mesh
          key={idx}
          ref={(el) => {
            meshRefs.current[idx] = el;
          }}
          geometry={geo}
          material={mat}
          visible={false}
          frustumCulled={false}
        />
      ))}
    </group>
  );
};

const ArenaWorld: React.FC<{
  rig: BuiltBodyRig;
  onHitMarker: (headshot: boolean) => void;
}> = ({ rig, onHitMarker }) => {
  const { camera, gl } = useThree();
  const ecctrlRef = useRef<EcctrlHandle | null>(null);
  const camControlsRef = useRef<EcctrlCameraControlsHandle | null>(null);
  const viewModelGroupRef = useRef<THREE.Group | null>(null);
  const launcherRef = useRef<DirectLauncherHandle | null>(null);
  const selfAsmRef = useRef<KhrAssemblyHandle | null>(null);
  const crateBodyRefs = useRef<Array<RapierRigidBody | null>>([]);
  const crateMeshRefs = useRef<Array<THREE.Mesh | null>>([]);
  const autoCycleTimerRef = useRef<number | null>(null);

  const tracerCursorRef = useRef(0);
  const tracerSlotsRef = useRef<TracerSlot[]>(
    Array.from({ length: TRACER_POOL_SIZE }, () => ({
      active: false,
      ttl: 0,
      maxTtl: 0.08,
      start: new THREE.Vector3(),
      end: new THREE.Vector3(),
    }))
  );

  const [selfRagdollBundle, setSelfRagdollBundle] = useState<KhrAssetBundle | null>(null);
  const [selfRagdollPos, setSelfRagdollPos] = useState<[number, number, number]>([0, 1.05, 0]);
  const [dummyRagdollBundles, setDummyRagdollBundles] = useState<Record<string, KhrAssetBundle>>({});

  const ragdollActive = useBodyStore((s) => s.ragdollActive);
  const ragdollImpulseN = useBodyStore((s) => s.ragdollImpulseN);
  const arenaPerspective = useBodyStore((s) => s.arenaPerspective);
  const arenaWeapon = useBodyStore((s) => s.arenaWeapon);
  const arenaOptic = useBodyStore((s) => s.arenaOptic);
  const arenaMuzzle = useBodyStore((s) => s.arenaMuzzle);
  const arenaAds = useBodyStore((s) => s.arenaAds);
  const arenaResetNonce = useBodyStore((s) => s.arenaResetNonce);

  const [dummyStates, setDummyStates] = useState<DummyRuntimeState[]>(() =>
    ARENA_DUMMY_SPECS.map(() => ({
      ragdolled: false,
      hp: 100,
      hitSegment: 'Ragdoll_Torso',
      impulseVec: [0, 8, 28],
    }))
  );

  // Reset standing dummies when `Respawn Targets` is clicked
  useEffect(() => {
    setDummyStates(
      ARENA_DUMMY_SPECS.map(() => ({
        ragdolled: false,
        hp: 100,
        hitSegment: 'Ragdoll_Torso',
        impulseVec: [0, 8, 28],
      }))
    );
  }, [arenaResetNonce]);

  // Build 4 standing GLB basemesh target dummies + invisible limb raycast hitboxes
  const [builtDummies, setBuiltDummies] = useState<BuiltTargetDummy[]>([]);
  useEffect(() => {
    let cancelled = false;
    const hitboxMat = new THREE.MeshBasicMaterial({ visible: false, wireframe: true });
    Promise.all(
      ARENA_DUMMY_SPECS.map(async (spec, dummyIdx) => {
        const dRig = await loadSampleBasemeshRig(DEFAULT_ANTHROPOMETRICS);
        const hitboxes: THREE.Mesh[] = [];
        for (const seg of dRig.ragdollSpecs) {
          const bone = dRig.bones[seg.vrmBone];
          if (!bone) continue;
          let geo: THREE.BufferGeometry;
          if (seg.collider.kind === 'sphere') {
            const rad = (seg.collider.radius ?? 0.11) * 1.28;
            geo = new THREE.SphereGeometry(rad, 8, 6);
          } else if (seg.collider.kind === 'box' && seg.collider.size) {
            geo = new THREE.BoxGeometry(
              seg.collider.size[0] * 1.2,
              seg.collider.size[1] * 1.2,
              seg.collider.size[2] * 1.2
            );
          } else {
            const rad = (seg.collider.radius ?? 0.06) * 1.3;
            const h = (seg.collider.height ?? 0.22) * 1.15;
            geo = new THREE.CapsuleGeometry(rad, h, 4, 6);
          }
          const hb = new THREE.Mesh(geo, hitboxMat);
          hb.name = `Hitbox_${spec.id}_${seg.id}`;
          hb.position.set(seg.collider.offset[0], seg.collider.offset[1], seg.collider.offset[2]);
          hb.userData = {
            dummyIdx,
            segmentId: seg.id,
            damageMultiplier: seg.damageMultiplier,
          };
          bone.add(hb);
          hitboxes.push(hb);
        }
        return {
          spec,
          rig: dRig,
          hitboxes,
          dispose: () => {
            for (const hb of hitboxes) hb.geometry.dispose();
            dRig.dispose();
          },
        };
      })
    ).then((loaded) => {
      if (cancelled) {
        for (const d of loaded) d.dispose();
        hitboxMat.dispose();
        return;
      }
      setBuiltDummies(loaded);
    });

    return () => {
      cancelled = true;
      setBuiltDummies((prev) => {
        for (const d of prev) d.dispose();
        return [];
      });
      hitboxMat.dispose();
    };
  }, []);

  // Pre-bake 13-body `@khr3/core` ragdoll bundles for all 4 target dummies so hits swap on the exact frame!
  useEffect(() => {
    let cancelled = false;
    const loadedMap: Record<string, KhrAssetBundle> = {};
    Promise.all(
      builtDummies.map(async (d) => {
        const { buffer, validation } = await exportBodyRagdollGlb(d.rig);
        if (!validation.valid || cancelled) return;
        const bundle = await loadKhrGlb(buffer.slice(0));
        if (cancelled) {
          disposeKhrBundle(bundle);
          return;
        }
        loadedMap[d.spec.id] = bundle;
      })
    ).then(() => {
      if (!cancelled) setDummyRagdollBundles({ ...loadedMap });
    });
    return () => {
      cancelled = true;
      for (const b of Object.values(loadedMap)) disposeKhrBundle(b);
    };
  }, [builtDummies]);

  const playerSi = useMemo(
    () => fitBodySiToHeight(rig.anthropometrics.heightM),
    [rig.anthropometrics.heightM]
  );

  const weaponLoadout = useMemo<Partial<ModularLoadout>>(
    () => ({
      optic: arenaOptic,
      muzzle: arenaMuzzle,
      underbarrel: arenaWeapon === 'smg' ? 'vertical-grip' : 'none',
    }),
    [arenaOptic, arenaMuzzle, arenaWeapon]
  );

  // Sync HUD ammo readout whenever weapon changes
  useEffect(() => {
    const cap = WEAPON_ARCHETYPES[arenaWeapon].magCapacity;
    useBodyStore.getState().setArenaAmmoText(`${cap} / ${cap}`);
  }, [arenaWeapon]);

  // Arena FPS keyboard hotkeys ([1-7] weapons, [R] reload, [F] rack/pump, [V] 1P/3P, [G] self-ragdoll)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      const st = useBodyStore.getState();
      if (e.code >= 'Digit1' && e.code <= 'Digit7') {
        const idx = Number(e.code.slice(5)) - 1;
        const w = HOTKEY_WEAPONS[idx];
        if (w) st.setArenaWeapon(w);
        return;
      }
      if (e.code === 'KeyV') {
        st.setArenaPerspective(st.arenaPerspective === 'first' ? 'third' : 'first');
        return;
      }
      if (e.code === 'KeyG') {
        st.setRagdollActive(!st.ragdollActive);
        return;
      }
      if (e.code === 'KeyR') {
        const l = launcherRef.current;
        if (l && l.reload()) {
          const cap = l.simState.magCapacity;
          st.setArenaAmmoText(`RELOAD -> ${cap}/${cap}`);
          window.setTimeout(() => {
            const cur = launcherRef.current?.simState;
            if (cur) useBodyStore.getState().setArenaAmmoText(`${cur.magAmmo} / ${cur.magCapacity}`);
          }, 950);
        }
        return;
      }
      if (e.code === 'KeyF') {
        launcherRef.current?.rack();
        const cur = launcherRef.current?.simState;
        if (cur) st.setArenaAmmoText(`${cur.magAmmo} / ${cur.magCapacity}`);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button === 0) {
        launcherRef.current?.setFullAuto(false);
      }
    };
    const onBlur = () => {
      launcherRef.current?.setFullAuto(false);
      useBodyStore.getState().setArenaAds(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('blur', onBlur);
      if (autoCycleTimerRef.current !== null) {
        window.clearTimeout(autoCycleTimerRef.current);
      }
    };
  }, []);

  // Build validated `@khr3/core` player self-ragdoll bundle when `[G]` activates
  useEffect(() => {
    let cancelled = false;
    if (!ragdollActive) {
      setSelfRagdollBundle((prev) => {
        if (prev) disposeKhrBundle(prev);
        return null;
      });
      return;
    }

    const pos = ecctrlRef.current?.currPos;
    if (pos) {
      setSelfRagdollPos([pos.x, Math.max(pos.y + 0.1, 1.0), pos.z]);
    }

    exportBodyRagdollGlb(rig).then(async ({ buffer, validation }) => {
      if (cancelled || !validation.valid) return;
      const loaded = await loadKhrGlb(buffer.slice(0));
      if (cancelled) {
        disposeKhrBundle(loaded);
        return;
      }
      setSelfRagdollBundle(loaded);
    });

    return () => {
      cancelled = true;
    };
  }, [ragdollActive, rig]);

  useEffect(() => {
    if (!selfRagdollBundle) return;
    const timer = window.setTimeout(() => {
      const torso = selfAsmRef.current?.getBody('Ragdoll_Torso') ?? selfAsmRef.current?.getBody('Ragdoll_Pelvis');
      if (torso) {
        torso.applyImpulse({ x: 0, y: ragdollImpulseN * 0.25, z: -ragdollImpulseN }, true);
      }
    }, 50);
    return () => window.clearTimeout(timer);
  }, [selfRagdollBundle, ragdollImpulseN]);

  // Keep camera following self-ragdoll when player drops via [G]
  useFrame(() => {
    if (!ragdollActive) return;
    const cam = camControlsRef.current;
    if (cam) {
      cam.moveTo(selfRagdollPos[0], selfRagdollPos[1] + 0.25, selfRagdollPos[2], true);
    }
  });

  const spawnTracer = useCallback((start: THREE.Vector3, end: THREE.Vector3) => {
    const idx = tracerCursorRef.current % TRACER_POOL_SIZE;
    tracerCursorRef.current += 1;
    const slot = tracerSlotsRef.current[idx];
    if (!slot) return;
    slot.active = true;
    slot.ttl = 0.075;
    slot.maxTtl = 0.075;
    slot.start.copy(start);
    slot.end.copy(end);
  }, []);

  const handlePrimaryFireAction = useCallback(() => {
    const l = launcherRef.current;
    if (!l || ragdollActive) return;
    if (l.simState.needsPump) {
      l.rack();
    }
    if (l.simState.magAmmo <= 0 && !l.simState.chambered) {
      l.reload();
      useBodyStore.getState().setArenaAmmoText(`RELOAD...`);
      window.setTimeout(() => {
        const cur = launcherRef.current?.simState;
        if (cur) useBodyStore.getState().setArenaAmmoText(`${cur.magAmmo} / ${cur.magCapacity}`);
      }, 950);
      return;
    }
    l.fireOnce();
    if (!WEAPON_ARCHETYPES[l.archetypeId].manualCycleRequired && (l.archetypeId === 'smg' || l.archetypeId === 'rotary-gl')) {
      l.setFullAuto(true);
    }
  }, [ragdollActive]);

  const handleWeaponFired = useCallback(
    (shot: ArenaShotInfo) => {
      const st = useBodyStore.getState();
      st.setArenaAmmoText(`${shot.magAmmo} / ${shot.magCapacity}`);

      // Smooth auto-cycle for pump/bolt after shot so consecutive LMB presses feel crisp
      if (shot.archetypeId === 'shotgun' || shot.archetypeId === 'bolt-rifle') {
        if (autoCycleTimerRef.current !== null) window.clearTimeout(autoCycleTimerRef.current);
        autoCycleTimerRef.current = window.setTimeout(() => {
          const l = launcherRef.current;
          if (l && l.simState.needsPump && l.simState.magAmmo > 0) {
            l.rack();
          }
        }, 310);
      }

      // Raycast from camera center crosshairs (true FPS point-of-aim) & trace streak from actual weapon muzzle
      camera.getWorldPosition(_rayOrigin);
      camera.getWorldDirection(_rayDir);
      _raycaster.set(_rayOrigin, _rayDir);
      _raycaster.far = 90;
      (_raycaster as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;

      const candidates: THREE.Object3D[] = [];
      dummyStates.forEach((ds, idx) => {
        if (!ds.ragdolled && builtDummies[idx]) {
          builtDummies[idx].rig.root.updateMatrixWorld(true);
          candidates.push(...builtDummies[idx].hitboxes);
        }
      });
      for (let ci = 0; ci < crateMeshRefs.current.length; ci++) {
        const cm = crateMeshRefs.current[ci];
        if (cm) candidates.push(cm);
      }

      const muzzleStart = new THREE.Vector3(
        shot.muzzleOrigin[0],
        shot.muzzleOrigin[1],
        shot.muzzleOrigin[2]
      );
      const hits = _raycaster.intersectObjects(candidates, false);
      if (hits.length === 0) {
        const missEnd = _rayOrigin.clone().addScaledVector(_rayDir, 42);
        spawnTracer(muzzleStart, missEnd);
        return;
      }

      const hit = hits[0];
      spawnTracer(muzzleStart, hit.point);
      const ud = hit.object.userData as {
        dummyIdx?: number;
        segmentId?: RagdollSegmentId;
        damageMultiplier?: number;
        crateIdx?: number;
      };

      const baseImpulse =
        shot.archetypeId === 'rpg'
          ? st.ragdollImpulseN * 2.4
          : shot.archetypeId === 'rotary-gl' || shot.archetypeId === 'shotgun'
            ? st.ragdollImpulseN * 1.55
            : shot.archetypeId === 'bolt-rifle' || shot.archetypeId === 'revolver'
              ? st.ragdollImpulseN * 1.25
              : st.ragdollImpulseN * 0.85;

      const baseDamage =
        shot.archetypeId === 'rpg' || shot.archetypeId === 'rotary-gl' || shot.archetypeId === 'shotgun'
          ? 120
          : shot.archetypeId === 'bolt-rifle' || shot.archetypeId === 'revolver'
            ? 85
            : 42;

      if (ud.crateIdx !== undefined) {
        const rb = crateBodyRefs.current[ud.crateIdx];
        if (rb) {
          rb.applyImpulse(
            {
              x: _rayDir.x * baseImpulse * 0.45,
              y: Math.max(1.8, _rayDir.y * baseImpulse * 0.45 + 2.2),
              z: _rayDir.z * baseImpulse * 0.45,
            },
            true
          );
        }
        audioSynth.playMaterialImpact('wood', hit.distance, false);
        onHitMarker(false);
        st.setLastHitReport(`Crate Impact · ${(baseImpulse * 0.45).toFixed(0)} N·s impulse`);
        return;
      }

      if (ud.dummyIdx !== undefined && ud.segmentId) {
        const dummyIdx = ud.dummyIdx;
        const mult = ud.damageMultiplier ?? 1.0;
        const headshot = mult >= 2.5;
        const dmg = Math.round(baseDamage * mult);
        const spec = ARENA_DUMMY_SPECS[dummyIdx];
        audioSynth.playMaterialImpact(headshot ? 'steel' : 'concrete', hit.distance, headshot);
        onHitMarker(headshot);

        const ix = _rayDir.x * baseImpulse;
        const iy = Math.max(4.5, _rayDir.y * baseImpulse + baseImpulse * 0.28);
        const iz = _rayDir.z * baseImpulse;

        setDummyStates((prev) =>
          prev.map((entry, i) => {
            if (i !== dummyIdx || entry.ragdolled) return entry;
            const nextHp = entry.hp - dmg;
            if (nextHp <= 0) {
              return {
                ragdolled: true,
                hp: 0,
                hitSegment: ud.segmentId!,
                impulseVec: [ix, iy, iz],
              };
            }
            return { ...entry, hp: nextHp };
          })
        );

        st.addArenaScore(headshot ? 250 : 100);
        st.setLastHitReport(
          `${headshot ? 'HEADSHOT (3.0x)!' : ud.segmentId.replace('Ragdoll_', '')} on ${spec.name} (-${dmg} HP) -> ${baseImpulse.toFixed(0)} N·s`
        );
      }
    },
    [builtDummies, camera, dummyStates, onHitMarker, spawnTracer]
  );

  const eyeOffsetY = useMemo(() => bodyEyeOffsetY(playerSi), [playerSi]);

  // Direct procedural @khr3/launchers/three viewmodel rig + 240Hz mechanism sim (zero @khr3/body wrapper)
  const mergedLoadout = useMemo<ModularLoadout>(
    () => ({ ...DEFAULT_LOADOUT, ...weaponLoadout }),
    [weaponLoadout]
  );
  const builtLauncher = useMemo<BuiltStandaloneArmoryRig>(
    () => buildArmoryWeaponRig(arenaWeapon, { loadout: mergedLoadout }),
    [arenaWeapon, mergedLoadout]
  );
  useEffect(() => () => builtLauncher.dispose(), [builtLauncher]);

  const simStateRef = useRef<FixedArmorySimState>(createInitialSimState(arenaWeapon, mergedLoadout));
  const simEventsRef = useRef(createEmptySimEvents());
  const fullAutoRef = useRef(false);
  const flashTimerRef = useRef(0);
  const flashMeshRef = useRef<THREE.Mesh | null>(null);
  const muzzleWorldScratch = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    simStateRef.current = createInitialSimState(arenaWeapon, mergedLoadout);
    fullAutoRef.current = false;
  }, [arenaWeapon, mergedLoadout]);

  const fireOnceNow = useCallback(() => {
    const muz = builtLauncher.rig.root.getObjectByName('Socket_Muzzle') ?? builtLauncher.root;
    muz.getWorldPosition(muzzleWorldScratch);
    const fired = triggerSimFire(
      simStateRef.current,
      DEFAULT_TUNING,
      {
        muzzlePos: [muzzleWorldScratch.x, muzzleWorldScratch.y, muzzleWorldScratch.z],
        muzzleDir: [0, 0, -1],
      },
      simEventsRef.current,
      mergedLoadout
    );
    if (fired) {
      audioSynth.playFire(arenaWeapon);
      flashTimerRef.current = 0.045;
      handleWeaponFired({
        archetypeId: arenaWeapon,
        magAmmo: simStateRef.current.magAmmo,
        magCapacity: simStateRef.current.magCapacity,
        muzzleOrigin: [muzzleWorldScratch.x, muzzleWorldScratch.y, muzzleWorldScratch.z],
      });
      return true;
    }
    return false;
  }, [arenaWeapon, builtLauncher, handleWeaponFired, mergedLoadout, muzzleWorldScratch]);

  useEffect(() => {
    launcherRef.current = {
      get archetypeId() {
        return arenaWeapon;
      },
      get simState() {
        return simStateRef.current;
      },
      get scene() {
        return builtLauncher.root;
      },
      fireOnce: fireOnceNow,
      setFullAuto(active: boolean) {
        fullAutoRef.current = active;
      },
      rack() {
        triggerSimRack(simStateRef.current, simEventsRef.current);
        audioSynth.playMechanicalRack(arenaWeapon === 'shotgun');
      },
      reload() {
        const ok = triggerSimReload(simStateRef.current);
        if (ok) audioSynth.playMagAction(true);
        return ok;
      },
    };
  }, [arenaWeapon, builtLauncher, fireOnceNow]);

  // Stock WASD + Shift + Space keyboard input -> <Ecctrl>.setMovement + safe pointer-lock mouse triggers
  const keysRef = useRef({ w: false, s: false, a: false, d: false, shift: false, space: false, dirty: false });
  useEffect(() => {
    if (ragdollActive) return;
    const dom = gl.domElement;
    const onKey = (down: boolean) => (e: KeyboardEvent) => {
      const k = keysRef.current;
      if (e.code === 'KeyW' || e.code === 'ArrowUp') { if (k.w !== down) { k.w = down; k.dirty = true; } }
      else if (e.code === 'KeyS' || e.code === 'ArrowDown') { if (k.s !== down) { k.s = down; k.dirty = true; } }
      else if (e.code === 'KeyA' || e.code === 'ArrowLeft') { if (k.a !== down) { k.a = down; k.dirty = true; } }
      else if (e.code === 'KeyD' || e.code === 'ArrowRight') { if (k.d !== down) { k.d = down; k.dirty = true; } }
      else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { if (k.shift !== down) { k.shift = down; k.dirty = true; } }
      else if (e.code === 'Space') { if (k.space !== down) { k.space = down; k.dirty = true; } }
    };
    const onDown = (e: PointerEvent) => {
      if (e.button === 0) {
        if (!document.pointerLockElement && typeof dom.requestPointerLock === 'function') {
          try {
            const p = dom.requestPointerLock() as unknown as Promise<void> | undefined;
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
        }
        handlePrimaryFireAction();
      } else if (e.button === 2) {
        useBodyStore.getState().setArenaAds(true);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (e.button === 2) useBodyStore.getState().setArenaAds(false);
    };
    const kd = onKey(true);
    const ku = onKey(false);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
    };
  }, [gl, handlePrimaryFireAction, ragdollActive]);

  useEffect(() => {
    ecctrlRef.current?.setLockForward(arenaPerspective === 'first');
    const cam = camControlsRef.current;
    if (cam) {
      cam.dollyTo?.(
        arenaPerspective === 'first' ? playerSi.firstPersonDistance : playerSi.thirdPersonDistance,
        false
      );
      cam.update?.(0);
    }
  }, [arenaPerspective, playerSi]);

  useFrame((_, rawDt) => {
    if (ragdollActive) return;
    const dt = Math.min(rawDt, 0.05);
    const ctrl = ecctrlRef.current;
    const k = keysRef.current;
    if (ctrl && k.dirty) {
      k.dirty = false;
      ctrl.setMovement({
        forward: k.w,
        backward: k.s,
        leftward: k.a,
        rightward: k.d,
        run: k.shift,
        jump: k.space,
      });
    }
    if (ctrl && camControlsRef.current) {
      camControlsRef.current.moveTo(
        ctrl.currPos.x,
        ctrl.currPos.y + eyeOffsetY,
        ctrl.currPos.z,
        arenaPerspective === 'third'
      );
    }
    if (viewModelGroupRef.current) {
      viewModelGroupRef.current.position.copy(camera.position);
      viewModelGroupRef.current.quaternion.copy(camera.quaternion);
    }
    if (fullAutoRef.current) {
      fireOnceNow();
    }
    advanceFixedSimulation(
      simStateRef.current,
      dt,
      DEFAULT_TUNING,
      mergedLoadout,
      { muzzlePos: [0, 0, 0], muzzleDir: [0, 0, -1] },
      simEventsRef.current
    );
    if (flashMeshRef.current) {
      flashTimerRef.current = Math.max(0, flashTimerRef.current - dt);
      flashMeshRef.current.visible = flashTimerRef.current > 0;
    }
  });

  return (
    <>
      <color attach="background" args={['#1b1f26']} />
      <SceneLighting contactScale={40} />

      <BallisticTracerPool slotsRef={tracerSlotsRef} />

      <PhysicsWorld gravity={[0, -9.81, 0]}>
        <Bvh firstHitOnly>
          <SceneAssets physical />
        </Bvh>
        {/* Arena Floor + Tactical Cover Walls + Elevated Stairs Platform + Backstop */}
        <RigidBody type="fixed" colliders={false}>
          <CuboidCollider args={[28, 0.25, 28]} position={[0, -0.25, 0]} />
          <mesh position={[0, -0.25, 0]} receiveShadow>
            <boxGeometry args={[56, 0.5, 56]} />
            <meshStandardMaterial color="#182030" roughness={0.92} />
          </mesh>

          {/* Elevated center stair steps + sniper deck */}
          {[0, 1, 2, 3].map((i) => (
            <React.Fragment key={i}>
              <CuboidCollider args={[1.6, 0.12, 0.45]} position={[0, 0.12 + i * 0.24, 4.2 + i * 0.9]} />
              <mesh position={[0, 0.12 + i * 0.24, 4.2 + i * 0.9]} receiveShadow castShadow>
                <boxGeometry args={[3.2, 0.24, 0.9]} />
                <meshStandardMaterial color="#273449" roughness={0.8} />
              </mesh>
            </React.Fragment>
          ))}
          <CuboidCollider args={[2.2, 0.48, 1.4]} position={[0, 0.48, 8.6]} />
          <mesh position={[0, 0.48, 8.6]} receiveShadow castShadow>
            <boxGeometry args={[4.4, 0.96, 2.8]} />
            <meshStandardMaterial color="#243044" roughness={0.82} />
          </mesh>

          {/* Left & Right Waist-High Tactical Barriers */}
          <CuboidCollider args={[1.1, 0.55, 0.18]} position={[-3.2, 0.55, 5.2]} />
          <mesh position={[-3.2, 0.55, 5.2]} receiveShadow castShadow>
            <boxGeometry args={[2.2, 1.1, 0.36]} />
            <meshStandardMaterial color="#334155" roughness={0.75} />
          </mesh>
          <CuboidCollider args={[1.1, 0.55, 0.18]} position={[3.2, 0.55, 6.2]} />
          <mesh position={[3.2, 0.55, 6.2]} receiveShadow castShadow>
            <boxGeometry args={[2.2, 1.1, 0.36]} />
            <meshStandardMaterial color="#334155" roughness={0.75} />
          </mesh>

          {/* Range Backstop Berm */}
          <CuboidCollider args={[14, 1.8, 0.4]} position={[0, 1.8, 20.5]} />
          <mesh position={[0, 1.8, 20.5]} receiveShadow castShadow>
            <boxGeometry args={[28, 3.6, 0.8]} />
            <meshStandardMaterial color="#1e293b" roughness={0.9} />
          </mesh>
        </RigidBody>

        {/* Dynamic Shootable & Kickable Rapier Crates */}
        <Bvh firstHitOnly>
          {[
            [-1.8, 0.35, 3.0],
            [1.8, 0.35, 3.0],
            [-2.6, 0.35, 11.0],
            [2.8, 0.35, 12.2],
          ].map(([cx, cy, cz], idx) => (
            <RigidBody
              key={idx}
              ref={(rb) => {
                crateBodyRefs.current[idx] = rb;
              }}
              position={[cx, cy, cz]}
              mass={7.5}
            >
              <mesh
                ref={(m) => {
                  crateMeshRefs.current[idx] = m;
                }}
                userData={{ crateIdx: idx }}
                castShadow
                receiveShadow
              >
                <boxGeometry args={[0.62, 0.62, 0.62]} />
                <meshStandardMaterial color="#d97706" roughness={0.68} />
              </mesh>
            </RigidBody>
          ))}

          {/* 4 Shootable u32 Kolmogorov Target Characters -> Instant 13-Body KhrAssembly Ragdolls! */}
          {builtDummies.map((dummy, idx) => {
            const st = dummyStates[idx];
            const bundle = dummyRagdollBundles[dummy.spec.id];
            if (st?.ragdolled && bundle) {
              return (
                <RagdolledDummyActor
                  key={`${dummy.spec.id}-rag-${arenaResetNonce}`}
                  bundle={bundle}
                  position={dummy.spec.position}
                  rotationY={dummy.spec.rotationY}
                  hitSegment={st.hitSegment}
                  impulseVec={st.impulseVec}
                />
              );
            }
            return <StandingDummyActor key={`${dummy.spec.id}-stand-${arenaResetNonce}`} dummy={dummy} />;
          })}
        </Bvh>

        {/* Embodied 1P / 3P Shooter Player on direct stock @pinkaphant/ecctrl shapeCast + persistent EcctrlCameraControls */}
        <Ecctrl
          ref={ecctrlRef}
          enable={!ragdollActive}
          groundDetection="shapeCast"
          position={[0, bodyRestCenterY(playerSi) + 0.08, -1.6]}
          capsuleHalfHeight={playerSi.capsuleHalfHeight}
          capsuleRadius={playerSi.capsuleRadius}
          floatHeight={playerSi.floatHeight}
          lockForward={arenaPerspective === 'first'}
          maxWalkVel={2.8 + countRunningBlades(rig.anthropometrics.prosthetics) * 0.45}
          maxRunVel={7.6 + countRunningBlades(rig.anthropometrics.prosthetics) * 1.6}
          jumpVel={5.1 + countRunningBlades(rig.anthropometrics.prosthetics) * 0.9}
          userData={{ ecctrl: { excludeVehicleRay: true } }}
        >
          {!ragdollActive && (
            <EcctrlAnimatedBody
              rig={rig}
              ecctrlRef={ecctrlRef}
              launcherRef={launcherRef}
              perspective={arenaPerspective}
              arenaWeapon={arenaWeapon}
              loadout={weaponLoadout}
            />
          )}
        </Ecctrl>
        <EcctrlCameraControls
          ref={camControlsRef}
          makeDefault
          minDistance={0.01}
          maxDistance={Math.max(8, playerSi.thirdPersonDistance * 3)}
          minPolarAngle={0.08}
          maxPolarAngle={Math.PI - 0.08}
          smoothTime={arenaPerspective === 'first' ? 0.02 : 0.08}
          draggingSmoothTime={0.02}
          mouseButtons={SHOOTER_MOUSE_BUTTONS}
        />
        <group
          ref={viewModelGroupRef}
          name="Arena_ViewModel"
          visible={arenaPerspective === 'first' && !ragdollActive}
        >
          <group
            position={arenaAds ? [0, -0.145, -0.34] : [0.16, -0.19, -0.42]}
            rotation={[0, Math.PI, 0]}
          >
            <primitive object={builtLauncher.root} dispose={null} />
            <mesh ref={flashMeshRef} position={[0, 0.05, 0.42]} visible={false}>
              <octahedronGeometry args={[0.035, 0]} />
              <meshBasicMaterial color="#fde047" />
            </mesh>
          </group>
        </group>

        {/* Live @khr3/core <KhrAssembly> 13-Body Self-Ragdoll ([G]) */}
        {ragdollActive && selfRagdollBundle && (
          <KhrAssembly ref={selfAsmRef} bundle={selfRagdollBundle} position={selfRagdollPos} />
        )}
      </PhysicsWorld>

      <Grid
        args={[36, 36]}
        cellSize={0.5}
        cellColor="#263145"
        sectionSize={2}
        sectionColor="#3b4d6b"
        position={[0, 0.004, 0]}
      />
    </>
  );
};

export const ArenaGymnasiumScene: React.FC<{ rig: BuiltBodyRig }> = ({ rig }) => {
  const arenaPerspective = useBodyStore((s) => s.arenaPerspective);
  const arenaWeapon = useBodyStore((s) => s.arenaWeapon);
  const arenaAds = useBodyStore((s) => s.arenaAds);
  const arenaAmmoText = useBodyStore((s) => s.arenaAmmoText);
  const arenaScore = useBodyStore((s) => s.arenaScore);
  const ragdollActive = useBodyStore((s) => s.ragdollActive);
  const [hitFlash, setHitFlash] = useState<'none' | 'hit' | 'head'>('none');
  const hitTimerRef = useRef<number | null>(null);

  const handleHitMarker = useCallback((headshot: boolean) => {
    setHitFlash(headshot ? 'head' : 'hit');
    if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
    hitTimerRef.current = window.setTimeout(() => setHitFlash('none'), 160);
  }, []);

  useEffect(
    () => () => {
      if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
    },
    []
  );

  const weaponSpec = WEAPON_ARCHETYPES[arenaWeapon];
  const gapPx = arenaAds ? 3 : 8;

  return (
    <div
      className="w-full h-full relative select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [0, 1.65, -4.8], fov: 68, near: 0.03, far: 140 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <ArenaWorld rig={rig} onHitMarker={handleHitMarker} />
      </Canvas>

      {/* Embodied FPS Tactical HUD & Dynamic Crosshair */}
      {!ragdollActive && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {/* Dynamic Reticle */}
          <div className="relative w-8 h-8 flex items-center justify-center">
            <span
              className="absolute w-1 h-1 rounded-full bg-amber-300/95 shadow"
              style={{ opacity: arenaAds ? 0.95 : 0.75 }}
            />
            {!arenaAds && (
              <>
                <span
                  className="absolute w-0.5 h-2 bg-sky-300/85"
                  style={{ transform: `translateY(-${gapPx}px)` }}
                />
                <span
                  className="absolute w-0.5 h-2 bg-sky-300/85"
                  style={{ transform: `translateY(${gapPx}px)` }}
                />
                <span
                  className="absolute h-0.5 w-2 bg-sky-300/85"
                  style={{ transform: `translateX(-${gapPx}px)` }}
                />
                <span
                  className="absolute h-0.5 w-2 bg-sky-300/85"
                  style={{ transform: `translateX(${gapPx}px)` }}
                />
              </>
            )}
            {hitFlash !== 'none' && (
              <div
                className={`absolute w-5 h-5 border-2 rotate-45 ${
                  hitFlash === 'head' ? 'border-amber-400' : 'border-rose-400'
                }`}
              />
            )}
          </div>
        </div>
      )}

      {/* Top-Left Embodied View Badge */}
      <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 px-2.5 py-1 rounded bg-[var(--surface-dock)]/90 border border-[var(--border-hairline)] font-mono text-[11px] tabular-nums">
        <span className="text-[var(--accent-signal)] font-semibold uppercase">
          {arenaPerspective === 'first' ? '1P EMBODIED' : '3P FOLLOW'}
        </span>
        <span className="text-[var(--ink-muted)]">·</span>
        <span className="text-[var(--ink-primary)]">Click Viewport to Lock Mouse · ESC Unlock</span>
      </div>

      {/* Bottom-Right Armory Telemetry Card */}
      <div className="pointer-events-none absolute bottom-3 right-3 px-3 py-1.5 rounded bg-[var(--surface-dock)]/90 border border-[var(--border-hairline)] font-mono text-right tabular-nums">
        <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
          {weaponSpec.name} · {weaponSpec.caliberLabel}
        </div>
        <div className="text-sm font-semibold text-[var(--accent-valid)]">
          {arenaAmmoText} <span className="text-[11px] text-[var(--ink-muted)]">· {arenaScore} PTS</span>
        </div>
      </div>
    </div>
  );
};
