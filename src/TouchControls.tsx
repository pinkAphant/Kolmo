import React, { useContext, useEffect, useState } from "react";
import { Joystick, VirtualButton } from "@pinkaphant/ecctrl/input";
import { useTrait } from "koota/react";
import { usePilotSession, useWorld, type KolmoDriverKeys } from "./ecs/index.ts";
import { HandheldSlotTrait, PlayContext, ToolgunTrait } from "./playContext.ts";

export interface TouchControlsProps {
    /**
     * `"auto"` (default) shows touch controls on touch/coarse-pointer devices or `?touch=1`,
     * and activates immediately on the first `touchstart` event.
     * Pass `true` to force-show or `false` to disable.
     */
    readonly mode?: "auto" | boolean;
    /** Optional disabled key map (forwarded from `<Game disabledKeys>`) so disabled actions are hidden on touch. */
    readonly disabledKeys?: Partial<Record<keyof KolmoDriverKeys, boolean>>;
}

function detectTouchCapable(): boolean {
    if (typeof window === "undefined") return false;
    try {
        const params = new URLSearchParams(window.location.search);
        const q = params.get("touch");
        if (q === "1" || q === "true") return true;
        if (q === "0" || q === "false") return false;
    } catch {
        // ignore URL parse issues
    }
    if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) return true;
    if (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) return true;
    return false;
}

function readMenuOpen(): boolean {
    if (typeof document === "undefined") return false;
    return (
        document.documentElement.dataset.kolmoMenuOpen === "true" ||
        document.documentElement.dataset.kolmoStudioOpen === "true"
    );
}

function detectWideDesktopBar(): boolean {
    if (typeof window === "undefined") return false;
    const fineHover =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    return fineHover && window.innerWidth >= 960 && window.innerHeight >= 560;
}

const FONT_STACK = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const NO_CALLOUT_STYLE: React.CSSProperties = {
    touchAction: "none",
    userSelect: "none",
    WebkitUserSelect: "none",
    WebkitTouchCallout: "none",
    WebkitTapHighlightColor: "transparent",
};

const JOY_BASE_STYLE: React.CSSProperties = {
    ...NO_CALLOUT_STYLE,
    width: "96px",
    height: "96px",
    background: "rgba(10, 15, 23, 0.22)",
    border: "1.5px solid rgba(255, 255, 255, 0.20)",
    boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.04)",
};

const JOY_KNOB_STYLE: React.CSSProperties = {
    ...NO_CALLOUT_STYLE,
    width: "42px",
    height: "42px",
    background: "rgba(248, 250, 252, 0.68)",
    border: "1.5px solid rgba(255, 255, 255, 0.88)",
    boxShadow: "0 2px 10px rgba(0, 0, 0, 0.30)",
};

function makeRoundWrapper(
    size: number,
    rightExpr: string,
    bottomExpr: string,
    accent = false,
): React.CSSProperties {
    return {
        ...NO_CALLOUT_STYLE,
        position: "fixed",
        right: rightExpr,
        bottom: bottomExpr,
        width: `${size}px`,
        height: `${size}px`,
        zIndex: 130,
        background: accent ? "rgba(245, 158, 11, 0.22)" : "rgba(10, 15, 23, 0.40)",
        border: accent ? "1.5px solid rgba(251, 191, 36, 0.82)" : "1.25px solid rgba(255, 255, 255, 0.24)",
        borderRadius: "50%",
        boxShadow: "0 2px 10px rgba(0, 0, 0, 0.28)",
    };
}

function makeRoundCap(size: number, accent = false): React.CSSProperties {
    const inner = Math.max(32, size - 8);
    return {
        ...NO_CALLOUT_STYLE,
        display: "grid",
        placeItems: "center",
        width: `${inner}px`,
        height: `${inner}px`,
        background: accent ? "rgba(245, 158, 11, 0.34)" : "rgba(15, 23, 36, 0.44)",
        color: accent ? "#fef3c7" : "#f8fafc",
        fontFamily: FONT_STACK,
        borderRadius: "50%",
    };
}

function makePedalWrapper(
    width: number,
    height: number,
    rightExpr: string,
    bottomExpr: string,
    accent = false,
): React.CSSProperties {
    return {
        ...NO_CALLOUT_STYLE,
        position: "fixed",
        right: rightExpr,
        bottom: bottomExpr,
        width: `${width}px`,
        height: `${height}px`,
        zIndex: 130,
        background: accent ? "rgba(245, 158, 11, 0.20)" : "rgba(10, 15, 23, 0.44)",
        border: accent ? "1.5px solid rgba(251, 191, 36, 0.78)" : "1.25px solid rgba(255, 255, 255, 0.24)",
        borderRadius: "13px",
        boxShadow: "0 3px 12px rgba(0, 0, 0, 0.30)",
    };
}

function makePedalCap(width: number, height: number, accent = false): React.CSSProperties {
    return {
        ...NO_CALLOUT_STYLE,
        display: "grid",
        placeItems: "center",
        width: `${width - 6}px`,
        height: `${height - 6}px`,
        background: accent ? "rgba(245, 158, 11, 0.26)" : "rgba(15, 23, 36, 0.46)",
        color: accent ? "#fef3c7" : "#f8fafc",
        fontFamily: FONT_STACK,
        borderRadius: "10px",
    };
}

function makeUtilityWrapper(topExpr: string, rightOffsetPx: number): React.CSSProperties {
    return {
        ...NO_CALLOUT_STYLE,
        position: "fixed",
        top: topExpr,
        right: `calc(max(10px, env(safe-area-inset-right)) + ${rightOffsetPx}px)`,
        width: "36px",
        height: "36px",
        zIndex: 135,
        display: "grid",
        placeItems: "center",
        padding: 0,
        background: "rgba(11, 15, 23, 0.48)",
        border: "1px solid rgba(255, 255, 255, 0.20)",
        borderRadius: "9px",
        color: "#f1f5f9",
        cursor: "pointer",
        boxShadow: "0 2px 10px rgba(0, 0, 0, 0.24)",
    };
}

const UTILITY_CAP_STYLE: React.CSSProperties = {
    ...NO_CALLOUT_STYLE,
    display: "grid",
    placeItems: "center",
    width: "100%",
    height: "100%",
    background: "transparent",
    color: "#f1f5f9",
    borderRadius: "9px",
};

const DESKTOP_TOP_ANCHOR = "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px))";
const MOBILE_TOP_ANCHOR = "max(10px, env(safe-area-inset-top))";

/* Crisp minimal vector HUD glyphs */
const IconEye = ({ off = false }: { readonly off?: boolean }) => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
        <circle cx="12" cy="12" r="2.8" />
        {off ? <path d="M4 20L20 4" /> : null}
    </svg>
);

const IconCamera = ({ fps }: { readonly fps: boolean }) => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" />
        <circle cx="12" cy="13" r={fps ? "2.2" : "3.6"} fill={fps ? "currentColor" : "none"} />
    </svg>
);

const IconStudioCube = () => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z" />
        <path d="M12 21.5V12M20 7l-8 5-8-5" />
    </svg>
);

const IconHeldSlot = ({ slot }: { readonly slot: "toolgun" | "firearm" | "none" }) => {
    if (slot === "toolgun") {
        return (
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#fcd34d" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2-2 2.6-2.6Z" />
            </svg>
        );
    }
    if (slot === "firearm") {
        return (
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#f87171" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="7" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
            </svg>
        );
    }
    return (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12l-2.1-1.6a1.5 1.5 0 0 0-2.1 2.1l4.4 5.5A5 5 0 0 0 13.1 20H15a4 4 0 0 0 4-4v-5a1.5 1.5 0 0 0-1-1.4" />
        </svg>
    );
};

const IconRotate = () => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
        <path d="M21 3v5h-5" />
    </svg>
);

const IconHeadlights = () => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 6C6.5 6 4 9 4 12s2.5 6 7 6V6Z" />
        <path d="M15 8h6M15 12h6M15 16h6" />
    </svg>
);

const IconFlipCar = () => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 15a8 8 0 0 1 15-3" />
        <path d="M20 7v5h-5" />
        <rect x="6" y="16" width="12" height="4" rx="1.5" />
    </svg>
);

const IconFireTarget = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="6.5" />
        <circle cx="12" cy="12" r="1.8" fill="currentColor" />
        <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
    </svg>
);

const IconJump = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m7 12 5-5 5 5" />
        <path d="M12 7v9" />
        <path d="M6 20h12" />
    </svg>
);

const IconSprint = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 17 5-5-5-5" />
        <path d="m13 17 5-5-5-5" />
    </svg>
);

const IconSteerWheel = () => (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="2.2" />
        <path d="M4 11h5.8M14.2 11H20M12 14.2V20" />
    </svg>
);

const IconInteract = () => (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4v16M4 12h16" />
    </svg>
);

const IconGasPedal = () => (
    <svg width="24" height="44" viewBox="0 0 24 44" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m7 11 5-5 5 5" />
        <rect x="5" y="16" width="14" height="22" rx="3" />
        <path d="M8.5 22h7M8.5 27h7M8.5 32h7" strokeOpacity="0.65" />
    </svg>
);

const IconBrakePedal = () => (
    <svg width="26" height="22" viewBox="0 0 28 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="22" height="14" rx="3" />
        <path d="M8 9.5v5M12 9.5v5M16 9.5v5M20 9.5v5" strokeOpacity="0.65" />
    </svg>
);

const IconReverse = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m7 10 5 5 5-5" />
        <path d="m7 15 5 5 5-5" strokeOpacity="0.6" />
    </svg>
);

const IconBoost = () => (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M13 2 4.5 13.5h6.5L10 22l9.5-11.5H13L13 2Z" />
    </svg>
);

const IconExitVehicle = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" />
        <path d="M14 16l5-4-5-4" />
        <path d="M9 12h10" />
    </svg>
);

/**
 * Multi-touch iOS / iPadOS / Android controls backed directly by `@pinkaphant/ecctrl/input` (`Joystick` + `VirtualButton`).
 * Mutates `useJoystickStore` / `useButtonStore` imperatively so `usePilotDriver`, `<Firearm>`, `<SuikaCannon>`, and `<Toolgun>`
 * consume touch input at 60/120 Hz with zero React re-renders per frame, plus drag-through thumb camera aiming on `Fire`.
 */
export function TouchControls({ mode = "auto", disabledKeys }: TouchControlsProps): React.JSX.Element | null {
    const play = useContext(PlayContext);
    const world = useWorld();
    const session = usePilotSession();
    const handheld = useTrait(world, HandheldSlotTrait);
    const toolgun = useTrait(world, ToolgunTrait);
    const [touchDetected, setTouchDetected] = useState<boolean>(() => (mode === "auto" ? detectTouchCapable() : mode));
    const [controlsHidden, setControlsHidden] = useState<boolean>(false);
    const [menuOpen, setMenuOpen] = useState<boolean>(readMenuOpen);
    const [wideDesktop, setWideDesktop] = useState<boolean>(detectWideDesktopBar);
    const [leftStickActive, setLeftStickActive] = useState<boolean>(false);
    const [leftSprintLocked, setLeftSprintLocked] = useState<boolean>(false);

    useEffect(() => {
        if (mode !== "auto") {
            setTouchDetected(mode);
            return;
        }
        setTouchDetected(detectTouchCapable());
        const onFirstTouch = (): void => setTouchDetected(true);
        window.addEventListener("touchstart", onFirstTouch, { passive: true, once: true });
        return () => window.removeEventListener("touchstart", onFirstTouch);
    }, [mode]);

    useEffect(() => {
        const syncMenu = (): void => setMenuOpen(readMenuOpen());
        const syncWidth = (): void => setWideDesktop(detectWideDesktopBar());
        const onToggleHud = (): void => setControlsHidden((h) => !h);
        syncMenu();
        syncWidth();
        window.addEventListener("kolmo:menu-state", syncMenu);
        window.addEventListener("kolmo:toggle-hud", onToggleHud);
        window.addEventListener("resize", syncWidth);
        return () => {
            window.removeEventListener("kolmo:menu-state", syncMenu);
            window.removeEventListener("kolmo:toggle-hud", onToggleHud);
            window.removeEventListener("resize", syncWidth);
        };
    }, []);

    const visible = (mode === true || (mode === "auto" && touchDetected)) && !menuOpen;

    useEffect(() => {
        if (typeof document === "undefined") return;
        const root = document.documentElement;
        if (visible && controlsHidden) {
            root.dataset.kolmoHudHidden = "true";
        } else {
            delete root.dataset.kolmoHudHidden;
        }
        root.style.setProperty("--kolmo-right-utility-height", visible ? "46px" : "0px");
        return () => {
            delete root.dataset.kolmoHudHidden;
            root.style.setProperty("--kolmo-right-utility-height", "0px");
        };
    }, [visible, controlsHidden]);

    if (!visible) return null;

    const topAnchor = wideDesktop ? DESKTOP_TOP_ANCHOR : MOBILE_TOP_ANCHOR;

    const handleAimDrag = (dx: number, dy: number): void => {
        const cam = play?.camRef.current as unknown as {
            rotate?: (azimuthAngle: number, polarAngle: number, enableTransition: boolean) => void;
        } | null;
        cam?.rotate?.(-dx * 0.0052, -dy * 0.0052, false);
    };

    const cycleHandheld = (): void => {
        if (!world.has(HandheldSlotTrait)) return;
        const cur = handheld?.active ?? "toolgun";
        const next = cur === "toolgun" ? "firearm" : cur === "firearm" ? "none" : "toolgun";
        world.set(HandheldSlotTrait, { active: next });
    };

    if (controlsHidden) {
        return (
            <button
                type="button"
                data-kolmo-hud="true"
                data-kolmo-hud-restore="true"
                aria-label="Show HUD"
                onClick={() => {
                    window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
                }}
                style={makeUtilityWrapper(topAnchor, 0)}
            >
                <IconEye />
            </button>
        );
    }

    const inVehicle = session.mode !== "foot";
    const isFlight = session.mode === "flight";
    const nearVehicle = !inVehicle && Boolean(session.nearVehicleLabel || session.nearVehicleId);
    const nearInteractable = nearVehicle && !disabledKeys?.interact;
    const activeSlot = handheld?.active ?? "toolgun";
    const showRotatePill = !inVehicle && activeSlot === "toolgun" && Boolean(toolgun?.armedName);
    const hasHandheld = world.has(HandheldSlotTrait);
    const hasToolgun = world.has(ToolgunTrait) || hasHandheld;

    // Top-right single-row icon strip (36x36 squircles with 6px spacing -> 42px stride)
    let rightSlot = 0;
    const nextRightOffset = (): number => {
        const off = rightSlot * 42;
        rightSlot += 1;
        return off;
    };

    const hideOffset = nextRightOffset();
    const viewOffset = disabledKeys?.toggleView ? -1 : nextRightOffset();
    const studioOffset = hasToolgun ? nextRightOffset() : -1;
    const lightsOffset = inVehicle && !disabledKeys?.toggleLights ? nextRightOffset() : -1;
    const flipOffset = inVehicle && !isFlight && !disabledKeys?.flip ? nextRightOffset() : -1;
    const slotOffset = !inVehicle && hasHandheld ? nextRightOffset() : -1;
    const rotateOffset = showRotatePill ? nextRightOffset() : -1;

    return (
        <div data-kolmo-hud="true">
            {/* Top-right single-row translucent utility icons */}
            <button
                type="button"
                aria-label="Hide HUD"
                onClick={() => {
                    window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
                }}
                style={makeUtilityWrapper(topAnchor, hideOffset)}
            >
                <IconEye off />
            </button>

            {viewOffset >= 0 ? (
                <VirtualButton
                    id="view"
                    aria-label="Toggle camera perspective"
                    label={<IconCamera fps={session.perspective === "fps"} />}
                    buttonWrapperStyle={makeUtilityWrapper(topAnchor, viewOffset)}
                    buttonCapStyle={UTILITY_CAP_STYLE}
                />
            ) : null}

            {inVehicle && lightsOffset >= 0 ? (
                <VirtualButton
                    id="lights"
                    aria-label="Toggle headlights"
                    label={<IconHeadlights />}
                    buttonWrapperStyle={makeUtilityWrapper(topAnchor, lightsOffset)}
                    buttonCapStyle={UTILITY_CAP_STYLE}
                />
            ) : null}

            {inVehicle && !isFlight && flipOffset >= 0 ? (
                <VirtualButton
                    id="flip"
                    aria-label="Flip vehicle upright"
                    label={<IconFlipCar />}
                    buttonWrapperStyle={makeUtilityWrapper(topAnchor, flipOffset)}
                    buttonCapStyle={UTILITY_CAP_STYLE}
                />
            ) : null}

            {!inVehicle && hasHandheld && slotOffset >= 0 ? (
                <button
                    type="button"
                    aria-label="Switch held tool"
                    onClick={cycleHandheld}
                    style={makeUtilityWrapper(topAnchor, slotOffset)}
                >
                    <IconHeldSlot slot={activeSlot} />
                </button>
            ) : null}

            {studioOffset >= 0 ? (
                <button
                    type="button"
                    aria-label="Open Studio"
                    onClick={() => window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", { detail: { tab: "catalog" } }))}
                    style={makeUtilityWrapper(topAnchor, studioOffset)}
                >
                    <IconStudioCube />
                </button>
            ) : null}

            {showRotatePill && rotateOffset >= 0 ? (
                <button
                    type="button"
                    aria-label="Rotate placement 30 degrees"
                    onClick={() => window.dispatchEvent(new CustomEvent("kolmo:toolgun-rotate"))}
                    style={makeUtilityWrapper(topAnchor, rotateOffset)}
                >
                    <IconRotate />
                </button>
            ) : null}

            {/* Dynamic lower-left third thumb zone:
                - Captures touch anywhere in the lower-left ~40vw × 52dvh region (capped so center/right remain free for camera drag & pinch).
                - Spawns the ring & knob dynamically right where the thumb first touches down (`floating`) and fades idle so it never blocks the 3D view. */}
            <Joystick
                id="left"
                floating
                aria-label="Movement thumbstick"
                axis={inVehicle && !isFlight ? "x" : "both"}
                sprintLockRatio={!inVehicle ? 1.35 : undefined}
                joystickMaxRadius={46}
                onSprintLockChange={setLeftSprintLocked}
                onMove={(x, y, locked) => {
                    const active = locked || Math.abs(x) > 0.001 || Math.abs(y) > 0.001;
                    setLeftStickActive((prev) => (prev === active ? prev : active));
                }}
                joystickWrapperStyle={{
                    ...NO_CALLOUT_STYLE,
                    position: "fixed",
                    left: 0,
                    bottom: 0,
                    width: "min(40vw, 280px)",
                    height: "min(52dvh, 340px)",
                    borderRadius: 0,
                    background: "transparent",
                    zIndex: 125,
                }}
                joystickBaseStyle={{
                    ...JOY_BASE_STYLE,
                    left: "max(62px, calc(env(safe-area-inset-left) + 56px))",
                    top: "calc(100% - max(66px, calc(env(safe-area-inset-bottom) + 60px)))",
                    opacity: leftStickActive || leftSprintLocked ? 0.94 : 0.24,
                    transition: leftStickActive ? "opacity 70ms ease-out" : "opacity 220ms ease-in",
                    pointerEvents: "none",
                }}
                joystickKnobStyle={{
                    ...JOY_KNOB_STYLE,
                    opacity: leftStickActive || leftSprintLocked ? 0.96 : 0.34,
                }}
            />

            {/* Bottom-right mode-adaptive thumb arc / vehicle pedals */}
            {!inVehicle ? (
                <>
                    {/* Primary thumb rest: Fire / Use Toolgun with simultaneous drag-aim */}
                    <VirtualButton
                        id="fire"
                        aria-label="Use tool or fire"
                        label={<IconFireTarget />}
                        onDragDelta={handleAimDrag}
                        buttonWrapperStyle={makeRoundWrapper(
                            62,
                            "calc(max(14px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 6px)",
                            activeSlot !== "none",
                        )}
                        buttonCapStyle={makeRoundCap(62, activeSlot !== "none")}
                    />
                    {/* 0 deg arc left of primary: Jump */}
                    <VirtualButton
                        id="jump"
                        aria-label="Jump"
                        label={<IconJump />}
                        buttonWrapperStyle={makeRoundWrapper(
                            50,
                            "calc(max(14px, env(safe-area-inset-right)) + 78px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 2px)",
                            false,
                        )}
                        buttonCapStyle={makeRoundCap(50, false)}
                    />
                    {/* 45 deg diagonal satellite: Sprint */}
                    <VirtualButton
                        id="run"
                        aria-label="Sprint"
                        label={<IconSprint />}
                        buttonWrapperStyle={makeRoundWrapper(
                            44,
                            "calc(max(14px, env(safe-area-inset-right)) + 68px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 64px)",
                            false,
                        )}
                        buttonCapStyle={makeRoundCap(44, false)}
                    />
                    {/* 90 deg contextual satellite above primary: only appears near a vehicle or jointed door/prop */}
                    {nearInteractable ? (
                        <VirtualButton
                            id="interact"
                            aria-label={nearVehicle ? "Enter vehicle" : "Interact"}
                            label={nearVehicle ? <IconSteerWheel /> : <IconInteract />}
                            buttonWrapperStyle={makeRoundWrapper(
                                50,
                                "calc(max(14px, env(safe-area-inset-right)) + 4px)",
                                "calc(max(14px, env(safe-area-inset-bottom)) + 80px)",
                                nearVehicle,
                            )}
                            buttonCapStyle={makeRoundCap(50, nearVehicle)}
                        />
                    ) : null}
                </>
            ) : isFlight ? (
                <>
                    <Joystick
                        id="right"
                        floating
                        joystickMaxRadius={44}
                        joystickWrapperStyle={{
                            ...NO_CALLOUT_STYLE,
                            position: "fixed",
                            right: "max(12px, env(safe-area-inset-right))",
                            bottom: "max(14px, env(safe-area-inset-bottom))",
                            width: "136px",
                            height: "136px",
                            zIndex: 130,
                        }}
                        joystickBaseStyle={JOY_BASE_STYLE}
                        joystickKnobStyle={JOY_KNOB_STYLE}
                    />
                    <VirtualButton
                        id="jump"
                        aria-label="Climb"
                        label={<IconJump />}
                        buttonWrapperStyle={makeRoundWrapper(
                            48,
                            "calc(max(14px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 152px)",
                            true,
                        )}
                        buttonCapStyle={makeRoundCap(48, true)}
                    />
                    <VirtualButton
                        id="brake"
                        aria-label="Descend"
                        label={<IconReverse />}
                        buttonWrapperStyle={makeRoundWrapper(
                            48,
                            "calc(max(14px, env(safe-area-inset-right)) + 60px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 152px)",
                            false,
                        )}
                        buttonCapStyle={makeRoundCap(48, false)}
                    />
                    {!disabledKeys?.interact ? (
                        <VirtualButton
                            id="interact"
                            aria-label="Exit aircraft"
                            label={<IconExitVehicle />}
                            buttonWrapperStyle={makeRoundWrapper(
                                44,
                                "calc(max(14px, env(safe-area-inset-right)) + 114px)",
                                "calc(max(14px, env(safe-area-inset-bottom)) + 154px)",
                                false,
                            )}
                            buttonCapStyle={makeRoundCap(44, false)}
                        />
                    ) : null}
                </>
            ) : (
                <>
                    {/* Compact drive-by aim/fire satellite above left steering stick when firearm armed */}
                    {hasHandheld && activeSlot === "firearm" ? (
                        <VirtualButton
                            id="fire"
                            aria-label="Fire weapon"
                            label={<IconFireTarget />}
                            onDragDelta={handleAimDrag}
                            buttonWrapperStyle={{
                                ...NO_CALLOUT_STYLE,
                                position: "fixed",
                                left: "calc(max(12px, env(safe-area-inset-left)) + 8px)",
                                bottom: "calc(max(14px, env(safe-area-inset-bottom)) + 148px)",
                                width: "48px",
                                height: "48px",
                                zIndex: 130,
                                background: "rgba(245, 158, 11, 0.22)",
                                border: "1.5px solid rgba(251, 191, 36, 0.82)",
                                borderRadius: "50%",
                                boxShadow: "0 2px 10px rgba(0, 0, 0, 0.30)",
                            }}
                            buttonCapStyle={makeRoundCap(48, true)}
                        />
                    ) : null}

                    {/* Realistic automotive pedal cluster (total right footprint: 136px — zero center clutter) */}
                    <VirtualButton
                        id="forward"
                        aria-label="Accelerator"
                        label={<IconGasPedal />}
                        buttonWrapperStyle={makePedalWrapper(
                            52,
                            88,
                            "calc(max(14px, env(safe-area-inset-right)) + 2px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 4px)",
                            true,
                        )}
                        buttonCapStyle={makePedalCap(52, 88, true)}
                    />
                    <VirtualButton
                        id="brake"
                        aria-label="Brake"
                        label={<IconBrakePedal />}
                        buttonWrapperStyle={makePedalWrapper(
                            60,
                            50,
                            "calc(max(14px, env(safe-area-inset-right)) + 64px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 4px)",
                            false,
                        )}
                        buttonCapStyle={makePedalCap(60, 50, false)}
                    />
                    <VirtualButton
                        id="backward"
                        aria-label="Reverse"
                        label={<IconReverse />}
                        buttonWrapperStyle={makePedalWrapper(
                            60,
                            38,
                            "calc(max(14px, env(safe-area-inset-right)) + 64px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 62px)",
                            false,
                        )}
                        buttonCapStyle={makePedalCap(60, 38, false)}
                    />
                    <VirtualButton
                        id="run"
                        aria-label="Boost"
                        label={<IconBoost />}
                        buttonWrapperStyle={makeRoundWrapper(
                            46,
                            "calc(max(14px, env(safe-area-inset-right)) + 5px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 102px)",
                            false,
                        )}
                        buttonCapStyle={makeRoundCap(46, false)}
                    />
                    {!disabledKeys?.interact ? (
                        <VirtualButton
                            id="interact"
                            aria-label="Exit vehicle"
                            label={<IconExitVehicle />}
                            buttonWrapperStyle={makeRoundWrapper(
                                44,
                                "calc(max(14px, env(safe-area-inset-right)) + 68px)",
                                "calc(max(14px, env(safe-area-inset-bottom)) + 110px)",
                                false,
                            )}
                            buttonCapStyle={makeRoundCap(44, false)}
                        />
                    ) : null}
                </>
            )}
        </div>
    );
}
