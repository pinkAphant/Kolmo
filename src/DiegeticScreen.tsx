import React, { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { createPortal } from "@react-three/fiber";
import { Container } from "@react-three/uikit";
import type { KhrAssetBundle, KhrSocketPose } from "@khr3/core";
import { ECCTRL_EXCLUDE_RAY_USERDATA } from "./shatter.ts";
import { readScreenSocketSizeM } from "./screens/compiler.ts";

export interface DiegeticScreenProps {
    /** Mounted `[1, 1, 1]` SI `KhrAssetBundle` containing `Socket_Screen` (or indexed `Socket_Screen_0`, etc.). */
    readonly bundle: KhrAssetBundle;
    /** Canonical socket name in `bundle.socketPoses` (`default: "Socket_Screen"`). */
    readonly socketName?: string;
    /** Logical UI pixels per SI metre (`default: 256`, yielding `pixelSize = 1 / pixelDensity`). */
    readonly pixelDensity?: number;
    /** Explicit `[widthM, heightM]` override in SI metres if the socket node lacks `userData.screenSizeM`. */
    readonly screenSizeM?: readonly [number, number];
    /** Outward local `+Z` offset in SI metres preventing glass z-fighting (`default: 0.0015`). */
    readonly normalOffsetM?: number;
    /** Whether to portal directly onto the live `socketName` `Object3D` inside `bundle.scene` (`default: false`). */
    readonly attachToSceneNode?: boolean;
    /** Optional background fill color for the screen root (`default: "#070b12"`). */
    readonly backgroundColor?: string;
    /** Optional pointer interactivity (`default: "none"` for passive telemetry displays). */
    readonly pointerEvents?: "auto" | "none" | "listener";
    readonly children?: ReactNode;
}

/**
 * Thin R3F binder `<DiegeticScreen bundle={...} socketName="Socket_Screen" pixelDensity={256}>`:
 * - Reads `bundle.socketPoses[socketName]` and `screenSizeM` (`[widthM, heightM]`) from the typed socket node,
 * - Anchors a `[1, 1, 1]` group at `pose.position` / `pose.quaternion` offset `+0.0015 m` along local `+Z` (zero z-fighting),
 * - Mounts `@react-three/uikit` `<Container sizeX={widthM} sizeY={heightM} pixelSize={1 / pixelDensity}>` driven directly
 *   by `@preact/signals-core` signals with zero per-frame React re-renders.
 */
export function DiegeticScreen({
    bundle,
    socketName = "Socket_Screen",
    pixelDensity = 256,
    screenSizeM: explicitSizeM,
    normalOffsetM = 0.0015,
    attachToSceneNode = false,
    backgroundColor = "#070b12",
    pointerEvents = "none",
    children,
}: DiegeticScreenProps): React.JSX.Element | null {
    const pose: KhrSocketPose | undefined = bundle.socketPoses[socketName];
    const socketNode = useMemo(() => bundle.scene.getObjectByName(socketName) ?? null, [bundle, socketName]);

    const resolvedSizeM = useMemo<[number, number] | null>(() => {
        if (explicitSizeM && explicitSizeM[0] > 0 && explicitSizeM[1] > 0) {
            return [explicitSizeM[0], explicitSizeM[1]];
        }
        return readScreenSocketSizeM(bundle.scene, socketName);
    }, [bundle, explicitSizeM, socketName]);

    const anchorTransform = useMemo(() => {
        if (!pose) return null;
        const q = new THREE.Quaternion(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]).normalize();
        const n = new THREE.Vector3(0, 0, normalOffsetM).applyQuaternion(q);
        return {
            position: [pose.position[0] + n.x, pose.position[1] + n.y, pose.position[2] + n.z] as [number, number, number],
            quaternion: [q.x, q.y, q.z, q.w] as [number, number, number, number],
        };
    }, [pose, normalOffsetM]);

    const groupRef = useRef<THREE.Group | null>(null);
    useLayoutEffect(() => {
        if (groupRef.current) {
            groupRef.current.scale.set(1, 1, 1);
        }
    }, []);

    if (!pose || !resolvedSizeM || !anchorTransform) {
        return null;
    }

    const [widthM, heightM] = resolvedSizeM;
    const pixelSize = 1 / Math.max(16, pixelDensity);

    const screenContent = (
        <Container
            sizeX={widthM}
            sizeY={heightM}
            pixelSize={pixelSize}
            anchorX="center"
            anchorY="center"
            flexDirection="column"
            justifyContent="space-between"
            overflow="hidden"
            backgroundColor={backgroundColor}
            pointerEvents={pointerEvents}
        >
            {children}
        </Container>
    );

    if (attachToSceneNode && socketNode) {
        return createPortal(
            <group
                ref={groupRef}
                name={`${socketName}_DiegeticMount`}
                position={[0, 0, normalOffsetM]}
                userData={ECCTRL_EXCLUDE_RAY_USERDATA}
            >
                {screenContent}
            </group>,
            socketNode,
        ) as unknown as React.JSX.Element;
    }

    return (
        <group
            ref={groupRef}
            name={`${socketName}_DiegeticMount`}
            position={anchorTransform.position}
            quaternion={anchorTransform.quaternion}
            userData={ECCTRL_EXCLUDE_RAY_USERDATA}
        >
            {screenContent}
        </group>
    );
}
