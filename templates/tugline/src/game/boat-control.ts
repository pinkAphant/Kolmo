import { BOAT } from "./constants.js";

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

export interface Quat {
    x: number;
    y: number;
    z: number;
    w: number;
}

/** What the helm needs of a body. Rapier's `RigidBody` satisfies it, so the tests drive a real Rapier body. */
export interface DrivableBody {
    rotation(): Quat;
    linvel(): Vec3;
    angvel(): Vec3;
    mass(): number;
    principalInertia(): Vec3;
    applyImpulse(impulse: Vec3, wakeUp: boolean): void;
    applyTorqueImpulse(torque: Vec3, wakeUp: boolean): void;
}

/** throttle: +1 full ahead, -1 full astern. steer: +1 hard to starboard (right), -1 hard to port. */
export interface DriveInput {
    throttle: number;
    steer: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * The hull's forward direction on the water plane (unit length, y = 0) and its starboard side. Forward is -Z in the
 * hull's frame. A hull standing on its end has no heading on the plane and gets the world's -Z.
 */
export function planeHeading(q: Quat, out: { fx: number; fz: number; rx: number; rz: number }): void {
    // (0, 0, -1) rotated by q, x and z parts
    let fx = -2 * (q.x * q.z + q.y * q.w);
    let fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const len = Math.hypot(fx, fz);
    if (len < 1e-6) {
        fx = 0;
        fz = -1;
    } else {
        fx /= len;
        fz /= len;
    }
    out.fx = fx;
    out.fz = fz;
    // starboard is forward x up
    out.rx = -fz;
    out.rz = fx;
}

/** How much of the helm's grip the hull has: nothing when it is clear of the water, all of it from a third submerged. */
export function wetGrip(submergedFraction: number): number {
    return clamp(submergedFraction / 0.3, 0, 1);
}

/** The yaw rate the helm asks for at full lock, rad/s: tighter when slow, gentler at speed. */
export function yawRateAt(speed: number): number {
    const t = clamp(speed / BOAT.yawFastSpeed, 0, 1);
    return BOAT.yawRate + (BOAT.yawRateFast - BOAT.yawRate) * t;
}

const heading = { fx: 0, fz: -1, rx: 1, rz: 0 };

/** Rotates v by q (or by q's inverse), into `out`. `out` may be `v`. */
export function rotateByQuat(q: Quat, v: Vec3, inverse: boolean, out: Vec3): Vec3 {
    const qx = inverse ? -q.x : q.x;
    const qy = inverse ? -q.y : q.y;
    const qz = inverse ? -q.z : q.z;
    const vx = v.x;
    const vy = v.y;
    const vz = v.z;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    out.x = vx + q.w * tx + (qy * tz - qz * ty);
    out.y = vy + q.w * ty + (qz * tx - qx * tz);
    out.z = vz + q.w * tz + (qx * ty - qy * tx);
    return out;
}

const spin: Vec3 = { x: 0, y: 0, z: 0 };
const damp: Vec3 = { x: 0, y: 0, z: 0 };
const linearImpulse: Vec3 = { x: 0, y: 0, z: 0 };
const yawImpulse: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * One step of the helm, called before the world steps: thrust along the heading, a yaw torque that chases the asked-for
 * yaw rate, and the keel's grip on sideways motion. All three are impulses of this step, scaled by `grip` (0 to 1, how
 * much of the hull is in the water), so a hull flung clear of a wave cannot push, steer or grip.
 */
export function driveBoat(body: DrivableBody, input: DriveInput, grip: number, dt: number): void {
    const throttle = clamp(input.throttle, -1, 1);
    const steer = clamp(input.steer, -1, 1);
    const g = clamp(grip, 0, 1);
    planeHeading(body.rotation(), heading);
    const v = body.linvel();
    const speed = Math.hypot(v.x, v.z);

    // thrust
    const push = (throttle >= 0 ? BOAT.thrust : BOAT.reverseThrust) * throttle * g * dt;
    // keel: the sideways part of the velocity, bled off exponentially
    const lateral = v.x * heading.rx + v.z * heading.rz;
    const keel = -body.mass() * lateral * (1 - Math.exp(-BOAT.keel * dt)) * g;
    linearImpulse.x = heading.fx * push + heading.rx * keel;
    linearImpulse.y = 0;
    linearImpulse.z = heading.fz * push + heading.rz * keel;
    body.applyImpulse(linearImpulse, true);

    // helm: turning to starboard is a negative rotation about +Y
    const inertia = body.principalInertia().y;
    const wanted = -steer * yawRateAt(speed);
    const error = wanted - body.angvel().y;
    const alpha = clamp(BOAT.yawGain * error, -BOAT.yawGain * 2, BOAT.yawGain * 2);
    yawImpulse.x = 0;
    yawImpulse.y = inertia * alpha * g * dt;
    yawImpulse.z = 0;
    body.applyTorqueImpulse(yawImpulse, true);

    // roll and pitch damping, in the hull's frame where each axis has its own inertia: the bilge keels of a small boat
    const q = body.rotation();
    const principal = body.principalInertia();
    rotateByQuat(q, body.angvel(), true, spin);
    const bleed = 1 - Math.exp(-BOAT.tiltDamping * dt);
    damp.x = -principal.x * spin.x * bleed * g;
    damp.y = 0;
    damp.z = -principal.z * spin.z * bleed * g;
    rotateByQuat(q, damp, false, damp);
    body.applyTorqueImpulse(damp, true);
}
