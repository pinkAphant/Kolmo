import { useEffect, useRef } from "react";
import { ArrowUp, CircleStop, Crosshair, DoorOpen, Eye, Hand, Menu } from "lucide-react";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { kolmoActions, useWorld } from "../../src/ecs/index.ts";
import { usePlay } from "../../src/playContext.ts";

const MARK = { size: 18, strokeWidth: 1.6, "aria-hidden": true } as const;

export interface MobileHudProps {
    readonly context: "foot" | "driving";
    readonly onOpenMenu: () => void;
}

const MAX_RADIUS = 54;

/** Landscape HUD. Movement, look, fire, and view toggle write into the same driver/button stores the keyboard uses. */
export function MobileHud({ context, onOpenMenu }: MobileHudProps): React.JSX.Element {
    const world = useWorld();
    const { pushLook, setTouchAxes, resetTouch } = usePlay().input!;
    const joyBaseRef = useRef<HTMLDivElement>(null);
    const joyKnobRef = useRef<HTMLDivElement>(null);
    const leftTouch = useRef<{ id: number; ox: number; oy: number } | null>(null);
    const rightTouch = useRef<{ id: number; lx: number; ly: number } | null>(null);

    // A button unmounted mid-press never sees its pointerup.
    useEffect(
        () => () => {
            resetTouch();
            useButtonStore.getState().setButtonActive("fire", false);
        },
        [resetTouch],
    );

    const endLeft = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (!leftTouch.current || leftTouch.current.id !== event.pointerId) return;
        leftTouch.current = null;
        setTouchAxes({ x: 0, y: 0 });
        if (joyBaseRef.current) joyBaseRef.current.style.opacity = "0";
    };

    const setFire = (active: boolean): void => {
        useButtonStore.getState().setButtonActive("fire", active);
    };

    return (
        <div className="kolmo-hud" data-kolmo-hud onContextMenu={(event) => event.preventDefault()}>
            <div
                className="kolmo-touch-left"
                onPointerDown={(event) => {
                    if (leftTouch.current) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    leftTouch.current = { id: event.pointerId, ox: event.clientX, oy: event.clientY };
                    const base = joyBaseRef.current;
                    if (base) {
                        base.style.opacity = "1";
                        base.style.transform = `translate3d(${event.clientX - 64}px, ${event.clientY - 64}px, 0)`;
                    }
                    if (joyKnobRef.current) joyKnobRef.current.style.transform = "translate3d(0px, 0px, 0)";
                }}
                onPointerMove={(event) => {
                    const active = leftTouch.current;
                    if (!active || active.id !== event.pointerId) return;
                    const dx = event.clientX - active.ox;
                    const dy = event.clientY - active.oy;
                    const dist = Math.hypot(dx, dy) || 1;
                    const clamped = Math.min(dist, MAX_RADIUS);
                    const kx = (dx / dist) * clamped;
                    const ky = (dy / dist) * clamped;
                    if (joyKnobRef.current) joyKnobRef.current.style.transform = `translate3d(${kx}px, ${ky}px, 0)`;
                    const mag = clamped / MAX_RADIUS;
                    setTouchAxes(mag < 0.12 ? { x: 0, y: 0 } : { x: kx / MAX_RADIUS, y: -ky / MAX_RADIUS });
                }}
                onPointerUp={endLeft}
                onPointerCancel={endLeft}
            />
            <div
                className="kolmo-touch-right"
                data-kolmo-look
                onPointerDown={(event) => {
                    if (rightTouch.current) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    rightTouch.current = { id: event.pointerId, lx: event.clientX, ly: event.clientY };
                }}
                onPointerMove={(event) => {
                    const active = rightTouch.current;
                    if (!active || active.id !== event.pointerId) return;
                    pushLook(event.clientX - active.lx, event.clientY - active.ly);
                    active.lx = event.clientX;
                    active.ly = event.clientY;
                }}
                onPointerUp={(event) => {
                    if (rightTouch.current?.id === event.pointerId) rightTouch.current = null;
                }}
                onPointerCancel={(event) => {
                    if (rightTouch.current?.id === event.pointerId) rightTouch.current = null;
                }}
            />
            <div ref={joyBaseRef} className="kolmo-joy-base">
                <div ref={joyKnobRef} className="kolmo-joy-knob" />
            </div>
            <div className="kolmo-hud-top">
                <button type="button" className="kolmo-hud-icon-btn" aria-label="Menu" onClick={onOpenMenu}><Menu {...MARK} /></button>
                <button
                    type="button"
                    className="kolmo-hud-icon-btn"
                    aria-label="Toggle camera view"
                    onClick={() => kolmoActions(world).togglePerspective()}
                >
                    <Eye {...MARK} />
                </button>
            </div>
            {context === "foot" ? (
                <svg className="kolmo-crosshair" width="18" height="18" viewBox="0 0 18 18" aria-hidden>
                    <path d="M9 2v3.5M9 12.5V16M2 9h3.5M12.5 9H16" stroke="currentColor" strokeWidth="1.6" />
                </svg>
            ) : null}
            <div className="kolmo-actions">
                {context === "foot" ? (
                    <>
                        <button
                            type="button"
                            className="kolmo-action-btn is-fire"
                            onPointerDown={() => setFire(true)}
                            onPointerUp={() => setFire(false)}
                            onPointerCancel={() => setFire(false)}
                        >
                            <Crosshair {...MARK} /><span>Fire</span>
                        </button>
                        <button type="button" className="kolmo-action-btn is-jump" onPointerDown={() => setTouchAxes({ jump: true })} onPointerUp={() => setTouchAxes({ jump: false })} onPointerCancel={() => setTouchAxes({ jump: false })}><ArrowUp {...MARK} /><span>Jump</span></button>
                        <button type="button" className="kolmo-action-btn is-interact" onPointerDown={() => setTouchAxes({ interact: true })} onPointerUp={() => setTouchAxes({ interact: false })} onPointerCancel={() => setTouchAxes({ interact: false })}><Hand {...MARK} /><span>Use</span></button>
                    </>
                ) : (
                    <>
                        <button type="button" className="kolmo-action-btn is-interact" onPointerDown={() => setTouchAxes({ interact: true })} onPointerUp={() => setTouchAxes({ interact: false })} onPointerCancel={() => setTouchAxes({ interact: false })}><DoorOpen {...MARK} /><span>Exit</span></button>
                        <button type="button" className="kolmo-action-btn is-jump" onPointerDown={() => setTouchAxes({ brake: true })} onPointerUp={() => setTouchAxes({ brake: false })} onPointerCancel={() => setTouchAxes({ brake: false })}><CircleStop {...MARK} /><span>Brake</span></button>
                    </>
                )}
            </div>
        </div>
    );
}
