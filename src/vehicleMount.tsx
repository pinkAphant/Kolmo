import { initializeMotion, updateVehicleMass, letPartsOverlap, isLiveRapierBody } from "@khr3/r3f/assembly";
import { createStore, useStore } from "zustand";
import React, { useCallback, useEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type RAPIER from "@pinkaphant/rapier3d-simd-compat";
import type { UnitImpulseJoint } from "@pinkaphant/rapier3d-simd-compat";
import type { Entity } from "koota";
import {
    RigidBody as RapierRigidBodyComponent,
    CylinderCollider,
    useAfterPhysicsStep,
    useRapier,
    type ContactForcePayload,
    type RapierCollider,
    type RapierRigidBody,
} from "@pinkaphant/react-three-rapier";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    KhrCollider,
    KhrJoint,
    type KhrParsedAsset,
    type KhrParsedBody,
    type KhrParsedJoint,
} from "@khr3/r3f";
import {
    EcctrlVehicle,
    ShapeCastWheel,
    ThrustPropeller,
    type CarConfigType,
    type DroneConfigType,
    type EcctrlVehicleHandle,
    type EcctrlVehicleProps,
    type FlightConfigType,
    type HeliConfigType,
    type ShapeCastWheelProps,
    type ThrustPropellerProps,
    type WaterConfigType,
} from "@pinkaphant/ecctrl/vehicle";
import { readWheelExtras } from "./cad/vehicleGlb.ts";
import { compileVehicleScene } from "./cad/vehicleScene.ts";
import { DEFAULT_SI_WHEEL_DENSITY, wheelJounceLift, roadSuspension } from "@khr3/cad/mechanics";
import { toEcctrlFlightConfig, type KolmoAssetBundle } from "./cad/bundle.ts";
import { assignHandle } from "./playContext.ts";
import { hideColliderOnly } from "./cad/colliderOnly.ts";
import { contactImpulseNs } from "./impact.ts";
import { registerPhysicsVisual, stampDecalOnSubtree } from "./decals.ts";
import { DOOR_ANGLE } from "./ecs/doorTransition.ts";

const ROAD_TORQUE = { points: [{ x: 0, y: 0.72 }, { x: 0.55, y: 1 }, { x: 0.88, y: 0.82 }, { x: 1, y: 0.25 }], samples: 64 };
const DEFAULT_SI_ROAD_CAR_CONFIG: Partial<CarConfigType> = {
    engineHorsepower: 180,
    engineMaxRPM: 6200,
    gearRatios: [3.4, 2.1, 1.48, 1.14, 0.9],
    finalDriveRatio: 3.7,
    engineTorqueCurveData: ROAD_TORQUE,
};
const loader = new GLTFLoader();
const bytesCache = new WeakMap<ArrayBuffer | Uint8Array, Promise<GLTF>>();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _local = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _chassisQuat = new THREE.Quaternion();

// Scratch vectors for zero-GC contact-force & breakaway evaluation
const _contactPt = new THREE.Vector3();
const _contactNrm = new THREE.Vector3();
const _vSelf = new THREE.Vector3();
const _vOther = new THREE.Vector3();
const _vRel = new THREE.Vector3();
const _vTan = new THREE.Vector3();
const _bodyPos = new THREE.Vector3();
const _otherPos = new THREE.Vector3();
const _localStamp = new THREE.Vector3();
const _invPartMat = new THREE.Matrix4();
const _steerSpinAxis = new THREE.Vector3(0, 0, 1);
const _steerSpinQuat = new THREE.Quaternion();

export const SCRATCH_MIN_IMPULSE_NS = 90;
export const DENT_MIN_IMPULSE_NS = 220;
const SCRATCH_MIN_TANGENT_MPS = 1.35;
const STAMP_COOLDOWN_S = 0.06;
const STAMP_MIN_DIST_SQ_M2 = 0.12 * 0.12;
const WHEEL_RAY_CLEAR_DELAY_S = 0.15;

export interface VehicleSeat {
    readonly name: string;
    readonly position: readonly [number, number, number];
}

export interface KolmoVehicleHandle extends EcctrlVehicleHandle {
    asset: KhrParsedAsset;
    /** Visual wheel roots, keyed by authored wheel name, for network telemetry. */
    readonly visualWheelNodes: ReadonlyMap<string, THREE.Group>;
    seats: readonly VehicleSeat[];
    /** SpotLights parented to the rendered chassis body; beams aim along chassis +Z. */
    headlights: readonly THREE.SpotLight[];
    /** Optional steering-wheel / flight-yoke hand IK sockets on the mounted chassis. */
    handSockets?: {
        readonly left: THREE.Object3D | null;
        readonly right: THREE.Object3D | null;
    };
    setDriverDoor(angle: number, latch: boolean): void;
    driverDoorAngle(): number;
    readonly windowNames: readonly string[];
    /** Fraction of authored travel from closed (0) to open (1). Omit the pane name for all windows. */
    setWindowOpen(fraction: number, pane?: string): number;
    chassisVisual: THREE.Object3D;
    driverHandle?:THREE.Object3D|null;
    steeringWheel: THREE.Object3D | null;
    footSockets: { left: THREE.Object3D | null; right: THREE.Object3D | null };
    /** Swing the front door nearest a chassis-local point open, then shut. */
    swingDoor(near: readonly [number, number, number]): void;
}

export interface VehicleMountProps extends Omit<EcctrlVehicleProps, "ref" | "position" | "rotation" | "quaternion" | "carConfig" | "droneConfig" | "heliConfig" | "flightConfig"> {
    readonly src?: string;
    readonly bytes?: ArrayBuffer | Uint8Array;
    readonly asset?: KhrParsedAsset;
    readonly bundle?: KolmoAssetBundle;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly carConfig?: Partial<CarConfigType>;
    readonly droneConfig?: Partial<DroneConfigType>;
    readonly heliConfig?: Partial<HeliConfigType>;
    readonly flightConfig?: Partial<FlightConfigType>;
    readonly vehicleRef?: Ref<KolmoVehicleHandle | null>;
    readonly entityCell?: { current: Entity | null };
    readonly assetCell?: { current: KhrParsedAsset | null };
    readonly density?: number;
    /** Contact settling time in simulated seconds. Direct projectile impacts remain active. */
    readonly damageGraceS?: number;
    readonly workshopCar?:string;
    readonly missingParts?: ReadonlySet<string>;
    readonly onPartBreak?: (part:THREE.Object3D,impulse:number)=>boolean;
    readonly wheelConfig?: Pick<ShapeCastWheelProps, "debug" | "debuggerArrowScale" | "lngFrictionEllipseScale" | "latFrictionEllipseScale" | "groundDetection">;
    readonly propellerConfig?: Pick<ThrustPropellerProps, "debug">;
    readonly disabledPropeller?: string;
}

interface PartBreakawaySpec {
    readonly breakImpulseNs: number;
    readonly latchImpulseNs: number | null;
    readonly role: string;
}

interface PartStampPace {
    lastStampS: number;
    readonly lastLocalPos: THREE.Vector3;
    lastDentImpulseNs: number;
}

interface DetachedFixedSpawn {
    readonly part: KhrParsedBody;
    readonly position: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly linearVelocity: [number, number, number];
    readonly angularVelocity: [number, number, number];
    readonly userData: { ecctrl: { excludeVehicleRay: boolean }; [key: string]: unknown };
}

type PendingDamageOp =
    | { readonly kind: "unlatch"; readonly link: KhrParsedJoint }
    | { readonly kind: "sever-hinged"; readonly link: KhrParsedJoint; readonly part: KhrParsedBody; readonly kick: [number, number, number] }
    | { readonly kind: "detach-fixed"; readonly part: KhrParsedBody; readonly kick: [number, number, number] };

export function parseVehicleGltf(bytes: ArrayBuffer | Uint8Array, parser: GLTFLoader = loader): Promise<GLTF> {
    const cached = bytesCache.get(bytes);
    if (cached) return cached;
    const pending = new Promise<GLTF>((resolve, reject) => {
        parser.parse(bytes instanceof Uint8Array ? bytes.slice().buffer : bytes, "", resolve, reject);
    });
    bytesCache.set(bytes, pending);
    return pending;
}

/** Fresh per-body `userData` with mutable `ecctrl.excludeVehicleRay` so detached parts can re-enable tire run-over after clearing the wheel arch. */
function vehicleRayIgnored(userData: object): { ecctrl: { excludeVehicleRay: boolean }; [key: string]: unknown } {
    const record = userData as { ecctrl?: Record<string, unknown> };
    return { ...userData, ecctrl: { ...record.ecctrl, excludeVehicleRay: true } };
}

function resolveFlightConfig(root: Record<string, unknown> | null, override?: Partial<FlightConfigType>): Partial<FlightConfigType> | undefined {
    const mapped = asRecord(root?.flightConfig) ?? toEcctrlFlightConfig(asRecord(root?.flightTune));
    if (!mapped && !override) return undefined;
    return { ...mapped, ...override };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readPartBreakaway(part: KhrParsedBody, isHinged: boolean): PartBreakawaySpec | null {
    const ud = asRecord(part.object.userData);
    const raw = asRecord(ud?.breakaway);
    if (!raw || typeof raw.breakImpulseNs !== "number" || !(raw.breakImpulseNs > 0)) return null;
    const breakImpulseNs = raw.breakImpulseNs;
    const authoredLatch = typeof raw.latchImpulseNs === "number" && raw.latchImpulseNs > 0 ? raw.latchImpulseNs : null;
    const latchImpulseNs = isHinged ? (authoredLatch ?? breakImpulseNs * 0.45) : null;
    const role = typeof ud?.role === "string" ? ud.role : part.object.name || "";
    return { breakImpulseNs, latchImpulseNs, role };
}

function pickChassis(asset: KhrParsedAsset): KhrParsedBody {
    const named = asRecord(asset.scene.userData.ecctrl)?.chassisNode;
    if (typeof named === "string") {
        const match = asset.bodies.find((body) => body.object.name === named);
        if (match) return match;
    }
    return asset.bodies.find((body) => body.motion && body.motion.isKinematic !== true) ?? asset.bodies[0]!;
}

type WheelTuning = Partial<Pick<ShapeCastWheelProps,
    "groundDetection" | "driveTorqueWeight" | "maxBrakeTorque" | "lowVelThreshold" | "tireGripFactor" | "rollingResistanceCoef"
    | "lngFrictionEllipseScale" | "latFrictionEllipseScale" | "relaxLngRate" | "relaxLatRate" | "minLngRelaxCoeff" | "minLatRelaxCoeff"
    | "lngSlipRatioCurveData" | "latSlipRatioCurveData" | "followPlatform" | "massRatioFallOffCurveData" | "applyCounterMass" | "applyCounterFriction"
    | "rayShapeH" | "wheelModelDensity" | "wheelModelLerpPosRate" | "wheelModelReversRotation">>;
type PropellerTuning = Partial<Pick<ThrustPropellerProps, "torqueRatio" | "boostMultiplier" | "invertThrust" | "invertTorque" | "propellerModelUpdate">>;

interface Anchor {
    readonly name: string;
    readonly object: THREE.Object3D;
    readonly position: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly hub?: THREE.Vector3;
    readonly staticSag?: number;
    readonly radius: number;
    readonly travel: number;
    readonly steer: boolean;
    readonly drive: boolean;
    readonly brake: boolean;
    readonly springK?: number;
    readonly dampingC?: number;
    readonly steerInvert?: boolean;
    readonly driveInvert?: boolean;
    readonly maxThrust?: number;
    /** Authored tuning passed straight to the ecctrl component. Absent fields keep ecctrl's defaults. */
    readonly wheelTuning?: WheelTuning;
    readonly propellerTuning?: PropellerTuning;
    /** Copy of the authored tire at the origin, so the suspension node poses it once. */
    readonly visual?: THREE.Object3D;
}

const WHEEL_NUMBERS = ["driveTorqueWeight", "maxBrakeTorque", "lowVelThreshold", "tireGripFactor", "rollingResistanceCoef",
    "lngFrictionEllipseScale", "latFrictionEllipseScale", "relaxLngRate", "relaxLatRate", "minLngRelaxCoeff", "minLatRelaxCoeff",
    "wheelModelLerpPosRate"] as const;
const WHEEL_BOOLEANS = ["followPlatform", "applyCounterMass", "applyCounterFriction", "wheelModelReversRotation"] as const;
const WHEEL_CURVES = ["lngSlipRatioCurveData", "latSlipRatioCurveData", "massRatioFallOffCurveData"] as const;

function wheelTuning(data: Record<string, unknown>): WheelTuning {
    const out: Record<string, unknown> = {};
    for (const key of WHEEL_NUMBERS) if (typeof data[key] === "number") out[key] = data[key];
    for (const key of WHEEL_BOOLEANS) if (typeof data[key] === "boolean") out[key] = data[key];
    for (const key of WHEEL_CURVES) if (Array.isArray(asRecord(data[key])?.points)) out[key] = data[key];
    if (data.groundDetection === "shapeCast" || data.groundDetection === "rayCast") out.groundDetection = data.groundDetection;
    if (typeof data.width === "number") out.rayShapeH = data.width / 2;
    if (typeof data.wheelDensity === "number") out.wheelModelDensity = data.wheelDensity;
    return out;
}

function propellerTuning(data: Record<string, unknown>): PropellerTuning {
    const out: Record<string, unknown> = {};
    for (const key of ["torqueRatio", "boostMultiplier"]) if (typeof data[key] === "number") out[key] = data[key];
    for (const key of ["invertThrust", "invertTorque"]) if (typeof data[key] === "boolean") out[key] = data[key];
    if (typeof data.spinVisual === "boolean") out.propellerModelUpdate = data.spinVisual;
    return out;
}

function makeLocalVisual(object: THREE.Object3D): THREE.Object3D {
    const visual = object.clone(true);
    visual.position.set(0, 0, 0);
    visual.quaternion.identity();
    visual.visible = true;
    visual.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.visible = true;
        mesh.frustumCulled = false;
    });
    object.visible = false;
    return visual;
}

function readAnchors(asset: KhrParsedAsset, chassis: KhrParsedBody): { wheels: Anchor[]; propellers: Anchor[]; seats: VehicleSeat[] } {
    asset.scene.updateMatrixWorld(true);
    for (const body of asset.bodies) {
        if (body.object !== asset.scene) body.object.updateMatrixWorld(true);
    }
    const wheels: Anchor[] = [];
    const propellers: Anchor[] = [];
    const seats: VehicleSeat[] = [];
    const visited = new Set<THREE.Object3D>();
    const roots: { root: THREE.Object3D; bodyPos: THREE.Vector3; bodyQuat: THREE.Quaternion }[] = [
        { root: asset.scene, bodyPos: new THREE.Vector3(0, 0, 0), bodyQuat: new THREE.Quaternion() },
        ...asset.bodies
            .filter((b) => b.object !== asset.scene)
            .map((b) => ({ root: b.object, bodyPos: b.position, bodyQuat: b.rotation })),
    ];
    const invChassisQuat = chassis.rotation.clone().invert();
    for (const { root, bodyPos, bodyQuat } of roots) {
        root.traverse((object) => {
            if (visited.has(object)) return;
            visited.add(object);
            hideColliderOnly(object);
            const raw = asRecord(object.userData.ecctrl);
            if (!raw) return;
            const data: Record<string, unknown> = raw.radius !== undefined || raw.rayShapeR !== undefined
                ? readWheelExtras(raw).data ?? raw : raw;
            object.getWorldPosition(_local).applyQuaternion(bodyQuat).add(bodyPos);
            _local.sub(chassis.position).applyQuaternion(invChassisQuat);
            object.getWorldQuaternion(_worldQuat).premultiply(bodyQuat).premultiply(invChassisQuat);
            const position: [number, number, number] = [_local.x, _local.y, _local.z];
            const quaternion: [number, number, number, number] = [_worldQuat.x, _worldQuat.y, _worldQuat.z, _worldQuat.w];
            if (typeof data.radius === "number") {
                const travel = typeof data.travel === "number" ? data.travel : 0.12;
                wheels.push({
                    name: object.name || "wheel",
                    object, position, quaternion,
                    hub: _local.clone(), visual: makeLocalVisual(object),
                    staticSag: typeof data.staticSag === "number" ? data.staticSag : undefined,
                    wheelTuning: wheelTuning(data),
                    radius: data.radius,
                    travel,
                    steer: data.steer === true,
                    drive: data.drive === true,
                    brake: data.brake !== false,
                    springK: typeof data.springK === "number" ? data.springK : undefined,
                    dampingC: typeof data.dampingC === "number" ? data.dampingC : undefined,
                    steerInvert: data.steerInvert === true,
                    driveInvert: data.driveInvert === true,
                });
            } else if (typeof data.maxThrust === "number") {
                propellers.push({
                    name: object.name || "propeller",
                    object, position, quaternion,
                    visual: makeLocalVisual(object),
                    radius: 0, travel: 0, steer: false, drive: false, brake: false,
                    maxThrust: data.maxThrust,
                    propellerTuning: propellerTuning(data),
                });
            }
            if (data.seat === true || /seat|Socket_DriverSeat/i.test(object.name)) {
                seats.push({ name: object.name || "seat", position });
            }
        });
    }
    // Imported wheels can specify only hub, travel and dimensions. Supply the
    // same SI defaults as the generator when their spring settings are absent.
    const mass = asset.bodies.reduce((sum, body) => sum + (body.motion?.mass ?? 0), 0);
    const tuned = wheels.map(wheel => {
        const tuning = wheel.wheelTuning!;
        const tireMass = asset.bodies.find(body => body.object === wheel.object)?.motion?.mass;
        if (tireMass && tuning.wheelModelDensity === undefined)
            tuning.wheelModelDensity = tireMass / (Math.PI * wheel.radius ** 2 * 2 * (tuning.rayShapeH ?? 0.15));
        const defaults = mass > 0 && (wheel.springK === undefined || wheel.dampingC === undefined)
            ? roadSuspension(mass, wheels.length, wheel.travel, wheel.travel) : undefined;
        // A generated spring and its mount must use the same static compression.
        const sag = wheel.staticSag ?? (wheel.springK === undefined ? defaults?.staticSag : undefined);
        _local.set(0, wheelJounceLift(wheel.travel, sag), 0)
            .applyQuaternion(_chassisQuat.fromArray(wheel.quaternion))
            .add(wheel.hub!).toArray(wheel.position);
        return { ...wheel, springK: wheel.springK ?? defaults?.springK, dampingC: wheel.dampingC ?? defaults?.dampingC };
    });
    return { wheels: tuned, propellers, seats };
}

/** Parts that move on a joint or carry a breakaway threshold get their own body. ShapeCastWheel nodes are owned by EcctrlVehicle, not Rapier wheel bodies. */
function splitJointed(
    asset: KhrParsedAsset,
    chassis: KhrParsedBody,
    wheelObjects: ReadonlySet<THREE.Object3D>,
): { parts: KhrParsedBody[]; links: KhrParsedJoint[] } {
    const moving = new Set<KhrParsedBody>();
    for (const link of asset.joints) {
        if (wheelObjects.has(link.first.object) || wheelObjects.has(link.second.object)) continue;
        const isBreakableFixed =
            (link.first !== chassis && readPartBreakaway(link.first, false) !== null) ||
            (link.second !== chassis && readPartBreakaway(link.second, false) !== null);
        if (link.axis === undefined && !link.spherical && !isBreakableFixed) continue;
        if (link.first !== chassis) moving.add(link.first);
        if (link.second !== chassis) moving.add(link.second);
    }
    return {
        parts: [...moving],
        links: asset.joints.filter((link) => !wheelObjects.has(link.first.object) && !wheelObjects.has(link.second.object)
            && (moving.has(link.first) || moving.has(link.second))
            && [link.first, link.second].every((body) => body === chassis || moving.has(body)))
            // KhrJoint reapplies its props at commit. Keep live targets and latch limits
            // on the mount, leaving the shared authored configuration unchanged.
            .map((link): KhrParsedJoint => ({
                ...link, axisBounds: [...link.axisBounds], drives: link.drives.map(drive => ({ ...drive })),
            })),
    };
}

function frontDoor(links: readonly KhrParsedJoint[], chassis: KhrParsedBody, near: readonly [number, number, number]): KhrParsedJoint | undefined {
    const inverse = chassis.rotation.clone().invert();
    const seat = new THREE.Vector3(...near);
    let best: KhrParsedJoint | undefined;
    let bestDistance = Infinity;
    for (const link of links) {
        const part = link.second === chassis ? link.first : link.second;
        if (link.axis === undefined || link.axis < 3 || !link.bounds) continue;
        if (/^(joint_)?door_fl$/i.test(part.object.name) && seat.x >= 0) return link;
        if (!/door/i.test(part.object.name) || /rear|back|cargo/i.test(part.object.name)) continue;
        const distance = part.position.clone().sub(chassis.position).applyQuaternion(inverse).distanceTo(seat);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = link;
        }
    }
    return best;
}

function setJointLimits(world: RAPIER.World, link: KhrParsedJoint, min: number, max: number): void {
    const joint = link.ref.current;
    if (!joint) return;
    if (link.axis !== undefined) link.axisBounds[link.axis] = [min, max];
    if (typeof (joint as UnitImpulseJoint).setLimits === "function") {
        (joint as UnitImpulseJoint).setLimits(min, max);
    } else if (link.axis !== undefined) {
        world.impulseJoints.raw.jointSetLimits(joint.handle, link.axis, min, max);
    }
}

function configureJointMotor(
    world: RAPIER.World,
    link: KhrParsedJoint,
    targetPos: number,
    targetVel: number,
    stiffness: number,
    damping: number,
): void {
    const joint = link.ref.current;
    if (!joint) return;
    const drive = link.drives.find(d => d.axis + (d.type === "angular" ? 3 : 0) === link.axis);
    if (drive) {
        drive.positionTarget = targetPos;
        drive.velocityTarget = targetVel;
        drive.stiffness = stiffness;
        drive.damping = damping;
    }
    if (typeof (joint as UnitImpulseJoint).configureMotor === "function") {
        (joint as UnitImpulseJoint).configureMotor(targetPos, targetVel, stiffness, damping);
    } else if (link.axis !== undefined) {
        world.impulseJoints.raw.jointConfigureMotor(joint.handle, link.axis, targetPos, targetVel, stiffness, damping);
    }
}

/** A shut panel is held by its joint limits. The authored limits apply while it is open. */
function latch(world: RAPIER.World, link: KhrParsedJoint, shut: boolean): void {
    const joint = link.ref.current;
    if (!joint || !link.bounds) return;
    const [min, max] = link.bounds;
    if (min > 0 || max < 0) return;
    if (shut) setJointLimits(world, link, 0, 0);
    else setJointLimits(world, link, min, max);
}

function releaseLatchFree(world: RAPIER.World, link: KhrParsedJoint): void {
    const joint = link.ref.current;
    if (!joint || !link.bounds) return;
    const [min, max] = link.bounds;
    if (min <= 0 && max >= 0) {
        setJointLimits(world, link, min, max);
    }
    const drive = link.drives[0];
    configureJointMotor(world, link, 0, 0, 0, (drive?.damping ?? 1.2) * 0.15);
    joint.body1().wakeUp();
    joint.body2().wakeUp();
}

function driveDoor(world: RAPIER.World, link: KhrParsedJoint, angle: number, locked = false): void {
    const joint = link.ref.current;
    if (!joint || !link.bounds) return;
    const [min, max] = link.bounds;
    const lo = Math.max(min, -DOOR_ANGLE), hi = Math.min(max, DOOR_ANGLE);
    if (locked) latch(world, link, true);
    else setJointLimits(world, link, lo, hi);
    joint.body1().wakeUp();
    joint.body2().wakeUp();
    configureJointMotor(
        world,
        link,
        THREE.MathUtils.clamp(Math.abs(min) > Math.abs(max) ? -angle : angle, lo, hi),
        0,
        locked ? 0 : 1300,
        locked ? 0 : 56,
    );
}

function isShut(link: KhrParsedJoint): boolean {
    const joint = link.ref.current;
    if (!joint) return true;
    const turned = _qa.copy(joint.body1().rotation()).angleTo(_worldQuat.copy(joint.body2().rotation()));
    return Math.abs(turned - link.first.rotation.angleTo(link.second.rotation)) < 0.02;
}

const DOOR_OPEN_SECONDS = 1.2;

function findNamed(asset: KhrParsedAsset, name: string | undefined): THREE.Object3D | null {
    if (!name) return null;
    const inScene = asset.scene.getObjectByName(name);
    if (inScene) return inScene;
    for (const body of asset.bodies) {
        if (body.object.name === name) return body.object;
        const nested = body.object.getObjectByName(name);
        if (nested) return nested;
    }
    return null;
}

function chassisLocalOffset(node: THREE.Object3D | null, chassis: KhrParsedBody, fallback: THREE.Vector3): THREE.Vector3 {
    if (!node) return fallback.clone();
    let under = false;
    for (let parent: THREE.Object3D | null = node; parent; parent = parent.parent) {
        if (parent === chassis.object) under = true;
    }
    const out = new THREE.Vector3();
    if (under) {
        chassis.object.updateWorldMatrix(true, true);
        node.getWorldPosition(out);
        chassis.object.worldToLocal(out);
        return out;
    }
    node.getWorldPosition(out).sub(chassis.position);
    out.applyQuaternion(_qa.copy(chassis.rotation).invert());
    return out;
}

const HEADLIGHT_SOCKETS = {
    L: ["Socket_Headlight_L", "Socket_Headlight_FL", "Headlight_FL", "Headlight_L"],
    R: ["Socket_Headlight_R", "Socket_Headlight_FR", "Headlight_FR", "Headlight_R"],
} as const;
const NO_OFFSET = new THREE.Vector3();
/** Beam axis: local -Z maps to chassis +Z with a 2 deg downward pitch; the target sits 1 m down local -Z. */
const HEADLIGHT_QUAT = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -0.035, 1).normalize());
const HEADLIGHT_USERDATA = { kolmoHeadlight: true, kolmoBeamCandela: 2400 } as const;
const attachSpotTarget = (parent: THREE.SpotLight, self: THREE.Object3D) => {
    parent.target = self;
    parent.add(self);
    return () => parent.remove(self);
};

function isHeadlight(node: THREE.Object3D): node is THREE.SpotLight {
    return node instanceof THREE.SpotLight && (node.userData.kolmoHeadlight === true || /headlight|headlamp/i.test(node.name));
}

/** Chassis-body-frame sockets for runtime beams; empty when the asset authors its own headlight SpotLights. */
function headlightSockets(asset: KhrParsedAsset, chassis: KhrParsedBody): readonly (readonly [string, THREE.Vector3])[] {
    let authored = false;
    chassis.object.traverse((node) => { if (isHeadlight(node)) authored = true; });
    if (authored) return [];
    chassis.object.updateMatrix();
    const out: [string, THREE.Vector3][] = [];
    for (const side of ["L", "R"] as const) {
        let socket: THREE.Object3D | null = null;
        for (const name of HEADLIGHT_SOCKETS[side]) {
            socket = findNamed(asset, name);
            if (socket) break;
        }
        if (!socket) continue;
        let under = false;
        for (let p: THREE.Object3D | null = socket; p; p = p.parent) if (p === chassis.object) under = true;
        const local = chassisLocalOffset(socket, chassis, NO_OFFSET);
        if (under) local.applyMatrix4(chassis.object.matrix);
        local.z += 0.035;
        out.push([`Kolmo_Headlight_${side}`, local]);
    }
    return out;
}

function pointVelocityOfBody(body: RapierRigidBody | null | undefined, worldPt: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    if (!body) return out.set(0, 0, 0);
    return out.copy(body.velocityAtPoint(worldPt));
}

function disableBrokenHeadlights(roleOrName: string, lights: readonly THREE.SpotLight[]): void {
    const lower = roleOrName.toLowerCase();
    const killL = /headlight_l|headlight_fl|fender_fl|bumper_front|front_clip/.test(lower);
    const killR = /headlight_r|headlight_fr|fender_fr|bumper_front|front_clip/.test(lower);
    if (!killL && !killR) return;
    for (let i = 0; i < lights.length; i++) {
        const spot = lights[i]!;
        if (killL && /(_l|_fl)\b/i.test(spot.name)) {
            spot.visible = false;
            spot.intensity = 0;
        }
        if (killR && /(_r|_fr)\b/i.test(spot.name)) {
            spot.visible = false;
            spot.intensity = 0;
        }
    }
}

type MountedProps = VehicleMountProps & { readonly asset: KhrParsedAsset };
export function MountedVehicle(props: MountedProps): React.JSX.Element {
    return <VehicleAssembly key={props.asset.scene.uuid} {...props} />;
}

function VehicleAssembly({ asset, ...props }: MountedProps): React.JSX.Element {
    const { world: rapierWorld, rapier } = useRapier();
    const chassis = pickChassis(asset);
    const visualWheelNodes = useRef(new Map<string, THREE.Group>());
    const rig = useMemo(() => readAnchors(asset, chassis), [asset, chassis]);
    const wheelObjects = useMemo(() => new Set(rig.wheels.map((w) => w.object)), [rig.wheels]);
    const root = asRecord(asset.scene.userData.ecctrl);
    const jointed = useMemo(() => splitJointed(asset, chassis, wheelObjects), [asset, chassis, wheelObjects]);
    const missingParts = useMemo(() => {
        const missing = new Set(props.missingParts);
        for (const { first, second } of jointed.links) {
            for (const [child, parent] of [[first, second], [second, first]]) {
                if (child.object.name.startsWith("window_") && missing.has(parent.object.name))
                    missing.add(child.object.name);
            }
        }
        return missing;
    }, [jointed.links, props.missingParts]);
    const allFixedParts = useMemo(
        () => asset.bodies.filter((body) => body !== chassis && !jointed.parts.includes(body) && !wheelObjects.has(body.object)),
        [asset.bodies, chassis, jointed.parts, wheelObjects],
    );

    // Physics accumulates impulses in place. Publish one immutable topology
    // change for the complete step, only when a joint or fixed part separates.
    const assembly = useMemo(() => createStore<{
        severedLinkIds: ReadonlySet<number>;
        detachedFixedSpawns: readonly DetachedFixedSpawn[];
    }>(() => ({ severedLinkIds: new Set(), detachedFixedSpawns: [] })), []);
    const severedLinkIds = useStore(assembly, s => s.severedLinkIds);
    const detachedFixedSpawns = useStore(assembly, s => s.detachedFixedSpawns);

    const severedSetRef = useRef<Set<number>>(new Set());
    const unlatchedSetRef = useRef<Set<number>>(new Set());
    const detachedFixedSetRef = useRef<Set<KhrParsedBody>>(new Set());
    const pendingOpsRef = useRef<PendingDamageOp[]>([]);
    const rayClearScheduleRef = useRef<Map<KhrParsedBody, { atS: number; userData: { ecctrl: { excludeVehicleRay: boolean } } }>>(new Map());
    const paceByPartRef = useRef<WeakMap<KhrParsedBody, PartStampPace>>(new WeakMap());
    // Asset loading and paused frames must not consume the suspension settling period.
    const simulatedAge = useRef(0);
    useAfterPhysicsStep((world) => {
        if (vehicleHandle.current?.body) simulatedAge.current += world.timestep;
    });

    // Stable per-hinged-part mutable userData so excludeVehicleRay can flip after breakaway
    const hingedUserDataMap = useMemo(() => {
        const map = new Map<KhrParsedBody, { ecctrl: { excludeVehicleRay: boolean }; [key: string]: unknown }>();
        for (const part of jointed.parts) {
            map.set(part, vehicleRayIgnored(part.object.userData));
        }
        return map;
    }, [jointed.parts]);

    // Map each part to its breakaway spec and hinged link (if any)
    const partMeta = useMemo(() => {
        const linkByPart = new Map<KhrParsedBody, KhrParsedJoint>();
        for (const link of jointed.links) {
            const part = link.second === chassis ? link.first : link.second;
            linkByPart.set(part, link);
        }
        const breakawayByPart = new Map<KhrParsedBody, PartBreakawaySpec>();
        for (const part of jointed.parts) {
            const spec = readPartBreakaway(part, true);
            if (spec) breakawayByPart.set(part, spec);
        }
        for (const part of allFixedParts) {
            const spec = readPartBreakaway(part, false);
            if (spec) breakawayByPart.set(part, spec);
        }
        return { linkByPart, breakawayByPart };
    }, [allFixedParts, chassis, jointed.links, jointed.parts]);

    const openDoor = useRef<{ link: KhrParsedJoint; left: number } | null>(null);
    const sockets = useMemo(() => headlightSockets(asset, chassis), [asset, chassis]);
    const helmRig = useMemo(() => {
        const wheelNode = findNamed(asset, "steering_wheel");
        const baseQuat = wheelNode ? wheelNode.quaternion.clone() : null;
        const left =
            findNamed(asset, "IK_Hand_Steer_L") ??
            findNamed(asset, "IK_Hand_Yoke_L") ??
            findNamed(asset, "IK_Hand_Throttle_L");
        const right =
            findNamed(asset, "IK_Hand_Steer_R") ??
            findNamed(asset, "IK_Hand_Yoke_R");
        return { wheelNode, baseQuat, handSockets: { left, right } };
    }, [asset]);
    const headlights = useRef<THREE.SpotLight[]>([]);
    const bindHeadlight = useCallback((spot: THREE.SpotLight | null) => {
        if (!spot) return;
        headlights.current.push(spot);
        return () => {
            const i = headlights.current.indexOf(spot);
            if (i >= 0) headlights.current.splice(i, 1);
        };
    }, []);
    const vehicleHandle = useRef<EcctrlVehicleHandle | null>(null);
    const chassisBody = useMemo(() => ({
        get current() {
            return vehicleHandle.current?.body ?? null;
        },
    }), []);

    // Live Collider -> KhrParsedBody lookup
    const partByColliderRef = useRef<WeakMap<RapierCollider, KhrParsedBody>>(new WeakMap());

    const queuePartBreakaway = useCallback(
        (part: KhrParsedBody, worldNormal: THREE.Vector3, impulseNs: number) => {
            if (part === chassis) return;
            const spec = partMeta.breakawayByPart.get(part);
            if (!spec) return;
            if (impulseNs>=spec.breakImpulseNs && props.onPartBreak?.(part.object,impulseNs)) return;
            const link = partMeta.linkByPart.get(part);
            if (link) {
                if (severedSetRef.current.has(link.index)) return;
                if (impulseNs >= spec.breakImpulseNs) {
                    const kickMag = Math.min(28, Math.max(4, impulseNs * 0.004));
                    pendingOpsRef.current.push({
                        kind: "sever-hinged",
                        link,
                        part,
                        kick: [-worldNormal.x * kickMag + 0.5 * worldNormal.x, Math.abs(kickMag * 0.35), -worldNormal.z * kickMag + 0.5 * worldNormal.z],
                    });
                    return;
                }
                if (spec.latchImpulseNs !== null && impulseNs >= spec.latchImpulseNs && !unlatchedSetRef.current.has(link.index)) {
                    pendingOpsRef.current.push({ kind: "unlatch", link });
                }
            } else {
                if (detachedFixedSetRef.current.has(part)) return;
                if (impulseNs >= spec.breakImpulseNs) {
                    const kickMag = Math.min(24, Math.max(3.5, impulseNs * 0.0035));
                    pendingOpsRef.current.push({
                        kind: "detach-fixed",
                        part,
                        kick: [worldNormal.x * kickMag * 0.4, Math.max(1.8, kickMag * 0.3), worldNormal.z * kickMag * 0.4],
                    });
                }
            }
        },
        [chassis, partMeta, props.onPartBreak],
    );

    const colliderBinders = useMemo(() => {
        const map = new Map<KhrParsedBody, (collider: RapierCollider | null) => void>();
        const cleanups = new WeakMap<RapierCollider, () => void>();
        const allBodies: KhrParsedBody[] = [chassis, ...allFixedParts, ...jointed.parts];
        for (const body of allBodies) {
            const visualRoot = body === chassis ? chassis.object : body.object;
            map.set(body, (collider: RapierCollider | null) => {
                if (!collider) return;
                partByColliderRef.current.set(collider, body);
                collider.setActiveEvents(collider.activeEvents() | rapier.ActiveEvents.CONTACT_FORCE_EVENTS);
                collider.setContactForceEventThreshold(0);
                cleanups.get(collider)?.();
                const disposeReg = registerPhysicsVisual(
                    collider,
                    visualRoot,
                    (hitPoint, hitNormal, weaponImpulseNs) => {
                        queuePartBreakaway(body, hitNormal, weaponImpulseNs);
                        void hitPoint;
                    },
                );
                cleanups.set(collider, disposeReg);
            });
        }
        return map;
    }, [allFixedParts, chassis, jointed.parts, queuePartBreakaway, rapier]);

    const handlePartContactForce = useCallback(
        (payload: ContactForcePayload) => {
            const graceS = props.damageGraceS ?? 1.15;
            const nowS = simulatedAge.current;
            if (nowS < graceS) return;

            const dt = rapierWorld.timestep;
            const impulseNs = contactImpulseNs(payload.totalForceMagnitude, dt);
            if (impulseNs < SCRATCH_MIN_IMPULSE_NS) return;

            const selfCollider = payload.target.collider;
            const otherCollider = payload.other.collider;
            const selfBody = payload.target.rigidBody ?? selfCollider.parent() ?? null;
            const otherBody = payload.other.rigidBody ?? otherCollider.parent() ?? null;
            const part = partByColliderRef.current.get(selfCollider) ?? chassis;

            // Resolve contact world point and outward normal on selfCollider
            let foundContact = false;
            try {
                rapierWorld.contactPair(selfCollider, otherCollider, (manifold, flipped) => {
                    if (foundContact) return;
                    const rawN = manifold.normal();
                    const sign = flipped ? -1 : 1;
                    _contactNrm.set(rawN.x * sign, rawN.y * sign, rawN.z * sign);
                    if (_contactNrm.lengthSq() < 1e-8) _contactNrm.set(0, 1, 0);
                    else _contactNrm.normalize();

                    if (manifold.numSolverContacts() > 0) {
                        const sp = manifold.solverContactPoint(0);
                        if (sp) {
                            _contactPt.set(sp.x, sp.y, sp.z);
                            foundContact = true;
                        }
                    } else if (manifold.numContacts() > 0) {
                        const lp = flipped ? manifold.localContactPoint2(0) : manifold.localContactPoint1(0);
                        if (lp) {
                            const ct = selfCollider.translation();
                            const cr = selfCollider.rotation();
                            _qb.set(cr.x, cr.y, cr.z, cr.w);
                            _contactPt.set(lp.x, lp.y, lp.z).applyQuaternion(_qb).add(_bodyPos.set(ct.x, ct.y, ct.z));
                            foundContact = true;
                        }
                    }
                });
            } catch {
                // Fallback below if Rapier manifold was unavailable
            }

            if (!foundContact) {
                const st = selfCollider.translation();
                const ot = otherCollider.translation();
                _bodyPos.set(st.x, st.y, st.z);
                _otherPos.set(ot.x, ot.y, ot.z);
                _contactNrm.subVectors(_otherPos, _bodyPos);
                if (_contactNrm.lengthSq() < 1e-8) {
                    const dir = payload.maxForceDirection;
                    _contactNrm.set(dir.x, dir.y, dir.z);
                }
                if (_contactNrm.lengthSq() < 1e-8) _contactNrm.set(0, 1, 0);
                else _contactNrm.normalize();
                _contactPt.copy(_bodyPos).lerp(_otherPos, 0.5);
            }

            // Evaluate stateless unlatch / break threshold first
            queuePartBreakaway(part, _contactNrm, impulseNs);

            // Relative contact velocity decomposition into normal impact vs tangential scrape
            pointVelocityOfBody(selfBody && isLiveRapierBody(rapierWorld, selfBody) ? selfBody : null, _contactPt, _vSelf);
            pointVelocityOfBody(otherBody && isLiveRapierBody(rapierWorld, otherBody) ? otherBody : null, _contactPt, _vOther);
            _vRel.subVectors(_vSelf, _vOther);
            const vNormal = Math.abs(_vRel.dot(_contactNrm));
            _vTan.copy(_vRel).addScaledVector(_contactNrm, -_vRel.dot(_contactNrm));
            const vTanSpeed = _vTan.length();

            const isScratch = vTanSpeed >= SCRATCH_MIN_TANGENT_MPS && (vTanSpeed >= vNormal * 0.65 || impulseNs < DENT_MIN_IMPULSE_NS);
            if (!isScratch && impulseNs < DENT_MIN_IMPULSE_NS) return;

            const visualRoot = part === chassis ? chassis.object : part.object;
            visualRoot.updateWorldMatrix(true, false);
            _invPartMat.copy(visualRoot.matrixWorld).invert();
            _localStamp.copy(_contactPt).applyMatrix4(_invPartMat);

            let pace = paceByPartRef.current.get(part);
            if (!pace) {
                pace = { lastStampS: -Infinity, lastLocalPos: new THREE.Vector3(1e6, 1e6, 1e6), lastDentImpulseNs: 0 };
                paceByPartRef.current.set(part, pace);
            }

            const dtSinceLast = nowS - pace.lastStampS;
            const distSq = _localStamp.distanceToSquared(pace.lastLocalPos);
            const heavyUpgrade = !isScratch && impulseNs > pace.lastDentImpulseNs * 2.4 && dtSinceLast >= 0.025;
            if (!heavyUpgrade && (dtSinceLast < STAMP_COOLDOWN_S || distSq < STAMP_MIN_DIST_SQ_M2)) {
                return;
            }

            const maxSlots = part === chassis ? 24 : 16;
            const maxTris = part === chassis ? 288 : 192;

            if (isScratch) {
                const lenM = Math.min(0.88, Math.max(0.28, 0.22 + vTanSpeed * 0.045));
                const widM = Math.min(0.22, Math.max(0.09, 0.08 + Math.min(1, impulseNs / 1800) * 0.11));
                const stamped = stampDecalOnSubtree(
                    visualRoot,
                    _contactPt,
                    _contactNrm,
                    {
                        kind: "scratch",
                        lengthM: lenM,
                        widthM: widM,
                        depthM: 0.24,
                        tangentWorld: _vTan,
                    },
                    { maxSlots, maxTris },
                );
                if (stamped > 0) {
                    pace.lastStampS = nowS;
                    pace.lastLocalPos.copy(_localStamp);
                }
            } else {
                const t = Math.min(1, Math.max(0, (impulseNs - DENT_MIN_IMPULSE_NS) / 2600));
                const sizeM = 0.20 + t * 0.36;
                const stamped = stampDecalOnSubtree(
                    visualRoot,
                    _contactPt,
                    _contactNrm,
                    {
                        kind: "dent",
                        sizeM,
                        depthM: sizeM * 0.8,
                        rollRad: ((Math.imul(Math.round(_localStamp.x * 100), 73856093) ^ Math.imul(Math.round(_localStamp.z * 100), 19349663)) & 0xff) * (Math.PI * 2 / 256),
                    },
                    { maxSlots, maxTris },
                );
                if (stamped > 0) {
                    pace.lastStampS = nowS;
                    pace.lastLocalPos.copy(_localStamp);
                    pace.lastDentImpulseNs = impulseNs;
                }
            }
        },
        [chassis, props.damageGraceS, queuePartBreakaway, rapierWorld],
    );

    const onVehicleRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        if (!handle) return;
        vehicleHandle.current = handle;
        chassis.object.traverse((node) => {
            if (!isHeadlight(node) || headlights.current.includes(node)) return;
            if (node.target.parent !== node) {
                const child = node.children.find((c) => c.name === node.target.name);
                if (child) node.target = child;
                else {
                    node.target.position.set(0, 0, -1);
                    node.add(node.target);
                }
            }
            headlights.current.push(node);
        });
        const next = handle as KolmoVehicleHandle;
        next.asset = asset;
        next.chassisVisual = chassis.object;
        Object.assign(next, { visualWheelNodes: visualWheelNodes.current });
        next.seats = rig.seats;
        next.headlights = headlights.current;
        next.handSockets = helmRig.handSockets;
        next.steeringWheel = helmRig.wheelNode;
        next.driverHandle=findNamed(asset,"IK_DoorHandle_FL");
        next.footSockets = { left: findNamed(asset, "IK_Foot_L"), right: findNamed(asset, "IK_Foot_R") };
        const driverDoor = frontDoor(jointed.links, chassis, [0.37, 0, 0.2]);
        const windows = jointed.links.flatMap(link => {
            if (link.axis === undefined || link.axis >= 3 || !link.bounds) return [];
            const glass = [link.first, link.second].find(body => body.object.name.startsWith("window_"));
            if (!glass) return [];
            const door = glass === link.second ? link.first : link.second;
            const hinge = partMeta.linkByPart.get(door);
            const drive = link.drives.find(d => d.type === "linear" && d.axis === link.axis);
            if (!drive?.stiffness) return [];
            const [lo, hi] = link.bounds;
            const open = Math.abs(lo) > Math.abs(hi) ? lo : hi;
            return [{ name: glass.object.name, link, hinge, open, stiffness: drive.stiffness, damping: drive.damping ?? 0 }];
        });
        Object.assign(next, { windowNames: windows.map(w => w.name) });
        next.setWindowOpen = (fraction, pane) => {
            if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
                throw new RangeError("Window opening must be between 0 and 1");
            let count = 0;
            for (const { name, link, hinge, open, stiffness, damping } of windows) {
                if (pane !== undefined && name !== pane) continue;
                const joint = link.ref.current;
                const severed = severedSetRef.current;
                if (severed.has(link.index) || (hinge && severed.has(hinge.index)) || !joint?.isValid()) continue;
                configureJointMotor(rapierWorld, link, fraction * open, 0, stiffness, damping);
                joint.body1().wakeUp();
                joint.body2().wakeUp();
                count++;
            }
            return count;
        };
        next.setDriverDoor = (angle, locked) => {
            if (!driverDoor || severedSetRef.current.has(driverDoor.index) || unlatchedSetRef.current.has(driverDoor.index)) return;
            openDoor.current = null;
            driveDoor(rapierWorld, driverDoor, angle, locked);
        };
        next.driverDoorAngle = () => {
            const joint = driverDoor?.ref.current;
            if (!joint || !driverDoor || severedSetRef.current.has(driverDoor.index)) return 0;
            return Math.abs(_qa.copy(joint.body1().rotation()).angleTo(_qb.copy(joint.body2().rotation()))
                - driverDoor.first.rotation.angleTo(driverDoor.second.rotation));
        };
        next.swingDoor = (near) => {
            const link = frontDoor(jointed.links, chassis, near);
            if (!link) return;
            if (severedSetRef.current.has(link.index) || unlatchedSetRef.current.has(link.index)) return;
            driveDoor(rapierWorld, link, DOOR_ANGLE);
            openDoor.current = { link, left: DOOR_OPEN_SECONDS };
        };
        if (props.assetCell) props.assetCell.current = asset;
        const forwarded = assignHandle(props.vehicleRef, next);
        return () => {
            if (vehicleHandle.current === handle) vehicleHandle.current = null;
            if (typeof forwarded === "function") forwarded();
            else assignHandle(props.vehicleRef, null);
        };
    }, [asset, chassis, helmRig.handSockets, helmRig.wheelNode, props.assetCell, props.vehicleRef, rapierWorld, rig.seats, jointed, partMeta]);

    const initializedParts = useRef(new WeakSet<RapierRigidBody>());
    useEffect(() => {
        const body = vehicleHandle.current?.body;
        if (!body) return;
        if (!initializedParts.current.has(body)) {
            initializedParts.current.add(body);
            initializeMotion(body, chassis);
        }
        updateVehicleMass(body, chassis, partByColliderRef.current, props.density);
    }, [chassis, props.density, detachedFixedSpawns, missingParts]);
    useEffect(() => {
        const cb=vehicleHandle.current?.body;
        for (const part of jointed.parts) {
            const rb=part.ref.current;
            if (missingParts?.has(part.object.name) || !rb ||
                !isLiveRapierBody(rapierWorld,rb) || initializedParts.current.has(rb)) continue;
            initializedParts.current.add(rb);
            // The authored pose is relative to the spawn group. A replacement hinge must
            // start at the live chassis before Rapier solves the first constraint.
            if(cb && isLiveRapierBody(rapierWorld,cb)) {
                _qa.copy(chassis.rotation).invert().premultiply(_qb.copy(cb.rotation()));
                _bodyPos.copy(part.position).sub(chassis.position).applyQuaternion(_qa).add(cb.translation());
                rb.setTranslation(_bodyPos,true);
                rb.setRotation(_qa.multiply(part.rotation),true);
                rb.setLinvel(pointVelocityOfBody(cb,_bodyPos,_vSelf),true);
                rb.setAngvel(cb.angvel(),true);
            }
            initializeMotion(rb, part);
            updateVehicleMass(rb, part, partByColliderRef.current);
            const link=partMeta.linkByPart.get(part);
            if(link) {
                unlatchedSetRef.current.delete(link.index);
                if (link.axis !== undefined && link.axis >= 3) latch(rapierWorld, link, true);
            }
        }
    }, [chassis,jointed,partMeta,rapierWorld,missingParts]);

    useEffect(() => {
        for (const spawn of detachedFixedSpawns) {
            const body = spawn.part.ref.current;
            if (!body || initializedParts.current.has(body)) continue;
            initializedParts.current.add(body);
            updateVehicleMass(body, spawn.part, partByColliderRef.current);
        }
    }, [detachedFixedSpawns]);

    // Publish steering sockets after the solve, before the visual rig reads them.
    useAfterPhysicsStep(() => {
        // 3. Spin steering wheel visual around its local +Z column axis from live front-wheel steerAngle
        if (helmRig.wheelNode && helmRig.baseQuat && vehicleHandle.current) {
            let sumSteer = 0;
            let steerCount = 0;
            for(const w of vehicleHandle.current.wheelsInfo.values()) {
                if (w.current?.steerWheel) {
                    sumSteer += w.current.steerAngle;
                    steerCount += 1;
                }
            }
            if (steerCount > 0) {
                _steerSpinQuat.setFromAxisAngle(_steerSpinAxis, -(sumSteer / steerCount) * 2.2);
                helmRig.wheelNode.quaternion.copy(helmRig.baseQuat).multiply(_steerSpinQuat);
            }
        }
    });

    useFrame(() => {
        const dt = rapierWorld.timestep;
        if (!(dt > 0)) return;
        const nowS = simulatedAge.current;

        // 1. Flush queued Rapier joint unlatch / sever / fixed-part detach outside world.step()
        if (pendingOpsRef.current.length > 0) {
            const ops = pendingOpsRef.current.splice(0, pendingOpsRef.current.length);
            let severedChanged = false;
            const newFixedSpawns: DetachedFixedSpawn[] = [];

            for (let i = 0; i < ops.length; i++) {
                const op = ops[i]!;
                if (op.kind === "unlatch") {
                    if (severedSetRef.current.has(op.link.index) || unlatchedSetRef.current.has(op.link.index)) continue;
                    unlatchedSetRef.current.add(op.link.index);
                    if (openDoor.current?.link === op.link) openDoor.current = null;
                    releaseLatchFree(rapierWorld, op.link);
                } else if (op.kind === "sever-hinged") {
                    if (severedSetRef.current.has(op.link.index)) continue;
                    severedSetRef.current.add(op.link.index);
                    unlatchedSetRef.current.add(op.link.index);
                    if (openDoor.current?.link === op.link) openDoor.current = null;
                    const joint = op.link.ref.current;
                    if (joint) {
                        try {
                            joint.setContactsEnabled(true);
                        } catch {
                            // Joint already removed
                        }
                    }
                    const rb = op.part.ref.current;
                    if (rb && isLiveRapierBody(rapierWorld, rb)) {
                        rb.wakeUp();
                        rb.applyImpulse({ x: op.kick[0], y: op.kick[1], z: op.kick[2] }, true);
                    }
                    const ud = hingedUserDataMap.get(op.part);
                    if (ud) {
                        rayClearScheduleRef.current.set(op.part, { atS: nowS + WHEEL_RAY_CLEAR_DELAY_S, userData: ud });
                    }
                    const spec = partMeta.breakawayByPart.get(op.part);
                    disableBrokenHeadlights(spec?.role ?? op.part.object.name, headlights.current);
                    severedChanged = true;
                } else if (op.kind === "detach-fixed") {
                    if (detachedFixedSetRef.current.has(op.part)) continue;
                    detachedFixedSetRef.current.add(op.part);

                    op.part.object.updateWorldMatrix(true, false);
                    op.part.object.getWorldPosition(_bodyPos);
                    op.part.object.getWorldQuaternion(_qb);

                    const cb = vehicleHandle.current?.body;
                    const liveCb = cb && isLiveRapierBody(rapierWorld, cb) ? cb : null;
                    pointVelocityOfBody(liveCb, _bodyPos, _vSelf);
                    const av = liveCb ? liveCb.angvel() : { x: 0, y: 0, z: 0 };
                    const mass = Math.max(4, op.part.motion?.mass ?? 12);
                    const ud = vehicleRayIgnored(op.part.object.userData);
                    rayClearScheduleRef.current.set(op.part, { atS: nowS + WHEEL_RAY_CLEAR_DELAY_S, userData: ud });

                    newFixedSpawns.push({
                        part: op.part,
                        position: [_bodyPos.x, _bodyPos.y, _bodyPos.z],
                        quaternion: [_qb.x, _qb.y, _qb.z, _qb.w],
                        linearVelocity: [
                            _vSelf.x + op.kick[0] / mass,
                            _vSelf.y + op.kick[1] / mass,
                            _vSelf.z + op.kick[2] / mass,
                        ],
                        angularVelocity: [av.x, av.y, av.z],
                        userData: ud,
                    });
                    const spec = partMeta.breakawayByPart.get(op.part);
                    disableBrokenHeadlights(spec?.role ?? op.part.object.name, headlights.current);
                }
            }

            if (severedChanged || newFixedSpawns.length) {
                assembly.setState(previous => ({
                    severedLinkIds: severedChanged ? new Set(severedSetRef.current) : previous.severedLinkIds,
                    detachedFixedSpawns: newFixedSpawns.length
                        ? [...previous.detachedFixedSpawns, ...newFixedSpawns] : previous.detachedFixedSpawns,
                }));
            }
        }

        // 2. Clear excludeVehicleRay on fallen parts once they clear the wheel arch so tires run right over them
        if (rayClearScheduleRef.current.size > 0) {
            for (const [part, entry] of rayClearScheduleRef.current) {
                if (nowS >= entry.atS) {
                    entry.userData.ecctrl.excludeVehicleRay = false;
                    const rb = part.ref.current;
                    if (rb) {
                        const rbUd = asRecord(rb.userData);
                        const ec = asRecord(rbUd?.ecctrl);
                        if (ec) ec.excludeVehicleRay = false;
                    }
                    rayClearScheduleRef.current.delete(part);
                }
            }
        }

        // 4. Door enter/exit swing auto-shut
        const door = openDoor.current;
        if (!door) return;
        if (severedSetRef.current.has(door.link.index) || unlatchedSetRef.current.has(door.link.index)) {
            openDoor.current = null;
            return;
        }
        if (door.left > 0) {
            door.left -= dt;
            if (door.left <= 0) driveDoor(rapierWorld, door.link, 0);
        } else if (isShut(door.link)) {
            latch(rapierWorld, door.link, true);
            openDoor.current = null;
        }
    });

    const attachedFixedParts = useMemo(() => {
        if (detachedFixedSpawns.length === 0) return allFixedParts;
        const detached = new Set(detachedFixedSpawns.map((s) => s.part));
        return allFixedParts.filter((p) => !detached.has(p));
    }, [allFixedParts, detachedFixedSpawns]);

    const activeLinks = useMemo(() => {
        return jointed.links.filter(link=> !severedLinkIds.has(link.index) &&
            !missingParts?.has(link.first.object.name) && !missingParts?.has(link.second.object.name));
    }, [jointed.links, severedLinkIds,missingParts]);
    useEffect(()=>{
        const engine=chassis.object.getObjectByName("engine");
        if(engine) engine.visible=!missingParts?.has("engine");
    },[chassis,missingParts]);

    // Panels are drawn overlapping at their seams, so parts still attached to each other do not collide.
    // A part that breaks off leaves the group and collides with the car again.
    const connected = useMemo(() => {
        const roots = new Map<KhrParsedBody, KhrParsedBody>();
        for (const part of [chassis, ...jointed.parts]) roots.set(part, part);
        for (const { first, second } of activeLinks) {
            const from = roots.get(second)!;
            const to = roots.get(first)!;
            for (const [part, root] of roots) if (root === from) roots.set(part, to);
        }
        return roots;
    }, [chassis, jointed.parts, activeLinks]);
    useEffect(() => {
        const groups = new Map<KhrParsedBody, RapierRigidBody[]>();
        for (const [part, root] of connected) {
            const body = part === chassis ? chassisBody.current : part.ref.current;
            if (missingParts.has(part.object.name) || !body || !isLiveRapierBody(rapierWorld, body)) continue;
            groups.set(root, [...(groups.get(root) ?? []), body]);
        }
        const undo = [...groups.values()].map(bodies => letPartsOverlap(rapierWorld, rapier, bodies));
        return () => undo.forEach(remove => remove());
    }, [chassis, chassisBody, connected, missingParts, rapier, rapierWorld]);

    const extraMassKg = useMemo(() => {
        let sum = 0;
        for (const [part, group] of connected) {
            if (part !== chassis && group === connected.get(chassis)) sum += part.motion?.mass ?? 0;
        }
        return sum;
    }, [connected, chassis]);

    const droneTuneRecord = asRecord(root?.droneTune ?? root?.droneConfig) as Partial<DroneConfigType> | null;
    const heliConfig = useMemo(() => {
        const raw = asRecord(root?.heliTune ?? root?.heliConfig) as Partial<HeliConfigType> | null;
        const isHeli = Boolean(raw || props.heliConfig || (props.droneConfig?.controlMode ?? droneTuneRecord?.controlMode) === "HELI");
        if (!isHeli) return undefined;
        return { ...(extraMassKg > 0 ? { extraMassKg } : {}), ...raw, ...props.heliConfig };
    }, [root, extraMassKg, droneTuneRecord, props.droneConfig, props.heliConfig]);

    const flightConfig = useMemo(() => resolveFlightConfig(root, props.flightConfig), [root, props.flightConfig]);

    const waterConfig = useMemo(() => {
        const raw = asRecord(root?.water ?? root?.waterConfig) as Partial<WaterConfigType> | null;
        if (!raw && !props.waterConfig) return undefined;
        return { ...raw, ...props.waterConfig };
    }, [root, props.waterConfig]);



    return (
        <>
        <group userData={{workshopCar:props.workshopCar}} position={props.position} rotation={props.rotation} quaternion={props.quaternion}>
            <primitive object={asset.scene} dispose={null} />
            <EcctrlVehicle
                ref={onVehicleRef}
                enable={props.enable}
                colliders={false}
                carConfig={{ ...DEFAULT_SI_ROAD_CAR_CONFIG, ...(asRecord(root?.tune ?? root?.carConfig) as Partial<CarConfigType> | null), ...props.carConfig }}
                droneConfig={{ ...(droneTuneRecord ?? {}), ...props.droneConfig }}
                {...(heliConfig ? { heliConfig } : {})}
                {...(flightConfig ? { flightConfig } : {})}
                {...(waterConfig ? { waterConfig } : {})}
                name={chassis.object.name || "Chassis"}
                position={chassis.position.toArray()}
                quaternion={chassis.rotation.toArray()}
                gravityScale={chassis.motion?.gravityFactor ?? 1}
                userData={chassis.object.userData}
                onContactForce={handlePartContactForce}
            >
                <primitive object={chassis.object} dispose={null} />
                {sockets.map(([name, position]) => (
                    <spotLight
                        key={name}
                        ref={bindHeadlight}
                        name={name}
                        userData={HEADLIGHT_USERDATA}
                        color={0xfff6e5}
                        intensity={2400}
                        distance={75}
                        angle={0.255}
                        penumbra={0.68}
                        decay={2}
                        position={position}
                        quaternion={HEADLIGHT_QUAT}
                    >
                        <object3D name={`${name}_Target`} position={[0, 0, -1]} attach={attachSpotTarget} />
                    </spotLight>
                ))}
                {chassis.colliders.map((item, index) => (
                    <KhrCollider
                        key={item.name + index}
                        item={item}
                        asset={asset}
                        onCollider={colliderBinders.get(chassis)}
                    />
                ))}
                {rig.wheels.map((wheel) => !missingParts?.has(wheel.name) && (
                    <React.Fragment key={wheel.name}>
                    {/* ShapeCastWheel computes spin inertia only. This sensor adds
                        translational mass without contacts or a second suspension. */}
                    <group position={wheel.hub} quaternion={wheel.quaternion}>
                        <CylinderCollider sensor collisionGroups={0} rotation={[0, 0, Math.PI / 2]}
                            args={[wheel.wheelTuning?.rayShapeH ?? 0.15, wheel.radius]}
                            density={wheel.wheelTuning?.wheelModelDensity ?? DEFAULT_SI_WHEEL_DENSITY} />
                    </group>
                    <ShapeCastWheel
                        enable={props.enable}
                        name={wheel.name}
                        position={wheel.position}
                        quaternion={wheel.quaternion}
                        rayShapeR={wheel.radius}
                        rayLength={wheel.travel}
                        springK={wheel.springK}
                        dampingC={wheel.dampingC}
                        steerWheel={wheel.steer}
                        driveWheel={wheel.drive}
                        brakeWheel={wheel.brake}
                        steerInvert={wheel.steerInvert}
                        driveInvert={wheel.driveInvert}
                        wheelModelRadius={wheel.radius}
                        wheelModelDensity={DEFAULT_SI_WHEEL_DENSITY}
                        wheelModelReversRotation={false}
                        {...wheel.wheelTuning}
                        showWheelModel
                        wheelModelUpdate
                        {...props.wheelConfig}
                    >
                        {wheel.visual ? (
                            <group ref={(node) => {
                                if (node) visualWheelNodes.current.set(wheel.name, node);
                                else visualWheelNodes.current.delete(wheel.name);
                            }}>
                                <primitive object={wheel.visual} dispose={null} />
                            </group>
                        ) : null}
                    </ShapeCastWheel>
                    </React.Fragment>
                ))}
                {(flightConfig || heliConfig || waterConfig || droneTuneRecord || !rig.wheels.length) && rig.propellers.map((propeller) => (
                    <ThrustPropeller
                        key={propeller.name}
                        name={propeller.name}
                        position={propeller.position}
                        quaternion={propeller.quaternion}
                        maxThrust={propeller.maxThrust}
                        enable={props.enable !== false && props.disabledPropeller !== propeller.name}
                        debug={false}
                        propellerModelUpdate
                        showPropellerModel
                        {...propeller.propellerTuning}
                        {...props.propellerConfig}
                    >
                        {propeller.visual ? <primitive object={propeller.visual} dispose={null} /> : <primitive object={propeller.object} dispose={null} />}
                    </ThrustPropeller>
                ))}
                {attachedFixedParts.map((part) => {
                    if(missingParts?.has(part.object.name)) return null;
                    const invChassis = _chassisQuat.copy(chassis.rotation).invert();
                    const relPos = part.position.clone().sub(chassis.position).applyQuaternion(invChassis);
                    const relQuat = invChassis.clone().multiply(part.rotation);
                    return (
                        <group key={part.object.uuid} position={relPos.toArray()} quaternion={relQuat.toArray()}>
                            <primitive object={part.object} dispose={null} />
                            {part.colliders.map((item, index) => (
                                <KhrCollider
                                    key={index}
                                    item={item}
                                    asset={asset}
                                    onCollider={colliderBinders.get(part)}
                                />
                            ))}
                        </group>
                    );
                })}
            </EcctrlVehicle>
            {jointed.parts.map((part) => !missingParts?.has(part.object.name) && (
                <RapierRigidBodyComponent
                    key={part.object.uuid}
                    ref={part.ref}
                    softCcdPrediction={0.25} // A swinging door is thin enough to skip past another one in a single step.
                    name={part.object.name}
                    colliders={false}
                    position={part.position.toArray()}
                    quaternion={part.rotation.toArray()}
                    gravityScale={part.motion?.gravityFactor ?? 1}
                    userData={hingedUserDataMap.get(part)}
                    onContactForce={handlePartContactForce}
                >
                    <primitive object={part.object} dispose={null} />
                    {part.colliders.map((item, index) => (
                        <KhrCollider
                            key={index}
                            item={item}
                            asset={asset}
                            onCollider={colliderBinders.get(part)}
                        />
                    ))}
                </RapierRigidBodyComponent>
            ))}
            {activeLinks.map((link) => (
                <KhrJoint
                    key={link.index}
                    link={link}
                    warn={asset.warn}
                    firstRef={link.first === chassis ? chassisBody : link.first.ref}
                    secondRef={link.second === chassis ? chassisBody : link.second.ref}
                />
            ))}
        </group>
            {detachedFixedSpawns.map((spawn) => (
                <RapierRigidBodyComponent
                    key={`detached:${spawn.part.object.uuid}`}
                    ref={spawn.part.ref}
                    name={spawn.part.object.name}
                    colliders={false}
                    position={spawn.position}
                    quaternion={spawn.quaternion}
                    linearVelocity={spawn.linearVelocity}
                    angularVelocity={spawn.angularVelocity}
                    linearDamping={0.12}
                    angularDamping={0.22}
                    gravityScale={spawn.part.motion?.gravityFactor ?? 1}
                    userData={spawn.userData}
                    onContactForce={handlePartContactForce}
                >
                    <primitive object={spawn.part.object} dispose={null} />
                    {spawn.part.colliders.map((item, index) => (
                        <KhrCollider
                            key={index}
                            item={item}
                            asset={asset}
                            onCollider={colliderBinders.get(spawn.part)}
                        />
                    ))}
                </RapierRigidBodyComponent>
            ))}
        </>
    );
}

export function BundleVehicle(props: VehicleMountProps & { readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    const asset = useMemo(() => compileVehicleScene(props.bundle), [props.bundle]);
    return <MountedVehicle {...props} asset={asset} />;
}
