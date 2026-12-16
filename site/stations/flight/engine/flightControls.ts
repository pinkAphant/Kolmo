import type { VehicleInput } from '@pinkaphant/ecctrl/vehicle';

export type FlightControlMode = 'VELOCITY' | 'POSITION' | 'FLIGHT' | '6DOF';
export type FlightVehicleInput = VehicleInput & {
  throttle?: number;
  strafeLeft?: boolean;
  strafeRight?: boolean;
  ascend?: boolean;
  descend?: boolean;
  boost?: boolean;
};

export type TestPadButton = 'yawLeft' | 'yawRight' | 'brake' | 'boost';
export type FlightKeyControl =
  | 'w'
  | 's'
  | 'a'
  | 'd'
  | 'q'
  | 'e'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'space'
  | 'shift'
  | 'c';

export interface StickAxis {
  x: number;
  y: number;
}

export const ZERO_STICK: Readonly<StickAxis> = { x: 0, y: 0 };

/**
 * Zero-allocation mutable touch flight input shared between the dual-thumb
 * touch overlay and the R3F physics loop (no React re-renders during flight).
 *
 * Mode-2 dual stick convention:
 * - left.y: +1 climb / throttle up, -1 descend / brake
 * - left.x: -1 yaw/steer left, +1 yaw/steer right
 * - right.y: +1 pitch forward / fly forward, -1 pitch back / fly backward
 * - right.x: -1 roll/strafe left, +1 roll/strafe right
 */
export const touchFlightInput = {
  left: { x: 0, y: 0 },
  right: { x: 0, y: 0 },
  boost: false,
  brake: false,
};

export function resetTouchFlightInput(): void {
  touchFlightInput.left.x = 0;
  touchFlightInput.left.y = 0;
  touchFlightInput.right.x = 0;
  touchFlightInput.right.y = 0;
  touchFlightInput.boost = false;
  touchFlightInput.brake = false;
}

const STICK_L: StickAxis = { x: 0, y: 0 };
const STICK_R: StickAxis = { x: 0, y: 0 };
const MOVEMENT_STATE: FlightVehicleInput = {
  joystickL: STICK_L,
  joystickR: STICK_R,
};

/** Explicitly clears ecctrl's persistent absolute-throttle channel on a ground reset. */
export const GROUND_RESET_MOVEMENT: FlightVehicleInput = {
  throttle: undefined,
  throttleUp: false,
  throttleDown: false,
  joystickL: { x: 0, y: 0 },
  joystickR: { x: 0, y: 0 },
};

function writeDeadzoneStick(out: StickAxis, x: number, y: number, dz = 0.08): StickAxis {
  const r = Math.hypot(x, y);
  if (r <= dz) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  const s = (Math.min(1, r) - dz) / ((1 - dz) * r);
  out.x = x * s;
  out.y = y * s;
  return out;
}

/** Resolves a digital axis so opposed inputs cancel instead of double-actuating. */
function exclusive(positive: boolean, negative: boolean): boolean {
  return positive && !negative;
}

export function buildFlightMovement(
  k: Record<FlightKeyControl, boolean>,
  mode: FlightControlMode,
  grounded: boolean,
  stickR: Readonly<StickAxis> = ZERO_STICK,
  buttons: Partial<Record<TestPadButton, boolean>> = {},
  stickL: Readonly<StickAxis> = ZERO_STICK
): FlightVehicleInput {
  const jl = writeDeadzoneStick(STICK_L, stickL.x, stickL.y);
  const jr = writeDeadzoneStick(STICK_R, stickR.x, stickR.y);
  const boostBtn = exclusive(k.shift || Boolean(buttons.boost), k.c || Boolean(buttons.brake));
  const brakeBtn = exclusive(k.c || Boolean(buttons.brake), k.shift || Boolean(buttons.boost));
  const yawLeft = exclusive(k.q || Boolean(buttons.yawLeft), k.e || Boolean(buttons.yawRight));
  const yawRight = exclusive(k.e || Boolean(buttons.yawRight), k.q || Boolean(buttons.yawLeft));

  MOVEMENT_STATE.throttle = undefined;
  MOVEMENT_STATE.joystickL = jl;
  MOVEMENT_STATE.joystickR = jr;
  MOVEMENT_STATE.boost = boostBtn;
  MOVEMENT_STATE.yawLeft = yawLeft;
  MOVEMENT_STATE.yawRight = yawRight;

  if (mode === '6DOF') {
    const forward = exclusive(k.w || jr.y > 0.2, k.s || jr.y < -0.2);
    const backward = exclusive(k.s || jr.y < -0.2, k.w || jr.y > 0.2);
    const strafeLeft = exclusive(k.a || jr.x < -0.2, k.d || jr.x > 0.2);
    const strafeRight = exclusive(k.d || jr.x > 0.2, k.a || jr.x < -0.2);
    const hasHorizontal = forward || backward || strafeLeft || strafeRight;
    const ascendStick = jl.y > 0.2;
    const descendStick = jl.y < -0.2;
    // Keyboard C is descend when used alone. The touch brake remains a distinct
    // command, and neither path can request descend and brake in the same tick.
    const descend = Boolean((k.c || descendStick) && !k.space && !ascendStick && !hasHorizontal);
    const brake = Boolean(buttons.brake && !k.c && !descendStick && !k.space && !ascendStick && !hasHorizontal);
    MOVEMENT_STATE.forward = forward;
    MOVEMENT_STATE.backward = backward;
    MOVEMENT_STATE.steerLeft = false;
    MOVEMENT_STATE.steerRight = false;
    MOVEMENT_STATE.strafeLeft = strafeLeft;
    MOVEMENT_STATE.strafeRight = strafeRight;
    MOVEMENT_STATE.ascend = exclusive(k.space || ascendStick, k.c || descendStick);
    MOVEMENT_STATE.descend = descend;
    MOVEMENT_STATE.brake = brake;
    MOVEMENT_STATE.throttleUp = false;
    MOVEMENT_STATE.throttleDown = false;
    MOVEMENT_STATE.pitchForward = exclusive(k.down, k.up);
    MOVEMENT_STATE.pitchBackward = exclusive(k.up, k.down);
    MOVEMENT_STATE.rollLeft = exclusive(k.left, k.right);
    MOVEMENT_STATE.rollRight = exclusive(k.right, k.left);
    return MOVEMENT_STATE;
  }

  const throttleUp = exclusive(k.space || boostBtn, brakeBtn);
  const throttleDown = exclusive(brakeBtn, k.space || boostBtn);
  const pitchForward = exclusive(k.w || k.down, k.s || k.up);
  const pitchBackward = exclusive(k.s || k.up, k.w || k.down);
  const rollLeft = exclusive(k.a || k.left, k.d || k.right);
  const rollRight = exclusive(k.d || k.right, k.a || k.left);

  MOVEMENT_STATE.strafeLeft = false;
  MOVEMENT_STATE.strafeRight = false;
  MOVEMENT_STATE.ascend = false;
  MOVEMENT_STATE.descend = false;
  MOVEMENT_STATE.throttleUp = throttleUp;
  MOVEMENT_STATE.throttleDown = throttleDown;

  if (mode === 'FLIGHT') {
    MOVEMENT_STATE.forward = grounded && (throttleUp || jl.y > 0.15);
    MOVEMENT_STATE.backward = false;
    MOVEMENT_STATE.steerLeft = grounded && exclusive(k.q || k.a, k.e || k.d);
    MOVEMENT_STATE.steerRight = grounded && exclusive(k.e || k.d, k.q || k.a);
    MOVEMENT_STATE.brake = grounded && (throttleDown || jl.y < -0.2);
    MOVEMENT_STATE.pitchBackward = pitchBackward;
    MOVEMENT_STATE.pitchForward = pitchForward;
    MOVEMENT_STATE.rollLeft = !grounded && rollLeft;
    MOVEMENT_STATE.rollRight = !grounded && rollRight;
    return MOVEMENT_STATE;
  }

  MOVEMENT_STATE.forward = grounded && exclusive(k.w || k.up, k.s || k.down);
  MOVEMENT_STATE.backward = grounded && exclusive(k.s || k.down, k.w || k.up);
  MOVEMENT_STATE.steerLeft = grounded && exclusive(k.a, k.d);
  MOVEMENT_STATE.steerRight = grounded && exclusive(k.d, k.a);
  MOVEMENT_STATE.brake = grounded && (throttleDown || jl.y < -0.25);
  MOVEMENT_STATE.pitchForward = pitchForward;
  MOVEMENT_STATE.pitchBackward = pitchBackward;
  MOVEMENT_STATE.rollLeft = rollLeft;
  MOVEMENT_STATE.rollRight = rollRight;
  return MOVEMENT_STATE;
}
