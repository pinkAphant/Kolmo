// Kolmo's one r3f Canvas. Every view claims it with <Stage>: the canvas moves into that view's
// stage element and renders that view's scene. The newest claim owns it, so a dialog's preview
// can take the stage from the view behind it and hand it back when it closes.
import { Fragment, Suspense, useId, useLayoutEffect, useRef, useSyncExternalStore, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Physics } from "@pinkaphant/react-three-rapier";
import { TimeControl } from "@pinkaphant/ecctrl/time";
import { configureSharedKtx2Renderer } from "@khr3/core/bundle";

type Claim = { id: string; slot: HTMLElement; scene: ReactNode; missed?: (event: MouseEvent) => void };

let claims: readonly Claim[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const owner = () => claims.at(-1);
function publish(next: readonly Claim[]) {
    claims = next;
    for (const listener of listeners) listener();
}

// Moving a canvas element keeps its WebGL or WebGPU context, so switching views never rebuilds the renderer.
const host = document.createElement("div");
host.className = "kolmo-canvas";

// React routes an event by its component tree, and the Canvas belongs to StageCanvas, not to the view
// it sits in. These events go on to the view from its stage element, so the view's own file drop and
// context-menu handlers still see what lands on the canvas.
for (const type of ["contextmenu", "dragenter", "dragover", "dragleave", "drop"] as const) {
    host.addEventListener(type, event => {
        const slot = host.parentElement;
        if (!slot) return;
        event.stopPropagation();
        const EventType = event.constructor as typeof Event;
        if (!slot.dispatchEvent(new EventType(event.type, event))) event.preventDefault();
    });
}

/** The view's stage element. Its children are the view's r3f scene. */
export function Stage({ children, missed, ...props }: HTMLAttributes<HTMLDivElement> & {
    children: ReactNode;
    /** A click on the canvas that hit nothing with a handler. */
    missed?: (event: MouseEvent) => void;
}) {
    const id = useId();
    const slot = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        publish([...claims, { id, slot: slot.current!, scene: null }]);
        return () => publish(claims.filter(claim => claim.id !== id));
    }, [id]);
    useLayoutEffect(() => {
        publish(claims.map(claim => claim.id === id ? { ...claim, scene: children, missed } : claim));
    });
    return <div ref={slot} {...props} className={"kolmo-stage" + (props.className ? " " + props.className : "")} />;
}

// Whether the one physics world runs. Views toggle it with setPlaying and read it with usePlaying.
let playing = false;
const playListeners = new Set<() => void>();
export function setPlaying(next: boolean) {
    if (playing === next) return;
    playing = next;
    for (const listener of playListeners) listener();
}
export function usePlaying() {
    return useSyncExternalStore(listener => { playListeners.add(listener); return () => { playListeners.delete(listener); }; }, () => playing);
}

/**
 * The world only steps when TimeControl steps it. The canvas draws on demand, so while the world
 * plays each frame asks for the next.
 */
function Clock() {
    const running = usePlaying();
    const invalidate = useThree(state => state.invalidate);
    useFrame(() => { if (running) invalidate(); });
    useLayoutEffect(() => { if (running) invalidate(); }, [running, invalidate]);
    return <TimeControl paused={!running} />;
}

function Scene() {
    const claim = useSyncExternalStore(subscribe, owner);
    const invalidate = useThree(state => state.invalidate);
    useLayoutEffect(() => { invalidate(); }, [claim, invalidate]);
    // Keyed by claim, so a view's scene never inherits another view's objects.
    return claim ? <Fragment key={claim.id}>{claim.scene}</Fragment> : null;
}

/** Mount once, beside the app. Views bring their own cameras and controls with makeDefault. */
export function StageCanvas() {
    const slot = useSyncExternalStore(subscribe, () => owner()?.slot);
    // Outside the Canvas: r3f only creates its renderer once its container has a size.
    useLayoutEffect(() => {
        if (slot) slot.appendChild(host);
        else host.remove();
    }, [slot]);
    return createPortal(
        <Canvas frameloop="demand" dpr={[1, 2]} renderer={{ shadows: true, antialias: true, alpha: true }}
            // uikit and drei controls both ask for touch-action none so touch gestures reach the canvas.
            style={{ touchAction: "none" }}
            onCreated={({ renderer }) => configureSharedKtx2Renderer(renderer)}
            onPointerMissed={event => owner()?.missed?.(event)}>
            {/* Kolmo's one physics world. Rapier loads before the first scene draws. */}
            <Suspense fallback={null}>
                <Physics paused timeStep="vary">
                    <Clock />
                    <Scene />
                </Physics>
            </Suspense>
        </Canvas>,
        host,
    );
}
