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
    disposeKhrBundle,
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
import {
    AssemblyTrait,
    VehicleTrait,
    assemblySimQuery,
    usePilotSession,
    useWorld,
    vehicleSimQuery,
} from "./ecs/index.ts";
import { ACTOR_GROUND_CLEARANCE } from "./Actor.tsx";
import { strikeBreakableJunk } from "./BreakableJunk.tsx";
import { Vehicle } from "./Vehicle.tsx";
import { Prop } from "./Prop.tsx";
import { C12SinglePiece } from "./Settlement.tsx";
import { DecalRingMesh, KolmoDecalPool, isDecalSurfaceEligible } from "./decals.ts";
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
import { DEFAULT_SUIKA_TIERS, SuikaBody, SuikaMergeArbiter, type SuikaMergeEvent } from "./Suika.tsx";
import { compileKolmogorovCarBundle } from "./cars/compiler.ts";
import {
    C12_MODULE_METRES,
    addPieceToPlacementIndex,
    createPlacementIndex,
    poseToFloat,
    snapToolgunC12Placement,
    type KolmoC12PieceKind,
    type PlacementIndex,
} from "./world.ts";
import {
    HandheldSlotTrait,
    KolmoAssetBoundary,
    ToolgunTrait,
    typingTarget,
    useClonedKhrBundle,
    usePlay,
    usePlayRuntimeSelector,
    useStrictModeDispose,
} from "./playContext.ts";
import { DiegeticScreen } from "./DiegeticScreen.tsx";
import { buildWheelPuckGroup, disposeObjectTree, makeChamferBox } from "./cad/index.ts";
import { attachScreenSocketNode } from "./screens/meta.ts";

export type ToolgunMode = "spawn" | "wheel" | "c12" | "suika" | "terrain" | "shatter" | "decal" | "inspect";

export interface AttachWheelToBundleOptions {
    readonly radius?: number;
    readonly width?: number;
    readonly travel?: number;
    readonly drive?: boolean;
    readonly brake?: boolean;
    readonly steer?: boolean;
    readonly steerInvert?: boolean;
    readonly maxSteeringAngle?: number;
    /** Mirror across `X = 0` when `|hitLocalPoint[0]| > 0.12 m` so one zap welds a symmetric left/right axle pair (`default: true`). */
    readonly mirrorX?: boolean;
}

export interface UpdateWheelOnBundlePatch {
    readonly drive?: boolean;
    readonly steer?: boolean;
    readonly steerInvert?: boolean;
    readonly brake?: boolean;
    readonly radius?: number;
    readonly width?: number;
    readonly travel?: number;
    readonly maxSteeringAngle?: number;
}

export interface UpdateWheelOnBundleOptions {
    /** Apply the same edit to the mirrored `±X` axle mate if present (`default: true`). */
    readonly mirrorX?: boolean;
}

export const WHEEL_MIRROR_CENTERLINE_M = 0.12;

export function findMirroredWheelMate(
    wheels: readonly EcctrlWheelTag[],
    targetName: string,
    tolM = 0.08,
): EcctrlWheelTag | null {
    const target = wheels.find((w) => w.nodeName === targetName);
    if (!target || Math.abs(target.position[0]) <= WHEEL_MIRROR_CENTERLINE_M * 0.5) return null;
    const wantX = -target.position[0];
    let best: EcctrlWheelTag | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < wheels.length; i++) {
        const cand = wheels[i]!;
        if (cand.nodeName === targetName) continue;
        const dx = Math.abs(cand.position[0] - wantX);
        const dy = Math.abs(cand.position[1] - target.position[1]);
        const dz = Math.abs(cand.position[2] - target.position[2]);
        if (dx <= tolM && dy <= tolM && dz <= tolM) {
            const d = dx + dy + dz;
            if (d < bestDist) {
                bestDist = d;
                best = cand;
            }
        }
    }
    return best;
}

function rebalanceSolvedBundleWheels(bundle: KhrAssetBundle, rawWheels: readonly EcctrlWheelTag[]): void {
    bundle.wheels.length = 0;
    if (rawWheels.length === 0) return;
    const massKg = bundle.totalDynamicMass > 1 ? bundle.totalDynamicMass : 400;
    const stripped = rawWheels.map((w) => ({ ...w, springK: undefined, dampingC: undefined }));
    const solved = solveWheelLoads(stripped, massKg, bundle.centerOfMass);
    for (const sw of solved) {
        bundle.wheels.push({
            ...sw.tag,
            springK: Math.round(sw.springK * 100) / 100,
            dampingC: Math.round(sw.dampingC * 100) / 100,
            maxBrakeTorque: Math.round(sw.cornerMassKg * 9.81 * sw.tag.radius),
        });
    }
}

function ensureDriverBoardingSockets(bundle: KhrAssetBundle, refRadius: number): void {
    const hasSeat =
        Boolean(bundle.socketPoses?.Socket_DriverSeat) ||
        Boolean(bundle.sockets.Socket_DriverSeat) ||
        Boolean(bundle.sockets.driverSeat) ||
        Boolean(bundle.sockets.Hips_Driver) ||
        Boolean(bundle.sockets.IK_Hips_Driver);
    const hasExit =
        Boolean(bundle.socketPoses?.Socket_DriverExit) ||
        Boolean(bundle.sockets.Socket_DriverExit) ||
        Boolean(bundle.sockets.driverExit);

    const seatPos: [number, number, number] = [
        Math.round(bundle.centerOfMass[0] * 1000) / 1000,
        Math.round((bundle.centerOfMass[1] + refRadius + 0.35) * 1000) / 1000,
        Math.round(bundle.centerOfMass[2] * 1000) / 1000,
    ];
    if (!hasSeat) {
        bundle.sockets.Socket_DriverSeat = seatPos;
        bundle.socketPoses.Socket_DriverSeat = {
            name: "Socket_DriverSeat",
            position: seatPos,
            quaternion: [0, 0, 0, 1],
            parentPartName: null,
        };
    }
    if (!bundle.sockets.seat_driver && !bundle.sockets.seat) {
        bundle.sockets.seat_driver = seatPos;
    }
    if (!hasExit) {
        bundle.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(bundle.scene);
        const halfX = box.isEmpty() ? 0.8 : Math.max(0.55, (box.max.x - box.min.x) * 0.5);
        const exitPos: [number, number, number] = [
            Math.round((bundle.centerOfMass[0] + halfX + 0.65) * 1000) / 1000,
            seatPos[1],
            seatPos[2],
        ];
        bundle.sockets.Socket_DriverExit = exitPos;
        bundle.socketPoses.Socket_DriverExit = {
            name: "Socket_DriverExit",
            position: exitPos,
            quaternion: [0, 0, 0, 1],
            parentPartName: null,
        };
    }
}

/**
 * Clones any `KhrAssetBundle` (wooden log, bathtub, crate, or vehicle), welds a real CAD wheel puck
 * (and its symmetric `±X` axle mate by default when `|hitLocalPoint[0]| > 0.12 m`) + `EcctrlWheelTag` metadata
 * in bundle-root coordinates, ensures boarding sockets (`Socket_DriverSeat` / `Socket_DriverExit`), and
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
    const mirrorX = options.mirrorX ?? Math.abs(hitLocalPoint[0]) > WHEEL_MIRROR_CENTERLINE_M;

    const nx = hitLocalNormal[0];
    const nz = hitLocalNormal[2];
    const horizLen = Math.hypot(nx, nz);
    const primarySide: 1 | -1 = Math.abs(nx) >= 0.15 ? (nx >= 0 ? 1 : -1) : hitLocalPoint[0] >= 0 ? 1 : -1;
    const outX = horizLen > 0.15 ? nx / horizLen : primarySide;
    const outZ = horizLen > 0.15 ? nz / horizLen : 0;

    const primaryHubPos: [number, number, number] = [
        Math.round((hitLocalPoint[0] + outX * (width * 0.5)) * 1000) / 1000,
        Math.round(hitLocalPoint[1] * 1000) / 1000,
        Math.round((hitLocalPoint[2] + outZ * (width * 0.5)) * 1000) / 1000,
    ];

    const steer = options.steer ?? primaryHubPos[2] > next.centerOfMass[2] + 0.15;
    const steerInvert = steer ? Boolean(options.steerInvert) : false;
    const drive = options.drive ?? true;
    const brake = options.brake ?? true;
    const maxSteeringAngle = steer ? (options.maxSteeringAngle ?? 0.52) : undefined;

    const hubSpecs: Array<{ pos: [number, number, number]; side: 1 | -1; suffix: string }> =
        mirrorX && Math.abs(primaryHubPos[0]) > WHEEL_MIRROR_CENTERLINE_M * 0.5
            ? [
                  { pos: primaryHubPos, side: primaryHubPos[0] >= 0 ? 1 : -1, suffix: primaryHubPos[0] >= 0 ? "l" : "r" },
                  {
                      pos: [-primaryHubPos[0], primaryHubPos[1], primaryHubPos[2]],
                      side: primaryHubPos[0] >= 0 ? -1 : 1,
                      suffix: primaryHubPos[0] >= 0 ? "r" : "l",
                  },
              ]
            : [{ pos: primaryHubPos, side: primarySide, suffix: "" }];

    const addedTags: EcctrlWheelTag[] = [];
    const baseIdx = next.wheels.length;
    for (let i = 0; i < hubSpecs.length; i++) {
        const spec = hubSpecs[i]!;
        let nodeName = spec.suffix ? `wheel_zap_${baseIdx}_${spec.suffix}` : `wheel_zap_${baseIdx + i}`;
        while (next.scene.getObjectByName(nodeName)) {
            nodeName = `${nodeName}_x`;
        }
        const wheelGroup = buildWheelPuckGroup(
            { radius, width, sides: 12, rimRatio: 0.56, cullInnerBackface: false, preset: "beadlock" },
            spec.side,
            nodeName,
            true,
        );
        wheelGroup.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
        next.scene.add(wheelGroup);
        addedTags.push({
            nodeName,
            object: wheelGroup,
            position: spec.pos,
            quaternion: [0, 0, 0, 1],
            radius,
            width,
            steer,
            ...(steerInvert ? { steerInvert: true } : {}),
            drive,
            brake,
            travel,
            ...(maxSteeringAngle !== undefined ? { maxSteeringAngle } : {}),
        });
    }
    next.scene.updateMatrixWorld(true);

    rebalanceSolvedBundleWheels(next, [...next.wheels, ...addedTags]);
    ensureDriverBoardingSockets(next, radius);
    return next;
}

/**
 * Updates `drive`, `steer`, `steerInvert`, `brake`, `radius`, `width`, or `travel` on an existing wheel
 * (and its mirrored `±X` axle mate when `options.mirrorX !== false`), rebuilding resized CAD wheel pucks
 * and rebalancing `M / N` Hooke slinkies.
 */
export function updateWheelOnBundle(
    sourceBundle: KhrAssetBundle,
    wheelNodeName: string,
    patch: UpdateWheelOnBundlePatch,
    options: UpdateWheelOnBundleOptions = {},
): KhrAssetBundle {
    const next = cloneKhrBundle(sourceBundle);
    const mirror = options.mirrorX ?? true;
    const mate = mirror ? findMirroredWheelMate(next.wheels, wheelNodeName) : null;
    const targetNames = new Set<string>([wheelNodeName]);
    if (mate) targetNames.add(mate.nodeName);

    const updatedRaw: EcctrlWheelTag[] = next.wheels.map((w) => {
        if (!targetNames.has(w.nodeName)) return w;
        const radius = Math.max(0.12, Math.min(1.4, patch.radius ?? w.radius));
        const width = Math.max(0.08, Math.min(0.85, patch.width ?? w.width));
        const travel = Math.max(0.12, Math.min(1.1, patch.travel ?? w.travel));
        const steer = patch.steer ?? w.steer;
        const steerInvert = steer ? Boolean(patch.steerInvert ?? w.steerInvert) : false;
        const drive = patch.drive ?? w.drive;
        const brake = patch.brake ?? w.brake;
        const maxSteeringAngle = steer ? (patch.maxSteeringAngle ?? w.maxSteeringAngle ?? 0.52) : undefined;

        let obj = w.object;
        if (Math.abs(radius - w.radius) > 1e-4 || Math.abs(width - w.width) > 1e-4) {
            const sideSign: 1 | -1 = w.position[0] >= 0 ? 1 : -1;
            const rebuilt = buildWheelPuckGroup(
                { radius, width, sides: 12, rimRatio: 0.56, cullInnerBackface: false, preset: "beadlock" },
                sideSign,
                w.nodeName,
                true,
            );
            rebuilt.position.copy(w.object.position);
            rebuilt.quaternion.copy(w.object.quaternion);
            const parent = w.object.parent ?? next.scene;
            parent.remove(w.object);
            disposeObjectTree(w.object);
            parent.add(rebuilt);
            obj = rebuilt;
        }

        const { steerInvert: _prevInv, maxSteeringAngle: _prevMaxSteer, ...rest } = w;
        return {
            ...rest,
            object: obj,
            radius,
            width,
            travel,
            steer,
            ...(steerInvert ? { steerInvert: true } : {}),
            drive,
            brake,
            ...(maxSteeringAngle !== undefined ? { maxSteeringAngle } : {}),
        };
    });

    next.scene.updateMatrixWorld(true);
    rebalanceSolvedBundleWheels(next, updatedRaw);
    return next;
}

/**
 * Pops `wheelNodeName` (and its mirrored `±X` axle mate when `options.mirrorX !== false`) off `sourceBundle`,
 * removing its visual node and rebalancing `M / N` Hooke slinkies across the remaining tires.
 */
export function popWheelFromBundle(
    sourceBundle: KhrAssetBundle,
    wheelNodeName: string,
    options: UpdateWheelOnBundleOptions = {},
): KhrAssetBundle {
    const next = cloneKhrBundle(sourceBundle);
    const mirror = options.mirrorX ?? true;
    const mate = mirror ? findMirroredWheelMate(next.wheels, wheelNodeName) : null;
    const removeNames = new Set<string>([wheelNodeName]);
    if (mate) removeNames.add(mate.nodeName);

    const remaining: EcctrlWheelTag[] = [];
    for (let i = 0; i < next.wheels.length; i++) {
        const w = next.wheels[i]!;
        if (removeNames.has(w.nodeName)) {
            if (w.object.parent) w.object.parent.remove(w.object);
            disposeObjectTree(w.object);
            const byName = next.scene.getObjectByName(w.nodeName);
            if (byName?.parent) {
                byName.parent.remove(byName);
                if (byName !== w.object) disposeObjectTree(byName);
            }
        } else {
            remaining.push(w);
        }
    }
    next.scene.updateMatrixWorld(true);
    rebalanceSolvedBundleWheels(next, remaining);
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
    readonly hullArgs: [Float32Array];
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

const GHOST_UNIT_PLANE_ARGS: [number, number] = [1, 1];
const _tapNdcVec = new THREE.Vector2();

function readEnabled(enabled: boolean | { readonly value: boolean } | undefined): boolean {
    if (enabled === undefined) return true;
    return typeof enabled === "boolean" ? enabled : Boolean(enabled.value);
}

function scheduleShardGeometriesDispose(items: readonly ActiveShardItem[]): void {
    if (items.length === 0) return;
    queueMicrotask(() => {
        for (let i = 0; i < items.length; i++) {
            items[i]!.shard.geometry.dispose();
        }
    });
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
    useStrictModeDispose(muzzleLight, (l) => l.dispose());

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

    // Machined lower chassis + trigger guard frame (`rotateY(-PI/2)` has det = +1 and maps shape +X -> +Z, outward winding preserved)
    const lowerShape = new THREE.Shape();
    lowerShape.moveTo(-0.042, 0.008);
    lowerShape.lineTo(0.095, 0.008);
    lowerShape.lineTo(0.112, 0.028);
    lowerShape.lineTo(-0.048, 0.028);
    lowerShape.closePath();
    const lowerGeo = new THREE.ExtrudeGeometry(lowerShape, { depth: 0.028, bevelEnabled: false });
    lowerGeo.rotateY(-Math.PI * 0.5);
    lowerGeo.translate(0.014, 0, 0);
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
        hasExplicitCom: false,
        hasExplicitInertia: false,
        hasExplicitInertiaOrientation: false,
        mass: 0.85,
        centerOfMass: [0, 0, 0],
        inertiaDiagonal: [0, 0, 0],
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
        hasExplicitCom: false,
        hasExplicitInertia: false,
        hasExplicitInertiaOrientation: false,
        mass: 0.22,
        centerOfMass: [0, 0, 0],
        inertiaDiagonal: [0, 0, 0],
        inertiaOrientation: idQuat,
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [0, 0, 0],
        localQuaternion: idQuat,
        colliders: [
            {
                shape: { type: "box", size: [0.034, 0.037, 0.145] },
                localPosition: [0, 0.046, 0.0175],
                localQuaternion: idQuat,
                friction: 0.5,
                restitution: 0.08,
            },
        ],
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
    readonly worldEdits?: import("./worldEdits.ts").WorldEdits;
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

export interface SelectedLiveTire {
    readonly targetSource: "spawn" | "override";
    readonly entityId: string;
    readonly wheelNodeName: string;
}

const _tireCardPos = new THREE.Vector3();
const _tireCardQuat = new THREE.Quaternion();
const _tireLocalOffset = new THREE.Vector3();
const _tireCamPos = new THREE.Vector3();
const _tireLookMat = new THREE.Matrix4();
const _UP_Y = new THREE.Vector3(0, 1, 0);

function TirePillButton({
    label,
    active,
    accentColor = "#38bdf8",
    danger = false,
    onSelect,
}: {
    readonly label: string;
    readonly active?: boolean;
    readonly accentColor?: string;
    readonly danger?: boolean;
    readonly onSelect: () => void;
}): React.JSX.Element {
    const bg = danger ? "#450a0a" : active ? "#0c4a6e" : "#0f172a";
    const border = danger ? "#ef4444" : active ? accentColor : "#334155";
    const textCol = danger ? "#fca5a5" : active ? "#f0f9ff" : "#94a3b8";
    return (
        <Container
            paddingX={8}
            paddingY={5}
            borderRadius={5}
            borderWidth={1.5}
            borderColor={border}
            backgroundColor={bg}
            cursor="pointer"
            pointerEvents="auto"
            hover={{ backgroundColor: danger ? "#7f1d1d" : active ? "#075985" : "#1e293b" }}
            onClick={(e) => {
                e.stopPropagation?.();
                onSelect();
            }}
            onPointerDown={(e) => {
                e.stopPropagation?.();
            }}
        >
            <Text fontSize={10} fontWeight="bold" color={textCol}>
                {label}
            </Text>
        </Container>
    );
}

function FloatingTirePopover3D({
    world,
    selection,
    bundle,
    mirrorX,
    onToggleMirrorX,
    onPatchWheel,
    onPopWheel,
    onClose,
}: {
    readonly world: World;
    readonly selection: SelectedLiveTire;
    readonly bundle: KhrAssetBundle;
    readonly mirrorX: boolean;
    readonly onToggleMirrorX: () => void;
    readonly onPatchWheel: (patch: UpdateWheelOnBundlePatch) => void;
    readonly onPopWheel: () => void;
    readonly onClose: () => void;
}): React.JSX.Element | null {
    const anchorRef = useRef<THREE.Group | null>(null);
    const wheel = useMemo(
        () => bundle.wheels.find((w) => w.nodeName === selection.wheelNodeName) ?? null,
        [bundle, selection.wheelNodeName],
    );
    const mate = useMemo(
        () => (wheel ? findMirroredWheelMate(bundle.wheels, wheel.nodeName) : null),
        [bundle, wheel],
    );

    const play = usePlay();
    const { world: rapierWorld } = useRapier();
    const { camera } = useThree();
    const wheelRef = useRef(wheel);
    wheelRef.current = wheel;

    const syncBillboard = useCallback(() => {
        const g = anchorRef.current;
        const w = wheelRef.current;
        if (!g || !w) return;
        let foundPose = false;
        const vehs = world.query(vehicleSimQuery);
        for (let i = 0; i < vehs.length; i++) {
            const vd = vehs[i]!.get(VehicleTrait);
            const body = vd?.id === selection.entityId ? vd.handle?.body : null;
            if (body && isLiveRapierBody(rapierWorld, body)) {
                const t = body.translation();
                const r = body.rotation();
                _tireCardPos.set(t.x, t.y, t.z);
                _tireCardQuat.set(r.x, r.y, r.z, r.w);
                foundPose = true;
                break;
            }
        }
        if (!foundPose) return;

        const outSign = w.position[0] >= 0 ? 1 : -1;
        _tireLocalOffset
            .set(
                w.position[0] + outSign * (w.width * 0.5 + 0.14),
                w.position[1] + w.radius + 0.34,
                w.position[2],
            )
            .applyQuaternion(_tireCardQuat);
        g.position.copy(_tireCardPos).add(_tireLocalOffset);

        camera.getWorldPosition(_tireCamPos);
        _tireLookMat.lookAt(_tireCamPos, g.position, _UP_Y);
        g.quaternion.setFromRotationMatrix(_tireLookMat);
        g.scale.set(1, 1, 1);
    }, [camera, rapierWorld, selection.entityId, world]);

    useEffect(() => {
        const callbacks = play.afterCameraRef?.current;
        if (!callbacks) return;
        callbacks.add(syncBillboard);
        return () => {
            callbacks.delete(syncBillboard);
        };
    }, [play.afterCameraRef, syncBillboard]);

    useFrame(() => {
        if (!play.afterCameraRef?.current) {
            syncBillboard();
        }
    });

    if (!wheel) return null;

    const rCm = Math.round(wheel.radius * 100);
    const title = mate && mirrorX ? `${wheel.nodeName} ⇄ ${mate.nodeName}` : wheel.nodeName;

    return (
        <group ref={anchorRef} name="Kolmo_FloatingTirePopover" userData={ECCTRL_EXCLUDE_RAY_USERDATA}>
            <Container
                pixelSize={0.0022}
                anchorX="center"
                anchorY="bottom"
                flexDirection="column"
                gap={6}
                padding={10}
                borderRadius={8}
                borderWidth={2}
                borderColor="#38bdf8"
                backgroundColor="#090f1c"
                opacity={0.95}
                pointerEvents="auto"
                onClick={(e) => e.stopPropagation?.()}
                onPointerDown={(e) => e.stopPropagation?.()}
            >
                <Container flexDirection="row" justifyContent="space-between" alignItems="center" gap={12}>
                    <Text fontSize={11} fontWeight="bold" color="#38bdf8">
                        {`${title} (${rCm} cm)`}
                    </Text>
                    <TirePillButton label="×" onSelect={onClose} />
                </Container>

                <Container flexDirection="row" gap={5} alignItems="center">
                    <TirePillButton
                        label="Drive"
                        active={wheel.drive}
                        onSelect={() => onPatchWheel({ drive: !wheel.drive })}
                    />
                    <TirePillButton
                        label="Steer"
                        active={wheel.steer}
                        onSelect={() =>
                            onPatchWheel({
                                steer: !wheel.steer,
                                ...(!wheel.steer ? {} : { steerInvert: false }),
                            })
                        }
                    />
                    <TirePillButton
                        label="Rev steer"
                        active={Boolean(wheel.steer && wheel.steerInvert)}
                        accentColor="#f472b6"
                        onSelect={() =>
                            onPatchWheel({
                                steer: true,
                                steerInvert: !(wheel.steer && wheel.steerInvert),
                            })
                        }
                    />
                    <TirePillButton
                        label="Brake"
                        active={wheel.brake}
                        onSelect={() => onPatchWheel({ brake: !wheel.brake })}
                    />
                </Container>

                <Container flexDirection="row" justifyContent="space-between" alignItems="center" gap={5}>
                    <Container flexDirection="row" gap={5} alignItems="center">
                        <TirePillButton
                            label={mirrorX ? "Mirror ±X" : "Single"}
                            active={mirrorX}
                            accentColor="#a78bfa"
                            onSelect={onToggleMirrorX}
                        />
                        <TirePillButton
                            label="−"
                            onSelect={() =>
                                onPatchWheel({
                                    radius: Math.round(Math.max(0.14, wheel.radius - 0.05) * 100) / 100,
                                    width: Math.round(Math.max(0.1, wheel.width - 0.03) * 100) / 100,
                                    travel: Math.round(Math.max(0.14, wheel.travel - 0.03) * 100) / 100,
                                })
                            }
                        />
                        <TirePillButton
                            label="+"
                            onSelect={() =>
                                onPatchWheel({
                                    radius: Math.round(Math.min(1.2, wheel.radius + 0.05) * 100) / 100,
                                    width: Math.round(Math.min(0.75, wheel.width + 0.03) * 100) / 100,
                                    travel: Math.round(Math.min(0.95, wheel.travel + 0.03) * 100) / 100,
                                })
                            }
                        />
                    </Container>
                    <TirePillButton label="Pop" danger onSelect={onPopWheel} />
                </Container>
            </Container>
        </group>
    );
}

export function Toolgun({
    worldEdits,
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
    const [studioTab, setStudioTab] = useState<"catalog" | "import" | "tools" | "person" | undefined>(undefined);
    const [mode, setMode] = useState<ToolgunMode>(defaultMode);
    const [armedAsset, setArmedAsset] = useState<KolmoArmedAsset | null>(
        () => defaultArmedAsset ?? getDefaultArmedVehicleAsset(),
    );
    const [heldOverrideBundle, setHeldOverrideBundle] = useState<KhrAssetBundle | null>(null);
    useStrictModeDispose(heldOverrideBundle, (b) => disposeKhrBundle(b, { disposeTemplate: true }));
    const [c12Piece, setC12Piece] = useState<KolmoC12PieceKind>("Wall");
    const [yawStep, setYawStep] = useState(0);
    const [suikaTier, setSuikaTier] = useState(0);

    const [spawned, setSpawned] = useState<readonly SpawnedAsset[]>([]);
    const [placedC12, setPlacedC12] = useState<readonly PlacedC12Item[]>([]);
    const [shards, setShards] = useState<readonly ActiveShardItem[]>([]);
    const [selectedTire, setSelectedTire] = useState<SelectedLiveTire | null>(null);
    const [wheelMirrorX, setWheelMirrorX] = useState(true);
    const wheelMirrorXRef = useRef(wheelMirrorX);
    wheelMirrorXRef.current = wheelMirrorX;
    const spawnedRef = useRef(spawned);
    spawnedRef.current = spawned;

    const liveShardsRef = useRef<readonly ActiveShardItem[]>([]);
    const patchedGlassMatsRef = useRef<Set<THREE.Material>>(new Set());
    const ownedSpawnBundlesRef = useRef<Set<KhrAssetBundle>>(new Set());
    const ownedArmedBundlesRef = useRef<Set<KhrAssetBundle>>(new Set());
    const cleanupToken = useMemo(() => ({}), []);

    useStrictModeDispose(cleanupToken, () => {
        for (const s of liveShardsRef.current) {
            s.shard.geometry.dispose();
        }
        liveShardsRef.current = [];
        for (const m of patchedGlassMatsRef.current) {
            m.dispose();
        }
        patchedGlassMatsRef.current.clear();
        for (const b of ownedSpawnBundlesRef.current) {
            disposeKhrBundle(b);
        }
        ownedSpawnBundlesRef.current.clear();
        for (const b of ownedArmedBundlesRef.current) {
            disposeKhrBundle(b);
        }
        ownedArmedBundlesRef.current.clear();
    });

    const handleArmStudioAsset = useCallback((nextAsset: KolmoArmedAsset) => {
        if (nextAsset.bundle) {
            ownedArmedBundlesRef.current.add(nextAsset.bundle);
        }
        const prevBundle = stateRef.current.armedAsset?.bundle;
        setArmedAsset(nextAsset);
        if (
            prevBundle &&
            prevBundle !== nextAsset.bundle &&
            ownedArmedBundlesRef.current.has(prevBundle) &&
            !spawnedRef.current.some((s) => s.asset.bundle === prevBundle)
        ) {
            ownedArmedBundlesRef.current.delete(prevBundle);
            queueMicrotask(() => {
                disposeKhrBundle(prevBundle);
            });
        }
    }, []);

    const pushCappedShards = useCallback((added: readonly ActiveShardItem[]) => {
        const combined = [...liveShardsRef.current, ...added];
        if (combined.length > MAX_ACTIVE_SHARDS) {
            const evictCount = combined.length - MAX_ACTIVE_SHARDS;
            const evicted = combined.slice(0, evictCount);
            const kept = combined.slice(evictCount);
            liveShardsRef.current = kept;
            setShards(kept);
            scheduleShardGeometriesDispose(evicted);
        } else {
            liveShardsRef.current = combined;
            setShards(combined);
        }
    }, []);

    const suikaStore = useMemo(() => new SuikaItemStore(), []);
    const suikaItems = useSyncExternalStore(suikaStore.subscribe, suikaStore.getSnapshot);
    const suikaArbiter = useMemo(() => new SuikaMergeArbiter(), []);
    const decalPool = useMemo(() => new KolmoDecalPool(64), []);
    useStrictModeDispose(decalPool, (p) => p.dispose());

    const isSuikaBodyLive = useCallback((b: RAPIER.RigidBody) => isLiveRapierBody(rapierWorld, b), [rapierWorld]);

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
        if (mode === "spawn") return armedAsset?.name ?? "Spawn";
        if (mode === "wheel") return "Wheel Rig";
        if (mode === "c12") return `C12:${c12Piece}`;
        if (mode === "suika") return `Suika:T${suikaTier}`;
        return mode.charAt(0).toUpperCase() + mode.slice(1);
    }, [mode, armedAsset, c12Piece, suikaTier]);

    const c12IndexRef = useRef<PlacementIndex | null>(null);
    const getC12Index = useCallback((): PlacementIndex => {
        c12IndexRef.current ??= createPlacementIndex();
        return c12IndexRef.current;
    }, []);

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
        const ownedToDispose = [...ownedSpawnBundlesRef.current];
        ownedSpawnBundlesRef.current.clear();
        const activeArmedBundle = stateRef.current.armedAsset?.bundle ?? null;
        for (const b of ownedArmedBundlesRef.current) {
            if (b !== activeArmedBundle) {
                ownedArmedBundlesRef.current.delete(b);
                ownedToDispose.push(b);
            }
        }
        setSpawned([]);
        if (ownedToDispose.length > 0) {
            queueMicrotask(() => {
                for (let i = 0; i < ownedToDispose.length; i++) {
                    disposeKhrBundle(ownedToDispose[i]!);
                }
            });
        }
        setSelectedTire(null);
        setPlacedC12((prev) => {
            if (prev.length > 0 && typeof window !== "undefined") {
                window.dispatchEvent(
                    new CustomEvent("kolmo:room-c12-remove", {
                        detail: { ids: prev.map((p) => p.key) },
                    }),
                );
            }
            return [];
        });
        c12IndexRef.current = null;
        suikaStore.clear();
        const prevShards = liveShardsRef.current;
        liveShardsRef.current = [];
        setShards([]);
        scheduleShardGeometriesDispose(prevShards);
        suikaArbiter.clear();
        decalPool.clear();
    }, [suikaStore, suikaArbiter, decalPool]);

    useFrame(() => {
        if (suikaArbiter.size >= 2) {
            const merges = suikaArbiter.step(DEFAULT_SUIKA_TIERS, isSuikaBodyLive);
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

    const resolveEntityBaseBundle = useCallback(
        (targetSource: "spawn" | "override", entityId: string): KhrAssetBundle | null => {
            if (targetSource === "spawn") {
                const sp = spawnedRef.current.find((it) => it.key === entityId);
                if (sp?.asset.bundle) return sp.asset.bundle;
            } else {
                const ov = play.runtimeStore?.getState().bundleOverrides[entityId];
                if (ov) return ov;
            }
            const vehs = world.query(vehicleSimQuery);
            for (let i = 0; i < vehs.length; i++) {
                const vd = vehs[i]!.get(VehicleTrait);
                if (vd?.id === entityId && vd.bundle) return vd.bundle;
            }
            const asms = world.query(assemblySimQuery);
            for (let i = 0; i < asms.length; i++) {
                const ad = asms[i]!.get(AssemblyTrait);
                if (ad?.id === entityId && ad.bundle) return ad.bundle;
            }
            return null;
        },
        [play.runtimeStore, world],
    );

    const commitEntityBundle = useCallback(
        (
            targetSource: "spawn" | "override",
            entityId: string,
            nextBundle: KhrAssetBundle,
            livePose?: { pos: [number, number, number]; quat: [number, number, number, number] },
        ): void => {
            if (targetSource === "spawn") {
                ownedSpawnBundlesRef.current.add(nextBundle);
                const prevItem = spawnedRef.current.find((it) => it.key === entityId);
                const prevBundle = prevItem?.asset.bundle;
                setSpawned((prev) =>
                    prev.map((item) => {
                        if (item.key !== entityId) return item;
                        const nextKind: "vehicle" | "prop" =
                            nextBundle.wheels.length > 0 || nextBundle.propellers.length > 0 ? "vehicle" : "prop";
                        return {
                            ...item,
                            ...(livePose ? { position: livePose.pos, quaternion: livePose.quat } : {}),
                            asset: {
                                ...item.asset,
                                kind: nextKind,
                                fixed: false,
                                bundle: nextBundle,
                            },
                        };
                    }),
                );
                if (prevBundle && prevBundle !== nextBundle && ownedSpawnBundlesRef.current.has(prevBundle)) {
                    ownedSpawnBundlesRef.current.delete(prevBundle);
                    queueMicrotask(() => {
                        disposeKhrBundle(prevBundle);
                    });
                }
            } else {
                play.setBundleOverride?.(entityId, nextBundle);
            }
        },
        [play],
    );

    const selectedOverrideBundle = usePlayRuntimeSelector((state) =>
        selectedTire && selectedTire.targetSource === "override"
            ? state.bundleOverrides[selectedTire.entityId]
            : undefined,
    );

    const selectedTireBundle = useMemo(() => {
        if (!selectedTire) return null;
        if (selectedTire.targetSource === "spawn") {
            const sp = spawned.find((it) => it.key === selectedTire.entityId);
            if (sp?.asset.bundle) return sp.asset.bundle;
        } else if (selectedOverrideBundle) {
            return selectedOverrideBundle;
        }
        return resolveEntityBaseBundle(selectedTire.targetSource, selectedTire.entityId);
    }, [selectedTire, spawned, selectedOverrideBundle, resolveEntityBaseBundle]);

    const handlePatchSelectedTire = useCallback(
        (patch: UpdateWheelOnBundlePatch) => {
            if (!selectedTire) return;
            const curBundle = resolveEntityBaseBundle(selectedTire.targetSource, selectedTire.entityId);
            if (!curBundle) return;
            const nextBundle = updateWheelOnBundle(curBundle, selectedTire.wheelNodeName, patch, {
                mirrorX: wheelMirrorXRef.current,
            });
            commitEntityBundle(selectedTire.targetSource, selectedTire.entityId, nextBundle);
        },
        [selectedTire, resolveEntityBaseBundle, commitEntityBundle],
    );

    const handlePopSelectedTire = useCallback(() => {
        if (!selectedTire) return;
        const curBundle = resolveEntityBaseBundle(selectedTire.targetSource, selectedTire.entityId);
        if (!curBundle) return;
        const nextBundle = popWheelFromBundle(curBundle, selectedTire.wheelNodeName, {
            mirrorX: wheelMirrorXRef.current,
        });
        commitEntityBundle(selectedTire.targetSource, selectedTire.entityId, nextBundle);
        setSelectedTire(null);
    }, [selectedTire, resolveEntityBaseBundle, commitEntityBundle]);

    useEffect(() => {
        const fireToolgun = (shiftKey = false, tapNdc?: { x: number; y: number }): void => {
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
                const c12Idx = getC12Index();
                const exactPose = snapToolgunC12Placement(c12Idx, st.c12Piece, targetPt, st.yawStep);
                const floatPose = poseToFloat(exactPose);
                const n = ++serialRef.current;
                const key = `c12-${Date.now().toString(36)}-${n}`;
                addPieceToPlacementIndex(c12Idx, {
                    id: key,
                    kind: st.c12Piece,
                    pose: exactPose,
                });
                setPlacedC12((prev) => [
                    ...prev,
                    { key, kind: st.c12Piece, position: floatPose.position, yawStep: exactPose.yaw },
                ]);
                if (typeof window !== "undefined") {
                    window.dispatchEvent(
                        new CustomEvent("kolmo:room-c12-place", {
                            detail: {
                                id: key,
                                kind: st.c12Piece,
                                position: floatPose.position,
                                yawStep: exactPose.yaw,
                                updatedAtMs: Date.now(),
                            },
                        }),
                    );
                }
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

            // Raycast scene meshes for `wheel`, `decal`, `shatter`, or `inspect`
            if (tapNdc) {
                _tapNdcVec.set(tapNdc.x, tapNdc.y);
                _raycaster.setFromCamera(_tapNdcVec, camera);
                _aimOrigin.copy(_raycaster.ray.origin);
                _aimDir.copy(_raycaster.ray.direction);
            } else {
                camera.getWorldPosition(_aimOrigin);
                camera.getWorldDirection(_aimDir).normalize();
                _raycaster.set(_aimOrigin, _aimDir);
            }
            _raycaster.far = 48;
            if (st.mode === "terrain" && worldEdits) {
                const ray = new rapier.Ray(_aimOrigin, _aimDir);
                const hit = rapierWorld.castRay(ray, 48, true, rapier.QueryFilterFlags.EXCLUDE_SENSORS,
                    undefined, undefined, actorRef.current?.body ?? undefined);
                if (hit?.collider.shapeType() === rapier.ShapeType.HeightField) {
                    const p = ray.pointAt(hit.timeOfImpact);
                    worldEdits.sculpt({ x: p.x, z: p.z, radius: 14, mode: "add", value: shiftKey ? 1.5 : -1.5 });
                }
                return;
            }
            const hits = _raycaster.intersectObjects(scene.children, true);
            for (let hi = 0; hi < hits.length; hi++) {
                let anc: THREE.Object3D | null = hits[hi]!.object;
                while (anc) {
                    if (anc.name === "Kolmo_FloatingTirePopover") return;
                    anc = anc.parent;
                }
            }
            const hit = hits.find((h) => {
                const m = h.object as THREE.Mesh;
                if (!m.isMesh || m instanceof DecalRingMesh || m.name === "Kolmo_GhostSnapPreview" || m.name.startsWith("Kolmo_Decal")) {
                    return false;
                }
                if (!isDecalSurfaceEligible(m)) return false;
                if ((m.userData as { ecctrl?: { excludeRay?: boolean } } | undefined)?.ecctrl?.excludeRay) return false;
                return true;
            });
            if (!hit) {
                if (st.mode === "wheel") setSelectedTire(null);
                return;
            }
            const hitMesh = hit.object as THREE.Mesh;

            if (st.mode === "wheel") {
                if (play.cameraColliderMeshes.includes(hitMesh)) return;
                let cur: THREE.Object3D | null = hitMesh;
                let spawnKey: string | null = null;
                let entityId: string | null = null;
                let hitWheelNodeName: string | null = null;
                while (cur) {
                    const ud = cur.userData as
                        | {
                              kolmoWheelNodeName?: string;
                              kolmoVehicleId?: string;
                              kolmoEntityId?: string;
                          }
                        | undefined;
                    if (!hitWheelNodeName && typeof ud?.kolmoWheelNodeName === "string") {
                        hitWheelNodeName = ud.kolmoWheelNodeName;
                    }
                    if (!entityId && typeof ud?.kolmoEntityId === "string") {
                        entityId = ud.kolmoEntityId;
                    }
                    if (cur.name.startsWith("KolmoSpawn_")) {
                        spawnKey = cur.name.slice("KolmoSpawn_".length);
                        break;
                    }
                    cur = cur.parent;
                }
                const targetId = spawnKey ?? entityId;
                if (!targetId) return;
                const targetSource: "spawn" | "override" = spawnKey ? "spawn" : "override";
                const baseBundle = resolveEntityBaseBundle(targetSource, targetId);
                if (!baseBundle) return;

                if (!hitWheelNodeName) {
                    const wheelNameSet = new Set(baseBundle.wheels.map((w) => w.nodeName));
                    let wAnc: THREE.Object3D | null = hitMesh;
                    while (wAnc) {
                        if (wheelNameSet.has(wAnc.name)) {
                            hitWheelNodeName = wAnc.name;
                            break;
                        }
                        wAnc = wAnc.parent;
                    }
                }

                let livePose: { pos: [number, number, number]; quat: [number, number, number, number] } | undefined;
                const vehs = world.query(vehicleSimQuery);
                for (let i = 0; i < vehs.length; i++) {
                    const vd = vehs[i]!.get(VehicleTrait);
                    if (vd?.id === targetId && vd.handle?.body && isLiveRapierBody(rapierWorld, vd.handle.body)) {
                        const t = vd.handle.body.translation();
                        const r = vd.handle.body.rotation();
                        livePose = { pos: [t.x, t.y, t.z], quat: [r.x, r.y, r.z, r.w] };
                        break;
                    }
                }
                if (!livePose) {
                    const asms = world.query(assemblySimQuery);
                    for (let i = 0; i < asms.length; i++) {
                        const ad = asms[i]!.get(AssemblyTrait);
                        const rb = ad?.id === targetId ? ad.handle?.getBody(ad.rootBodyName) : null;
                        if (rb && isLiveRapierBody(rapierWorld, rb)) {
                            const t = rb.translation();
                            const r = rb.rotation();
                            livePose = { pos: [t.x, t.y, t.z], quat: [r.x, r.y, r.z, r.w] };
                            break;
                        }
                    }
                }

                if (hitWheelNodeName) {
                    if (shiftKey) {
                        const popped = popWheelFromBundle(baseBundle, hitWheelNodeName, {
                            mirrorX: wheelMirrorXRef.current,
                        });
                        commitEntityBundle(targetSource, targetId, popped, livePose);
                        setSelectedTire((prev) =>
                            prev && prev.entityId === targetId && prev.wheelNodeName === hitWheelNodeName ? null : prev,
                        );
                    } else {
                        if (typeof document !== "undefined" && document.pointerLockElement) {
                            play.camRef.current?.unlockPointer?.();
                            document.exitPointerLock?.();
                        }
                        setSelectedTire({ targetSource, entityId: targetId, wheelNodeName: hitWheelNodeName });
                    }
                    return;
                }

                if (hit.face) {
                    _normalMatrix.getNormalMatrix(hitMesh.matrixWorld);
                    _worldNormal.copy(hit.face.normal).applyMatrix3(_normalMatrix).normalize();
                } else {
                    _worldNormal.copy(_aimDir).negate();
                }

                const worldPos = livePose
                    ? new THREE.Vector3(livePose.pos[0], livePose.pos[1], livePose.pos[2])
                    : hitMesh.getWorldPosition(new THREE.Vector3());
                const worldQuat = livePose
                    ? new THREE.Quaternion(livePose.quat[0], livePose.quat[1], livePose.quat[2], livePose.quat[3])
                    : hitMesh.getWorldQuaternion(new THREE.Quaternion());
                const invQuat = worldQuat.clone().invert();
                const localHit = hit.point.clone().sub(worldPos).applyQuaternion(invQuat);
                const localNorm = _worldNormal.clone().applyQuaternion(invQuat).normalize();

                const nextBundle = attachWheelToBundle(
                    baseBundle,
                    [localHit.x, localHit.y, localHit.z],
                    [localNorm.x, localNorm.y, localNorm.z],
                    { mirrorX: wheelMirrorXRef.current },
                );
                commitEntityBundle(targetSource, targetId, nextBundle, livePose);
                const newestWheel = nextBundle.wheels[nextBundle.wheels.length - 1];
                if (newestWheel) {
                    setSelectedTire({
                        targetSource,
                        entityId: targetId,
                        wheelNodeName: nextBundle.wheels[baseBundle.wheels.length]?.nodeName ?? newestWheel.nodeName,
                    });
                }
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
                        // Stage 1: laminated glass cobweb SDF crack in tangent-meter uv2 (clone mat so shared siblings stay intact)
                        ensureMeterTangentUv2(hitMesh.geometry);
                        let uniforms = _glassUniformsByMesh.get(hitMesh);
                        if (!uniforms) {
                            uniforms = createLaminatedGlassUniforms();
                            _glassUniformsByMesh.set(hitMesh, uniforms);
                            if (
                                mat instanceof THREE.MeshStandardMaterial ||
                                mat instanceof THREE.MeshPhysicalMaterial
                            ) {
                                const clonedMat = mat.clone();
                                patchedGlassMatsRef.current.add(clonedMat);
                                if (Array.isArray(hitMesh.material)) {
                                    const nextArr = [...hitMesh.material];
                                    nextArr[0] = clonedMat;
                                    hitMesh.material = nextArr;
                                } else {
                                    hitMesh.material = clonedMat;
                                }
                                applyLaminatedGlassShader(clonedMat, uniforms);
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
                        const shardMat =
                            (Array.isArray(hitMesh.material) ? hitMesh.material[0] : hitMesh.material) ?? _shatterFallbackMat;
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
                                hullArgs: [sh.hullVertices],
                                material: shardMat,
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
                        pushCappedShards(newShards);
                        return;
                    }
                }

                // Route through BreakableJunk if the hit Rapier body is registered junk, or disable standalone shattered collider
                const rapierRay = new rapier.Ray(
                    { x: _aimOrigin.x, y: _aimOrigin.y, z: _aimOrigin.z },
                    { x: _aimDir.x, y: _aimDir.y, z: _aimDir.z },
                );
                const actorBody = actorRef.current?.body ?? undefined;
                const physicsHit = rapierWorld.castRay(
                    rapierRay,
                    Math.min(48, hit.distance + 0.35),
                    true,
                    undefined,
                    undefined,
                    undefined,
                    actorBody,
                );
                const hitCollider = physicsHit?.collider ?? null;
                const hitRigidBody = hitCollider?.parent() ?? null;
                if (hitRigidBody && isLiveRapierBody(rapierWorld, hitRigidBody)) {
                    if (
                        strikeBreakableJunk(hitRigidBody.handle, [
                            _aimDir.x * 12,
                            _aimDir.y * 12 + 2,
                            _aimDir.z * 12,
                        ])
                    ) {
                        return;
                    }
                }

                const octants = shatterGeometryIntoOctants(hitMesh.geometry, { decimateCellM: 0.08 });
                if (octants.length === 0) return;
                hitMesh.visible = false;

                // Disable shattered collider/body so no invisible solid obstacle remains (preserving live vehicle chassis bodies)
                if (hitCollider && hitRigidBody && isLiveRapierBody(rapierWorld, hitRigidBody)) {
                    const vehs = world.query(vehicleSimQuery);
                    let isVehicleChassis = false;
                    for (let i = 0; i < vehs.length; i++) {
                        const vb = vehs[i]!.get(VehicleTrait)?.handle?.body;
                        if (vb && vb.handle === hitRigidBody.handle) {
                            isVehicleChassis = true;
                            break;
                        }
                    }
                    if (!isVehicleChassis && hitCollider.shapeType() !== rapier.ShapeType.HeightField) {
                        hitCollider.setEnabled(false);
                        let anyEnabled = false;
                        for (let ci = 0; ci < hitRigidBody.numColliders(); ci++) {
                            if (hitRigidBody.collider(ci).isEnabled()) {
                                anyEnabled = true;
                                break;
                            }
                        }
                        if (!anyEnabled) {
                            hitRigidBody.setEnabled(false);
                        }
                    }
                }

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
                        hullArgs: [sh.hullVertices],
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
                pushCappedShards(newShards);
                return;
            }

            if (st.mode === "inspect") {
                if (typeof document !== "undefined") document.exitPointerLock?.();
                setStudioOpen(true);
            }
        };

        const pendingWin = window as Window & {
            __kolmoPendingStudioTab?: "catalog" | "import" | "tools" | "person" | null;
        };

        const toggleStudioFromEvent = (ev?: Event): void => {
            pendingWin.__kolmoPendingStudioTab = null;
            const detail = (ev as CustomEvent<{ tab?: "catalog" | "import" | "tools" | "person" }> | undefined)?.detail;
            if (detail?.tab) {
                setStudioTab(detail.tab);
                setStudioOpen(true);
                if (typeof document !== "undefined") document.exitPointerLock?.();
                return;
            }
            setStudioTab(undefined);
            setStudioOpen((prev) => {
                const next = !prev;
                if (next && typeof document !== "undefined") {
                    document.exitPointerLock?.();
                }
                return next;
            });
        };
        const openGateFromEvent = (): void => {
            pendingWin.__kolmoPendingStudioTab = null;
            setStudioTab("import");
            setStudioOpen(true);
            if (typeof document !== "undefined") {
                document.exitPointerLock?.();
            }
        };
        const rotateFromEvent = (): void => {
            setYawStep((s) => (s + 1) % 12);
        };
        const closeStudioOnMenu = (): void => {
            setStudioOpen(false);
        };

        if (pendingWin.__kolmoPendingStudioTab) {
            const queuedTab = pendingWin.__kolmoPendingStudioTab;
            pendingWin.__kolmoPendingStudioTab = null;
            setStudioTab(queuedTab);
            setStudioOpen(true);
            if (typeof document !== "undefined") {
                document.exitPointerLock?.();
            }
        }

        const onKey = (event: KeyboardEvent): void => {
            if (!readEnabled(enabledRef.current) && !stateRef.current.studioOpen) return;
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.code === "Tab") {
                if (stateRef.current.studioOpen) return;
                if (typingTarget()) return;
                event.preventDefault();
                toggleStudioFromEvent();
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
                fireToolgun(event.shiftKey);
            } else if ((event.code === "Backspace" || event.code === "Delete") && !event.repeat && stateRef.current.mode === "wheel") {
                handlePopSelectedTire();
            } else if (event.code === "KeyR" && !event.repeat && session.mode === "foot") {
                setYawStep((s) => (s + 1) % 12);
            }
        };
        let touchTapStart: { id: number; x: number; y: number; ts: number } | null = null;
        const onPointerDown = (event: PointerEvent): void => {
            if (!slotActiveRef.current || !readEnabled(enabledRef.current) || stateRef.current.studioOpen) return;
            if (event.pointerType === "touch") {
                if (stateRef.current.mode === "wheel" && session.mode === "foot") {
                    touchTapStart = { id: event.pointerId, x: event.clientX, y: event.clientY, ts: performance.now() };
                }
                return;
            }
            if (event.button === 2) {
                fireToolgun(event.shiftKey);
            } else if (
                event.button === 0 &&
                session.mode === "foot" &&
                typeof document !== "undefined" &&
                document.pointerLockElement === gl.domElement
            ) {
                fireToolgun(event.shiftKey);
            } else if (event.button === 0 && session.mode === "foot" && stateRef.current.mode === "wheel") {
                const rect = gl.domElement.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
                    const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
                    fireToolgun(event.shiftKey, { x: ndcX, y: ndcY });
                }
            }
        };
        const onPointerUp = (event: PointerEvent): void => {
            if (!touchTapStart || event.pointerId !== touchTapStart.id) return;
            const start = touchTapStart;
            touchTapStart = null;
            if (!slotActiveRef.current || !readEnabled(enabledRef.current) || stateRef.current.studioOpen) return;
            if (stateRef.current.mode !== "wheel" || session.mode !== "foot") return;
            const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
            if (moved <= 14 && performance.now() - start.ts <= 360) {
                const rect = gl.domElement.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
                    const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
                    fireToolgun(false, { x: ndcX, y: ndcY });
                }
            }
        };
        const onPointerCancel = (event: PointerEvent): void => {
            if (touchTapStart && event.pointerId === touchTapStart.id) {
                touchTapStart = null;
            }
        };
        let prevTouchFireBtn = Boolean(useButtonStore.getState().buttons.fire);
        const unsubTouchFire = useButtonStore.subscribe((st) => {
            const next = Boolean(st.buttons.fire);
            if (
                next &&
                !prevTouchFireBtn &&
                slotActiveRef.current &&
                readEnabled(enabledRef.current) &&
                !stateRef.current.studioOpen &&
                session.mode === "foot"
            ) {
                fireToolgun(false);
            }
            prevTouchFireBtn = next;
        });
        const onContext = (event: MouseEvent): void => {
            if (!readEnabled(enabledRef.current) && !stateRef.current.studioOpen) return;
            event.preventDefault();
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("kolmo:toggle-studio", toggleStudioFromEvent);
        window.addEventListener("kolmo:open-gate", openGateFromEvent);
        window.addEventListener("kolmo:toolgun-rotate", rotateFromEvent);
        window.addEventListener("kolmo:open-menu", closeStudioOnMenu);
        gl.domElement.addEventListener("pointerdown", onPointerDown);
        gl.domElement.addEventListener("pointerup", onPointerUp);
        gl.domElement.addEventListener("pointercancel", onPointerCancel);
        gl.domElement.addEventListener("contextmenu", onContext);
        return () => {
            unsubTouchFire();
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("kolmo:toggle-studio", toggleStudioFromEvent);
            window.removeEventListener("kolmo:open-gate", openGateFromEvent);
            window.removeEventListener("kolmo:toolgun-rotate", rotateFromEvent);
            window.removeEventListener("kolmo:open-menu", closeStudioOnMenu);
            gl.domElement.removeEventListener("pointerdown", onPointerDown);
            gl.domElement.removeEventListener("pointerup", onPointerUp);
            gl.domElement.removeEventListener("pointercancel", onPointerCancel);
            gl.domElement.removeEventListener("contextmenu", onContext);
        };
    }, [
        actorRef,
        gl,
        camera,
        scene,
        rapier,
        rapierWorld,
        decalPool,
        worldEdits,
        getC12Index,
        pushCappedShards,
        play.cameraColliderMeshes,
        play.camRef,
        session.mode,
        session.mode,
        suikaStore,
        world,
        resolveEntityBaseBundle,
        commitEntityBundle,
        handlePopSelectedTire,
    ]);

    const closeStudio = useCallback(() => setStudioOpen(false), []);

    useEffect(() => {
        if (typeof document === "undefined" || typeof window === "undefined") return;
        const root = document.documentElement;
        if (studioOpen) {
            root.dataset.kolmoStudioOpen = "true";
        } else {
            delete root.dataset.kolmoStudioOpen;
        }
        window.dispatchEvent(
            new CustomEvent("kolmo:menu-state", {
                detail: { open: studioOpen || root.dataset.kolmoMenuOpen === "true" },
            }),
        );
        return () => {
            delete root.dataset.kolmoStudioOpen;
            window.dispatchEvent(
                new CustomEvent("kolmo:menu-state", {
                    detail: { open: root.dataset.kolmoMenuOpen === "true" },
                }),
            );
        };
    }, [studioOpen]);

    useEffect(() => {
        if (!studioOpen) {
            play.setToolgunStudioProps(null);
            return;
        }
        play.setToolgunStudioProps({
            open: true,
            initialTab: studioTab,
            onClose: closeStudio,
            world,
            mode,
            onModeChange: setMode,
            worldEdits,
            armedAsset,
            onArmAsset: handleArmStudioAsset,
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
        studioTab,
        closeStudio,
        world,
        mode,
        armedAsset,
        handleArmStudioAsset,
        play.setActorOverrideBundle,
        play.setToolgunStudioProps,
        c12Piece,
        yawStep,
        suikaTier,
        clearWorldSpawns,
        worldEdits,
    ]);

    useEffect(() => () => play.setToolgunStudioProps(null), [play.setToolgunStudioProps]);

    const effectiveHeldBundle = heldOverrideBundle ?? initialHeldBundle ?? (src ? null : getDefaultToolgunBundle());
    const isVehGhost = mode === "spawn" && armedAsset?.kind === "vehicle";
    const ghostScale = useMemo<[number, number, number]>(
        () =>
            isVehGhost
                ? [1.85, 4.2, 1]
                : mode === "c12"
                  ? [C12_MODULE_METRES, C12_MODULE_METRES, 1]
                  : [1.4, 1.4, 1],
        [isVehGhost, mode],
    );

    const effectiveHeldEnabled = slotActive && readEnabled(enabled);

    return (
        <>
            {ghostPreview ? (
                <mesh
                    ref={ghostRef}
                    name="Kolmo_GhostSnapPreview"
                    scale={ghostScale}
                    visible={effectiveHeldEnabled && session.mode === "foot" && (mode === "spawn" || mode === "c12")}
                    raycast={NOOP_RAYCAST}
                >
                    <planeGeometry args={GHOST_UNIT_PLANE_ARGS} />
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

            {selectedTire && selectedTireBundle && mode === "wheel" && session.mode === "foot" ? (
                <FloatingTirePopover3D
                    world={world}
                    selection={selectedTire}
                    bundle={selectedTireBundle}
                    mirrorX={wheelMirrorX}
                    onToggleMirrorX={() => setWheelMirrorX((m) => !m)}
                    onPatchWheel={handlePatchSelectedTire}
                    onPopWheel={handlePopSelectedTire}
                    onClose={() => setSelectedTire(null)}
                />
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
                    userData={ECCTRL_EXCLUDE_RAY_USERDATA}
                >
                    <ConvexHullCollider
                        args={item.hullArgs}
                        density={1200}
                        friction={0.68}
                        restitution={0.18}
                    />
                    <mesh
                        geometry={item.shard.geometry}
                        material={item.material}
                        dispose={null}
                        userData={ECCTRL_EXCLUDE_RAY_USERDATA}
                        castShadow
                        receiveShadow
                    />
                </RigidBody>
            ))}
        </>
    );
}
