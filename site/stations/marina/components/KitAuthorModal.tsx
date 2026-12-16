import { useEffect, useMemo, useRef, useState } from "react";
import { OrbitControls } from "@react-three/drei";
import { Canvas, type ThreeEvent } from "@react-three/fiber";
import type { SiSourceUnit } from "station-khr3";
import {
  CheckCircle2,
  Download,
  Layers,
  Paintbrush,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import * as THREE from "three";
import {
  autoSegmentBlobToArchetype,
  buildSegmentedPreviewGeometry,
  compileSegmentedBlobToRig,
  createFusedArchetypeBlob,
  getArchetypeSlots,
  loadFusedBlobFromGlbBuffer,
  paintBlobConnectedIsland,
  paintBlobSphere,
  sliceBlobAxisSlab,
  type CompiledBlobVesselResult,
  type FusedBlobMesh,
  type KitMountOptions,
} from "../engine/blobSegmenter.js";
import { downloadBlob } from "../engine/replay.js";
import { disposeVesselRig } from "../engine/vessels/registry.js";
import type { VesselRig } from "../engine/vessels/types.js";

type SegmentTool = "orbit" | "brush" | "island" | "slab";

function SegmentedBlobScene({
  blob,
  labels,
  slots,
  tool,
  brushRadiusM,
  mirrorX,
  activeSlot,
  onApplyLabels,
}: {
  blob: FusedBlobMesh;
  labels: Uint8Array;
  slots: ReturnType<typeof getArchetypeSlots>;
  tool: SegmentTool;
  brushRadiusM: number;
  mirrorX: boolean;
  activeSlot: number;
  onApplyLabels: (next: Uint8Array, pushUndo: boolean) => void;
}) {
  const paintingRef = useRef(false);
  const geometry = useMemo(() => buildSegmentedPreviewGeometry(blob, labels, slots), [blob, labels, slots]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (tool === "orbit") return;
    e.stopPropagation();
    if (tool === "island") {
      const faceIdx = e.faceIndex ?? -1;
      if (faceIdx >= 0) {
        onApplyLabels(paintBlobConnectedIsland(blob, labels, faceIdx, activeSlot), true);
      }
      return;
    }
    if (tool === "brush") {
      paintingRef.current = true;
      onApplyLabels(
        paintBlobSphere(blob, labels, [e.point.x, e.point.y, e.point.z], brushRadiusM, activeSlot, mirrorX),
        true,
      );
    }
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (tool !== "brush" || !paintingRef.current) return;
    e.stopPropagation();
    onApplyLabels(
      paintBlobSphere(blob, labels, [e.point.x, e.point.y, e.point.z], brushRadiusM, activeSlot, mirrorX),
      false,
    );
  };

  const stopPainting = () => {
    paintingRef.current = false;
  };

  const camDist = Math.max(2.6, Math.max(blob.sizeM[0], blob.sizeM[1], blob.sizeM[2]) * 1.35);

  return (
    <Canvas
      camera={{ position: [camDist * 0.78, camDist * 0.48, camDist * 0.84], fov: 40, near: 0.05, far: 400 }}
      onPointerUp={stopPainting}
      onPointerMissed={stopPainting}
    >
      <color attach="background" args={["#0c1618"]} />
      <hemisphereLight args={["#e8f4f4", "#1b2e32", 1.15]} />
      <directionalLight position={[12, 18, 10]} intensity={1.65} color="#fff6e5" />
      <directionalLight position={[-10, 6, -12]} intensity={0.55} color="#8ad7e4" />
      <gridHelper args={[Math.max(8, Math.ceil(camDist * 1.8)), 16, "#2c4d52", "#182c2f"]} position={[0, 0, 0]} />
      <mesh
        geometry={geometry}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopPainting}
      >
        <meshStandardMaterial vertexColors roughness={0.46} metalness={0.08} flatShading side={THREE.DoubleSide} />
      </mesh>
      <OrbitControls makeDefault enabled={tool === "orbit"} enableDamping dampingFactor={0.12} />
    </Canvas>
  );
}

export function KitAuthorModal({
  open,
  baseRig,
  onClose,
  onDeployRig,
}: {
  open: boolean;
  baseRig: VesselRig;
  onClose: () => void;
  onDeployRig: (customRig: VesselRig) => void;
}) {
  const slots = useMemo(() => getArchetypeSlots(baseRig.spec), [baseRig.spec]);
  const [blob, setBlob] = useState<FusedBlobMesh | null>(null);
  const [labels, setLabels] = useState<Uint8Array>(new Uint8Array(0));
  const [undoStack, setUndoStack] = useState<Uint8Array[]>([]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [tool, setTool] = useState<SegmentTool>("orbit");
  const [brushRadiusM, setBrushRadiusM] = useState(0.35);
  const [mirrorX, setMirrorX] = useState(true);
  const [slabAxis, setSlabAxis] = useState<"x" | "y" | "z">("z");
  const [slabMin, setSlabMin] = useState(0);
  const [slabMax, setSlabMax] = useState(0.22);
  const [sourceUnit, setSourceUnit] = useState<"" | SiSourceUnit>("");
  const [mounts, setMounts] = useState<KitMountOptions>({
    attachSeat: true,
    attachSteering: true,
    attachRudder: true,
    attachPropeller: baseRig.spec.id !== "jetski" && baseRig.spec.family !== "paddle",
  });
  const [compiling, setCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [compiled, setCompiled] = useState<CompiledBlobVesselResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Dispose any un-deployed compiled preview rig when closing or re-compiling
  const replaceCompiled = (next: CompiledBlobVesselResult | null) => {
    setCompiled((prev) => {
      if (prev && (!next || prev.rig !== next.rig)) {
        disposeVesselRig(prev.rig);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!open) return;
    const fused = createFusedArchetypeBlob(baseRig);
    const segmented = autoSegmentBlobToArchetype(fused, slots);
    setBlob(fused);
    setLabels(segmented);
    setUndoStack([]);
    setActiveSlot(0);
    setBrushRadiusM(Number(Math.max(0.12, fused.sizeM[2] * 0.08).toFixed(2)));
    setErrorMsg(null);
    replaceCompiled(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, baseRig.spec.id]);

  useEffect(() => {
    return () => {
      setCompiled((prev) => {
        if (prev) disposeVesselRig(prev.rig);
        return null;
      });
    };
  }, []);

  const slotCounts = useMemo(() => {
    const counts = new Uint32Array(slots.length);
    for (let i = 0; i < labels.length; i += 1) {
      const s = labels[i]!;
      if (s < counts.length) counts[s]! += 1;
    }
    return counts;
  }, [labels, slots.length]);

  if (!open || !blob) return null;

  const applyLabels = (next: Uint8Array, pushUndo: boolean) => {
    if (pushUndo) {
      setUndoStack((prev) => [...prev.slice(-11), labels]);
    }
    setLabels(next);
    replaceCompiled(null);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1]!;
    setUndoStack((s) => s.slice(0, -1));
    setLabels(prev);
    replaceCompiled(null);
  };

  const handleUploadFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const loadedBlob = await loadFusedBlobFromGlbBuffer(
        buf,
        file.name,
        baseRig.spec,
        sourceUnit || undefined,
      );
      const auto = autoSegmentBlobToArchetype(loadedBlob, slots);
      setBlob(loadedBlob);
      setLabels(auto);
      setUndoStack([]);
      setBrushRadiusM(Number(Math.max(0.12, loadedBlob.sizeM[2] * 0.08).toFixed(2)));
      replaceCompiled(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const runCompileAndGate = async (): Promise<CompiledBlobVesselResult | null> => {
    setCompiling(true);
    setErrorMsg(null);
    try {
      const result = await compileSegmentedBlobToRig(blob, labels, baseRig.spec, slots, mounts);
      replaceCompiled(result);
      return result;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setCompiling(false);
    }
  };

  const handleDeploy = async () => {
    const res = compiled ?? (await runCompileAndGate());
    if (!res || !res.gate.valid) return;
    // Detach rig ownership from modal state before handing off to live wave tank
    setCompiled(null);
    onDeployRig(res.rig);
    onClose();
  };

  const handleDownloadKhr = async () => {
    const res = compiled ?? (await runCompileAndGate());
    if (!res || !res.gate.valid) return;
    downloadBlob(
      new Blob([res.gate.glbBytes], { type: "model/gltf-binary" }),
      `marina-${baseRig.spec.id}-segmented.khr.glb`,
    );
  };

  return (
    <div className="kit-modal-backdrop" role="dialog" aria-modal="true" aria-label="Archetype Mesh Segmenter and KHR3 Physics Gate">
      <div className="kit-modal glass">
        <header className="kit-modal-header">
          <div>
            <strong>Archetype Kit Segmenter &amp; KHR3 Physics Gate</strong>
            <small>
              Target archetype: {baseRig.spec.label} · {blob.triCount} tris · {blob.sizeM[2].toFixed(2)} × {blob.sizeM[0].toFixed(2)} × {blob.sizeM[1].toFixed(2)} m · 1/128 m dyadic snap
            </small>
          </div>
          <div className="kit-header-actions">
            <select
              aria-label="Imported asset source unit"
              value={sourceUnit}
              onChange={(e) => setSourceUnit(e.target.value as "" | SiSourceUnit)}
            >
              <option value="">Auto SI fit</option>
              <option value="m">Metres (m)</option>
              <option value="cm">Centimetres (cm)</option>
              <option value="mm">Millimetres (mm)</option>
              <option value="in">Inches (in)</option>
              <option value="ft">Feet (ft)</option>
            </select>
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleUploadFile(file);
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => fileInputRef.current?.click()}>
              <Upload size={13} />
              Import Fused .GLB
            </button>
            <button
              type="button"
              onClick={() => {
                const fused = createFusedArchetypeBlob(baseRig);
                setBlob(fused);
                setLabels(autoSegmentBlobToArchetype(fused, slots));
                setUndoStack([]);
                replaceCompiled(null);
              }}
            >
              <Layers size={13} />
              Fuse Archetype Blob
            </button>
            <button type="button" className="icon-close" aria-label="Close segmenter" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="kit-modal-body">
          <div className="kit-canvas-pane">
            <SegmentedBlobScene
              blob={blob}
              labels={labels}
              slots={slots}
              tool={tool}
              brushRadiusM={brushRadiusM}
              mirrorX={mirrorX}
              activeSlot={activeSlot}
              onApplyLabels={applyLabels}
            />
            <div className="kit-toolbar">
              <button
                type="button"
                className={tool === "orbit" ? "active" : ""}
                onClick={() => setTool("orbit")}
              >
                Orbit
              </button>
              <button
                type="button"
                className={tool === "brush" ? "active" : ""}
                onClick={() => setTool("brush")}
              >
                <Paintbrush size={12} />
                Paint Brush
              </button>
              <button
                type="button"
                className={tool === "island" ? "active" : ""}
                onClick={() => setTool("island")}
              >
                <Sparkles size={12} />
                Island Fill
              </button>
              <button
                type="button"
                className={tool === "slab" ? "active" : ""}
                onClick={() => setTool("slab")}
              >
                <Scissors size={12} />
                Axis Slab
              </button>
              <button
                type="button"
                onClick={() => applyLabels(autoSegmentBlobToArchetype(blob, slots), true)}
              >
                <Wand2 size={12} />
                Auto-Segment
              </button>
              <button type="button" disabled={undoStack.length === 0} onClick={handleUndo}>
                <RotateCcw size={12} />
                Undo
              </button>
            </div>

            {tool === "brush" && (
              <div className="kit-subbar">
                <label>
                  Radius {brushRadiusM.toFixed(2)} m
                  <input
                    type="range"
                    min={0.06}
                    max={Math.max(0.8, blob.sizeM[2] * 0.25)}
                    step={0.02}
                    value={brushRadiusM}
                    onChange={(e) => setBrushRadiusM(Number(e.target.value))}
                  />
                </label>
                <label className="kit-check">
                  <input type="checkbox" checked={mirrorX} onChange={(e) => setMirrorX(e.target.checked)} />
                  Mirror Port / Stbd
                </label>
              </div>
            )}

            {tool === "slab" && (
              <div className="kit-subbar">
                <select value={slabAxis} onChange={(e) => setSlabAxis(e.target.value as "x" | "y" | "z")}>
                  <option value="z">Z Station (Stern → Bow)</option>
                  <option value="y">Y Waterline (Keel → Top)</option>
                  <option value="x">X Beam (Port → Stbd)</option>
                </select>
                <label>
                  Min {Math.round(slabMin * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={slabMin}
                    onChange={(e) => setSlabMin(Number(e.target.value))}
                  />
                </label>
                <label>
                  Max {Math.round(slabMax * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={slabMax}
                    onChange={(e) => setSlabMax(Number(e.target.value))}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => applyLabels(sliceBlobAxisSlab(blob, labels, slabAxis, slabMin, slabMax, activeSlot), true)}
                >
                  Assign Slab
                </button>
              </div>
            )}
          </div>

          <aside className="kit-sidebar">
            <div className="kit-section-label">
              <span>Harlequin Archetype Parts</span>
              <b>{slots.length}</b>
            </div>
            <div className="kit-slot-list">
              {slots.map((slot, idx) => (
                <button
                  key={slot.id}
                  type="button"
                  className={`kit-slot-row ${activeSlot === idx ? "selected" : ""}`}
                  onClick={() => {
                    setActiveSlot(idx);
                    if (tool === "orbit") setTool("brush");
                  }}
                >
                  <span className="kit-swatch" style={{ backgroundColor: slot.colorHex }} />
                  <div>
                    <strong>{slot.label}</strong>
                    <small>
                      {slot.role}
                      {slot.actuation && slot.actuation !== "none" ? ` · ${slot.actuation}` : ""}
                    </small>
                  </div>
                  <b>{slotCounts[idx] ?? 0}</b>
                </button>
              ))}
            </div>

            <div className="kit-section-label">
              <span>Snap Shared Kit Parts</span>
              <b>04</b>
            </div>
            <div className="kit-mounts">
              <label className="kit-check">
                <input
                  type="checkbox"
                  checked={mounts.attachSeat}
                  onChange={(e) => {
                    setMounts((m) => ({ ...m, attachSeat: e.target.checked }));
                    replaceCompiled(null);
                  }}
                />
                <span>Cockpit Bucket Seat / Saddle</span>
              </label>
              <label className="kit-check">
                <input
                  type="checkbox"
                  checked={mounts.attachSteering}
                  onChange={(e) => {
                    setMounts((m) => ({ ...m, attachSteering: e.target.checked }));
                    replaceCompiled(null);
                  }}
                />
                <span>Steerable Handlebar / Helm Wheel</span>
              </label>
              <label className="kit-check">
                <input
                  type="checkbox"
                  checked={mounts.attachRudder}
                  onChange={(e) => {
                    setMounts((m) => ({ ...m, attachRudder: e.target.checked }));
                    replaceCompiled(null);
                  }}
                />
                <span>NACA Hydrodynamic Rudder</span>
              </label>
              <label className="kit-check">
                <input
                  type="checkbox"
                  checked={mounts.attachPropeller}
                  onChange={(e) => {
                    setMounts((m) => ({ ...m, attachPropeller: e.target.checked }));
                    replaceCompiled(null);
                  }}
                />
                <span>Hydrofoil Propeller Screw</span>
              </label>
            </div>

            <div className="kit-gate-box">
              <div className="kit-section-label">
                <span>KHR3 Physics Gate</span>
                <b className={compiled ? (compiled.gate.valid ? "valid" : "fault") : ""}>
                  {compiled ? (compiled.gate.valid ? "VALID KHR3" : "GATE REJECTED") : "UNVERIFIED"}
                </b>
              </div>
              {errorMsg && <p className="kit-error">{errorMsg}</p>}
              {compiled && (
                <div className="kit-gate-metrics">
                  <span>Bodies: {compiled.gate.dynamicBodyCount}</span>
                  <span>Colliders: {compiled.gate.colliderCount}</span>
                  <span>Joints: {compiled.gate.jointCount}</span>
                  <span>Thrusters: {compiled.gate.thrusterCount}</span>
                  <span>Draft WL: {compiled.gate.equilibriumWaterlineM.toFixed(2)} m</span>
                  <span>{(compiled.gate.byteLength / 1024).toFixed(1)} KB</span>
                </div>
              )}
              {compiled && compiled.gate.issues.length > 0 && (
                <p className="kit-error">{compiled.gate.issues.join(" · ")}</p>
              )}
              <div className="kit-gate-actions">
                <button type="button" disabled={compiling} onClick={() => void runCompileAndGate()}>
                  <CheckCircle2 size={13} />
                  {compiling ? "Validating…" : "Validate KHR3"}
                </button>
                <button
                  type="button"
                  disabled={compiling || Boolean(compiled && !compiled.gate.valid)}
                  onClick={() => void handleDownloadKhr()}
                >
                  <Download size={13} />
                  .KHR.GLB
                </button>
                <button
                  type="button"
                  className="kit-deploy-btn"
                  disabled={compiling || Boolean(compiled && !compiled.gate.valid)}
                  onClick={() => void handleDeploy()}
                >
                  <Play size={13} />
                  Drive Segmented Craft
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
