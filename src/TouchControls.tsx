import React, { useEffect, useState } from "react";
import { Joystick, VirtualButton } from "@pinkaphant/ecctrl/input";
import { usePilotSession } from "./ecs/index.ts";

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

const FONT_STACK = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

const JOY_BASE_STYLE: React.CSSProperties = {
    width: "112px",
    height: "112px",
    background: "rgba(10, 14, 20, 0.56)",
    border: "1.5px solid rgba(148, 163, 184, 0.42)",
    boxShadow: "inset 0 0 0 1px rgba(245, 158, 11, 0.14)",
};

const JOY_KNOB_STYLE: React.CSSProperties = {
    width: "54px",
    height: "54px",
    background: "rgba(241, 245, 249, 0.88)",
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
        position: "fixed",
        right: rightExpr,
        bottom: bottomExpr,
        width: `${size}px`,
        height: `${size}px`,
        zIndex: 130,
        background: accent ? "rgba(245, 158, 11, 0.24)" : "rgba(10, 14, 20, 0.62)",
        border: accent ? "1.5px solid rgba(245, 158, 11, 0.9)" : "1.5px solid rgba(148, 163, 184, 0.42)",
        borderRadius: "50%",
        boxShadow: "0 2px 10px rgba(0, 0, 0, 0.4)",
    };
}

function makeBtnCap(size: number, accent = false): React.CSSProperties {
    const inner = Math.max(30, size - 10);
    return {
        width: `${inner}px`,
        height: `${inner}px`,
        background: accent ? "rgba(245, 158, 11, 0.92)" : "rgba(18, 24, 34, 0.88)",
        color: accent ? "#0b0f14" : "#f1f5f9",
        fontFamily: FONT_STACK,
        fontSize: size >= 58 ? "11px" : "10px",
        fontWeight: 700,
        letterSpacing: "0.04em",
        borderRadius: "50%",
    };
}

function makePillWrapper(topExpr: string, rightExpr: string): React.CSSProperties {
    return {
        position: "fixed",
        top: topExpr,
        right: rightExpr,
        width: "52px",
        height: "36px",
        zIndex: 130,
        background: "rgba(10, 14, 20, 0.7)",
        border: "1px solid rgba(148, 163, 184, 0.4)",
        borderRadius: "4px",
    };
}

const PILL_CAP_STYLE: React.CSSProperties = {
    width: "48px",
    height: "32px",
    background: "transparent",
    color: "#e2e8f0",
    fontFamily: FONT_STACK,
    fontSize: "10px",
    fontWeight: 700,
    letterSpacing: "0.05em",
    borderRadius: "3px",
};

/**
 * Multi-touch mobile controls backed directly by `@pinkaphant/ecctrl/input` (`Joystick` + `VirtualButton`).
 * Mutates `useJoystickStore` / `useButtonStore` imperatively so `usePilotDriver`, `<SuikaCannon>`, and `<Toolgun>`
 * consume touch input at 60/120 Hz with zero React re-renders per frame.
 */
export function TouchControls({ mode = "auto" }: TouchControlsProps = {}): React.JSX.Element | null {
    const session = usePilotSession();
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

    if (controlsHidden) {
        return (
            <button
                type="button"
                onClick={() => {
                    setControlsHidden(false);
                    window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
                }}
                style={{
                    position: "fixed",
                    top: "max(12px, env(safe-area-inset-top))",
                    right: "max(12px, env(safe-area-inset-right))",
                    height: 32,
                    padding: "0 10px",
                    zIndex: 135,
                    background: "rgba(10, 14, 20, 0.72)",
                    border: "1px solid rgba(148, 163, 184, 0.4)",
                    borderRadius: 4,
                    color: "#e2e8f0",
                    fontFamily: FONT_STACK,
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: "0.05em",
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
                    position: "fixed",
                    top: "calc(max(12px, env(safe-area-inset-top)) + 42px)",
                    right: "max(12px, env(safe-area-inset-right))",
                    width: 52,
                    height: 30,
                    zIndex: 135,
                    background: "rgba(10, 14, 20, 0.7)",
                    border: "1px solid rgba(148, 163, 184, 0.36)",
                    borderRadius: 4,
                    color: "#94a3b8",
                    fontFamily: FONT_STACK,
                    fontSize: 9,
                    fontWeight: 700,
                    letterSpacing: "0.05em",
                    cursor: "pointer",
                }}
            >
                HIDE
            </button>
            {!inVehicle ? (
                <button
                    type="button"
                    aria-label="Open Studio"
                    onClick={() => window.dispatchEvent(new CustomEvent("kolmo:toggle-studio"))}
                    style={{
                        position: "fixed",
                        top: "max(12px, env(safe-area-inset-top))",
                        right: "calc(max(12px, env(safe-area-inset-right)) + 60px)",
                        height: 36,
                        padding: "0 10px",
                        zIndex: 135,
                        background: "rgba(14, 116, 144, 0.28)",
                        border: "1px solid rgba(56, 189, 248, 0.72)",
                        borderRadius: 4,
                        color: "#e0f2fe",
                        fontFamily: FONT_STACK,
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: "0.05em",
                        cursor: "pointer",
                    }}
                >
                    MAKE ✦
                </button>
            ) : null}
            <Joystick
                id="left"
                joystickMaxRadius={50}
                joystickWrapperStyle={{
                    position: "fixed",
                    left: "max(10px, env(safe-area-inset-left))",
                    bottom: "max(10px, env(safe-area-inset-bottom))",
                    width: "160px",
                    height: "160px",
                    zIndex: 130,
                }}
                joystickBaseStyle={JOY_BASE_STYLE}
                joystickKnobStyle={JOY_KNOB_STYLE}
            />

            {/* Top-right compact camera / headlights pills */}
            <VirtualButton
                id="view"
                label={session.perspective === "fps" ? "TPS" : "FPS"}
                buttonWrapperStyle={makePillWrapper("max(12px, env(safe-area-inset-top))", "max(12px, env(safe-area-inset-right))")}
                buttonCapStyle={PILL_CAP_STYLE}
            />
            {inVehicle ? (
                <>
                    <VirtualButton
                        id="lights"
                        label="LIT"
                        buttonWrapperStyle={makePillWrapper(
                            "max(12px, env(safe-area-inset-top))",
                            "calc(max(12px, env(safe-area-inset-right)) + 60px)",
                        )}
                        buttonCapStyle={PILL_CAP_STYLE}
                    />
                    {!isFlight ? (
                        <VirtualButton
                            id="flip"
                            label="FLIP"
                            buttonWrapperStyle={makePillWrapper(
                                "max(12px, env(safe-area-inset-top))",
                                "calc(max(12px, env(safe-area-inset-right)) + 120px)",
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
                        label="JUMP"
                        buttonWrapperStyle={makeBtnWrapper(
                            66,
                            "calc(max(16px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 6px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(66, false)}
                    />
                    <VirtualButton
                        id="fire"
                        label="FIRE"
                        buttonWrapperStyle={makeBtnWrapper(
                            60,
                            "calc(max(16px, env(safe-area-inset-right)) + 80px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 16px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(60, true)}
                    />
                    <VirtualButton
                        id="run"
                        label="RUN"
                        buttonWrapperStyle={makeBtnWrapper(
                            52,
                            "calc(max(16px, env(safe-area-inset-right)) + 8px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 84px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(52, false)}
                    />
                    <VirtualButton
                        id="interact"
                        label={nearVehicle ? "DRIVE" : "USE"}
                        buttonWrapperStyle={makeBtnWrapper(
                            56,
                            "calc(max(16px, env(safe-area-inset-right)) + 74px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 86px)",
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
                            position: "fixed",
                            right: "max(10px, env(safe-area-inset-right))",
                            bottom: "max(10px, env(safe-area-inset-bottom))",
                            width: "160px",
                            height: "160px",
                            zIndex: 130,
                        }}
                        joystickBaseStyle={JOY_BASE_STYLE}
                        joystickKnobStyle={JOY_KNOB_STYLE}
                    />
                    <VirtualButton
                        id="fire"
                        label="FIRE"
                        buttonWrapperStyle={makeBtnWrapper(
                            54,
                            "calc(max(16px, env(safe-area-inset-right)) + 16px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 168px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(54, true)}
                    />
                    <VirtualButton
                        id="interact"
                        label="EXIT"
                        buttonWrapperStyle={makeBtnWrapper(
                            48,
                            "calc(max(16px, env(safe-area-inset-right)) + 82px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 170px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(48, false)}
                    />
                </>
            ) : (
                <>
                    <VirtualButton
                        id="fire"
                        label="FIRE"
                        buttonWrapperStyle={{
                            position: "fixed",
                            left: "max(16px, env(safe-area-inset-left))",
                            bottom: "calc(max(18px, env(safe-area-inset-bottom)) + 108px)",
                            width: "64px",
                            height: "64px",
                            zIndex: 130,
                            background: "rgba(214, 178, 94, 0.28)",
                            border: "1.5px solid rgba(214, 178, 94, 0.95)",
                            borderRadius: "50%",
                            boxShadow: "0 2px 10px rgba(0, 0, 0, 0.4)",
                        }}
                        buttonCapStyle={makeBtnCap(64, true)}
                    />
                    <VirtualButton
                        id="forward"
                        label="GAS"
                        buttonWrapperStyle={makeBtnWrapper(
                            68,
                            "calc(max(16px, env(safe-area-inset-right)) + 4px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 10px)",
                            true,
                        )}
                        buttonCapStyle={makeBtnCap(68, true)}
                    />
                    <VirtualButton
                        id="backward"
                        label="REV"
                        buttonWrapperStyle={makeBtnWrapper(
                            58,
                            "calc(max(16px, env(safe-area-inset-right)) + 82px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 14px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(58, false)}
                    />
                    <VirtualButton
                        id="run"
                        label="BOOST"
                        buttonWrapperStyle={makeBtnWrapper(
                            54,
                            "calc(max(16px, env(safe-area-inset-right)) + 10px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 88px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(54, false)}
                    />
                    <VirtualButton
                        id="interact"
                        label="EXIT"
                        buttonWrapperStyle={makeBtnWrapper(
                            50,
                            "calc(max(16px, env(safe-area-inset-right)) + 78px)",
                            "calc(max(18px, env(safe-area-inset-bottom)) + 86px)",
                            false,
                        )}
                        buttonCapStyle={makeBtnCap(50, false)}
                    />
                </>
            )}
        </>
    );
}
