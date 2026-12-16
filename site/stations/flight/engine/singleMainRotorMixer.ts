import * as THREE from 'three';
import type { KhrDroneConfig } from 'station-khr3';
import type { KhrVehicleJointsHandle } from 'station-khr3/vehicle';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import type { FlightVehicleInput } from './flightControls';

const installed = new WeakSet<EcctrlVehicleHandle>();
const noop = () => {};

export interface HelicopterFlightState {
  airborne: boolean;
  collective: number;
  tailThrottle: number;
}

export function createHelicopterFlightState(): HelicopterFlightState {
  return {
    airborne: false,
    collective: 0,
    tailThrottle: 0,
  };
}

// Reusable scratch math objects so the 60 Hz physics frame loop allocates zero garbage.
const _quat = new THREE.Quaternion();
const _invQuat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _linVel = new THREE.Vector3();
const _angVel = new THREE.Vector3();
const _angVelLocal = new THREE.Vector3();
const _bodyX = new THREE.Vector3();
const _bodyY = new THREE.Vector3();
const _bodyZ = new THREE.Vector3();
const _upAxis = new THREE.Vector3();
const _worldFwd = new THREE.Vector3();
const _worldLeft = new THREE.Vector3();
const _horizVel = new THREE.Vector3();
const _targetHorizVel = new THREE.Vector3();
const _horizAcc = new THREE.Vector3();
const _targetUp = new THREE.Vector3();
const _tiltErrWorld = new THREE.Vector3();
const _tiltErrLocal = new THREE.Vector3();
const _cyclicTorqueLocal = new THREE.Vector3();
const _cyclicTorqueWorld = new THREE.Vector3();
const _worldThrustDir = new THREE.Vector3();
const _worldThrustPos = new THREE.Vector3();
const _worldTorqueDir = new THREE.Vector3();
const _tailLeverLocal = new THREE.Vector3();
const _dragImpulse = new THREE.Vector3();
const _yawDragTorque = new THREE.Vector3();

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Suppresses EcctrlVehicle's multi-rotor differential-throttle mixer on a conventional
 * single-main-rotor + tail-rotor helicopter so `stepSingleMainRotorHelicopter` owns
 * collective lift, cyclic swashplate attitude control, and tail-rotor anti-torque.
 *
 * `propellersInfo.values()` stays intact so `ThrustPropeller` spin visuals, HUD telemetry,
 * and `flightAcceptance` snapshots remain live and accurate.
 */
export function installSingleMainRotorMixerPolicy(vehicle: EcctrlVehicleHandle): () => void {
  if (installed.has(vehicle)) return noop;
  const propellers = [...vehicle.propellersInfo.values()].map((entry) => entry.current);
  if (propellers.length === 0 || !propellers.some((p) => p.name === 'main_rotor')) {
    return noop;
  }

  installed.add(vehicle);
  const mapObj = vehicle.propellersInfo as unknown as { size?: number };
  Object.defineProperty(mapObj, 'size', {
    get: () => 0,
    configurable: true,
  });

  return () => {
    delete mapObj.size;
    installed.delete(vehicle);
  };
}

export function isSingleMainRotorPolicyInstalled(vehicle: EcctrlVehicleHandle): boolean {
  return installed.has(vehicle);
}

export interface StepHelicopterParams {
  vehicle: EcctrlVehicleHandle;
  joints: KhrVehicleJointsHandle;
  input: FlightVehicleInput;
  config?: Partial<KhrDroneConfig>;
  grounded: boolean;
  dt: number;
  state: HelicopterFlightState;
  propulsionZeroed?: boolean;
}

interface MutablePropellerInfo {
  name?: string;
  enable?: boolean;
  maxThrust?: number;
  torqueRatio?: number;
  finalThrottle: number;
  thrustPos: THREE.Vector3;
  thrustDir: THREE.Vector3;
  torqueDir: THREE.Vector3;
  worldThrustPos: THREE.Vector3;
  worldThrustDir: THREE.Vector3;
  worldTorqueDir: THREE.Vector3;
  thrustImpulse: THREE.Vector3;
  torqueImpulse: THREE.Vector3;
  setThrottle?: (value: number) => void;
}

/**
 * Physics-authentic single-main-rotor helicopter flight controller:
 * - Collective pitch on `main_rotor` controls vertical climb/hover/descent using LIVE total
 *   dynamic mass (chassis + all still-attached articulated bodies) with tilt-angle lift compensation.
 * - Cyclic swashplate applies inertia-scaled, critically-damped pitch & roll torque so W/S/A/D
 *   tilt smoothly into crisp translational flight and release cleanly back into hands-off hover.
 * - `tail_rotor` applies physical side-thrust anti-torque at the tail boom to cancel `main_rotor`
 *   shaft reaction torque plus Q/E yaw rate commands. Disabling `tail_rotor` ([X]) or shooting off
 *   `tail_boom` ([F]) immediately leaves main-rotor shaft torque uncompensated for realistic spin!
 */
export function stepSingleMainRotorHelicopter({
  vehicle,
  joints,
  input,
  config,
  grounded,
  dt,
  state,
  propulsionZeroed = false,
}: StepHelicopterParams): void {
  const body = vehicle.body;
  if (!body || !(dt > 0)) return;

  let main: MutablePropellerInfo | null = null;
  let tail: MutablePropellerInfo | null = null;

  for (const ref of vehicle.propellersInfo.values()) {
    const info = ref.current as unknown as MutablePropellerInfo;
    if (info.name === 'main_rotor') main = info;
    else if (info.name === 'tail_rotor') tail = info;
  }
  if (!main || main.thrustDir.lengthSq() < 0.25) return;

  if (propulsionZeroed || main.enable === false) {
    state.airborne = false;
    state.collective = 0;
    state.tailThrottle = 0;
    main.finalThrottle = 0;
    main.thrustImpulse.set(0, 0, 0);
    main.torqueImpulse.set(0, 0, 0);
    main.setThrottle?.(0);
    if (tail) {
      tail.finalThrottle = 0;
      tail.thrustImpulse.set(0, 0, 0);
      tail.torqueImpulse.set(0, 0, 0);
      tail.setThrottle?.(0);
    }
    return;
  }

  // Read live rigid-body kinematics
  const tPos = body.translation();
  const tRot = body.rotation();
  const tLin = body.linvel();
  const tAng = body.angvel();
  _pos.set(tPos.x, tPos.y, tPos.z);
  _quat.set(tRot.x, tRot.y, tRot.z, tRot.w).normalize();
  _invQuat.copy(_quat).invert();
  _linVel.set(tLin.x, tLin.y, tLin.z);
  _angVel.set(tAng.x, tAng.y, tAng.z);

  _bodyX.set(1, 0, 0).applyQuaternion(_quat);
  _bodyY.set(0, 1, 0).applyQuaternion(_quat);
  _bodyZ.set(0, 0, 1).applyQuaternion(_quat);

  const gMag = vehicle.gravityMag;
  const zeroG = gMag < 0.01;
  if (zeroG) {
    _upAxis.copy(_bodyY);
  } else {
    _upAxis.copy(vehicle.upAxis);
    if (_upAxis.lengthSq() < 1e-6) _upAxis.set(0, 1, 0);
    else _upAxis.normalize();
  }

  // Live total dynamic mass (chassis + all attached articulated bodies) and effective rotational inertia
  let totalMass = body.mass();
  let extraPitchYawInertia = 0;
  for (const name of joints.jointNames) {
    const rt = joints.getJointRuntime(name);
    const partBody = joints.getBody(name);
    if (!partBody || rt?.detached) continue;
    const m = partBody.mass();
    totalMass += m;
    const pt = partBody.translation();
    const dx = pt.x - tPos.x;
    const dz = pt.z - tPos.z;
    extraPitchYawInertia += m * (dx * dx + dz * dz);
  }
  const pInertia = body.principalInertia();
  const IxEff = Math.max(pInertia.x + extraPitchYawInertia * 0.75, totalMass * 0.75);
  const IyEff = Math.max(pInertia.y + extraPitchYawInertia, totalMass * 0.9);
  const IzEff = Math.max(pInertia.z, totalMass * 0.4);

  const tailBoomDetached = joints.getJointRuntime('tail_boom')?.detached === true;
  const tailOperational = Boolean(tail && tail.enable !== false && !tailBoomDetached);

  // Pilot inputs (matching ecctrl VELOCITY convention)
  const throttleIn = clamp(
    (input.throttleUp ? 1 : 0) - (input.throttleDown ? 1 : 0) + (input.joystickL?.y ?? 0),
    -1,
    1
  );
  const yawIn = clamp(
    (input.yawLeft ? 1 : 0) - (input.yawRight ? 1 : 0) - (input.joystickL?.x ?? 0),
    -1,
    1
  );
  const pitchIn = clamp(
    (input.pitchForward ? 1 : 0) - (input.pitchBackward ? 1 : 0) + (input.joystickR?.y ?? 0),
    -1,
    1
  );
  const rollIn = clamp(
    (input.rollRight ? 1 : 0) - (input.rollLeft ? 1 : 0) + (input.joystickR?.x ?? 0),
    -1,
    1
  );

  const maxYawRate = config?.maxYawRate ?? 2.4;
  const maxHorizSpeed = config?.maxHorizSpeed ?? 28;
  const maxVertSpeed = config?.maxVertSpeed ?? 10;
  const maxTiltAngle = clamp(config?.maxTiltAngle ?? 0.45, 0.15, 0.75);
  const airDragFactor = config?.airDragFactor ?? 0.16;
  const tiltP = config?.TILT_P ?? 34;
  const tiltD = config?.TILT_D ?? 11;
  const yawVelP = config?.YAW_VEL_P ?? 5.5;
  const horizVelP = config?.HORIZ_VEL_P ?? 1.5;
  const vertVelP = config?.VERT_VEL_P ?? 2.6;

  // ── 0g Vacuum Mode ──────────────────────────────────────────────────────────
  if (zeroG) {
    const anyInput =
      Math.abs(throttleIn) > 0.01 ||
      Math.abs(pitchIn) > 0.01 ||
      Math.abs(rollIn) > 0.01 ||
      Math.abs(yawIn) > 0.01;
    if (anyInput && body.isSleeping()) body.wakeUp();

    const mainThrottle = clamp(throttleIn, 0, 1);
    state.collective = mainThrottle;
    main.finalThrottle = mainThrottle;
    main.setThrottle?.(mainThrottle > 0.01 ? mainThrottle : 0.12);

    _angVelLocal.copy(_angVel).applyQuaternion(_invQuat);
    const targetPitchRate = pitchIn * 1.8;
    const targetRollRate = rollIn * 2.2;
    _cyclicTorqueLocal.set(
      clamp((targetPitchRate - _angVelLocal.x) * 4.5 * IxEff, -IxEff * 8, IxEff * 8),
      0,
      clamp((targetRollRate - _angVelLocal.z) * 4.5 * IzEff, -IzEff * 10, IzEff * 10)
    );
    _cyclicTorqueWorld.copy(_cyclicTorqueLocal).applyQuaternion(_quat).multiplyScalar(dt);
    if (_cyclicTorqueWorld.lengthSq() > 1e-10) body.applyTorqueImpulse(_cyclicTorqueWorld, false);

    if (mainThrottle > 1e-4) {
      _worldThrustDir.copy(main.thrustDir).applyQuaternion(_quat).normalize();
      _worldThrustPos.copy(main.thrustPos).applyQuaternion(_quat).add(_pos);
      _worldTorqueDir.copy(main.torqueDir).applyQuaternion(_quat).normalize();
      main.worldThrustDir.copy(_worldThrustDir);
      main.worldThrustPos.copy(_worldThrustPos);
      main.worldTorqueDir.copy(_worldTorqueDir);
      const thrustN = (main.maxThrust ?? 0) * mainThrottle;
      main.thrustImpulse.copy(_worldThrustDir).multiplyScalar(thrustN * dt);
      main.torqueImpulse.copy(_worldTorqueDir).multiplyScalar(thrustN * (main.torqueRatio ?? 0) * dt);
      body.applyImpulseAtPoint(main.thrustImpulse, main.worldThrustPos, false);
      body.applyTorqueImpulse(main.torqueImpulse, false);
    } else {
      main.thrustImpulse.set(0, 0, 0);
      main.torqueImpulse.set(0, 0, 0);
    }

    if (tail) {
      if (tailOperational) {
        const mainShaftY =
          main.torqueDir.y * (main.maxThrust ?? 0) * mainThrottle * (main.torqueRatio ?? 0);
        _tailLeverLocal.crossVectors(tail.thrustPos, tail.thrustDir);
        const tailYawPerN = _tailLeverLocal.y + tail.torqueDir.y * (tail.torqueRatio ?? 0);
        const desiredNetYaw = IyEff * yawVelP * (yawIn * maxYawRate - _angVelLocal.y);
        const tailForceN =
          Math.abs(tailYawPerN) > 1e-3
            ? clamp((desiredNetYaw - mainShaftY) / tailYawPerN, -(tail.maxThrust ?? 0) * 0.5, tail.maxThrust ?? 0)
            : 0;
        const absThrottle = clamp(Math.abs(tailForceN) / Math.max(tail.maxThrust ?? 1, 1), 0, 1);
        tail.finalThrottle = absThrottle;
        tail.setThrottle?.(absThrottle > 0.01 ? absThrottle : 0.14);
        if (Math.abs(tailForceN) > 1e-3) {
          _worldThrustDir.copy(tail.thrustDir).applyQuaternion(_quat).normalize();
          _worldThrustPos.copy(tail.thrustPos).applyQuaternion(_quat).add(_pos);
          _worldTorqueDir.copy(tail.torqueDir).applyQuaternion(_quat).normalize();
          tail.worldThrustDir.copy(_worldThrustDir);
          tail.worldThrustPos.copy(_worldThrustPos);
          tail.worldTorqueDir.copy(_worldTorqueDir);
          tail.thrustImpulse.copy(_worldThrustDir).multiplyScalar(tailForceN * dt);
          tail.torqueImpulse.copy(_worldTorqueDir).multiplyScalar(Math.abs(tailForceN) * (tail.torqueRatio ?? 0) * dt);
          body.applyImpulseAtPoint(tail.thrustImpulse, tail.worldThrustPos, false);
          body.applyTorqueImpulse(tail.torqueImpulse, false);
        } else {
          tail.thrustImpulse.set(0, 0, 0);
          tail.torqueImpulse.set(0, 0, 0);
        }
      } else {
        tail.finalThrottle = 0;
        tail.thrustImpulse.set(0, 0, 0);
        tail.torqueImpulse.set(0, 0, 0);
        tail.setThrottle?.(0);
      }
    }
    return;
  }

  // ── 1g Atmospheric Mode ─────────────────────────────────────────────────────
  const vertVel = _linVel.dot(_upAxis);
  if (throttleIn > 0.05) {
    state.airborne = true;
  } else if (grounded && throttleIn < -0.05 && vertVel <= 0.45) {
    state.airborne = false;
  } else if (!grounded && _pos.y > 1.35) {
    state.airborne = true;
  }

  // Calm ground idle on skids before takeoff (or after touchdown with C held)
  if (!state.airborne) {
    state.collective = 0;
    state.tailThrottle = 0;
    main.finalThrottle = 0;
    main.thrustImpulse.set(0, 0, 0);
    main.torqueImpulse.set(0, 0, 0);
    main.setThrottle?.(0.24);
    if (tail) {
      tail.finalThrottle = 0;
      tail.thrustImpulse.set(0, 0, 0);
      tail.torqueImpulse.set(0, 0, 0);
      tail.setThrottle?.(tailOperational ? 0.28 : 0);
    }
    return;
  }

  if (body.isSleeping()) body.wakeUp();

  // 1. Collective lift (total dynamic weight + vertical speed control + bank/pitch lift compensation)
  const weight = totalMass * gMag;
  const cosTilt = clamp(_bodyY.dot(_upAxis), 0.48, 1.0);
  const targetVertVel = throttleIn >= 0 ? throttleIn * maxVertSpeed : throttleIn * maxVertSpeed * 0.72;
  const vertAccCmd = clamp((targetVertVel - vertVel) * vertVelP, -gMag * 0.85, gMag * 1.45);
  const desiredLiftN = Math.max(0, (weight + totalMass * vertAccCmd) / cosTilt);
  const rawCollective = clamp(desiredLiftN / Math.max(main.maxThrust ?? 1, 1), 0.14, 1.0);
  const spoolAlpha = 1 - Math.exp(-22 * dt);
  state.collective += (rawCollective - state.collective) * spoolAlpha;
  const mainThrottle = state.collective;

  // 2. Apply REAL Main Rotor thrust impulse at rotor mast hub + shaft reaction torque
  const mainThrustN = (main.maxThrust ?? 0) * mainThrottle;
  const mainReactionTorqueMag = mainThrustN * (main.torqueRatio ?? 0);
  _worldThrustDir.copy(main.thrustDir).applyQuaternion(_quat).normalize();
  _worldThrustPos.copy(main.thrustPos).applyQuaternion(_quat).add(_pos);
  _worldTorqueDir.copy(main.torqueDir).applyQuaternion(_quat).normalize();
  main.worldThrustDir.copy(_worldThrustDir);
  main.worldThrustPos.copy(_worldThrustPos);
  main.worldTorqueDir.copy(_worldTorqueDir);
  main.finalThrottle = mainThrottle;
  main.setThrottle?.(Math.max(0.32, mainThrottle));
  main.thrustImpulse.copy(_worldThrustDir).multiplyScalar(mainThrustN * dt);
  main.torqueImpulse.copy(_worldTorqueDir).multiplyScalar(mainReactionTorqueMag * dt);
  body.applyImpulseAtPoint(main.thrustImpulse, main.worldThrustPos, false);
  body.applyTorqueImpulse(main.torqueImpulse, false);

  // 3. Tail Rotor anti-torque + yaw rate control (or authentic uncompensated spin when tail is out!)
  _angVelLocal.copy(_angVel).applyQuaternion(_invQuat);
  const mainShaftTorqueY = main.torqueDir.y * mainReactionTorqueMag;
  const currYawRate = _angVelLocal.y;
  let tailSideTrimAccX = 0;
  let tailSideTrimAccZ = 0;

  if (tail && tailOperational) {
    _tailLeverLocal.crossVectors(tail.thrustPos, tail.thrustDir);
    const tailYawPerN = _tailLeverLocal.y + tail.torqueDir.y * (tail.torqueRatio ?? 0);
    const targetYawRate = yawIn * maxYawRate;
    const desiredNetYawTorque = IyEff * yawVelP * (targetYawRate - currYawRate);
    const requiredTailYawTorque = desiredNetYawTorque - mainShaftTorqueY;
    const tailMax = tail.maxThrust ?? 1;
    const tailForceN =
      Math.abs(tailYawPerN) > 1e-3
        ? clamp(requiredTailYawTorque / tailYawPerN, -0.45 * tailMax, tailMax)
        : 0;
    const absTailThrottle = clamp(Math.abs(tailForceN) / Math.max(tailMax, 1), 0, 1);
    state.tailThrottle = absTailThrottle;

    _worldThrustDir.copy(tail.thrustDir).applyQuaternion(_quat).normalize();
    _worldThrustPos.copy(tail.thrustPos).applyQuaternion(_quat).add(_pos);
    _worldTorqueDir.copy(tail.torqueDir).applyQuaternion(_quat).normalize();
    tail.worldThrustDir.copy(_worldThrustDir);
    tail.worldThrustPos.copy(_worldThrustPos);
    tail.worldTorqueDir.copy(_worldTorqueDir);
    tail.finalThrottle = absTailThrottle;
    tail.setThrottle?.(Math.max(0.35, absTailThrottle));
    tail.thrustImpulse.copy(_worldThrustDir).multiplyScalar(tailForceN * dt);
    tail.torqueImpulse.copy(_worldTorqueDir).multiplyScalar(Math.abs(tailForceN) * (tail.torqueRatio ?? 0) * dt);
    body.applyImpulseAtPoint(tail.thrustImpulse, tail.worldThrustPos, false);
    body.applyTorqueImpulse(tail.torqueImpulse, false);

    // Feed-forward cyclic lateral trim (cancels real helicopter tail-rotor translating tendency in hover)
    const invMass = 1 / Math.max(totalMass, 1);
    const trimScale = clamp(tailForceN, -tailMax * 0.25, tailMax * 0.25) * invMass;
    tailSideTrimAccX = -_worldThrustDir.x * trimScale;
    tailSideTrimAccZ = -_worldThrustDir.z * trimScale;
  } else {
    state.tailThrottle = 0;
    if (tail) {
      tail.finalThrottle = 0;
      tail.thrustImpulse.set(0, 0, 0);
      tail.torqueImpulse.set(0, 0, 0);
      tail.setThrottle?.(0);
    }
    // Realistic aerodynamic fuselage/fin yaw drag so tail-rotor-out spins dramatically (~200-320 deg/s) without diverging
    _yawDragTorque.copy(_bodyY).multiplyScalar(-currYawRate * IyEff * 0.42 * dt);
    body.applyTorqueImpulse(_yawDragTorque, false);
  }

  // 4. Cyclic Swashplate (velocity-to-tilt outer loop + translating-tendency trim + inertia-scaled PD)
  _worldLeft.copy(_bodyX).projectOnPlane(_upAxis);
  if (_worldLeft.lengthSq() < 1e-6) _worldLeft.set(1, 0, 0);
  else _worldLeft.normalize();

  _worldFwd.copy(_bodyZ).projectOnPlane(_upAxis);
  if (_worldFwd.lengthSq() < 1e-6) _worldFwd.set(0, 0, 1);
  else _worldFwd.normalize();

  _horizVel.copy(_linVel).addScaledVector(_upAxis, -vertVel);
  _targetHorizVel
    .set(0, 0, 0)
    .addScaledVector(_worldFwd, pitchIn * maxHorizSpeed)
    .addScaledVector(_worldLeft, -rollIn * maxHorizSpeed);

  const maxHorizAcc = gMag * Math.tan(maxTiltAngle);
  _horizAcc
    .subVectors(_targetHorizVel, _horizVel)
    .multiplyScalar(horizVelP)
    .add(_dragImpulse.set(tailSideTrimAccX, 0, tailSideTrimAccZ).projectOnPlane(_upAxis))
    .clampLength(0, maxHorizAcc);

  _targetUp.copy(_upAxis).multiplyScalar(gMag).add(_horizAcc).normalize();

  _tiltErrWorld.crossVectors(_bodyY, _targetUp);
  // Ensure clean self-righting if ever knocked past 90 deg by a Kinetic Slug impact
  if (_bodyY.dot(_targetUp) < 0) {
    if (_tiltErrWorld.lengthSq() > 1e-6) _tiltErrWorld.normalize();
    else _tiltErrWorld.copy(_worldLeft);
  }

  _tiltErrLocal.copy(_tiltErrWorld).applyQuaternion(_invQuat);

  const alphaPitch = tiltP * _tiltErrLocal.x - tiltD * _angVelLocal.x;
  const alphaRoll = tiltP * 1.15 * _tiltErrLocal.z - tiltD * 1.1 * _angVelLocal.z;
  const cyclicAuthority = clamp(0.55 + 0.45 * mainThrottle, 0.55, 1.0);
  const maxPitchTorque = IxEff * 12 * cyclicAuthority;
  const maxRollTorque = IzEff * 15 * cyclicAuthority;

  _cyclicTorqueLocal.set(
    clamp(alphaPitch * IxEff, -maxPitchTorque, maxPitchTorque),
    0,
    clamp(alphaRoll * IzEff, -maxRollTorque, maxRollTorque)
  );
  _cyclicTorqueWorld.copy(_cyclicTorqueLocal).applyQuaternion(_quat).multiplyScalar(dt);
  body.applyTorqueImpulse(_cyclicTorqueWorld, false);

  // 5. Fuselage aerodynamic drag
  _dragImpulse.copy(_linVel).multiplyScalar(-airDragFactor * totalMass * dt);
  body.applyImpulse(_dragImpulse, false);
}
