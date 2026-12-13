import React, { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { createPortal, useFrame } from "@react-three/fiber";
import { Container, Svg, Text } from "@react-three/uikit";
import { computed, signal, type ReadonlySignal } from "@preact/signals-core";
import type { KhrAssetBundle, KhrSocketPose } from "@khr3/core";
import { ECCTRL_EXCLUDE_RAY_USERDATA } from "./shatter.ts";
import {
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
} from "./screens/compiler.ts";

export interface DiegeticScreenProps {
    /** Mounted `[1, 1, 1]` SI `KhrAssetBundle` containing `Socket_Screen` (or indexed `Socket_Screen_0`, etc.). */
    readonly bundle: KhrAssetBundle;
    /** Canonical socket name in `bundle.socketPoses` (`default: "Socket_Screen"`). */
    readonly socketName?: string;
    /** Display technology preset (`default`: socket's authored `screenTech` or `"rgb-lcd"`). */
    readonly tech?: ScreenDisplayTech;
    /** Logical UI pixels per SI metre (`default: 256`, yielding `pixelSize = 1 / pixelDensity`). */
    readonly pixelDensity?: number;
    /** Explicit `[widthM, heightM]` override in SI metres if the socket node lacks `userData.screenSizeM`. */
    readonly screenSizeM?: readonly [number, number];
    /** Outward local `+Z` offset in SI metres preventing glass z-fighting (`default: 0.0015`). */
    readonly normalOffsetM?: number;
    /** Whether to portal directly onto the live `socketName` `Object3D` inside `bundle.scene` (`default: false`). */
    readonly attachToSceneNode?: boolean;
    /** Optional background fill color override for the screen root. */
    readonly backgroundColor?: string;
    /** Optional pointer interactivity (`default: "none"` for passive telemetry displays). */
    readonly pointerEvents?: "auto" | "none" | "listener";
    readonly children?: ReactNode;
}

const TECH_BACKGROUNDS: Record<ScreenDisplayTech, string> = {
    "rgb-crt": "#050a0e",
    "rgb-lcd": "#070b12",
    vfd: "#041214",
    "led-marquee": "#0c0705",
    "mono-lcd": "#9bbc0f",
};

/**
 * Thin R3F binder `<DiegeticScreen bundle={...} tech="vfd" socketName="Socket_Screen" pixelDensity={256}>`:
 * - Reads `bundle.socketPoses[socketName]` and `screenSizeM` (`[widthM, heightM]`) from the typed socket node,
 * - Anchors a `[1, 1, 1]` group at `pose.position` / `pose.quaternion` offset `+0.0015 m` along local `+Z` (zero z-fighting),
 * - Mounts `@react-three/uikit` `<Container sizeX={widthM} sizeY={heightM} pixelSize={1 / pixelDensity}>` driven directly
 *   by `@preact/signals-core` signals with zero per-frame React re-renders and zero extra WebGL render targets.
 */
export function DiegeticScreen({
    bundle,
    socketName = "Socket_Screen",
    tech: explicitTech,
    pixelDensity = 256,
    screenSizeM: explicitSizeM,
    normalOffsetM = 0.0015,
    attachToSceneNode = false,
    backgroundColor,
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

    const resolvedTech: ScreenDisplayTech = useMemo(
        () => explicitTech ?? readScreenSocketTech(bundle.scene, socketName) ?? "rgb-lcd",
        [bundle, explicitTech, socketName],
    );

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
    const resolvedBg = backgroundColor ?? TECH_BACKGROUNDS[resolvedTech];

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
            backgroundColor={resolvedBg}
            borderWidth={resolvedTech === "rgb-crt" ? 2 : 0}
            borderColor={resolvedTech === "rgb-crt" ? "#162432" : undefined}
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

// ---------------------------------------------------------------------------
// Diegetic UIKit Presets (pure @react-three/uikit + @preact/signals-core)
// ---------------------------------------------------------------------------

function isSignalLike<T>(v: T | ReadonlySignal<T>): v is ReadonlySignal<T> {
    return typeof v === "object" && v !== null && "value" in v;
}

export interface VfdReadoutProps {
    /** Main 7/14-segment VFD readout text or signal (e.g. `"12:45"` or `"FM 104.3"`). */
    readonly text: string | ReadonlySignal<string>;
    /** Secondary status label (e.g. `"STEREO"`, `"DEFROST"`, `"TRACK 04"`). */
    readonly label?: string | ReadonlySignal<string>;
    /** Optional 4-bar concentric volume / power arc level in `[0, 1]`. */
    readonly level?: number | ReadonlySignal<number>;
    /** Ghost segment placeholder string rendered at `0.08` opacity behind active digits (`default: "88888888"`). */
    readonly ghostMask?: string;
    /** VFD phosphor color (`default: "#2ef2d6"` cyan-green vacuum fluorescent). */
    readonly color?: string;
    /** Font size in logical UI pixels (`default: 26`). */
    readonly fontSize?: number;
}

const VOLUME_ARC_PATHS = [
    "M 10 26 A 6 6 0 0 1 10 14",
    "M 14 29 A 10 10 0 0 1 14 11",
    "M 18 32 A 14 14 0 0 1 18 8",
    "M 22 35 A 18 18 0 0 1 22 5",
] as const;

/**
 * Vacuum Fluorescent Display (`<VfdReadout>`):
 * 7/14-segment cyan-green readout with `0.08` opacity unlit ghost segments + 4-bar concentric volume arc `<Svg>`.
 */
export function VfdReadout({
    text,
    label = "VFD",
    level = 0.75,
    ghostMask = "88888888",
    color = "#2ef2d6",
    fontSize = 26,
}: VfdReadoutProps): React.JSX.Element {
    const fallbackLevelSig = useMemo(() => signal(typeof level === "number" ? level : 0.75), []);
    if (typeof level === "number" && fallbackLevelSig.value !== level) {
        fallbackLevelSig.value = level;
    }
    const levelSig = isSignalLike(level) ? level : fallbackLevelSig;
    const barOpacities = useMemo(
        () =>
            VOLUME_ARC_PATHS.map((_, idx) =>
                computed(() => (levelSig.value >= (idx + 1) * 0.25 - 0.05 ? 1 : 0.08)),
            ),
        [levelSig],
    );

    const svgSources = useMemo(
        () =>
            VOLUME_ARC_PATHS.map(
                (d) =>
                    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round"/></svg>`,
            ),
        [color],
    );

    return (
        <Container
            width="100%"
            height="100%"
            flexDirection="row"
            alignItems="center"
            justifyContent="space-between"
            padding={8}
            backgroundColor="#041214"
        >
            <Container flexDirection="column" justifyContent="center" flexGrow={1}>
                <Text fontSize={Math.max(8, Math.round(fontSize * 0.38))} color={color} opacity={0.75}>
                    {label}
                </Text>
                <Container positionType="relative" alignItems="flex-start" justifyContent="center">
                    <Text fontSize={fontSize} color={color} opacity={0.08}>
                        {ghostMask}
                    </Text>
                    <Container positionType="absolute" positionLeft={0} positionTop={0}>
                        <Text fontSize={fontSize} color={color}>
                            {text}
                        </Text>
                    </Container>
                </Container>
            </Container>
            <Container positionType="relative" width={36} height={36} flexShrink={0}>
                {svgSources.map((src, i) => (
                    <Container key={i} positionType="absolute" positionLeft={0} positionTop={0} width={36} height={36}>
                        <Svg src={src} width={36} height={36} opacity={barOpacities[i]} />
                    </Container>
                ))}
            </Container>
        </Container>
    );
}

export interface LedMarqueeProps {
    /** Ticker message text or signal. */
    readonly text: string | ReadonlySignal<string>;
    /** LED phosphor color (`default: "#ff7a18"` amber). */
    readonly color?: string;
    /** Horizontal scroll speed in characters per second (`default: 0` static; `> 0` scrolls via `useFrame` signal). */
    readonly scrollCharsPerSec?: number;
    /** Visible character window width when scrolling (`default: 24`). */
    readonly windowChars?: number;
    /** Font size in logical UI pixels (`default: 24`). */
    readonly fontSize?: number;
}

/**
 * Dot-matrix LED marquee ticker (`<LedMarquee>`):
 * Scrolls via `useFrame` mutating a `@preact/signals-core` signal — zero React state churn.
 */
export function LedMarquee({
    text,
    color = "#ff7a18",
    scrollCharsPerSec = 0,
    windowChars = 24,
    fontSize = 24,
}: LedMarqueeProps): React.JSX.Element {
    const offsetSig = useMemo(() => signal(0), []);
    const accumRef = useRef(0);
    const scrollSpeedRef = useRef(scrollCharsPerSec);
    scrollSpeedRef.current = scrollCharsPerSec;

    useFrame((_, delta) => {
        const speed = scrollSpeedRef.current;
        if (speed <= 0) return;
        accumRef.current += Math.min(delta, 0.1) * speed;
        const nextOffset = Math.floor(accumRef.current);
        if (nextOffset !== offsetSig.value) {
            offsetSig.value = nextOffset;
        }
    });

    const displaySig = useMemo(
        () =>
            computed(() => {
                const raw = isSignalLike(text) ? text.value : text;
                if (scrollCharsPerSec <= 0 || raw.length <= windowChars) return raw;
                const padded = `${raw}   •   `;
                const len = padded.length;
                const start = offsetSig.value % len;
                const doubled = padded + padded;
                return doubled.slice(start, start + windowChars);
            }),
        [text, scrollCharsPerSec, windowChars, offsetSig],
    );

    return (
        <Container
            width="100%"
            height="100%"
            flexDirection="row"
            alignItems="center"
            justifyContent="center"
            padding={6}
            backgroundColor="#0c0705"
        >
            <Text fontSize={fontSize} color={color}>
                {displaySig}
            </Text>
        </Container>
    );
}

export interface MonoLcdScreenProps {
    /** Top status bar title or signal. */
    readonly title?: string | ReadonlySignal<string>;
    /** Primary monochrome LCD body text or signal. */
    readonly body: string | ReadonlySignal<string>;
    /** Optional footer / softkey hint. */
    readonly footer?: string | ReadonlySignal<string>;
    /** Cellular signal strength bars (`0..4`, `default: 4`). */
    readonly signalBars?: number;
    /** Battery charge bars (`0..3`, `default: 3`). */
    readonly batteryBars?: number;
    /** Backlight palette (`default: "olive"` reflective olive-green `#9bbc0f` / `#0f380f`, or `"slate"` muted sage `#8ea885` / `#162415`). */
    readonly palette?: "olive" | "slate";
    /** Font size in logical UI pixels (`default: 16`). */
    readonly fontSize?: number;
}

/**
 * Monochrome reflective LCD preset (`<MonoLcdScreen>`):
 * Classic Y2K / handheld olive-green or sage-slate pixel LCD with signal/battery bars and zero extra WebGL render targets.
 */
export function MonoLcdScreen({
    title = "KOLMO OS",
    body,
    footer = "MENU   OK",
    signalBars = 4,
    batteryBars = 3,
    palette = "olive",
    fontSize = 16,
}: MonoLcdScreenProps): React.JSX.Element {
    const bg = palette === "slate" ? "#8ea885" : "#9bbc0f";
    const fg = palette === "slate" ? "#162415" : "#0f380f";
    const barBg = palette === "slate" ? "#6d8864" : "#8bac0f";
    const clampedSignal = Math.max(0, Math.min(4, Math.round(signalBars)));
    const clampedBattery = Math.max(0, Math.min(3, Math.round(batteryBars)));

    return (
        <Container
            width="100%"
            height="100%"
            flexDirection="column"
            justifyContent="space-between"
            padding={6}
            backgroundColor={bg}
        >
            <Container
                width="100%"
                flexDirection="row"
                alignItems="center"
                justifyContent="space-between"
                paddingX={4}
                paddingY={2}
                backgroundColor={barBg}
            >
                <Container flexDirection="row" alignItems="flex-end" gap={1.5}>
                    {[0, 1, 2, 3].map((i) => (
                        <Container
                            key={i}
                            width={2.5}
                            height={3 + i * 2}
                            backgroundColor={fg}
                            opacity={i < clampedSignal ? 1 : 0.22}
                        />
                    ))}
                </Container>
                <Text fontSize={Math.max(8, Math.round(fontSize * 0.72))} color={fg}>
                    {title}
                </Text>
                <Container flexDirection="row" alignItems="center" gap={1} borderWidth={1} borderColor={fg} padding={1}>
                    {[0, 1, 2].map((i) => (
                        <Container
                            key={i}
                            width={3}
                            height={6}
                            backgroundColor={fg}
                            opacity={i < clampedBattery ? 1 : 0.18}
                        />
                    ))}
                </Container>
            </Container>
            <Container flexGrow={1} alignItems="center" justifyContent="center" padding={4}>
                <Text fontSize={fontSize} color={fg}>
                    {body}
                </Text>
            </Container>
            <Container width="100%" flexDirection="row" justifyContent="space-between" paddingX={4}>
                <Text fontSize={Math.max(8, Math.round(fontSize * 0.68))} color={fg} opacity={0.85}>
                    {footer}
                </Text>
            </Container>
        </Container>
    );
}
