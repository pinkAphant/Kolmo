import React from 'react';
import { RigidBody } from '@react-three/rapier';
import { useBodyStore } from '../store/useBodyStore';

export const SceneAssets: React.FC<{ readonly physical?: boolean }> = ({ physical = false }) => {
  const assets = useBodyStore((s) => s.sceneAssets);
  return (
    <>
      {assets.map((scene) => physical ? (
        <RigidBody key={scene.uuid} type="fixed" colliders="trimesh">
          <primitive object={scene} />
        </RigidBody>
      ) : (
        <primitive key={scene.uuid} object={scene} />
      ))}
    </>
  );
};
