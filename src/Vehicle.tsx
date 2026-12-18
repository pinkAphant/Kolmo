import React, { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import type { Entity, World } from "koota";
import { useFrame } from "@react-three/fiber";
import { useRapier, type RapierRigidBody } from "@react-three/rapier";
import type { ImpulseJoint } from "@dimforge/rapier3d-compat";
import {
    DamageDirty,
    VehicleDamageTrait,
    dirtyVehicleDamageQuery,
} from "./ecs/index.ts";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { makeHeadlight } from "./cad/hardware.ts";
import { DecalRingMesh } from "./decals.ts";
import {
    deformMeshPositionsDyadic,
    ratchetVehicleImpact,
    refitBarycentricDecals,
    type VehicleDamageWords,
} from "./vehicleDamage.ts";
import { PlayContext, assignHandle, usePlayBuoyancy } from "./playContext.ts";
import type { KhrParsedAsset, KhrParsedJoint } from "@khr3/r3f";
import {
    BundleVehicle,
    BufferedVehicle,
    MountedVehicle,
    UrlVehicle,
    type KolmoVehicleHandle,
    type VehicleMountProps,
    type VehicleSeat,
} from "./vehicleMount.tsx";
import { useVehicleEntity } from "./ecs/entities.ts";
import { useWorld } from "koota/react";

export { contactImpulseNs } from "./impact.ts";

const _invSceneRoot = new THREE.Matrix4();
const _meshRelPos = new THREE.Vector3();
const _partPivotScratch: [number, number, number] = [0, 0, 0];
const _deformOpts = { partPivotInVehicle: _partPivotScratch };

export const VEHICLE_SPAWN_DAMAGE_GRACE_S = 1.15;

export function vehicleDamageGraceOpen(ageS: number, graceS: number): boolean {
    return !(graceS > 0) || ageS >= graceS;
}

export interface VehicleDeformTarget {
    readonly object: THREE.Object3D;
    readonly restPivot?: readonly [number, number, number];
}

const vehicleTargetsByEntity = new Map<Entity, readonly VehicleDeformTarget[]>();

export function registerVehicleDeformTarget(entity: Entity, targets: readonly VehicleDeformTarget[]): void {
    for (const target of targets) {
        target.object.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh || !mesh.geometry || mesh.userData.__kolmoDeformClone === true) return;
            mesh.geometry = mesh.geometry.clone();
            mesh.userData.__kolmoDeformClone = true;
        });
    }
    vehicleTargetsByEntity.set(entity, targets);
}

function driverSocketsReady(bundle: KolmoAssetBundle): boolean {
    const seat = bundle.socketPoses?.Socket_DriverSeat ?? bundle.socketPoses?.driverSeat
        ?? bundle.sockets?.Socket_DriverSeat ?? bundle.sockets?.driverSeat;
    const exit = bundle.socketPoses?.Socket_DriverExit ?? bundle.socketPoses?.driverExit
        ?? bundle.sockets?.Socket_DriverExit ?? bundle.sockets?.driverExit;
    return Boolean(seat && exit);
}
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



export interface VehicleContactBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
    readonly minZ: number;
    readonly maxZ: number;
}

const DEFAULT_CONTACT_BOUNDS: VehicleContactBounds = {
    minX: -1.1, maxX: 1.1, minY: -0.5, maxY: 1.3, minZ: -2.35, maxZ: 2.35,
};

export function computeVehicleContactBounds(bundle: KolmoAssetBundle): VehicleContactBounds {
    bundle.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(bundle.scene);
    if (box.isEmpty()) return DEFAULT_CONTACT_BOUNDS;
    const com = bundle.centerOfMass ?? [0, 0, 0];
    return {
        minX: box.min.x - com[0], maxX: box.max.x - com[0],
        minY: box.min.y - com[1], maxY: box.max.y - com[1],
        minZ: box.min.z - com[2], maxZ: box.max.z - com[2],
    };
}

export interface VehicleJointsHandle {
    readonly jointNames: readonly string[];
    getJoint(name: string): ImpulseJoint | null;
}

export interface VehicleProps extends VehicleMountProps {
    readonly id?: string;
    readonly label?: string;
    readonly buoyant?: boolean;
    readonly headlights?: boolean;
    readonly defaultPiloted?: boolean;
    readonly jointsRef?: Ref<VehicleJointsHandle | null>;
    readonly damageGraceS?: number;
}

function VehicleBuoyancy({ enabled, getBody }: { enabled: boolean; getBody: () => RapierRigidBody | null }): React.JSX.Element | null {
    const play = useContext(PlayContext);
    if (!play || !enabled) return null;
    return <BuoyancyOn getBody={getBody} />;
}

function BuoyancyOn({ getBody }: { getBody: () => RapierRigidBody | null }): null {
    usePlayBuoyancy(true, getBody);
    return null;
}

function jointsHandle(asset: KhrParsedAsset): VehicleJointsHandle {
    const byName = new Map<string, KhrParsedJoint>();
    for (const link of asset.joints) {
        byName.set(link.name, link);
        byName.set(link.second.object.name, link);
    }
    return {
        jointNames: asset.joints.map((link) => link.name || link.second.object.name),
        getJoint: (name) => byName.get(name)?.ref.current ?? null,
    };
}

function deformTargetsFor(asset: KhrParsedAsset): VehicleDeformTarget[] {
    return [{ object: asset.scene }, ...asset.bodies.map((body) => ({ object: body.object }))];
}

/** `<Vehicle>` also mounts outside `<Game>`, where there is no world to record it in. */
function useHasKolmoWorld(): boolean {
    try {
        useWorld(); // Calls `useContext` before it can throw, so hook order holds.
        return true;
    } catch {
        return false;
    }
}

type VehicleRef = (handle: KolmoVehicleHandle | null) => (() => void) | void;

/** Compose two React 19 ref callbacks; each returned cleanup runs on detach. */
function composeRefs(a: VehicleRef, b: VehicleRef): VehicleRef {
    return (handle) => {
        const ca = a(handle);
        const cb = b(handle);
        return () => {
            if (typeof cb === "function") cb();
            if (typeof ca === "function") ca();
        };
    };
}

/**
 * Koota record for a mounted vehicle. The handle reaches the entity through the documented
 * `entity.add(Ref(handle))` ref-callback pattern (`attachRef` returns its cleanup); `attachRef`
 * buffers a handle that commits before the spawn effect.
 */
function VehicleRecord({
    id,
    label,
    bundle,
    vehicleRef,
    entityCell,
    assetCell,
    headlightsOn,
    defaultPiloted,
    bindRef,
    children,
}: {
    readonly id: string;
    readonly label: string;
    readonly bundle: KolmoAssetBundle;
    readonly vehicleRef: React.RefObject<KolmoVehicleHandle | null>;
    readonly entityCell: { current: Entity | null };
    readonly assetCell: { current: KhrParsedAsset | null };
    readonly headlightsOn: boolean;
    readonly defaultPiloted: boolean;
    readonly bindRef: VehicleRef;
    readonly children: (vehicleRef: VehicleRef) => React.ReactNode;
}): React.ReactNode {
    const { world: rapierWorld } = useRapier();
    const ent = useVehicleEntity({ id, label, bundle, vehicleRef, rapierWorld, headlightsOn, defaultPiloted });
    const stamped = useRef<KhrParsedAsset | null>(null);
    useFrame(() => {
        const entity = ent.current;
        entityCell.current = entity;
        const asset = assetCell.current;
        if (!entity || !asset || stamped.current === asset) return;
        registerVehicleDeformTarget(entity, deformTargetsFor(asset));
        stamped.current = asset;
    });
    // Stable identity: a fresh ref callback per render would detach + re-attach the handle every render.
    const vehicleRefCallback = useMemo(() => composeRefs(bindRef, ent.attachRef as VehicleRef), [bindRef, ent]);
    return children(vehicleRefCallback);
}

export function Vehicle(props: VehicleProps): React.JSX.Element {
    const { buoyant = false, jointsRef, damageGraceS: _grace, headlights = true, defaultPiloted = false, id, label, ...mount } = props;
    const hasWorld = useHasKolmoWorld();
    const bodyRef = useMemo(() => ({ current: null as RapierRigidBody | null }), []);
    const getBody = useMemo(() => () => bodyRef.current, [bodyRef]);
    const entityCell = useRef<Entity | null>(null);
    const assetCell = useRef<KhrParsedAsset | null>(null);
    const internalRef = useRef<KolmoVehicleHandle | null>(null);
    useImperativeHandle(jointsRef, () => ({
        get jointNames() {
            return internalRef.current?.asset.joints.map((joint) => joint.name) ?? [];
        },
        getJoint(name: string) {
            return internalRef.current?.asset.joints.find((joint) => joint.name === name)?.ref.current ?? null;
        },
    }), []);
    const bindRef = useCallback<VehicleRef>((handle) => {
        if (!handle) return;
        internalRef.current = handle;
        bodyRef.current = handle.body;
        const forwarded = assignHandle(props.vehicleRef, handle);
        return () => {
            if (internalRef.current === handle) internalRef.current = null;
            if (bodyRef.current === handle.body) bodyRef.current = null;
            if (typeof forwarded === "function") forwarded();
            else assignHandle(props.vehicleRef, null);
        };
    }, [bodyRef, props.vehicleRef]);
    const mountWith = (vehicleRef: VehicleRef): React.JSX.Element => {
        const shared = { ...mount, vehicleRef, entityCell, assetCell };
        if (props.asset) return <MountedVehicle {...shared} asset={props.asset} />;
        if (props.bytes) return <BufferedVehicle {...shared} bytes={props.bytes} />;
        if (props.bundle) return <BundleVehicle {...shared} bundle={props.bundle} />;
        if (props.src) return <UrlVehicle {...shared} src={props.src} />;
        throw new Error("Kolmo <Vehicle> requires src, bytes, asset, or bundle");
    };
    const mounted = hasWorld && props.bundle && driverSocketsReady(props.bundle)
        ? (
            <VehicleRecord
                id={id ?? props.bundle.scene.name ?? "vehicle"}
                label={label ?? id ?? props.bundle.scene.name ?? "Vehicle"}
                bundle={props.bundle}
                vehicleRef={internalRef}
                entityCell={entityCell}
                assetCell={assetCell}
                headlightsOn={headlights}
                defaultPiloted={defaultPiloted}
                bindRef={bindRef}
            >
                {mountWith}
            </VehicleRecord>
        )
        : mountWith(bindRef);
    return (
        <>
            {mounted}
            <VehicleBuoyancy enabled={buoyant} getBody={getBody} />
        </>
    );
}

export type { KolmoVehicleHandle, VehicleSeat };
