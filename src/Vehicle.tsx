import React, { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import {
    useRapier,
    type ContactForcePayload,
    type RapierRigidBody,
    type RigidBodyProps,
} from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Entity, World } from "koota";
import { useTrait } from "koota/react";
import {
    KhrValidationError,
    bodyPoseMatrix,
    captureSubtreeOrigins,
    registerMountedSubtree,
    restoreSubtreeOrigin,
    type KhrColliderSpec,
    type QuatTuple,
    type SubtreeOrigin,
    type Vec3Tuple,
} from "@khr3/core";
import {
    STANDARD_GRAVITY,
    assertSceneIdentityWorldScale,
    solveWheelLoads,
    type EcctrlPropellerTag,
    type KolmoAssetBundle,
    type KolmoBodySpec,
} from "./cad/bundle.ts";
import { isLiveRapierBody } from "./ecs/liveBody.ts";
import { type CarConfigType, type DroneConfigType } from "@pinkaphant/ecctrl/vehicle";
import { useKhrGlb, ArticulatedPartBody, type KhrAssemblyHandle, BundleSceneHost, KhrCollider, assignRef } from "@khr3/core/react";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import type { PlannedCollider } from "@khr3/core/rapier";
import { applyColliderBudget, contactImpulseNs, planVehicleParts, vehicleBodyData } from "./vehicleAssembly.ts";
export { contactImpulseNs } from "./vehicleAssembly.ts";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
import {
    EcctrlVehicle,
    ShapeCastWheel,
    ThrustPropeller,
    type EcctrlVehicleHandle,
    type EcctrlVehicleProps,
    type ShapeCastWheelProps,
    type ThrustPropellerProps,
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
import { makeHeadlight } from "./cad/hardware.ts";
import { DecalRingMesh } from "./decals.ts";
import { preserveNearestTextures } from "./textures.ts";
import {
    KolmoAssetBoundary,
    SkyTrait,
    PlayContext,
    assignHandle,
    useClonedKhrBundle,
    usePlay,
    usePlayBuoyancy,
    usePlayRuntimeSelector,
    useStrictModeDispose,
} from "./playContext.ts";

const UNSPRUNG_CORNER_RATIO = 0.035;

const _cfLocalVec = new THREE.Vector3();
const _cfDirVec = new THREE.Vector3();
const _cfInvQuat = new THREE.Quaternion();
const _cfLocalPos: [number, number, number] = [0, 0, 0];
const _cfLocalDir: [number, number, number] = [0, 0, -1];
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
    bundle: Pick<KolmoAssetBundle, "scene" | "bodies" | "wheels">,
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

/** ecctrl mounts the chassis at the asset origin. Core plans every joint in that frame. */
function VehicleParts({ bundle, vehicleRef, spawnPos, spawnQuat, enableCustomGravity, userData, jointsRef }: {
    bundle: KolmoAssetBundle;
    vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
    spawnPos: Vec3Tuple;
    spawnQuat: QuatTuple;
    enableCustomGravity: boolean;
    userData: RigidBodyProps["userData"];
    jointsRef: VehicleProps["jointsRef"];
}): React.JSX.Element {
    const { world } = useRapier();
    const applyGravityField = useCustomGravity(state => state.applyGravityField);
    const bodies = useRef(new Map<string, RapierRigidBody>());
    const joints = useRef(new Map<string, RAPIER.ImpulseJoint>());
    const byName = useMemo(() => new Map(bundle.bodies.map(body => [body.nodeName, body])), [bundle]);
    const onBody = useCallback((name: string, rb: RapierRigidBody | null) => {
        if (rb) bodies.current.set(name, rb);
        else bodies.current.delete(name);
    }, []);
    const onJointReady = useCallback((name: string, joint: RAPIER.ImpulseJoint | null) => {
        if (!joint) {
            joints.current.delete(name);
            return;
        }
        joints.current.set(name, joint);
        // A body ref fires before its colliders exist. The joint is ready after they mount.
        const spec = byName.get(name)!;
        const rb = joint.body2();
        if (spec.mass !== undefined && spec.colliders.length > 0 && rb.isDynamic()) {
            applyColliderBudget(name, spec.mass, Array.from({ length: rb.numColliders() }, (_, i) => rb.collider(i)));
        }
    }, [byName]);

    const parts = useMemo(() => {
        const plans = planVehicleParts(bundle);
        const origins = captureSubtreeOrigins(plans.map(part => part.spec.object), bundle.scene);
        return plans.map(part => {
            const name = part.spec.nodeName;
            const parentName = part.parent?.spec.nodeName;
            const resolveParentBody = () => parentName === undefined
                ? vehicleRef.current?.body ?? null
                : bodies.current.get(parentName) ?? null;
            const { breakaway } = byName.get(name)!;
            const partRigidBodyProps: RigidBodyProps = { ccd: true };
            if (breakaway) {
                partRigidBodyProps.onContactForce = event => {
                    const joint = joints.current.get(name);
                    if (!joint) return;
                    const impulse = contactImpulseNs(event.totalForceMagnitude, world.timestep);
                    if (impulse >= breakaway.breakImpulseNs) {
                        world.removeImpulseJoint(joint, true);
                        joints.current.delete(name);
                    }
                };
            }
            return { part, resolveParentBody, partRigidBodyProps, origin: origins.get(part.spec.object) };
        });
    }, [bundle, byName, vehicleRef, world]);

    useImperativeHandle(jointsRef, () => ({
        jointNames: parts.map(({ part }) => part.spec.nodeName),
        getBody: name => bodies.current.get(name) ?? null,
        getJoint: name => joints.current.get(name) ?? null,
    }), [parts]);

    useFrame(() => {
        if (!enableCustomGravity || world.timestep <= 0) return;
        for (const body of bodies.current.values()) {
            if (body.isDynamic() && body.isEnabled()) applyGravityField(body, world.timestep);
        }
    }, -1);

    return <>{parts.map(props => (
        <ArticulatedPartBody key={props.part.spec.nodeName} {...props}
            rootPos={spawnPos} rootQuat={spawnQuat} parentBody={null}
            userData={userData} onBody={onBody} onJointReady={onJointReady} />
    ))}</>;
}

export function ensureVehicleHeadlights(bundle: KolmoAssetBundle): THREE.SpotLight[] {
    const existing: THREE.SpotLight[] = [];
    bundle.scene.traverse((node) => {
        if (!(node instanceof THREE.SpotLight)) return;
        if (!node.userData.kolmoHeadlight && !/headlight|headlamp/i.test(node.name)) return;
        // SpotLight.copy clones target separately even when it is already a child.
        // Rebind the mounted child without changing its aim in world coordinates.
        if (!node.target.parent) {
            const child = node.children.find((c) => c.name === node.target.name && c.position.z === -1);
            if (child) node.target = child;
            else {
                node.target.position.set(0, 0, -1);
                node.add(node.target);
            }
        }
        existing.push(node);
    });
    if (existing.length) return existing;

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

    // Only add lights at authored sockets. Work lights and unrelated spots stay independent.
    for (const [side, socket] of [["L", socketL], ["R", socketR]] as const) {
        if (!socket) continue;
        const spot = makeHeadlight(`Kolmo_Headlight_${side}`);
        spot.userData.__kolmoRuntimeHeadlight = true;
        spot.position.fromArray(socket);
        spot.position.z += 0.035;
        bundle.scene.add(spot);
        existing.push(spot);
    }
    return existing;
}

function collectVehicleHeadlightLensMaterials(bundle: KolmoAssetBundle): THREE.MeshStandardMaterial[] {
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

export interface VehicleProps extends Omit<EcctrlVehicleProps, "ref" | "id" | "position" | "rotation" | "quaternion" | "carConfig" | "droneConfig"> {
    readonly id?: string;
    readonly src?: string;
    readonly bundle?: KolmoAssetBundle;
    /** Asset origin. The tire crown in that asset is `y = 0`, and that crown is the `ShapeCastWheel` origin. */
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly label?: string;
    readonly buoyant?: boolean;
    readonly headlights?: boolean;
    /** Board the pilot into this vehicle automatically on first live physics frame (`default: false`). */
    readonly defaultPiloted?: boolean;
    readonly carConfig?: Partial<CarConfigType>;
    readonly droneConfig?: Partial<DroneConfigType>;
    readonly vehicleRef?: Ref<EcctrlVehicleHandle | null>;
    readonly jointsRef?: Ref<KhrAssemblyHandle | null>;
    readonly damageGraceS?: number;
    readonly wheelConfig?: Pick<ShapeCastWheelProps, "debug" | "debuggerArrowScale" | "lngFrictionEllipseScale" | "latFrictionEllipseScale" | "groundDetection">;
    readonly propellerConfig?: Pick<ThrustPropellerProps, "debug">;
    readonly disabledPropeller?: string;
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

export function computeVehicleContactBounds(bundle: KolmoAssetBundle): VehicleContactBounds {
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
    readonly mass?: number;
    readonly linearVelocity?: Vec3Tuple;
    readonly angularVelocity?: Vec3Tuple;
    readonly gravityFactor?: number;
}

function computeChassisMassProps(bodies: readonly KolmoBodySpec[]): ChassisMassSummary {
    const dyn = bodies.filter((b) => !b.isKinematic && b.joint === null);
    if (dyn.length === 0) {
        throw new KhrValidationError("Vehicle: bundle has no dynamic rigid body for the chassis");
    }
    // An omitted mass means Rapier will derive it from the mounted solid colliders.
    const mass = dyn.reduce<number | undefined>((sum, body) => {
        if (body.mass === undefined || sum === undefined) return undefined;
        return sum + body.mass;
    }, 0);
    if (mass !== undefined && !(mass > 0 && Number.isFinite(mass))) {
        throw new KhrValidationError("Vehicle: chassis mass budget must be finite and positive");
    }
    let gravityFactor: number | undefined;
    if (dyn.some((b) => b.gravityFactor !== undefined)) {
        gravityFactor = dyn[0]!.gravityFactor ?? 1;
    }
    let linearVelocity: Vec3Tuple | undefined;
    if (mass === undefined) {
        linearVelocity = dyn.find(b => b.linearVelocity !== undefined)?.linearVelocity;
    } else if (dyn.some((b) => b.linearVelocity !== undefined)) {
        let vx = 0, vy = 0, vz = 0;
        for (const b of dyn) {
            const lv = b.linearVelocity ?? [0, 0, 0];
            vx += lv[0] * (b.mass ?? 0);
            vy += lv[1] * (b.mass ?? 0);
            vz += lv[2] * (b.mass ?? 0);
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

/** A mass budget belongs to one authored body, even when several bodies share the chassis.
 * Rapier measures the actual shapes, including convex hulls, after the child colliders mount.
 */
function VehicleBodyColliders({ body, colliders, sensors, density }: {
    density?: number;
    sensors?: readonly PlannedCollider[];
    body: KolmoBodySpec;
    colliders: readonly PlannedCollider[];
}): React.JSX.Element {
    // Rapier retains colliders with unchanged shapes across bundle edits. Keep their refs too.
    const live = useRef<RAPIER.Collider[]>([]);
    useEffect(() => {
        if (body.isKinematic || density !== undefined || body.mass === undefined || !colliders.length) return;
        const solids = colliders.map((_, i) => {
            const collider = live.current[i];
            if (!collider) throw new KhrValidationError(`Missing collider on ${body.nodeName}`);
            return collider;
        });
        // KHR3 applies explicit density. Restore an authored budget only when no override is active.
        applyColliderBudget(body.nodeName, body.mass, solids);
    }, [body, colliders, density]);
    return (
        <>
            {colliders.map(({ spec, position, quaternion }, i) => (
                <KhrCollider key={i} c={spec} position={position} quaternion={quaternion}
                    ref={collider => { if (collider) live.current[i] = collider; }} density={body.isKinematic ? 0 : density} />
            ))}
            {sensors?.map(({ spec, position, quaternion }, i) => (
                <KhrCollider key={i} c={spec} position={position} quaternion={quaternion} sensor />
            ))}
        </>
    );
}

function chassisPose(matrix: THREE.Matrix4, spec: KhrColliderSpec): PlannedCollider {
    const position = new THREE.Vector3().fromArray(spec.localPosition).applyMatrix4(matrix);
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(matrix)
        .multiply(new THREE.Quaternion().fromArray(spec.localQuaternion)).normalize();
    return { spec, position: position.toArray(), quaternion: quaternion.toArray() };
}

function buildChassisColliders({ bodies, triggers }: KolmoAssetBundle) {
    const groups = bodies.filter(b => !b.joint && !(b.isKinematic && b.hasExplicitMotion)).map(body => {
        const matrix = bodyPoseMatrix(body);
        return {
            body,
            colliders: body.colliders.map(spec => chassisPose(matrix, spec)),
            sensors: triggers?.filter(t => t.ownerBodyNodeName === body.nodeName)
                .map(t => chassisPose(matrix, t)),
        };
    });
    if (!groups.some(group => group.colliders.length)) {
        throw new KhrValidationError("Vehicle: chassis has no colliders");
    }
    return groups;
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
    density,
    position,
    rotation,
    quaternion,
    enable = true,
    enableCustomGravity = false,
    carConfig,
    droneConfig,
    wheelConfig,
    propellerConfig,
    disabledPropeller,
    waterConfig,
    linearVelocity,
    angularVelocity,
    gravityScale,
    vehicleRef,
    jointsRef,
    children,
    ...ecctrlRest
}: Omit<VehicleProps, "id" | "src" | "bundle" | "label" | "buoyant" | "headlights" | "defaultPiloted" | "damageGraceS"> & {
    readonly bundle: KolmoAssetBundle;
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
    const collidersList = useMemo(() => buildChassisColliders(bundle), [bundle]);
    const vehicleUserData = useMemo(() => vehicleBodyData(ecctrlRest.userData), [ecctrlRest.userData]);

    const innerRef = useRef<EcctrlVehicleHandle | null>(null);
    const [measuredMass, setMeasuredMass] = React.useState<number>();
    const useColliderMass = density !== undefined || chassis.mass === undefined;
    // Child colliders mount before this effect. Read Rapier once per setup to size the suspension.
    useEffect(() => {
        if (!useColliderMass || !bundle.wheels.length) return;
        const body = innerRef.current?.body;
        if (!body || !isLiveRapierBody(world, body)) throw new KhrValidationError("Missing chassis body");
        const mass = body.mass();
        if (!(mass > 0 && Number.isFinite(mass))) throw new KhrValidationError("Vehicle requires positive solid collider mass");
        setMeasuredMass(mass);
    }, [bundle, density, useColliderMass, world]);
    const chassisMassKg = useColliderMass ? measuredMass : chassis.mass;
    const sprungMassKg = useColliderMass ? measuredMass : Math.max(bundle.totalDynamicMass, chassis.mass);
    const solvedWheels = useMemo(
        () => sprungMassKg === undefined ? [] : solveWheelLoads(bundle.wheels, sprungMassKg, refGrav),
        [bundle.wheels, sprungMassKg, refGrav],
    );
    const rotorOrigins = useMemo(
        () =>
            captureSubtreeOrigins(
                [...bundle.wheels.map((w) => w.object), ...bundle.propellers.map((p) => p.object)],
                bundle.scene,
            ),
        [bundle.wheels, bundle.propellers, bundle.scene],
    );

    const extVehicleCleanup = useRef<(() => void) | null>(null);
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

    const mergedCarConfig = useMemo<EcctrlVehicleProps["carConfig"]>(
        () => ({
            ...(chassisMassKg !== undefined && { engineHorsepower: Math.max(80, Math.round(chassisMassKg * 0.14)) }),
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
                colliders={false}
                userData={vehicleUserData}
            >
                <BundleSceneHost bundle={bundle} owner="EcctrlVehicle" />
                {children}
                {collidersList.map(({ body, colliders, sensors }) => (
                    <VehicleBodyColliders key={body.nodeName} body={body} colliders={colliders} sensors={sensors} density={density} />
                ))}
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
                        driveInvert: tag.driveInvert,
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
                            {...wheelConfig}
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
                            {...propellerConfig}
                            enable={disabledPropeller !== tag.nodeName}
                        >
                            {visual}
                        </ThrustPropeller>
                    );
                })}
            </EcctrlVehicle>
            <VehicleParts
                bundle={bundle}
                vehicleRef={innerRef}
                spawnPos={bodyPos}
                spawnQuat={bodyQuat}
                enableCustomGravity={enableCustomGravity}
                userData={vehicleUserData}
                jointsRef={jointsRef}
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
}: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const { world: rapierWorld } = useRapier();
    const lights = useMemo(() => {
        preserveNearestTextures(bundle.scene, false);
        return ensureVehicleHeadlights(bundle);
    }, [bundle]);
    const sky = useTrait(world, SkyTrait)?.sky;
    useLayoutEffect(() => {
        const exposure = sky === "night" || sky === "space" ? 1 : sky === "dusk" ? 0.45 : 0.1;
        for (const spot of lights) {
            const intensity = spot.userData.kolmoBeamCandela;
            if (typeof intensity === "number") spot.intensity = intensity * exposure;
        }
    }, [lights, sky]);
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
    const jointsRef = useRef<KhrAssemblyHandle | null>(null);
    const spawnedAtRef = useRef(0);
    if (spawnedAtRef.current === 0) spawnedAtRef.current = performance.now();
    const vehEnt = useVehicleEntity({
        id,
        label: label ?? id,
        bundle,
        vehicleRef,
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

        },
        [externalOnContactForce, vehEnt, rapierWorld, damageGraceS, contactBounds],
    );

    useFrame(() => {
        if (!play.postStepCameraRig) {
            flushDirtyVehicleDamage(world);
        }
    });

    const openJoints = useRef(new WeakSet<RAPIER.ImpulseJoint>());
    const handleDoorClick = useCallback(
        (event: { stopPropagation: () => void; object: THREE.Object3D }) => {
            for (let node: THREE.Object3D | null = event.object; node; node = node.parent) {
                const spec = bundle.bodies.find(body => body.object === node)?.joint;
                if (!spec) continue;
                const joint = jointsRef.current?.getJoint(spec.nodeName);
                if (!joint || spec.kind === "fixed" || !spec.limits || !spec.drive?.stiffness) return;
                const [lo, hi] = spec.limits;
                const closed = THREE.MathUtils.clamp(spec.drive.positionTarget ?? 0, lo, hi);
                const open = Math.abs(hi - closed) > Math.abs(lo - closed) ? hi : lo;
                const closing = openJoints.current.has(joint);
                (joint as RAPIER.UnitImpulseJoint).configureMotorPosition(
                    closing ? closed : open, spec.drive.stiffness, spec.drive.damping ?? 0,
                );
                if (closing) openJoints.current.delete(joint);
                else openJoints.current.add(joint);
                joint.body1().wakeUp();
                joint.body2().wakeUp();
                event.stopPropagation();
                return;
            }
        },
        [bundle],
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
        (jh: KhrAssemblyHandle | null) => {
            jointsRef.current = jh;
            const c1 = assignHandle(externalJointsRef, jh);
            if (!jh) return;
            return () => {
                if (jointsRef.current === jh) jointsRef.current = null;
                c1?.();
            };
        },
        [externalJointsRef],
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

function ClonedBundleVehicle(props: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly raw: KolmoAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

function LoadedVehicle(props: Omit<VehicleProps, "src" | "bundle" | "id"> & { readonly id: string; readonly src: string }): React.JSX.Element {
    const { src, ...rest } = props;
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
    return <MountedVehicle {...rest} bundle={bundle} />;
}

function ContextVehicle(props: VehicleProps): React.JSX.Element {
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
        <KolmoAssetBoundary key={src}>
            <LoadedVehicle {...rest} id={id} src={src} />
        </KolmoAssetBoundary>
    );
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    const play = useContext(PlayContext);
    if (!play) {
        if (!props.bundle) {
            throw new Error(`Standalone Kolmo <Vehicle> requires a "bundle" prop.`);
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
    return <ContextVehicle {...props} />;
}
