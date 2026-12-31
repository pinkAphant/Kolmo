import type { MeleeVec3 } from './types.ts';

export interface ChainSample {
  position: MeleeVec3;
  tangent: MeleeVec3;
  angleX: number;
  pitch: number;
}

export interface ChainPointSample {
  position: MeleeVec3;
  tangent: MeleeVec3;
  angleX: number;
  perimeter: number;
}

/** Tangent at the link's current position, preventing stale drive forces around sprockets. */
export function getChainDriveTangent(
  position: MeleeVec3,
  straightLength: number,
  radius: number,
): MeleeVec3 {
  const half = Math.max(0.05, straightLength) * 0.5;
  const r = Math.max(0.005, radius);
  const y = position[1];
  const z = position[2];
  if (y > half) {
    const radialY = y - half;
    const magnitude = Math.hypot(radialY, z) || r;
    return [0, z / magnitude, -radialY / magnitude];
  }
  if (y < -half) {
    const radialY = y + half;
    const magnitude = Math.hypot(radialY, z) || r;
    return [0, z / magnitude, -radialY / magnitude];
  }
  return [0, z >= 0 ? 1 : -1, 0];
}

export interface ChainServoMotion {
  linear: MeleeVec3;
  angularX: number;
}

/** Velocity-servo target for dynamic links, including rotation around sprocket arcs. */
export function getChainServoMotion(
  position: MeleeVec3,
  speed: number,
  straightLength: number,
  radius: number,
): ChainServoMotion {
  const half = Math.max(0.05, straightLength) * 0.5;
  const r = Math.max(0.005, radius);
  const tangent = getChainDriveTangent(position, straightLength, r);
  return {
    linear: [0, tangent[1] * speed, tangent[2] * speed],
    angularX: Math.abs(position[1]) > half ? -speed / r : 0,
  };
}

/** Radial guide-rail impulse: stabilizes the track while preserving tangential circulation. */
export function getChainGuideCorrection(
  position: MeleeVec3,
  velocity: MeleeVec3,
  straightLength: number,
  radius: number,
): MeleeVec3 {
  const half = Math.max(0.05, straightLength) * 0.5;
  const r = Math.max(0.005, radius);
  const y = position[1];
  const z = position[2];
  const stiffness = 0.08;
  const damping = 0.004;
  const clamp = (value: number) => Math.max(-0.02, Math.min(0.02, value));

  if (Math.abs(y) > half) {
    const radialY = y - Math.sign(y) * half;
    const magnitude = Math.hypot(radialY, z) || r;
    const normalY = radialY / magnitude;
    const normalZ = z / magnitude;
    const radialVelocity = velocity[1] * normalY + velocity[2] * normalZ;
    const impulse = clamp(-(magnitude - r) * stiffness - radialVelocity * damping);
    if (impulse === 0) return [0, 0, 0];
    return [0, normalY * impulse, normalZ * impulse];
  }

  const sign = z >= 0 ? 1 : -1;
  const radialVelocity = velocity[2] * sign;
  const impulse = clamp(-(Math.abs(z) - r) * stiffness - radialVelocity * damping);
  if (impulse === 0) return [0, 0, 0];
  return [0, 0, sign * impulse];
}

/** Evaluates position, unit tangent, and X-rotation at arc-length `distance` around a YZ-plane capsule centered at Y=0. */
export function sampleChainPointAtDistance(
  distance: number,
  straightLength: number,
  radius: number,
): ChainPointSample {
  const straight = Math.max(0.05, straightLength);
  const r = Math.max(0.005, radius);
  const half = straight * 0.5;
  const arc = Math.PI * r;
  const perimeter = straight * 2 + arc * 2;
  let remaining = ((distance % perimeter) + perimeter) % perimeter;

  let y = 0;
  let z = 0;
  let dy = 0;
  let dz = 0;

  if (remaining < straight) {
    y = -half + remaining;
    z = r;
    dy = 1;
  } else if ((remaining -= straight) < arc) {
    const angle = remaining / r;
    y = half + Math.sin(angle) * r;
    z = Math.cos(angle) * r;
    dy = Math.cos(angle);
    dz = -Math.sin(angle);
  } else if ((remaining -= arc) < straight) {
    y = half - remaining;
    z = -r;
    dy = -1;
  } else {
    remaining -= straight;
    const angle = remaining / r;
    y = -half - Math.sin(angle) * r;
    z = -Math.cos(angle) * r;
    dy = -Math.cos(angle);
    dz = Math.sin(angle);
  }

  const magnitude = Math.hypot(dy, dz) || 1;
  const tangent: MeleeVec3 = [0, dy / magnitude, dz / magnitude];
  return {
    position: [0, y, z],
    tangent,
    angleX: Math.atan2(tangent[2], tangent[1]),
    perimeter,
  };
}

/** Equal-arc-length samples around a capsule in the YZ plane, centered at Y=0. */
export function sampleChainPath(
  count: number,
  straightLength: number,
  radius: number,
): ChainSample[] {
  const sampleCount = Math.max(4, Math.round(count));
  const straight = Math.max(0.05, straightLength);
  const r = Math.max(0.005, radius);
  const perimeter = straight * 2 + Math.PI * r * 2;
  const pitch = perimeter / sampleCount;

  return Array.from({ length: sampleCount }, (_, index) => {
    const sample = sampleChainPointAtDistance(index * pitch, straight, r);
    return {
      position: sample.position,
      tangent: sample.tangent,
      angleX: sample.angleX,
      pitch,
    };
  });
}
