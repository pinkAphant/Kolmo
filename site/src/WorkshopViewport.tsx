import { useEffect, useLayoutEffect, useMemo, useRef, type ComponentRef, type RefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@pinkaphant/drei/core/OrbitControls.js";
import { OrthographicCamera } from "@pinkaphant/drei/core/OrthographicCamera.js";
import { Stage } from "./stage.tsx";
import { orientation } from "./referenceDistance.ts";
import { Line2 } from "three/addons/lines/webgpu/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { Bvh } from "@pinkaphant/drei/core/Bvh.js";
import { FrontHubMark, WorkshopPin, type PinProps } from "./WorkshopPin.tsx";
import * as T from "three";
import { LineSegments2 } from "three/addons/lines/webgpu/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { Line2NodeMaterial } from "three/webgpu";
import { clone as cloneRig } from "three/examples/jsm/utils/SkeletonUtils.js";
import { type CadParamDescriptor } from "../../src/cad/workshopSchema.ts";
import { carFitPoints, buildWorkshop, type FitPoint, type FitView, type WorkshopDocument } from "../../src/workstation.ts";
import { disposeRigBundle } from "../../src/cars/index.ts";

export type LiveDragRef = RefObject<{
    pending: WorkshopDocument | null;
    dirty: boolean;
    invalidate: (() => void) | null;
}>;

type Props = PinProps & {
    model: ReturnType<typeof buildWorkshop>;
    liveDragRef: LiveDragRef;
    frame: number;
    ghost: T.Object3D | null;
    opacity: number;
    /** Direction the author was already looking from. */
    viewFrom?: readonly number[];
    cameraView: FitView | "3D" | "Sculpt";
    view: FitView | "3D" | "Sculpt";
    frontMark?: T.Vector3;
    retryMark: () => void;
    onSelect: (id: string) => void;
    selection: string;
    outline: boolean;
    mode: "Finish" | "Panels" | "Wire";
    mark?: (p: T.Vector3) => void;
};
const directions: Record<Props["view"], T.Vector3Tuple> = {
    Sculpt: [1, .42, 1.2], "3D": [1, 0.42, 1.2], Side: [1, 0, 0], Front: [0, 0, 1], Rear: [0, 0, -1], Top: [0, 1, 0],
};
function Camera({ model, frame, doc, cameraView:view, viewFrom }: Props) {
    const { camera, gl, size, invalidate } = useThree();
    const controls = useRef<ComponentRef<typeof OrbitControls>>(null);

    // Fit only on open, resize or alignment changes. A landmark drag rebuilds the model.
    useLayoutEffect(() => {
        const control = controls.current!;
        const bounds = new T.Box3().setFromObject(model.bundle.scene);
        const center = bounds.getCenter(control.target);
        const radius = Math.max(0.01, bounds.getBoundingSphere(new T.Sphere()).radius);
        const direction = new T.Vector3(...(view === "3D" && viewFrom ? viewFrom : directions[view])).normalize();
        camera.up.set(0, view === "Top" ? 0 : 1, view === "Top" ? -1 : 0);
        camera.position.copy(center).addScaledVector(direction, radius * 4);
        camera.near = 0.001;
        camera.far = radius * 60;
        camera.lookAt(center);
        control.update();
        camera.updateMatrixWorld();
        const span = bounds.applyMatrix4(camera.matrixWorldInverse).getSize(new T.Vector3());
        camera.zoom = 0.77 * Math.min(size.width / span.x, size.height / span.y);
        camera.updateProjectionMatrix();
        invalidate();
    }, [camera, frame, size.width, size.height, doc.key, view, invalidate]);

    // Bind only to the canvas so a drag on a sibling Html handle never orbits.
    return (
        <OrbitControls
            makeDefault ref={controls}
            domElement={gl.domElement}
            enableRotate
            enableDamping={false}
        />
    );
}
function Guide({ points, color }: { points: (T.Vector3 | T.Vector3Tuple)[]; color: string }) {
    const line = useMemo(() => {
        const geometry = new LineGeometry().setPositions(points.flatMap(p => Array.isArray(p) ? p : p.toArray()));
        const material = new Line2NodeMaterial({ color, depthTest: false, depthWrite: false, transparent: true });
        material.linewidth = 2;
        const object = new Line2(geometry, material);
        object.renderOrder = 20;
        object.raycast = () => {};
        return object;
    }, [points, color]);
    useEffect(() => () => {
        line.geometry.dispose();
        line.material.dispose();
    }, [line]);
    return <primitive object={line} />;
}

// A separate overlay keeps selection out of the exported GLB, reference and rigid bodies.
function SelectedEdges({ model, selection }: Props) {
    const overlay = useRef<T.Group>(null);
    const invalidate = useThree(s => s.invalidate);
    useLayoutEffect(() => {
        const { bodies, wheels } = model.bundle;
        const roots = new Set([...bodies, ...wheels].map(b => b.object));
        const root = [...bodies, ...wheels].find(b => b.nodeName === selection)?.object;
        if (!root) return;
        const group = overlay.current!;
        const material = new Line2NodeMaterial({
            color: "#ffb43d", toneMapped: false, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
        });
        material.linewidth = 2.5;
        const lines: LineSegments2[] = [];
        // Stop at the next physics body. A door can have its own moving window.
        function visit(node: T.Object3D) {
            if (!node.visible || (node !== root && roots.has(node))) return;
            if (node instanceof T.Mesh && node.material?.visible !== false &&
                !node.userData.khrColliderOnly && !node.userData.kolmoColliderOnly && !node.userData.colliderOnly) {
                const segments = new T.EdgesGeometry(node.geometry, 32);
                const edge = new LineSegments2(new LineSegmentsGeometry().fromEdgesGeometry(segments), material);
                segments.dispose();
                edge.raycast = () => {};
                edge.renderOrder = 11;
                edge.matrixAutoUpdate = false;
                edge.matrix.copy(node.matrixWorld);
                group.add(edge);
                lines.push(edge);
            }
            node.children.forEach(visit);
        }
        root.updateWorldMatrix(true, true);
        visit(root);
        invalidate();
        return () => {
            for (const line of lines) {
                group.remove(line);
                line.geometry.dispose();
            }
            material.dispose();
            invalidate();
        };
    }, [model, selection, invalidate]);
    return <group ref={overlay} />;
}
function Surface({ model, selection, onSelect, mode, mark, liveDragRef }: Props) {
    const scene = model.bundle.scene;
    const { invalidate } = useThree();
    const containerRef = useRef<T.Group>(null);
    const previewRef = useRef<ReturnType<typeof buildWorkshop> | null>(null);
    const bodies = useMemo(
        () =>
            new Map<T.Object3D, string>(
                [...model.bundle.bodies, ...model.bundle.wheels].map((b) => [b.object, b.nodeName]),
            ),
        [model],
    );
    useEffect(() => {
        liveDragRef.current.invalidate = invalidate;
        return () => {
            if (liveDragRef.current.invalidate === invalidate) liveDragRef.current.invalidate = null;
        };
    }, [liveDragRef, invalidate]);
    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        if (previewRef.current) {
            disposeRigBundle(previewRef.current.bundle);
            previewRef.current = null;
        }
        container.clear();
        container.add(scene);
        invalidate();
        return () => {
            container.clear();
            if (previewRef.current) {
                disposeRigBundle(previewRef.current.bundle);
                previewRef.current = null;
            }
        };
    }, [scene, invalidate]);
    // Idiomatic R3F: consume handle-drag updates in useFrame via ref without React setState.
    useFrame(() => {
        const drag = liveDragRef.current;
        if (!drag.dirty || !drag.pending) return;
        drag.dirty = false;
        const container = containerRef.current;
        if (!container) return;
        try {
            const next = buildWorkshop(drag.pending);
            if (previewRef.current) disposeRigBundle(previewRef.current.bundle);
            previewRef.current = next;
            container.clear();
            container.add(next.bundle.scene);
            invalidate();
        } catch {
            // Keep the last valid mesh visible while dragging past a limit.
        }
    });
    // Scrub authored targets immediately, before starting the live physics preview.
    useLayoutEffect(() => {
        const restore: (() => void)[] = [];
        for (const { joint, object, nodeName } of model.bundle.bodies) {
            const target = joint?.drive?.positionTarget;
            if (!joint || !target || !model.bundle.scene.userData.kolmoWorkshop.joints[nodeName]) continue;
            const p = object.position.clone(),
                q = object.quaternion.clone();
            const axis = new T.Vector3(...joint.axis);
            if (joint.kind === "prismatic") object.position.addScaledVector(axis, target);
            if (joint.kind === "revolute") object.rotateOnAxis(axis, target);
            restore.push(() => {
                object.position.copy(p);
                object.quaternion.copy(q);
            });
        }
        invalidate();
        return () => restore.forEach((f) => f());
    }, [model, invalidate]);
    function owner(node: T.Object3D | null) {
        while (node) {
            if (bodies.has(node)) return bodies.get(node)!;
            node = node.parent;
        }
        return "";
    }
    useLayoutEffect(() => {
        if (mode === "Finish") return;
        const restore: (() => void)[] = [];
        let index = 0;
        scene.traverse((m) => {
            if (!(m instanceof T.Mesh) || m.material?.visible === false) return;
            const prev = m.material;
            const mat = new T.MeshStandardMaterial({
                flatShading: true,
                roughness: 0.7,
                wireframe: mode === "Wire",
                color:
                    owner(m) === selection
                        ? "#fbaf67"
                        : new T.Color().setHSL((index++ * 0.618) % 1, 0.46, 0.55),
            });
            m.material = mat;
            restore.push(() => {
                m.material = prev;
                mat.dispose();
            });
        });
        invalidate();
        return () => restore.forEach((f) => f());
    }, [scene, mode, selection, invalidate]);
    return (
        <group
            ref={containerRef}
            onClick={(e: ThreeEvent<MouseEvent>) => {
                if (e.delta > 4 || mark) return;
                e.stopPropagation();
                const id = owner(e.object);
                if (id) onSelect(id);
            }}
        />
    );
}
function Ghost({ ghost, doc, opacity }: Props) {
    const material = useMemo(
        () =>
            new T.MeshBasicMaterial({
                color: "#69d8ff",
                transparent: true,
                depthWrite: false,
                depthTest: false,
                side: T.FrontSide,
            }),
        [],
    );
    // Keep the loaded hierarchy unmodified. Only the display copy gets ghost shading.
    const overlay = useMemo(() => {
        if (!ghost) return null;
        const copy = cloneRig(ghost);
        copy.traverse(m => {
            m.raycast = () => {};
            if (m instanceof T.Light || m.userData.kolmoColliderOnly || m.userData.khrColliderOnly || m.userData.colliderOnly)
                m.visible = false;
            if (m instanceof T.Mesh) {
                if (m.material?.visible === false) m.visible = false;
                m.material = material;
                m.renderOrder = 10;
            }
        });
        return copy;
    }, [ghost, material]);
    useEffect(() => () => material.dispose(), [material]);
    const invalidate = useThree((s) => s.invalidate);
    useLayoutEffect(() => {
        material.opacity = opacity;
        invalidate();
    }, [opacity, material, invalidate]);
    const r = doc.reference;
    if (!overlay || !r || !opacity) return null;

    return (
        <group position={r.offset} rotation={orientation(r)} scale={r.scale}>
            <primitive object={overlay} dispose={null} />
        </group>
    );
}
/** The Workshop's pointer rules, set on the shared Canvas while the Workshop owns it. */
function WorkshopEvents({ edits, depth }: Pick<Props, "edits"> & { depth: RefObject<boolean> }) {
    const setEvents = useThree(state => state.setEvents);
    const get = useThree(state => state.get);
    useLayoutEffect(() => {
        const { compute, filter } = get().events;
        setEvents({
            // R3F's default offset coordinates are relative to each nested Html button.
            compute(event, state) {
                if (event.type === "pointerdown") depth.current = event.altKey;
                const { left, top, width, height } = state.gl.domElement.getBoundingClientRect();
                state.pointer.set(2 * (event.clientX - left) / width - 1, 1 - 2 * (event.clientY - top) / height);
                state.raycaster.setFromCamera(state.pointer, state.camera);
            },
            // Captured pointers are additive in Fiber. Do not let a crossing pin take the drag.
            filter(hits) {
                const drag = edits.read()?.drag;
                if (drag) return hits.filter(hit => hit.object.userData.workshopPin === drag.id);
                const pin = hits.find(hit => hit.object.userData.workshopPin);
                return pin ? [pin] : hits;
            },
        });
        return () => setEvents({ compute, filter });
    }, [edits, depth, get, setEvents]);
    return null;
}

export function WorkshopViewport(props: Props) {
    const { indexedHull, recipe, landmarks } = props.model;
    const handles: (FitPoint | CadParamDescriptor)[] = indexedHull && recipe
        ? carFitPoints(indexedHull, recipe, props.view) : landmarks;
    const depth = useRef(false);
    const hubPoint = useRef<T.Vector3 | null>(null);
    return (
        <Stage>
            <OrthographicCamera makeDefault />
            <WorkshopEvents edits={props.edits} depth={depth} />
            <Camera {...props} />
            <hemisphereLight args={["#ffffff", "#becad3", 1.55]} />
            <directionalLight position={[5, 8, 3]} intensity={2.2} />
            <directionalLight position={[-4, 3, -5]} intensity={1.1} />
            <Bvh key={props.dragging ? "drag" : props.model.bundle.scene.uuid} indirect firstHitOnly enabled={!props.dragging}>
                <Surface {...props} />
            </Bvh>
            {props.outline && props.mode === "Finish" && !props.mark && !props.dragging && (
                <SelectedEdges {...props} />
            )}
            {props.model.bundle.socketPoses[props.selection] && (
                <mesh position={props.model.bundle.socketPoses[props.selection].position} renderOrder={12}>
                    <sphereGeometry args={[0.035, 16, 10]} />
                    <meshBasicMaterial color="#ffae53" depthTest={false} />
                </mesh>
            )}
            <Ghost {...props} />
            {props.mark && props.frontMark && <FrontHubMark point={props.frontMark} retry={props.retryMark} />}
            {props.mark && (
                <mesh
                    rotation={[0, Math.PI / 2, 0]}
                    // Click coordinates lose subpixels. Keep the pointer hit and let Fiber confirm the click.
                    onPointerDown={e => { hubPoint.current = e.point; }}
                    onClick={e => {
                        const point = hubPoint.current;
                        hubPoint.current = null;
                        if (point && e.delta <= 4) props.mark?.(point);
                    }}
                >
                    <planeGeometry args={[10000, 10000]} />
                    <meshBasicMaterial visible={false} side={T.DoubleSide} />
                </mesh>
            )}
            {!props.mark && handles.map(h => {
                if (!("tangent" in h)) return null;
                const dir = new T.Vector3(...h.tangent).normalize();
                const center = new T.Vector3(...h.position);
                const reach = Math.hypot(...h.tangent)*(h.max-h.min)*.14;
                return <Guide key={"axis-"+h.id}
                    points={[-1,1].map(d => center.clone().addScaledVector(dir, d*reach))}
                    color={props.selectedPin === h.id ? "#ffae53" : "#84ffde"} />;
            })}
            {!props.mark && handles.map(h => "guide" in h && h.guide &&
                <Guide key={"guide-"+h.id} points={h.guide} color={h.id === "crownSlope" ? "#ffad55" : "#57f4db"} />)}
            {!props.mark &&
                handles.map((h) => (
                    <WorkshopPin key={h.id} h={h} depth={depth} {...props} />
                ))}
        </Stage>
    );
}
