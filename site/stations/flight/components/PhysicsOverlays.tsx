import React, { useMemo } from 'react';
import * as THREE from 'three';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';

const _cot = new THREE.Vector3();
const _netDir = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _eul = new THREE.Euler();
const _upY = new THREE.Vector3(0, 1, 0);

interface PhysicsOverlaysProps {
  rig: BuiltVehicleRig;
  showPhysicsOverlays: boolean;
  showIkDots: boolean;
  throttlePulse?: boolean;
}

export const PhysicsOverlays: React.FC<PhysicsOverlaysProps> = ({
  rig,
  showPhysicsOverlays,
  showIkDots,
  throttlePulse = false,
}) => {
  const comRadius = Math.max(0.09, Math.min(0.24, rig.chassisBoxSize[0] * 0.08));

  // Compute thrust-weighted Center of Thrust (CoT) + net thrust direction vector
  const cotSummary = useMemo(() => {
    if (rig.thrusters.length === 0) return null;
    let sumT = 0;
    _cot.set(0, 0, 0);
    _netDir.set(0, 0, 0);
    for (const t of rig.thrusters) {
      const w = Math.max(1, t.maxThrust);
      sumT += w;
      _cot.x += t.position[0] * w;
      _cot.y += t.position[1] * w;
      _cot.z += t.position[2] * w;
      _eul.set(t.rotation[0], t.rotation[1], t.rotation[2], 'XYZ');
      _tmpDir.set(0, t.invertThrust ? -1 : 1, 0).applyEuler(_eul);
      _netDir.addScaledVector(_tmpDir, w);
    }
    _cot.divideScalar(sumT);
    const hasNetDir = _netDir.lengthSq() > 1e-4;
    if (hasNetDir) _netDir.normalize();
    const q = hasNetDir ? new THREE.Quaternion().setFromUnitVectors(_upY, _netDir) : new THREE.Quaternion();
    return { pos: [_cot.x, _cot.y, _cot.z] as [number, number, number], quat: q, hasNetDir };
  }, [rig.thrusters]);

  return (
    <>
      {showPhysicsOverlays && (
        <group name="PhysicsOverlays">
          {/* Compound KHR Airframe Colliders */}
          {rig.chassisColliders.map((col) => (
            <mesh key={col.name} position={col.center} rotation={col.rotation ?? [0, 0, 0]}>
              <boxGeometry args={col.size} />
              <meshBasicMaterial color="#4ade80" wireframe transparent opacity={0.42} />
            </mesh>
          ))}

          {/* Center of Mass (Yellow Sphere) */}
          <mesh position={rig.mass.centerOfMass}>
            <sphereGeometry args={[comRadius, 12, 12]} />
            <meshBasicMaterial color="#facc15" wireframe />
          </mesh>

          {/* Center of Thrust (Orange Octahedron + Net Thrust Arrow) */}
          {cotSummary && (
            <group position={cotSummary.pos} quaternion={cotSummary.quat}>
              <mesh>
                <octahedronGeometry args={[comRadius * 0.85, 0]} />
                <meshBasicMaterial color="#f97316" wireframe />
              </mesh>
              {cotSummary.hasNetDir && (
                <mesh position={[0, 0.55, 0]}>
                  <cylinderGeometry args={[0.02, 0.02, 1.1, 6]} />
                  <meshBasicMaterial color="#fb923c" transparent opacity={0.85} />
                </mesh>
              )}
            </group>
          )}

          {/* Aerodynamic Center (Magenta Diamond for winged FLIGHT craft) */}
          {rig.aeroCenter && (
            <mesh position={rig.aeroCenter}>
              <octahedronGeometry args={[comRadius * 1.05, 0]} />
              <meshBasicMaterial color="#e879f9" wireframe />
            </mesh>
          )}

          {/* Landing Gear ShapeCastWheel Cylinders */}
          {rig.wheels.map((w) => {
            const lift = Math.max(0, w.travel - w.sag);
            return (
              <group key={w.name} position={w.position}>
                <mesh rotation={[0, 0, Math.PI / 2]}>
                  <cylinderGeometry args={[w.radius, w.radius, w.width, 12]} />
                  <meshBasicMaterial color="#22d3ee" wireframe />
                </mesh>
                <mesh position={[0, lift * 0.5, 0]}>
                  <cylinderGeometry args={[0.015, 0.015, Math.max(0.05, lift), 6]} />
                  <meshBasicMaterial color="#38bdf8" />
                </mesh>
              </group>
            );
          })}

          {/* Per-Thruster Thrust Direction Vectors (Cyan = Spinning Propeller, Orange = Static Booster Nozzle) */}
          {rig.thrusters.map((t) => {
            const vecLen = Math.max(0.55, Math.min(2.2, t.maxThrust / 8500));
            const col = t.spinVisual ? '#38bdf8' : '#fb923c';
            return (
              <group key={t.name} position={t.position} rotation={t.rotation}>
                <mesh position={[0, vecLen * 0.5, 0]}>
                  <cylinderGeometry args={[0.022, 0.022, vecLen, 6]} />
                  <meshBasicMaterial color={col} />
                </mesh>
                <mesh position={[0, vecLen + 0.08, 0]}>
                  <coneGeometry args={[0.065, 0.16, 6]} />
                  <meshBasicMaterial color={col} />
                </mesh>
              </group>
            );
          })}
        </group>
      )}

      {/* Build-mode static booster ambient glow (when Spin is off) vs active afterburner plume (when Spin is on) */}
      {rig.thrusters.length > 0 && (
        <group name="BuildThrusterPreview">
          {rig.thrusters.map((t) => {
            if (t.spinVisual) return null;
            const baseR = THREE.MathUtils.clamp(Math.sqrt(t.maxThrust / 28000) * 0.36, 0.06, 0.36);
            const plumeLen = throttlePulse ? Math.max(0.65, Math.min(2.6, t.maxThrust / 4800)) : baseR * 0.8;
            return (
              <group key={`plume_${t.name}`} position={t.position} rotation={t.rotation}>
                {throttlePulse ? (
                  <>
                    <mesh position={[0, -plumeLen * 0.55, 0]} rotation={[Math.PI, 0, 0]}>
                      <coneGeometry args={[baseR * 1.15, plumeLen, 10, 1, true]} />
                      <meshBasicMaterial color="#f97316" transparent opacity={0.55} side={THREE.DoubleSide} />
                    </mesh>
                    <mesh position={[0, -plumeLen * 0.38, 0]} rotation={[Math.PI, 0, 0]}>
                      <coneGeometry args={[baseR * 0.58, plumeLen * 0.68, 8]} />
                      <meshBasicMaterial color="#fef08a" transparent opacity={0.9} />
                    </mesh>
                  </>
                ) : (
                  /* Ambient non-boosting pilot glow in Hangar Build view */
                  <mesh position={[0, -baseR * 0.65, 0]} rotation={[Math.PI / 2, 0, 0]}>
                    <torusGeometry args={[baseR * 0.72, baseR * 0.16, 6, 12]} />
                    <meshBasicMaterial color="#ea580c" transparent opacity={0.72} />
                  </mesh>
                )}
              </group>
            );
          })}
        </group>
      )}

      {rig.vacantSockets && rig.vacantSockets.length > 0 && (
        <group name="VacantSocketGhosts">
          {rig.vacantSockets.map((slot) => (
            <mesh key={`ghost_${slot.name}`} position={slot.position} raycast={() => {}}>
              <boxGeometry args={slot.size} />
              <meshBasicMaterial color="#38bdf8" transparent opacity={0.20} depthWrite={false} />
            </mesh>
          ))}
        </group>
      )}

      {showIkDots && (
        <group name="IkDotsOverlay">
          {rig.ikDots.map((dot) => (
            <mesh key={dot.name} position={dot.position}>
              <sphereGeometry args={[0.048, 10, 10]} />
              <meshBasicMaterial color={dot.color} />
            </mesh>
          ))}
        </group>
      )}
    </>
  );
};
