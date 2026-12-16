import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, RigidBody } from '@react-three/rapier';
import {
  type KhrAssetBundle,
} from 'station-khr3';
import { KhrAssembly, PhysicsWorld, type KhrAssemblyHandle } from 'station-khr3/react';

export const LiveRagdollStage: React.FC<{
  bundle: KhrAssetBundle;
  impulseN: number;
  nudgeNonce: number;
}> = ({ bundle, impulseN, nudgeNonce }) => {
  const asmRef = useRef<KhrAssemblyHandle | null>(null);
  const lastNudgeRef = useRef(0);

  useFrame(() => {
    if (nudgeNonce === lastNudgeRef.current || !asmRef.current) return;
    lastNudgeRef.current = nudgeNonce;
    const torso =
      asmRef.current.getBody('Ragdoll_Torso') ??
      asmRef.current.getBody('Ragdoll_Pelvis');
    if (torso) {
      torso.applyImpulse(
        { x: (Math.random() - 0.5) * impulseN * 0.4, y: impulseN * 0.45, z: -impulseN * 0.65 },
        true
      );
    }
  });

  return (
    <PhysicsWorld gravity={[0, -9.81, 0]}>
      <RigidBody type="fixed" position={[0, -0.1, 0]} friction={0.85}>
        <CuboidCollider args={[8, 0.1, 8]} />
      </RigidBody>
      <KhrAssembly ref={asmRef} bundle={bundle} position={[0, 0.08, 0]} />
    </PhysicsWorld>
  );
};
