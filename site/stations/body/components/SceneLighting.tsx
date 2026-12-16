import React from 'react';
import { ContactShadows, Environment, Lightformer, SoftShadows } from '@react-three/drei';

/** Shared PBR lighting: image-based ambient, one shadowed key, and dynamic contact shadows. */
export const SceneLighting: React.FC<{ readonly contactScale?: number }> = ({ contactScale = 14 }) => {
  return (
    <>
      <SoftShadows size={18} samples={16} />
      <Environment resolution={256} environmentIntensity={0.85}>
        <Lightformer
          form="rect"
          intensity={3}
          position={[0, 5, -3]}
          rotation={[Math.PI / 2, 0, 0]}
          scale={[7, 5, 1]}
        />
        <Lightformer
          form="rect"
          intensity={1.8}
          position={[-5, 2, 2]}
          rotation={[0, Math.PI / 2, 0]}
          scale={[5, 3, 1]}
        />
        <Lightformer
          form="rect"
          intensity={1.4}
          position={[5, 1, 1]}
          rotation={[0, -Math.PI / 2, 0]}
          scale={[4, 3, 1]}
        />
      </Environment>
      <directionalLight
        position={[4.5, 8, 5]}
        intensity={1.8}
        color="#fff4e8"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-near={0.5}
        shadow-camera-far={45}
        shadow-camera-left={-16}
        shadow-camera-right={16}
        shadow-camera-top={16}
        shadow-camera-bottom={-16}
        shadow-bias={-0.00008}
        shadow-normalBias={0.018}
      />
      <ContactShadows
        position={[0, 0.008, 0]}
        opacity={0.36}
        scale={contactScale}
        blur={2.1}
        far={12}
        color="#05070a"
      />
    </>
  );
};
