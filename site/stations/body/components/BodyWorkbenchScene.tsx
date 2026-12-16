import { configureSharedKtx2Renderer } from '@khr3/core';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bvh, Grid, OrbitControls } from '@react-three/drei';
import { damp3, dampQ } from 'maath/easing';
import {
  disposeKhrBundle,
  loadKhrGlb,
  type KhrAssetBundle,
} from 'station-khr3';
import { LiveRagdollStage } from './LiveRagdollStage';
import { BODY_SI, BODY_SOCKET_IDS, BuiltBodyRig } from '../types/bodySchema';
import { bodyStandingHeight } from '../engine/anthropometrics';
import { useBodyStore } from '../store/useBodyStore';
import {
  applyKolmoMorphToLiveScene,
  type KolmoHomologousTemplate,
} from '../engine/people/kolmoBodyCompiler';
import { loadKolmoHomologousTemplate } from '../engine/sampleAssets';
import {
  applyCustomRigMorph,
  captureCustomRigMorphCache,
  type CustomRigMorphCache,
} from './KolmogorovPeoplePanel';
import { createBodyFingerPoser } from '../engine/fingerPoser';
import { resolveGripQuaternion } from '../engine/embodiedArms';
import { applyForearmRollConstraint, solveTwoBoneIk } from '../engine/ikSolver';
import { createSpringBoneSolver } from '../engine/springBoneSolver';
import { buildProceduralArmoryProp, BuiltArmoryProp, loadCustomArmoryGlbProp } from '../engine/armoryProps';
import { applyExpressionWeightsToMeshes } from '../engine/vrmSkeleton';
import { exportBodyRagdollGlb } from '../engine/bodyExporter';
import { WearableFxEmitters } from './WearableFxEmitters';
import { SceneLighting } from './SceneLighting';
import { SceneAssets } from './SceneAssets';

const _windVec = new THREE.Vector3();
const _shakeVec = new THREE.Vector3();
const _targetR = new THREE.Vector3();
const _targetL = new THREE.Vector3();
const _poleR = new THREE.Vector3();
const _poleL = new THREE.Vector3();
const _weaponTargetPos = new THREE.Vector3();
const _parentQuat = new THREE.Quaternion();
const _gripWorldQuat = new THREE.Quaternion();
const _resolvedGripQuat = new THREE.Quaternion();

const SOCKET_COLORS: Record<string, string> = {
  Socket_Hand_R: '#f97316',
  Socket_Hand_L: '#a855f7',
  Socket_Head: '#38bdf8',
  Socket_Back: '#22c55e',
  Socket_Grip_R: '#fb923c',
  Socket_Grip_L: '#c084fc',
  Socket_Holster_Hip: '#eab308',
  Socket_Back_Sling: '#10b981',
};

const WorkbenchWorld: React.FC<{ rig: BuiltBodyRig }> = ({ rig }) => {
  const { camera, gl } = useThree();
  const stageRef = useRef<THREE.Group | null>(null);
  const weaponHolderRef = useRef<THREE.Group | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const activeActionRef = useRef<THREE.AnimationAction | null>(null);
  const lastShakeNonceRef = useRef(0);
  const weaponPropRef = useRef<BuiltArmoryProp | null>(null);
  const smoothTargetRRef = useRef(new THREE.Vector3());
  const smoothTargetLRef = useRef(new THREE.Vector3());
  const smoothQuatRRef = useRef(new THREE.Quaternion());
  const smoothQuatLRef = useRef(new THREE.Quaternion());
  const ikInitRef = useRef({ right: false, left: false });
  const homologousTemplateRef = useRef<KolmoHomologousTemplate | null>(null);
  const customMorphCacheRef = useRef<CustomRigMorphCache | null>(null);
  const appliedMorphKeyRef = useRef<string>('');
  const morphRefitTimerRef = useRef<number | null>(null);
  const [liveRagdollBundle, setLiveRagdollBundle] = useState<KhrAssetBundle | null>(null);

  useEffect(() => {
    configureSharedKtx2Renderer(gl);
  }, [gl]);

  useEffect(() => {
    let cancelled = false;
    loadKolmoHomologousTemplate()
      .then((tmpl) => {
        if (!cancelled) {
          homologousTemplateRef.current = tmpl;
          appliedMorphKeyRef.current = '';
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (morphRefitTimerRef.current !== null) {
        window.clearTimeout(morphRefitTimerRef.current);
        morphRefitTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    customMorphCacheRef.current = null;
    appliedMorphKeyRef.current = '';
  }, [rig]);

  const workspace = useBodyStore((s) => s.workspace);
  const showSkeleton = useBodyStore((s) => s.showSkeleton);
  const showColliders = useBodyStore((s) => s.showColliders);
  const showSockets = useBodyStore((s) => s.showSockets);
  const showSpringGizmos = useBodyStore((s) => s.showSpringGizmos);
  const previewClip = useBodyStore((s) => s.previewClip);
  const weaponPropId = useBodyStore((s) => s.weaponProp);
  const uploadedWeapon = useBodyStore((s) => s.uploadedWeapon);
  const adsEyePreview = useBodyStore((s) => s.adsEyePreview);
  const ragdollActive = useBodyStore((s) => s.ragdollActive);
  const ragdollImpulseN = useBodyStore((s) => s.ragdollImpulseN);
  const ragdollNudgeNonce = useBodyStore((s) => s.ragdollNudgeNonce);
  const wearableAttachments = useBodyStore((s) => s.wearableAttachments);

  const fingerPoser = useMemo(() => createBodyFingerPoser(rig.bones), [rig]);
  const springSolver = useMemo(
    () => createSpringBoneSolver(rig.root, rig.springChains, rig.springColliders),
    [rig]
  );
  const forearmRollBones = useMemo(() => {
    rig.root.updateMatrixWorld(true);
    return {
      left: (rig.root.getObjectByName('leftForearmRoll') as THREE.Bone | undefined) ?? rig.bones.leftLowerArm,
      right: (rig.root.getObjectByName('rightForearmRoll') as THREE.Bone | undefined) ?? rig.bones.rightLowerArm,
      axis: (rig.rollConstraints[0]?.rollAxis ?? 'X') as 'X' | 'Y' | 'Z',
      restRightHandWorld: rig.bones.rightHand?.getWorldQuaternion(new THREE.Quaternion()),
      restLeftHandWorld: rig.bones.leftHand?.getWorldQuaternion(new THREE.Quaternion()),
    };
  }, [rig]);

  // Build live @khr3/core ragdoll bundle whenever ragdoll test mode activates in the workbench
  useEffect(() => {
    let cancelled = false;
    if (!ragdollActive) {
      setLiveRagdollBundle((prev) => {
        if (prev) disposeKhrBundle(prev);
        return null;
      });
      return;
    }

    exportBodyRagdollGlb(rig, wearableAttachments)
      .then(async ({ buffer, validation }) => {
        if (cancelled) return;
        if (!validation.valid) {
          useBodyStore.getState().setRagdollActive(false);
          useBodyStore.getState().setStatusToast({
            tone: 'error',
            message: `Ragdoll validation failed: ${validation.errors[0] ?? 'unknown error'}`,
          });
          return;
        }
        const loaded = await loadKhrGlb(buffer.slice(0));
        if (cancelled) {
          disposeKhrBundle(loaded);
          return;
        }
        setLiveRagdollBundle((prev) => {
          if (prev) disposeKhrBundle(prev);
          return loaded;
        });
      })
      .catch((error) => {
        if (cancelled) return;
        useBodyStore.getState().setRagdollActive(false);
        useBodyStore.getState().setStatusToast({
          tone: 'error',
          message: `Ragdoll build failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [ragdollActive, rig, wearableAttachments]);

  useEffect(
    () => () => {
      setLiveRagdollBundle((prev) => {
        if (prev) disposeKhrBundle(prev);
        return null;
      });
    },
    []
  );

  const skeletonHelper = useMemo(() => {
    const helper = new THREE.SkeletonHelper(rig.root);
    const mat = helper.material as THREE.LineBasicMaterial;
    mat.color.set('#38bdf8');
    mat.depthTest = false;
    return helper;
  }, [rig]);
  useEffect(() => () => skeletonHelper.dispose(), [skeletonHelper]);

  useEffect(() => {
    const mixer = new THREE.AnimationMixer(rig.root);
    mixerRef.current = mixer;
    return () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(rig.root);
      mixerRef.current = null;
      activeActionRef.current = null;
    };
  }, [rig]);

  useEffect(() => {
    const mixer = mixerRef.current;
    if (!mixer) return;
    if (activeActionRef.current) {
      activeActionRef.current.stop();
      activeActionRef.current = null;
    }
    if (previewClip === 't-pose') {
      rig.skeleton.pose();
      return;
    }
    const clip = rig.clips.find((c) => c.name === previewClip) ?? rig.clips[0];
    if (clip) {
      const action = mixer.clipAction(clip);
      action.reset().play();
      activeActionRef.current = action;
    }
  }, [previewClip, rig]);

  useEffect(() => {
    let cancelled = false;
    const holder = weaponHolderRef.current;
    const clearCurrent = () => {
      if (weaponPropRef.current) {
        if (holder && weaponPropRef.current.root.parent === holder) {
          holder.remove(weaponPropRef.current.root);
        }
        weaponPropRef.current.dispose();
        weaponPropRef.current = null;
      }
    };
    clearCurrent();
    if (weaponPropId === 'none' || !holder) return;

    if (weaponPropId === 'custom-glb' && uploadedWeapon) {
      loadCustomArmoryGlbProp(uploadedWeapon.name, uploadedWeapon.buffer)
        .then((prop) => {
          if (cancelled) {
            prop.dispose();
            return;
          }
          weaponPropRef.current = prop;
          holder.add(prop.root);
        })
        .catch((error) => {
          if (cancelled) return;
          useBodyStore.getState().setStatusToast({
            tone: 'error',
            message: `Custom weapon load failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        });
    } else if (weaponPropId !== 'custom-glb') {
      const prop = buildProceduralArmoryProp(weaponPropId);
      weaponPropRef.current = prop;
      holder.add(prop.root);
    }
    return () => {
      cancelled = true;
      clearCurrent();
    };
  }, [weaponPropId, uploadedWeapon]);

  useEffect(() => {
    if (!adsEyePreview) return;
    const eyeY = rig.anthropometrics.heightM * (BODY_SI.eyeHeight / bodyStandingHeight(BODY_SI));
    camera.position.set(0.06, eyeY, -0.35);
    camera.lookAt(0, eyeY - 0.05, 2.5);
  }, [adsEyePreview, camera, rig]);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const s = useBodyStore.getState();

    // Execute live body proportion morphing directly inside R3F useFrame (never in React DOM useEffect)
    const r = s.kolmoBodyRecipe;
    const isHomologous =
      s.uploadedBody?.presetId === 'kolmo-female' ||
      s.uploadedBody?.presetId === 'kolmo-male' ||
      s.uploadedBody?.presetId === 'kolmo-recipe';
    const morphKey = `${isHomologous ? 'H' : 'C'}:${r.heightM}:${r.frameBlend}:${r.chestLeft}:${r.chestRight}:${r.shoulderWidth}:${r.waistGirth}:${r.hipWidth}:${r.muscle}:${r.armLength}:${r.legLength}`;
    if (morphKey !== appliedMorphKeyRef.current) {
      let applied = false;
      if (isHomologous) {
        if (homologousTemplateRef.current) {
          applyKolmoMorphToLiveScene(rig.root, homologousTemplateRef.current, r);
          applied = true;
        }
      } else {
        if (!customMorphCacheRef.current || customMorphCacheRef.current.rig !== rig) {
          customMorphCacheRef.current = captureCustomRigMorphCache(rig);
        }
        applyCustomRigMorph(customMorphCacheRef.current, r);
        applied = true;
      }
      if (applied) {
        const hadPriorMorph = appliedMorphKeyRef.current !== '';
        appliedMorphKeyRef.current = morphKey;
        rig.anthropometrics = {
          ...rig.anthropometrics,
          heightM: r.heightM,
          shoulderScale: r.shoulderWidth,
          limbThickness: r.muscle,
        };
        if (s.previewClip === 't-pose') {
          rig.skeleton.pose();
        }
        if (hadPriorMorph && s.wearableAttachments.length > 0) {
          if (morphRefitTimerRef.current !== null) window.clearTimeout(morphRefitTimerRef.current);
          morphRefitTimerRef.current = window.setTimeout(() => {
            useBodyStore.getState().bumpBodyMorphRevision();
          }, 80);
        }
      }
    }

    if (s.ragdollActive) return;

    if (stageRef.current) {
      if (s.turntableSpin) {
        stageRef.current.rotation.y += dt * 1.35;
      } else if (s.workspace === 'jiggly' && s.shakePulseNonce !== lastShakeNonceRef.current) {
        lastShakeNonceRef.current = s.shakePulseNonce;
        _shakeVec.set(0.09, 0.03, -0.08);
        springSolver.injectImpulse(_shakeVec);
      }
    }

    if (mixerRef.current && s.previewClip !== 't-pose') {
      mixerRef.current.update(dt);
    }

    const prop = weaponPropRef.current;
    const holder = weaponHolderRef.current;
    const h = rig.anthropometrics.heightM;
    if (holder && prop && (s.workspace === 'ik' || s.weaponProp !== 'none')) {
      holder.visible = true;
      _weaponTargetPos.set(-0.07 * h, 0.75 * h, 0.2 * h);
      holder.position.copy(_weaponTargetPos);
      holder.rotation.set(0, 0, 0);
      holder.updateMatrixWorld(true);

      if (s.ikEnabled) {
        const b = rig.bones;
        const primaryAnchor = prop.anchors.IK_Palm_Primary ?? prop.anchors.Socket_Grip_R;
        if (primaryAnchor && b.rightUpperArm && b.rightLowerArm && b.rightHand) {
          primaryAnchor.getWorldPosition(_targetR);
          primaryAnchor.getWorldQuaternion(_gripWorldQuat);
          if (!ikInitRef.current.right) {
            smoothTargetRRef.current.copy(_targetR);
            smoothQuatRRef.current.copy(_gripWorldQuat);
            ikInitRef.current.right = true;
          } else {
            damp3(smoothTargetRRef.current, _targetR, 0.05, dt);
            dampQ(smoothQuatRRef.current, _gripWorldQuat, 0.05, dt);
          }
          _poleR.set(-0.24 * h, 0.65 * h, -0.09 * h);
          solveTwoBoneIk(b.rightUpperArm, b.rightLowerArm, b.rightHand, smoothTargetRRef.current, _poleR, 1.0);

          // Align wrist grip orientation and distribute pronation twist via forearm roll constraint
          if (b.rightHand.parent) {
            b.rightHand.parent.getWorldQuaternion(_parentQuat);
            resolveGripQuaternion(
              smoothQuatRRef.current,
              'right',
              _resolvedGripQuat,
              forearmRollBones.restRightHandWorld
            );
            b.rightHand.quaternion.copy(_parentQuat.invert().multiply(_resolvedGripQuat)).normalize();
          }
          if (forearmRollBones.right) {
            if (s.forearmRollEnabled) {
              applyForearmRollConstraint(forearmRollBones.right, b.rightHand, forearmRollBones.axis, 0.5);
            } else if (forearmRollBones.right.name === 'rightForearmRoll') {
              forearmRollBones.right.quaternion.identity();
            }
          }
        } else {
          ikInitRef.current.right = false;
        }
        const forendAnchor =
          prop.anchors.IK_Palm_Forend ??
          prop.anchors.IK_Palm_Secondary ??
          prop.anchors.Socket_Grip_Offhand_L;
        if (s.twoHandIk && forendAnchor && b.leftUpperArm && b.leftLowerArm && b.leftHand) {
          forendAnchor.getWorldPosition(_targetL);
          forendAnchor.getWorldQuaternion(_gripWorldQuat);
          if (!ikInitRef.current.left) {
            smoothTargetLRef.current.copy(_targetL);
            smoothQuatLRef.current.copy(_gripWorldQuat);
            ikInitRef.current.left = true;
          } else {
            damp3(smoothTargetLRef.current, _targetL, 0.05, dt);
            dampQ(smoothQuatLRef.current, _gripWorldQuat, 0.05, dt);
          }
          _poleL.set(0.22 * h, 0.64 * h, -0.07 * h);
          solveTwoBoneIk(b.leftUpperArm, b.leftLowerArm, b.leftHand, smoothTargetLRef.current, _poleL, 1.0);

          if (b.leftHand.parent) {
            b.leftHand.parent.getWorldQuaternion(_parentQuat);
            resolveGripQuaternion(
              smoothQuatLRef.current,
              'left',
              _resolvedGripQuat,
              forearmRollBones.restLeftHandWorld
            );
            b.leftHand.quaternion.copy(_parentQuat.invert().multiply(_resolvedGripQuat)).normalize();
          }
          if (forearmRollBones.left) {
            if (s.forearmRollEnabled) {
              applyForearmRollConstraint(forearmRollBones.left, b.leftHand, forearmRollBones.axis, 0.5);
            } else if (forearmRollBones.left.name === 'leftForearmRoll') {
              forearmRollBones.left.quaternion.identity();
            }
          }
        } else {
          ikInitRef.current.left = false;
        }
      } else {
        ikInitRef.current.right = false;
        ikInitRef.current.left = false;
      }
      fingerPoser.apply(s.fingerPoseTag, s.triggerSqueeze, 1.0, prop.anchors);
    } else if (holder) {
      holder.visible = false;
      ikInitRef.current.right = false;
      ikInitRef.current.left = false;
    }

    const t = state.clock.elapsedTime;
    _windVec.set(
      Math.sin(t * 2.1) * s.windStrength,
      Math.cos(t * 1.4) * s.windStrength * 0.2,
      -s.windStrength * (0.7 + 0.3 * Math.sin(t * 3.3))
    );
    springSolver.step(dt, {
      enabled: s.springEnabled,
      stiffnessMul: s.springStiffnessMul,
      dragMul: s.springDragMul,
      gravityMul: s.springGravityMul,
      windVec: _windVec,
    });

    applyExpressionWeightsToMeshes(rig.expressionTargets, s.expressionWeights);
    const yawRad = THREE.MathUtils.degToRad(s.eyeGazeYawDeg);
    const pitchRad = THREE.MathUtils.degToRad(-s.eyeGazePitchDeg);
    if (rig.bones.leftEye) rig.bones.leftEye.rotation.set(pitchRad, yawRad, 0);
    if (rig.bones.rightEye) rig.bones.rightEye.rotation.set(pitchRad, yawRad, 0);
  });

  const colliderVisuals = useMemo(() => {
    rig.ragdollRoot.updateMatrixWorld(true);
    const items: Array<{
      id: string;
      pos: [number, number, number];
      kind: 'box' | 'capsule' | 'sphere';
      size?: [number, number, number];
      height?: number;
      radius?: number;
      color: string;
    }> = [];
    const wp = new THREE.Vector3();
    for (const seg of rig.ragdollSpecs) {
      const grp = rig.ragdollNodes.get(seg.id);
      if (!grp) continue;
      wp.set(...seg.collider.offset).applyMatrix4(grp.matrixWorld);
      items.push({
        id: seg.id,
        pos: [wp.x, wp.y, wp.z],
        kind: seg.collider.kind,
        size: seg.collider.size,
        height: seg.collider.height,
        radius: seg.collider.radius,
        color: seg.damageMultiplier >= 3 ? '#f43f5e' : seg.damageMultiplier >= 1 ? '#38bdf8' : '#22c55e',
      });
    }
    return items;
  }, [rig]);

  const springColliderVisuals = useMemo(() => {
    rig.root.updateMatrixWorld(true);
    const items: Array<{ id: string; pos: [number, number, number]; radius: number }> = [];
    const wp = new THREE.Vector3();
    for (const col of rig.springColliders) {
      const b = rig.root.getObjectByName(col.boneName);
      if (!b) continue;
      wp.set(...col.shape.offset).applyMatrix4(b.matrixWorld);
      items.push({ id: col.id, pos: [wp.x, wp.y, wp.z], radius: col.shape.radius });
    }
    return items;
  }, [rig]);

  const showLiveRagdoll = ragdollActive && Boolean(liveRagdollBundle);

  return (
    <>
      <color attach="background" args={['#1b1f26']} />
      <SceneLighting />

      <Grid
        args={[14, 14]}
        cellSize={0.25}
        cellThickness={0.5}
        cellColor="#262c3a"
        sectionSize={1}
        sectionThickness={1}
        sectionColor="#384359"
        fadeDistance={16}
        position={[0, 0.001, 0]}
      />

      {showLiveRagdoll && liveRagdollBundle && (
        <LiveRagdollStage
          bundle={liveRagdollBundle}
          impulseN={ragdollImpulseN}
          nudgeNonce={ragdollNudgeNonce}
        />
      )}

      <group ref={stageRef} visible={!showLiveRagdoll}>
        <Bvh firstHitOnly>
          <primitive object={rig.root} dispose={null} />
          <SceneAssets />
        </Bvh>
        <group ref={weaponHolderRef} />
        <WearableFxEmitters rig={rig} />

        {showSkeleton && <primitive object={skeletonHelper} dispose={null} />}

        {showSockets &&
          BODY_SOCKET_IDS.map((sid) => {
            const node = rig.sockets[sid];
            const wp = new THREE.Vector3();
            node.getWorldPosition(wp);
            return (
              <mesh key={sid} position={[wp.x, wp.y, wp.z]}>
                <octahedronGeometry args={[0.024, 0]} />
                <meshBasicMaterial color={SOCKET_COLORS[sid]} wireframe />
              </mesh>
            );
          })}

        {showColliders &&
          (workspace === 'rig' || workspace === 'ik') &&
          colliderVisuals.map((c) => (
            <mesh key={c.id} position={c.pos}>
              {c.kind === 'box' && c.size ? (
                <boxGeometry args={c.size} />
              ) : c.kind === 'sphere' ? (
                <sphereGeometry args={[c.radius ?? 0.06, 10, 8]} />
              ) : (
                <capsuleGeometry args={[c.radius ?? 0.05, c.height ?? 0.16, 4, 8]} />
              )}
              <meshBasicMaterial color={c.color} wireframe transparent opacity={0.42} />
            </mesh>
          ))}

        {showSpringGizmos &&
          workspace === 'jiggly' &&
          springColliderVisuals.map((sc) => (
            <mesh key={sc.id} position={sc.pos}>
              <sphereGeometry args={[sc.radius, 12, 8]} />
              <meshBasicMaterial color="#f472b6" wireframe transparent opacity={0.55} />
            </mesh>
          ))}
      </group>

      <OrbitControls target={[0, rig.anthropometrics.heightM * 0.56, 0]} maxDistance={9} minDistance={0.4} enableDamping />
    </>
  );
};

export const BodyWorkbenchScene: React.FC<{ rig: BuiltBodyRig }> = ({ rig }) => {
  return (
    <div className="w-full h-full relative">
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [1.35, 1.32, 2.2], fov: 40, near: 0.02, far: 80 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <WorkbenchWorld rig={rig} />
      </Canvas>
    </div>
  );
};
