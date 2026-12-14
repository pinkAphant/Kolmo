import React, { useContext, useEffect, useState } from "react";
import { Joystick, VirtualButton } from "@pinkaphant/ecctrl/input";
import { useTrait } from "koota/react";
import { usePilotSession, useWorld } from "./ecs/index.ts";
import { HandheldSlotTrait, PlayContext, ToolgunTrait } from "./playContext.ts";

export interface TouchControlsProps {
    /**
     * `"auto"` (default) shows touch controls on touch/coarse-pointer devices or `?touch=1`,
     * and activates immediately on the first `touchstart` event.
     * Pass `true` to force-show or `false` to disable.
     */
    readonly mode?: "auto" | boolean;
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
    width: "112px",
    height: "112px",
    background: "rgba(10, 14, 20, 0.56)",
    border: "1.5px solid rgba(148, 163, 184, 0.42)",
    boxShadow: "inset 0 0 0 1px rgba(245, 158, 11, 0.14)",
};

const JOY_KNOB_STYLE: React.CSSProperties = {
    ...NO_CALLOUT_STYLE,
    width: "52px",
    height: "52px",
    background: "rgba(241, 245, 249, 0.9)",
    border: "2px solid #f59e0b",
    boxShadow: "0 2px 10px rgba(0, 0, 0, 0.45)",
};

function makeBtnWrapper(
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
        background: accent ? "rgba(245, 158, 11, 0.24)" : "rgba(10, 14, 20, 0.64)",
        border: accent ? "1.5px solid rgba(245, 158, 11, 0.9)" : "1.5px solid rgba(148, 163, 184, 0.42)",
        borderRadius: "50%",
        boxShadow: "0 2px 10px rgba(0, 0, 0, 0.4)",
    };
}

function makeBtnCap(size: number, accent = false): React.CSSProperties {
    const inner = Math.max(32, size - 10);
    return {
        ...NO_CALLOUT_STYLE,
        width: `${inner}px`,
        height: `${inner}px`,
        background: accent ? "rgba(245, 158, 11, 0.92)" : "rgba(18, 24, 34, 0.9)",
        color: accent ? "#0b0f14" : "#f1f5f9",
        fontFamily: FONT_STACK,
        fontSize: size >= 58 ? "12px" : "11px",
        fontWeight: 650,
        letterSpacing: "0.01em",
        borderRadius: "50%",
    };
}

function makePillWrapper(topExpr: string, rightExpr: string, widthPx = 56): React.CSSProperties {
    return {
        ...NO_CALLOUT_STYLE,
        position: "fixed",
        top: topExpr,
        right: rightExpr,
        width: `${widthPx}px`,
        height: "36px",
        zIndex: 130,
        background: "rgba(10, 14, 20, 0.74)",
        border: "1px solid rgba(148, 163, 184, 0.4)",
        borderRadius: "6px",
    };
}

const PILL_CAP_STYLE: React.CSSProperties = {
    ...NO_CALLOUT_STYLE,
    width: "100%",
    height: "32px",
    background: "transparent",
    color: "#e2e8f0",
    fontFamily: FONT_STACK,
    fontSize: "11px",
    fontWeight: 650,
    borderRadius: "5px",
};

const TOP_ANCHOR = "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px))";

/**
 * Multi-touch iOS / iPadOS / Android controls backed directly by `@pinkaphant/ecctrl/input` (`Joystick` + `VirtualButton`).
 * Mutates `useJoystickStore` / `useButtonStore` imperatively so `usePilotDriver`, `<Firearm>`, `<SuikaCannon>`, and `<Toolgun>`
 * consume touch input at 60/120 Hz with zero React re-renders per frame, plus drag-through thumb camera aiming on `Fire`.
 */
export function TouchControls({ mode = "auto" }: TouchControlsProps = {}): React.JSX.Element | null {
    const play = useContext(PlayContext);
    const world = useWorld();
    const session = usePilotSession();
    const handheld = useTrait(world, HandheldSlotTrait);
    const toolgun = useTrait(world, ToolgunTrait);
    const [touchDetected, setTouchDetected] = useState<boolean>(() => (mode === "auto" ? detectTouchCapable() : mode));
    const [controlsHidden, setControlsHidden] = useState<boolean>(false);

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

    const visible = mode === true || (mode === "auto" && touchDetected);
    if (!visible) return null;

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
                onClick={() => {
                    setControlsHidden(false);
                    window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
                }}
                style={{
                    ...NO_CALLOUT_STYLE,
                    position: "fixed",
                    top: TOP_ANCHOR,
                    right: "max(12px, env(safe-area-inset-right))",
                    minWidth: 52,
                    height: 36,
                    padding: "0 12px",
                    zIndex: 135,
                    background: "rgba(10, 14, 20, 0.78)",
                    border: "1px solid rgba(148, 163, 184, 0.42)",
                    borderRadius: 6,
                    color: "#e2e8f0",
                    fontFamily: FONT_STACK,
                    fontSize: 11,
                    fontWeight: 650,
                    cursor: "pointer",
                }}
            >
                UI ▾
            </button>
        );
    }

    const inVehicle = session.mode !== "foot";
    const isFlight = session.mode === "flight";
    const nearVehicle = !inVehicle && Boolean(session.nearVehicleLabel);
    const activeSlot = handheld?.active ?? "toolgun";
    const slotLabel = activeSlot === "toolgun" ? "Tool" : activeSlot === "firearm" ? "Gun" : "Hands";
    const showRotatePill = !inVehicle && activeSlot === "toolgun" && Boolean(toolgun?.armedName);

    return (
        <>
            <button
                type="button"
                aria-label="Hide UI"
                onClick={() => {
                    setControlsHidden(true);
                    window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
                }}
                style={{
                    ...NO_CALLOUT_STYLE,
                    position: "fixed",
                    top: `calc(${TOP_ANCHOR} + 42px)`,
                    right: "max(12px, env(safe-area-inset-right))",
                    width: 56,
                    height: 34,
                    zIndex: 135,
                    background: "rgba(10, 14, 20, 0.72)",
                    border: "1px solid rgba(148, 163, 184, 0.36)",
                    borderRadius: 6,
                    color: "#cbd5e1",
                    fontFamily: FONT_STACK,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                }}
            >
                Hide
            </button>
            {!inVehicle ? (
                <>
                    <button
                        type="button"
                        aria-label="Open Studio"
                        onClick={() => window.dispatchEvent(new CustomEvent("kolmo:toggle-studio"))}
                        style={{
                            ...NO_CALLOUT_STYLE,
                            position: "fixed",
                            top: TOP_ANCHOR,
                            right: "calc(max(12px, env(safe-area-inset-right)) + 62px)",
                            height: 36,
                            padding: "0 12px",
                            zIndex: 135,
                            background: "rgba(14, 116, 144, 0.34)",
                            border: "1px solid rgba(56, 189, 248, 0.78)",
                            borderRadius: 6,
                            color: "#e0f2fe",
                            fontFamily: FONT_STACK,
                            fontSize: 11,
                            fontWeight: 650,
                            cursor: "pointer",
                        }}
                    >
                        Studio
                    </button>
                    {world.has(HandheldSlotTrait) ? (
                        <button
                            type="button"
                            aria-label="Switch held item"
                            onClick={cycleHandheld}
                            style={{
                                ...NO_CALLOUT_STYLE,
                                position: "fixed",
                                top: `calc(${TOP_ANCHOR} + 42px)`,
                                right: "calc(max(12px, env(safe-area-inset-right)) + 62px)",
                                minWidth: 62,
                                height: 34,
                                padding: "0 10px",
                                zIndex: 135,
                                background: "rgba(10, 14, 20, 0.76)",
                                border: "1px solid rgba(245, 158, 11, 0.55)",
                                borderRadius: 6,
                                color: "#fde68a",
                                fontFamily: FONT_STACK,
                                fontSize: 11,
                                fontWeight: 650,
                                cursor: "pointer",
                            }}
                        >
                            {slotLabel}
                        </button>
                    ) : null}
                    {showRotatePill ? (
                        <button
                            type="button"
                            aria-label="Rotate placement 30 degrees"
                            onClick={() => window.dispatchEvent(new CustomEvent("kolmo:toolgun-rotate"))}
                            style={{
                                ...NO_CALLOUT_STYLE,
                                position: "fixed",
                                top: `calc(${TOP_ANCHOR} + 82px)`,
                                right: "max(12px, env(safe-area-inset-right))",
                                width: 56,
                                height: 34,
                                zIndex: 135,
                                background: "rgba(10, 14, 20, 0.74)",
                                border: "1px solid rgba(148, 163, 184, 0.38)",
                                borderRadius: 6,
                                color: "#e2e8f0",
                                fontFamily: FONT_STACK,
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: "pointer",
                            }}
                        >
                            +30°
                        </button>
                    ) : null}
                </>
            ) : null}
            <Joystick
                id="left"
                joystickMaxRadius={50}
                joystickWrapperStyle={{
                    ...NO_CALLOUT_STYLE,
                    position: "fixed",
                    left: "max(10px, env(safe-area-inset-left))",
                    bottom: "max(10px, env(safe-area-inset-bottom))",
                    width: "156px",
                    height: "156px",
                    zIndex: 130,
                }}
                joystickBaseStyle={JOY_BASE_STYLE}
                joystickKnobStyle={JOY_KNOB_STYLE}
            />

            {/* Top-right compact camera / headlights / flip pills */}
            <VirtualButton
                id="view"
                label={session.perspective === "fps" ? "3P" : "1P"}
                buttonWrapperStyle={makePillWrapper(TOP_ANCHOR, "max(12px, env(safe-area-inset-right))", 56)}
                buttonCapStyle={PILL_CAP_STYLE}
            />
            {inVehicle ? (
                <>
                    <VirtualButton
                        id="lights"
                        label="Lights"
                        buttonWrapperStyle={makePillWrapper(
                            TOP_ANCHOR,
                            "calc(max(12px, env(safe-area-inset-right)) + 62px)",
                            58,
                        )}
                        buttonCapStyle={PILL_CAP_STYLE}
                    />
                    {!isFlight ? (
                        <VirtualButton
                            id="flip"
                            label="Flip"
                            buttonWrapperStyle={makePillWrapper(
                                TOP_ANCHOR,
                                "calc(max(12px, env(safe-area-inset-right)) + 126px)",
                                54,
                            )}
                            buttonCapStyle={PILL_CAP_STYLE}
                        />
                    ) : null}
                </>
            ) : null}

            {/* Bottom-right mode-adaptive thumb cluster */}
            {!inVehicle ? (
                <>
                    <VirtualButton
                        id="jump"
                        label="Jump"
                        buttonWrapperStyle={makeBtnWrapper(
                            64,
                            "calc(max(14px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 6px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(64, false)}
                    />
                    <VirtualButton
                        id="fire"
                        label="Fire"
                        onDragDelta={handleAimDrag}
                        buttonWrapperStyle={makeBtnWrapper(
                            62,
                            "calc(max(14px, env(safe-area-inset-right)) + 78px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 14px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(62, true)}
                    />
                    <VirtualButton
                        id="run"
                        label="Sprint"
                        buttonWrapperStyle={makeBtnWrapper(
                            54,
                            "calc(max(14px, env(safe-area-inset-right)) + 8px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 82px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(54, false)}
                    />
                    <VirtualButton
                        id="interact"
                        label={nearVehicle ? "Drive" : "Use"}
                        buttonWrapperStyle={makeBtnWrapper(
                            56,
                            "calc(max(14px, env(safe-area-inset-right)) + 74px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 86px)",
                            nearVehicle,
                        )}
                        buttonCapStyle={makeBtnCap(56, nearVehicle)}
                    />
                </>
            ) : isFlight ? (
                <>
                    <Joystick
                        id="right"
                        joystickMaxRadius={50}
                        joystickWrapperStyle={{
                            ...NO_CALLOUT_STYLE,
                            position: "fixed",
                            right: "max(10px, env(safe-area-inset-right))",
                            bottom: "max(10px, env(safe-area-inset-bottom))",
                            width: "156px",
                            height: "156px",
                            zIndex: 130,
                        }}
                        joystickBaseStyle={JOY_BASE_STYLE}
                        joystickKnobStyle={JOY_KNOB_STYLE}
                    />
                    <VirtualButton
                        id="jump"
                        label="Climb"
                        buttonWrapperStyle={makeBtnWrapper(
                            52,
                            "calc(max(14px, env(safe-area-inset-right)) + 8px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 170px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(52, true)}
                    />
                    <VirtualButton
                        id="brake"
                        label="Drop"
                        buttonWrapperStyle={makeBtnWrapper(
                            52,
                            "calc(max(14px, env(safe-area-inset-right)) + 68px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 170px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(52, false)}
                    />
                    <VirtualButton
                        id="interact"
                        label="Exit"
                        buttonWrapperStyle={makeBtnWrapper(
                            48,
                            "calc(max(14px, env(safe-area-inset-right)) + 128px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 172px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(48, false)}
                    />
                </>
            ) : (
                <>
                    {/* Placed cleanly above the 156x156 left steering joystick so zero hit areas overlap */}
                    <VirtualButton
                        id="fire"
                        label="Fire"
                        onDragDelta={handleAimDrag}
                        buttonWrapperStyle={{
                            ...NO_CALLOUT_STYLE,
                            position: "fixed",
                            left: "calc(max(12px, env(safe-area-inset-left)) + 8px)",
                            bottom: "calc(max(12px, env(safe-area-inset-bottom)) + 168px)",
                            width: "56px",
                            height: "56px",
                            zIndex: 130,
                            background: "rgba(245, 158, 11, 0.24)",
                            border: "1.5px solid rgba(245, 158, 11, 0.9)",
                            borderRadius: "50%",
                            boxShadow: "0 2px 10px rgba(0, 0, 0, 0.4)",
                        }}
                        buttonCapStyle={makeBtnCap(56, true)}
                    />
                    <VirtualButton
                        id="forward"
                        label="Gas"
                        buttonWrapperStyle={makeBtnWrapper(
                            68,
                            "calc(max(14px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 8px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(68, true)}
                    />
                    <VirtualButton
                        id="backward"
                        label="Rev"
                        buttonWrapperStyle={makeBtnWrapper(
                            56,
                            "calc(max(14px, env(safe-area-inset-right)) + 82px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 10px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(56, false)}
                    />
                    <VirtualButton
                        id="brake"
                        label="Brake"
                        buttonWrapperStyle={makeBtnWrapper(
                            54,
                            "calc(max(14px, env(safe-area-inset-right)) + 146px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 12px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(54, false)}
                    />
                    <VirtualButton
                        id="run"
                        label="Boost"
                        buttonWrapperStyle={makeBtnWrapper(
                            54,
                            "calc(max(14px, env(safe-area-inset-right)) + 10px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 86px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(54, false)}
                    />
                    <VirtualButton
                        id="interact"
                        label="Exit"
                        buttonWrapperStyle={makeBtnWrapper(
                            50,
                            "calc(max(14px, env(safe-area-inset-right)) + 76px)",
                            "calc(max(14px, env(safe-area-inset-bottom)) + 86px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(50, false)}
                    />
                </>
            )}
        </>
    );
}
