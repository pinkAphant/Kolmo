import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { BuiltBodyRig, KhrFxTagKind } from '../types/bodySchema';
import { useBodyStore } from '../store/useBodyStore';

const PARTICLES_PER_EMITTER = 28;
const MAX_EMITTERS = 8;
const TOTAL_INSTANCES = PARTICLES_PER_EMITTER * MAX_EMITTERS;

interface ParticleSlot {
  active: boolean;
  kind: KhrFxTagKind;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  baseScale: number;
}

const _originWorld = new THREE.Vector3();
const _boneQuat = new THREE.Quaternion();
const _localOff = new THREE.Vector3();
const _dummyObj = new THREE.Object3D();
const _tmpColor = new THREE.Color();

export const WearableFxEmitters: React.FC<{ rig: BuiltBodyRig }> = ({ rig }) => {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const spawnAccumRef = useRef<Float32Array>(new Float32Array(MAX_EMITTERS));
  const rngSeedRef = useRef(0x51f2a9c3);

  const geo = useMemo(() => new THREE.IcosahedronGeometry(0.018, 0), []);
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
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

  const slots = useMemo<ParticleSlot[]>(
    () =>
      Array.from({ length: TOTAL_INSTANCES }, () => ({
        active: false,
        kind: 'none',
        age: 0,
        life: 1,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        baseScale: 1,
      })),
    []
  );

  const nextRand = () => {
    let x = rngSeedRef.current | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngSeedRef.current = x;
    return ((x >>> 0) % 10000) / 10000;
  };

  useFrame((_, rawDt) => {
    const inst = meshRef.current;
    if (!inst) return;
    const dt = Math.min(rawDt, 0.05);
    const wearables = useBodyStore.getState().wearableAttachments;

    // 1. Spawn new particles for active khrFx wearables
    let emitterIdx = 0;
    for (let wi = 0; wi < wearables.length && emitterIdx < MAX_EMITTERS; wi++) {
      const w = wearables[wi];
      const fx = w.tag.khrFx;
      if (fx.kind === 'none') continue;

      const mounted = rig.root.getObjectByName(`Wearable_${w.id}`);
      const hostObj = mounted ?? rig.bones[w.tag.targetBone] ?? rig.root;
      hostObj.getWorldPosition(_originWorld);
      hostObj.getWorldQuaternion(_boneQuat);
      _localOff.set(fx.localOrigin[0], fx.localOrigin[1], fx.localOrigin[2]).applyQuaternion(_boneQuat);
      _originWorld.add(_localOff);

      const rateHz =
        (fx.kind === 'jetpack-exhaust' ? 36 : fx.kind === 'sparkles' ? 18 : 12) *
        Math.max(0.1, fx.rate);
      spawnAccumRef.current[emitterIdx] += dt * rateHz;

      const baseSlot = emitterIdx * PARTICLES_PER_EMITTER;
      while (spawnAccumRef.current[emitterIdx] >= 1) {
        spawnAccumRef.current[emitterIdx] -= 1;
        for (let k = 0; k < PARTICLES_PER_EMITTER; k++) {
          const s = slots[baseSlot + k];
          if (!s.active) {
            s.active = true;
            s.kind = fx.kind;
            s.age = 0;
            const rx = (nextRand() - 0.5) * 2;
            const ry = (nextRand() - 0.5) * 2;
            const rz = (nextRand() - 0.5) * 2;

            if (fx.kind === 'smoke') {
              s.life = 0.85 + nextRand() * 0.55;
              s.pos.copy(_originWorld).addScaledVector(_localOff.set(rx, ry, rz), 0.015);
              s.vel.set(rx * 0.08, 0.28 + nextRand() * 0.16, rz * 0.08);
              s.baseScale = 0.8 + nextRand() * 0.6;
            } else if (fx.kind === 'sparkles') {
              s.life = 0.45 + nextRand() * 0.35;
              s.pos.copy(_originWorld).addScaledVector(_localOff.set(rx, ry, rz), 0.06);
              s.vel.set(rx * 0.22, 0.12 + ry * 0.18, rz * 0.22);
              s.baseScale = 0.38 + nextRand() * 0.42;
            } else {
              // jetpack-exhaust
              s.life = 0.24 + nextRand() * 0.14;
              s.pos.copy(_originWorld).addScaledVector(_localOff.set(rx, 0, rz), 0.025);
              s.vel.set(rx * 0.35, -2.4 - nextRand() * 1.1, -0.35 + rz * 0.25);
              s.baseScale = 1.05 + nextRand() * 0.55;
            }
            break;
          }
        }
      }
      emitterIdx++;
    }

    // 2. Step all particle instances & update matrix/color buffers
    let anyVisible = false;
    for (let i = 0; i < TOTAL_INSTANCES; i++) {
      const s = slots[i];
      if (!s.active) {
        _dummyObj.position.set(0, -100, 0);
        _dummyObj.scale.setScalar(0.0001);
        _dummyObj.updateMatrix();
        inst.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }

      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        _dummyObj.position.set(0, -100, 0);
        _dummyObj.scale.setScalar(0.0001);
        _dummyObj.updateMatrix();
        inst.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }

      anyVisible = true;
      const u = s.age / s.life;
      s.pos.addScaledVector(s.vel, dt);

      let sc = s.baseScale;
      if (s.kind === 'smoke') {
        sc *= 0.6 + u * 1.8;
        _tmpColor.setRGB(0.68 - u * 0.25, 0.71 - u * 0.25, 0.76 - u * 0.25);
      } else if (s.kind === 'sparkles') {
        const pulse = Math.sin(u * Math.PI);
        sc *= pulse;
        _tmpColor.setRGB(1.0, 0.88 - u * 0.2, 0.38 + u * 0.5);
      } else {
        sc *= 1.0 - u * 0.65;
        _tmpColor.setRGB(1.0, 0.62 - u * 0.42, 0.16);
      }

      _dummyObj.position.copy(s.pos);
      _dummyObj.rotation.set(u * 3.1, u * 2.4, 0);
      _dummyObj.scale.setScalar(Math.max(0.001, sc));
      _dummyObj.updateMatrix();
      inst.setMatrixAt(i, _dummyObj.matrix);
      inst.setColorAt(i, _tmpColor);
    }

    inst.visible = anyVisible;
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[geo, mat, TOTAL_INSTANCES]}
      frustumCulled={false}
      visible={false}
    />
  );
};
