import { getWorkshopArchetype } from "./archetypes.ts";
import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useRapier } from "@pinkaphant/react-three-rapier";
import type RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { useTrait } from "koota/react";
import {
    GRAVITY_MPS2,
    buildAmmoLodSet,
    type AmmoPayloadId,
    type ArmorySupportedArchetypeId,
} from "./firearms/index.ts";
import { ActorTrait, PilotLink, VehicleTrait, usePilotSession, useWorld } from "./ecs/index.ts";
import { strikePiece } from "./pieceHits.ts";
import { strikeBreakableJunk } from "./BreakableJunk.tsx";
import {
    lookupPhysicsVisual,
    notifyPhysicsImpact,
    stampDecalOnSubtree,
} from "./decals.ts";
import {
    HandheldSlotTrait,
    KolmoAssetBoundary,
    typingTarget,
    useClonedKhrBundle,
    usePlay,
    useStrictModeDispose,
} from "./playContext.ts";

/** Default hitscan reach of the driver's sidearm, meters. */
export const SIDEARM_RANGE_M = 72;
/** Default seconds between sidearm shots. */
export const SIDEARM_COOLDOWN_S = 0.28;

const MISS_TRACER_M = 18;
const TRACER_LIFE_S = 0.045;
const BLAST_FLASH_LIFE_S = 0.12;
const MAX_LIVE_PROJECTILES = 8;
/** Ring-buffer capacity for physical spent casings rendered across 20-gon / 6-gon / 3-gon distance LODs. */
export const MAX_EJECTED_CASINGS = 200;
const CASING_LOD1_DIST_SQ = 3.5 * 3.5;
const CASING_LOD2_DIST_SQ = 10 * 10;
const CASING_RAY_EXCLUDE_USERDATA = { ecctrl: { excludeRay: true } } as const;

let _tinkAudioCtx: AudioContext | null = null;
let _lastTinkS = 0;

function playCasingTink(impactSpeedMps: number, isPlasticHull: boolean): void {
    if (typeof window === "undefined") return;
    const nowS = performance.now() / 1000;
    if (nowS - _lastTinkS < 0.022) return;
    const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    try {
        if (!_tinkAudioCtx) _tinkAudioCtx = new AudioCtor();
        const ctx = _tinkAudioCtx;
        if (ctx.state === "suspended") void ctx.resume().catch(() => {});
        if (ctx.state !== "running") return;
        _lastTinkS = nowS;

        const t0 = ctx.currentTime;
        const gainAmt = Math.min(0.065, Math.max(0.008, impactSpeedMps * 0.012));
        const jitter = 0.94 + ((Math.round(nowS * 9973) & 0xff) / 255) * 0.14;
        const freqs = isPlasticHull ? [1320 * jitter, 2180 * jitter] : [4280 * jitter, 6740 * jitter];
        const durS = isPlasticHull ? 0.032 : 0.052;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(gainAmt, t0);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durS);
        gain.connect(ctx.destination);

        for (let i = 0; i < freqs.length; i++) {
            const osc = ctx.createOscillator();
            osc.type = isPlasticHull ? "triangle" : "sine";
            osc.frequency.setValueAtTime(freqs[i]!, t0);
            osc.connect(gain);
            osc.start(t0);
            osc.stop(t0 + durS);
        }
    } catch {
        // Ignore blocked autoplay / headless environments.
    }
}

interface WeaponRuntimeProfile {
    readonly cooldownS: number;
    readonly rangeM: number;
    readonly autoFire: boolean;
    readonly pellets: number;
    readonly spreadRad: number;
    readonly kickImpulse: number;
    readonly breakawayImpulseNs: number;
    readonly decalSizeM: number;
    readonly ejectPayload: AmmoPayloadId | null;
    readonly projectile: null | {
        readonly kind: "grenade" | "rocket";
        readonly speedMps: number;
        readonly gravityScale: number;
        readonly blastRadiusM: number;
        readonly blastPhysicsImpulse: number;
        readonly blastBreakawayNs: number;
        readonly scorchSizeM: number;
    };
}

const WEAPON_PROFILES: Readonly<Record<ArmorySupportedArchetypeId, WeaponRuntimeProfile>> = {
    pistol: {
        cooldownS: SIDEARM_COOLDOWN_S,
        rangeM: 96,
        autoFire: false,
        pellets: 1,
        spreadRad: 0.0015,
        kickImpulse: 16,
        breakawayImpulseNs: 520,
        decalSizeM: 0.14,
        ejectPayload: "service-9mm",
        projectile: null,
    },
    revolver: {
        cooldownS: 0.38,
        rangeM: 120,
        autoFire: false,
        pellets: 1,
        spreadRad: 0.001,
        kickImpulse: 30,
        breakawayImpulseNs: 1350,
        decalSizeM: 0.17,
        ejectPayload: null,
        projectile: null,
    },
    smg: {
        cooldownS: 0.085,
        rangeM: 88,
        autoFire: true,
        pellets: 1,
        spreadRad: 0.012,
        kickImpulse: 11,
        breakawayImpulseNs: 380,
        decalSizeM: 0.13,
        ejectPayload: "service-9mm",
        projectile: null,
    },
    "bolt-rifle": {
        cooldownS: 0.72,
        rangeM: 240,
        autoFire: false,
        pellets: 1,
        spreadRad: 0.0004,
        kickImpulse: 44,
        breakawayImpulseNs: 2600,
        decalSizeM: 0.18,
        ejectPayload: "rifle-762",
        projectile: null,
    },
    shotgun: {
        cooldownS: 0.62,
        rangeM: 64,
        autoFire: false,
        pellets: 8,
        spreadRad: 0.036,
        kickImpulse: 9,
        breakawayImpulseNs: 440,
        decalSizeM: 0.12,
        ejectPayload: "hull-12ga",
        projectile: null,
    },
    "rotary-gl": {
        cooldownS: 0.48,
        rangeM: 180,
        autoFire: false,
        pellets: 1,
        spreadRad: 0.004,
        kickImpulse: 22,
        breakawayImpulseNs: 3400,
        decalSizeM: 1.35,
        ejectPayload: null,
        projectile: {
            kind: "grenade",
            speedMps: 54,
            gravityScale: 1.0,
            blastRadiusM: 4.6,
            blastPhysicsImpulse: 140,
            blastBreakawayNs: 3400,
            scorchSizeM: 1.35,
        },
    },
    rpg: {
        cooldownS: 1.05,
        rangeM: 260,
        autoFire: false,
        pellets: 1,
        spreadRad: 0.002,
        kickImpulse: 36,
        breakawayImpulseNs: 5200,
        decalSizeM: 2.1,
        ejectPayload: null,
        projectile: {
            kind: "rocket",
            speedMps: 88,
            gravityScale: 0.18,
            blastRadiusM: 6.5,
            blastPhysicsImpulse: 240,
            blastBreakawayNs: 5200,
            scorchSizeM: 2.1,
        },
    },
};

function inferArchetypeFromBundle(
    bundle: KolmoAssetBundle,
    explicit?: ArmorySupportedArchetypeId,
): ArmorySupportedArchetypeId {
    if (explicit && explicit in WEAPON_PROFILES) return explicit;
    const raw = bundle.scene.name || "";
    const match = /(?:Kolmo_Armory_|Launcher_)(rotary-gl|bolt-rifle|revolver|shotgun|pistol|smg|rpg)/i.exec(raw);
    if (match) {
        const id = match[1]!.toLowerCase() as ArmorySupportedArchetypeId;
        if (id in WEAPON_PROFILES) return id;
    }
    return "pistol";
}

const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pelletDir = new THREE.Vector3();
const _orthoU = new THREE.Vector3();
const _orthoV = new THREE.Vector3();
const _refUp = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _hitNormal = new THREE.Vector3();
const _stepVec = new THREE.Vector3();
const _nextPos = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _radial = new THREE.Vector3();
const _gripInvQuat = new THREE.Quaternion();
const _gripNegPos = new THREE.Vector3();
const _slideAxis = new THREE.Vector3();
const _ejectWorldPos = new THREE.Vector3();
const _ejectWorldQuat = new THREE.Quaternion();
const _ejectVel = new THREE.Vector3();
const _casingPos = new THREE.Vector3();
const _casingQuat = new THREE.Quaternion();
const _casingUnitScale = new THREE.Vector3(1, 1, 1);
const _casingMat4 = new THREE.Matrix4();
const _camWorldPos = new THREE.Vector3();

let _shotRay: RAPIER.Ray | null = null;
export function sidearmShotReady(nowS: number, lastShotS: number, cooldownS = SIDEARM_COOLDOWN_S): boolean {
    return nowS - lastShotS >= cooldownS;
}

function aimRay(
    rapier: typeof RAPIER,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
): RAPIER.Ray {
    if (!_shotRay) {
        _shotRay = new rapier.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
        return _shotRay;
    }
    _shotRay.origin.x = ox;
    _shotRay.origin.y = oy;
    _shotRay.origin.z = oz;
    _shotRay.dir.x = dx;
    _shotRay.dir.y = dy;
    _shotRay.dir.z = dz;
    return _shotRay;
}

export interface FirearmProps {
    readonly enabled?: boolean;
    readonly initialArchetype?: ArmorySupportedArchetypeId;
    /** Enable the handheld overlay in first-person foot mode. */
    readonly onFoot?: boolean;
    /** Optional custom KHR weapon bundle (defaults to `compileArmoryWeaponBundle("pistol")`). */
    readonly bundle?: KolmoAssetBundle;
    /** Optional `.glb` URL for a custom KHR sidearm bundle. */
    readonly src?: string;
}

interface DrivenSlideJoint {
    readonly object: THREE.Object3D;
    readonly axis: THREE.Vector3;
    readonly basePos: THREE.Vector3;
    readonly fireTarget: number;
    current: number;
    target: number;
}

interface LiveBallisticProjectile {
    active: boolean;
    kind: "grenade" | "rocket";
    readonly pos: THREE.Vector3;
    readonly vel: THREE.Vector3;
    ageS: number;
    gravityScale: number;
    blastRadiusM: number;
    blastPhysicsImpulse: number;
    blastBreakawayNs: number;
    scorchSizeM: number;
    shooterBody: RAPIER.RigidBody | null;
}

interface LiveSpentCasing {
    active: boolean;
    body: RAPIER.RigidBody | null;
    prevVelY: number;
    bounces: number;
    ageS: number;
}

function MountedFirearm({
    enabled = true,
    onFoot = true,
    initialArchetype,
    bundle,
}: Omit<FirearmProps, "src" | "bundle"> & { readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const session = usePilotSession();
    const { world: physics, rapier } = useRapier();
    const camera = useThree((s) => s.camera);
    const scene = useThree((s) => s.scene);
    const gl = useThree((s) => s.gl);

    const archetypeId = useMemo(
        () => inferArchetypeFromBundle(bundle, initialArchetype),
        [bundle, initialArchetype],
    );
    const profile = WEAPON_PROFILES[archetypeId];

    const gripHolder = useMemo(() => {
        const g = new THREE.Group();
        g.name = "Kolmo_Firearm_GripHolder";
        return g;
    }, []);
    const muzzleLight = useMemo(() => new THREE.PointLight(0xffdf9e, 0, 4.5, 2), []);
    useStrictModeDispose(muzzleLight, (light) => light.dispose());

    const fxResources = useMemo(() => {
        const grenadeSet = buildAmmoLodSet("rotary-gl", 8, {
            payload: "grenade-40mm",
            radialSides: 8,
            caliberScale: 1.2,
            lengthScale: 1.15,
        });
        const rocketSet = buildAmmoLodSet("rpg", 8, {
            payload: "warhead-85mm",
            radialSides: 8,
            caliberScale: 1.1,
            lengthScale: 1.1,
        });
        const casingPayload: AmmoPayloadId = profile.ejectPayload ?? "service-9mm";
        const isPlasticHull = casingPayload === "hull-12ga";
        const casingSet = buildAmmoLodSet(archetypeId, 20, {
            payload: casingPayload,
            radialSides: 20,
            caliberScale: 1,
            lengthScale: 1,
        });
        casingSet.casingLod0.computeBoundingBox();
        const cBox = casingSet.casingLod0.boundingBox;
        const rawX = cBox ? cBox.max.x - cBox.min.x : 0.01;
        const rawY = cBox ? cBox.max.y - cBox.min.y : 0.01;
        const rawZ = cBox ? cBox.max.z - cBox.min.z : casingSet.caseLengthM;
        const lengthAlongZ = rawZ >= rawY;
        const casingColliderRadiusM = Math.max(0.0075, Math.min(rawX, lengthAlongZ ? rawY : rawZ) * 0.55);
        const casingColliderHalfLenM = Math.max(0.011, (lengthAlongZ ? rawZ : rawY) * 0.5);
        return {
            flashGeo: new THREE.OctahedronGeometry(0.028, 0),
            flashMat: new THREE.MeshBasicMaterial({ color: "#fff1c9", toneMapped: false }),
            tracerGeo: new THREE.BoxGeometry(0.012, 0.012, 1),
            tracerMat: new THREE.MeshBasicMaterial({ color: "#f3d48a", toneMapped: false }),
            blastGeo: new THREE.IcosahedronGeometry(1, 1),
            blastMat: new THREE.MeshBasicMaterial({
                color: "#ff9b3d",
                transparent: true,
                opacity: 0.72,
                depthWrite: false,
                toneMapped: false,
            }),
            grenadeSet,
            rocketSet,
            casingSet,
            isPlasticHull,
            lengthAlongZ,
            casingColliderRadiusM,
            casingColliderHalfLenM,
            casingMat: new THREE.MeshStandardMaterial({
                color: isPlasticHull ? "#b92b27" : "#d8a63a",
                roughness: isPlasticHull ? 0.48 : 0.28,
                metalness: isPlasticHull ? 0.18 : 0.84,
                flatShading: true,
            }),
            ordnanceMat: new THREE.MeshStandardMaterial({
                color: "#55624a",
                roughness: 0.45,
                metalness: 0.35,
                emissive: "#ff6a1a",
                emissiveIntensity: 0.25,
                flatShading: true,
            }),
        };
    }, [archetypeId, profile.ejectPayload]);
    useStrictModeDispose(fxResources, (fx) => {
        fx.flashGeo.dispose();
        fx.flashMat.dispose();
        fx.tracerGeo.dispose();
        fx.tracerMat.dispose();
        fx.blastGeo.dispose();
        fx.blastMat.dispose();
        fx.grenadeSet.dispose();
        fx.rocketSet.dispose();
        fx.casingSet.dispose();
        fx.casingMat.dispose();
        fx.ordnanceMat.dispose();
    });

    const tracerRef = useRef<THREE.Mesh>(null);
    const flashRef = useRef<THREE.Mesh>(null);
    const blastMeshRef = useRef<THREE.Mesh>(null);
    const projMeshRefs = useRef<(THREE.Mesh | null)[]>([]);
    const casingLod0Ref = useRef<THREE.InstancedMesh>(null);
    const casingLod1Ref = useRef<THREE.InstancedMesh>(null);
    const casingLod2Ref = useRef<THREE.InstancedMesh>(null);

    const casingsRef = useRef<LiveSpentCasing[]>(
        Array.from({ length: MAX_EJECTED_CASINGS }, () => ({
            active: false,
            body: null,
            prevVelY: 0,
            bounces: 0,
            ageS: 0,
        })),
    );
    const nextCasingSlotRef = useRef(0);
    const hadVisibleCasingsRef = useRef(false);

    useEffect(() => {
        return () => {
            const slots = casingsRef.current;
            for (let i = 0; i < slots.length; i++) {
                const slot = slots[i]!;
                if (slot.body && isLiveRapierBody(physics, slot.body)) {
                    physics.removeRigidBody(slot.body);
                }
                slot.body = null;
                slot.active = false;
            }
        };
    }, [physics]);

    const projectilesRef = useRef<LiveBallisticProjectile[]>(
        Array.from({ length: MAX_LIVE_PROJECTILES }, () => ({
            active: false,
            kind: "grenade",
            pos: new THREE.Vector3(),
            vel: new THREE.Vector3(),
            ageS: 0,
            gravityScale: 1,
            blastRadiusM: 4.5,
            blastPhysicsImpulse: 140,
            blastBreakawayNs: 3400,
            scorchSizeM: 1.35,
            shooterBody: null,
        })),
    );
    const nextProjSlotRef = useRef(0);

    const handheldSlot = useTrait(world, HandheldSlotTrait);
    const footSlotAllowsFirearm = handheldSlot ? handheldSlot.active === "firearm" : true;
    const equipped = enabled && session.mode === "foot" && onFoot && footSlotAllowsFirearm;
    const equippedRef = useRef(equipped);
    equippedRef.current = equipped;

    const lastShotS = useRef(Number.NEGATIVE_INFINITY);
    const triggerHeldRef = useRef(false);
    const tracerUntilS = useRef(0);
    const blastUntilS = useRef(0);
    const blastMaxRadiusRef = useRef(4.5);
    const slideRecoverUntilS = useRef(0);

    const drivenSlides = useMemo<DrivenSlideJoint[]>(() => {
        const out: DrivenSlideJoint[] = [];
        for (let i = 0; i < bundle.bodies.length; i++) {
            const b = bundle.bodies[i]!;
            if (!b.joint || b.joint.kind !== "prismatic") continue;
            const limits = b.joint.limits;
            const fireTarget = limits ? (Math.abs(limits[0]) >= Math.abs(limits[1]) ? limits[0] : limits[1]) : -0.045;
            out.push({
                object: b.object,
                axis: new THREE.Vector3(b.joint.axis[0], b.joint.axis[1], b.joint.axis[2]).normalize(),
                basePos: b.object.position.clone(),
                fireTarget,
                current: 0,
                target: 0,
            });
        }
        return out;
    }, [bundle]);

    const muzzleLocal = useMemo<readonly [number, number, number]>(() => {
        const pose = bundle.socketPoses.Socket_Muzzle ?? bundle.socketPoses.muzzle;
        if (pose) return pose.position;
        const pos = bundle.sockets.Socket_Muzzle ?? bundle.sockets.muzzle;
        if (pos) return pos;
        return [0, 0.022, 0.148];
    }, [bundle]);

    const ejectSocketInfo = useMemo<{
        readonly hasSocket: boolean;
        readonly localPos: readonly [number, number, number];
    }>(() => {
        const pose = bundle.socketPoses.Socket_Eject ?? bundle.socketPoses.eject;
        if (pose) return { hasSocket: true, localPos: pose.position };
        const pos = bundle.sockets.Socket_Eject ?? bundle.sockets.eject;
        if (pos) return { hasSocket: true, localPos: pos };
        return { hasSocket: false, localPos: [-0.018, 0.024, 0.028] };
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
        muzzleLight.position.set(muzzleLocal[0], muzzleLocal[1], muzzleLocal[2]);
        bundle.scene.add(muzzleLight);
        gripHolder.add(bundle.scene);
        return () => {
            bundle.scene.remove(muzzleLight);
            gripHolder.remove(bundle.scene);
        };
    }, [bundle, gripHolder, muzzleLight, muzzleLocal]);

    const activeSocket = play.getViewModelSocket("Socket_Hand_R");

    useLayoutEffect(() => {
        if (!activeSocket) return;
        activeSocket.add(gripHolder);
        return () => {
            activeSocket.remove(gripHolder);
        };
    }, [activeSocket, gripHolder]);

    const showTracer = useCallback((from: THREE.Vector3, to: THREE.Vector3, flashOnly = false) => {
        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if (!flashOnly && tracer) {
            const dist = Math.max(0.2, from.distanceTo(to));
            tracer.position.copy(from).lerp(to, 0.5);
            tracer.lookAt(to);
            tracer.scale.set(1, 1, dist);
            tracer.visible = true;
        }
        if (flash) {
            flash.position.copy(from);
            flash.quaternion.copy(camera.quaternion);
            flash.visible = true;
        }
        muzzleLight.intensity = 14;
        tracerUntilS.current = performance.now() / 1000 + TRACER_LIFE_S;
    }, [camera, muzzleLight]);

    const detonateBlast = useCallback(
        (
            center: THREE.Vector3,
            surfaceNormal: THREE.Vector3,
            directCollider: RAPIER.Collider | null,
            blastRadiusM: number,
            blastPhysicsImpulse: number,
            blastBreakawayNs: number,
            scorchSizeM: number,
        ) => {
            const directBody = directCollider?.parent() ?? null;
            const directVisual = lookupPhysicsVisual(directCollider, directBody) ?? scene;
            stampDecalOnSubtree(directVisual, center, surfaceNormal, {
                kind: "scorch",
                sizeM: scorchSizeM,
                depthM: scorchSizeM * 0.85,
            });

            const blastMesh = blastMeshRef.current;
            if (blastMesh) {
                blastMesh.position.copy(center);
                blastMesh.scale.setScalar(0.35);
                blastMesh.visible = true;
                blastMaxRadiusRef.current = blastRadiusM * 0.55;
                blastUntilS.current = performance.now() / 1000 + BLAST_FLASH_LIFE_S;
            }

            const seenColliders = new Set<RAPIER.Collider>();
            const seenBodies = new Set<RAPIER.RigidBody>();
            physics.collidersWithAabbIntersectingAabb(
                { x: center.x, y: center.y, z: center.z },
                { x: blastRadiusM, y: blastRadiusM, z: blastRadiusM },
                (col) => {
                    if (!col.isSensor()) seenColliders.add(col);
                    return true;
                },
            );
            // End Rapier's spatial query before invoking handlers or mutating rigid bodies.
            for (const col of seenColliders) {
                const ct = col.translation();
                _radial.set(ct.x - center.x, ct.y - center.y, ct.z - center.z);
                const dist = _radial.length();
                if (dist > blastRadiusM) continue;
                if (dist > 1e-4) _radial.multiplyScalar(1 / dist);
                else _radial.set(0, 1, 0);
                const falloff = Math.max(0.15, 1 - dist / blastRadiusM);
                notifyPhysicsImpact(col, col.parent(), center, _radial, blastBreakawayNs * falloff);
                strikePiece(col,blastBreakawayNs*falloff);
                const body = col.parent();
                if (body && !seenBodies.has(body) && isLiveRapierBody(physics, body)) {
                    seenBodies.add(body);
                    const kickMag = blastPhysicsImpulse * falloff;
                    const impulse: [number, number, number] = [
                        _radial.x * kickMag,
                        Math.max(0.35, _radial.y + 0.35) * kickMag,
                        _radial.z * kickMag,
                    ];
                    const shattered = strikeBreakableJunk(body.handle, impulse);
                    if (!shattered && body.bodyType() === rapier.RigidBodyType.Dynamic) {
                        body.applyImpulseAtPoint({ x: impulse[0], y: impulse[1], z: impulse[2] }, ct, true);
                    }
                }
            }
        },
        [physics, rapier, scene],
    );

    const resolveShooterBody = useCallback((): RAPIER.RigidBody | null => {
        const actor = world.queryFirst(ActorTrait);
        const veh = actor && actor.isAlive() ? actor.targetFor(PilotLink) : undefined;
        const body = veh?.isAlive() ? veh.get(VehicleTrait)?.handle?.body : actor?.get(ActorTrait)?.handle?.body;
        return body && isLiveRapierBody(physics, body) ? body : null;
    }, [physics, world]);

    const spawnSpentCasing = useCallback(
        (shooterBody: RAPIER.RigidBody | null, shotSeed: number) => {
            const shouldEject =
                profile.ejectPayload !== null ||
                (profile.projectile === null && archetypeId !== "revolver" && ejectSocketInfo.hasSocket);
            if (!shouldEject) return;

            const [ex, ey, ez] = ejectSocketInfo.localPos;
            const sideSign = ex < -1e-4 ? -1 : 1;
            _ejectWorldPos.set(ex + sideSign * 0.028, ey + 0.012, ez).applyMatrix4(bundle.scene.matrixWorld);
            bundle.scene.getWorldQuaternion(_ejectWorldQuat);

            const phaseA = ((shotSeed * 73) & 0xff) / 255;
            const phaseB = ((shotSeed * 139 + 47) & 0xff) / 255;
            const latSpeed = 2.05 + phaseA * 0.95;
            const upSpeed = 1.45 + phaseB * 0.65;
            const backSpeed = -0.55 - phaseA * 0.45;
            _ejectVel.set(sideSign * latSpeed, upSpeed, backSpeed).applyQuaternion(_ejectWorldQuat);
            if (shooterBody) {
                const sv = shooterBody.linvel();
                _ejectVel.x += sv.x;
                _ejectVel.y += sv.y;
                _ejectVel.z += sv.z;
            }

            const slotIdx = nextCasingSlotRef.current % MAX_EJECTED_CASINGS;
            nextCasingSlotRef.current++;
            const slot = casingsRef.current[slotIdx]!;

            let body = slot.body;
            if (!body || !isLiveRapierBody(physics, body)) {
                const rbDesc = rapier.RigidBodyDesc.dynamic()
                    .setTranslation(_ejectWorldPos.x, _ejectWorldPos.y, _ejectWorldPos.z)
                    .setRotation({
                        x: _ejectWorldQuat.x,
                        y: _ejectWorldQuat.y,
                        z: _ejectWorldQuat.z,
                        w: _ejectWorldQuat.w,
                    })
                    .setLinearDamping(0.35)
                    .setAngularDamping(1.85)
                    .setCcdEnabled(true)
                    .setCanSleep(true)
                    .setUserData(CASING_RAY_EXCLUDE_USERDATA);
                body = physics.createRigidBody(rbDesc);

                const colDesc = rapier.ColliderDesc.cylinder(
                    fxResources.casingColliderHalfLenM,
                    fxResources.casingColliderRadiusM,
                )
                    .setDensity(850)
                    .setRestitution(fxResources.isPlasticHull ? 0.34 : 0.46)
                    .setFriction(0.48);
                if (fxResources.lengthAlongZ) {
                    colDesc.setRotation({ x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 });
                }
                physics.createCollider(colDesc, body);
                slot.body = body;
            } else {
                body.setTranslation(
                    { x: _ejectWorldPos.x, y: _ejectWorldPos.y, z: _ejectWorldPos.z },
                    true,
                );
                body.setRotation(
                    {
                        x: _ejectWorldQuat.x,
                        y: _ejectWorldQuat.y,
                        z: _ejectWorldQuat.z,
                        w: _ejectWorldQuat.w,
                    },
                    true,
                );
            }

            body.setLinvel({ x: _ejectVel.x, y: _ejectVel.y, z: _ejectVel.z }, true);
            body.setAngvel(
                {
                    x: (18 + phaseB * 16) * (phaseA > 0.5 ? 1 : -1),
                    y: sideSign * (12 + phaseA * 14),
                    z: -sideSign * (22 + phaseB * 14),
                },
                true,
            );
            slot.active = true;
            slot.prevVelY = _ejectVel.y;
            slot.bounces = 0;
            slot.ageS = 0;
        },
        [archetypeId, bundle, ejectSocketInfo, fxResources, physics, profile.ejectPayload, profile.projectile, rapier],
    );

    const fire = useCallback(() => {
        if (!equippedRef.current) return;
        if (
            typeof document !== "undefined" &&
            (document.documentElement.dataset.kolmoMenuOpen === "true" ||
                document.documentElement.dataset.kolmoStudioOpen === "true")
        ) {
            return;
        }
        const nowS = performance.now() / 1000;
        if (!sidearmShotReady(nowS, lastShotS.current, profile.cooldownS)) return;
        lastShotS.current = nowS;
        slideRecoverUntilS.current = nowS + 0.08;
        play.triggerWeaponRecoil();
        for (let i = 0; i < drivenSlides.length; i++) {
            drivenSlides[i]!.target = drivenSlides[i]!.fireTarget;
        }

        camera.getWorldPosition(_origin);
        camera.getWorldDirection(_dir);
        if (_dir.lengthSq() < 1e-8) _dir.set(0, 0, -1);
        else _dir.normalize();

        bundle.scene.updateMatrixWorld(true);
        _muzzle.set(muzzleLocal[0], muzzleLocal[1], muzzleLocal[2]).applyMatrix4(bundle.scene.matrixWorld);
        const shooterBody = resolveShooterBody();

        // Ballistic ordnance path (`rotary-gl` 40mm grenade & `rpg` 85mm warhead)
        if (profile.projectile) {
            const pSpec = profile.projectile;
            const slotIdx = nextProjSlotRef.current % MAX_LIVE_PROJECTILES;
            nextProjSlotRef.current++;
            const slot = projectilesRef.current[slotIdx]!;
            slot.active = true;
            slot.kind = pSpec.kind;
            slot.pos.copy(_muzzle).addScaledVector(_dir, 0.22);
            slot.vel.copy(_dir).multiplyScalar(pSpec.speedMps);
            if (pSpec.kind === "grenade") slot.vel.y += 1.6;
            slot.ageS = 0;
            slot.gravityScale = pSpec.gravityScale;
            slot.blastRadiusM = pSpec.blastRadiusM;
            slot.blastPhysicsImpulse = pSpec.blastPhysicsImpulse;
            slot.blastBreakawayNs = pSpec.blastBreakawayNs;
            slot.scorchSizeM = pSpec.scorchSizeM;
            slot.shooterBody = shooterBody;

            const mesh = projMeshRefs.current[slotIdx];
            if (mesh) {
                mesh.geometry = pSpec.kind === "rocket"
                    ? fxResources.rocketSet.projectileLod1
                    : fxResources.grenadeSet.projectileLod1;
                mesh.position.copy(slot.pos);
                _lookTarget.copy(slot.pos).add(slot.vel);
                mesh.lookAt(_lookTarget);
                mesh.visible = true;
            }
            showTracer(_muzzle, _muzzle, true);
            return;
        }

        // Hitscan / multi-pellet buckshot path (`pistol`, `revolver`, `smg`, `bolt-rifle`, `shotgun`)
        if (Math.abs(_dir.y) > 0.92) _refUp.set(1, 0, 0);
        else _refUp.set(0, 1, 0);
        _orthoU.crossVectors(_refUp, _dir).normalize();
        _orthoV.crossVectors(_dir, _orthoU).normalize();

        let primaryHitToi = -1;
        const colliderAccumBreakaway = new Map<
            RAPIER.Collider,
            { impulseNs: number; point: THREE.Vector3; normal: THREE.Vector3 }
        >();

        for (let p = 0; p < profile.pellets; p++) {
            _pelletDir.copy(_dir);
            if (profile.spreadRad > 0 && (profile.pellets > 1 || p === 0)) {
                const angle = profile.pellets > 1
                    ? (p / profile.pellets) * Math.PI * 2 + (nowS * 17.3) % (Math.PI * 2)
                    : (nowS * 31.7) % (Math.PI * 2);
                const radius = profile.pellets > 1
                    ? profile.spreadRad * (0.38 + 0.62 * ((p % 2 === 0 ? 0.65 : 1.0)))
                    : profile.spreadRad * 0.35;
                _pelletDir
                    .addScaledVector(_orthoU, Math.cos(angle) * radius)
                    .addScaledVector(_orthoV, Math.sin(angle) * radius)
                    .normalize();
            }

            const ray = aimRay(rapier, _origin.x, _origin.y, _origin.z, _pelletDir.x, _pelletDir.y, _pelletDir.z);
            const hit = physics.castRayAndGetNormal(
                ray,
                profile.rangeM,
                true,
                rapier.QueryFilterFlags.EXCLUDE_SENSORS,
                undefined,
                undefined,
                shooterBody ?? undefined,
            );

            if (!hit) continue;
            if (p === 0 || primaryHitToi < 0) primaryHitToi = hit.timeOfImpact;

            _hit.copy(_origin).addScaledVector(_pelletDir, hit.timeOfImpact);
            _hitNormal.set(hit.normal.x, hit.normal.y, hit.normal.z);
            if (_hitNormal.lengthSq() < 1e-8) _hitNormal.copy(_pelletDir).negate();
            else _hitNormal.normalize();

            const body = hit.collider.parent();
            const visualRoot = lookupPhysicsVisual(hit.collider, body) ?? scene;
            stampDecalOnSubtree(visualRoot, _hit, _hitNormal, {
                kind: "bullet",
                sizeM: profile.decalSizeM,
                depthM: profile.decalSizeM * 0.9,
                rollRad: ((p * 97 + Math.round(nowS * 1000)) & 0xff) * ((Math.PI * 2) / 256),
            });

            const prev = colliderAccumBreakaway.get(hit.collider);
            if (prev) {
                prev.impulseNs += profile.breakawayImpulseNs;
            } else {
                colliderAccumBreakaway.set(hit.collider, {
                    impulseNs: profile.breakawayImpulseNs,
                    point: _hit.clone(),
                    normal: _hitNormal.clone(),
                });
            }

            if (body && isLiveRapierBody(physics, body)) {
                const impulse: [number, number, number] = [
                    _pelletDir.x * profile.kickImpulse,
                    _pelletDir.y * profile.kickImpulse,
                    _pelletDir.z * profile.kickImpulse,
                ];
                const broke = strikeBreakableJunk(body.handle, impulse);
                if (!broke && body.bodyType() === rapier.RigidBodyType.Dynamic) {
                    body.applyImpulseAtPoint({ x: impulse[0], y: impulse[1], z: impulse[2] }, _hit, true);
                }
            }
        }

        for (const [col, acc] of colliderAccumBreakaway) {
            strikePiece(col,acc.impulseNs);
            notifyPhysicsImpact(col, col.parent(), acc.point, acc.normal, acc.impulseNs);
        }

        if (primaryHitToi >= 0) {
            _hit.copy(_origin).addScaledVector(_dir, primaryHitToi);
            showTracer(_muzzle, _hit);
        } else {
            _hit.copy(_muzzle).addScaledVector(_dir, MISS_TRACER_M);
            showTracer(_muzzle, _hit);
        }
        spawnSpentCasing(shooterBody, Math.round(nowS * 1000) + nextCasingSlotRef.current);
    }, [bundle, camera, drivenSlides, fxResources, muzzleLocal, physics, play, profile, rapier, resolveShooterBody, scene, showTracer, spawnSpentCasing]);

    useEffect(() => {
        if (!equipped) {
            triggerHeldRef.current = false;
            return;
        }
        const onPointerDown = (e: PointerEvent): void => {
            if (e.button !== 0 || e.pointerType === "touch" || typingTarget()) return;
            const lock = document.pointerLockElement;
            if (!lock || !(lock === gl.domElement || lock.contains(gl.domElement))) return;
            triggerHeldRef.current = true;
            fire();
        };
        const clearHold = (): void => {
            triggerHeldRef.current = false;
        };
        let prevFire = Boolean(useButtonStore.getState().buttons.fire);
        const unsub = useButtonStore.subscribe((st) => {
            const next = Boolean(st.buttons.fire);
            triggerHeldRef.current = next;
            if (next && !prevFire) fire();
            prevFire = next;
        });
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("pointerup", clearHold);
        document.addEventListener("pointercancel", clearHold);
        window.addEventListener("blur", clearHold);
        return () => {
            triggerHeldRef.current = false;
            unsub();
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("pointerup", clearHold);
            document.removeEventListener("pointercancel", clearHold);
            window.removeEventListener("blur", clearHold);
        };
    }, [fire, gl, equipped]);

    useFrame((_, rawDt) => {
        const dt = Math.min(Math.max(rawDt, 0), 0.05);
        const nowS = performance.now() / 1000;
        gripHolder.visible = equipped;

        if (equipped && profile.autoFire && triggerHeldRef.current && sidearmShotReady(nowS, lastShotS.current, profile.cooldownS)) {
            fire();
        }

        if (nowS >= slideRecoverUntilS.current) {
            for (let i = 0; i < drivenSlides.length; i++) {
                drivenSlides[i]!.target = 0;
            }
        }
        const lerpAlpha = 1 - Math.exp(-dt * 36);
        for (let i = 0; i < drivenSlides.length; i++) {
            const dj = drivenSlides[i]!;
            dj.current += (dj.target - dj.current) * lerpAlpha;
            if (Math.abs(dj.current - dj.target) < 1e-5) dj.current = dj.target;
            _slideAxis.copy(dj.axis).multiplyScalar(dj.current);
            dj.object.position.copy(dj.basePos).add(_slideAxis);
        }

        // Step active ballistic grenades & rockets
        if (dt > 0) {
            const projs = projectilesRef.current;
            for (let i = 0; i < projs.length; i++) {
                const proj = projs[i]!;
                if (!proj.active) continue;
                proj.ageS += dt;
                proj.vel.y -= GRAVITY_MPS2 * proj.gravityScale * dt;

                _stepVec.copy(proj.vel).multiplyScalar(dt);
                const stepLen = _stepVec.length();
                if (stepLen > 1e-6) {
                    _pelletDir.copy(_stepVec).multiplyScalar(1 / stepLen);
                    const excludeBody = proj.ageS < 0.14 && proj.shooterBody && isLiveRapierBody(physics, proj.shooterBody)
                        ? proj.shooterBody
                        : undefined;
                    const ray = aimRay(rapier, proj.pos.x, proj.pos.y, proj.pos.z, _pelletDir.x, _pelletDir.y, _pelletDir.z);
                    const hit = physics.castRayAndGetNormal(
                        ray,
                        stepLen,
                        true,
                        rapier.QueryFilterFlags.EXCLUDE_SENSORS,
                        undefined,
                        undefined,
                        excludeBody,
                    );
                    if (hit) {
                        _hit.copy(proj.pos).addScaledVector(_pelletDir, hit.timeOfImpact);
                        _hitNormal.set(hit.normal.x, hit.normal.y, hit.normal.z);
                        if (_hitNormal.lengthSq() < 1e-8) _hitNormal.set(0, 1, 0);
                        else _hitNormal.normalize();
                        proj.active = false;
                        const mesh = projMeshRefs.current[i];
                        if (mesh) mesh.visible = false;
                        detonateBlast(
                            _hit,
                            _hitNormal,
                            hit.collider,
                            proj.blastRadiusM,
                            proj.blastPhysicsImpulse,
                            proj.blastBreakawayNs,
                            proj.scorchSizeM,
                        );
                        continue;
                    }
                }

                _nextPos.copy(proj.pos).add(_stepVec);
                proj.pos.copy(_nextPos);
                if (proj.ageS >= 5.5) {
                    proj.active = false;
                    const mesh = projMeshRefs.current[i];
                    if (mesh) mesh.visible = false;
                    _hitNormal.set(0, 1, 0);
                    detonateBlast(
                        proj.pos,
                        _hitNormal,
                        null,
                        proj.blastRadiusM,
                        proj.blastPhysicsImpulse,
                        proj.blastBreakawayNs,
                        proj.scorchSizeM,
                    );
                    continue;
                }
                const mesh = projMeshRefs.current[i];
                if (mesh) {
                    mesh.position.copy(proj.pos);
                    _lookTarget.copy(proj.pos).add(proj.vel);
                    mesh.lookAt(_lookTarget);
                }
            }
        }

        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if ((tracer?.visible || flash?.visible) && nowS >= tracerUntilS.current) {
            if (tracer) tracer.visible = false;
            if (flash) flash.visible = false;
            muzzleLight.intensity = 0;
        }

        const blastMesh = blastMeshRef.current;
        if (blastMesh?.visible) {
            const rem = blastUntilS.current - nowS;
            if (rem <= 0) {
                blastMesh.visible = false;
            } else {
                const progress = 1 - rem / BLAST_FLASH_LIFE_S;
                blastMesh.scale.setScalar(0.35 + progress * blastMaxRadiusRef.current);
                fxResources.blastMat.opacity = 0.78 * (1 - progress);
            }
        }

        // Sync up to 200 physical spent casings into 3 distance-LOD InstancedMeshes (20-gon / 6-gon / 3-gon)
        const lod0 = casingLod0Ref.current;
        const lod1 = casingLod1Ref.current;
        const lod2 = casingLod2Ref.current;
        if (lod0 && lod1 && lod2) {
            camera.getWorldPosition(_camWorldPos);
            const slots = casingsRef.current;
            let n0 = 0;
            let n1 = 0;
            let n2 = 0;
            for (let i = 0; i < slots.length; i++) {
                const slot = slots[i]!;
                if (!slot.active || !slot.body) continue;
                if (!isLiveRapierBody(physics, slot.body)) {
                    slot.active = false;
                    slot.body = null;
                    continue;
                }
                if (dt > 0) {
                    slot.ageS += dt;
                    if (!slot.body.isSleeping()) {
                        const lv = slot.body.linvel();
                        if (
                            slot.ageS > 0.03 &&
                            slot.ageS < 3.0 &&
                            slot.bounces < 4 &&
                            slot.prevVelY < -0.55 &&
                            lv.y > slot.prevVelY + 0.45
                        ) {
                            slot.bounces++;
                            playCasingTink(Math.abs(slot.prevVelY), fxResources.isPlasticHull);
                        }
                        slot.prevVelY = lv.y;
                    }
                }
                const tr = slot.body.translation();
                if (tr.y < -128) {
                    physics.removeRigidBody(slot.body);
                    slot.body = null;
                    slot.active = false;
                    continue;
                }
                const rot = slot.body.rotation();
                _casingPos.set(tr.x, tr.y, tr.z);
                _casingQuat.set(rot.x, rot.y, rot.z, rot.w);
                _casingMat4.compose(_casingPos, _casingQuat, _casingUnitScale);

                const distSq = _casingPos.distanceToSquared(_camWorldPos);
                if (distSq < CASING_LOD1_DIST_SQ) {
                    lod0.setMatrixAt(n0++, _casingMat4);
                } else if (distSq < CASING_LOD2_DIST_SQ) {
                    lod1.setMatrixAt(n1++, _casingMat4);
                } else {
                    lod2.setMatrixAt(n2++, _casingMat4);
                }
            }

            const totalActive = n0 + n1 + n2;
            if (totalActive > 0 || hadVisibleCasingsRef.current) {
                lod0.count = n0;
                lod1.count = n1;
                lod2.count = n2;
                lod0.visible = n0 > 0;
                lod1.visible = n1 > 0;
                lod2.visible = n2 > 0;
                if (n0 > 0) lod0.instanceMatrix.needsUpdate = true;
                if (n1 > 0) lod1.instanceMatrix.needsUpdate = true;
                if (n2 > 0) lod2.instanceMatrix.needsUpdate = true;
                hadVisibleCasingsRef.current = totalActive > 0;
            }
        }
    });

    return (
        <group>
            <mesh
                ref={flashRef}
                geometry={fxResources.flashGeo}
                material={fxResources.flashMat}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            <mesh
                ref={tracerRef}
                geometry={fxResources.tracerGeo}
                material={fxResources.tracerMat}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            <mesh
                ref={blastMeshRef}
                geometry={fxResources.blastGeo}
                material={fxResources.blastMat}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            {Array.from({ length: MAX_LIVE_PROJECTILES }, (_, idx) => (
                <mesh
                    key={idx}
                    ref={(el) => {
                        projMeshRefs.current[idx] = el;
                    }}
                    geometry={fxResources.grenadeSet.projectileLod1}
                    material={fxResources.ordnanceMat}
                    dispose={null}
                    visible={false}
                    frustumCulled={false}
                />
            ))}
            <instancedMesh
                ref={casingLod0Ref}
                args={[fxResources.casingSet.casingLod0, fxResources.casingMat, MAX_EJECTED_CASINGS]}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            <instancedMesh
                ref={casingLod1Ref}
                args={[fxResources.casingSet.casingLod1, fxResources.casingMat, MAX_EJECTED_CASINGS]}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            <instancedMesh
                ref={casingLod2Ref}
                args={[fxResources.casingSet.casingLod2, fxResources.casingMat, MAX_EJECTED_CASINGS]}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
        </group>
    );
}

function ClonedFirearm(props: Omit<FirearmProps, "src" | "bundle"> & { readonly raw: KolmoAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedFirearm {...rest} bundle={bundle} />;
}

function LoadedFirearm({ src, ...rest }: Omit<FirearmProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
    return <MountedFirearm {...rest} bundle={bundle} />;
}

function DefaultFirearm(props: Omit<FirearmProps, "src" | "bundle">): React.JSX.Element {
    const world = useWorld();
    const slot = useTrait(world, HandheldSlotTrait);
    const id = slot?.armory ?? props.initialArchetype ?? "pistol";
    const defaultRaw = useMemo(() => getWorkshopArchetype("firearms/"+id).build(), [id]);
    useStrictModeDispose(defaultRaw, b => disposeKhrBundle(b, { disposeTemplate: true }));
    return <ClonedFirearm key={id} {...props} initialArchetype={inferArchetypeFromBundle(defaultRaw)} raw={defaultRaw} />;
}

/**
 * Articulated `src/firearms/` CAD weapon mounted on `Socket_Hand_R`.
 * Supports hitscan small arms, 8-pellet buckshot spread, and ballistic 40mm/85mm explosive launchers,
 * stamping damage decals and triggering KHR vehicle unlatch/breakaway and `<BreakableJunk>` fracture.
 */
export function Firearm(props: FirearmProps): React.JSX.Element {
    usePlay();
    if (props.bundle) {
        const { bundle, src: _src, ...rest } = props;
        return <ClonedFirearm {...rest} raw={bundle} />;
    }
    if (props.src) {
        const { src, bundle: _bundle, ...rest } = props;
        return (
            <KolmoAssetBoundary>
                <LoadedFirearm {...rest} src={src} />
            </KolmoAssetBoundary>
        );
    }
    const { src: _src, bundle: _bundle, ...rest } = props;
    return <DefaultFirearm {...rest} />;
}
