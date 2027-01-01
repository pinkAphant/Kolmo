// Kolmo world editor: SimCity-style road drawing where every road is a @khr3/roads spline
// joined to c12 Street pads at their edge sockets. Event-driven only: the canvas renders on demand
// and nothing here runs per frame.
import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Physics } from "@pinkaphant/react-three-rapier";
import { KhrGlb } from "@khr3/r3f";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { MapControls } from "@pinkaphant/drei/core/MapControls.js";
import { PerspectiveCamera } from "@pinkaphant/drei/core/PerspectiveCamera.js";
import { Container, Fullscreen, Text } from "@pinkaphant/uikit";
import { instanceBatches, poseFromJSON, type PiecePose } from "@khr3/c12";
import * as THREE from "three";
import { C12_DOCUMENTS } from "../../src/buildings/c12Document.ts";
import { C12_SKIN_THEMES } from "../../src/buildings/c12Themes.ts";
import { bakeKolmoCad } from "../../src/cad/compile.ts";
import { readVault, vault } from "./vault.ts";
import type { CatalogFile } from "../../src/vault/catalog.ts";
import {
  addPad, addProp, bulldoze, propAt, commit, drawRoad, EMPTY_WORLD, groundPose, nearestFreeSocket, padAt, parseWorld, redo,
  roadAt, roadOf, snapToModule, socketPoint, startHistory, undo, usedSockets, worldNetwork,
  type History, type RoadEnd, type WorldDoc,
} from "./worldEditor.ts";
import { Stage } from "./stage.tsx";

type Tool = "road" | "pad" | "prop" | "bulldoze";
const TOOLS: readonly { id: Tool; label: string; key: string; hint: string }[] = [
  { id: "road", label: "Road", key: "1", hint: "Click a socket or open ground, then click where the road ends." },
  { id: "pad", label: "Street pad", key: "2", hint: "Click to place a Street pad. Q and E turn it by 30°." },
  { id: "prop", label: "Vault prop", key: "3", hint: "Pick a model from the vault above, then click to place it. Q and E turn it by 30°." },
  { id: "bulldoze", label: "Bulldoze", key: "4", hint: "Click a prop, a road or a pad. A pad takes its roads with it." },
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

export function WorldEditor({ nav }: { nav: ReactNode }) {
  const [history, setHistory] = useState<History>(() => startHistory(readSaved()));
  const [tool, setTool] = useState<Tool>("road");
  const [turn, setTurn] = useState(0);
  const [start, setStart] = useState<RoadEnd | null>(null);
  const [hover, setHover] = useState<RoadEnd | null>(null);
  const [message, setMessage] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const hoverKey = useRef("");
  // Pointers held down on the ground, by pointerId; a release only counts as a click without a drag or a pinch.
  const pointers = useRef(new Map<number, { x: number; y: number; pinch: boolean; dragged: boolean }>());
  const doc = history.doc;
  const [models, setModels] = useState<readonly CatalogFile[]>([]);
  const [model, setModel] = useState("");

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(doc)); setSaveFailed(false); }
    catch { setSaveFailed(true); }
  }, [doc]);

  // The Street schema baked once for the built and the ghost pads, so a preview never recompiles it.
  const streetGeometry = useMemo(() => bakeKolmoCad(C12_DOCUMENTS["c12_street_curb_3x3"]!), []);
  useEffect(() => () => streetGeometry.dispose(), [streetGeometry]);

  // The vault is listed once the prop tool is picked, not on every visit to the world.
  useEffect(() => {
    if (tool !== "prop" || models.length) return;
    let live = true;
    readVault().then(({ entries, warning }) => {
      if (!live) return;
      setModels(entries);
      setModel(m => m || entries[0]?.key || "");
      setMessage(warning ?? (entries.length ? "" : "The vault has no models."));
    }, (e: unknown) => { if (live) setMessage(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [tool, models.length]);

  const forgetHover = useCallback(() => { hoverKey.current = ""; setHover(null); }, []);
  const apply = useCallback((next: WorldDoc) => { setHistory(h => commit(h, next)); forgetHover(); }, [forgetHover]);
  const cancel = useCallback(() => { setStart(null); setMessage(""); forgetHover(); }, [forgetHover]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); cancel(); setHistory(e.shiftKey ? redo : undo); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); cancel(); setHistory(redo); return; }
      if (mod || e.altKey) return;
      if (e.key === "Escape") return cancel();
      const picked = TOOLS.find(t => t.key === e.key);
      if (picked) { cancel(); setTool(picked.id); return; }
      if (e.key === "q" || e.key === "Q") setTurn(t => (t + 11) % 12);
      if (e.key === "e" || e.key === "E") setTurn(t => (t + 1) % 12);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [cancel]);

  // Watch held pointers on the window: a drag that wanders off the ground plane or comes back to where it
  // started is still a drag, and a pointer released off the ground never reaches its handler.
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const down = pointers.current.get(e.pointerId);
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) down.dragged = true;
    };
    const release = (e: PointerEvent) => { pointers.current.delete(e.pointerId); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", release);
    addEventListener("pointercancel", release);
    return () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", release);
      removeEventListener("pointercancel", release);
    };
  }, []);

  // Previews are recomputed only when the snapped target changes, never per frame.
  const preview = useMemo(() => {
    if (tool === "road" && start && hover) return endKey(start) === endKey(hover) ? null : drawRoad(doc, start, hover);
    if (tool === "pad" && hover && "ground" in hover) return addPad(doc, padPoseAt(hover, turn));
    return null;
  }, [doc, tool, start, hover, turn]);
  // Only what the preview adds, memoized so the ghost meshes rebuild only when the preview does.
  const ghost = useMemo(() => preview?.ok ? {
    roads: { ...preview.doc, roads: preview.doc.roads.slice(doc.roads.length) },
    pads: { ...preview.doc, pads: preview.doc.pads.slice(doc.pads.length) },
  } : null, [preview, doc]);

  /** What the cursor points at for the current tool, snapped as the preview sees it. */
  const targetAt = (x: number, z: number): RoadEnd =>
    tool === "road" ? endAt(doc, x, z) : tool === "pad" ? { ground: [snapToModule(x), snapToModule(z)] } : { ground: [x, z] };

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const end = targetAt(e.point.x, e.point.z), key = endKey(end);
    if (key === hoverKey.current) return;
    hoverKey.current = key;
    setHover(end);
  };

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    const held = pointers.current;
    held.set(e.pointerId, { x: e.clientX, y: e.clientY, pinch: false, dragged: false });
    if (held.size > 1) for (const p of held.values()) p.pinch = true;
  };

  const onUp = (e: ThreeEvent<PointerEvent>) => {
    const down = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    // A drag pans or rotates the map and a pinch zooms it; neither is a click.
    if (!down || down.pinch || down.dragged || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    if (e.button === 2) return cancel();
    if (e.button !== 0) return;
    const { x, z } = e.point;
    if (tool === "bulldoze") {
      const prop = propAt(doc, x, z), road = prop ? null : roadAt(doc, x, z), pad = prop || road ? null : padAt(doc, x, z);
      if (prop) apply(bulldoze(doc, { prop }));
      else if (road) apply(bulldoze(doc, { road }));
      else if (pad) apply(bulldoze(doc, { pad }));
      setMessage("");
      return;
    }
    if (tool === "prop") {
      if (!model) { setMessage("Pick a model from the vault first."); return; }
      apply(addProp(doc, model, [x, z], turn));
      setMessage("");
      return;
    }
    const end = targetAt(x, z);
    // Commit the preview the user is looking at when the click lands on its target.
    const seen = hover && endKey(hover) === endKey(end) ? preview : null;
    if (tool === "pad") {
      const edit = seen ?? addPad(doc, padPoseAt({ ground: [snapToModule(x), snapToModule(z)] }, turn));
      if (edit.ok) { apply(edit.doc); setMessage(""); } else setMessage(`Can't place a pad here: ${edit.reason}.`);
      return;
    }
    if (!start) { setStart(end); setMessage(""); forgetHover(); return; }
    if (endKey(start) === endKey(end)) return;
    const edit = seen ?? drawRoad(doc, start, end);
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

  const undoStep = useCallback(() => { cancel(); setHistory(undo); }, [cancel]);
  const redoStep = useCallback(() => { cancel(); setHistory(redo); }, [cancel]);
  const pickTool = useCallback((next: Tool) => { cancel(); setTool(next); }, [cancel]);

  return (
    <div className="cad world" onContextMenu={e => e.preventDefault()}>
      <header>
        {nav}
        {tool === "prop" && (
          <select aria-label="Vault model" value={model} onChange={e => setModel(e.target.value)} disabled={!models.length}>
            {models.map(m => <option key={m.key} value={m.key}>{m.key}</option>)}
          </select>
        )}
      </header>
      <main>
      <Stage>
        <PerspectiveCamera makeDefault position={[0, 60, 45]} fov={40} near={0.5} far={2000} />
        <color attach="background" args={["#101714"]} />
        <hemisphereLight args={["#ffffff", "#5b6b60", 1.4]} />
        <directionalLight position={[40, 80, 20]} intensity={2} />
        {/* The Street roadway top sits at y = 0, so the ground and grid stay below it and never z-fight. */}
        <gridHelper args={[600, 200, "#304038", "#1c2923"]} position={[0, GRID_Y, 0]} />
        <mesh rotation-x={-Math.PI / 2} position-y={GROUND_Y} onPointerMove={onMove} onPointerDown={onDown} onPointerUp={onUp}>
          <planeGeometry args={[600, 600]} />
          <meshStandardMaterial color="#25352c" polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
        </mesh>
        <StreetPads doc={doc} geometry={streetGeometry} />
        {/* Placed vault GLBs keep the colliders their own KHR physics declares. The world is paused: it never steps. */}
        <Physics paused timeStep="vary">
          {doc.props.map(p => (
            <PropLoad key={p.id} name={p.key} onFail={setMessage}>
              <Suspense fallback={null}>
                <KhrGlb src={vault.url(p.key)} fixed position={[p.at[0], 0, p.at[1]]} rotation-y={(p.turn * Math.PI) / 6} />
              </Suspense>
            </PropLoad>
          ))}
        </Physics>
        <Pavement doc={doc} />
        {ghost && <Pavement doc={ghost.roads} ghost />}
        {ghost && <StreetPads doc={ghost.pads} geometry={streetGeometry} ghost />}
        {tool === "road" && <SocketMarks doc={doc} hover={hover} start={start} />}
        <MapRig />
        <Hud tool={tool} onTool={pickTool} canUndo={history.past.length > 0} canRedo={history.future.length > 0}
          onUndo={undoStep} onRedo={redoStep} summary={`${doc.pads.length} pads · ${doc.roads.length} roads · ${doc.props.length} props`}
          status={status} saveFailed={saveFailed} />
      </Stage>
      </main>
    </div>
  );
}

/** One placed prop's load. A GLB that fails to fetch or parse is left out and its error shown, not hidden. */
class PropLoad extends Component<{ name: string; onFail: (message: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    this.props.onFail(`Couldn't load ${this.props.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  render() { return this.state.failed ? null : this.props.children; }
}

/**
 * The editor's screen overlay in @pinkaphant/uikit, the way Kolmo's station HUDs draw theirs.
 * R3F delivers a pointer event to every object under the cursor, nearest first, so the panels stop
 * propagation and the ground plane behind them never sees a press meant for a button.
 */
function Hud({ tool, onTool, canUndo, canRedo, onUndo, onRedo, summary, status, saveFailed }: {
  tool: Tool; onTool: (tool: Tool) => void; canUndo: boolean; canRedo: boolean;
  onUndo: () => void; onRedo: () => void; summary: string; status: string; saveFailed: boolean;
}) {
  return (
    <Fullscreen flexDirection="column" justifyContent="space-between" alignItems="flex-start" padding={12}
      color={HUD.text} fontSize={13}>
      <Container {...panel} flexDirection="row" alignItems="center" gap={8}>
        {TOOLS.map(t => (
          <HudButton key={t.id} label={`${t.key} · ${t.label}`} active={t.id === tool} onPress={() => onTool(t.id)} />
        ))}
        <HudButton label="Undo" disabled={!canUndo} onPress={onUndo} />
        <HudButton label="Redo" disabled={!canRedo} onPress={onRedo} />
        <Text color={HUD.muted}>{summary}</Text>
        {saveFailed && <Text color={HUD.warning}>Couldn't save this world in the browser</Text>}
      </Container>
      <Container {...panel}>
        <Text>{status}</Text>
      </Container>
    </Fullscreen>
  );
}

function HudButton({ label, active = false, disabled = false, onPress }: {
  label: string; active?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Container paddingX={10} paddingY={6} borderRadius={6} borderWidth={1}
      borderColor={active ? HUD.activeBorder : HUD.border} backgroundColor={active ? HUD.active : HUD.button}
      opacity={disabled ? 0.45 : 1} cursor={disabled ? undefined : "pointer"}
      hover={disabled || active ? undefined : { backgroundColor: HUD.hover }}
      onClick={e => { e.stopPropagation(); if (!disabled) onPress(); }}>
      <Text>{label}</Text>
    </Container>
  );
}

const HUD = {
  text: "#edf3ec", muted: "#edf3ecc0", warning: "#ffb4a2", panel: "#101714db", border: "#304038",
  button: "#1c2923", hover: "#33543b", active: "#2f5a45", activeBorder: "#5fa47f",
} as const;
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const panel = {
  backgroundColor: HUD.panel, borderColor: HUD.border, borderWidth: 1, borderRadius: 8, padding: 8,
  onPointerDown: stop, onPointerUp: stop, onPointerMove: stop,
} as const;

/** r3f skips objects whose raycast finds nothing; the ground plane owns pointer input. */
const noRaycast = () => null;
const GROUND_Y = -0.03;
const GRID_Y = -0.02;

function padPoseAt(end: { ground: readonly [number, number] }, turn: number): PiecePose {
  const base = groundPose(end.ground[0], end.ground[1]);
  return { ...base, yaw: turn };
}

/** Pan with a right drag, rotate with a middle drag, zoom with the wheel; the left button belongs to the tools. */
function MapRig() {
  const { renderer } = useThree();
  return <MapControls makeDefault domElement={renderer.domElement} enableDamping={false}
    maxPolarAngle={Math.PI / 2.3} minDistance={8} maxDistance={400}
    mouseButtons={{ LEFT: -1 as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN }} />;
}

/** c12 Street pads as one instanced mesh from c12's own instance matrices and Kolmo's Street geometry. */
function StreetPads({ doc, geometry, ghost = false }: { doc: WorldDoc; geometry: THREE.BufferGeometry; ghost?: boolean }) {
  const invalidate = useThree(state => state.invalidate);
  const ref = useRef<THREE.InstancedMesh>(null);
  const material = useMemo(() => {
    const { roughness, metalness } = C12_SKIN_THEMES.rambler;
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: Math.min(0.95, roughness + 0.08), metalness });
    if (ghost) { m.transparent = true; m.opacity = 0.45; m.depthWrite = false; }
    return m;
  }, [ghost]);
  // Passed by prop, so r3f leaves the material to its owner.
  useEffect(() => () => material.dispose(), [material]);
  const batch = useMemo(() => {
    const pieces = doc.pads.map(p => ({ id: p.id, kind: "Street" as const, pose: poseFromJSON(p.pose) }));
    return instanceBatches(pieces).find(b => b.kind === "Street") ?? null;
  }, [doc.pads]);
  // New args rebuild the InstancedMesh, so the matrices are written after every rebuild.
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh || !batch) return;
    mesh.instanceMatrix.array.set(batch.matrices);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [batch, geometry, material, invalidate]);
  if (!batch?.count) return null;
  return <instancedMesh ref={ref} args={[geometry, material, batch.count]} raycast={noRaycast} />;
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
  // The pavement meets the pad roadway at y = 0; the polygon offset wins any sliver where they touch.
  return (
    <mesh geometry={geometry} raycast={noRaycast}>
      <meshStandardMaterial color={ghost ? "#7fb2ff" : PAVEMENT} transparent={ghost} opacity={ghost ? 0.55 : 1}
        depthWrite={!ghost} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} />
    </mesh>
  );
}

/** Free sockets show where a road can join a pad; the hovered one and the road start are highlighted. */
function SocketMarks({ doc, hover, start }: { doc: WorldDoc; hover: RoadEnd | null; start: RoadEnd | null }) {
  const circle = useMemo(() => new THREE.CircleGeometry(1, 20), []);
  useEffect(() => () => circle.dispose(), [circle]);
  const marks = useMemo(() => {
    const used = new Set(usedSockets(doc).map(u => `${u.pad}:${u.socket}`));
    return doc.pads.flatMap(pad => [0, 1, 2, 3]
      .filter(socket => !used.has(`${pad.id}:${socket}`))
      .map(socket => ({ pad: pad.id, socket, at: socketPoint(doc, { pad: pad.id, socket }) })));
  }, [doc]);
  const is = (end: RoadEnd | null, pad: string, socket: number) =>
    !!end && "socket" in end && end.socket.pad === pad && end.socket.socket === socket;
  return (
    <>
      {marks.map(m => {
        const started = is(start, m.pad, m.socket), hovered = is(hover, m.pad, m.socket);
        return (
          <mesh key={`${m.pad}:${m.socket}`} geometry={circle} scale={started || hovered ? 0.55 : 0.35}
            position={[m.at[0], 0.06, m.at[2]]} rotation-x={-Math.PI / 2} raycast={noRaycast}>
            <meshBasicMaterial color={started ? "#ffd166" : hovered ? "#7fb2ff" : "#cfe8d8"} />
          </mesh>
        );
      })}
    </>
  );
}
