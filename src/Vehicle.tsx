import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import {
    BallCollider,
    CapsuleCollider,
    CoefficientCombineRule,
    ConvexHullCollider,
    CuboidCollider,
    CylinderCollider,
    TrimeshCollider,
    useRapier,
    type ContactForcePayload,
} from "@react-three/rapier";
import type { Entity, World } from "koota";
import {
    DOOR_DETENT_STATE,
    DOOR_LATCH_CLOSE_TOL_RAD,
    KHR_TRIMESH_FLAGS,
    KhrValidationError,
    STANDARD_GRAVITY,
    applyClosedLatch,
    applyDoorDetentState,
    assertSceneIdentityWorldScale,
    bodyPoseMatrix,
    captureSubtreeOrigins,
    closedTargetForLimits,
    computeDoorSlamTorqueImpulse,
    isJointOpen,
    isLiveRapierBody,
    openTargetForLimits,
    registerMountedSubtree,
    restoreSubtreeOrigin,
    solveWheelLoads,
    type DoorDetentState,
    type EcctrlPropellerTag,
    type JointRuntime,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrCarConfig,
    type KhrColliderSpec,
    type KhrCombineMode,
    type KhrDroneConfig,
    type QuatTuple,
    type SubtreeOrigin,
    type Vec3Tuple,
} from "@khr3/core";
import { BundleSceneHost, assignRef, useKhrGlb } from "@khr3/core/react";
import { KhrVehicleJoints, type KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import {
    EcctrlVehicle,
    ShapeCastWheel,
    ThrustPropeller,
    type EcctrlVehicleHandle,
    type EcctrlVehicleProps,
    type ShapeCastWheelProps,
} from "@pinkaphant/ecctrl/vehicle";
import {
    deformMeshPositionsDyadic,
    ratchetVehicleImpact,
    refitBarycentricDecals,
    type VehicleDamageWords,
} from "./vehicleDamage.ts";
import {
    DamageDirty,
    VehicleDamageTrait,
    dirtyVehicleDamageQuery,
    useVehicleEntity,
    useWorld,
} from "./ecs/index.ts";
import { DecalRingMesh } from "./decals.ts";
import { preserveNearestTextures } from "./textures.ts";
import {
    KolmoAssetBoundary,
    PlayContext,
    assignHandle,
    useClonedKhrBundle,
    usePlay,
    usePlayBuoyancy,
    useStrictModeDispose,
} from "./playContext.ts";

const UNSPRUNG_CORNER_RATIO = 0.035;
const COMBINE_RULES: Record<KhrCombineMode, CoefficientCombineRule> = {
    average: CoefficientCombineRule.Average,
    minimum: CoefficientCombineRule.Min,
    maximum: CoefficientCombineRule.Max,
    multiply: CoefficientCombineRule.Multiply,
};

const _hlBox = new THREE.Box3();
const _cfLocalVec = new THREE.Vector3();
const _cfDirVec = new THREE.Vector3();
const _cfInvQuat = new THREE.Quaternion();
const _cfLocalPos: [number, number, number] = [0, 0, 0];
const _cfLocalDir: [number, number, number] = [0, 0, -1];
const _slamTorqueScratch: [number, number, number] = [0, 0, 0];
const _slamBodyZAxis: [number, number, number] = [0, 0, 1];
const _slamNamesScratch: string[] = [];
const _invSceneRoot = new THREE.Matrix4();
const _meshRelPos = new THREE.Vector3();
const _partPivotScratch: [number, number, number] = [0, 0, 0];
const _deformOpts = { partPivotInVehicle: _partPivotScratch };

export interface VehicleDeformTarget {
    readonly object: THREE.Object3D;
    readonly restPivot?: readonly [number, number, number];
}

const vehicleTargetsByEntity = new Map<Entity, readonly VehicleDeformTarget[]>();
const wheelNamesByTarget = new WeakMap<THREE.Object3D, ReadonlySet<string>>();
const restPositionsByGeometry = new WeakMap<THREE.BufferGeometry, Float32Array>();

function isWheelSubtree(
    obj: THREE.Object3D,
    root: THREE.Object3D,
    skipWheelNames?: ReadonlySet<string>,
): boolean {
    for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (/^wheel_/i.test(cur.name) || skipWheelNames?.has(cur.name)) {
            return true;
        }
        if (cur === root) break;
    }
    return false;
}

export function cloneDeformableVehicleGeometries(
    bundle: Pick<KhrAssetBundle, "scene" | "bodies" | "wheels">,
): THREE.BufferGeometry[] {
    const wheelNames = new Set(bundle.wheels.map((w) => w.nodeName));
    const cloned: THREE.BufferGeometry[] = [];
    const seenRoots = new Set<THREE.Object3D>();
    const cloneRoot = (root: THREE.Object3D) => {
        if (seenRoots.has(root)) return;
        seenRoots.add(root);
        root.traverse((obj) => {
            if (!(obj as THREE.Mesh).isMesh || isBarycentricDecalRing(obj)) return;
            if (isWheelSubtree(obj, root, wheelNames)) return;
            const mesh = obj as THREE.Mesh;
            if (!mesh.geometry) return;
            const copy = mesh.geometry.clone();
            mesh.geometry = copy;
            cloned.push(copy);
        });
    };
    cloneRoot(bundle.scene);
    for (let i = 0; i < bundle.bodies.length; i++) {
        const b = bundle.bodies[i]!;
        if (b.joint) cloneRoot(b.object);
    }
    return cloned;
}

export interface BarycentricDecalRingLike extends THREE.Mesh {
    readonly srcTriIndices: Uint32Array;
    readonly srcBarycentrics: Float32Array;
    readonly activeVertexCount: number;
}

function isBarycentricDecalRing(obj: THREE.Object3D): obj is BarycentricDecalRingLike {
    const candidate = obj as Partial<BarycentricDecalRingLike>;
    return (
        candidate.isMesh === true &&
        candidate.srcTriIndices instanceof Uint32Array &&
        candidate.srcBarycentrics instanceof Float32Array &&
        typeof candidate.activeVertexCount === "number"
    );
}

export function applyVehicleContactForce(
    vehicleEnt: Entity | null | undefined,
    hitLocalPos: readonly [number, number, number],
    hitInwardNormal: readonly [number, number, number],
    impulseNs: number,
): boolean {
    if (!vehicleEnt || !vehicleEnt.isAlive() || !vehicleEnt.has(VehicleDamageTrait)) return false;
    const prev = vehicleEnt.get(VehicleDamageTrait);
    if (!prev) return false;
    const next = ratchetVehicleImpact(prev, hitLocalPos, hitInwardNormal, impulseNs);
    if (next === prev) return false;
    vehicleEnt.set(VehicleDamageTrait, next);
    if (!vehicleEnt.has(DamageDirty)) {
        vehicleEnt.add(DamageDirty);
    }
    return true;
}

export function deformVehicleSceneAndRefitDecals(
    sceneOrTargets: THREE.Object3D | readonly VehicleDeformTarget[],
    dmg: VehicleDamageWords,
    restMap: WeakMap<THREE.BufferGeometry, Float32Array> = restPositionsByGeometry,
    skipWheelNames?: ReadonlySet<string>,
): number {
    let totalMoved = 0;
    const targets: readonly VehicleDeformTarget[] = Array.isArray(sceneOrTargets)
        ? sceneOrTargets
        : [{ object: sceneOrTargets as THREE.Object3D }];

    for (let ti = 0; ti < targets.length; ti++) {
        const target = targets[ti]!;
        const root = target.object;
        const restPivot = target.restPivot;
        const wheelSet = skipWheelNames ?? wheelNamesByTarget.get(root);
        root.updateMatrixWorld(true);
        _invSceneRoot.copy(root.matrixWorld).invert();

        root.traverse((obj) => {
            if (!(obj as THREE.Mesh).isMesh || isBarycentricDecalRing(obj)) return;
            if (isWheelSubtree(obj, root, wheelSet)) return;
            const mesh = obj as THREE.Mesh;
            const geom = mesh.geometry;
            const posAttr = geom.getAttribute("position") as THREE.BufferAttribute | undefined;
            if (!posAttr || !(posAttr.array instanceof Float32Array)) return;

            let rest = restMap.get(geom);
            if (!rest) {
                rest = new Float32Array(posAttr.array);
                restMap.set(geom, rest);
            }

            _meshRelPos.setFromMatrixPosition(mesh.matrixWorld).applyMatrix4(_invSceneRoot);
            _partPivotScratch[0] = _meshRelPos.x + (restPivot?.[0] ?? 0);
            _partPivotScratch[1] = _meshRelPos.y + (restPivot?.[1] ?? 0);
            _partPivotScratch[2] = _meshRelPos.z + (restPivot?.[2] ?? 0);

            const deformed = posAttr.array as Float32Array;
            const moved = deformMeshPositionsDyadic(rest, deformed, dmg, _deformOpts);
            if (moved === 0) return;

            totalMoved += moved;
            posAttr.needsUpdate = true;
            geom.computeVertexNormals();
            geom.computeBoundingBox();
            geom.computeBoundingSphere();
            geom.boundsTree?.refit();

            const meshIndex = geom.index ? (geom.index.array as ArrayLike<number>) : null;
            for (let i = 0; i < mesh.children.length; i++) {
                const child = mesh.children[i]!;
                if (child instanceof DecalRingMesh) {
                    child.refit(mesh);
                    continue;
                }
                if (!isBarycentricDecalRing(child) || child.activeVertexCount <= 0) continue;
                const decalPos = child.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
                if (!decalPos || !(decalPos.array instanceof Float32Array)) continue;
                const decalNorm = child.geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
                const decalNormArr = decalNorm && decalNorm.array instanceof Float32Array ? decalNorm.array : null;
                refitBarycentricDecals(
                    deformed,
                    meshIndex,
                    decalPos.array,
                    decalNormArr,
                    child.srcTriIndices,
                    child.srcBarycentrics,
                    child.activeVertexCount,
                );
                decalPos.needsUpdate = true;
                if (decalNorm) decalNorm.needsUpdate = true;
            }
        });
    }
    return totalMoved;
}

export function flushDirtyVehicleDamage(
    world: World,
    resolveTargets: (
        vehicleEnt: Entity,
    ) => THREE.Object3D | readonly VehicleDeformTarget[] | null | undefined = (e) =>
        vehicleTargetsByEntity.get(e),
    restMap: WeakMap<THREE.BufferGeometry, Float32Array> = restPositionsByGeometry,
): number {
    const dirty = world.query(dirtyVehicleDamageQuery);
    if (dirty.length === 0) return 0;
    for (let i = 0; i < dirty.length; i++) {
        const ent = dirty[i]!;
        const dmg = ent.get(VehicleDamageTrait);
        const targets = resolveTargets(ent);
        if (dmg && targets) {
            deformVehicleSceneAndRefitDecals(targets, dmg, restMap);
        }
        if (ent.isAlive() && ent.has(DamageDirty)) {
            ent.remove(DamageDirty);
        }
    }
    return dirty.length;
}

export function isRevoluteSideDoor(rt: JointRuntime): boolean {
    return (
        rt.kind === "revolute" &&
        (rt.role === "door_fl" || rt.role === "door_fr" || rt.role === "door_rl" || rt.role === "door_rr")
    );
}

export function driveDoorToDetent(
    rt: JointRuntime,
    detent: DoorDetentState,
    detentMap: Map<string, DoorDetentState>,
    pendingSlamSet: Set<string>,
): void {
    if (rt.detached || !rt.limits) return;
    detentMap.set(rt.nodeName, detent);
    if (!isRevoluteSideDoor(rt)) {
        rt.applyTarget(
            detent === DOOR_DETENT_STATE.LATCHED ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits),
        );
        return;
    }
    const closed = closedTargetForLimits(rt.limits);
    const wasOpen = Math.abs(rt.getCoordinate() - closed) > DOOR_LATCH_CLOSE_TOL_RAD;
    applyDoorDetentState(rt, detent);
    if (detent === DOOR_DETENT_STATE.LATCHED && wasOpen) {
        pendingSlamSet.add(rt.nodeName);
    } else {
        pendingSlamSet.delete(rt.nodeName);
    }
}

export function cycleJointRuntimeDetent(
    rt: JointRuntime | null | undefined,
    detentMap: Map<string, DoorDetentState>,
    pendingSlamSet: Set<string>,
): void {
    if (!rt || rt.detached || !rt.limits || !rt.drive || rt.drive.stiffness === undefined) return;
    if (isRevoluteSideDoor(rt)) {
        const cur =
            detentMap.get(rt.nodeName) ??
            (isJointOpen(rt) ? DOOR_DETENT_STATE.OPEN_DETENT : DOOR_DETENT_STATE.LATCHED);
        const next: DoorDetentState =
            cur === DOOR_DETENT_STATE.LATCHED
                ? DOOR_DETENT_STATE.AJAR_CLICK
                : cur === DOOR_DETENT_STATE.AJAR_CLICK
                  ? DOOR_DETENT_STATE.OPEN_DETENT
                  : DOOR_DETENT_STATE.LATCHED;
        driveDoorToDetent(rt, next, detentMap, pendingSlamSet);
        return;
    }
    const target = isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits);
    rt.applyTarget(target);
}

export interface TorqueImpulseReceiver {
    applyTorqueImpulse(torque: { x: number; y: number; z: number }, wakeUp: boolean): void;
}

export function stepPendingDoorSlams(
    joints: Pick<KhrVehicleJointsHandle, "getJointRuntime">,
    chassisBody: TorqueImpulseReceiver | null,
    chassisMassKg: number,
    bodyZAxis: readonly [number, number, number],
    pendingSlamSet: Set<string>,
): number {
    if (pendingSlamSet.size === 0) return 0;
    _slamNamesScratch.length = 0;
    for (const name of pendingSlamSet) {
        _slamNamesScratch.push(name);
    }
    let slammed = 0;
    for (let i = 0; i < _slamNamesScratch.length; i++) {
        const slamName = _slamNamesScratch[i]!;
        const rt = joints.getJointRuntime(slamName);
        if (!rt || rt.detached || !rt.limits) {
            pendingSlamSet.delete(slamName);
            continue;
        }
        const closed = closedTargetForLimits(rt.limits);
        if (Math.abs(rt.getCoordinate() - closed) <= DOOR_LATCH_CLOSE_TOL_RAD) {
            pendingSlamSet.delete(slamName);
            rt.unlatched = false;
            rt.positionTarget = closed;
            applyClosedLatch(rt);
            if (chassisBody) {
                const sideSign: 1 | -1 = rt.role === "door_fr" || rt.role === "door_rr" ? -1 : 1;
                computeDoorSlamTorqueImpulse(sideSign, chassisMassKg, bodyZAxis, _slamTorqueScratch);
                chassisBody.applyTorqueImpulse(
                    { x: _slamTorqueScratch[0], y: _slamTorqueScratch[1], z: _slamTorqueScratch[2] },
                    true,
                );
            }
            slammed++;
        }
    }
    _slamNamesScratch.length = 0;
    return slammed;
}

export function ensureVehicleHeadlights(bundle: KhrAssetBundle): THREE.SpotLight[] {
    bundle.scene.updateMatrixWorld(true);
    const existing: THREE.SpotLight[] = [];
    bundle.scene.traverse((node) => {
        if ((node as THREE.SpotLight).isSpotLight === true) {
            existing.push(node as THREE.SpotLight);
        }
    });

    if (existing.length > 0) {
        for (let i = 0; i < existing.length; i++) {
            const spot = existing[i]!;
            let inScene = false;
            let cur: THREE.Object3D | null = spot.target;
            while (cur) {
                if (cur === bundle.scene) {
                    inScene = true;
                    break;
                }
                cur = cur.parent;
            }
            if (!inScene) {
                spot.target.position.set(spot.position.x, spot.position.y - 0.15, spot.position.z + 4.0);
                bundle.scene.add(spot.target);
            } else if (spot.target.position.z < spot.position.z && spot.target.parent === bundle.scene) {
                spot.target.position.set(spot.position.x, spot.position.y - 0.15, spot.position.z + 4.0);
            } else if (spot.target.parent === spot && spot.target.position.z < 0) {
                spot.target.position.set(0, -0.15, 4.0);
            }
            spot.intensity = Math.max(spot.intensity, 520);
            spot.distance = Math.max(spot.distance || 0, 68);
            spot.decay = 1.35;
            spot.penumbra = Math.max(spot.penumbra, 0.28);
        }
        return existing;
    }

    const socketL = bundle.socketPoses?.Socket_Headlight_L?.position ?? bundle.sockets?.Socket_Headlight_L;
    const socketR = bundle.socketPoses?.Socket_Headlight_R?.position ?? bundle.sockets?.Socket_Headlight_R;

    let posL: THREE.Vector3 | null = socketL ? new THREE.Vector3(socketL[0], socketL[1], socketL[2]) : null;
    let posR: THREE.Vector3 | null = socketR ? new THREE.Vector3(socketR[0], socketR[1], socketR[2]) : null;

    if (!posL || !posR) {
        _hlBox.setFromObject(bundle.scene);
        if (_hlBox.isEmpty() || !Number.isFinite(_hlBox.min.x) || !Number.isFinite(_hlBox.max.z)) {
            return [];
        }
        const hw = Math.max(0.45, (_hlBox.max.x - _hlBox.min.x) * 0.5);
        const hh = _hlBox.min.y + (_hlBox.max.y - _hlBox.min.y) * 0.5;
        const hl = _hlBox.max.z - 0.02;
        posL = posL ?? new THREE.Vector3(hw * 0.7, hh, hl);
        posR = posR ?? new THREE.Vector3(-hw * 0.7, hh, hl);
    }

    const makeLamp = (name: string, pos: THREE.Vector3): THREE.SpotLight => {
        const spot = new THREE.SpotLight(0xfff6e5, 520, 68, 0.58, 0.28, 1.35);
        spot.name = name;
        spot.position.copy(pos);
        spot.target.name = `${name}_Target`;
        spot.target.position.set(pos.x, pos.y - 0.15, pos.z + 4.0);
        bundle.scene.add(spot.target);
        bundle.scene.add(spot);
        return spot;
    };

    return [makeLamp("Kolmo_Headlight_L", posL), makeLamp("Kolmo_Headlight_R", posR)];
}

export const VEHICLE_SPAWN_DAMAGE_GRACE_S = 1.15;

export function vehicleDamageGraceOpen(ageS: number, graceS: number): boolean {
    return !(graceS > 0) || ageS >= graceS;
}

export function contactImpulseNs(forceN: number, timestepS: number): number {
    const dt = Math.min(timestepS > 0 ? timestepS : 1 / 60, 1 / 45);
    return forceN * dt;
}

export interface VehicleProps extends Omit<EcctrlVehicleProps, "ref" | "id" | "position" | "rotation" | "quaternion" | "carConfig" | "droneConfig"> {
    readonly id?: string;
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    /** Asset origin. The tire crown in that asset is `y = 0`, and that crown is the `ShapeCastWheel` origin. */
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly label?: string;
    readonly buoyant?: boolean;
    readonly headlights?: boolean;
    /** Board the pilot into this vehicle automatically on first live physics frame (`default: false`). */
    readonly defaultPiloted?: boolean;
    readonly carConfig?: Partial<KhrCarConfig>;
    readonly droneConfig?: Partial<KhrDroneConfig>;
    readonly vehicleRef?: Ref<EcctrlVehicleHandle | null>;
    readonly jointsRef?: Ref<KhrVehicleJointsHandle | null>;
    readonly damageGraceS?: number;
}

const WHEELED_BOOSTER_WATER_CONFIG = Object.freeze({
    airThrustScale: 1,
});

export interface VehicleContactBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
    readonly minZ: number;
    readonly maxZ: number;
}

const DEFAULT_CONTACT_BOUNDS: VehicleContactBounds = {
    minX: -1.1,
    maxX: 1.1,
    minY: -0.5,
    maxY: 1.3,
    minZ: -2.35,
    maxZ: 2.35,
};

export function computeVehicleContactBounds(bundle: KhrAssetBundle): VehicleContactBounds {
    bundle.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(bundle.scene);
    if (box.isEmpty()) return DEFAULT_CONTACT_BOUNDS;
    const com = bundle.centerOfMass ?? [0, 0, 0];
    return {
        minX: box.min.x - com[0],
        maxX: box.max.x - com[0],
        minY: box.min.y - com[1],
        maxY: box.max.y - com[1],
        minZ: box.min.z - com[2],
        maxZ: box.max.z - com[2],
    };
}

function readSpawnQuat(
    rotation?: readonly [number, number, number],
    quaternion?: readonly [number, number, number, number],
): QuatTuple {
    if (quaternion) {
        const q = new THREE.Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize();
        return [q.x, q.y, q.z, q.w];
    }
    if (rotation) {
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation[0], rotation[1], rotation[2], "XYZ")).normalize();
        return [q.x, q.y, q.z, q.w];
    }
    return [0, 0, 0, 1];
}

interface ChassisMassSummary {
    readonly mass: number;
    readonly linearVelocity?: Vec3Tuple;
    readonly angularVelocity?: Vec3Tuple;
    readonly gravityFactor?: number;
}

function computeChassisMassProps(bodies: readonly KhrBodySpec[]): ChassisMassSummary {
    const dyn = bodies.filter((b) => !b.isKinematic && b.joint === null);
    if (dyn.length === 0) {
        throw new KhrValidationError("Vehicle: bundle has no dynamic rigid body for the chassis");
    }
    let mass = 0;
    for (const b of dyn) mass += b.mass;
    if (!(mass > 0)) {
        throw new KhrValidationError("Vehicle: chassis dynamic mass must be positive");
    }
    let gravityFactor: number | undefined;
    if (dyn.some((b) => b.gravityFactor !== undefined)) {
        gravityFactor = dyn[0]!.gravityFactor ?? 1;
    }
    let linearVelocity: Vec3Tuple | undefined;
    if (dyn.some((b) => b.linearVelocity !== undefined)) {
        let vx = 0, vy = 0, vz = 0;
        for (const b of dyn) {
            const lv = b.linearVelocity ?? [0, 0, 0];
            vx += lv[0] * b.mass;
            vy += lv[1] * b.mass;
            vz += lv[2] * b.mass;
        }
        linearVelocity = [vx / mass, vy / mass, vz / mass];
    }
    const rootDyn = dyn.find((b) => b.angularVelocity !== undefined);
    const angularVelocity: Vec3Tuple | undefined = rootDyn?.angularVelocity
        ? [rootDyn.angularVelocity[0], rootDyn.angularVelocity[1], rootDyn.angularVelocity[2]]
        : undefined;

    return {
        mass,
        ...(linearVelocity ? { linearVelocity } : {}),
        ...(angularVelocity ? { angularVelocity } : {}),
        ...(gravityFactor !== undefined ? { gravityFactor } : {}),
    };
}

function buildChassisColliders(bodies: readonly KhrBodySpec[]): Array<{ key: string; spec: KhrColliderSpec; massKg: number }> {
    const out: Array<{ key: string; spec: KhrColliderSpec; massKg: number }> = [];
    const one = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const b of bodies) {
        if (b.joint !== null || (b.isKinematic && b.hasExplicitMotion)) continue;
        const bodyMat = bodyPoseMatrix(b);
        const perColMass = !b.isKinematic && b.mass > 0 ? b.mass / Math.max(1, b.colliders.length) : 0;
        for (let idx = 0; idx < b.colliders.length; idx++) {
            const c = b.colliders[idx]!;
            const colMat = new THREE.Matrix4().compose(
                new THREE.Vector3().fromArray(c.localPosition),
                new THREE.Quaternion().fromArray(c.localQuaternion),
                one,
            );
            bodyMat.clone().multiply(colMat).decompose(pos, quat, scl);
            quat.normalize();
            out.push({
                key: `${b.nodeName}:${idx}`,
                massKg: perColMass,
                spec: {
                    ...c,
                    localPosition: [pos.x, pos.y, pos.z],
                    localQuaternion: [quat.x, quat.y, quat.z, quat.w],
                },
            });
        }
    }
    if (out.length === 0) {
        throw new KhrValidationError("Vehicle: chassis has no colliders");
    }
    return out;
}

function renderStockRapierCollider(key: string, c: KhrColliderSpec, massKg: number): React.JSX.Element {
    const cg = c.collisionGroups;
    const common = {
        position: c.localPosition,
        quaternion: c.localQuaternion,
        ...(massKg > 0 ? { mass: massKg } : { density: 0 }),
        ...(c.friction !== undefined ? { friction: c.friction } : {}),
        ...(c.restitution !== undefined ? { restitution: c.restitution } : {}),
        ...(c.frictionCombine !== undefined ? { frictionCombineRule: COMBINE_RULES[c.frictionCombine] } : {}),
        ...(c.restitutionCombine !== undefined ? { restitutionCombineRule: COMBINE_RULES[c.restitutionCombine] } : {}),
        ...(cg !== undefined ? { collisionGroups: cg, solverGroups: cg } : {}),
    };
    const { shape } = c;
    if (shape.type === "box") {
        const [sx, sy, sz] = shape.size;
        return <CuboidCollider key={key} args={[sx * 0.5, sy * 0.5, sz * 0.5]} {...common} />;
    }
    if (shape.type === "sphere") {
        return <BallCollider key={key} args={[shape.radius]} {...common} />;
    }
    if (shape.type === "cylinder") {
        return <CylinderCollider key={key} args={[shape.height * 0.5, shape.radiusTop]} {...common} />;
    }
    if (shape.type === "capsule") {
        return <CapsuleCollider key={key} args={[shape.height * 0.5, shape.radiusTop]} {...common} />;
    }
    if (shape.type === "convexHull") {
        return <ConvexHullCollider key={key} args={[shape.vertices]} {...common} />;
    }
    if (shape.type === "plane") {
        const hx = Math.max(0.001, shape.sizeX * 0.5);
        const hz = Math.max(0.001, shape.sizeZ * 0.5);
        return <CuboidCollider key={key} args={[hx, 0.001, hz]} {...common} />;
    }
    return (
        <TrimeshCollider
            key={key}
            args={[shape.vertices, shape.indices, KHR_TRIMESH_FLAGS] as unknown as [Float32Array, Uint32Array]}
            {...common}
        />
    );
}

function computeRotorLocalMatrix(
    node: THREE.Object3D,
    scene: THREE.Object3D,
    center: readonly [number, number, number],
    quaternion?: readonly [number, number, number, number],
): THREE.Matrix4 {
    const nodeToScene = new THREE.Matrix4();
    let cur: THREE.Object3D | null = node;
    while (cur && cur !== scene) {
        if (!cur.parent) throw new KhrValidationError(`Rotor node "${node.name}" is detached from bundle.scene`);
        cur.updateMatrix();
        nodeToScene.premultiply(cur.matrix);
        cur = cur.parent;
    }
    const slotInScene = new THREE.Matrix4().compose(
        new THREE.Vector3(center[0], center[1], center[2]),
        quaternion
            ? new THREE.Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize()
            : new THREE.Quaternion(),
        new THREE.Vector3(1, 1, 1),
    );
    return slotInScene.invert().multiply(nodeToScene);
}

function RotorVisualSlot({
    object,
    center,
    quaternion,
    scene,
    origin,
}: {
    readonly object: THREE.Object3D;
    readonly center: readonly [number, number, number];
    readonly quaternion?: readonly [number, number, number, number];
    readonly scene: THREE.Object3D;
    readonly origin?: SubtreeOrigin;
}): React.JSX.Element {
    const slotRef = useRef<THREE.Group | null>(null);
    useLayoutEffect(() => {
        const slot = slotRef.current;
        if (!slot?.parent) return;
        const snap = origin ?? captureSubtreeOrigins([object], scene).get(object)!;
        scene.updateMatrixWorld(true);
        const localMat = computeRotorLocalMatrix(object, scene, center, quaternion);
        if (snap.origParent) snap.origParent.remove(object);
        const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
        localMat.decompose(pos, quat, scl);
        object.position.copy(pos);
        object.quaternion.copy(quat.normalize());
        object.scale.copy(scl);
        slot.add(object);
        const untrack = registerMountedSubtree(snap.ownerScene, () => {
            const p = object.position.clone(), q = object.quaternion.clone(), s = object.scale.clone();
            if (object.parent === slot) slot.remove(object);
            restoreSubtreeOrigin(object, snap);
            return () => {
                if (snap.origParent) snap.origParent.remove(object);
                object.position.copy(p);
                object.quaternion.copy(q);
                object.scale.copy(s);
                slot.add(object);
            };
        });
        return () => {
            untrack();
            if (object.parent === slot) slot.remove(object);
            restoreSubtreeOrigin(object, snap);
        };
    }, [object, center, quaternion, scene, origin]);
    return <group ref={slotRef} />;
}

function StockEcctrlVehicle({
    bundle,
    position,
    rotation,
    quaternion,
    enable = true,
    enableCustomGravity = false,
    carConfig,
    droneConfig,
    waterConfig,
    linearVelocity,
    angularVelocity,
    gravityScale,
    vehicleRef,
    jointsRef,
    children,
    ...ecctrlRest
}: Omit<VehicleProps, "id" | "src" | "bundle" | "label" | "buoyant" | "headlights" | "defaultPiloted" | "damageGraceS"> & {
    readonly bundle: KhrAssetBundle;
}): React.JSX.Element {
    useMemo(() => assertSceneIdentityWorldScale(bundle.scene), [bundle]);
    const { world } = useRapier();
    const worldGravMag = Math.hypot(world.gravity.x, world.gravity.y, world.gravity.z);
    const refGrav = worldGravMag > 1e-4 ? worldGravMag : STANDARD_GRAVITY;
    const staticZeroG = !enableCustomGravity && worldGravMag <= 1e-6;

    const chassis = useMemo(() => computeChassisMassProps(bundle.bodies), [bundle]);
    const bodyPos: Vec3Tuple = position ? [position[0], position[1], position[2]] : [0, 0, 0];
    const bodyQuat = readSpawnQuat(rotation, quaternion);
    const collidersList = useMemo(() => buildChassisColliders(bundle.bodies), [bundle.bodies]);

    const solvedWheels = useMemo(
        () => solveWheelLoads(bundle.wheels, chassis.mass, undefined, 0.7, refGrav),
        [bundle.wheels, chassis.mass, refGrav],
    );
    const rotorOrigins = useMemo(
        () =>
            captureSubtreeOrigins(
                [...bundle.wheels.map((w) => w.object), ...bundle.propellers.map((p) => p.object)],
                bundle.scene,
            ),
        [bundle.wheels, bundle.propellers, bundle.scene],
    );

    const innerRef = useRef<EcctrlVehicleHandle | null>(null);
    const extVehicleCleanup = useRef<(() => void) | null>(null);
    const internalJointsRef = useRef<KhrVehicleJointsHandle | null>(null);
    const extJointsCleanup = useRef<(() => void) | null>(null);

    const assignJointsRef = useCallback(
        (handle: KhrVehicleJointsHandle | null) => {
            internalJointsRef.current = handle;
            if (extJointsCleanup.current) {
                extJointsCleanup.current();
                extJointsCleanup.current = null;
            }
            if (handle) {
                extJointsCleanup.current = assignRef(jointsRef, handle) ?? null;
            } else {
                assignRef(jointsRef, null);
            }
        },
        [jointsRef],
    );

    const assignVehicleRef = useCallback(
        (handle: EcctrlVehicleHandle | null) => {
            innerRef.current = handle;
            if (extVehicleCleanup.current) {
                extVehicleCleanup.current();
                extVehicleCleanup.current = null;
            }
            if (handle) {
                extVehicleCleanup.current = assignRef(vehicleRef, handle) ?? null;
            } else {
                assignRef(vehicleRef, null);
            }
        },
        [vehicleRef],
    );

    const omiSteerAngle = useMemo(() => {
        let maxSteer = 0;
        for (const w of bundle.wheels) {
            if (w.steer && w.maxSteeringAngle !== undefined && w.maxSteeringAngle > maxSteer) {
                maxSteer = w.maxSteeringAngle;
            }
        }
        return maxSteer > 0 ? maxSteer : undefined;
    }, [bundle.wheels]);

    const chassisMassKg = chassis.mass;
    const mergedCarConfig = useMemo<EcctrlVehicleProps["carConfig"]>(
        () => ({
            engineHorsepower: Math.max(80, Math.round(chassisMassKg * 0.14)),
            ...(omiSteerAngle !== undefined ? { maxSteerAngle: omiSteerAngle } : {}),
            ...bundle.tune,
            ...carConfig,
        }),
        [chassisMassKg, omiSteerAngle, bundle.tune, carConfig],
    );

    const mergedDroneConfig = useMemo<EcctrlVehicleProps["droneConfig"]>(() => {
        const raw = bundle.droneTune || droneConfig ? { ...bundle.droneTune, ...droneConfig } : undefined;
        if (!raw) return undefined;
        const { controlMode, ...rest } = raw;
        const normalizedMode: "VELOCITY" | "POSITION" | undefined =
            controlMode === "POSITION" ? "POSITION" : controlMode !== undefined ? "VELOCITY" : undefined;
        return normalizedMode !== undefined ? { ...rest, controlMode: normalizedMode } : rest;
    }, [bundle.droneTune, droneConfig]);

    const isWheeledBooster = bundle.wheels.length > 0 && bundle.propellers.length > 0 && !bundle.droneTune;
    const effWaterConfig = waterConfig ?? (isWheeledBooster ? WHEELED_BOOSTER_WATER_CONFIG : undefined);
    const effLinVel = linearVelocity ?? chassis.linearVelocity;
    const effAngVel = angularVelocity ?? chassis.angularVelocity;
    const effGravScale = gravityScale ?? chassis.gravityFactor;
    const wheelEnable = enable && !staticZeroG;

    return (
        <>
            <EcctrlVehicle
                ref={assignVehicleRef}
                enable={enable}
                canSleep
                enableCustomGravity={enableCustomGravity}
                position={bodyPos}
                quaternion={bodyQuat}
                {...(effLinVel !== undefined ? { linearVelocity: effLinVel } : {})}
                {...(effAngVel !== undefined ? { angularVelocity: effAngVel } : {})}
                {...(effGravScale !== undefined ? { gravityScale: effGravScale } : {})}
                carConfig={mergedCarConfig}
                droneConfig={mergedDroneConfig}
                {...(effWaterConfig !== undefined ? { waterConfig: effWaterConfig } : {})}
                {...ecctrlRest}
            >
                <BundleSceneHost bundle={bundle} owner="EcctrlVehicle" />
                {children}
                {collidersList.map(({ key, spec, massKg }) => renderStockRapierCollider(key, spec, massKg))}
                {solvedWheels.map(({ tag, cornerMassKg, springK, dampingC, mountPos }) => {
                    const wheelVol = Math.max(Math.PI * tag.radius * tag.radius * tag.width, 1e-6);
                    const wheelModelDensity = tag.wheelDensity ?? (UNSPRUNG_CORNER_RATIO * cornerMassKg) / wheelVol;
                    const tagWheelProps: Partial<Omit<ShapeCastWheelProps, "ref" | "key" | "children">> = {
                        rayLength: tag.travel,
                        rayShapeR: tag.radius,
                        rayShapeH: tag.width * 0.5,
                        wheelModelRadius: tag.radius,
                        wheelModelDensity,
                        springK,
                        dampingC,
                        steerWheel: tag.steer,
                        driveWheel: tag.drive,
                        brakeWheel: tag.brake,
                        maxBrakeTorque: tag.maxBrakeTorque ?? cornerMassKg * refGrav * tag.radius,
                        ...(tag.steerInvert !== undefined ? { steerInvert: tag.steerInvert } : {}),
                        ...(tag.driveTorqueWeight !== undefined ? { driveTorqueWeight: tag.driveTorqueWeight } : {}),
                        ...(tag.rollingResistanceCoef !== undefined ? { rollingResistanceCoef: tag.rollingResistanceCoef } : {}),
                        ...(tag.tireGripFactor !== undefined ? { tireGripFactor: tag.tireGripFactor } : {}),
                        ...(tag.latFrictionEllipseScale !== undefined ? { latFrictionEllipseScale: tag.latFrictionEllipseScale } : {}),
                        ...(tag.relaxLngRate !== undefined ? { relaxLngRate: tag.relaxLngRate } : {}),
                        ...(tag.relaxLatRate !== undefined ? { relaxLatRate: tag.relaxLatRate } : {}),
                        ...(tag.lngSlipRatioCurveData !== undefined ? { lngSlipRatioCurveData: tag.lngSlipRatioCurveData } : {}),
                        ...(tag.latSlipRatioCurveData !== undefined ? { latSlipRatioCurveData: tag.latSlipRatioCurveData } : {}),
                    };
                    const visual = (
                        <RotorVisualSlot
                            object={tag.object}
                            center={tag.position}
                            quaternion={tag.quaternion}
                            scene={bundle.scene}
                            origin={rotorOrigins.get(tag.object)}
                        />
                    );
                    if (!wheelEnable) {
                        return (
                            <group
                                key={`${tag.nodeName}:off`}
                                name={tag.nodeName}
                                position={[tag.position[0], tag.position[1], tag.position[2]]}
                                quaternion={tag.quaternion ?? [0, 0, 0, 1]}
                            >
                                {visual}
                            </group>
                        );
                    }
                    return (
                        <ShapeCastWheel
                            key={tag.nodeName}
                            name={tag.nodeName}
                            position={mountPos}
                            quaternion={tag.quaternion ?? [0, 0, 0, 1]}
                            {...tagWheelProps}
                            enable
                        >
                            {visual}
                        </ShapeCastWheel>
                    );
                })}
                {bundle.propellers.map((tag: EcctrlPropellerTag) => {
                    const visual = (
                        <RotorVisualSlot
                            object={tag.object}
                            center={tag.position}
                            quaternion={tag.quaternion}
                            scene={bundle.scene}
                            origin={rotorOrigins.get(tag.object)}
                        />
                    );
                    if (!enable) {
                        return (
                            <group
                                key={`${tag.nodeName}:off`}
                                name={tag.nodeName}
                                position={[tag.position[0], tag.position[1], tag.position[2]]}
                                quaternion={tag.quaternion ?? [0, 0, 0, 1]}
                            >
                                {visual}
                            </group>
                        );
                    }
                    return (
                        <ThrustPropeller
                            key={tag.nodeName}
                            name={tag.nodeName}
                            position={[tag.position[0], tag.position[1], tag.position[2]]}
                            quaternion={tag.quaternion ?? [0, 0, 0, 1]}
                            debug={false}
                            maxThrust={tag.maxThrust}
                            {...(tag.torqueRatio !== undefined ? { torqueRatio: tag.torqueRatio } : tag.spinVisual === false ? { torqueRatio: 0 } : {})}
                            {...(tag.spinVisual === false ? { propellerModelUpdate: false } : {})}
                            {...(tag.invertThrust !== undefined ? { invertThrust: tag.invertThrust } : {})}
                            {...(tag.invertTorque !== undefined ? { invertTorque: tag.invertTorque } : {})}
                            {...(tag.boostMultiplier !== undefined ? { boostMultiplier: tag.boostMultiplier } : {})}
                            {...(tag.idleSpin !== undefined ? { idleSpin: tag.idleSpin } : {})}
                            enable
                        >
                            {visual}
                        </ThrustPropeller>
                    );
                })}
            </EcctrlVehicle>
            <KhrVehicleJoints
                bundleScene={bundle.scene}
                bodies={bundle.bodies}
                vehicleRef={innerRef}
                spawnPos={bodyPos}
                spawnQuat={bodyQuat}
                enableCustomGravity={enableCustomGravity}
                linearVelocity={effLinVel}
                angularVelocity={effAngVel}
                gravityScale={effGravScale}
                userData={ecctrlRest.userData}
                partRigidBodyProps={{
                    ...(ecctrlRest.ccd !== undefined ? { ccd: ecctrlRest.ccd } : {}),
                    ...(ecctrlRest.softCcdPrediction !== undefined ? { softCcdPrediction: ecctrlRest.softCcdPrediction } : {}),
                    ...(ecctrlRest.canSleep !== undefined ? { canSleep: ecctrlRest.canSleep } : {}),
                    ...(ecctrlRest.dominanceGroup !== undefined ? { dominanceGroup: ecctrlRest.dominanceGroup } : {}),
                    ...(ecctrlRest.linearDamping !== undefined ? { linearDamping: ecctrlRest.linearDamping } : {}),
                    ...(ecctrlRest.angularDamping !== undefined ? { angularDamping: ecctrlRest.angularDamping } : {}),
                    ...(ecctrlRest.additionalSolverIterations !== undefined ? { additionalSolverIterations: ecctrlRest.additionalSolverIterations } : {}),
                }}
                jointsRef={assignJointsRef}
            />
        </>
    );
}

function MountedVehicle({
    id,
    bundle,
    position,
    rotation,
    quaternion,
    label,
    buoyant = false,
    headlights = true,
    defaultPiloted = false,
    vehicleRef: externalVehicleRef,
    jointsRef: externalJointsRef,
    damageGraceS = VEHICLE_SPAWN_DAMAGE_GRACE_S,
    onContactForce: externalOnContactForce,
    ...ecctrlRest
}: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly bundle: KhrAssetBundle }): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const { world: rapierWorld } = useRapier();
    const lights = useMemo(() => {
        preserveNearestTextures(bundle.scene, false);
        return ensureVehicleHeadlights(bundle);
    }, [bundle]);
    const clonedGeos = useMemo(() => cloneDeformableVehicleGeometries(bundle), [bundle]);
    useStrictModeDispose(clonedGeos, (geos) => {
        for (let i = 0; i < geos.length; i++) {
            geos[i]!.dispose();
        }
    });
    const vehicleRef = useRef<EcctrlVehicleHandle | null>(null);
    const jointsRef = useRef<KhrVehicleJointsHandle | null>(null);
    const spawnedAtRef = useRef(0);
    if (spawnedAtRef.current === 0) spawnedAtRef.current = performance.now();
    const doorDetentMapRef = useRef(new Map<string, DoorDetentState>());
    const pendingSlamSetRef = useRef(new Set<string>());
    const vehEnt = useVehicleEntity({
        id,
        label: label ?? id,
        bundle,
        vehicleRef,
        jointsRef,
        lights,
        headlightsOn: headlights,
        defaultPiloted,
    });
    const getBody = useCallback(() => vehicleRef.current?.body ?? null, []);
    const getVehicle = useCallback(() => vehicleRef.current, []);
    usePlayBuoyancy(buoyant, getBody, getVehicle);

    const wheelNames = useMemo(() => new Set(bundle.wheels.map((w) => w.nodeName)), [bundle.wheels]);
    const contactBounds = useMemo(() => computeVehicleContactBounds(bundle), [bundle]);
    const deformTargets = useMemo<readonly VehicleDeformTarget[]>(() => {
        const out: VehicleDeformTarget[] = [{ object: bundle.scene }];
        for (let i = 0; i < bundle.bodies.length; i++) {
            const b = bundle.bodies[i]!;
            if (b.joint && b.object !== bundle.scene) {
                out.push({ object: b.object, restPivot: b.localPosition });
            }
        }
        return out;
    }, [bundle]);

    useEffect(() => {
        const ent = vehEnt.current;
        if (!ent) return;
        vehicleTargetsByEntity.set(ent, deformTargets);
        for (let i = 0; i < deformTargets.length; i++) {
            wheelNamesByTarget.set(deformTargets[i]!.object, wheelNames);
        }
        return () => {
            if (vehicleTargetsByEntity.get(ent) === deformTargets) {
                vehicleTargetsByEntity.delete(ent);
            }
        };
    }, [vehEnt, deformTargets, wheelNames]);

    const handleContactForce = useCallback(
        (payload: ContactForcePayload) => {
            externalOnContactForce?.(payload);
            const ageS = (performance.now() - spawnedAtRef.current) / 1000;
            if (!vehicleDamageGraceOpen(ageS, damageGraceS)) return;
            const ent = vehEnt.current;
            const chassisBody = vehicleRef.current?.body ?? payload.target.rigidBody ?? null;
            if (!ent || !chassisBody || !isLiveRapierBody(rapierWorld, chassisBody)) return;

            const impulseNs = contactImpulseNs(payload.totalForceMagnitude, rapierWorld.timestep);

            const ct = chassisBody.translation();
            const cr = chassisBody.rotation();
            _cfInvQuat.set(cr.x, cr.y, cr.z, cr.w).invert();

            const dir = payload.maxForceDirection;
            _cfDirVec.set(dir.x, dir.y, dir.z).applyQuaternion(_cfInvQuat);
            if (_cfDirVec.lengthSq() > 1e-8) _cfDirVec.normalize();
            else _cfDirVec.set(0, 0, -1);

            const ot = payload.other.collider.translation();
            _cfLocalVec.set(ot.x - ct.x, ot.y - ct.y, ot.z - ct.z).applyQuaternion(_cfInvQuat);
            if (_cfLocalVec.lengthSq() < 0.04) {
                const tt = payload.target.collider.translation();
                _cfLocalVec.set(tt.x - ct.x, tt.y - ct.y, tt.z - ct.z).applyQuaternion(_cfInvQuat);
            }
            if (_cfLocalVec.lengthSq() < 0.04) {
                const halfExtentZ = Math.max(Math.abs(contactBounds.minZ), Math.abs(contactBounds.maxZ));
                _cfLocalVec.copy(_cfDirVec).multiplyScalar(-Math.max(0.5, halfExtentZ * 0.7));
            }
            _cfLocalVec.x = Math.max(contactBounds.minX, Math.min(contactBounds.maxX, _cfLocalVec.x));
            _cfLocalVec.y = Math.max(contactBounds.minY, Math.min(contactBounds.maxY, _cfLocalVec.y));
            _cfLocalVec.z = Math.max(contactBounds.minZ, Math.min(contactBounds.maxZ, _cfLocalVec.z));
            if (_cfLocalVec.dot(_cfDirVec) > 0) {
                _cfDirVec.negate();
            }

            _cfLocalPos[0] = _cfLocalVec.x;
            _cfLocalPos[1] = _cfLocalVec.y;
            _cfLocalPos[2] = _cfLocalVec.z;
            _cfLocalDir[0] = _cfDirVec.x;
            _cfLocalDir[1] = _cfDirVec.y;
            _cfLocalDir[2] = _cfDirVec.z;

            applyVehicleContactForce(ent, _cfLocalPos, _cfLocalDir, impulseNs);
        },
        [externalOnContactForce, vehEnt, rapierWorld, damageGraceS, contactBounds],
    );

    useFrame(() => {
        if (!play.postStepCameraRig) {
            flushDirtyVehicleDamage(world);
        }

        const j = jointsRef.current;
        const v = vehicleRef.current;
        if (j && v?.body && pendingSlamSetRef.current.size > 0 && isLiveRapierBody(rapierWorld, v.body)) {
            _slamBodyZAxis[0] = v.bodyZAxis.x;
            _slamBodyZAxis[1] = v.bodyZAxis.y;
            _slamBodyZAxis[2] = v.bodyZAxis.z;
            stepPendingDoorSlams(
                j,
                v.body,
                bundle.totalDynamicMass || 1400,
                _slamBodyZAxis,
                pendingSlamSetRef.current,
            );
        }
    });

    const handleDoorClick = useCallback(
        (e: { stopPropagation: () => void; object: THREE.Object3D }) => {
            const j = jointsRef.current;
            if (!j) return;
            const hitRt = j.resolveHitJoint(e.object);
            if (!hitRt) return;
            e.stopPropagation();
            cycleJointRuntimeDetent(hitRt, doorDetentMapRef.current, pendingSlamSetRef.current);
        },
        [],
    );

    const handleVehicleRef = useCallback(
        (h: EcctrlVehicleHandle | null) => {
            vehicleRef.current = h;
            const c1 = assignHandle(externalVehicleRef, h);
            const c2 = vehEnt.attachRef(h);
            if (!h) return;
            return () => {
                if (vehicleRef.current === h) vehicleRef.current = null;
                c1?.();
                c2?.();
            };
        },
        [externalVehicleRef, vehEnt],
    );

    const handleJointsRef = useCallback(
        (jh: KhrVehicleJointsHandle | null) => {
            jointsRef.current = jh;
            const c1 = assignHandle(externalJointsRef, jh);
            const c2 = vehEnt.attachJointsRef(jh);
            if (!jh) return;
            return () => {
                if (jointsRef.current === jh) jointsRef.current = null;
                c1?.();
                c2?.();
            };
        },
        [externalJointsRef, vehEnt],
    );

    return (
        <group onClick={handleDoorClick}>
            <StockEcctrlVehicle
                bundle={bundle}
                vehicleRef={handleVehicleRef}
                jointsRef={handleJointsRef}
                position={position}
                rotation={rotation}
                quaternion={quaternion}
                onContactForce={handleContactForce}
                {...ecctrlRest}
            />
        </group>
    );
}

function ClonedBundleVehicle(props: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly raw: KhrAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

function LoadedVehicle(props: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly src: string }): React.JSX.Element {
    const { src, ...rest } = props;
    const bundle = useKhrGlb(src);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    const play = useContext(PlayContext);
    if (!play) {
        if (!props.bundle) {
            throw new Error(`Kolmo <Vehicle> outside <Game> requires a "bundle" prop.`);
        }
        const {
            bundle,
            id: _id,
            src: _src,
            label: _label,
            buoyant: _buoyant,
            headlights: _headlights,
            defaultPiloted: _defaultPiloted,
            damageGraceS: _damageGraceS,
            ...rest
        } = props;
        return <StockEcctrlVehicle {...rest} bundle={bundle} />;
    }
    const id = props.id ?? "vehicle";
    if (props.bundle) {
        const { bundle, src: _src, id: _id, ...rest } = props;
        return <ClonedBundleVehicle {...rest} id={id} raw={bundle} />;
    }
    if (!props.src) {
        throw new Error(`Kolmo <Vehicle id="${id}"> requires either "src" or "bundle".`);
    }
    const { src, bundle: _bundle, id: _id, ...rest } = props;
    return (
        <KolmoAssetBoundary>
            <LoadedVehicle {...rest} id={id} src={src} />
        </KolmoAssetBoundary>
    );
}
