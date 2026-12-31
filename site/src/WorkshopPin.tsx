import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThree } from "@react-three/fiber";
import { Billboard } from "@pinkaphant/drei/core/Billboard.js";
import { Center } from "@pinkaphant/drei/core/Center.js";
import { ScreenSizer } from "@pinkaphant/drei/core/ScreenSizer.js";
import { PivotControls } from "@pinkaphant/drei/web/pivotControls/index.js";
import { Html } from "@pinkaphant/drei/web/Html.js";
import { Container, Fullscreen, Text } from "@pinkaphant/uikit";
import { batch, computed, signal } from "@preact/signals-core";
import { dragCadParam } from "@khr3/cad";
import { Vector3, type Vector3Tuple } from "three";
import type { WorkshopDocument } from "../../src/workstation.ts";
import type { Pin, workshopEdits } from "./workshopEdits.ts";

export type PinProps = {
    doc: WorkshopDocument;
    edits: ReturnType<typeof workshopEdits>;
    selectedPin?: string;
    dragging?: string;
    distanceAt?: (position: Vector3Tuple) => number | null;
    onPatch: (patch: Record<string, number>) => void;
    onPinSelect: (id: string) => void;
};

function measurements() {
    const residual = signal(0);
    const surface = signal<number | null>(null);
    const text = computed(() => {
        const miss = residual.value ? residual.value + " mm from pointer" : "On target";
        return surface.value == null ? miss : miss + "    /    Reference " + surface.value.toFixed(1) + " mm";
    });
    return { residual, surface, text };
}

// PivotControls supplies world motion. Only Kolmo knows the active recipe, constraints
// and the Alt mapping from vertical travel to depth in the current view.
export function WorkshopPin({ h, doc, edits, selectedPin, dragging, distanceAt, onPatch, onPinSelect, depth }: PinProps & {
    h: Pin;
    depth: { current: boolean };
}) {
    const camera = useThree(s => s.camera);
    const host = useThree(s => s.renderer.domElement.parentElement!);
    const portal = useMemo(() => ({ current: host }), [host]);
    const controls = useThree(s => s.controls);
    const [revision, reset] = useState(0);
    const target = useRef(new Vector3());
    const display = useMemo(() => measurements(), []);
    const active = dragging === h.id;
    function focusPin() {
        edits.focus(h);
        onPinSelect(h.id);
    }
    useEffect(() => {
        if (!active) return;
        // Drei ends its drag on pointerup. A canceled capture needs to clear its slider as well.
        function cancel() {
            if (edits.read()?.drag?.id !== h.id) return;
            if (controls && "enabled" in controls) controls.enabled = true;
            edits.end();
            reset(n => n + 1);
        }
        window.addEventListener("blur", cancel);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("lostpointercapture", cancel);
        return () => {
            window.removeEventListener("blur", cancel);
            window.removeEventListener("pointercancel", cancel);
            window.removeEventListener("lostpointercapture", cancel);
        };
    }, [active, controls, edits, h.id]);
    useLayoutEffect(() => {
        if (!active) return;
        const miss = target.current.clone().sub(new Vector3(...h.position)).applyQuaternion(camera.quaternion.clone().invert());
        batch(() => {
            display.residual.value = Math.round(Math.hypot(miss.x, miss.y) * 1000);
            display.surface.value = distanceAt?.(h.position) ?? null;
        });
    }, [active, camera, display, h.position, distanceAt]);

    function move(delta: Vector3) {
        const start = edits.read().drag;
        if (!start || start.id !== h.id) return;
        const q = camera.quaternion;
        if ("move" in start) {
            if (depth.current) {
                const vertical = delta.applyQuaternion(q.clone().invert()).y;
                delta.set(0, 0, vertical).applyQuaternion(q);
            }
            // A stray sub-picometer on an orthogonal axis would edit an unrelated section.
            const motion = delta.toArray().map(n => Math.abs(n) < 1e-12 ? 0 : n) as Vector3Tuple;
            target.current.fromArray(start.position).add(delta);
            onPatch(start.move(motion));
        } else {
            // KHR3 expects motion along its 3D tangent. Account for camera foreshortening.
            const tangent = new Vector3(...start.tangent);
            const projected = tangent.clone().projectOnPlane(new Vector3(0, 0, 1).applyQuaternion(q));
            if (projected.lengthSq() < 1e-12) return;
            const travel = tangent.multiplyScalar(delta.dot(projected) / projected.lengthSq());
            target.current.fromArray(start.position).add(delta);
            onPatch({ [start.id]: dragCadParam(start, travel.toArray()) });
        }
    }

    return <>
        <Billboard position={h.position}>
            <ScreenSizer>
                <group scale={96}>
                    <Center precise={false}>
                        <PivotControls
                            key={revision} visible={false} fixed scale={96} autoTransform={false} activeAxes={[true, true, false]}
                            disableAxes disableRotations disableScaling depthTest={false}
                            userData={{ workshopPin: h.id }}
                            onDragStart={() => {
                                target.current.fromArray(h.position);
                                edits.begin(doc, h);
                                onPinSelect(h.id);
                            }}
                            onDrag={(_local, _step, _world, motion) => move(new Vector3().setFromMatrixPosition(motion))}
                            onDragEnd={edits.end}
                        />
                    </Center>
                </group>
            </ScreenSizer>
        </Billboard>
        {/* Drei has no keyboard nudging or focusable, named target. Pointer input bubbles to R3F. */}
        <Html portal={portal} center position={h.position} zIndexRange={[6, 1]}>
            <button type="button" className="cad-pin" aria-label={h.label} aria-pressed={selectedPin === h.id}
                data-guide={"guide" in h && h.guide ? h.id : undefined}
                onFocus={focusPin} onClick={focusPin}
                title={h.label + " · " + ("move" in h ? h.position.map(n => Math.round(n * 1000)).join(", ") + " mm" : h.value + " " + h.unit)}
                onKeyDown={(e) => {
                    if (!["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft"].includes(e.key)) return;
                    e.preventDefault();
                    const step = (e.shiftKey ? 0.001 : 0.01) * (e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : -1);
                    if ("move" in h) {
                        const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
                        const delta = new Vector3(vertical ? 0 : step, vertical ? step : 0, 0).applyQuaternion(camera.quaternion);
                        onPatch(h.move(delta.toArray()));
                    } else {
                        onPatch({ [h.id]: Math.min(h.max, Math.max(h.min, h.value + Math.sign(step) * h.step * (e.shiftKey ? 1 : 10))) });
                    }
                }}>
                <span>{h.label}</span>
            </button>
        </Html>
        {active && <Fullscreen pointerEvents="none" justifyContent="center" alignItems="flex-end" paddingBottom={80}>
            <Container backgroundColor="#101714f0" borderRadius={8} paddingX={14} paddingY={8} gap={10}>
                <Text fontSize={13} color="#c5f4aa">{h.label}</Text>
                <Text fontSize={13} color="#ffffff">{display.text}</Text>
            </Container>
        </Fullscreen>}
    </>;
}

export function FrontHubMark({ point, retry }: { point: Vector3; retry: () => void }) {
    return <>
        <Billboard position={point}>
            <ScreenSizer>
                <mesh renderOrder={30} raycast={() => {}}>
                    <ringGeometry args={[10, 14, 40]} />
                    <meshBasicMaterial color="#13241b" depthTest={false} depthWrite={false} transparent />
                </mesh>
                <mesh renderOrder={31} raycast={() => {}}>
                    <ringGeometry args={[11, 13, 40]} />
                    <meshBasicMaterial color="#ffca61" depthTest={false} depthWrite={false} transparent />
                </mesh>
            </ScreenSizer>
        </Billboard>
        <Fullscreen justifyContent="center" alignItems="flex-end" paddingBottom={132}>
            <Container backgroundColor="#18291f" hover={{backgroundColor:"#33543b"}} borderRadius={8}
                paddingX={14} paddingY={8} onClick={e => { e.stopPropagation(); retry(); }}>
                <Text color="#ffda91" fontSize={13}>Redo front mark</Text>
            </Container>
        </Fullscreen>
    </>;
}
