import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { TransformControls } from '@react-three/drei';
import { useMeleeStore } from '../store/useMeleeStore';
import type { ActiveGizmoTarget, FingerPoints, HandGrip, Vec3 } from '../types/melee';

const FINGER_KEYS: (keyof FingerPoints)[] = ['thumb', 'index', 'middle', 'ring', 'pinky'];

interface MarkerProps {
  id: ActiveGizmoTarget;
  position: Vec3;
  color: string;
  size: number;
  isActive: boolean;
  onSelect: () => void;
  onMove: (pos: Vec3) => void;
}

function GripMarker({ position, color, size, isActive, onSelect, onMove }: MarkerProps) {
  const meshRef = useRef<THREE.Mesh>(null);

  return (
    <>
      <mesh
        ref={meshRef}
        position={position}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
      >
        <octahedronGeometry args={[size, 0]} />
        <meshBasicMaterial color={isActive ? '#ffffff' : color} wireframe={!isActive} />
      </mesh>
      {isActive && meshRef.current && (
        <TransformControls
          object={meshRef.current}
          mode="translate"
          size={0.35}
          onObjectChange={() => {
            if (!meshRef.current) return;
            const p = meshRef.current.position;
            onMove([
              Number(p.x.toFixed(4)),
              Number(p.y.toFixed(4)),
              Number(p.z.toFixed(4)),
            ]);
          }}
        />
      )}
    </>
  );
}

function GripBoneLines({ hand, color }: { hand: HandGrip; color: string }) {
  const geometry = useMemo(() => new THREE.BufferGeometry(), []);
  useEffect(() => {
    const positions: number[] = [];
    for (const finger of FINGER_KEYS) positions.push(...hand.palm, ...hand.fingers[finger]);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
  }, [geometry, hand]);
  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color={color} transparent opacity={0.45} depthTest={false} />
    </lineSegments>
  );
}

export function GripRigOverlay() {
  const handedness = useMeleeStore((s) => s.handedness);
  const params = useMeleeStore((s) => s.params);
  const sourceMode = useMeleeStore((s) => s.sourceMode);
  const primaryHand = useMeleeStore((s) => s.primaryHand);
  const offHand = useMeleeStore((s) => s.offHand);
  const activeGizmo = useMeleeStore((s) => s.activeGizmo);
  const setActiveGizmo = useMeleeStore((s) => s.setActiveGizmo);
  const setPalmPos = useMeleeStore((s) => s.setPalmPos);
  const setFingerPos = useMeleeStore((s) => s.setFingerPos);

  const guardY = params.gripLength * 0.5;
  const bladeSocketY = guardY + (params.guardStyle === 'none' ? 0.008 : params.guardHeight);
  const pommelY = -params.gripLength * 0.5;

  return (
    <group name="khr_melee_grip_rig">
      <GripBoneLines hand={primaryHand} color="#fbbf24" />
      {handedness === '2H' && <GripBoneLines hand={offHand} color="#22d3ee" />}

      {/* #38bdf8 0.20-opacity ghost socket snap previews on modular sockets */}
      {sourceMode === 'kolmo' && (
        <group name="khr_melee_socket_previews">
          <mesh position={[0, guardY, 0]} rotation={[Math.PI / 2, 0, 0]} name="Ghost_Socket_Guard">
            <torusGeometry args={[params.gripRadius * 1.45, 0.0035, 6, 16]} />
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
          </mesh>
          {params.guardStyle === 'none' && (
            <mesh position={[0, guardY + params.guardHeight * 0.5, 0]} name="Ghost_Vacant_Guard">
              <boxGeometry args={[params.guardDepth, params.guardHeight, params.guardWidth]} />
              <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
            </mesh>
          )}
          <mesh position={[0, bladeSocketY, 0]} rotation={[Math.PI / 2, 0, 0]} name="Ghost_Socket_Blade">
            <torusGeometry args={[params.gripRadius * 1.35, 0.003, 6, 16]} />
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
          </mesh>
          {params.pommelStyle === 'none' && (
            <mesh position={[0, pommelY - params.pommelSize * 0.3, 0]} name="Ghost_Vacant_Pommel">
              <cylinderGeometry args={[params.pommelSize, params.pommelSize * 0.85, params.pommelSize * 0.6, 10]} />
              <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
            </mesh>
          )}
        </group>
      )}
      {handedness === '1H' && (
        <mesh position={offHand.palm} rotation={[Math.PI / 2, 0, 0]} name="Ghost_Socket_Grip_Offhand_L">
          <torusGeometry args={[params.gripRadius * 1.35, 0.003, 6, 16]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
        </mesh>
      )}

      {/* Primary Hand Palm */}
      <GripMarker
        id="primary_palm"
        position={primaryHand.palm}
        color="#f59e0b"
        size={0.014}
        isActive={activeGizmo === 'primary_palm'}
        onSelect={() => setActiveGizmo('primary_palm')}
        onMove={(pos) => setPalmPos('primary', pos)}
      />

      {/* Primary Hand Fingers */}
      {FINGER_KEYS.map((fk) => {
        const id = `primary_${fk}` as ActiveGizmoTarget;
        return (
          <GripMarker
            key={id}
            id={id}
            position={primaryHand.fingers[fk]}
            color="#fbbf24"
            size={0.0085}
            isActive={activeGizmo === id}
            onSelect={() => setActiveGizmo(id)}
            onMove={(pos) => setFingerPos('primary', fk, pos)}
          />
        );
      })}

      {/* Off-Hand (2H) */}
      {handedness === '2H' && (
        <>
          <GripMarker
            id="offhand_palm"
            position={offHand.palm}
            color="#06b6d4"
            size={0.014}
            isActive={activeGizmo === 'offhand_palm'}
            onSelect={() => setActiveGizmo('offhand_palm')}
            onMove={(pos) => setPalmPos('offhand', pos)}
          />
          {FINGER_KEYS.map((fk) => {
            const id = `offhand_${fk}` as ActiveGizmoTarget;
            return (
              <GripMarker
                key={id}
                id={id}
                position={offHand.fingers[fk]}
                color="#22d3ee"
                size={0.0085}
                isActive={activeGizmo === id}
                onSelect={() => setActiveGizmo(id)}
                onMove={(pos) => setFingerPos('offhand', fk, pos)}
              />
            );
          })}
        </>
      )}
    </group>
  );
}
