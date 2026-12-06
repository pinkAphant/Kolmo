import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { isLiveRapierBody, useKhrGlb } from "@khr3/core";
import type { HeldItemHandle, HeldItemProps } from "@khr3/body/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import { type World } from "koota";
import { usePilotSession, useWorld } from "./ecs/index.js";
import { ACTOR_GROUND_CLEARANCE } from "./Actor.js";
import { Vehicle } from "./Vehicle.js";
import { Prop } from "./Prop.js";
import { KolmoAssetBoundary, ToolgunTrait, typingTarget, useClonedKhrBundle, usePlay } from "./playContext.js";

const LazyHeldItem = React.lazy(async () => {
    const mod = await import("@khr3/body/react");
    return { default: mod.HeldItem as React.ComponentType<HeldItemProps> };
});

export interface KolmoArmedAsset {
    readonly id: string;
    readonly name: string;
    readonly src: string;
    readonly kind: "vehicle" | "prop";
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
const _ghostQuat = new THREE.Quaternion();
const _sampleGroundPoint: [number, number, number] = [0, 0, 0];
const _sampleGroundNormal: [number, number, number] = [0, 1, 0];
const _sampleForwardXZ: [number, number, number] = [0, 0, 1];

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

    // PlaneGeometry lies in local XY: map +X -> -e_x, +Y (4.2 m length) -> +e_z, +Z (normal) -> +e_y (det = +1).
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

function ToolgunHeldItem({
    src,
    actorRef,
}: {
    readonly src: string;
    readonly actorRef: React.RefObject<EcctrlHandle | null>;
}): React.JSX.Element {
    const play = usePlay();
    const { gl } = useThree();
    const raw = useKhrGlb(src);
    const bundle = useClonedKhrBundle(raw);
    const heldRef = useRef<HeldItemHandle | null>(null);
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
    const flashTimerRef = useRef(0);
    const session = usePilotSession();

    const drivenJoints = useMemo(
        () =>
            bundle.bodies
                .filter((b) => b.joint && b.joint.kind !== "fixed" && b.joint.drive?.stiffness !== undefined)
                .map((b) => {
                    const lim = b.joint!.limits;
                    const fireTarget = lim ? (Math.abs(lim[0]) >= Math.abs(lim[1]) ? lim[0] : lim[1]) : -0.05;
                    return { nodeName: b.nodeName, fireTarget };
                }),
        [bundle],
    );

    const muzzlePos = useMemo<[number, number, number]>(() => {
        const s = bundle.sockets.Socket_Muzzle ?? bundle.sockets.muzzle;
        return s ? [s[0], s[1], s[2]] : [0, 0.04, 0.22];
    }, [bundle]);

    useLayoutEffect(() => {
        muzzleLight.position.set(muzzlePos[0], muzzlePos[1], muzzlePos[2]);
        bundle.scene.add(muzzleLight);
        return () => {
            bundle.scene.remove(muzzleLight);
            muzzleLight.dispose();
        };
    }, [bundle, muzzleLight, muzzlePos]);

    useEffect(() => {
        if (session.mode !== "foot") return;
        let releaseTimer = 0;
        const onPointerDown = (e: PointerEvent): void => {
            if (e.button !== 0 || typingTarget()) return;
            play.triggerWeaponRecoil();
            flashTimerRef.current = 0.055;
            muzzleLight.intensity = 18;
            const handle = heldRef.current;
            if (handle && drivenJoints.length > 0) {
                for (let i = 0; i < drivenJoints.length; i++) {
                    const j = drivenJoints[i]!;
                    handle.setJointTarget(j.nodeName, j.fireTarget);
                }
                window.clearTimeout(releaseTimer);
                releaseTimer = window.setTimeout(() => {
                    const h = heldRef.current;
                    if (!h) return;
                    for (let i = 0; i < drivenJoints.length; i++) {
                        h.setJointTarget(drivenJoints[i]!.nodeName, 0);
                    }
                }, 85);
            }
        };
        gl.domElement.addEventListener("pointerdown", onPointerDown);
        return () => {
            window.clearTimeout(releaseTimer);
            gl.domElement.removeEventListener("pointerdown", onPointerDown);
        };
    }, [gl, play, session.mode, drivenJoints, muzzleLight]);

    useFrame((_, rawDt) => {
        const dt = Math.min(Math.max(rawDt, 0), 0.05);
        if (flashTimerRef.current > 0) {
            flashTimerRef.current = Math.max(0, flashTimerRef.current - dt);
            if (flashTimerRef.current === 0) muzzleLight.intensity = 0;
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

    const activeSocket = session.perspective === "fps" ? play.getViewModelSocket("Socket_Hand_R") : tpsSocket;
    useEffect(() => {
        bundle.scene.visible = session.mode === "foot";
    }, [bundle, session.mode]);

    return (
        <>
            <primitive
                object={tpsSocket}
                visible={session.mode === "foot" && session.perspective !== "fps"}
                dispose={null}
            />
            <LazyHeldItem
                ref={heldRef}
                bundle={bundle}
                socket="Socket_Hand_R"
                parentSocketObject={activeSocket}
            />
        </>
    );
}

export interface ToolgunProps {
    readonly src?: string;
    readonly actorRef: React.RefObject<EcctrlHandle | null>;
    readonly defaultArmedAsset: KolmoArmedAsset;
    /** Show a `#38bdf8` `0.20`-opacity ghost snap preview pad on foot (`default: true`). */
    readonly ghostPreview?: boolean;
}

const NOOP_RAYCAST = (): null => null;

export function Toolgun({ src, actorRef, defaultArmedAsset, ghostPreview = true }: ToolgunProps): React.JSX.Element {
    usePlay();
    const world = useWorld();
    const session = usePilotSession();
    const { gl, camera } = useThree();
    const { rapier, world: rapierWorld } = useRapier();
    const [spawned, setSpawned] = useState<readonly SpawnedAsset[]>([]);
    const serial = useRef(0);
    const assetRef = useRef(defaultArmedAsset);
    assetRef.current = defaultArmedAsset;
    const ghostRef = useRef<THREE.Mesh | null>(null);
    const ghostPoseRef = useRef<ToolgunSnapPose>({
        spawnPosition: [0, 0, 0],
        spawnQuaternion: [0, 0, 0, 1],
        ghostPosition: [0, 0, 0],
        ghostQuaternion: [0, 0, 0, 1],
    });

    useFrame(() => {
        const g = ghostRef.current;
        if (!g || !ghostPreview || session.mode !== "foot") return;
        const snap = sampleToolgunGround(actorRef, camera, rapier, rapierWorld, assetRef.current.kind, ghostPoseRef.current);
        g.position.set(snap.ghostPosition[0], snap.ghostPosition[1], snap.ghostPosition[2]);
        g.quaternion.set(snap.ghostQuaternion[0], snap.ghostQuaternion[1], snap.ghostQuaternion[2], snap.ghostQuaternion[3]);
    });

    useEffect(() => {
        setToolgunArmedName(world, defaultArmedAsset.name);
        return () => {
            if (world.has(ToolgunTrait) && world.get(ToolgunTrait)?.armedName === defaultArmedAsset.name) {
                setToolgunArmedName(world, "");
            }
        };
    }, [world, defaultArmedAsset.name]);

    useEffect(() => {
        const place = (): void => {
            if (typingTarget()) return;
            const asset = assetRef.current;
            const snap = sampleToolgunGround(actorRef, camera, rapier, rapierWorld, asset.kind);
            const n = serial.current + 1;
            serial.current = n;
            setSpawned((prev) => [
                ...prev,
                {
                    key: `${asset.id}-${n}`,
                    asset,
                    position: snap.spawnPosition,
                    quaternion: snap.spawnQuaternion,
                },
            ]);
        };
        const onKey = (event: KeyboardEvent): void => {
            if (event.code === "KeyT" && !event.repeat) place();
        };
        const onPointer = (event: PointerEvent): void => {
            if (event.button === 2) place();
        };
        const onContext = (event: MouseEvent): void => {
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
    }, [actorRef, gl, camera, rapier, rapierWorld]);

    const isVehGhost = defaultArmedAsset.kind === "vehicle";
    return (
        <>
            {ghostPreview ? (
                <mesh
                    ref={ghostRef}
                    name="Kolmo_GhostSnapPreview"
                    visible={session.mode === "foot"}
                    raycast={NOOP_RAYCAST}
                >
                    <planeGeometry args={isVehGhost ? [1.85, 4.2] : [1.4, 1.4]} />
                    <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} side={THREE.DoubleSide} />
                </mesh>
            ) : null}
            {src ? (
                <KolmoAssetBoundary>
                    <ToolgunHeldItem src={src} actorRef={actorRef} />
                </KolmoAssetBoundary>
            ) : null}
            {spawned.map((item) =>
                item.asset.kind === "vehicle" ? (
                    <Vehicle
                        key={item.key}
                        id={item.key}
                        label={item.asset.name}
                        src={item.asset.src}
                        position={item.position}
                        quaternion={item.quaternion}
                    />
                ) : (
                    <Prop
                        key={item.key}
                        id={item.key}
                        src={item.asset.src}
                        position={item.position}
                        quaternion={item.quaternion}
                    />
                ),
            )}
        </>
    );
}
