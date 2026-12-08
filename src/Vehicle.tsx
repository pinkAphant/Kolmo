import React, { useCallback, useEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier, type ContactForcePayload } from "@react-three/rapier";
import type { Entity, World } from "koota";
import {
    DOOR_DETENT_STATE,
    DOOR_LATCH_CLOSE_TOL_RAD,
    applyClosedLatch,
    applyDoorDetentState,
    closedTargetForLimits,
    computeDoorSlamTorqueImpulse,
    deformMeshPositionsDyadic,
    isJointOpen,
    isLiveRapierBody,
    openTargetForLimits,
    ratchetVehicleImpact,
    refitBarycentricDecals,
    type DoorDetentState,
    type JointRuntime,
    type KhrAssetBundle,
    type VehicleDamageWords,
} from "@khr3/core";
import { useKhrGlb } from "@khr3/core/react";
import { KhrVehicle, type KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import {
    DamageDirty,
    VehicleDamageTrait,
    dirtyVehicleDamageQuery,
    useVehicleEntity,
    useWorld,
} from "./ecs/index.js";
import { DecalRingMesh } from "./decals.js";
import { preserveNearestTextures } from "./textures.js";
import {
    KolmoAssetBoundary,
    assignHandle,
    useClonedKhrBundle,
    usePlay,
    usePlayBuoyancy,
} from "./playContext.js";

const _hlBox = new THREE.Box3();
const _hlMeshBox = new THREE.Box3();
const _hlWorldPos = new THREE.Vector3();
const _hlInvRoot = new THREE.Matrix4();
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

/**
 * Clones every deformable (non-wheel, non-decal) mesh `BufferGeometry` in `bundle.scene` and
 * all jointed `bundle.bodies` so multiple vehicle instances never share mutable vertex buffers.
 */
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

/**
 * Pure contact-force damage ratchet safe to execute inside Rapier's `onContactForce` callback.
 * Mutates ONLY the 20-byte `VehicleDamageTrait` (`w0..w4`) and adds the 0-byte `DamageDirty` tag
 * when at least one damage bit advances; never touches Three.js `BufferAttribute`s.
 */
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

/**
 * Applies dyadic `2^-7 m` sheet-metal crumple deformation to all non-wheel, non-decal meshes
 * across `sceneOrTargets` (including detached `ArticulatedPartBody` roots with their `restPivot`),
 * recomputes vertex normals & refits any `three-mesh-bvh` `boundsTree`, and refits any
 * child `DecalRingMesh` via `refitBarycentricDecals`.
 */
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
            const geom = mesh.geometry as THREE.BufferGeometry & {
                boundsTree?: { refit: () => void };
            };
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

/**
 * O(1) idle-skip `useFrame` damage flusher: queries ONLY `dirtyVehicleDamageQuery`,
 * deforms dirty vehicle meshes on the `2^-7 m` dyadic grid, refits BVH & barycentric decals,
 * and clears `DamageDirty`.
 */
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

/**
 * Polls pending door-slam striker arrivals: when `|\theta - closed| <= 0.03 rad`, engages rigid
 * `[closed, closed]` latch via `applyClosedLatch` and fires chassis roll `computeDoorSlamTorqueImpulse`.
 */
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

/**
 * Ensures `bundle.scene` carries chassis-parented `THREE.SpotLight` headlights whose `target`
 * objects live inside the chassis hierarchy and aim strictly `+Z` forward (`[±hw*0.7, hh*0.5, hl + 4.0]`).
 */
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

    _hlInvRoot.copy(bundle.scene.matrixWorld).invert();
    let leftPos: THREE.Vector3 | null = null;
    let rightPos: THREE.Vector3 | null = null;
    _hlBox.makeEmpty();

    bundle.scene.traverse((node) => {
        const low = node.name.toLowerCase();
        if (
            !leftPos &&
            (low === "headlight_l" || low === "hl_beam_l" || low === "hl_beam_fl" || low === "hl_l" || low === "lamp_fl")
        ) {
            node.getWorldPosition(_hlWorldPos).applyMatrix4(_hlInvRoot);
            leftPos = _hlWorldPos.clone();
        } else if (
            !rightPos &&
            (low === "headlight_r" || low === "hl_beam_r" || low === "hl_beam_fr" || low === "hl_r" || low === "lamp_fr")
        ) {
            node.getWorldPosition(_hlWorldPos).applyMatrix4(_hlInvRoot);
            rightPos = _hlWorldPos.clone();
        }
        if ((node as THREE.Mesh).isMesh) {
            const mesh = node as THREE.Mesh;
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox) {
                _hlMeshBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).applyMatrix4(_hlInvRoot);
                _hlBox.union(_hlMeshBox);
            }
        }
    });

    const minX = Number.isFinite(_hlBox.min.x) ? _hlBox.min.x : -0.88;
    const maxX = Number.isFinite(_hlBox.max.x) ? _hlBox.max.x : 0.88;
    const minY = Number.isFinite(_hlBox.min.y) ? _hlBox.min.y : -0.32;
    const maxY = Number.isFinite(_hlBox.max.y) ? _hlBox.max.y : 1.12;
    const maxZ = Number.isFinite(_hlBox.max.z) ? _hlBox.max.z : 2.15;
    const hw = Math.max(0.45, (maxX - minX) * 0.5);
    const hh = minY + (maxY - minY) * 0.5;
    const hl = maxZ - 0.02;

    const posL = leftPos ?? new THREE.Vector3(hw * 0.7, hh, hl);
    const posR = rightPos ?? new THREE.Vector3(-hw * 0.7, hh, hl);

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

/**
 * Support loads and spawn depenetration are not crashes. A hitchy first frame
 * turns the car's own weight (`F * dt`) into an impulse past the 950 N·s yield
 * and origami-folds a factory body before the player has moved.
 */
export const VEHICLE_SPAWN_DAMAGE_GRACE_S = 1.15;

/** `true` once sheet-metal damage is allowed. `graceS <= 0` is open immediately. */
export function vehicleDamageGraceOpen(ageS: number, graceS: number): boolean {
    return !(graceS > 0) || ageS >= graceS;
}

/**
 * Contact-force events report Newtons. Integrating them with an uncapped hitch
 * (`dt = 100 ms`) turns a parked car's weight into a crash impulse. Cap the
 * sample at a 45 Hz step so only a real blow clears the 950 N·s yield.
 */
export function contactImpulseNs(forceN: number, timestepS: number): number {
    const dt = Math.min(timestepS > 0 ? timestepS : 1 / 60, 1 / 45);
    return forceN * dt;
}

export interface VehicleProps {
    readonly id: string;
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
    readonly vehicleRef?: Ref<EcctrlVehicleHandle | null>;
    readonly jointsRef?: Ref<KhrVehicleJointsHandle | null>;
    /**
     * Seconds after mount during which contact forces cannot crumple the body.
     * `0` opts out (demolition wants the first hit). Default {@link VEHICLE_SPAWN_DAMAGE_GRACE_S}.
     */
    readonly damageGraceS?: number;
}

const WHEELED_BOOSTER_WATER_CONFIG = Object.freeze({
    airThrustScale: 1,
});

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
}: Omit<VehicleProps, "src" | "bundle"> & { readonly bundle: KhrAssetBundle }): React.JSX.Element {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const lights = useMemo(() => {
        preserveNearestTextures(bundle.scene, false);
        return ensureVehicleHeadlights(bundle);
    }, [bundle]);
    const clonedGeos = useMemo(() => cloneDeformableVehicleGeometries(bundle), [bundle]);
    useEffect(() => {
        return () => {
            for (let i = 0; i < clonedGeos.length; i++) {
                clonedGeos[i]!.dispose();
            }
        };
    }, [clonedGeos]);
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
                _cfLocalVec.copy(_cfDirVec).multiplyScalar(-1.6);
            }
            // Clamp contact proxy onto vehicle AABB and orient inward normal strictly inward (dot < 0)
            _cfLocalVec.x = Math.max(-1.1, Math.min(1.1, _cfLocalVec.x));
            _cfLocalVec.y = Math.max(-0.5, Math.min(1.3, _cfLocalVec.y));
            _cfLocalVec.z = Math.max(-2.35, Math.min(2.35, _cfLocalVec.z));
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
        [vehEnt, rapierWorld, damageGraceS],
    );

    useFrame(() => {
        flushDirtyVehicleDamage(world);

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

    const isWheeledBooster = bundle.wheels.length > 0 && bundle.propellers.length > 0 && !bundle.droneTune;

    return (
        <group onClick={handleDoorClick}>
            <KhrVehicle
                bundle={bundle}
                vehicleRef={handleVehicleRef}
                jointsRef={handleJointsRef}
                position={position}
                onContactForce={handleContactForce}
                {...(rotation ? { rotation } : {})}
                {...(quaternion ? { quaternion } : {})}
                {...(isWheeledBooster ? { waterConfig: WHEELED_BOOSTER_WATER_CONFIG } : {})}
            />
        </group>
    );
}

function ClonedBundleVehicle(props: Omit<VehicleProps, "src" | "bundle"> & { readonly raw: KhrAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

function LoadedVehicle(props: Omit<VehicleProps, "src" | "bundle"> & { readonly src: string }): React.JSX.Element {
    const { src, ...rest } = props;
    const bundle = useKhrGlb(src);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    usePlay();
    if (props.bundle) {
        const { bundle, src: _src, ...rest } = props;
        return <ClonedBundleVehicle {...rest} raw={bundle} />;
    }
    if (!props.src) {
        throw new Error(`Kolmo <Vehicle id="${props.id}"> requires either "src" or "bundle".`);
    }
    const { src, bundle: _bundle, ...rest } = props;
    return (
        <KolmoAssetBoundary>
            <LoadedVehicle {...rest} src={src} />
        </KolmoAssetBoundary>
    );
}
