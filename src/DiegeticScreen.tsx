import React, { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { createPortal, useFrame } from "@react-three/fiber";
import { Container, Svg, Text } from "@react-three/uikit";
import { computed, signal, type ReadonlySignal } from "@preact/signals-core";
import type { KolmoAssetBundle, KolmoSocketPose } from "./cad/bundle.ts";
import { ECCTRL_EXCLUDE_RAY_USERDATA } from "./shatter.ts";
import {
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
} from "./screens/meta.ts";

export interface DiegeticScreenProps {
    /** Mounted `[1, 1, 1]` SI `KolmoAssetBundle` containing `Socket_Screen` (or indexed `Socket_Screen_0`, etc.). */
    readonly bundle: KolmoAssetBundle;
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
    const pose: KolmoSocketPose | undefined = bundle.socketPoses[socketName];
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
    /** Main 14-segment VFD readout text or signal (e.g. `"12:45"` or `"FM 104.3"`). */
    readonly text: string | ReadonlySignal<string>;
    /** Secondary status label (e.g. `"STEREO"`, `"DEFROST"`, `"TRACK 04"`). */
    readonly label?: string | ReadonlySignal<string>;
    /** Optional 4-bar concentric volume / power arc level in `[0, 1]`. */
    readonly level?: number | ReadonlySignal<number>;
    /** Unlit ghost cell count (`default: 8`, or derived from `ghostMask.length` if passed). */
    readonly ghostMask?: string;
    /** VFD phosphor color (`default: "#2ef2d6"` cyan-green vacuum fluorescent). */
    readonly color?: string;
    /** Cell height in logical UI pixels (`default: 26`). */
    readonly fontSize?: number;
}

const VFD_CELL_W = 24;
const VFD_CELL_PITCH = 28;
const VFD_CELL_H = 40;

/**
 * 14-segment VFD beveled diamond-tip polygon vertices in local `[0..24] x [0..40]` cell coordinates.
 * Every segment is a closed simple polygon (`fill="..."`) so `@pmndrs/uikit` `<Svg content={...} />`
 * triangulates every segment via `SVGLoader.createShapes()` with zero `fill="none"` dropout.
 */
const VFD_SEGMENT_POLYGONS: readonly (readonly (readonly [number, number])[])[] = [
    // 0: A (top)
    [[4.4, 2], [19.6, 2], [17.8, 5.2], [6.2, 5.2]],
    // 1: B (upper-right)
    [[22, 4.4], [22, 17.8], [20.4, 19.4], [18.8, 17.8], [18.8, 6.2]],
    // 2: C (lower-right)
    [[22, 22.2], [22, 35.6], [18.8, 33.8], [18.8, 22.2], [20.4, 20.6]],
    // 3: D (bottom)
    [[6.2, 34.8], [17.8, 34.8], [19.6, 38], [4.4, 38]],
    // 4: E (lower-left)
    [[2, 22.2], [3.6, 20.6], [5.2, 22.2], [5.2, 33.8], [2, 35.6]],
    // 5: F (upper-left)
    [[2, 4.4], [5.2, 6.2], [5.2, 17.8], [3.6, 19.4], [2, 17.8]],
    // 6: G1 (mid-left)
    [[4.4, 20], [6.0, 18.4], [11.2, 18.4], [11.6, 20], [11.2, 21.6], [6.0, 21.6]],
    // 7: G2 (mid-right)
    [[12.4, 20], [12.8, 18.4], [18.0, 18.4], [19.6, 20], [18.0, 21.6], [12.8, 21.6]],
    // 8: H (upper-left diagonal)
    [[6.2, 6.4], [8.2, 6.4], [11.1, 15.8], [10.6, 17.6], [9.0, 17.6], [6.2, 8.8]],
    // 9: I (upper-center vertical)
    [[10.7, 6.2], [13.3, 6.2], [13.3, 17.6], [12.0, 19.0], [10.7, 17.6]],
    // 10: J (upper-right diagonal)
    [[15.8, 6.4], [17.8, 6.4], [17.8, 8.8], [15.0, 17.6], [13.4, 17.6], [12.9, 15.8]],
    // 11: K (lower-left diagonal)
    [[9.0, 22.4], [10.6, 22.4], [11.1, 24.2], [8.2, 33.6], [6.2, 33.6], [6.2, 31.2]],
    // 12: L (lower-center vertical)
    [[12.0, 21.0], [13.3, 22.4], [13.3, 33.8], [10.7, 33.8], [10.7, 22.4]],
    // 13: M (lower-right diagonal)
    [[13.4, 22.4], [15.0, 22.4], [17.8, 31.2], [17.8, 33.6], [15.8, 33.6], [12.9, 24.2]],
];

const VFD_COLON_POLYGONS: readonly (readonly (readonly [number, number])[])[] = [
    [[10.4, 11.0], [13.6, 11.0], [13.6, 14.2], [10.4, 14.2]],
    [[10.4, 25.8], [13.6, 25.8], [13.6, 29.0], [10.4, 29.0]],
];

const VFD_DOT_POLYGON: readonly (readonly [number, number])[] = [
    [10.4, 34.8], [13.6, 34.8], [13.6, 38.0], [10.4, 38.0],
];

const SEG_A = 1 << 0;
const SEG_B = 1 << 1;
const SEG_C = 1 << 2;
const SEG_D = 1 << 3;
const SEG_E = 1 << 4;
const SEG_F = 1 << 5;
const SEG_G1 = 1 << 6;
const SEG_G2 = 1 << 7;
const SEG_H = 1 << 8;
const SEG_I = 1 << 9;
const SEG_J = 1 << 10;
const SEG_K = 1 << 11;
const SEG_L = 1 << 12;
const SEG_M = 1 << 13;
const SEG_ALL_14 = (1 << 14) - 1;

const VFD_14_SEG_TABLE: Readonly<Record<string, number>> = {
    " ": 0,
    "0": SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_J | SEG_K,
    "1": SEG_B | SEG_C | SEG_J,
    "2": SEG_A | SEG_B | SEG_G1 | SEG_G2 | SEG_E | SEG_D,
    "3": SEG_A | SEG_B | SEG_G2 | SEG_C | SEG_D,
    "4": SEG_F | SEG_G1 | SEG_G2 | SEG_B | SEG_C,
    "5": SEG_A | SEG_F | SEG_G1 | SEG_M | SEG_D,
    "6": SEG_A | SEG_F | SEG_E | SEG_D | SEG_C | SEG_G1 | SEG_G2,
    "7": SEG_A | SEG_B | SEG_C,
    "8": SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_G1 | SEG_G2,
    "9": SEG_A | SEG_B | SEG_C | SEG_D | SEG_F | SEG_G1 | SEG_G2,
    A: SEG_A | SEG_B | SEG_C | SEG_E | SEG_F | SEG_G1 | SEG_G2,
    B: SEG_A | SEG_B | SEG_C | SEG_D | SEG_I | SEG_L | SEG_G2,
    C: SEG_A | SEG_F | SEG_E | SEG_D,
    D: SEG_A | SEG_B | SEG_C | SEG_D | SEG_I | SEG_L,
    E: SEG_A | SEG_F | SEG_E | SEG_D | SEG_G1 | SEG_G2,
    F: SEG_A | SEG_F | SEG_E | SEG_G1,
    G: SEG_A | SEG_F | SEG_E | SEG_D | SEG_C | SEG_G2,
    H: SEG_F | SEG_E | SEG_B | SEG_C | SEG_G1 | SEG_G2,
    I: SEG_A | SEG_D | SEG_I | SEG_L,
    J: SEG_B | SEG_C | SEG_D | SEG_E,
    K: SEG_F | SEG_E | SEG_G1 | SEG_J | SEG_M,
    L: SEG_F | SEG_E | SEG_D,
    M: SEG_F | SEG_E | SEG_H | SEG_J | SEG_B | SEG_C,
    N: SEG_F | SEG_E | SEG_H | SEG_M | SEG_B | SEG_C,
    O: SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F,
    P: SEG_A | SEG_B | SEG_F | SEG_E | SEG_G1 | SEG_G2,
    Q: SEG_A | SEG_B | SEG_C | SEG_D | SEG_E | SEG_F | SEG_M,
    R: SEG_A | SEG_B | SEG_F | SEG_E | SEG_G1 | SEG_G2 | SEG_M,
    S: SEG_A | SEG_F | SEG_G1 | SEG_G2 | SEG_C | SEG_D,
    T: SEG_A | SEG_I | SEG_L,
    U: SEG_F | SEG_E | SEG_D | SEG_C | SEG_B,
    V: SEG_F | SEG_E | SEG_K | SEG_J,
    W: SEG_F | SEG_E | SEG_K | SEG_M | SEG_B | SEG_C,
    X: SEG_H | SEG_J | SEG_K | SEG_M,
    Y: SEG_H | SEG_J | SEG_L,
    Z: SEG_A | SEG_J | SEG_K | SEG_D,
    "-": SEG_G1 | SEG_G2,
    "+": SEG_G1 | SEG_G2 | SEG_I | SEG_L,
    "/": SEG_J | SEG_K,
    "\\": SEG_H | SEG_M,
    "_": SEG_D,
    "*": SEG_G1 | SEG_G2 | SEG_H | SEG_I | SEG_J | SEG_K | SEG_L | SEG_M,
};

function polygonPathD(pts: readonly (readonly [number, number])[], ox: number): string {
    let d = `M ${(pts[0]![0] + ox).toFixed(2)} ${pts[0]![1].toFixed(2)}`;
    for (let i = 1; i < pts.length; i++) {
        d += ` L ${(pts[i]![0] + ox).toFixed(2)} ${pts[i]![1].toFixed(2)}`;
    }
    return `${d} Z`;
}

/**
 * Generates an inline closed-polygon SVG for a 14-segment VFD character row (`<Svg content={...} />`).
 * When `ghost` is `true`, emits all 14 unlit starburst segments for every slot.
 */
export function buildVfd14SegmentSvg(
    text: string,
    color: string,
    slotCount?: number,
    ghost = false,
): string {
    const upper = text.toUpperCase();
    const cells = Math.max(1, slotCount ?? Math.max(1, upper.length));
    const width = (cells - 1) * VFD_CELL_PITCH + VFD_CELL_W;
    const paths: string[] = [];

    for (let i = 0; i < cells; i++) {
        const ox = i * VFD_CELL_PITCH;
        if (ghost) {
            for (let s = 0; s < VFD_SEGMENT_POLYGONS.length; s++) {
                paths.push(`<path d="${polygonPathD(VFD_SEGMENT_POLYGONS[s]!, ox)}" fill="${color}"/>`);
            }
            continue;
        }
        const ch = upper[i] ?? " ";
        if (ch === ":") {
            for (let c = 0; c < VFD_COLON_POLYGONS.length; c++) {
                paths.push(`<path d="${polygonPathD(VFD_COLON_POLYGONS[c]!, ox)}" fill="${color}"/>`);
            }
            continue;
        }
        if (ch === ".") {
            paths.push(`<path d="${polygonPathD(VFD_DOT_POLYGON, ox)}" fill="${color}"/>`);
            continue;
        }
        const mask = VFD_14_SEG_TABLE[ch] ?? (ch.trim() ? SEG_ALL_14 : 0);
        for (let s = 0; s < VFD_SEGMENT_POLYGONS.length; s++) {
            if ((mask & (1 << s)) !== 0) {
                paths.push(`<path d="${polygonPathD(VFD_SEGMENT_POLYGONS[s]!, ox)}" fill="${color}"/>`);
            }
        }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${VFD_CELL_H}">${paths.join("")}</svg>`;
}

const VOLUME_ARC_RADII = [8, 14, 20, 26] as const;

/**
 * Generates a closed filled annular arc-wedge SVG (`fill="${color}"`, zero `fill="none"`)
 * for concentric VFD volume/level bar `barIndex` (`0..3`), triangulated cleanly by `SVGLoader.createShapes()`.
 */
export function buildVolumeArcWedgeSvg(barIndex: number, color: string): string {
    const idx = Math.max(0, Math.min(VOLUME_ARC_RADII.length - 1, Math.trunc(barIndex)));
    const rMid = VOLUME_ARC_RADII[idx]!;
    const halfThick = 1.5;
    const rOut = rMid + halfThick;
    const rIn = rMid - halfThick;
    const cx = 4;
    const cy = 20;
    const aStart = -Math.PI * 0.24;
    const aEnd = Math.PI * 0.24;
    const steps = 8;

    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
        const a = aStart + ((aEnd - aStart) * i) / steps;
        pts.push([cx + Math.cos(a) * rOut, cy + Math.sin(a) * rOut]);
    }
    for (let i = steps; i >= 0; i--) {
        const a = aStart + ((aEnd - aStart) * i) / steps;
        pts.push([cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn]);
    }
    const d = polygonPathD(pts, 0);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 40"><path d="${d}" fill="${color}"/></svg>`;
}

/**
 * Vacuum Fluorescent Display (`<VfdReadout>`):
 * Real 14-segment closed-polygon VFD geometry (`<Svg content={...} />`) with `0.08` opacity unlit
 * starburst ghost cells + 4-bar concentric filled annular volume arc wedges.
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
    useLayoutEffect(() => {
        if (typeof level === "number" && fallbackLevelSig.value !== level) {
            fallbackLevelSig.value = level;
        }
    }, [fallbackLevelSig, level]);
    const levelSig = isSignalLike(level) ? level : fallbackLevelSig;

    const barOpacities = useMemo(
        () =>
            VOLUME_ARC_RADII.map((_, idx) =>
                computed(() => (levelSig.value >= (idx + 1) * 0.25 - 0.05 ? 1 : 0.08)),
            ),
        [levelSig],
    );

    const slotCount = Math.max(1, ghostMask.length);
    const cellAspectW = ((slotCount - 1) * VFD_CELL_PITCH + VFD_CELL_W) / VFD_CELL_H;
    const readoutH = Math.max(14, fontSize);
    const readoutW = Math.round(readoutH * cellAspectW);

    const ghostSvg = useMemo(
        () => buildVfd14SegmentSvg("", color, slotCount, true),
        [color, slotCount],
    );

    const activeSvgSig = useMemo(
        () =>
            computed(() => {
                const raw = isSignalLike(text) ? text.value : text;
                return buildVfd14SegmentSvg(raw, color, slotCount, false);
            }),
        [text, color, slotCount],
    );

    const arcWedgeSvgs = useMemo(
        () => VOLUME_ARC_RADII.map((_, idx) => buildVolumeArcWedgeSvg(idx, color)),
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
            <Container flexDirection="column" justifyContent="center" flexGrow={1} gap={2}>
                <Text fontSize={Math.max(8, Math.round(fontSize * 0.38))} color={color} opacity={0.75}>
                    {label}
                </Text>
                <Container positionType="relative" width={readoutW} height={readoutH}>
                    <Svg
                        content={ghostSvg}
                        width={readoutW}
                        height={readoutH}
                        opacity={0.08}
                    />
                    <Container
                        positionType="absolute"
                        positionLeft={0}
                        positionTop={0}
                        width={readoutW}
                        height={readoutH}
                    >
                        <Svg
                            content={activeSvgSig}
                            width={readoutW}
                            height={readoutH}
                        />
                    </Container>
                </Container>
            </Container>
            <Container positionType="relative" width={36} height={36} flexShrink={0}>
                {arcWedgeSvgs.map((content, i) => (
                    <Container key={i} positionType="absolute" positionLeft={0} positionTop={0} width={36} height={36}>
                        <Svg content={content} width={36} height={36} opacity={barOpacities[i]} />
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
