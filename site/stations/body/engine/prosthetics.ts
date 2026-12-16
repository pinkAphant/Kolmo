import * as THREE from 'three';
import {
  ArmProstheticId,
  LegProstheticId,
  RagdollSegmentId,
} from '../types/bodySchema';
import { ComputedBodyMetrics } from './anthropometrics';

export type AddBodyPartFn = (
  bone: THREE.Bone,
  ragdollId: RagdollSegmentId,
  rawGeo: THREE.BufferGeometry,
  matIdx: number,
  localOffset?: [number, number, number],
  localRot?: [number, number, number]
) => void;

/**
 * Builds 100% rigid, zero-rubber-stretch faceted geometry for prosthetic arms:
 * - `bionic-hand`: Carbon forearm socket, machined titanium wrist ring, articulated mechanical palm & digit housing
 * - `robot-pincher`: Carbon socket, titanium forearm pylon, rotating collar, and dual opposing mechanical pincher jaws
 */
export function buildProstheticArmParts(
  kind: Exclude<ArmProstheticId, 'standard'>,
  lowerArm: THREE.Bone,
  hand: THREE.Bone,
  foreId: RagdollSegmentId,
  m: ComputedBodyMetrics,
  s: number,
  r: number,
  addPart: AddBodyPartFn
): void {
  // Elbow mechanical coupler + carbon-fiber socket
  addPart(lowerArm, foreId, new THREE.CylinderGeometry(0.044 * r, 0.042 * r, 0.045 * s, 8), 2, [0, -0.015 * s, 0]);
  addPart(lowerArm, foreId, new THREE.CylinderGeometry(0.042 * r, 0.032 * r, m.lowerArmLen * 0.52, 8), 1, [0, -m.lowerArmLen * 0.3, 0]);

  if (kind === 'bionic-hand') {
    // Brushed titanium wrist actuator + glowing myoelectric status ring
    addPart(lowerArm, foreId, new THREE.CylinderGeometry(0.026 * r, 0.028 * r, m.lowerArmLen * 0.38, 8), 2, [0, -m.lowerArmLen * 0.74, 0]);
    addPart(lowerArm, foreId, new THREE.CylinderGeometry(0.032 * r, 0.032 * r, 0.016 * s, 8), 3, [0, -m.lowerArmLen * 0.92, 0]);
    // Rigid bionic palm + mechanical knuckle bar + thumb/finger housings (zero rubber stretch)
    addPart(hand, foreId, new THREE.BoxGeometry(0.03 * r, 0.068 * s, 0.072 * s), 2, [0, -0.034 * s, 0.004 * s]);
    addPart(hand, foreId, new THREE.BoxGeometry(0.034 * r, 0.016 * s, 0.076 * s), 3, [0, -0.068 * s, 0.004 * s]);
    // 4 crisp articulated mechanical finger tips + opposable thumb housing
    for (let i = 0; i < 4; i++) {
      const zOff = (0.024 - i * 0.015) * s;
      addPart(hand, foreId, new THREE.BoxGeometry(0.014 * r, 0.048 * s, 0.011 * s), 1, [0, -0.098 * s, zOff], [0, 0, 0]);
    }
    addPart(hand, foreId, new THREE.BoxGeometry(0.014 * r, 0.042 * s, 0.014 * s), 2, [0, -0.042 * s, 0.044 * s], [-0.45, 0, 0]);
  } else {
    // robot-pincher: exposed titanium forearm rod + rotary wrist turret + dual opposing pincher claws
    addPart(lowerArm, foreId, new THREE.CylinderGeometry(0.017 * r, 0.017 * r, m.lowerArmLen * 0.45, 8), 2, [0, -m.lowerArmLen * 0.74, 0]);
    addPart(hand, foreId, new THREE.CylinderGeometry(0.03 * r, 0.026 * r, 0.028 * s, 8), 2, [0, -0.012 * s, 0]);
    // Pivot knuckle block
    addPart(hand, foreId, new THREE.BoxGeometry(0.026 * r, 0.022 * s, 0.048 * s), 3, [0, -0.032 * s, 0]);
    // Upper/front jaw (angled inward at tip like a Hosmer/industrial split-hook pincher)
    addPart(hand, foreId, new THREE.BoxGeometry(0.014 * r, 0.058 * s, 0.012 * s), 2, [0, -0.064 * s, 0.024 * s], [-0.28, 0, 0]);
    addPart(hand, foreId, new THREE.BoxGeometry(0.013 * r, 0.042 * s, 0.011 * s), 3, [0, -0.102 * s, 0.022 * s], [0.42, 0, 0]);
    // Lower/rear jaw
    addPart(hand, foreId, new THREE.BoxGeometry(0.014 * r, 0.058 * s, 0.012 * s), 2, [0, -0.064 * s, -0.024 * s], [0.28, 0, 0]);
    addPart(hand, foreId, new THREE.BoxGeometry(0.013 * r, 0.042 * s, 0.011 * s), 3, [0, -0.102 * s, -0.022 * s], [-0.42, 0, 0]);
  }
}

/**
 * Builds 100% rigid faceted geometry for prosthetic legs:
 * - `running-blade`: Carbon-fiber socket + titanium clamp + swept J-curve carbon-fiber leaf spring (Össur Cheetah style)
 * - `titanium-prosthetic`: Microprocessor hydraulic knee unit + exposed CNC titanium pylon + low-profile carbon foot
 * - `peg-leg`: Padded carbon/leather knee cup + turned faceted peg shaft + brass collar + high-grip rubber ferrule
 */
export function buildProstheticLegParts(
  kind: Exclude<LegProstheticId, 'standard'>,
  shank: THREE.Bone,
  foot: THREE.Bone,
  shankId: RagdollSegmentId,
  footId: RagdollSegmentId,
  m: ComputedBodyMetrics,
  s: number,
  r: number,
  addPart: AddBodyPartFn
): void {
  const totalDrop = m.shankLen + m.footHeight;

  if (kind === 'running-blade') {
    // Residual carbon socket + anodized clamp bracket
    addPart(shank, shankId, new THREE.CylinderGeometry(0.054 * r, 0.04 * r, m.shankLen * 0.34, 8), 1, [0, -m.shankLen * 0.16, 0]);
    addPart(shank, shankId, new THREE.BoxGeometry(0.042 * r, 0.048 * s, 0.052 * s), 2, [0, -m.shankLen * 0.36, -0.01 * s]);
    // Swept J-Curve Carbon-Fiber Leaf Spring (5 rigid faceted segments forming a true C/J spring arc)
    const segs: Array<{ y: number; z: number; len: number; rx: number; mat: number }> = [
      { y: -m.shankLen * 0.50, z: -0.036 * s, len: 0.12 * s, rx: 0.36, mat: 1 },
      { y: -m.shankLen * 0.72, z: -0.068 * s, len: 0.13 * s, rx: 0.12, mat: 1 },
      { y: -m.shankLen * 0.92, z: -0.058 * s, len: 0.11 * s, rx: -0.45, mat: 1 },
      { y: -totalDrop + 0.032 * s, z: -0.008 * s, len: 0.105 * s, rx: -1.18, mat: 1 },
      { y: -totalDrop + 0.014 * s, z: 0.088 * s, len: 0.115 * s, rx: -1.48, mat: 3 }, // High-grip sprint tread tip
    ];
    for (const seg of segs) {
      addPart(
        shank,
        shankId,
        new THREE.BoxGeometry(0.058 * r, seg.len, 0.015 * s),
        seg.mat,
        [0, seg.y, seg.z],
        [seg.rx, 0, 0]
      );
    }
    // Small rubber heel bumper on foot node so Ragdoll_Foot has clean ground contact geometry
    addPart(foot, footId, new THREE.BoxGeometry(0.062 * r, 0.018 * s, 0.11 * s), 3, [0, -m.footHeight + 0.009 * s, 0.082 * s]);
  } else if (kind === 'titanium-prosthetic') {
    // Microprocessor hydraulic knee housing
    addPart(shank, shankId, new THREE.CylinderGeometry(0.05 * r, 0.044 * r, 0.095 * s, 8), 2, [0, -0.04 * s, 0]);
    // Dual hydraulic damper piston rods
    addPart(shank, shankId, new THREE.CylinderGeometry(0.012 * r, 0.012 * r, m.shankLen * 0.32, 6), 3, [0.022 * r, -m.shankLen * 0.28, -0.014 * s]);
    addPart(shank, shankId, new THREE.CylinderGeometry(0.012 * r, 0.012 * r, m.shankLen * 0.32, 6), 3, [-0.022 * r, -m.shankLen * 0.28, -0.014 * s]);
    // Exposed CNC Titanium Pylon tube + ankle pyramid adapter
    addPart(shank, shankId, new THREE.CylinderGeometry(0.02 * r, 0.018 * r, m.shankLen * 0.72, 8), 2, [0, -m.shankLen * 0.62, 0]);
    addPart(shank, shankId, new THREE.BoxGeometry(0.046 * r, 0.036 * s, 0.046 * s), 1, [0, -m.shankLen * 0.96, 0]);
    // Low-profile split carbon-fiber prosthetic foot
    addPart(foot, footId, new THREE.BoxGeometry(0.076 * r, 0.028 * s, m.footLen * 0.92), 1, [0, -m.footHeight + 0.016 * s, m.footLen * 0.22]);
    addPart(foot, footId, new THREE.BoxGeometry(0.08 * r, 0.012 * s, m.footLen * 0.94), 3, [0, -m.footHeight + 0.006 * s, m.footLen * 0.22]);
  } else {
    // peg-leg: padded knee socket cup + brass band + tapered faceted peg shaft + rubber tip ferrule
    addPart(shank, shankId, new THREE.CylinderGeometry(0.056 * r, 0.042 * r, m.shankLen * 0.28, 8), 1, [0, -m.shankLen * 0.12, 0]);
    addPart(shank, shankId, new THREE.CylinderGeometry(0.044 * r, 0.044 * r, 0.024 * s, 8), 3, [0, -m.shankLen * 0.27, 0]);
    addPart(shank, shankId, new THREE.CylinderGeometry(0.032 * r, 0.018 * r, m.shankLen * 0.72 + m.footHeight * 0.65, 8), 0, [0, -m.shankLen * 0.64 - m.footHeight * 0.22, 0]);
    // High-grip rubber/brass end ferrule planted at y = 0
    addPart(foot, footId, new THREE.CylinderGeometry(0.022 * r, 0.025 * r, m.footHeight * 0.7, 8), 2, [0, -m.footHeight * 0.65, 0]);
  }
}

export function countRunningBlades(spec?: { leftLeg: LegProstheticId; rightLeg: LegProstheticId }): number {
  if (!spec) return 0;
  return (spec.leftLeg === 'running-blade' ? 1 : 0) + (spec.rightLeg === 'running-blade' ? 1 : 0);
}
