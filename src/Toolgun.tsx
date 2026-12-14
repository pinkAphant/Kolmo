import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Container, Text } from "@react-three/uikit";
import { signal } from "@preact/signals-core";
import { ConvexHullCollider, RigidBody, useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { damp } from "maath/easing";
import {
    assertSceneIdentityWorldScale,
    cloneKhrBundle,
    isLiveRapierBody,
    solveWheelLoads,
    type EcctrlWheelTag,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrJointSpec,
    type KhrSocketPose,
} from "@khr3/core";
import {
    GLASS_PANE,
    createPristineVehicleDamage,
    getGlassPaneState,
    ratchetGlassHit,
    type GlassPaneIndex,
    type VehicleDamageWords,
} from "./vehicleDamage.ts";
import { useKhrGlb } from "@khr3/core/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { type World } from "koota";
import { useTrait } from "koota/react";
import { usePilotSession, useWorld } from "./ecs/index.ts";
import { ACTOR_GROUND_CLEARANCE } from "./Actor.tsx";
import { Vehicle } from "./Vehicle.tsx";
import { Prop } from "./Prop.tsx";
import { C12SinglePiece } from "./Settlement.tsx";
import { KolmoDecalPool, isDecalSurfaceEligible } from "./decals.ts";
import {
    ECCTRL_EXCLUDE_RAY_USERDATA,
    applyLaminatedGlassShader,
    createLaminatedGlassUniforms,
    ensureMeterTangentUv2,
    fractureGlassPaneVoronoi,
    shatterGeometryIntoOctants,
    stampLaminatedGlassCrack,
    type GlassVoronoiShard,
    type LaminatedGlassUniforms,
    type ShatterShard,
} from "./shatter.ts";
import { DEFAULT_SUIKA_TIERS, SuikaBody, SuikaMergeArbiter, type SuikaMergeEvent } from "./suika.tsx";
import { compileKolmogorovCarBundle } from "./cars/compiler.ts";
import {
    C12_MODULE_METRES,
    addPieceToPlacementIndex,
    createPlacementIndex,
    poseToFloat,
    snapToolgunC12Placement,
    type KolmoC12PieceKind,
} from "./world.ts";
import {
    HandheldSlotTrait,
    KolmoAssetBoundary,
    ToolgunTrait,
    typingTarget,
    useClonedKhrBundle,
    usePlay,
} from "./playContext.ts";
import { DiegeticScreen } from "./DiegeticScreen.tsx";
import { buildWheelPuckGroup, makeChamferBox } from "./cad/index.ts";
import { attachScreenSocketNode } from "./screens/compiler.ts";

export type ToolgunMode = "spawn" | "wheel" | "c12" | "suika" | "shatter" | "decal" | "inspect";

export interface AttachWheelToBundleOptions {
    readonly radius?: number;
    readonly width?: number;
    readonly travel?: number;
    readonly drive?: boolean;
    readonly brake?: boolean;
    readonly steer?: boolean;
    readonly maxSteeringAngle?: number;
}

/**
 * Clones any `KhrAssetBundle` (wooden log, bathtub, crate, or vehicle), welds a real CAD wheel puck
 * + `OMI_vehicle_wheel` tag at `(hitLocalPoint, hitLocalNormal)` in bundle-root coordinates, and
 * rebalances equal `M / N` Hooke slinky stiffness across all `N` attached wheels (`1..17..N`).
 */
export function attachWheelToBundle(
    sourceBundle: KhrAssetBundle,
    hitLocalPoint: readonly [number, number, number],
    hitLocalNormal: readonly [number, number, number],
    options: AttachWheelToBundleOptions = {},
): KhrAssetBundle {
    const next = cloneKhrBundle(sourceBundle);
    const radius = Math.max(0.12, options.radius ?? 0.36);
    const width = Math.max(0.08, options.width ?? 0.24);
    const travel = Math.max(0.12, options.travel ?? 0.32);

    const nx = hitLocalNormal[0];
    const nz = hitLocalNormal[2];
    const horizLen = Math.hypot(nx, nz);
    const sideSign: 1 | -1 = Math.abs(nx) >= 0.15 ? (nx >= 0 ? 1 : -1) : hitLocalPoint[0] >= 0 ? 1 : -1;
    const outX = horizLen > 0.15 ? nx / horizLen : sideSign;
    const outZ = horizLen > 0.15 ? nz / horizLen : 0;

    const hubPos: [number, number, number] = [
        Math.round((hitLocalPoint[0] + outX * (width * 0.5)) * 1000) / 1000,
        Math.round(hitLocalPoint[1] * 1000) / 1000,
        Math.round((hitLocalPoint[2] + outZ * (width * 0.5)) * 1000) / 1000,
    ];

    const idx = next.wheels.length;
    let nodeName = `wheel_zap_${idx}`;
    while (next.scene.getObjectByName(nodeName)) {
        nodeName = `${nodeName}_x`;
    }

    const wheelGroup = buildWheelPuckGroup(
        { radius, width, sides: 12, rimRatio: 0.56, cullInnerBackface: false, preset: "beadlock" },
        sideSign,
        nodeName,
        true,
    );
    wheelGroup.position.set(hubPos[0], hubPos[1], hubPos[2]);
    next.scene.add(wheelGroup);
    next.scene.updateMatrixWorld(true);

    const steer = options.steer ?? hubPos[2] > next.centerOfMass[2] + 0.15;
    const drive = options.drive ?? true;
    const brake = options.brake ?? true;
    const maxSteeringAngle = steer ? (options.maxSteeringAngle ?? 0.52) : undefined;

    const rawWheels: EcctrlWheelTag[] = [
        ...next.wheels.map((w) => ({ ...w, springK: undefined, dampingC: undefined })),
        {
            nodeName,
            object: wheelGroup,
            position: hubPos,
            quaternion: [0, 0, 0, 1],
            radius,
            width,
            steer,
            drive,
            brake,
            travel,
            ...(maxSteeringAngle !== undefined ? { maxSteeringAngle } : {}),
        },
    ];

    const massKg = next.totalDynamicMass > 1 ? next.totalDynamicMass : 400;
    const solved = solveWheelLoads(rawWheels, massKg, next.centerOfMass);
    next.wheels.length = 0;
    for (const sw of solved) {
        next.wheels.push({
            ...sw.tag,
            springK: Math.round(sw.springK * 100) / 100,
            dampingC: Math.round(sw.dampingC * 100) / 100,
            maxBrakeTorque: Math.round(sw.cornerMassKg * 9.81 * sw.tag.radius),
        });
    }

    if (!next.sockets.seat_driver && !next.sockets.seat) {
        next.sockets.seat_driver = [0, Math.round((next.centerOfMass[1] + radius) * 1000) / 1000, 0];
    }
    return next;
}

export interface KolmoArmedAsset {
    readonly id: string;
    readonly name: string;
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    readonly kind: "vehicle" | "prop";
    readonly fixed?: boolean;
    readonly buoyant?: boolean;
}

export interface ToolgunSnapPose {
    readonly spawnPosition: [number, number, number];
    readonly spawnQuaternion: [number, number, number, number];
    readonly ghostPosition: [number, number, number];
    readonly ghostQuaternion: [number, number, number, number];
}

interface SpawnedAsset {
    readonly key: string;
    readonly asset: KolmoArmedAsset;
    readonly position: [number, number, number];
    readonly quaternion: [number, number, number, number];
}

interface PlacedC12Item {
    readonly key: string;
    readonly kind: KolmoC12PieceKind;
    readonly position: [number, number, number];
    readonly yawStep: number;
}

interface SpawnedSuikaItem {
    readonly id: string;
    readonly tier: number;
    readonly position: [number, number, number];
    readonly linearVelocity: [number, number, number];
}

interface ActiveShardItem {
    readonly key: string;
    readonly shard: ShatterShard | GlassVoronoiShard;
    readonly material: THREE.Material;
    readonly position: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly linearVelocity: [number, number, number];
}

function setToolgunArmedName(world: World, armedName: string): void {
    if (!world.has(ToolgunTrait)) {
        world.add(ToolgunTrait({ armedName }));
        return;
    }
    if (world.get(ToolgunTrait)?.armedName !== armedName) {
        world.set(ToolgunTrait, { armedName });
    }
}

const spawnForward = new THREE.Vector3();
const spawnQuat = new THREE.Quaternion();
const handOffset = new THREE.Vector3();
const handQuat = new THREE.Quaternion();
const _snapEx = new THREE.Vector3();
const _snapNegEx = new THREE.Vector3();
const _snapEy = new THREE.Vector3();
const _snapEz = new THREE.Vector3();
const _snapMat = new THREE.Matrix4();
const _snapQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _ghostQuat = new THREE.Quaternion();
const _sampleGroundPoint: [number, number, number] = [0, 0, 0];
const _sampleGroundNormal: [number, number, number] = [0, 1, 0];
const _sampleForwardXZ: [number, number, number] = [0, 0, 1];
const _aimOrigin = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _worldNormal = new THREE.Vector3();
const _normalMatrix = new THREE.Matrix3();
const _raycaster = new THREE.Raycaster();
const _Y_AXIS = new THREE.Vector3(0, 1, 0);
const _shatterWorldPos = new THREE.Vector3();
const _shatterWorldQuat = new THREE.Quaternion();
const _shatterOffset = new THREE.Vector3();
const _shatterLocalHit = new THREE.Vector3();
const _shatterBox = new THREE.Box3();
const _shatterSize = new THREE.Vector3();
const _gripInvQuat = new THREE.Quaternion();
const _gripNegPos = new THREE.Vector3();
const _spawnFireQuat = new THREE.Quaternion();
const MAX_ACTIVE_SHARDS = 32;
const SUIKA_MAX_BODIES = 36;

function readEnabled(enabled: boolean | { readonly value: boolean } | undefined): boolean {
    if (enabled === undefined) return true;
    return typeof enabled === "boolean" ? enabled : Boolean(enabled.value);
}

function appendCappedShards(
    prev: readonly ActiveShardItem[],
    added: readonly ActiveShardItem[],
): readonly ActiveShardItem[] {
    const combined = [...prev, ...added];
    if (combined.length <= MAX_ACTIVE_SHARDS) return combined;
    const evictCount = combined.length - MAX_ACTIVE_SHARDS;
    for (let i = 0; i < evictCount; i++) {
        combined[i]!.shard.geometry.dispose();
    }
    return combined.slice(evictCount);
}

class SuikaItemStore {
    private items: readonly SpawnedSuikaItem[] = [];
    private readonly listeners = new Set<() => void>();
    private seq = 0;

    readonly subscribe = (fn: () => void): (() => void) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    };

    readonly getSnapshot = (): readonly SpawnedSuikaItem[] => this.items;

    spawn(
        tier: number,
        position: [number, number, number],
        linearVelocity: [number, number, number],
        maxBodies = SUIKA_MAX_BODIES,
    ): void {
        const id = `suika-${++this.seq}`;
        const next = [...this.items, { id, tier, position, linearVelocity }];
        this.items = next.length > maxBodies ? next.slice(next.length - maxBodies) : next;
        this.emit();
    }

    applyMerges(merges: readonly SuikaMergeEvent[], maxBodies = SUIKA_MAX_BODIES): void {
        if (merges.length === 0) return;
        const removeSet = new Set<string>();
        for (let i = 0; i < merges.length; i++) {
            removeSet.add(merges[i]!.removeIds[0]);
            removeSet.add(merges[i]!.removeIds[1]);
        }
        const kept = this.items.filter((it) => !removeSet.has(it.id));
        for (let i = 0; i < merges.length; i++) {
            const m = merges[i]!;
            kept.push({
                id: `suika-merge-${++this.seq}`,
                tier: m.nextTier,
                position: m.position,
                linearVelocity: m.linearVelocity,
            });
        }
        this.items = kept.length > maxBodies ? kept.slice(kept.length - maxBodies) : kept;
        this.emit();
    }

    clear(): void {
        if (this.items.length === 0) return;
        this.items = [];
        this.emit();
    }

    private emit(): void {
        for (const fn of this.listeners) fn();
    }
}
const _shatterFallbackMat = new THREE.MeshStandardMaterial({ color: "#94a3b8", flatShading: true });
const _glassDamageByMesh = new WeakMap<THREE.Mesh, VehicleDamageWords>();
const _glassUniformsByMesh = new WeakMap<THREE.Mesh, LaminatedGlassUniforms>();

function resolveGlassPaneIndex(name: string): GlassPaneIndex {
    const low = name.toLowerCase();
    if (low.includes("windshield") || low.includes("front")) return GLASS_PANE.Windshield;
    if (low.includes("backlight") || low.includes("rear")) return GLASS_PANE.Backlight;
    if (low.includes("fl")) return GLASS_PANE.DoorFL;
    if (low.includes("fr")) return GLASS_PANE.DoorFR;
    if (low.includes("rl")) return GLASS_PANE.DoorRL;
    if (low.includes("rr")) return GLASS_PANE.DoorRR;
    if (low.includes("quarter_l") || low.includes("qtr_l")) return GLASS_PANE.QuarterL;
    if (low.includes("quarter_r") || low.includes("qtr_r")) return GLASS_PANE.QuarterR;
    return GLASS_PANE.DoorFL;
}

function isGlassHitMesh(mesh: THREE.Mesh, mat: THREE.Material): boolean {
    if (/glass|windshield|window|backlight|quarter/i.test(mesh.name)) return true;
    const phys = mat as THREE.MeshPhysicalMaterial;
    return (typeof phys.transmission === "number" && phys.transmission > 0.1) || mat.transparent === true;
}

/**
 * Computes an orthonormal right-handed $SO(3)$ surface-tangent spawn pose (`+Y` normal, `+Z` forward)
 * AND a flush XY `PlaneGeometry` ghost-pad pose (`+X` width = `-e_x`, `+Y` length = `+e_z`, `+Z` normal = `+e_y`)
 * that never rolls onto its side edge at any heading `0..2π` and conforms to terrain slopes.
 */
export function computeToolgunSnapPose(
    groundPoint: readonly [number, number, number],
    groundNormal: readonly [number, number, number],
    forwardXZ: readonly [number, number, number],
    kind: "vehicle" | "prop",
    out?: ToolgunSnapPose,
): ToolgunSnapPose {
    _snapEy.set(groundNormal[0], groundNormal[1], groundNormal[2]);
    if (_snapEy.lengthSq() < 1e-6) _snapEy.set(0, 1, 0);
    else _snapEy.normalize();

    _snapEz.set(forwardXZ[0], 0, forwardXZ[2]);
    if (_snapEz.lengthSq() < 1e-6) _snapEz.set(0, 0, 1);
    _snapEz.addScaledVector(_snapEy, -_snapEz.dot(_snapEy));
    if (_snapEz.lengthSq() < 1e-8) {
        _snapEz.set(0, 0, 1).addScaledVector(_snapEy, -_snapEy.z);
    }
    _snapEz.normalize();

    _snapEx.crossVectors(_snapEy, _snapEz).normalize();
    _snapEz.crossVectors(_snapEx, _snapEy).normalize();

    _snapMat.makeBasis(_snapEx, _snapEy, _snapEz);
    _snapQuat.setFromRotationMatrix(_snapMat).normalize();

    _snapNegEx.copy(_snapEx).negate();
    _snapMat.makeBasis(_snapNegEx, _snapEz, _snapEy);
    _ghostQuat.setFromRotationMatrix(_snapMat).normalize();

    const spawnLift = kind === "vehicle" ? 0.68 : 0.05;
    const ghostLift = 0.025;
    const target = out ?? {
        spawnPosition: [0, 0, 0],
        spawnQuaternion: [0, 0, 0, 1],
        ghostPosition: [0, 0, 0],
        ghostQuaternion: [0, 0, 0, 1],
    };
    target.spawnPosition[0] = groundPoint[0] + _snapEy.x * spawnLift;
    target.spawnPosition[1] = groundPoint[1] + _snapEy.y * spawnLift;
    target.spawnPosition[2] = groundPoint[2] + _snapEy.z * spawnLift;
    target.spawnQuaternion[0] = _snapQuat.x;
    target.spawnQuaternion[1] = _snapQuat.y;
    target.spawnQuaternion[2] = _snapQuat.z;
    target.spawnQuaternion[3] = _snapQuat.w;
    target.ghostPosition[0] = groundPoint[0] + _snapEy.x * ghostLift;
    target.ghostPosition[1] = groundPoint[1] + _snapEy.y * ghostLift;
    target.ghostPosition[2] = groundPoint[2] + _snapEy.z * ghostLift;
    target.ghostQuaternion[0] = _ghostQuat.x;
    target.ghostQuaternion[1] = _ghostQuat.y;
    target.ghostQuaternion[2] = _ghostQuat.z;
    target.ghostQuaternion[3] = _ghostQuat.w;
    return target;
}

let _cachedDownRay: RAPIER.Ray | null = null;

export function sampleToolgunGround(
    actorRef: React.RefObject<EcctrlHandle | null>,
    camera: THREE.Camera | undefined,
    rapier: typeof RAPIER,
    rapierWorld: RAPIER.World,
    kind: "vehicle" | "prop",
    out?: ToolgunSnapPose,
): ToolgunSnapPose {
    const actor = actorRef.current;
    if (!actor) {
        _sampleGroundPoint[0] = 0;
        _sampleGroundPoint[1] = 0.72;
        _sampleGroundPoint[2] = 0;
        _sampleGroundNormal[0] = 0;
        _sampleGroundNormal[1] = 1;
        _sampleGroundNormal[2] = 0;
        _sampleForwardXZ[0] = 0;
        _sampleForwardXZ[1] = 0;
        _sampleForwardXZ[2] = 1;
        return computeToolgunSnapPose(_sampleGroundPoint, _sampleGroundNormal, _sampleForwardXZ, kind, out);
    }
    if (camera) {
        camera.getWorldDirection(spawnForward);
        spawnForward.y = 0;
        if (spawnForward.lengthSq() > 1e-5) spawnForward.normalize();
        else {
            spawnQuat.copy(actor.currQuat);
            spawnForward.set(0, 0, 1).applyQuaternion(spawnQuat);
        }
    } else {
        spawnQuat.copy(actor.currQuat);
        spawnForward.set(0, 0, 1).applyQuaternion(spawnQuat);
    }

    const px = actor.currPos.x + spawnForward.x * 4.2;
    const pz = actor.currPos.z + spawnForward.z * 4.2;
    const fallbackGroundY = actor.currPos.y - ACTOR_GROUND_CLEARANCE;
    let gy = fallbackGroundY;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    const actorBody = isLiveRapierBody(rapierWorld, actor.body) ? actor.body : null;
    const rayY = actor.currPos.y + 4.0;
    if (!_cachedDownRay) {
        _cachedDownRay = new rapier.Ray({ x: px, y: rayY, z: pz }, { x: 0, y: -1, z: 0 });
    } else {
        _cachedDownRay.origin.x = px;
        _cachedDownRay.origin.y = rayY;
        _cachedDownRay.origin.z = pz;
    }
    const hit = rapierWorld.castRayAndGetNormal(
        _cachedDownRay,
        18.0,
        true,
        rapier.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        actorBody ?? undefined,
    );
    if (hit && hit.normal.y > 0.25) {
        gy = rayY - hit.timeOfImpact;
        nx = hit.normal.x;
        ny = hit.normal.y;
        nz = hit.normal.z;
    }

    _sampleGroundPoint[0] = px;
    _sampleGroundPoint[1] = gy;
    _sampleGroundPoint[2] = pz;
    _sampleGroundNormal[0] = nx;
    _sampleGroundNormal[1] = ny;
    _sampleGroundNormal[2] = nz;
    _sampleForwardXZ[0] = spawnForward.x;
    _sampleForwardXZ[1] = 0;
    _sampleForwardXZ[2] = spawnForward.z;
    return computeToolgunSnapPose(_sampleGroundPoint, _sampleGroundNormal, _sampleForwardXZ, kind, out);
}

interface DrivenVisualJoint {
    readonly object: THREE.Object3D;
    readonly kind: "revolute" | "prismatic";
    readonly axis: THREE.Vector3;
    readonly basePos: THREE.Vector3;
    readonly baseQuat: THREE.Quaternion;
    readonly fireTarget: number;
    current: number;
    target: number;
}

/**
 * Pure visual held viewmodel (`cloneKhrBundle` mounted directly on `Socket_Hand_R` / `tpsSocket` with
 * spring-damped joint recoil in `useFrame` and **zero** Rapier colliders overlapping `<Actor>`'s `0.30 m` capsule).
 */
function MountedVisualHeldToolgun({
    bundle,
    actorRef,
    enabled,
}: {
    readonly bundle: KhrAssetBundle;
    readonly actorRef: React.RefObject<EcctrlHandle | null>;
    readonly enabled?: ToolgunProps["enabled"];
}): React.JSX.Element {
    const play = usePlay();
    const world = useWorld();
    const gl = useThree((s) => s.gl);
    const session = usePilotSession();
    const flashTimerRef = useRef(0);
    const fireRecoverTimerRef = useRef(0);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;

    const deckModeSig = useMemo(() => signal("KOLMO TOOL"), []);
    const deckTargetSig = useMemo(() => signal("READY"), []);
    const prevArmedRef = useRef("");

    const gripHolder = useMemo(() => {
        const g = new THREE.Group();
        g.name = "Kolmo_VisualHeldGrip";
        return g;
    }, []);

    const tpsSocket = useMemo(() => {
        const g = new THREE.Group();
        g.name = "Kolmo_TpsHandSocket";
        return g;
    }, []);

    const muzzleLight = useMemo(() => {
        const light = new THREE.PointLight("#ffdca8", 0, 9, 2);
        light.name = "Kolmo_MuzzleFlash";
        return light;
    }, []);

    const drivenJoints = useMemo<DrivenVisualJoint[]>(() => {
        const out: DrivenVisualJoint[] = [];
        for (const b of bundle.bodies) {
            if (!b.joint || b.joint.kind === "fixed") continue;
            const lim = b.joint.limits;
            const fireTarget = lim ? (Math.abs(lim[0]) >= Math.abs(lim[1]) ? lim[0] : lim[1]) : -0.04;
            out.push({
                object: b.object,
                kind: b.joint.kind,
                axis: new THREE.Vector3(b.joint.axis[0], b.joint.axis[1], b.joint.axis[2]).normalize(),
                basePos: b.object.position.clone(),
                baseQuat: b.object.quaternion.clone(),
                fireTarget,
                current: 0,
                target: 0,
            });
        }
        return out;
    }, [bundle]);

    useLayoutEffect(() => {
        const gripPose = bundle.socketPoses.Socket_Hand_R ?? bundle.socketPoses.grip_primary;
        bundle.scene.position.set(0, 0, 0);
        bundle.scene.quaternion.set(0, 0, 0, 1);
        if (gripPose) {
            _gripInvQuat
                .set(
                    gripPose.quaternion[0],
                    gripPose.quaternion[1],
                    gripPose.quaternion[2],
                    gripPose.quaternion[3],
                )
                .invert();
            _gripNegPos
                .set(gripPose.position[0], gripPose.position[1], gripPose.position[2])
                .negate()
                .applyQuaternion(_gripInvQuat);
            bundle.scene.position.copy(_gripNegPos);
            bundle.scene.quaternion.copy(_gripInvQuat);
        }
        const mPos = bundle.sockets.Socket_Muzzle ?? bundle.sockets.muzzle ?? [0, 0.04, 0.22];
        muzzleLight.position.set(mPos[0], mPos[1], mPos[2]);
        bundle.scene.add(muzzleLight);
        gripHolder.add(bundle.scene);
        return () => {
            bundle.scene.remove(muzzleLight);
            gripHolder.remove(bundle.scene);
            muzzleLight.dispose();
        };
    }, [bundle, gripHolder, muzzleLight]);

    const activeSocket = session.perspective === "fps" ? play.getViewModelSocket("Socket_Hand_R") : tpsSocket;

    useLayoutEffect(() => {
        if (!activeSocket) return;
        activeSocket.add(gripHolder);
        return () => {
            activeSocket.remove(gripHolder);
        };
    }, [activeSocket, gripHolder]);

    useEffect(() => {
        if (session.mode !== "foot") return;
        const triggerFeedback = (): void => {
            if (!readEnabled(enabledRef.current)) return;
            play.triggerWeaponRecoil();
            flashTimerRef.current = 0.055;
            fireRecoverTimerRef.current = 0.085;
            muzzleLight.intensity = 16;
            for (let i = 0; i < drivenJoints.length; i++) {
                drivenJoints[i]!.target = drivenJoints[i]!.fireTarget;
            }
        };
        const onPointerDown = (e: PointerEvent): void => {
            if (!readEnabled(enabledRef.current)) return;
            if (e.pointerType === "touch" || (e.button !== 0 && e.button !== 2) || typingTarget()) return;
            triggerFeedback();
        };
        let prevTouchFire = Boolean(useButtonStore.getState().buttons.fire);
        const unsubFire = useButtonStore.subscribe((st) => {
            const next = Boolean(st.buttons.fire);
            if (next && !prevTouchFire && readEnabled(enabledRef.current)) triggerFeedback();
            prevTouchFire = next;
        });
        gl.domElement.addEventListener("pointerdown", onPointerDown);
        return () => {
            unsubFire();
            gl.domElement.removeEventListener("pointerdown", onPointerDown);
        };
    }, [gl, play, session.mode, drivenJoints, muzzleLight]);

    useFrame((_, rawDt) => {
        const isEnabled = readEnabled(enabledRef.current);
        gripHolder.visible = isEnabled && session.mode === "foot";
        tpsSocket.visible = isEnabled && session.mode === "foot" && session.perspective !== "fps";
        const dt = Math.min(Math.max(rawDt, 0), 0.05);
        const armedText = world.has(ToolgunTrait) ? (world.get(ToolgunTrait)?.armedName ?? "") : "";
        if (armedText !== prevArmedRef.current) {
            prevArmedRef.current = armedText;
            const sep = armedText.indexOf(" ");
            if (sep > 0) {
                deckModeSig.value = armedText.slice(0, sep);
                deckTargetSig.value = armedText.slice(sep + 1);
            } else {
                deckModeSig.value = "TOOLGUN";
                deckTargetSig.value = armedText || "READY";
            }
        }
        if (flashTimerRef.current > 0) {
            flashTimerRef.current = Math.max(0, flashTimerRef.current - dt);
            if (flashTimerRef.current === 0) muzzleLight.intensity = 0;
        }
        if (fireRecoverTimerRef.current > 0) {
            fireRecoverTimerRef.current = Math.max(0, fireRecoverTimerRef.current - dt);
            if (fireRecoverTimerRef.current === 0) {
                for (let i = 0; i < drivenJoints.length; i++) {
                    drivenJoints[i]!.target = 0;
                }
            }
        }
        for (let i = 0; i < drivenJoints.length; i++) {
            const j = drivenJoints[i]!;
            damp(j, "current", j.target, 0.035, dt);
            if (j.kind === "prismatic") {
                j.object.position.copy(j.basePos).addScaledVector(j.axis, j.current);
            } else {
                _yawQuat.setFromAxisAngle(j.axis, j.current);
                j.object.quaternion.copy(j.baseQuat).multiply(_yawQuat);
            }
        }
        if (session.perspective === "fps") return;
        const actor = actorRef.current;
        if (!actor) return;
        handQuat.copy(actor.currQuat);
        handOffset.set(0.32, 0.16, 0.38).applyQuaternion(handQuat);
        tpsSocket.position.set(
            actor.currPos.x + handOffset.x,
            actor.currPos.y + handOffset.y,
            actor.currPos.z + handOffset.z,
        );
        tpsSocket.quaternion.copy(handQuat);
    });

    return (
        <>
            <primitive
                object={tpsSocket}
                visible={readEnabled(enabled) && session.mode === "foot" && session.perspective !== "fps"}
                dispose={null}
            />
            {bundle.socketPoses.Socket_Screen ? (
                <DiegeticScreen
                    bundle={bundle}
                    socketName="Socket_Screen"
                    pixelDensity={2048}
                    normalOffsetM={0.0008}
                    attachToSceneNode
                    backgroundColor="#060d18"
                >
                    <Container
                        width="100%"
                        height="100%"
                        flexDirection="column"
                        justifyContent="space-between"
                        paddingX={5}
                        paddingY={3}
                        borderWidth={1}
                        borderColor="#0284c7"
                    >
                        <Text fontSize={9} fontWeight="bold" color="#38bdf8">
                            {deckModeSig}
                        </Text>
                        <Text fontSize={11} fontWeight="bold" color="#fde68a">
                            {deckTargetSig}
                        </Text>
                    </Container>
                </DiegeticScreen>
            ) : null}
        </>
    );
}

function SrcHeldToolgun({
    src,
    actorRef,
    enabled,
}: {
    readonly src: string;
    readonly actorRef: React.RefObject<EcctrlHandle | null>;
    readonly enabled?: ToolgunProps["enabled"];
}): React.JSX.Element {
    const bundle = useKhrGlb(src);
    return <MountedVisualHeldToolgun bundle={bundle} actorRef={actorRef} enabled={enabled} />;
}

function ClonedHeldToolgun({
    raw,
    actorRef,
    enabled,
}: {
    readonly raw: KhrAssetBundle;
    readonly actorRef: React.RefObject<EcctrlHandle | null>;
    readonly enabled?: ToolgunProps["enabled"];
}): React.JSX.Element {
    const bundle = useClonedKhrBundle(raw);
    return <MountedVisualHeldToolgun bundle={bundle} actorRef={actorRef} enabled={enabled} />;
}

let _defaultToolgunBundle: KhrAssetBundle | null = null;

/**
 * Compiles a zero-GLB `[1, 1, 1]` SI procedural handheld Toolgun viewmodel bundle (`0.26 m` length)
 * featuring a lathe emitter barrel, ergonomic raked grip (`Socket_Hand_R` / `grip_primary`),
 * prismatic recoil slide (`[0, -0.026] m`), and `Socket_Muzzle` (`[0, 0.046, 0.215]`).
 */
export function compileKolmogorovToolgunBundle(): KhrAssetBundle {
    const scene = new THREE.Group();
    scene.name = "Kolmo_ProceduralToolgun";

    const frameMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.36,
        metalness: 0.62,
        flatShading: true,
    });
    const alloyMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.24,
        metalness: 0.82,
        flatShading: true,
    });
    const gripMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.78,
        metalness: 0.12,
        flatShading: true,
    });
    const coilMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.85,
        roughness: 0.22,
        metalness: 0.35,
        flatShading: true,
    });

    const receiver = new THREE.Group();
    receiver.name = "Receiver";
    scene.add(receiver);

    // Faceted 8-gon stepped emitter barrel along +Z
    const barrelPts = [
        new THREE.Vector2(0.017, 0.01),
        new THREE.Vector2(0.02, 0.088),
        new THREE.Vector2(0.0145, 0.092),
        new THREE.Vector2(0.0145, 0.16),
        new THREE.Vector2(0.022, 0.192),
        new THREE.Vector2(0.013, 0.215),
    ];
    const barrelGeo = new THREE.LatheGeometry(barrelPts, 8);
    barrelGeo.rotateX(Math.PI * 0.5);
    const barrelMesh = new THREE.Mesh(barrelGeo, alloyMat);
    barrelMesh.position.set(0, 0.046, 0);
    receiver.add(barrelMesh);

    // Faceted octagonal inductor fins
    for (const zRing of [0.096, 0.126, 0.156]) {
        const finGeo = new THREE.CylinderGeometry(0.0205, 0.0205, 0.0065, 8);
        finGeo.rotateX(Math.PI * 0.5);
        const fin = new THREE.Mesh(finGeo, coilMat);
        fin.position.set(0, 0.046, zRing);
        receiver.add(fin);
    }

    // Machined lower chassis + trigger guard frame
    const lowerShape = new THREE.Shape();
    lowerShape.moveTo(-0.042, 0.008);
    lowerShape.lineTo(0.095, 0.008);
    lowerShape.lineTo(0.112, 0.028);
    lowerShape.lineTo(-0.048, 0.028);
    lowerShape.closePath();
    const lowerGeo = new THREE.ExtrudeGeometry(lowerShape, { depth: 0.028, bevelEnabled: false });
    lowerGeo.rotateY(Math.PI * 0.5);
    lowerGeo.translate(-0.014, 0, 0);
    // ExtrudeGeometry after +90 deg Y maps shape X -> -Z; mirror shape X into +Z:
    lowerGeo.scale(1, 1, -1);
    lowerGeo.computeVertexNormals();
    const lowerMesh = new THREE.Mesh(lowerGeo, frameMat);
    receiver.add(lowerMesh);

    // Faceted chamfered CAD pistol grip raked from origin (`Socket_Hand_R`)
    const gripCross = new THREE.Shape();
    gripCross.moveTo(-0.014, -0.018);
    gripCross.lineTo(0.014, -0.018);
    gripCross.lineTo(0.016, -0.006);
    gripCross.lineTo(0.016, 0.012);
    gripCross.lineTo(0.012, 0.02);
    gripCross.lineTo(-0.012, 0.02);
    gripCross.lineTo(-0.016, 0.012);
    gripCross.lineTo(-0.016, -0.006);
    gripCross.closePath();
    const gripGeo = new THREE.ExtrudeGeometry(gripCross, {
        depth: 0.104,
        bevelEnabled: true,
        bevelSize: 0.002,
        bevelThickness: 0.002,
        bevelSegments: 1,
    });
    gripGeo.rotateX(Math.PI * 0.5);
    gripGeo.translate(0, 0.012, -0.008);
    const gripMesh = new THREE.Mesh(gripGeo, gripMat);
    gripMesh.rotation.x = -0.22;
    receiver.add(gripMesh);

    // Trigger guard bow
    const guardGeo = new THREE.BoxGeometry(0.012, 0.028, 0.044);
    const guardMesh = new THREE.Mesh(guardGeo, frameMat);
    guardMesh.position.set(0, -0.006, 0.036);
    receiver.add(guardMesh);

    // Prismatic top recoil slide (`-Z` impulse kick on fire) with machined MIL-STD-1913 accessory rail top ribs
    const slide = new THREE.Group();
    slide.name = "Slide";
    scene.add(slide);

    const slideShape = new THREE.Shape();
    slideShape.moveTo(-0.017, 0.028);
    slideShape.lineTo(0.017, 0.028);
    slideShape.lineTo(0.017, 0.056);
    slideShape.lineTo(0.012, 0.065);
    slideShape.lineTo(-0.012, 0.065);
    slideShape.lineTo(-0.017, 0.056);
    slideShape.closePath();
    const slideGeo = new THREE.ExtrudeGeometry(slideShape, {
        depth: 0.145,
        bevelEnabled: true,
        bevelSize: 0.002,
        bevelThickness: 0.0025,
        bevelSegments: 1,
    });
    slideGeo.translate(0, 0, -0.055);
    const slideMesh = new THREE.Mesh(slideGeo, frameMat);
    slide.add(slideMesh);

    for (let zRib = -0.035; zRib <= 0.075; zRib += 0.012) {
        const rib = new THREE.Mesh(makeChamferBox([0.021, 0.004, 0.0055], 0.0005, { snapToLattice: false }), alloyMat);
        rib.position.set(0, 0.068, zRib);
        slide.add(rib);
    }

    // Angled top telemetry deck (`Socket_Screen`, `0.044 m × 0.028 m`) mounted at rear of Receiver.
    // With Three.js default 'XYZ' Euler order (M = Rx(x) * Ry(pi)), x = +0.58 maps local +Z [0,0,1] -> [0, +0.548, -0.836] (upward & back toward operator eye).
    const deckTiltRad = 0.58;
    const deckGroup = new THREE.Group();
    deckGroup.name = "TelemetryDeck";
    deckGroup.position.set(0, 0.081, -0.056);
    deckGroup.rotation.set(deckTiltRad, Math.PI, 0);
    deckGroup.scale.set(1, 1, 1);
    const deckHousing = new THREE.Mesh(makeChamferBox([0.048, 0.032, 0.007], 0.001, { snapToLattice: false }), frameMat);
    deckHousing.position.set(0, 0, -0.0036);
    deckGroup.add(deckHousing);
    const deckGlassMat = new THREE.MeshStandardMaterial({
        color: 0x060d18,
        roughness: 0.18,
        metalness: 0.14,
        flatShading: true,
    });
    const deckGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.044, 0.028), deckGlassMat);
    deckGlass.name = "ToolgunDeckGlass";
    deckGroup.add(deckGlass);
    receiver.add(deckGroup);
    scene.updateMatrixWorld(true);

    const deckWorldPos = new THREE.Vector3();
    const deckWorldQuat = new THREE.Quaternion();
    deckGroup.getWorldPosition(deckWorldPos);
    deckGroup.getWorldQuaternion(deckWorldQuat);
    const stampedDeckScreen = attachScreenSocketNode(
        receiver,
        [
            Math.round(deckWorldPos.x * 10000) / 10000,
            Math.round(deckWorldPos.y * 10000) / 10000,
            Math.round(deckWorldPos.z * 10000) / 10000,
        ],
        [deckWorldQuat.x, deckWorldQuat.y, deckWorldQuat.z, deckWorldQuat.w],
        [0.044, 0.028],
        "Socket_Screen",
    );

    const idQuat: [number, number, number, number] = [0, 0, 0, 1];
    const receiverBody: KhrBodySpec = {
        nodeName: "Receiver",
        object: receiver,
        isKinematic: false,
        mass: 0.85,
        centerOfMass: [0, 0.02, 0.04],
        inertiaDiagonal: [0.0042, 0.0048, 0.0012],
        inertiaOrientation: idQuat,
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [0, 0, 0],
        localQuaternion: idQuat,
        colliders: [
            {
                shape: { type: "box", size: [0.036, 0.13, 0.22] },
                localPosition: [0, 0.015, 0.06],
                localQuaternion: idQuat,
                friction: 0.6,
                restitution: 0.1,
            },
        ],
        joint: null,
        role: "receiver",
    };

    const slideJoint: KhrJointSpec = {
        index: 0,
        nodeName: "Slide",
        connectedNodeName: "Receiver",
        kind: "prismatic",
        axis: [0, 0, 1],
        limits: [-0.026, 0],
        enableCollision: false,
        drive: null,
        drives: [],
        anchor1: [0, 0.046, 0],
        anchor2: [0, 0.046, 0],
        role: "slide",
    };

    const slideBody: KhrBodySpec = {
        nodeName: "Slide",
        object: slide,
        isKinematic: false,
        mass: 0.22,
        centerOfMass: [0, 0.046, 0.02],
        inertiaDiagonal: [0.0005, 0.0006, 0.0002],
        inertiaOrientation: idQuat,
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [0, 0, 0],
        localQuaternion: idQuat,
        colliders: [],
        joint: slideJoint,
        role: "slide",
    };

    const handPos: [number, number, number] = [0, 0, 0];
    const muzzlePos: [number, number, number] = [0, 0.046, 0.215];
    const screenPos: [number, number, number] = [...stampedDeckScreen.pose.position];
    const socketPoses: Record<string, KhrSocketPose> = {
        Socket_Hand_R: { name: "Socket_Hand_R", position: handPos, quaternion: idQuat, parentPartName: "Receiver" },
        grip_primary: { name: "grip_primary", position: handPos, quaternion: idQuat, parentPartName: "Receiver" },
        Socket_Muzzle: { name: "Socket_Muzzle", position: muzzlePos, quaternion: idQuat, parentPartName: "Receiver" },
        muzzle: { name: "muzzle", position: muzzlePos, quaternion: idQuat, parentPartName: "Receiver" },
        Socket_Screen: stampedDeckScreen.pose,
    };

    scene.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(scene);

    return {
        scene,
        bodies: [receiverBody, slideBody],
        wheels: [],
        propellers: [],
        sockets: {
            Socket_Hand_R: handPos,
            grip_primary: handPos,
            Socket_Muzzle: muzzlePos,
            muzzle: muzzlePos,
            Socket_Screen: screenPos,
        },
        socketPoses,
        totalDynamicMass: 1.07,
        centerOfMass: [0, 0.025, 0.036],
    };
}

function getDefaultToolgunBundle(): KhrAssetBundle {
    if (!_defaultToolgunBundle) {
        _defaultToolgunBundle = compileKolmogorovToolgunBundle();
    }
    return _defaultToolgunBundle;
}

let _defaultArmedCarBundle: KhrAssetBundle | null = null;
function getDefaultArmedVehicleAsset(): KolmoArmedAsset {
    if (!_defaultArmedCarBundle) {
        _defaultArmedCarBundle = compileKolmogorovCarBundle(0xbfa4d5ac);
    }
    return {
        id: "kolmo-coupe",
        name: "Kolmo Coupe",
        bundle: _defaultArmedCarBundle,
        kind: "vehicle",
    };
}

export interface ToolgunProps {
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    readonly actorRef?: React.RefObject<EcctrlHandle | null>;
    readonly defaultArmedAsset?: KolmoArmedAsset;
    readonly defaultMode?: ToolgunMode;
    /** Show a `#38bdf8` `0.20`-opacity ghost snap preview pad on foot (`default: true`). */
    readonly ghostPreview?: boolean;
    /** Enable/disable Toolgun input, firing, ghost preview, and held viewmodel (`default: true`). */
    readonly enabled?: boolean | { readonly value: boolean };
}

const NOOP_RAYCAST = (): null => null;

export function Toolgun({
    src,
    bundle: initialHeldBundle,
    actorRef: propActorRef,
    defaultArmedAsset,
    defaultMode = "spawn",
    ghostPreview = true,
    enabled = true,
}: ToolgunProps): React.JSX.Element {
    const play = usePlay();
    const actorRef = propActorRef ?? play.actorRef;
    const world = useWorld();
    const session = usePilotSession();
    const gl = useThree((s) => s.gl);
    const camera = useThree((s) => s.camera);
    const scene = useThree((s) => s.scene);
    const { rapier, world: rapierWorld } = useRapier();

    const [studioOpen, setStudioOpen] = useState(false);
    const [mode, setMode] = useState<ToolgunMode>(defaultMode);
    const [armedAsset, setArmedAsset] = useState<KolmoArmedAsset | null>(
        () => defaultArmedAsset ?? getDefaultArmedVehicleAsset(),
    );
    const [heldOverrideBundle, setHeldOverrideBundle] = useState<KhrAssetBundle | null>(null);
    const [c12Piece, setC12Piece] = useState<KolmoC12PieceKind>("Wall");
    const [yawStep, setYawStep] = useState(0);
    const [suikaTier, setSuikaTier] = useState(0);

    const [spawned, setSpawned] = useState<readonly SpawnedAsset[]>([]);
    const [placedC12, setPlacedC12] = useState<readonly PlacedC12Item[]>([]);
    const [shards, setShards] = useState<readonly ActiveShardItem[]>([]);

    const suikaStore = useMemo(() => new SuikaItemStore(), []);
    const suikaItems = useSyncExternalStore(suikaStore.subscribe, suikaStore.getSnapshot);
    const suikaArbiter = useMemo(() => new SuikaMergeArbiter(), []);
    const decalPool = useMemo(() => new KolmoDecalPool(64), []);
    useEffect(() => () => decalPool.dispose(), [decalPool]);

    // Sync caller updates when defaultArmedAsset changes
    useEffect(() => {
        if (defaultArmedAsset) {
            setArmedAsset(defaultArmedAsset);
        }
    }, [defaultArmedAsset]);

    const serialRef = useRef(0);
    useEffect(() => {
        if (!world.has(HandheldSlotTrait)) {
            world.add(HandheldSlotTrait({ active: "toolgun" }));
        }
        return () => {
            if (world.has(HandheldSlotTrait)) {
                world.remove(HandheldSlotTrait);
            }
        };
    }, [world]);
    const handheldSlot = useTrait(world, HandheldSlotTrait);
    const slotActive = (handheldSlot?.active ?? "toolgun") === "toolgun";
    const slotActiveRef = useRef(slotActive);
    slotActiveRef.current = slotActive;
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const stateRef = useRef({ mode, armedAsset, c12Piece, yawStep, suikaTier, studioOpen });
    stateRef.current = { mode, armedAsset, c12Piece, yawStep, suikaTier, studioOpen };

    const hudLabel = useMemo(() => {
        if (mode === "spawn") return armedAsset?.name ?? "SPAWN";
        if (mode === "wheel") return "WHEEL ZAP";
        if (mode === "c12") return `C12:${c12Piece}`;
        if (mode === "suika") return `Suika:T${suikaTier}`;
        return mode.toUpperCase();
    }, [mode, armedAsset, c12Piece, suikaTier]);

    const c12IndexRef = useRef(createPlacementIndex());

    const hudLabelRef = useRef(hudLabel);
    hudLabelRef.current = hudLabel;

    const ghostRef = useRef<THREE.Mesh | null>(null);
    const ghostPoseRef = useRef<ToolgunSnapPose>({
        spawnPosition: [0, 0, 0],
        spawnQuaternion: [0, 0, 0, 1],
        ghostPosition: [0, 0, 0],
        ghostQuaternion: [0, 0, 0, 1],
    });

    const clearWorldSpawns = useCallback(() => {
        setSpawned([]);
        setPlacedC12([]);
        c12IndexRef.current = createPlacementIndex();
        suikaStore.clear();
        setShards((prev) => {
            for (const s of prev) s.shard.geometry.dispose();
            return [];
        });
        suikaArbiter.clear();
        decalPool.clear();
    }, [suikaStore, suikaArbiter, decalPool]);

    useFrame(() => {
        if (suikaArbiter.size >= 2) {
            const merges = suikaArbiter.step(DEFAULT_SUIKA_TIERS, (b) => isLiveRapierBody(rapierWorld, b));
            if (merges.length > 0) {
                suikaStore.applyMerges(merges, SUIKA_MAX_BODIES);
            }
        }

        const isEnabled = slotActiveRef.current && readEnabled(enabledRef.current);

        const g = ghostRef.current;
        if (!g) return;
        const showGhost =
            isEnabled &&
            ghostPreview &&
            session.mode === "foot" &&
            (stateRef.current.mode === "spawn" || stateRef.current.mode === "c12");
        g.visible = showGhost;
        if (!showGhost) return;

        const kind = stateRef.current.mode === "spawn" && stateRef.current.armedAsset?.kind === "vehicle" ? "vehicle" : "prop";
        const snap = sampleToolgunGround(actorRef, camera, rapier, rapierWorld, kind, ghostPoseRef.current);
        g.position.set(snap.ghostPosition[0], snap.ghostPosition[1], snap.ghostPosition[2]);
        g.quaternion.set(snap.ghostQuaternion[0], snap.ghostQuaternion[1], snap.ghostQuaternion[2], snap.ghostQuaternion[3]);
    });

    useEffect(() => {
        const sync = (): void => {
            setToolgunArmedName(world, slotActive && readEnabled(enabled) ? hudLabel : "");
        };
        sync();
        let unsubSignal: (() => void) | undefined;
        if (
            enabled &&
            typeof enabled === "object" &&
            "subscribe" in enabled &&
            typeof (enabled as { subscribe?: unknown }).subscribe === "function"
        ) {
            unsubSignal = (enabled as { subscribe: (fn: () => void) => () => void }).subscribe(sync);
        }
        return () => {
            unsubSignal?.();
            setToolgunArmedName(world, "");
        };
    }, [world, hudLabel, enabled, slotActive]);

    useEffect(() => {
        const fireToolgun = (): void => {
            const st = stateRef.current;
            if (!slotActiveRef.current || !readEnabled(enabledRef.current) || st.studioOpen || typingTarget()) return;

            if (st.mode === "spawn") {
                const asset = st.armedAsset;
                if (!asset || (!asset.src && !asset.bundle)) {
                    if (typeof document !== "undefined") document.exitPointerLock?.();
                    setStudioOpen(true);
                    return;
                }
                const snap = sampleToolgunGround(actorRef, camera, rapier, rapierWorld, asset.kind);
                const n = ++serialRef.current;
                _spawnFireQuat.set(
                    snap.spawnQuaternion[0],
                    snap.spawnQuaternion[1],
                    snap.spawnQuaternion[2],
                    snap.spawnQuaternion[3],
                );
                if (st.yawStep !== 0) {
                    _yawQuat.setFromAxisAngle(_Y_AXIS, (st.yawStep * Math.PI) / 6);
                    _spawnFireQuat.multiply(_yawQuat);
                }
                setSpawned((prev) => [
                    ...prev,
                    {
                        key: `${asset.id}-${n}`,
                        asset,
                        position: [...snap.spawnPosition],
                        quaternion: [_spawnFireQuat.x, _spawnFireQuat.y, _spawnFireQuat.z, _spawnFireQuat.w],
                    },
                ]);
                return;
            }

            if (st.mode === "c12") {
                const snap = sampleToolgunGround(actorRef, camera, rapier, rapierWorld, "prop");
                const targetPt: [number, number, number] = [
                    snap.ghostPosition[0],
                    snap.ghostPosition[1] - 0.025,
                    snap.ghostPosition[2],
                ];
                const exactPose = snapToolgunC12Placement(c12IndexRef.current, st.c12Piece, targetPt, st.yawStep);
                const floatPose = poseToFloat(exactPose);
                const n = ++serialRef.current;
                const key = `c12-${n}`;
                addPieceToPlacementIndex(c12IndexRef.current, {
                    id: key,
                    kind: st.c12Piece,
                    pose: exactPose,
                });
                setPlacedC12((prev) => [
                    ...prev,
                    { key, kind: st.c12Piece, position: floatPose.position, yawStep: exactPose.yaw },
                ]);
                return;
            }

            if (st.mode === "suika") {
                camera.getWorldPosition(_aimOrigin);
                camera.getWorldDirection(_aimDir).normalize();
                suikaStore.spawn(
                    st.suikaTier,
                    [
                        _aimOrigin.x + _aimDir.x * 1.6,
                        _aimOrigin.y + _aimDir.y * 1.6,
                        _aimOrigin.z + _aimDir.z * 1.6,
                    ],
                    [_aimDir.x * 9.5, _aimDir.y * 9.5 + 1.8, _aimDir.z * 9.5],
                    SUIKA_MAX_BODIES,
                );
                return;
            }

            // Raycast scene meshes for `decal`, `shatter`, or `inspect`
            camera.getWorldPosition(_aimOrigin);
            camera.getWorldDirection(_aimDir).normalize();
            _raycaster.set(_aimOrigin, _aimDir);
            _raycaster.far = 48;
            const hits = _raycaster.intersectObjects(scene.children, true);
            const hit = hits.find((h) => {
                const m = h.object as THREE.Mesh;
                if (!m.isMesh || m.name === "Kolmo_GhostSnapPreview" || m.name.startsWith("Kolmo_Decal_")) return false;
                if (!isDecalSurfaceEligible(m)) return false;
                if ((m.userData as { ecctrl?: { excludeRay?: boolean } } | undefined)?.ecctrl?.excludeRay) return false;
                return true;
            });
            if (!hit) return;
            const hitMesh = hit.object as THREE.Mesh;

            if (st.mode === "wheel") {
                if (play.cameraColliderMeshes.includes(hitMesh)) return;
                let cur: THREE.Object3D | null = hitMesh;
                let spawnKey: string | null = null;
                let spawnRoot: THREE.Object3D | null = null;
                while (cur) {
                    if (cur.name.startsWith("KolmoSpawn_")) {
                        spawnKey = cur.name.slice("KolmoSpawn_".length);
                        spawnRoot = cur;
                        break;
                    }
                    cur = cur.parent;
                }
                if (!spawnKey || !spawnRoot) return;
                if (hit.face) {
                    _normalMatrix.getNormalMatrix(hitMesh.matrixWorld);
                    _worldNormal.copy(hit.face.normal).applyMatrix3(_normalMatrix).normalize();
                } else {
                    _worldNormal.copy(_aimDir).negate();
                }
                const bodyRoot = spawnRoot.children[0] ?? spawnRoot;
                bodyRoot.updateWorldMatrix(true, false);
                const worldPos = new THREE.Vector3();
                const worldQuat = new THREE.Quaternion();
                bodyRoot.getWorldPosition(worldPos);
                bodyRoot.getWorldQuaternion(worldQuat);
                const invQuat = worldQuat.clone().invert();
                const localHit = hit.point.clone().sub(worldPos).applyQuaternion(invQuat);
                const localNorm = _worldNormal.clone().applyQuaternion(invQuat).normalize();

                setSpawned((prev) =>
                    prev.map((item) => {
                        if (item.key !== spawnKey || !item.asset.bundle) return item;
                        const nextBundle = attachWheelToBundle(
                            item.asset.bundle,
                            [localHit.x, localHit.y, localHit.z],
                            [localNorm.x, localNorm.y, localNorm.z],
                        );
                        return {
                            ...item,
                            position: [worldPos.x, worldPos.y, worldPos.z],
                            quaternion: [worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w],
                            asset: {
                                ...item.asset,
                                kind: "vehicle",
                                fixed: false,
                                bundle: nextBundle,
                            },
                        };
                    }),
                );
                return;
            }

            if (st.mode === "decal") {
                if (hit.face) {
                    _normalMatrix.getNormalMatrix(hitMesh.matrixWorld);
                    _worldNormal.copy(hit.face.normal).applyMatrix3(_normalMatrix).normalize();
                } else {
                    _worldNormal.copy(_aimDir).negate();
                }
                decalPool.stamp(hitMesh, hit.point, _worldNormal, {
                    rollRad: ((serialRef.current += 1) * 1.618) % (Math.PI * 2),
                });
                return;
            }

            if (st.mode === "shatter") {
                // Never shatter terrain heightfields or ocean water planes
                if (play.cameraColliderMeshes.includes(hitMesh)) return;
                const mat =
                    (Array.isArray(hitMesh.material) ? hitMesh.material[0] : hitMesh.material) ?? _shatterFallbackMat;
                hitMesh.getWorldPosition(_shatterWorldPos);
                hitMesh.getWorldQuaternion(_shatterWorldQuat);

                if (isGlassHitMesh(hitMesh, mat)) {
                    const paneIdx = resolveGlassPaneIndex(hitMesh.name);
                    const prevDmg = _glassDamageByMesh.get(hitMesh) ?? createPristineVehicleDamage();
                    const nextDmg = ratchetGlassHit(prevDmg, paneIdx, 80);
                    _glassDamageByMesh.set(hitMesh, nextDmg);
                    const glassState = getGlassPaneState(nextDmg, paneIdx);

                    _shatterLocalHit.copy(hit.point);
                    hitMesh.worldToLocal(_shatterLocalHit);

                    if (glassState > 0 && glassState < 3) {
                        // Stage 1: laminated glass cobweb SDF crack in tangent-meter uv2
                        ensureMeterTangentUv2(hitMesh.geometry);
                        let uniforms = _glassUniformsByMesh.get(hitMesh);
                        if (!uniforms) {
                            uniforms = createLaminatedGlassUniforms();
                            _glassUniformsByMesh.set(hitMesh, uniforms);
                            if (
                                mat instanceof THREE.MeshStandardMaterial ||
                                mat instanceof THREE.MeshPhysicalMaterial
                            ) {
                                applyLaminatedGlassShader(mat, uniforms);
                            }
                        }
                        stampLaminatedGlassCrack(uniforms, _shatterLocalHit.x, _shatterLocalHit.y, 0.28, 1.0);
                        return;
                    }

                    if (glassState === 3) {
                        // Stage 2: Voronoi pane fracture into 0.008 m extruded shards
                        if (!hitMesh.geometry.boundingBox) hitMesh.geometry.computeBoundingBox();
                        if (hitMesh.geometry.boundingBox) {
                            _shatterBox.copy(hitMesh.geometry.boundingBox).getSize(_shatterSize);
                        } else {
                            _shatterSize.set(1.2, 0.65, 0.01);
                        }
                        const voronoi = fractureGlassPaneVoronoi({
                            widthM: Math.max(0.25, _shatterSize.x),
                            heightM: Math.max(0.25, _shatterSize.y),
                            impactPoint: [_shatterLocalHit.x, _shatterLocalHit.y],
                            seedCount: 16,
                            rngSeed: ++serialRef.current,
                        });
                        if (voronoi.shards.length === 0) return;
                        hitMesh.visible = false;
                        const newShards: ActiveShardItem[] = new Array(voronoi.shards.length);
                        for (let i = 0; i < voronoi.shards.length; i++) {
                            const sh = voronoi.shards[i]!;
                            _shatterOffset
                                .set(sh.localOffset[0], sh.localOffset[1], sh.localOffset[2])
                                .applyQuaternion(_shatterWorldQuat);
                            const n = ++serialRef.current;
                            newShards[i] = {
                                key: `shard-${n}`,
                                shard: sh,
                                material: mat,
                                position: [
                                    _shatterWorldPos.x + _shatterOffset.x,
                                    _shatterWorldPos.y + _shatterOffset.y,
                                    _shatterWorldPos.z + _shatterOffset.z,
                                ],
                                quaternion: [
                                    _shatterWorldQuat.x,
                                    _shatterWorldQuat.y,
                                    _shatterWorldQuat.z,
                                    _shatterWorldQuat.w,
                                ],
                                linearVelocity: [
                                    _shatterOffset.x * 4.5 + _aimDir.x * 3.0,
                                    Math.max(1.5, _shatterOffset.y * 4.5 + 2.2),
                                    _shatterOffset.z * 4.5 + _aimDir.z * 3.0,
                                ],
                            };
                        }
                        setShards((prev) => appendCappedShards(prev, newShards));
                        return;
                    }
                }

                const octants = shatterGeometryIntoOctants(hitMesh.geometry, { decimateCellM: 0.08 });
                if (octants.length === 0) return;
                hitMesh.visible = false;
                const newShards: ActiveShardItem[] = new Array(octants.length);
                for (let i = 0; i < octants.length; i++) {
                    const sh = octants[i]!;
                    _shatterOffset
                        .set(sh.localOffset[0], sh.localOffset[1], sh.localOffset[2])
                        .applyQuaternion(_shatterWorldQuat);
                    const n = ++serialRef.current;
                    newShards[i] = {
                        key: `shard-${n}`,
                        shard: sh,
                        material: mat,
                        position: [
                            _shatterWorldPos.x + _shatterOffset.x,
                            _shatterWorldPos.y + _shatterOffset.y,
                            _shatterWorldPos.z + _shatterOffset.z,
                        ],
                        quaternion: [
                            _shatterWorldQuat.x,
                            _shatterWorldQuat.y,
                            _shatterWorldQuat.z,
                            _shatterWorldQuat.w,
                        ],
                        linearVelocity: [
                            _shatterOffset.x * 4.5 + _aimDir.x * 3.0,
                            Math.max(1.5, _shatterOffset.y * 4.5 + 2.2),
                            _shatterOffset.z * 4.5 + _aimDir.z * 3.0,
                        ],
                    };
                }
                setShards((prev) => appendCappedShards(prev, newShards));
                return;
            }

            if (st.mode === "inspect") {
                if (typeof document !== "undefined") document.exitPointerLock?.();
                setStudioOpen(true);
            }
        };

        const onKey = (event: KeyboardEvent): void => {
            if (!readEnabled(enabledRef.current) && !stateRef.current.studioOpen) return;
            if (event.code === "Tab") {
                if (typingTarget() && !stateRef.current.studioOpen) return;
                event.preventDefault();
                setStudioOpen((prev) => {
                    const next = !prev;
                    if (next && typeof document !== "undefined") {
                        document.exitPointerLock?.();
                    }
                    return next;
                });
                return;
            }
            if (stateRef.current.studioOpen || typingTarget()) return;
            if (session.mode === "foot" && !event.repeat && world.has(HandheldSlotTrait)) {
                if (event.code === "Digit1") {
                    world.set(HandheldSlotTrait, { active: "toolgun" });
                    return;
                }
                if (event.code === "Digit2") {
                    world.set(HandheldSlotTrait, { active: "firearm" });
                    return;
                }
                if (event.code === "Digit0") {
                    world.set(HandheldSlotTrait, { active: "none" });
                    return;
                }
            }
            if (!slotActiveRef.current) return;
            if (event.code === "KeyT" && !event.repeat) {
                fireToolgun();
            } else if (event.code === "KeyR" && !event.repeat && session.mode === "foot") {
                setYawStep((s) => (s + 1) % 12);
            }
        };
        const onPointer = (event: PointerEvent): void => {
            if (!slotActiveRef.current || !readEnabled(enabledRef.current) || stateRef.current.studioOpen) return;
            if (event.button === 2) {
                fireToolgun();
            } else if (
                event.button === 0 &&
                session.mode === "foot" &&
                typeof document !== "undefined" &&
                document.pointerLockElement === gl.domElement
            ) {
                fireToolgun();
            }
        };
        const onContext = (event: MouseEvent): void => {
            if (!readEnabled(enabledRef.current) && !stateRef.current.studioOpen) return;
            event.preventDefault();
        };
        window.addEventListener("keydown", onKey);
        gl.domElement.addEventListener("pointerdown", onPointer);
        gl.domElement.addEventListener("contextmenu", onContext);
        return () => {
            window.removeEventListener("keydown", onKey);
            gl.domElement.removeEventListener("pointerdown", onPointer);
            gl.domElement.removeEventListener("contextmenu", onContext);
        };
    }, [actorRef, gl, camera, scene, rapier, rapierWorld, decalPool, play.cameraColliderMeshes, session.mode, suikaStore]);

    const closeStudio = useCallback(() => setStudioOpen(false), []);

    useEffect(() => {
        if (!studioOpen) {
            play.setToolgunStudioProps(null);
            return;
        }
        play.setToolgunStudioProps({
            open: true,
            onClose: closeStudio,
            world,
            mode,
            onModeChange: setMode,
            armedAsset,
            onArmAsset: setArmedAsset,
            onMountActorBundle: play.setActorOverrideBundle,
            onEquipHeldBundle: setHeldOverrideBundle,
            c12Piece,
            onC12PieceChange: setC12Piece,
            yawStep,
            onYawStepChange: setYawStep,
            suikaTier,
            onSuikaTierChange: setSuikaTier,
            onClearWorldSpawns: clearWorldSpawns,
        });
    }, [
        studioOpen,
        closeStudio,
        world,
        mode,
        armedAsset,
        play.setActorOverrideBundle,
        play.setToolgunStudioProps,
        c12Piece,
        yawStep,
        suikaTier,
        clearWorldSpawns,
    ]);

    useEffect(() => () => play.setToolgunStudioProps(null), [play.setToolgunStudioProps]);

    const effectiveHeldBundle = heldOverrideBundle ?? initialHeldBundle ?? (src ? null : getDefaultToolgunBundle());
    const isVehGhost = mode === "spawn" && armedAsset?.kind === "vehicle";

    const effectiveHeldEnabled = slotActive && readEnabled(enabled);

    return (
        <>
            {ghostPreview ? (
                <mesh
                    ref={ghostRef}
                    name="Kolmo_GhostSnapPreview"
                    visible={effectiveHeldEnabled && session.mode === "foot" && (mode === "spawn" || mode === "c12")}
                    raycast={NOOP_RAYCAST}
                >
                    <planeGeometry
                        args={
                            isVehGhost
                                ? [1.85, 4.2]
                                : mode === "c12"
                                  ? [C12_MODULE_METRES, C12_MODULE_METRES]
                                  : [1.4, 1.4]
                        }
                    />
                    <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
            ) : null}

            {effectiveHeldBundle ? (
                <ClonedHeldToolgun raw={effectiveHeldBundle} actorRef={actorRef} enabled={effectiveHeldEnabled} />
            ) : src ? (
                <KolmoAssetBoundary>
                    <SrcHeldToolgun src={src} actorRef={actorRef} enabled={effectiveHeldEnabled} />
                </KolmoAssetBoundary>
            ) : null}

            {spawned.map((item) => (
                <group key={item.key} name={`KolmoSpawn_${item.key}`}>
                    {item.asset.kind === "vehicle" ? (
                        <Vehicle
                            id={item.key}
                            label={item.asset.name}
                            src={item.asset.src}
                            bundle={item.asset.bundle}
                            buoyant={item.asset.buoyant}
                            position={item.position}
                            quaternion={item.quaternion}
                        />
                    ) : (
                        <Prop
                            id={item.key}
                            src={item.asset.src}
                            bundle={item.asset.bundle}
                            fixed={item.asset.fixed}
                            buoyant={item.asset.buoyant}
                            position={item.position}
                            quaternion={item.quaternion}
                        />
                    )}
                </group>
            ))}

            {placedC12.map((item) => (
                <C12SinglePiece key={item.key} kind={item.kind} position={item.position} yawStep={item.yawStep} />
            ))}

            {suikaItems.map((item) => (
                <SuikaBody
                    key={item.id}
                    id={item.id}
                    tier={item.tier}
                    arbiter={suikaArbiter}
                    position={item.position}
                    linearVelocity={item.linearVelocity}
                />
            ))}

            {shards.map((item) => (
                <RigidBody
                    key={item.key}
                    type="dynamic"
                    colliders={false}
                    position={item.position}
                    quaternion={item.quaternion}
                    linearVelocity={item.linearVelocity}
                    mass={Math.max(0.4, item.shard.volumeApproxM3 * 350)}
                    userData={ECCTRL_EXCLUDE_RAY_USERDATA}
                >
                    <ConvexHullCollider args={[item.shard.hullVertices]} friction={0.68} restitution={0.18} />
                    <mesh
                        geometry={item.shard.geometry}
                        material={item.material}
                        userData={ECCTRL_EXCLUDE_RAY_USERDATA}
                        castShadow
                        receiveShadow
                    />
                </RigidBody>
            ))}
        </>
    );
}
