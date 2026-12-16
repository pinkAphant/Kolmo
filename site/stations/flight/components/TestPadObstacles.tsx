import React from 'react';
import * as THREE from 'three';
import { CuboidCollider, CylinderCollider, RigidBody } from '@react-three/rapier';
import type { FlightEnvironmentMode } from '../engine/vehicleSpecs';

const AERIAL_RINGS: readonly { pos: [number, number, number]; rotY: number; rotZ: number; color: string }[] = [
  { pos: [0, 14, 85], rotY: 0, rotZ: 0, color: '#38bdf8' },
  { pos: [8, 24, 175], rotY: 0.14, rotZ: 0.35, color: '#f59e0b' },
  { pos: [32, 34, 265], rotY: 0.38, rotZ: 0.68, color: '#a855f7' },
  { pos: [74, 38, 345], rotY: 0.62, rotZ: 0.85, color: '#10b981' },
  { pos: [125, 28, 415], rotY: 0.78, rotZ: 0.42, color: '#f43f5e' },
];

const ORBITAL_GATES: readonly { pos: [number, number, number]; rot: [number, number, number]; color: string }[] = [
  { pos: [0, 4, 38], rot: [0, 0, 0], color: '#38bdf8' },
  { pos: [16, 14, 82], rot: [-0.25, 0.32, 0.45], color: '#f59e0b' },
  { pos: [-12, 26, 128], rot: [0.3, -0.4, -0.6], color: '#a855f7' },
  { pos: [6, -12, 172], rot: [0.45, 0.2, 0.8], color: '#10b981' },
];

export const TestPadObstacles: React.FC<{ envMode: FlightEnvironmentMode }> = ({ envMode }) => {
  if (envMode === '0g-vacuum') {
    return (
      <RigidBody type="fixed" colliders={false} friction={0.6} restitution={0.25}>
        {/* Starting Orbital Launch Cradle Platform */}
        <CuboidCollider args={[10, 0.4, 12]} position={[0, -1.2, 0]} />
        <mesh position={[0, -1.2, 0]} receiveShadow>
          <boxGeometry args={[20, 0.8, 24]} />
          <meshStandardMaterial color="#18181b" roughness={0.6} metalness={0.45} flatShading />
        </mesh>
        <mesh position={[0, -0.78, 0]}>
          <ringGeometry args={[3.2, 3.6, 16]} />
          <meshBasicMaterial color="#38bdf8" side={THREE.DoubleSide} />
        </mesh>

        {/* Zero-G 6DOF Docking / Vector Gates */}
        {ORBITAL_GATES.map((g, idx) => (
          <group key={`orb_gate_${idx}`} position={g.pos} rotation={g.rot}>
            <mesh>
              <torusGeometry args={[6.2, 0.28, 8, 20]} />
              <meshStandardMaterial color={g.color} emissive={g.color} emissiveIntensity={0.65} flatShading />
            </mesh>
          </group>
        ))}

        {/* Asteroid / Space Station Bumper Targets */}
        {[
          [-18, 6, 52, 3.2],
          [22, -8, 68, 4.1],
          [-24, 18, 108, 3.8],
          [26, 12, 145, 4.6],
        ].map(([ax, ay, az, r], i) => (
          <React.Fragment key={`ast_${i}`}>
            <CylinderCollider args={[r * 0.8, r]} position={[ax, ay, az]} restitution={0.4} />
            <mesh position={[ax, ay, az]} castShadow>
              <dodecahedronGeometry args={[r, 0]} />
              <meshStandardMaterial color="#3f3f46" roughness={0.85} metalness={0.2} flatShading />
            </mesh>
          </React.Fragment>
        ))}
      </RigidBody>
    );
  }

  return (
    <RigidBody type="fixed" colliders={false} friction={0.95} restitution={0.12}>
      {/* Broad Airfield Apron Base (y center = -0.6, top surface = -0.1) */}
      <CuboidCollider args={[450, 0.5, 750]} position={[0, -0.5, 320]} friction={0.95} />
      <mesh position={[0, -0.6, 320]} receiveShadow>
        <boxGeometry args={[900, 1, 1500]} />
        <meshStandardMaterial color="#111317" roughness={0.92} metalness={0.08} flatShading />
      </mesh>

      {/* Main Asphalt Runway Strip (raised cleanly above apron at y = -0.02, top surface = 0.0) */}
      <mesh position={[0, -0.02, 360]} receiveShadow>
        <boxGeometry args={[28, 0.04, 920]} />
        <meshStandardMaterial color="#1f2128" roughness={0.78} metalness={0.14} flatShading polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
      </mesh>

      {/* Dashed Centerline + Runway Edge Lines (strictly layered above runway with polygonOffset to prevent any z-fighting / flashing) */}
      {Array.from({ length: 28 }, (_, i) => (
        <mesh key={`cl_${i}`} position={[0, 0.02, -40 + i * 30]}>
          <boxGeometry args={[0.45, 0.01, 14]} />
          <meshBasicMaterial color="#f8fafc" polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      ))}
      {[-13.4, 13.4].map((rx) => (
        <mesh key={`edge_${rx}`} position={[rx, 0.02, 360]}>
          <boxGeometry args={[0.32, 0.01, 900]} />
          <meshBasicMaterial color="#f59e0b" polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        </mesh>
      ))}

      {/* Elevated Helipad Tower (Port side of threshold: x = -28, z = 28, height = 8.5m) */}
      <CylinderCollider args={[4.25, 6.5]} position={[-28, 4.25, 28]} friction={1.05} />
      <mesh position={[-28, 4.25, 28]} castShadow receiveShadow>
        <cylinderGeometry args={[6.5, 7.2, 8.5, 12]} />
        <meshStandardMaterial color="#27272a" roughness={0.65} metalness={0.3} flatShading />
      </mesh>
      <mesh position={[-28, 8.52, 28]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[4.4, 5.0, 16]} />
        <meshBasicMaterial color="#fbbf24" polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} />
      </mesh>

      {/* Ski-Jump Carrier Ramp (Starboard side: x = +24, z = 52, 16 deg launch) */}
      <CuboidCollider
        args={[5.5, 0.35, 9]}
        position={[24, 9 * Math.sin(0.28) - 0.3, 52]}
        rotation={[-0.28, 0, 0]}
        friction={1.0}
      />
      <mesh
        position={[24, 9 * Math.sin(0.28) - 0.3, 52]}
        rotation={[-0.28, 0, 0]}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[11, 0.7, 18]} />
        <meshStandardMaterial color="#d97706" roughness={0.55} flatShading />
      </mesh>

      {/* 5 Banked Aerial Slalom Rings */}
      {AERIAL_RINGS.map((ring, idx) => (
        <group key={`air_ring_${idx}`} position={ring.pos} rotation={[0, ring.rotY, ring.rotZ]}>
          <mesh>
            <torusGeometry args={[7.5, 0.32, 8, 22]} />
            <meshStandardMaterial color={ring.color} emissive={ring.color} emissiveIntensity={0.55} flatShading />
          </mesh>
        </group>
      ))}
    </RigidBody>
  );
};
