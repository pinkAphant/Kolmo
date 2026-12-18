import type { Vector3 } from "three";

/** Contact-force events report newtons. Latch and crumple thresholds are newton-seconds. */
export function contactImpulseNs(forceN: number, timestepS: number): number {
    if (!(timestepS > 0) || !Number.isFinite(forceN)) return 0;
    return forceN * timestepS;
}

export function impulseMeetsThreshold(forceN: number, timestepS: number, thresholdNs: number): boolean {
    return thresholdNs > 0 && contactImpulseNs(forceN, timestepS) >= thresholdNs;
}

/** Sheet-metal yield for a physical slug. Driving contacts keep the higher vehicle-damage default. */
export const BALLISTIC_CRUMPLE_YIELD_NS = 40;

export const BALLISTIC_UNLATCH_NS = 50;

export const SLUG_LENGTH_M = 0.12;
export const SLUG_RADIUS_M = 0.02;
export const SLUG_SPEED_MS = 120;
export const SLUG_MASS_KG = 1.2;

const GLASS_NAME = /^(windshield|window_)/i;
const GLASS_WORD = /glass/i;

export function isGlassSurface(name: string | null | undefined, userData?: object | null): boolean {
    if (userData && typeof userData === "object" && (userData as { kolmoGlass?: unknown }).kolmoGlass === true) return true;
    if (!name) return false;
    return GLASS_NAME.test(name) || GLASS_WORD.test(name);
}

/** First hit cracks. The next hit shatters. */
export function glassShouldShatter(priorCracks: number): boolean {
    return priorCracks >= 1;
}

export interface Quat {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly w: number;
}

export interface Axis3 {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

const scratch = {
    fa: { x: 0, y: 0, z: 0, w: 1 },
    fb: { x: 0, y: 0, z: 0, w: 1 },
    dq: { x: 0, y: 0, z: 0, w: 1 },
};

function quatMul(a: Quat, b: Quat, out: { x: number; y: number; z: number; w: number }): void {
    const ax = a.x, ay = a.y, az = a.z, aw = a.w;
    const bx = b.x, by = b.y, bz = b.z, bw = b.w;
    out.x = aw * bx + ax * bw + ay * bz - az * by;
    out.y = aw * by - ax * bz + ay * bw + az * bx;
    out.z = aw * bz + ax * by - ay * bx + az * bw;
    out.w = aw * bw - ax * bx - ay * by - az * bz;
}

function quatInv(q: Quat, out: { x: number; y: number; z: number; w: number }): void {
    out.x = -q.x;
    out.y = -q.y;
    out.z = -q.z;
    out.w = q.w;
}

/** Unit revolute axis in the joint frame. `link.axis` is the free glTF axis index (Y = 1, or 4 when angular). */
export function jointFrameAxis(axisIndex: number | undefined, out: { set(x: number, y: number, z: number): void } | Vector3): Axis3 {
    const index = ((axisIndex ?? 1) % 3 + 3) % 3;
    const axis = { x: index === 0 ? 1 : 0, y: index === 1 ? 1 : 0, z: index === 2 ? 1 : 0 };
    out.set(axis.x, axis.y, axis.z);
    return axis;
}

/**
 * Signed twist of Δq = (qA · fA)⁻¹ (qB · fB) about `axis`.
 * `axis` is a unit vector in that joint frame.
 */
export function relativeJointTwist(qA: Quat, fA: Quat, qB: Quat, fB: Quat, axis: Axis3): number {
    quatMul(qA, fA, scratch.fa);
    quatMul(qB, fB, scratch.fb);
    quatInv(scratch.fa, scratch.dq);
    quatMul(scratch.dq, scratch.fb, scratch.dq);
    const dot = scratch.dq.x * axis.x + scratch.dq.y * axis.y + scratch.dq.z * axis.z;
    return 2 * Math.atan2(dot, scratch.dq.w);
}

export function openBound(bounds: readonly [number, number] | undefined): number {
    if (!bounds) return 1.1;
    return Math.abs(bounds[0]) >= Math.abs(bounds[1]) ? bounds[0] : bounds[1];
}

export type DoorPhase = "closed" | "opening" | "closing";

export interface LatchJoint {
    setLimits(min: number, max: number): void;
    configureMotorPosition(targetPos: number, stiffness: number, damping: number): void;
    configureMotorModel(model: number): void;
    body1(): { rotation(): Quat };
    body2(): { rotation(): Quat };
}

export function stepRevoluteLatch(input: {
    joint: LatchJoint;
    phase: DoorPhase;
    axisIndex: number | undefined;
    frameA: Quat;
    frameB: Quat;
    bounds: readonly [number, number] | undefined;
    stiffness: number;
    damping: number;
    motorModel: number;
}): { phase: DoorPhase; angle: number } {
    const min = input.bounds?.[0] ?? 0;
    const max = input.bounds?.[1] ?? min;
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const open = openBound(input.bounds);
    const axis = { x: 0, y: 0, z: 0 };
    jointFrameAxis(input.axisIndex, { set(x, y, z) { axis.x = x; axis.y = y; axis.z = z; } });
    const angle = relativeJointTwist(
        input.joint.body1().rotation(),
        input.frameA,
        input.joint.body2().rotation(),
        input.frameB,
        axis,
    );
    input.joint.configureMotorModel(input.motorModel);
    if (input.phase === "closed") {
        if (Math.abs(angle) < 0.02) {
            input.joint.setLimits(0, 0);
            input.joint.configureMotorPosition(0, 0, 0);
            return { phase: "closed", angle };
        }
        input.joint.setLimits(lo, hi);
        input.joint.configureMotorPosition(0, 0, 0);
        return { phase: "closing", angle };
    }
    if (input.phase === "opening") {
        input.joint.setLimits(lo, hi);
        input.joint.configureMotorPosition(open, input.stiffness, input.damping);
        return { phase: "opening", angle };
    }
    input.joint.setLimits(lo, hi);
    input.joint.configureMotorPosition(0, input.stiffness, input.damping);
    if (Math.abs(angle) < 0.02) {
        input.joint.setLimits(0, 0);
        input.joint.configureMotorPosition(0, 0, 0);
        return { phase: "closed", angle };
    }
    return { phase: "closing", angle };
}
