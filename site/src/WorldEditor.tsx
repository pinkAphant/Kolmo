// Kolmo world editor: SimCity-style road drawing where every road is a @khr3/roads spline
// joined to c12 Street pads at their edge sockets. Event-driven only: the canvas renders on demand
// and nothing here runs per frame.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { MapControls } from "@pinkaphant/drei/core/MapControls.js";
import { instanceBatches, poseFromJSON, type PiecePose } from "@khr3/c12";
import * as THREE from "three";
import { createC12SinglePieceGeometry, createC12SinglePieceMaterial } from "../../src/buildings/c12Geometries.ts";
import { C12_SKIN_THEMES } from "../../src/buildings/c12Themes.ts";
import {
  addPad, bulldoze, commit, drawRoad, EMPTY_WORLD, groundPose, nearestFreeSocket, padAt, parseWorld, redo,
  roadAt, roadOf, snapToModule, socketPoint, startHistory, undo, usedSockets, worldNetwork,
  type History, type RoadEnd, type WorldDoc,
} from "./worldEditor.ts";

type Tool = "road" | "pad" | "bulldoze";
const TOOLS: readonly { id: Tool; label: string; key: string; hint: string }[] = [
  { id: "road", label: "Road", key: "1", hint: "Click a socket or open ground, then click where the road ends." },
  { id: "pad", label: "Street pad", key: "2", hint: "Click to place a Street pad. Q and E turn it by 30°." },
  { id: "bulldoze", label: "Bulldoze", key: "3", hint: "Click a road or a pad. A pad takes its roads with it." },
];
const STORAGE_KEY = "kolmo.world";
const PAVEMENT = C12_SKIN_THEMES.rambler.streetSurface;

function readSaved(): WorldDoc {
  try { const json = localStorage.getItem(STORAGE_KEY); return json ? parseWorld(json) : EMPTY_WORLD; }
  catch { return EMPTY_WORLD; }
}

/** Where the cursor would land a road end: a free socket nearby wins over open ground. */
function endAt(doc: WorldDoc, x: number, z: number): RoadEnd {
  const socket = nearestFreeSocket(doc, x, z);
  return socket ? { socket } : { ground: [x, z] };
}
const endKey = (end: RoadEnd) => "socket" in end
  ? `s:${end.socket.pad}:${end.socket.socket}`
  : `g:${Math.round(end.ground[0])}:${Math.round(end.ground[1])}`;

export function WorldEditor() {
  const [history, setHistory] = useState<History>(() => startHistory(readSaved()));
  const [tool, setTool] = useState<Tool>("road");
  const [turn, setTurn] = useState(0);
  const [start, setStart] = useState<RoadEnd | null>(null);
  const [hover, setHover] = useState<RoadEnd | null>(null);
  const [message, setMessage] = useState("");
  const hoverKey = useRef("");
  const rightDown = useRef<[number, number] | null>(null);
  const doc = history.doc;

  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(doc)); }, [doc]);

  const forgetHover = useCallback(() => { hoverKey.current = ""; setHover(null); }, []);
  const apply = useCallback((next: WorldDoc) => { setHistory(h => commit(h, next)); forgetHover(); }, [forgetHover]);
  const cancel = useCallback(() => { setStart(null); setMessage(""); forgetHover(); }, [forgetHover]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); cancel(); setHistory(e.shiftKey ? redo : undo); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); cancel(); setHistory(redo); return; }
      if (e.key === "Escape") return cancel();
      const picked = TOOLS.find(t => t.key === e.key);
      if (picked) { cancel(); setTool(picked.id); return; }
      if (e.key === "q" || e.key === "Q") setTurn(t => (t + 11) % 12);
      if (e.key === "e" || e.key === "E") setTurn(t => (t + 1) % 12);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [cancel]);

  // Previews are recomputed only when the snapped target changes, never per frame.
  const preview = useMemo(() => {
    if (tool === "road" && start && hover) return drawRoad(doc, start, hover);
    if (tool === "pad" && hover && "ground" in hover) return addPad(doc, padPoseAt(hover, turn));
    return null;
  }, [doc, tool, start, hover, turn]);

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const end: RoadEnd = tool === "road" ? endAt(doc, e.point.x, e.point.z) : { ground: [e.point.x, e.point.z] };
    const key = tool === "pad" ? endKey({ ground: [snapToModule(e.point.x), snapToModule(e.point.z)] }) : endKey(end);
    if (key === hoverKey.current) return;
    hoverKey.current = key;
    setHover(tool === "pad" ? { ground: [snapToModule(e.point.x), snapToModule(e.point.z)] } : end);
  };

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.button === 2) rightDown.current = [e.clientX, e.clientY];
  };

  const onUp = (e: ThreeEvent<PointerEvent>) => {
    if (e.button === 2) {
      // A right click without a drag cancels the current step; a right drag pans the map.
      const down = rightDown.current;
      rightDown.current = null;
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) cancel();
      return;
    }
    if (e.button !== 0) return;
    const { x, z } = e.point;
    if (tool === "bulldoze") {
      const road = roadAt(doc, x, z), pad = road ? null : padAt(doc, x, z);
      if (road || pad) { apply(bulldoze(doc, road ? { road } : { pad: pad! })); setMessage(""); }
      return;
    }
    if (tool === "pad") {
      const edit = addPad(doc, padPoseAt({ ground: [snapToModule(x), snapToModule(z)] }, turn));
      if (edit.ok) { apply(edit.doc); setMessage(""); } else setMessage(`Can't place a pad here: ${edit.reason}.`);
      return;
    }
    const end = endAt(doc, x, z);
    if (!start) { setStart(end); setMessage(""); return; }
    const edit = drawRoad(doc, start, end);
    if (!edit.ok) { setMessage(`Can't build this road: ${edit.reason}.`); return; }
    apply(edit.doc);
    // Keep drawing straight on from the far pad, like a SimCity road chain, until Esc or a right click.
    const last = edit.doc.roads[edit.doc.roads.length - 1]!;
    const onward = { pad: last.to.pad, socket: (last.to.socket + 2) % 4 };
    const free = !usedSockets(edit.doc).some(u => u.pad === onward.pad && u.socket === onward.socket);
    setStart(free ? { socket: onward } : null);
    setMessage("");
  };

  const previewRoad = preview?.ok && tool === "road" ? preview.doc.roads.at(-1) : undefined;
  const previewLength = previewRoad && preview?.ok ? roadOf(preview.doc, previewRoad).length : null;
  const step = TOOLS.find(t => t.id === tool)!;
  const status = message
    || (preview && !preview.ok ? `Can't build here: ${preview.reason}.` : "")
    || (previewLength !== null ? `${previewLength.toFixed(1)} m of road` : "")
    || (tool === "road" && start ? "Click where the road ends. Right click or Esc cancels." : step.hint);

  return (
    <div style={{ position: "fixed", inset: 0 }} onContextMenu={e => e.preventDefault()}>
      <Canvas frameloop="demand" dpr={[1, 2]} renderer={{ antialias: true }}
        camera={{ position: [0, 60, 45], fov: 40, near: 0.5, far: 2000 }}>
        <color attach="background" args={["#101714"]} />
        <hemisphereLight args={["#ffffff", "#5b6b60", 1.4]} />
        <directionalLight position={[40, 80, 20]} intensity={2} />
        <gridHelper args={[600, 200, "#304038", "#1c2923"]} position={[0, 0.002, 0]} />
        <mesh rotation-x={-Math.PI / 2} onPointerMove={onMove} onPointerDown={onDown} onPointerUp={onUp}>
          <planeGeometry args={[600, 600]} />
          <meshStandardMaterial color="#25352c" />
        </mesh>
        <StreetPads doc={doc} />
        <Pavement doc={doc} />
        {preview?.ok && <Pavement doc={{ ...preview.doc, roads: preview.doc.roads.slice(doc.roads.length) }} ghost />}
        {preview?.ok && <StreetPads doc={{ ...preview.doc, pads: preview.doc.pads.slice(doc.pads.length) }} ghost />}
        {tool === "road" && <SocketMarks doc={doc} hover={hover} start={start} />}
        <MapRig />
      </Canvas>
      <div style={hud}>
        {TOOLS.map(t => (
          <button key={t.id} style={{ ...button, ...(t.id === tool ? active : null) }}
            onClick={() => { cancel(); setTool(t.id); }}>{t.key} · {t.label}</button>
        ))}
        <button style={button} disabled={!history.past.length} onClick={() => { cancel(); setHistory(undo); }}>Undo</button>
        <button style={button} disabled={!history.future.length} onClick={() => { cancel(); setHistory(redo); }}>Redo</button>
        <span style={{ opacity: 0.8 }}>{doc.pads.length} pads · {doc.roads.length} roads</span>
      </div>
      <div style={{ ...hud, top: "auto", bottom: 12 }}>{status}</div>
    </div>
  );
}

function padPoseAt(end: { ground: readonly [number, number] }, turn: number): PiecePose {
  const base = groundPose(end.ground[0], end.ground[1]);
  return { ...base, yaw: turn };
}

/** Pan with a right drag, rotate with a middle drag, zoom with the wheel; the left button belongs to the tools. */
function MapRig() {
  const { renderer } = useThree();
  const ref = useRef<ComponentRef<typeof MapControls>>(null);
  return <MapControls ref={ref} makeDefault domElement={renderer.domElement} enableDamping={false}
    maxPolarAngle={Math.PI / 2.3} minDistance={8} maxDistance={400}
    mouseButtons={{ LEFT: -1 as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN }} />;
}

/** c12 Street pads as one instanced mesh from c12's own instance matrices and Kolmo's Street geometry. */
function StreetPads({ doc, ghost = false }: { doc: WorldDoc; ghost?: boolean }) {
  const geometry = useMemo(() => createC12SinglePieceGeometry("Street"), []);
  const material = useMemo(() => {
    const m = createC12SinglePieceMaterial("Street");
    if (ghost) { m.transparent = true; m.opacity = 0.45; m.depthWrite = false; }
    return m;
  }, [ghost]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const mesh = useMemo(() => {
    const pieces = doc.pads.map(p => ({ id: p.id, kind: "Street" as const, pose: poseFromJSON(p.pose) }));
    const batch = instanceBatches(pieces).find(b => b.kind === "Street");
    if (!batch?.count) return null;
    const instanced = new THREE.InstancedMesh(geometry, material, batch.count);
    instanced.instanceMatrix.array.set(batch.matrices);
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    instanced.raycast = () => {}; // the ground plane owns pointer input
    return instanced;
  }, [doc.pads, geometry, material]);
  useEffect(() => () => mesh?.dispose(), [mesh]);
  return mesh ? <primitive object={mesh} /> : null;
}

/** Every road spline merged by @khr3/roads into one indexed pavement mesh. */
function Pavement({ doc, ghost = false }: { doc: WorldDoc; ghost?: boolean }) {
  const geometry = useMemo(() => {
    if (!doc.roads.length) return null;
    const network = worldNetwork(doc);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(network.positions, 3));
    g.setIndex(new THREE.BufferAttribute(network.indices, 1));
    g.computeVertexNormals();
    return g;
  }, [doc]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  return (
    <mesh geometry={geometry} position-y={0.004} raycast={() => {}}>
      <meshStandardMaterial color={ghost ? "#7fb2ff" : PAVEMENT} transparent={ghost} opacity={ghost ? 0.55 : 1}
        depthWrite={!ghost} side={THREE.DoubleSide} />
    </mesh>
  );
}

/** Free sockets show where a road can join a pad; the hovered one and the road start are highlighted. */
function SocketMarks({ doc, hover, start }: { doc: WorldDoc; hover: RoadEnd | null; start: RoadEnd | null }) {
  const used = usedSockets(doc);
  const marks = doc.pads.flatMap(pad => [0, 1, 2, 3]
    .filter(socket => !used.some(u => u.pad === pad.id && u.socket === socket))
    .map(socket => ({ pad: pad.id, socket, at: socketPoint(doc, { pad: pad.id, socket }) })));
  const is = (end: RoadEnd | null, pad: string, socket: number) =>
    !!end && "socket" in end && end.socket.pad === pad && end.socket.socket === socket;
  return (
    <>
      {marks.map(m => (
        <mesh key={`${m.pad}:${m.socket}`} position={[m.at[0], 0.06, m.at[2]]} rotation-x={-Math.PI / 2} raycast={() => {}}>
          <circleGeometry args={[is(hover, m.pad, m.socket) || is(start, m.pad, m.socket) ? 0.55 : 0.35, 20]} />
          <meshBasicMaterial color={is(start, m.pad, m.socket) ? "#ffd166" : is(hover, m.pad, m.socket) ? "#7fb2ff" : "#cfe8d8"} />
        </mesh>
      ))}
    </>
  );
}

const hud: CSSProperties = {
  position: "fixed", left: 12, top: 12, display: "flex", gap: 8, alignItems: "center", padding: "8px 10px",
  background: "rgba(16, 23, 20, 0.86)", border: "1px solid #304038", borderRadius: 8, fontSize: 13, userSelect: "none",
};
const button: CSSProperties = {
  background: "#1c2923", color: "inherit", border: "1px solid #304038", borderRadius: 6, padding: "6px 10px", cursor: "pointer", font: "inherit",
};
const active: CSSProperties = { background: "#2f5a45", borderColor: "#5fa47f" };

const mount = document.getElementById("root");
if (mount) createRoot(mount).render(<WorldEditor />);
