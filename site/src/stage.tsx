// Kolmo's one r3f Canvas. Every view claims it with <Stage>: the canvas moves into that view's
// stage element and renders that view's scene. The newest claim owns it, so a dialog's preview
// can take the stage from the view behind it and hand it back when it closes.
import { Fragment, useId, useLayoutEffect, useRef, useSyncExternalStore, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Canvas, useThree } from "@react-three/fiber";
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
            <Scene />
        </Canvas>,
        host,
    );
}
