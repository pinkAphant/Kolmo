import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useAnimations, useGLTF } from '@react-three/drei';
import { useEcctrlAnimationStore, type EcctrlAnimationState } from '@pinkaphant/ecctrl/animation';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

export type PilotKind = 'male' | 'female';

const ACTION_MAP: Record<EcctrlAnimationState, string> = {
  IDLE: 'Idle_Loop',
  WALK: 'Walk_Loop',
  RUN: 'Jog_Fwd_Loop',
  JUMP_START: 'Jump_Start',
  JUMP_IDLE: 'Jump_Loop',
  JUMP_FALL: 'Jump_Loop',
  JUMP_LAND: 'Jump_Land',
};

export function AstronautPilot({ kind }: { kind: PilotKind }) {
  const { scene, animations } = useGLTF('/AnimationLibrary.glb');
  const { cloned, clonedMats } = useMemo(() => {
    const root = cloneSkinned(scene);
    const mats: THREE.Material[] = [];
    const mainColor = new THREE.Color(kind === 'female' ? 0xf1f5f9 : 0xdedede);
    const jointColor = new THREE.Color(kind === 'female' ? 0xf472b6 : 0x00ffff);
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      const src = m.material as THREE.MeshStandardMaterial;
      if (src?.isMeshStandardMaterial) {
        const next = src.clone();
        next.side = THREE.FrontSide;
        next.color.copy(src.name === 'M_Joints' ? jointColor : mainColor);
        m.material = next;
        mats.push(next);
      }
    });
    return { cloned: root, clonedMats: mats };
  }, [scene, kind]);

  useEffect(() => {
    return () => {
      for (const m of clonedMats) m.dispose();
    };
  }, [clonedMats]);

  const groupRef = useRef<THREE.Group>(null);
  const { actions, mixer } = useAnimations(animations, groupRef);
  const animState = useEcctrlAnimationStore((s) => s.animationState);
  const prevRef = useRef('Idle_Loop');
  const [canPlayNext, setCanPlayNext] = useState(true);

  useEffect(() => {
    const idle = actions.Idle_Loop;
    idle?.reset().play();
    prevRef.current = 'Idle_Loop';
  }, [actions, cloned]);

  useEffect(() => {
    const nextName = ACTION_MAP[animState];
    const next = actions[nextName];
    if (!next) return;
    const prevName = prevRef.current;

    if (nextName !== prevName && canPlayNext) {
      const prev = actions[prevName];
      if (nextName === 'Jump_Start' || nextName === 'Jump_Land') {
        setCanPlayNext(false);
        next.timeScale = 1.6;
        next.reset();
        if (prev) next.crossFadeFrom(prev, 0.1, false);
        next.setLoop(THREE.LoopOnce, 1).play();
        next.clampWhenFinished = true;
      } else {
        setCanPlayNext(true);
        next.timeScale = 1;
        next.reset();
        if (prev) next.crossFadeFrom(prev, 0.2, false);
        next.play();
      }
      prevRef.current = nextName;
    }

    if (!canPlayNext && prevName === 'Jump_Start' && animState !== 'JUMP_IDLE' && animState !== 'JUMP_START') {
      setCanPlayNext(true);
    }
    if (!canPlayNext && prevName === 'Jump_Land' && animState !== 'IDLE' && animState !== 'JUMP_LAND') {
      setCanPlayNext(true);
    }
  }, [actions, animState, canPlayNext]);

  useEffect(() => {
    const onFinished = (e: { action: THREE.AnimationAction }) => {
      const n = e.action.getClip().name;
      if (n === 'Jump_Start' || n === 'Jump_Land') setCanPlayNext(true);
    };
    mixer.addEventListener('finished', onFinished);
    return () => mixer.removeEventListener('finished', onFinished);
  }, [mixer]);

  return (
    <group ref={groupRef} position={[0, -0.9, 0]}>
      <primitive object={cloned} />
    </group>
  );
}

useGLTF.preload('/AnimationLibrary.glb');
