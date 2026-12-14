import * as THREE from "three";
import type { WaterSurface } from "../water/index.ts";
import { surfaceHeight, type VesselPose } from "./vesselPhysics.ts";
import type { HydroRudderSpec, VesselRig } from "./vessels/types.ts";

const WATER_DENSITY_KG_M3 = 1000;
const STALL_START_RAD = THREE.MathUtils.degToRad(18);
const STALL_END_RAD = THREE.MathUtils.degToRad(34);
const PARASITIC_CD0 = 0.014;
const OSWALD_EFFICIENCY = 0.82;

const _quat = new THREE.Quaternion();
const _invQuat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _rudderLocal = new THREE.Vector3();
const _rudderOffsetWorld = new THREE.Vector3();
const _rudderWorld = new THREE.Vector3();
const _comLocal = new THREE.Vector3();
const _comOffsetWorld = new THREE.Vector3();
const _leverWorld = new THREE.Vector3();
const _angVelWorld = new THREE.Vector3();
const _linVelWorld = new THREE.Vector3();
const _pointVelWorld = new THREE.Vector3();
const _pointVelLocal = new THREE.Vector3();
const _flowDir = new THREE.Vector3();
const _bladeNormal = new THREE.Vector3();
const _liftDir = new THREE.Vector3();
const _forceLocal = new THREE.Vector3();
const _forceWorld = new THREE.Vector3();

export interface RudderRigidBodyLike {
  linvel(): { x: number; y: number; z: number };
  angvel(): { x: number; y: number; z: number };
  applyImpulseAtPoint(
    impulse: { x: number; y: number; z: number },
    point: { x: number; y: number; z: number },
    wakeUp: boolean,
  ): void;
}

export interface HydroRudderStepStats {
  angleDeg: number;
  totalForceNewton: number;
  submersion: number;
}

const _stats: HydroRudderStepStats = {
  angleDeg: 0,
  totalForceNewton: 0,
  submersion: 0,
};

/**
 * Computes 3D finite-span Prandtl lifting-surface lift & drag coefficients
 * with smooth post-stall flat-plate blending across [-pi/2, pi/2].
 */
export function evaluateHydrofoilCoefficients(
  alphaRad: number,
  aspectRatio: number,
): { cl: number; cd: number } {
  const ar = Math.max(0.4, aspectRatio);
  const clSlope = (2 * Math.PI * ar) / (2 + Math.sqrt(4 + ar * ar));
  const absAlpha = Math.abs(alphaRad);

  const linearCl = clSlope * alphaRad;
  const inducedK = 1 / (Math.PI * OSWALD_EFFICIENCY * ar);
  const attachedCd = PARASITIC_CD0 + inducedK * linearCl * linearCl;

  const flatPlateCl = 1.05 * Math.sin(2 * alphaRad);
  const sinA = Math.sin(absAlpha);
  const flatPlateCd = PARASITIC_CD0 + 1.95 * sinA * sinA;

  if (absAlpha <= STALL_START_RAD) {
    return { cl: linearCl, cd: attachedCd };
  }
  if (absAlpha >= STALL_END_RAD) {
    return { cl: flatPlateCl, cd: flatPlateCd };
  }
  const t = (absAlpha - STALL_START_RAD) / (STALL_END_RAD - STALL_START_RAD);
  const smooth = t * t * (3 - 2 * t);
  return {
    cl: THREE.MathUtils.lerp(linearCl, flatPlateCl, smooth),
    cd: THREE.MathUtils.lerp(attachedCd, flatPlateCd, smooth),
  };
}

/**
 * Evaluates local hydrodynamic lift + drag force vector (Newtons, vessel local frame)
 * for a single rudder given vessel-local point velocity and forward propeller thrust.
 */
export function computeSingleRudderLocalForce(
  rudder: HydroRudderSpec,
  steerCmd: number,
  submersion: number,
  pointVelLocalX: number,
  pointVelLocalZ: number,
  forwardThrustN: number,
  outForceLocal: THREE.Vector3,
): number {
  outForceLocal.set(0, 0, 0);
  const clampedSteer = THREE.MathUtils.clamp(steerCmd, -1, 1);
  const sign = rudder.steerSign ?? 1;
  // Positive steerCmd (A / Left) rotates rudder around -Y so trailing edge (-Z) deflects to Port (+X)
  const thetaY = -clampedSteer * rudder.maxDeflectionRad * sign;
  if (submersion <= 0.01) return thetaY;

  const washShare = rudder.propWashShare ?? 0.65;
  const diskArea = Math.max(0.015, rudder.propDiskAreaM2 ?? 0.12);
  const washThrust = Math.max(0, forwardThrustN * washShare);
  const vWash = washThrust > 0 ? Math.sqrt(washThrust / (0.5 * WATER_DENSITY_KG_M3 * diskArea)) : 0;

  // Incoming water velocity relative to rudder blade in vessel-local horizontal plane
  const ux = -pointVelLocalX;
  const uz = -(pointVelLocalZ + vWash);
  const speedSq = ux * ux + uz * uz;
  if (speedSq < 2.5e-3) return thetaY;

  const speed = Math.sqrt(speedSq);
  _flowDir.set(ux / speed, 0, uz / speed);

  // Port-side normal of undeflected chord (1, 0, 0) rotated around +Y by thetaY:
  // x' = cos(thetaY), z' = -sin(thetaY)
  _bladeNormal.set(Math.cos(thetaY), 0, -Math.sin(thetaY));

  const sinAlpha = THREE.MathUtils.clamp(_flowDir.dot(_bladeNormal), -1, 1);
  const alpha = Math.asin(sinAlpha);

  // Lift acts in the plane perpendicular to incoming flow, aligned with _bladeNormal's perpendicular projection
  _liftDir.copy(_bladeNormal).addScaledVector(_flowDir, -sinAlpha);
  const liftLenSq = _liftDir.lengthSq();
  if (liftLenSq > 1e-8) {
    _liftDir.multiplyScalar(1 / Math.sqrt(liftLenSq));
  } else {
    _liftDir.set(-_flowDir.z, 0, _flowDir.x);
  }

  const { cl, cd } = evaluateHydrofoilCoefficients(alpha, rudder.aspectRatio);
  const qArea = 0.5 * WATER_DENSITY_KG_M3 * speedSq * rudder.areaM2 * submersion;

  outForceLocal
    .copy(_liftDir)
    .multiplyScalar(qArea * cl)
    .addScaledVector(_flowDir, qArea * cd);

  return thetaY;
}

/**
 * Steps all physical hydrodynamic rudders on a floating vessel rig over a fixed simulation step `dt`,
 * applying world-space lift & drag impulses at each submerged rudder post with zero allocations.
 */
export function stepHydrodynamicRudders(
  rig: Pick<VesselRig, "rudders" | "mass">,
  body: RudderRigidBodyLike,
  pose: VesselPose,
  surface: WaterSurface,
  clockTime: number,
  steerCmd: number,
  forwardThrustN: number,
  dt: number,
): HydroRudderStepStats {
  _stats.angleDeg = 0;
  _stats.totalForceNewton = 0;
  _stats.submersion = 0;

  const rudders = rig.rudders;
  if (!rudders || rudders.length === 0 || dt <= 0) return _stats;

  _pos.set(pose.position[0], pose.position[1], pose.position[2]);
  _quat.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], pose.rotation[3]);
  _invQuat.copy(_quat).invert();

  _comLocal.set(rig.mass.centerOfMass[0], rig.mass.centerOfMass[1], rig.mass.centerOfMass[2]);
  _comOffsetWorld.copy(_comLocal).applyQuaternion(_quat);

  const lv = body.linvel();
  const av = body.angvel();
  _linVelWorld.set(lv.x, lv.y, lv.z);
  _angVelWorld.set(av.x, av.y, av.z);

  const perRudderThrust = forwardThrustN / rudders.length;
  const maxForceCap = Math.max(450, rig.mass.massKg * 28);

  let angleSum = 0;
  let subSum = 0;
  let totalForce = 0;

  for (let i = 0; i < rudders.length; i += 1) {
    const rudder = rudders[i]!;
    _rudderLocal.set(rudder.position[0], rudder.position[1], rudder.position[2]);
    _rudderOffsetWorld.copy(_rudderLocal).applyQuaternion(_quat);
    _rudderWorld.copy(_pos).add(_rudderOffsetWorld);

    const radius = Math.max(0.08, rudder.submersionRadiusM ?? 0.25);
    const depth = surfaceHeight(surface, _rudderWorld.x, _rudderWorld.z, clockTime) - _rudderWorld.y;
    const submersion = THREE.MathUtils.clamp(0.5 + depth / (2 * radius), 0, 1);
    subSum += submersion;

    _leverWorld.copy(_rudderOffsetWorld).sub(_comOffsetWorld);
    _pointVelWorld.crossVectors(_angVelWorld, _leverWorld).add(_linVelWorld);
    _pointVelLocal.copy(_pointVelWorld).applyQuaternion(_invQuat);

    const thetaY = computeSingleRudderLocalForce(
      rudder,
      steerCmd,
      submersion,
      _pointVelLocal.x,
      _pointVelLocal.z,
      perRudderThrust,
      _forceLocal,
    );
    angleSum += THREE.MathUtils.radToDeg(-thetaY);

    const mag = _forceLocal.length();
    if (mag > 1e-3 && Number.isFinite(mag)) {
      if (mag > maxForceCap) {
        _forceLocal.multiplyScalar(maxForceCap / mag);
      }
      totalForce += _forceLocal.length();
      _forceWorld.copy(_forceLocal).applyQuaternion(_quat).multiplyScalar(dt);
      body.applyImpulseAtPoint(
        { x: _forceWorld.x, y: _forceWorld.y, z: _forceWorld.z },
        { x: _rudderWorld.x, y: _rudderWorld.y, z: _rudderWorld.z },
        false,
      );
    }
  }

  _stats.angleDeg = angleSum / rudders.length;
  _stats.submersion = subSum / rudders.length;
  _stats.totalForceNewton = totalForce;
  return _stats;
}
