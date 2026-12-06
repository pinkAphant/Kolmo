import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useKhrGlb } from "@khr3/core";
import type { HeldItemHandle, HeldItemProps } from "@khr3/body/react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import { type World } from "koota";
import { usePilotSession, useWorld } from "./ecs/index.js";
import { ACTOR_GROUND_CLEARANCE } from "./Actor.js";
import { Vehicle } from "./Vehicle.js";
import { Prop } from "./Prop.js";
import { ToolgunTrait, typingTarget, useClonedKhrBundle, usePlay } from "./playContext.js";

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

interface SpawnedAsset {
    readonly key: string;
    readonly asset: KolmoArmedAsset;
    readonly position: [number, number, number];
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

function spawnPoint(actorRef: React.RefObject<EcctrlHandle | null>, camera?: THREE.Camera): [number, number, number] {
    const actor = actorRef.current;
    if (!actor) return [0, 1.4, 0];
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
    return [
        actor.currPos.x + spawnForward.x * 4,
        actor.currPos.y - ACTOR_GROUND_CLEARANCE + 0.05,
        actor.currPos.z + spawnForward.z * 4,
    ];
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
}

export function Toolgun({ src, actorRef, defaultArmedAsset }: ToolgunProps): React.JSX.Element {
    usePlay();
    const world = useWorld();
    const { gl, camera } = useThree();
    const [spawned, setSpawned] = useState<readonly SpawnedAsset[]>([]);
    const serial = useRef(0);
    const assetRef = useRef(defaultArmedAsset);
    assetRef.current = defaultArmedAsset;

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
            const n = serial.current + 1;
            serial.current = n;
            setSpawned((prev) => [
                ...prev,
                {
                    key: `${asset.id}-${n}`,
                    asset,
                    position: spawnPoint(actorRef, camera),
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
    }, [actorRef, gl, camera]);

    return (
        <>
            {src ? (
                <React.Suspense fallback={null}>
                    <ToolgunHeldItem src={src} actorRef={actorRef} />
                </React.Suspense>
            ) : null}
            {spawned.map((item) =>
                item.asset.kind === "vehicle" ? (
                    <Vehicle
                        key={item.key}
                        id={item.key}
                        label={item.asset.name}
                        src={item.asset.src}
                        position={item.position}
                    />
                ) : (
                    <Prop key={item.key} id={item.key} src={item.asset.src} position={item.position} />
                ),
            )}
        </>
    );
}
