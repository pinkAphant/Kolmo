import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Bvh, KeyboardControls, useKeyboardControls, type KeyboardControlsEntry } from '@react-three/drei';
import { CuboidCollider, RigidBody } from '@react-three/rapier';
import { Ecctrl, type EcctrlHandle, type EcctrlUserDataType } from '@pinkaphant/ecctrl';
import { EcctrlAnimationStateController } from '@pinkaphant/ecctrl/animation';
import { EcctrlCameraControls, type EcctrlCameraControlsHandle } from '@pinkaphant/ecctrl/camera';
import { useButtonStore, useJoystickStore } from '@pinkaphant/ecctrl/input';
import { poseToFloat } from '@khr3/c12';
import {
  closedTargetForLimits,
  disposeKhrBundle,
  isJointOpen,
  openTargetForLimits,
  type JointRuntime,
  type KhrAssetBundle,
} from 'station-khr3';
import { KhrAssembly, PhysicsWorld, type KhrAssemblyHandle } from 'station-khr3/react';
import { ensureSceneCadAttributes } from '../engine/cad/cadOps';
import { attachRgb555CadShader, getSharedRgb555Textures } from '../engine/cad/rgb555Materials';
import { FOUNDATION_PLINTH_DEPTH_M } from '../engine/c12Geometries';
import { exportC12HouseGlb, exportImportedHouseGlb } from '../engine/houseExporter';
import { useHouseStore, useShallow } from '../engine/houseStore';
import { IS_SOFTWARE_GL } from '../engine/softwareGl';
import { AstronautPilot } from './AstronautPilot';
import { StudioEnv } from './StudioEnv';

type WalkKey = 'forward' | 'backward' | 'leftward' | 'rightward' | 'jump' | 'run';

const WALK_KEYS: KeyboardControlsEntry<WalkKey>[] = [
  { name: 'forward', keys: ['KeyW', 'ArrowUp'] },
  { name: 'backward', keys: ['KeyS', 'ArrowDown'] },
  { name: 'leftward', keys: ['KeyA', 'ArrowLeft'] },
  { name: 'rightward', keys: ['KeyD', 'ArrowRight'] },
  { name: 'jump', keys: ['Space'] },
  { name: 'run', keys: ['ShiftLeft', 'ShiftRight'] },
];

const _camTarget = new THREE.Vector3();

function toggleDrivenJoint(rt: JointRuntime): boolean {
  if (rt.detached || !rt.limits || !rt.drive || (rt.drive.stiffness ?? 0) <= 0) return false;
  rt.applyTarget(isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits));
  return true;
}

function SoftwareGlWalkPacer() {
  const advance = useThree((s) => s.advance);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;

    const step = () => {
      if (cancelled) return;
      advance(performance.now());
      if (!cancelled) {
        timerId = window.setTimeout(step, 95);
      }
    };

    timerId = window.setTimeout(step, 16);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [advance]);

  return null;
}

function enhanceLoadedBundleMaterials(root: THREE.Object3D, applyGrain: boolean): void {
  ensureSceneCadAttributes(root);
  const { albedoMap, roughnessMap } = getSharedRgb555Textures();
  const seen = new Set<THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (applyGrain && mat.vertexColors && !mat.map) {
          mat.map = albedoMap;
          mat.roughnessMap = roughnessMap;
        }
        attachRgb555CadShader(mat, { inkStrength: 0.28 });
      }
    }
  });
}

function WalkActorRig({
  spawnPos,
  pilotKind,
}: {
  spawnPos: [number, number, number];
  pilotKind: 'male' | 'female';
}) {
  const [, getKeys] = useKeyboardControls<WalkKey>();
  const ecctrlRef = useRef<EcctrlHandle>(null);
  const camCtrlRef = useRef<EcctrlCameraControlsHandle>(null);
  const stickRef = useRef({ x: 0, y: 0 });

  useFrame(() => {
    const keys = getKeys();
    const rawStick = useJoystickStore.getState().joysticks.default;
    const r = rawStick ? Math.hypot(rawStick.x, rawStick.y) : 0;
    if (rawStick && r > 0.08) {
      stickRef.current.x = rawStick.x;
      stickRef.current.y = rawStick.y;
    } else {
      stickRef.current.x = 0;
      stickRef.current.y = 0;
    }
    const btns = useButtonStore.getState().buttons;

    const c = ecctrlRef.current;
    if (c?.body) {
      c.setMovement({
        forward: keys.forward,
        backward: keys.backward,
        leftward: keys.leftward,
        rightward: keys.rightward,
        joystick: stickRef.current,
        run: keys.run || Boolean(btns.run),
        jump: keys.jump || Boolean(btns.jump),
      });
      if (c.currPos.lengthSq() > 0) {
        _camTarget.copy(c.currPos).y += 0.55;
        camCtrlRef.current?.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
      }
    }
  });

  return (
    <>
      <EcctrlCameraControls ref={camCtrlRef} minDistance={2.0} maxDistance={18} />
      <Ecctrl ref={ecctrlRef} position={spawnPos} maxWalkVel={3.5} maxRunVel={7.0} jumpVel={5.5}>
        <EcctrlAnimationStateController ecctrl={ecctrlRef} />
        <AstronautPilot kind={pilotKind} />
      </Ecctrl>
    </>
  );
}

export function WalkthroughScene({ actuateNonce }: { actuateNonce: number }) {
  const {
    walkSource,
    recipeName,
    pieces,
    props,
    pieceSkins,
    skinTheme,
    interiorStyle,
    importedScene,
    importedSizeM,
    nodeTags,
    physicsDebug,
    pilotKind,
    doorsOpen,
  } = useHouseStore(
    useShallow((s) => ({
      walkSource: s.walkSource,
      recipeName: s.recipeName,
      pieces: s.pieces,
      props: s.props,
      pieceSkins: s.pieceSkins,
      skinTheme: s.skinTheme,
      interiorStyle: s.interiorStyle,
      importedScene: s.importedScene,
      importedSizeM: s.importedSizeM,
      nodeTags: s.nodeTags,
      physicsDebug: s.physicsDebug,
      pilotKind: s.pilotKind,
      doorsOpen: s.doorsOpen,
    })),
  );

  const assemblyRef = useRef<KhrAssemblyHandle>(null);
  const bundleRef = useRef<KhrAssetBundle | null>(null);
  const [bundle, setBundle] = useState<KhrAssetBundle | null>(null);

  useEffect(() => {
    let cancelled = false;

    const compile = async () => {
      try {
        const isImported = walkSource === 'imported' && importedScene;
        const res = isImported
          ? await exportImportedHouseGlb(importedScene, nodeTags)
          : await exportC12HouseGlb(recipeName, pieces, pieceSkins, { skinTheme, interiorStyle, props });
        if (cancelled) {
          disposeKhrBundle(res.bundle);
          return;
        }
        enhanceLoadedBundleMaterials(res.bundle.scene, !isImported);
        const prev = bundleRef.current;
        bundleRef.current = res.bundle;
        setBundle(res.bundle);
        if (prev && prev !== res.bundle) {
          window.setTimeout(() => disposeKhrBundle(prev), 0);
        }
        useHouseStore.getState().setLastExport(res.summary);
      } catch (err) {
        if (cancelled) return;
        const stale = bundleRef.current;
        bundleRef.current = null;
        setBundle(null);
        if (stale) window.setTimeout(() => disposeKhrBundle(stale), 0);
        useHouseStore
          .getState()
          .setStatusMessage(`Walk rig error: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    void compile();
    return () => {
      cancelled = true;
    };
  }, [walkSource, recipeName, pieces, props, pieceSkins, skinTheme, interiorStyle, importedScene, nodeTags]);

  useEffect(() => {
    return () => {
      const cur = bundleRef.current;
      bundleRef.current = null;
      if (cur) {
        window.setTimeout(() => disposeKhrBundle(cur), 0);
      }
    };
  }, []);

  useEffect(() => {
    const syncTargets = () => {
      const asm = assemblyRef.current;
      if (!asm) return;
      for (const name of asm.jointNames) {
        const rb = asm.getBody(name);
        if (rb) {
          rb.userData = {
            ...((rb.userData as Record<string, unknown> | undefined) ?? {}),
            ecctrl: { excludeCharacterRay: true },
          } satisfies EcctrlUserDataType;
        }
        const rt = asm.getJointRuntime(name);
        if (rt && rt.drive && (rt.drive.stiffness ?? 0) > 0 && rt.limits) {
          asm.setJointTarget(name, doorsOpen ? openTargetForLimits(rt.limits) : closedTargetForLimits(rt.limits));
        }
      }
    };
    syncTargets();
    const timer = window.setTimeout(syncTargets, 90);
    return () => window.clearTimeout(timer);
  }, [doorsOpen, bundle]);

  useEffect(() => {
    if (actuateNonce === 0) return;
    const asm = assemblyRef.current;
    if (!asm) return;
    for (const name of asm.jointNames) {
      const rt = asm.getJointRuntime(name);
      if (rt) toggleDrivenJoint(rt);
    }
  }, [actuateNonce]);

  const spawnPos = useMemo<[number, number, number]>(() => {
    if (walkSource === 'imported') {
      const clearZ = Math.max(4.5, importedSizeM[2] * 0.5 + 2.8);
      return [0, 1.4, clearZ];
    }
    const door = pieces.find((p) => p.kind === 'Doorway' && (p.opening?.sillM ?? 0) <= 0.25);
    if (door) {
      const { position, yaw } = poseToFloat(door.pose);
      return [position[0] + Math.sin(yaw) * 3.4, position[1] + 1.4, position[2] + Math.cos(yaw) * 3.4];
    }
    let maxZ = 0;
    for (const p of pieces) {
      const { position } = poseToFloat(p.pose);
      if (position[2] + 2.0 > maxZ) maxZ = position[2] + 2.0;
    }
    return [0, 1.4, Math.max(5.2, maxZ + 2.4)];
  }, [walkSource, pieces, importedSizeM]);

  const groundTopY = walkSource === 'imported' ? 0 : -FOUNDATION_PLINTH_DEPTH_M;

  return (
    <div className="relative flex-1 w-full h-full">
      <KeyboardControls map={WALK_KEYS}>
        <Canvas
          frameloop={IS_SOFTWARE_GL ? 'never' : 'always'}
          shadows={!IS_SOFTWARE_GL}
          dpr={IS_SOFTWARE_GL ? 1 : [1, 1.6]}
          style={{ touchAction: 'none' }}
          camera={{
            fov: 56,
            near: 0.18,
            far: 420,
            position: [spawnPos[0], spawnPos[1] + 2.2, spawnPos[2] + 5.8],
          }}
          gl={{
            antialias: !IS_SOFTWARE_GL,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.04,
          }}
        >
          {IS_SOFTWARE_GL && <SoftwareGlWalkPacer />}
          <color attach="background" args={['#0b0d11']} />
          <fog attach="fog" args={['#0b0d11', 42, 185]} />
          <StudioEnv intensity={0.74} />
          <hemisphereLight args={['#a5c8ff', '#2a241c', 0.52]} />
          <directionalLight
            position={[18, 28, 16]}
            color="#fff4e4"
            intensity={1.42}
            castShadow={!IS_SOFTWARE_GL}
            shadow-mapSize={[2048, 2048]}
            shadow-bias={-0.0005}
            shadow-normalBias={0.025}
            shadow-camera-near={1}
            shadow-camera-far={96}
            shadow-camera-left={-32}
            shadow-camera-right={32}
            shadow-camera-top={32}
            shadow-camera-bottom={-32}
          />
          <directionalLight position={[-16, 14, -18]} color="#b8d4ff" intensity={0.32} />

          <PhysicsWorld gravity={[0, -9.81, 0]} debug={physicsDebug}>
            <Bvh firstHitOnly>
              <RigidBody type="fixed" colliders={false} friction={0.85}>
                <CuboidCollider args={[120, 0.1, 120]} position={[0, groundTopY - 0.1, 0]} />
                <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, groundTopY - 0.004, 0]} receiveShadow>
                  <planeGeometry args={[260, 260]} />
                  <meshStandardMaterial color="#121418" roughness={0.96} />
                </mesh>
                <gridHelper args={[96, 32, '#28303d', '#181c24']} position={[0, groundTopY - 0.001, 0]} />
              </RigidBody>

              {bundle && (
                <KhrAssembly
                  ref={assemblyRef}
                  bundle={bundle}
                  fixedRoot
                  onClick={(e: ThreeEvent<MouseEvent>) => {
                    if (e.delta <= 5) {
                      const hitJoint = assemblyRef.current?.resolveHitJoint(e.object) ?? null;
                      if (hitJoint && toggleDrivenJoint(hitJoint)) {
                        e.stopPropagation();
                      }
                    }
                  }}
                />
              )}

              <Suspense fallback={null}>
                <WalkActorRig spawnPos={spawnPos} pilotKind={pilotKind} />
              </Suspense>
            </Bvh>
          </PhysicsWorld>
        </Canvas>
      </KeyboardControls>
    </div>
  );
}
