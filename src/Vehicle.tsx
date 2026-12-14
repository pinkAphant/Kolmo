import React, { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import {
    BallCollider,
    CapsuleCollider,
    CoefficientCombineRule,
    ConvexHullCollider,
    CuboidCollider,
    CylinderCollider,
    RigidBody,
    TrimeshCollider,
    useRapier,
    type ContactForcePayload,
    type RapierRigidBody,
    type RigidBodyProps,
} from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Entity, World } from "koota";
import {
    ATTACHED_PANEL_INTERACTION_GROUPS,
    DETACHED_PANEL_INTERACTION_GROUPS,
    DOOR_LATCH_CLOSE_TOL_RAD,
    KHR_TRIMESH_FLAGS,
    KhrValidationError,
    STANDARD_GRAVITY,
    assertSceneIdentityWorldScale,
    bodyPoseMatrix,
    captureSubtreeOrigins,
    closedTargetForLimits,
    configureJointDrive,
    createRapierImpulseJoint,
    isAttachedPanelInteractionGroups,
    isJointOpen,
    isLiveRapierBody,
    measureJointCoordinate,
    openTargetForLimits,
    registerMountedSubtree,
    resolveHitJoint,
    restoreSubtreeOrigin,
    solveWheelLoads,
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
import { BundleSceneHost, KhrCollider, assignRef, useKhrGlb } from "@khr3/core/react";
import {
    mergeVehiclePanelUserData,
    planVehicleJointParts,
    type KhrVehicleJointsHandle,
    type PlannedVehiclePart,
} from "@khr3/core/ecctrl";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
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
    usePlayRuntimeSelector,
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
const _panelQ1 = new THREE.Quaternion();
const _panelQ2 = new THREE.Quaternion();
const _panelSockPos = new THREE.Vector3();
const _panelP = new THREE.Vector3();
const _panelW = new THREE.Vector3();
const _panelV = new THREE.Vector3();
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

export interface LockedPanelRuntime extends JointRuntime {
    readonly isLockedClosed: () => boolean;
    readonly stepClosingLock: (dt: number) => boolean;
}

/**
 * Builds a vehicle panel `JointRuntime` that keeps `childBody` disabled (`setEnabled(false)`)
 * and `object` parented directly on `Chassis` whenever closed and intact (`0.000 mm` jiggle at any speed),
 * enabling the live Rapier `ImpulseJoint` body only while opening, open, closing, unlatched, or detached.
 */
export function createLockableVehiclePanelRuntime(params: {
    readonly rapier: typeof RAPIER;
    readonly world: RAPIER.World;
    readonly nodeName: string;
    readonly role: string | null;
    readonly kind: "fixed" | "revolute" | "prismatic";
    readonly object: THREE.Object3D;
    readonly axisParent: readonly [number, number, number];
    readonly anchorParent: readonly [number, number, number];
    readonly restRelParentQuat: readonly [number, number, number, number];
    readonly limits: [number, number] | null;
    readonly drive: JointRuntime["drive"];
    readonly breakaway?: KhrBodySpec["breakaway"];
    readonly rapierJoint: RAPIER.ImpulseJoint;
    readonly parentBody: RAPIER.RigidBody;
    readonly childBody: RAPIER.RigidBody;
    readonly rebuildJoint: () => RAPIER.ImpulseJoint;
    readonly onSlotActiveChange?: (inSlot: boolean) => void;
}): LockedPanelRuntime {
    const {
        rapier,
        world,
        nodeName,
        role,
        kind,
        object,
        axisParent,
        anchorParent,
        restRelParentQuat,
        limits,
        drive,
        breakaway,
        rapierJoint,
        parentBody,
        childBody,
        rebuildJoint,
        onSlotActiveChange,
    } = params;

    let locked = false;
    let closingElapsedS = 0;
    let savedAttachedState: { groups: Array<[number, number]>; excludeVehicleRay: unknown } | null = null;

    const syncChildToChassisSocket = (): void => {
        if (!isLiveRapierBody(world, parentBody) || !isLiveRapierBody(world, childBody)) return;
        const pt = parentBody.translation();
        const pr = parentBody.rotation();
        const parentQuat = _panelQ1.set(pr.x, pr.y, pr.z, pr.w);
        const socketPos = _panelSockPos
            .set(anchorParent[0], anchorParent[1], anchorParent[2])
            .applyQuaternion(parentQuat)
            .add(_panelP.set(pt.x, pt.y, pt.z));
        const socketQuat = _panelQ2
            .set(restRelParentQuat[0], restRelParentQuat[1], restRelParentQuat[2], restRelParentQuat[3])
            .normalize()
            .premultiply(parentQuat);
        const v = parentBody.linvel();
        const w = parentBody.angvel();
        const com = parentBody.worldCom();
        const r = _panelP.set(socketPos.x - com.x, socketPos.y - com.y, socketPos.z - com.z);
        const wv = _panelW.set(w.x, w.y, w.z);
        const pointVel = r.crossVectors(wv, r).add(_panelV.set(v.x, v.y, v.z));
        childBody.setTranslation({ x: socketPos.x, y: socketPos.y, z: socketPos.z }, false);
        childBody.setRotation({ x: socketQuat.x, y: socketQuat.y, z: socketQuat.z, w: socketQuat.w }, false);
        childBody.setLinvel({ x: pointVel.x, y: pointVel.y, z: pointVel.z }, false);
        childBody.setAngvel({ x: w.x, y: w.y, z: w.z }, false);
    };

    const setLockedClosed = (nextLocked: boolean): void => {
        if (nextLocked) {
            closingElapsedS = 0;
            if (!locked) {
                locked = true;
                onSlotActiveChange?.(false);
            }
            if (isLiveRapierBody(world, childBody) && childBody.isEnabled()) {
                childBody.setEnabled(false);
            }
        } else if (locked) {
            locked = false;
            syncChildToChassisSocket();
            if (isLiveRapierBody(world, childBody) && !childBody.isEnabled()) {
                childBody.setEnabled(true);
            }
            onSlotActiveChange?.(true);
        }
    };

    const closedCoord = limits ? closedTargetForLimits(limits) : 0;

    const rt: LockedPanelRuntime = {
        nodeName,
        role,
        kind,
        object,
        axis: new THREE.Vector3(axisParent[0], axisParent[1], axisParent[2]).normalize(),
        limits,
        drive,
        positionTarget: drive?.positionTarget ?? closedCoord,
        velocityTarget: drive?.velocityTarget ?? 0,
        rapierJoint,
        parentBody,
        childBody,
        unlatched: false,
        detached: false,
        isLockedClosed: () => locked,
        getCoordinate: () => {
            if (locked) return closedCoord;
            if (!isLiveRapierBody(world, rt.parentBody) || !isLiveRapierBody(world, rt.childBody)) {
                return closedCoord;
            }
            return measureJointCoordinate(rt.parentBody, rt.childBody, kind, axisParent, anchorParent);
        },
        applyTarget: (target: number) => {
            if (!Number.isFinite(target)) {
                throw new KhrValidationError(`Joint "${nodeName}" target must be a finite number`);
            }
            if (rt.detached || !rt.rapierJoint || !drive || drive.stiffness === undefined) return;
            if (!world.getImpulseJoint(rt.rapierJoint.handle)) return;
            const wantsClosed = limits !== null && Math.abs(target - closedCoord) <= 1e-4;
            rt.unlatched = false;
            rt.positionTarget = target;
            closingElapsedS = 0;
            if (wantsClosed && locked) return;
            if (!wantsClosed && locked) {
                setLockedClosed(false);
            }
            if (limits && kind !== "fixed") {
                (rt.rapierJoint as RAPIER.RevoluteImpulseJoint).setLimits(limits[0], limits[1]);
            }
            configureJointDrive(rapier, rt.rapierJoint, kind, drive, target);
            if (isLiveRapierBody(world, parentBody) && parentBody.isDynamic() && parentBody.isEnabled()) {
                parentBody.wakeUp();
            }
            if (isLiveRapierBody(world, childBody) && childBody.isDynamic() && childBody.isEnabled()) {
                childBody.wakeUp();
            }
        },
        applyImpactImpulse: (impulseNs: number) => {
            if (rt.detached || !breakaway || !(impulseNs > 0)) {
                return rt.detached ? "detached" : rt.unlatched ? "unlatched" : "intact";
            }
            if (!isLiveRapierBody(world, childBody)) {
                return rt.detached ? "detached" : rt.unlatched ? "unlatched" : "intact";
            }
            if (impulseNs >= breakaway.breakImpulseNs) {
                if (locked) setLockedClosed(false);
                if (rt.rapierJoint && world.getImpulseJoint(rt.rapierJoint.handle)) {
                    world.removeImpulseJoint(rt.rapierJoint, true);
                }
                rt.rapierJoint = null;
                rt.detached = true;
                rt.unlatched = true;
                rt.positionTarget = null;
                const savedGroups: Array<[number, number]> = [];
                for (let i = 0; i < childBody.numColliders(); i++) {
                    const col = childBody.collider(i);
                    savedGroups.push([col.collisionGroups(), col.solverGroups()]);
                }
                savedAttachedState = {
                    groups: savedGroups,
                    excludeVehicleRay: (childBody.userData as { ecctrl?: Record<string, unknown> } | undefined)?.ecctrl?.excludeVehicleRay,
                };
                const ud = childBody.userData as { ecctrl?: Record<string, unknown> } | undefined;
                if (ud?.ecctrl) {
                    childBody.userData = { ...ud, ecctrl: { ...ud.ecctrl, excludeVehicleRay: false } };
                }
                for (let i = 0; i < childBody.numColliders(); i++) {
                    const col = childBody.collider(i);
                    if (isAttachedPanelInteractionGroups(col.collisionGroups())) {
                        col.setCollisionGroups(DETACHED_PANEL_INTERACTION_GROUPS);
                        col.setSolverGroups(DETACHED_PANEL_INTERACTION_GROUPS);
                    }
                }
                if (childBody.isDynamic() && childBody.isEnabled()) childBody.wakeUp();
                return "detached";
            }
            if (breakaway.latchImpulseNs !== undefined && impulseNs >= breakaway.latchImpulseNs && !rt.unlatched) {
                if (locked) setLockedClosed(false);
                rt.unlatched = true;
                rt.positionTarget = null;
                if (kind !== "fixed" && rt.rapierJoint && world.getImpulseJoint(rt.rapierJoint.handle)) {
                    const unit = rt.rapierJoint as RAPIER.UnitImpulseJoint;
                    unit.configureMotorPosition(0, 0, Math.min(drive?.damping ?? 1.5, 2.5));
                    if (limits) {
                        (rt.rapierJoint as RAPIER.RevoluteImpulseJoint).setLimits(limits[0], limits[1]);
                    }
                }
                if (childBody.isDynamic() && childBody.isEnabled()) childBody.wakeUp();
                return "unlatched";
            }
            return rt.unlatched ? "unlatched" : "intact";
        },
        stepClosingLock: (dt: number) => {
            if (locked || rt.detached || rt.unlatched || kind === "fixed" || !limits) return false;
            if (rt.positionTarget === null || Math.abs(rt.positionTarget - closedCoord) > 1e-4) return false;
            closingElapsedS += Math.max(0, dt);
            if (Math.abs(rt.getCoordinate() - closedCoord) <= Math.max(0.04, DOOR_LATCH_CLOSE_TOL_RAD) || closingElapsedS >= 0.85) {
                setLockedClosed(true);
                return true;
            }
            return false;
        },
        reattach: (options?: { maxDistanceM?: number }) => {
            if (!rt.detached) return "not_detached";
            if (!isLiveRapierBody(world, parentBody) || !isLiveRapierBody(world, childBody)) return "unavailable";
            if (options?.maxDistanceM !== undefined) {
                const pt = parentBody.translation();
                const pr = parentBody.rotation();
                const parentQuat = _panelQ1.set(pr.x, pr.y, pr.z, pr.w);
                const socketPos = _panelSockPos
                    .set(anchorParent[0], anchorParent[1], anchorParent[2])
                    .applyQuaternion(parentQuat)
                    .add(_panelP.set(pt.x, pt.y, pt.z));
                const ct = childBody.translation();
                if (_panelP.set(ct.x, ct.y, ct.z).distanceTo(socketPos) > options.maxDistanceM) return "too_far";
            }
            syncChildToChassisSocket();
            const saved = savedAttachedState;
            if (saved) {
                const n = Math.min(saved.groups.length, childBody.numColliders());
                for (let i = 0; i < n; i++) {
                    const col = childBody.collider(i);
                    col.setCollisionGroups(saved.groups[i]![0]);
                    col.setSolverGroups(saved.groups[i]![1]);
                }
                const ud = childBody.userData as { ecctrl?: Record<string, unknown> } | undefined;
                if (ud?.ecctrl) {
                    childBody.userData = { ...ud, ecctrl: { ...ud.ecctrl, excludeVehicleRay: saved.excludeVehicleRay } };
                }
            }
            rt.rapierJoint = rebuildJoint();
            rt.detached = false;
            rt.unlatched = false;
            rt.positionTarget = drive?.positionTarget ?? closedCoord;
            savedAttachedState = null;
            setLockedClosed(true);
            return "reattached";
        },
    };

    const startsClosed = kind === "fixed" || limits === null || Math.abs((rt.positionTarget ?? closedCoord) - closedCoord) <= 1e-4;
    if (startsClosed) {
        setLockedClosed(true);
    }
    return rt;
}

export function toggleVehicleJointOpenClosed(rt: JointRuntime | null | undefined): void {
    if (!rt || rt.detached || !rt.limits || !rt.drive || rt.drive.stiffness === undefined) return;
    const target = isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits);
    rt.applyTarget(target);
}

function LockablePanelSlot({
    object,
    quaternion,
    origin,
    initialInSlot,
    setInSlotRef,
}: {
    readonly object: THREE.Object3D;
    readonly quaternion: QuatTuple;
    readonly origin?: SubtreeOrigin;
    readonly initialInSlot: boolean;
    readonly setInSlotRef: React.MutableRefObject<((inSlot: boolean) => void) | null>;
}): React.JSX.Element {
    const slotRef = useRef<THREE.Group | null>(null);
    useLayoutEffect(() => {
        const slot = slotRef.current;
        if (!slot) return;
        const snap = origin ?? captureSubtreeOrigins([object]).get(object)!;
        let inSlot = false;
        const apply = (wantInSlot: boolean): void => {
            if (wantInSlot === inSlot) return;
            inSlot = wantInSlot;
            if (wantInSlot) {
                if (snap.origParent && object.parent === snap.origParent) snap.origParent.remove(object);
                object.position.set(0, 0, 0);
                object.quaternion.set(0, 0, 0, 1);
                object.scale.set(1, 1, 1);
                slot.add(object);
            } else {
                if (object.parent === slot) slot.remove(object);
                restoreSubtreeOrigin(object, snap);
            }
        };
        setInSlotRef.current = apply;
        apply(initialInSlot);
        const untrack = registerMountedSubtree(snap.ownerScene, () => {
            if (!inSlot) return () => {};
            const p = object.position.clone();
            const q = object.quaternion.clone();
            const s = object.scale.clone();
            if (object.parent === slot) slot.remove(object);
            restoreSubtreeOrigin(object, snap);
            return () => {
                if (!inSlot) return;
                if (snap.origParent) snap.origParent.remove(object);
                object.position.copy(p);
                object.quaternion.copy(q);
                object.scale.copy(s);
                slot.add(object);
            };
        });
        return () => {
            if (setInSlotRef.current === apply) setInSlotRef.current = null;
            untrack();
            if (object.parent === slot) slot.remove(object);
            restoreSubtreeOrigin(object, snap);
        };
    }, [object, origin, initialInSlot, setInSlotRef]);
    return <group ref={slotRef} quaternion={quaternion} />;
}

function LockableVehiclePartBody({
    part,
    rootPos,
    rootQuat,
    linearVelocity,
    angularVelocity,
    gravityScale,
    parentBody,
    resolveParentBody,
    origin,
    onBody,
    onJointReady,
}: {
    readonly part: PlannedVehiclePart;
    readonly rootPos: readonly [number, number, number];
    readonly rootQuat: readonly [number, number, number, number];
    readonly linearVelocity?: [number, number, number];
    readonly angularVelocity?: [number, number, number];
    readonly gravityScale?: number;
    readonly parentBody: RapierRigidBody | null;
    readonly resolveParentBody?: () => RapierRigidBody | null;
    readonly origin?: SubtreeOrigin;
    readonly onBody: (nodeName: string, rb: RapierRigidBody | null) => void;
    readonly onJointReady: (nodeName: string, obj: THREE.Object3D, rt: LockedPanelRuntime | null) => void;
}): React.JSX.Element {
    const { rapier, world } = useRapier();
    const rtRef = useRef<LockedPanelRuntime | null>(null);
    const setInSlotRef = useRef<((inSlot: boolean) => void) | null>(null);
    const [childBody, setChildBody] = React.useState<RapierRigidBody | null>(null);

    const startsClosed = useMemo(() => {
        const lim = part.joint.limits;
        if (part.joint.kind === "fixed" || !lim) return true;
        const closed = closedTargetForLimits(lim);
        const initTarget = part.joint.drive?.positionTarget ?? closed;
        return Math.abs(initTarget - closed) <= 1e-4;
    }, [part.joint]);

    const rpx = rootPos[0];
    const rpy = rootPos[1];
    const rpz = rootPos[2];
    const rqx = rootQuat[0];
    const rqy = rootQuat[1];
    const rqz = rootQuat[2];
    const rqw = rootQuat[3];
    const worldPose = useMemo(() => {
        const rq = new THREE.Quaternion(rqx, rqy, rqz, rqw).normalize();
        const pos = new THREE.Vector3()
            .fromArray(part.restRelRootPos)
            .applyQuaternion(rq)
            .add(new THREE.Vector3(rpx, rpy, rpz));
        return {
            pos: [pos.x, pos.y, pos.z] as Vec3Tuple,
            quat: [rq.x, rq.y, rq.z, rq.w] as QuatTuple,
        };
    }, [part.restRelRootPos, rpx, rpy, rpz, rqx, rqy, rqz, rqw]);

    const assignChildRef = useCallback(
        (rb: RapierRigidBody | null) => {
            if (rb) {
                rb.userData = part.userData;
                if (startsClosed && rb.isEnabled()) {
                    rb.setEnabled(false);
                }
            }
            setChildBody(rb);
            onBody(part.spec.nodeName, rb);
        },
        [part.spec.nodeName, part.userData, onBody, startsClosed],
    );

    useEffect(() => () => onBody(part.spec.nodeName, null), [part.spec.nodeName, onBody]);

    useEffect(() => {
        const effParent = parentBody ?? resolveParentBody?.() ?? null;
        if (!effParent || !childBody || !isLiveRapierBody(world, effParent) || !isLiveRapierBody(world, childBody)) return;
        const makeJoint = (): RAPIER.ImpulseJoint =>
            createRapierImpulseJoint(
                rapier,
                world,
                effParent,
                childBody,
                part.joint,
                part.restRelParentPos,
                [0, 0, 0],
                part.axisParent,
                part.axisChild,
                part.restRelParentQuat,
            );
        const imp = makeJoint();
        const rt = createLockableVehiclePanelRuntime({
            rapier,
            world,
            nodeName: part.spec.nodeName,
            role: part.joint.role,
            kind: part.joint.kind,
            object: part.spec.object,
            axisParent: part.axisParent,
            anchorParent: part.restRelParentPos,
            restRelParentQuat: part.restRelParentQuat,
            limits: part.joint.limits,
            drive: part.joint.drive,
            breakaway: part.spec.breakaway,
            rapierJoint: imp,
            parentBody: effParent,
            childBody,
            rebuildJoint: makeJoint,
            onSlotActiveChange: (inSlot) => {
                setInSlotRef.current?.(inSlot);
            },
        });
        rtRef.current = rt;
        onJointReady(rt.nodeName, part.spec.object, rt);
        return () => {
            rtRef.current = null;
            onJointReady(rt.nodeName, part.spec.object, null);
            if (rt.rapierJoint && world.getImpulseJoint(rt.rapierJoint.handle) === rt.rapierJoint) {
                world.removeImpulseJoint(rt.rapierJoint, true);
            }
        };
    }, [rapier, world, part, parentBody, resolveParentBody, childBody, onJointReady]);

    const onForce = useMemo(
        () =>
            part.spec.breakaway
                ? (p: { totalForceMagnitude: number }) => {
                      if (world.timestep > 0) rtRef.current?.applyImpactImpulse(p.totalForceMagnitude * world.timestep);
                  }
                : undefined,
        [part.spec.breakaway, world],
    );

    const linVel = part.spec.linearVelocity ?? linearVelocity;
    const angVel = part.spec.angularVelocity ?? angularVelocity;
    const gravScale = part.spec.gravityFactor ?? gravityScale;

    return (
        <RigidBody
            ref={assignChildRef}
            type={part.spec.isKinematic ? "kinematicPosition" : "dynamic"}
            position={worldPose.pos}
            quaternion={worldPose.quat}
            colliders={false}
            additionalSolverIterations={8}
            angularDamping={4}
            linearDamping={0.4}
            onContactForce={onForce}
            userData={part.userData}
            {...(linVel ? { linearVelocity: linVel } : {})}
            {...(angVel ? { angularVelocity: angVel } : {})}
            {...(gravScale === undefined ? {} : { gravityScale: gravScale })}
        >
            <LockablePanelSlot
                object={part.spec.object}
                quaternion={part.restRelRootQuat}
                origin={origin}
                initialInSlot={!startsClosed}
                setInSlotRef={setInSlotRef}
            />
            {part.colliders.map((col, cIdx) => (
                <KhrCollider
                    key={`${part.spec.nodeName}:${cIdx}`}
                    c={col.spec}
                    position={col.position}
                    quaternion={col.quaternion}
                    {...(!part.spec.isKinematic && part.spec.mass > 0
                        ? { mass: part.spec.mass / Math.max(1, part.colliders.length) }
                        : {})}
                />
            ))}
        </RigidBody>
    );
}

function LockableVehicleJoints({
    bundleScene,
    bodies,
    vehicleRef,
    spawnPos,
    spawnQuat,
    enableCustomGravity = false,
    linearVelocity,
    angularVelocity,
    gravityScale,
    userData,
    jointsRef,
}: {
    readonly bundleScene: THREE.Object3D;
    readonly bodies: readonly KhrBodySpec[];
    readonly vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
    readonly spawnPos: readonly [number, number, number];
    readonly spawnQuat: readonly [number, number, number, number];
    readonly enableCustomGravity?: boolean;
    readonly linearVelocity?: [number, number, number];
    readonly angularVelocity?: [number, number, number];
    readonly gravityScale?: number;
    readonly userData?: RigidBodyProps["userData"];
    readonly jointsRef?: React.Ref<KhrVehicleJointsHandle>;
}): React.JSX.Element | null {
    const { world } = useRapier();
    const applyGravityField = useCustomGravity((state) => state.applyGravityField);
    const mergedUserData = useMemo(() => mergeVehiclePanelUserData(userData), [userData]);
    const parts = useMemo(
        () => planVehicleJointParts(bodies, [0, 0, 0], ATTACHED_PANEL_INTERACTION_GROUPS, mergedUserData),
        [bodies, mergedUserData],
    );
    const origins = useMemo(
        () => (parts.length > 0 ? captureSubtreeOrigins(parts.map((p) => p.spec.object), bundleScene) : null),
        [parts, bundleScene],
    );
    const bodyMapRef = useRef(new Map<string, RapierRigidBody>());
    const [partBodies, setPartBodies] = React.useState<ReadonlyMap<string, RapierRigidBody>>(() => new Map());
    const runtimeMapRef = useRef(new Map<string, LockedPanelRuntime>());
    const roleMapRef = useRef(new Map<string, LockedPanelRuntime>());
    const byObjectRef = useRef(new Map<THREE.Object3D, JointRuntime>());

    useFrame((_, rawDelta) => {
        if (parts.length === 0) return;
        const dt = world.timestep > 0 ? world.timestep : Math.min(Math.max(rawDelta, 0), 0.1);
        for (const rt of runtimeMapRef.current.values()) {
            rt.stepClosingLock(dt);
        }
        if (!enableCustomGravity || !(world.timestep > 0)) return;
        for (const rb of bodyMapRef.current.values()) {
            if (isLiveRapierBody(world, rb) && rb.isDynamic() && rb.isEnabled()) {
                applyGravityField(rb, world.timestep);
            }
        }
    });

    const handleBody = useCallback((nodeName: string, rb: RapierRigidBody | null) => {
        if (rb) bodyMapRef.current.set(nodeName, rb);
        else bodyMapRef.current.delete(nodeName);
        setPartBodies((prev) => {
            if ((prev.get(nodeName) ?? null) === rb) return prev;
            const next = new Map(prev);
            if (rb) next.set(nodeName, rb);
            else next.delete(nodeName);
            return next;
        });
    }, []);

    const handleJointReady = useCallback((nodeName: string, obj: THREE.Object3D, rt: LockedPanelRuntime | null) => {
        if (rt) {
            runtimeMapRef.current.set(nodeName, rt);
            if (rt.role) roleMapRef.current.set(rt.role, rt);
            byObjectRef.current.set(obj, rt);
        } else {
            const prev = runtimeMapRef.current.get(nodeName);
            runtimeMapRef.current.delete(nodeName);
            if (prev?.role && roleMapRef.current.get(prev.role) === prev) roleMapRef.current.delete(prev.role);
            byObjectRef.current.delete(obj);
        }
    }, []);

    useImperativeHandle(
        jointsRef,
        () => ({
            get hasJoints() {
                return parts.length > 0;
            },
            get jointNames() {
                return parts.map((p) => p.spec.nodeName);
            },
            getBody: (nodeName: string) => bodyMapRef.current.get(nodeName) ?? null,
            getJointRuntime: (nameOrRole: string) =>
                runtimeMapRef.current.get(nameOrRole) ?? roleMapRef.current.get(nameOrRole) ?? null,
            getJointCoordinate: (nameOrRole: string) =>
                (runtimeMapRef.current.get(nameOrRole) ?? roleMapRef.current.get(nameOrRole))?.getCoordinate() ?? null,
            getJointAngle: (nameOrRole: string) =>
                (runtimeMapRef.current.get(nameOrRole) ?? roleMapRef.current.get(nameOrRole))?.getCoordinate() ?? null,
            resolveHitJoint: (hit: THREE.Object3D | null) => resolveHitJoint(byObjectRef.current, hit),
            setJointTarget: (nameOrRole: string, target: number) => {
                (runtimeMapRef.current.get(nameOrRole) ?? roleMapRef.current.get(nameOrRole))?.applyTarget(target);
            },
            setRoleTarget: (role: string, target: number) => {
                for (const rt of runtimeMapRef.current.values()) {
                    if (rt.role === role) rt.applyTarget(target);
                }
            },
            shiftBodies: (dx: number, dy: number, dz: number) => {
                for (const part of parts) {
                    const rb = bodyMapRef.current.get(part.spec.nodeName);
                    const rt = runtimeMapRef.current.get(part.spec.nodeName);
                    if (!rb || !isLiveRapierBody(world, rb) || rt?.detached || rt?.isLockedClosed()) continue;
                    const t = rb.translation();
                    rb.setTranslation({ x: t.x + dx, y: t.y + dy, z: t.z + dz }, true);
                }
            },
            syncBodiesToParent: () => {
                const parent = vehicleRef.current?.body;
                if (!parent || !isLiveRapierBody(world, parent)) return;
                const pt = parent.translation();
                const pr = parent.rotation();
                const lv = parent.linvel();
                const av = parent.angvel();
                _panelP.set(pt.x, pt.y, pt.z);
                _panelQ1.set(pr.x, pr.y, pr.z, pr.w);
                for (const part of parts) {
                    const rb = bodyMapRef.current.get(part.spec.nodeName);
                    const rt = runtimeMapRef.current.get(part.spec.nodeName);
                    if (!rb || !isLiveRapierBody(world, rb) || rt?.detached || rt?.isLockedClosed()) continue;
                    _panelSockPos.fromArray(part.restRelChassisPos).applyQuaternion(_panelQ1).add(_panelP);
                    rb.setTranslation({ x: _panelSockPos.x, y: _panelSockPos.y, z: _panelSockPos.z }, true);
                    rb.setRotation(pr, true);
                    rb.setLinvel(lv, true);
                    rb.setAngvel(av, true);
                }
            },
        }),
        [parts, vehicleRef, world],
    );

    const resolveChassisBody = useCallback(() => vehicleRef.current?.body ?? null, [vehicleRef]);

    if (parts.length === 0) return null;
    return (
        <>
            {parts.map((part) => (
                <LockableVehiclePartBody
                    key={part.spec.nodeName}
                    part={part}
                    rootPos={spawnPos}
                    rootQuat={spawnQuat}
                    linearVelocity={linearVelocity}
                    angularVelocity={angularVelocity}
                    gravityScale={gravityScale}
                    parentBody={part.parent ? (partBodies.get(part.parent.spec.nodeName) ?? null) : null}
                    resolveParentBody={part.parent ? undefined : resolveChassisBody}
                    origin={origins?.get(part.spec.object)}
                    onBody={handleBody}
                    onJointReady={handleJointReady}
                />
            ))}
        </>
    );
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
        const spotWorld = new THREE.Vector3();
        const targetWorld = new THREE.Vector3();
        const localNegZ = new THREE.Vector3(0, 0, -1);
        const forwardAim = new THREE.Vector3(0, -0.52, 18.0).normalize();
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
                spot.quaternion.setFromUnitVectors(localNegZ, forwardAim);
                spot.target.position.set(0, 0, -1);
                spot.add(spot.target);
            } else {
                bundle.scene.updateMatrixWorld(true);
                spot.getWorldPosition(spotWorld);
                spot.target.getWorldPosition(targetWorld);
                if (targetWorld.z < spotWorld.z) {
                    if (spot.target.parent === spot) {
                        spot.quaternion.setFromUnitVectors(localNegZ, forwardAim);
                        spot.target.position.set(0, 0, -1);
                    } else {
                        spot.target.position.set(spot.position.x, spot.position.y - 0.52, spot.position.z + 18.0);
                    }
                }
            }
            spot.intensity = Math.max(spot.intensity, 680);
            spot.distance = Math.max(spot.distance || 0, 85);
            if (!(spot.decay > 0)) spot.decay = 2;
            spot.penumbra = Math.max(spot.penumbra, 0.32);
        }
        bundle.scene.updateMatrixWorld(true);
        return existing;
    }

    const socketL =
        bundle.socketPoses?.Socket_Headlight_L?.position ??
        bundle.socketPoses?.Socket_Headlight_FL?.position ??
        bundle.sockets?.Socket_Headlight_L ??
        bundle.sockets?.Socket_Headlight_FL ??
        bundle.sockets?.Headlight_FL ??
        bundle.sockets?.Headlight_L;
    const socketR =
        bundle.socketPoses?.Socket_Headlight_R?.position ??
        bundle.socketPoses?.Socket_Headlight_FR?.position ??
        bundle.sockets?.Socket_Headlight_R ??
        bundle.sockets?.Socket_Headlight_FR ??
        bundle.sockets?.Headlight_FR ??
        bundle.sockets?.Headlight_R;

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
        const spot = new THREE.SpotLight(0xfff6e5, 860, 92, 0.58, 0.36, 1.35);
        spot.name = name;
        spot.userData.__kolmoRuntimeHeadlight = true;
        spot.position.copy(pos);
        spot.target.name = `${name}_Target`;
        spot.target.position.set(pos.x, pos.y - 0.52, pos.z + 18.0);
        bundle.scene.add(spot.target);
        bundle.scene.add(spot);
        return spot;
    };

    return [makeLamp("Kolmo_Headlight_L", posL), makeLamp("Kolmo_Headlight_R", posR)];
}

function collectVehicleHeadlightLensMaterials(bundle: KhrAssetBundle): THREE.MeshStandardMaterial[] {
    const clonedBySource = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
    const out: THREE.MeshStandardMaterial[] = [];
    bundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.material) return;
        const taggedMesh = obj.userData?.kolmoHeadlightLens === true;
        if (Array.isArray(obj.material)) {
            let replaced = false;
            const nextMats = obj.material.map((m) => {
                if (
                    m instanceof THREE.MeshStandardMaterial &&
                    (taggedMesh || m.name === "Mat_Headlight")
                ) {
                    let cloned = clonedBySource.get(m);
                    if (!cloned) {
                        cloned = m.clone();
                        cloned.userData = {
                            ...cloned.userData,
                            __kolmoBaseEmissiveIntensity: cloned.emissiveIntensity > 0 ? cloned.emissiveIntensity : 1.6,
                        };
                        clonedBySource.set(m, cloned);
                        out.push(cloned);
                    }
                    replaced = true;
                    return cloned;
                }
                return m;
            });
            if (replaced) obj.material = nextMats;
            return;
        }
        const m = obj.material;
        if (m instanceof THREE.MeshStandardMaterial && (taggedMesh || m.name === "Mat_Headlight")) {
            let cloned = clonedBySource.get(m);
            if (!cloned) {
                cloned = m.clone();
                cloned.userData = {
                    ...cloned.userData,
                    __kolmoBaseEmissiveIntensity: cloned.emissiveIntensity > 0 ? cloned.emissiveIntensity : 1.6,
                };
                clonedBySource.set(m, cloned);
                out.push(cloned);
            }
            obj.material = cloned;
        }
    });
    return out;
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

interface BuiltChassisCollider {
    readonly key: string;
    readonly spec: KhrColliderSpec;
    readonly mass: number;
    readonly density: number;
}

function isVolumetricColliderShape(shape: KhrColliderSpec["shape"]): boolean {
    return (
        shape.type === "box" ||
        shape.type === "sphere" ||
        shape.type === "cylinder" ||
        shape.type === "capsule" ||
        shape.type === "convexHull"
    );
}

function buildChassisColliders(bodies: readonly KhrBodySpec[]): BuiltChassisCollider[] {
    const out: BuiltChassisCollider[] = [];
    const one = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const b of bodies) {
        if (b.joint !== null || (b.isKinematic && b.hasExplicitMotion)) continue;
        const bodyMat = bodyPoseMatrix(b);
        const isFloorPanAt: boolean[] = [];
        let panCount = 0;
        let upperVolCount = 0;
        for (let idx = 0; idx < b.colliders.length; idx++) {
            const c = b.colliders[idx]!;
            const volumetric = isVolumetricColliderShape(c.shape);
            const isPan =
                volumetric &&
                c.shape.type === "convexHull" &&
                (c.shape.meshNodeName === "chassis_pan" || c.shape.meshNodeName === "chassis");
            isFloorPanAt.push(isPan);
            if (isPan) panCount++;
            else if (volumetric) upperVolCount++;
        }

        const totalVolCount = panCount + upperVolCount;
        const bodyMass = !b.isKinematic && b.mass > 0 ? b.mass : 0;
        const panShare = panCount > 0 && upperVolCount > 0 ? 0.58 : panCount > 0 ? 1.0 : 0.0;
        const upperShare = panCount > 0 && upperVolCount > 0 ? 0.42 : upperVolCount > 0 ? 1.0 : 0.0;

        for (let idx = 0; idx < b.colliders.length; idx++) {
            const c = b.colliders[idx]!;
            const colMat = new THREE.Matrix4().compose(
                new THREE.Vector3().fromArray(c.localPosition),
                new THREE.Quaternion().fromArray(c.localQuaternion),
                one,
            );
            bodyMat.clone().multiply(colMat).decompose(pos, quat, scl);
            quat.normalize();
            const volumetric = isVolumetricColliderShape(c.shape);
            const isPan = isFloorPanAt[idx]!;
            let mass = 0;
            let density = 0;
            if (!b.isKinematic) {
                if (volumetric && bodyMass > 0 && totalVolCount > 0) {
                    mass = isPan ? (bodyMass * panShare) / panCount : (bodyMass * upperShare) / upperVolCount;
                } else {
                    density = 200;
                }
            }
            out.push({
                key: `${b.nodeName}:${idx}`,
                mass,
                density,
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

function renderStockRapierCollider(
    key: string,
    c: KhrColliderSpec,
    mass: number,
    density: number,
): React.JSX.Element {
    const cg = c.collisionGroups;
    const common = {
        position: c.localPosition,
        quaternion: c.localQuaternion,
        ...(mass > 0 ? { mass } : density > 0 ? { density } : {}),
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
    userData,
}: {
    readonly object: THREE.Object3D;
    readonly center: readonly [number, number, number];
    readonly quaternion?: readonly [number, number, number, number];
    readonly scene: THREE.Object3D;
    readonly origin?: SubtreeOrigin;
    readonly userData?: Record<string, unknown>;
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
    return <group ref={slotRef} userData={userData} />;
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
    const px = position?.[0] ?? 0;
    const py = position?.[1] ?? 0;
    const pz = position?.[2] ?? 0;
    const bodyPos = useMemo<Vec3Tuple>(() => [px, py, pz], [px, py, pz]);
    const rx = rotation?.[0];
    const ry = rotation?.[1];
    const rz = rotation?.[2];
    const qx = quaternion?.[0];
    const qy = quaternion?.[1];
    const qz = quaternion?.[2];
    const qw = quaternion?.[3];
    const bodyQuat = useMemo<QuatTuple>(
        () =>
            readSpawnQuat(
                rx !== undefined && ry !== undefined && rz !== undefined ? [rx, ry, rz] : undefined,
                qx !== undefined && qy !== undefined && qz !== undefined && qw !== undefined
                    ? [qx, qy, qz, qw]
                    : undefined,
            ),
        [rx, ry, rz, qx, qy, qz, qw],
    );
    const collidersList = useMemo(() => buildChassisColliders(bundle.bodies), [bundle.bodies]);
    const vehicleUserData = useMemo(() => mergeVehiclePanelUserData(ecctrlRest.userData), [ecctrlRest.userData]);

    const sprungMassKg = bundle.totalDynamicMass > chassis.mass ? bundle.totalDynamicMass : chassis.mass;
    const solvedWheels = useMemo(
        () => solveWheelLoads(bundle.wheels, sprungMassKg, bundle.centerOfMass, 0.7, refGrav),
        [bundle.wheels, sprungMassKg, bundle.centerOfMass, refGrav],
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
            if (handle?.body) {
                handle.body.userData = vehicleUserData;
            }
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
        [vehicleRef, vehicleUserData],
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

    useEffect(() => {
        const body = innerRef.current?.body;
        if (body && isLiveRapierBody(world, body)) {
            body.wakeUp();
        }
    }, [bundle, world]);

    return (
        <>
            <EcctrlVehicle
                ref={assignVehicleRef}
                enable={enable}
                canSleep
                additionalSolverIterations={8}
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
                userData={vehicleUserData}
            >
                <BundleSceneHost bundle={bundle} owner="EcctrlVehicle" />
                {children}
                {collidersList.map(({ key, spec, mass, density }) =>
                    renderStockRapierCollider(key, spec, mass, density),
                )}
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
                            userData={{ kolmoVehicleId: ecctrlRest.name, kolmoWheelNodeName: tag.nodeName }}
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
            <LockableVehicleJoints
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
    const lensMaterials = useMemo(() => collectVehicleHeadlightLensMaterials(bundle), [bundle]);
    useStrictModeDispose(lights, (list) => {
        for (let i = 0; i < list.length; i++) {
            const spot = list[i]!;
            if (spot.userData?.__kolmoRuntimeHeadlight) {
                spot.target.parent?.remove(spot.target);
                spot.parent?.remove(spot);
                spot.dispose();
            }
        }
    });
    useStrictModeDispose(lensMaterials, (mats) => {
        for (let i = 0; i < mats.length; i++) {
            mats[i]!.dispose();
        }
    });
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
    const vehEnt = useVehicleEntity({
        id,
        label: label ?? id,
        bundle,
        vehicleRef,
        jointsRef,
        rapierWorld,
        lights,
        lensMaterials,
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

            const jh = jointsRef.current;
            if (jh && impulseNs >= 900) {
                const halfX = Math.max(0.4, Math.max(Math.abs(contactBounds.minX), Math.abs(contactBounds.maxX)));
                const halfZ = Math.max(0.8, Math.max(Math.abs(contactBounds.minZ), Math.abs(contactBounds.maxZ)));
                const normX = _cfLocalVec.x / halfX;
                const normZ = _cfLocalVec.z / halfZ;
                const names = jh.jointNames;
                for (let i = 0; i < names.length; i++) {
                    const rt = jh.getJointRuntime(names[i]!);
                    if (!rt || rt.detached || !rt.applyImpactImpulse) continue;
                    const role = rt.role ?? rt.nodeName;
                    let weight = 0;
                    if ((role === "hood" || role === "bumper_front") && normZ > 0.35) weight = 0.85;
                    else if ((role === "rear_gate" || role === "bumper_rear") && normZ < -0.35) weight = 0.85;
                    else if ((role === "door_fl" || role === "door_rl") && normX > 0.35) weight = 0.9;
                    else if ((role === "door_fr" || role === "door_rr") && normX < -0.35) weight = 0.9;
                    if (weight > 0) {
                        rt.applyImpactImpulse(impulseNs * weight);
                    }
                }
            }
        },
        [externalOnContactForce, vehEnt, rapierWorld, damageGraceS, contactBounds],
    );

    useFrame(() => {
        if (!play.postStepCameraRig) {
            flushDirtyVehicleDamage(world);
        }
    });

    const handleDoorClick = useCallback(
        (e: { stopPropagation: () => void; object: THREE.Object3D }) => {
            const j = jointsRef.current;
            if (!j) return;
            const hitRt = j.resolveHitJoint(e.object);
            if (!hitRt) return;
            e.stopPropagation();
            toggleVehicleJointOpenClosed(hitRt);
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
        <group name={`KolmoEntity_vehicle_${id}`} userData={{ kolmoEntityKind: "vehicle", kolmoEntityId: id }} onClick={handleDoorClick}>
            <StockEcctrlVehicle
                name={id}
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

function GameMountedVehicle(props: VehicleProps): React.JSX.Element {
    const id = props.id ?? "vehicle";
    const override = usePlayRuntimeSelector((state) => state.bundleOverrides[id]);
    const effectiveBundle = override !== undefined ? override : props.bundle;
    if (effectiveBundle) {
        const { bundle: _b, src: _src, id: _id, ...rest } = props;
        return <ClonedBundleVehicle {...rest} id={id} raw={effectiveBundle} />;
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
    return <GameMountedVehicle {...props} />;
}
