import { useEffect, useState } from "react";
import {
  Activity,
  Anchor,
  ArrowDownToLine,
  Box,
  ChevronDown,
  ChevronUp,
  Circle,
  DoorOpen,
  Download,
  Film,
  ListTree,
  Palette,
  Play,
  RotateCcw,
  ScanLine,
  Scissors,
  ShieldCheck,
  Square,
  TrendingUp,
  Waves,
} from "lucide-react";
import { exportAndValidateVesselKhrGlb } from "../engine/khrAuthoring.js";
import { downloadAssemblyManifest } from "../engine/manifest.js";
import { downloadBlob, physicsReplay } from "../engine/replay.js";
import {
  finiteStateSignal,
  recordingSignal,
  replayHasFramesSignal,
  replayingSignal,
  replayScrubbableSignal,
  solverReadySignal,
  telemetryDomRefs,
  useSignalValue,
} from "../engine/signals.js";
import {
  dispatchMarinaCommand,
  dispatchMarinaDrop,
  dispatchReplayControl,
  telemetry,
  type ControlMode,
} from "../engine/telemetry.js";
import { VESSEL_PART_CATALOG } from "../engine/vessels/partCatalog.js";
import { VESSEL_CATALOG } from "../engine/vessels/registry.js";
import type { VesselId, VesselRig } from "../engine/vessels/types.js";

export interface LayerState {
  anchors: boolean;
  proxy: boolean;
  waves: boolean;
  exploded: boolean;
  ramp: boolean;
  harlequin: boolean;
}

const groups = [
  { label: "Power & Work", ids: ["yacht", "fishing", "speed", "jetski", "tug"] },
  { label: "Sail & Heritage", ids: ["sailboat", "classic"] },
  { label: "Paddle & Swim", ids: ["canoe", "kayak", "boogie", "surfboard", "tube"] },
] as const;

function Readout({
  label,
  initialValue,
  unit,
  bindRef,
}: {
  label: string;
  initialValue: string;
  unit: string;
  bindRef: (el: HTMLElement | null) => void;
}) {
  return (
    <div className="readout">
      <span>{label}</span>
      <strong>
        <b ref={bindRef}>{initialValue}</b>
        <small>{unit}</small>
      </strong>
    </div>
  );
}

export function VesselDock({
  rig,
  selectedId,
  hasCustomRig,
  onSelect,
  onVariantSelect,
  onOpenSegmenter,
  mode,
  layers,
  onLayersChange,
}: {
  rig: VesselRig;
  selectedId: VesselId;
  hasCustomRig?: boolean;
  onSelect: (id: VesselId) => void;
  onVariantSelect: (socketId: string, variantId: string) => void;
  onOpenSegmenter: () => void;
  mode: ControlMode;
  layers: LayerState;
  onLayersChange: (layers: LayerState) => void;
}) {
  const isCompactViewport = () =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches;
  const [inspectorTab, setInspectorTab] = useState<"parts" | "sockets">("parts");
  const [libraryOpen, setLibraryOpen] = useState(() => !isCompactViewport());
  const [inspectorOpen, setInspectorOpen] = useState(() => !isCompactViewport());
  const [exportingGlb, setExportingGlb] = useState(false);
  const [exportingKhr, setExportingKhr] = useState(false);
  const [khrGateStatus, setKhrGateStatus] = useState<string | null>(null);

  const toggleLibrary = () => {
    setLibraryOpen((open) => {
      const next = !open;
      if (next && isCompactViewport()) setInspectorOpen(false);
      return next;
    });
  };
  const toggleInspector = () => {
    setInspectorOpen((open) => {
      const next = !open;
      if (next && isCompactViewport()) setLibraryOpen(false);
      return next;
    });
  };
  const handleSelectVessel = (id: VesselId) => {
    onSelect(id);
    if (isCompactViewport()) setLibraryOpen(false);
  };

  const solverReady = useSignalValue(solverReadySignal);
  const finite = useSignalValue(finiteStateSignal);
  const recording = useSignalValue(recordingSignal);
  const replaying = useSignalValue(replayingSignal);
  const hasReplayFrames = useSignalValue(replayHasFramesSignal);
  const replayScrubbable = useSignalValue(replayScrubbableSignal);

  useEffect(() => {
    if (telemetryDomRefs.mass) {
      telemetryDomRefs.mass.textContent = rig.mass.massKg.toFixed(0);
    }
    setKhrGateStatus(null);
  }, [rig]);

  const socketCatalog = selectedId === "jetski" && !hasCustomRig ? VESSEL_PART_CATALOG.jetski : [];
  const toggle = (key: keyof LayerState) => onLayersChange({ ...layers, [key]: !layers[key] });
  const interactionLabel =
    mode === "helm"
      ? "Leave helm"
      : mode === "deck"
        ? "Helm / disembark"
        : rig.spec.boardable
          ? "Board vessel"
          : "No deck access";

  const exportGlb = async () => {
    if (exportingGlb || !hasReplayFrames) return;
    setExportingGlb(true);
    try {
      const bytes = await physicsReplay.exportGlb(rig);
      downloadBlob(new Blob([bytes as BlobPart], { type: "model/gltf-binary" }), `marina-${rig.spec.id}-replay.glb`);
    } finally {
      setExportingGlb(false);
    }
  };

  const exportValidatedKhrGlb = async () => {
    if (exportingKhr) return;
    setExportingKhr(true);
    try {
      const report = await exportAndValidateVesselKhrGlb(rig);
      if (!report.valid) {
        setKhrGateStatus(`Gate failed: ${report.issues[0] ?? "invalid KHR bundle"}`);
        return;
      }
      setKhrGateStatus(`KHR3 valid · ${report.colliderCount} col · ${report.jointCount} jnt`);
      downloadBlob(
        new Blob([report.glbBytes], { type: "model/gltf-binary" }),
        `marina-${rig.spec.id}.khr.glb`,
      );
    } finally {
      setExportingKhr(false);
    }
  };

  const exportTrace = () => {
    if (!hasReplayFrames) return;
    downloadBlob(
      new Blob([physicsReplay.toTraceJson(rig)], { type: "application/json" }),
      `marina-${rig.spec.id}-trace.json`,
    );
  };

  return (
    <>
      <aside className={`vessel-library glass ${libraryOpen ? "open" : "closed"}`} aria-label="Watercraft library">
        <button className="library-brand" onClick={toggleLibrary} aria-expanded={libraryOpen}>
          <span className="brand-mark">
            <Anchor size={22} strokeWidth={1.6} />
          </span>
          <span>
            <strong>MARINA</strong>
            <small>Watercraft Physics Workbench</small>
          </span>
          <b>12</b>
        </button>
        {libraryOpen && (
          <div className="library-scroll">
            {groups.map((group) => (
              <section className="craft-group" key={group.label}>
                <h2>{group.label}</h2>
                {group.ids.map((id) => {
                  const craft = VESSEL_CATALOG.find((entry) => entry.id === id)!;
                  const index = VESSEL_CATALOG.indexOf(craft) + 1;
                  return (
                    <button
                      key={id}
                      className={`craft-selector ${selectedId === id ? "selected" : ""}`}
                      onClick={() => handleSelectVessel(id)}
                      aria-pressed={selectedId === id}
                      data-craft={id}
                    >
                      <span>{String(index).padStart(2, "0")}</span>
                      <strong>{craft.label}</strong>
                      {craft.boardable && <DoorOpen size={13} aria-label="Boardable" />}
                    </button>
                  );
                })}
              </section>
            ))}
            <div className="craft-brief">
              <span>
                {rig.spec.family} · {rig.spec.dimensions.length.toFixed(2)} m LOA
              </span>
              <p>{rig.spec.description}</p>
            </div>
          </div>
        )}
      </aside>

      <section
        className={`engineering-panel glass ${inspectorOpen ? "open" : "collapsed"}`}
        aria-label="Live engineering inspector"
      >
        <header className="engineering-heading">
          <div>
            <Activity size={15} />
            <span>Live Telemetry</span>
          </div>
          <span className={`simulation-state ${finite ? "valid" : "fault"}`}>
            {solverReady ? "SOLVER LIVE" : "INITIALIZING"}
          </span>
          <button
            type="button"
            className="mobile-panel-toggle"
            aria-label={inspectorOpen ? "Collapse inspector" : "Expand inspector"}
            aria-expanded={inspectorOpen}
            onClick={toggleInspector}
          >
            {inspectorOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </header>

        <div className="engineering-body">
          <div className="craft-identity">
            <span>{hasCustomRig ? "CUSTOM KHR3" : rig.spec.id.toUpperCase()}</span>
            <strong>{rig.spec.label}</strong>
            <small>{mode.toUpperCase()} · ECCTRL WATER</small>
          </div>
          <div className="readout-grid">
            <Readout
              label="TOTAL MASS"
              initialValue={rig.mass.massKg.toFixed(0)}
              unit="kg"
              bindRef={(el) => {
                telemetryDomRefs.mass = el;
              }}
            />
            <Readout
              label="DISPLACED"
              initialValue={telemetry.displacedLitres.toFixed(1)}
              unit="L"
              bindRef={(el) => {
                telemetryDomRefs.displaced = el;
              }}
            />
            <Readout
              label="SUBMERGED"
              initialValue={telemetry.submergedPercent.toFixed(1)}
              unit="%"
              bindRef={(el) => {
                telemetryDomRefs.submerged = el;
              }}
            />
            <Readout
              label="DRAFT"
              initialValue={telemetry.draftMetres.toFixed(3)}
              unit="m"
              bindRef={(el) => {
                telemetryDomRefs.draft = el;
              }}
            />
            <Readout
              label="SPEED"
              initialValue={telemetry.speedKmh.toFixed(1)}
              unit="km/h"
              bindRef={(el) => {
                telemetryDomRefs.speed = el;
              }}
            />
            <Readout
              label="NET THRUST"
              initialValue={telemetry.thrustNewton.toFixed(0)}
              unit="N"
              bindRef={(el) => {
                telemetryDomRefs.thrust = el;
              }}
            />
          </div>
          <div className="micro-readout">
            <span>ALT</span>
            <b
              ref={(el) => {
                telemetryDomRefs.alt = el;
              }}
            >
              {telemetry.altitudeM.toFixed(1)} m
            </b>
            <span>PEAK</span>
            <b
              ref={(el) => {
                telemetryDomRefs.peak = el;
              }}
            >
              {telemetry.peakImpactG.toFixed(1)} g
            </b>
            <span>RUDDER</span>
            <b
              ref={(el) => {
                telemetryDomRefs.rudder = el;
              }}
            >
              {telemetry.rudderAngleDeg.toFixed(0)}°
            </b>
            <span
              ref={(el) => {
                telemetryDomRefs.boost = el;
              }}
              className={telemetry.boostActive ? "boost active" : "boost"}
            >
              {telemetry.boostActive ? "BOOST ACTIVE" : "BOOST READY"}
            </span>
          </div>

          <section className="lab-section" aria-label="Drop test and 60 Hz physics replay">
            <div className="panel-section-title">
              <span>Drop &amp; 60 Hz Replay</span>
              <b
                ref={(el) => {
                  telemetryDomRefs.replayBadge = el;
                }}
              >
                {recording
                  ? `REC ${telemetry.replayDurationSec.toFixed(1)}s`
                  : replaying
                    ? `SCRUB ${telemetry.replayTimeSec.toFixed(2)}s`
                    : `${telemetry.replayFrames} F`}
              </b>
            </div>
            <div className="drop-grid">
              {[5, 50, 500].map((height) => (
                <button
                  key={height}
                  type="button"
                  className="drop-button"
                  data-drop={height}
                  onClick={() => dispatchMarinaDrop(height)}
                >
                  <ArrowDownToLine size={12} />
                  Drop {height}m
                </button>
              ))}
            </div>
            <div className="replay-grid">
              <button
                type="button"
                className={recording ? "rec-active" : ""}
                onClick={() => dispatchReplayControl({ action: recording ? "record-stop" : "record-start" })}
              >
                {recording ? <Square size={11} /> : <Circle size={11} />}
                {recording ? "Stop" : "Rec"}
              </button>
              <button
                type="button"
                disabled={!hasReplayFrames}
                onClick={() => dispatchReplayControl({ action: replaying ? "live" : "play" })}
              >
                <Play size={11} />
                {replaying ? "Live" : "Play"}
              </button>
              <button
                type="button"
                disabled={!hasReplayFrames || exportingGlb}
                onClick={() => void exportGlb()}
                title="Export Khronos glTF 2.0 animated .glb"
              >
                <Film size={11} />
                {exportingGlb ? "…" : ".GLB"}
              </button>
              <button
                type="button"
                disabled={!hasReplayFrames}
                onClick={exportTrace}
                title="Export 60 Hz physics trace JSON"
              >
                <Download size={11} />
                .JSON
              </button>
            </div>
            {replayScrubbable && (
              <label className="replay-scrubber">
                <input
                  ref={(el) => {
                    telemetryDomRefs.replayRange = el;
                  }}
                  type="range"
                  aria-label="Replay timeline scrubber"
                  min={0}
                  max={Math.max(0.01, telemetry.replayDurationSec)}
                  step={1 / 60}
                  defaultValue={Math.min(telemetry.replayDurationSec, telemetry.replayTimeSec)}
                  onChange={(event) => dispatchReplayControl({ action: "scrub", timeSec: Number(event.target.value) })}
                />
                <span
                  ref={(el) => {
                    telemetryDomRefs.replayTimeText = el;
                  }}
                >
                  {telemetry.replayTimeSec.toFixed(2)} / {telemetry.replayDurationSec.toFixed(2)} s
                </span>
              </label>
            )}
          </section>

          {socketCatalog.length > 0 && (
            <section className="loadout-editor" aria-label="Socket loadout">
              <div className="panel-section-title">
                <span>Socket Loadout</span>
                <b>{String(socketCatalog.length).padStart(2, "0")}</b>
              </div>
              {socketCatalog.map((socket) => (
                <label className="loadout-row" key={socket.id}>
                  <span>{socket.label}</span>
                  <select
                    aria-label={`${socket.label} variant`}
                    data-socket={socket.id}
                    value={rig.loadout[socket.id] ?? socket.defaultVariantId}
                    onChange={(event) => onVariantSelect(socket.id, event.target.value)}
                  >
                    {socket.variants.map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </section>
          )}

          <div className="panel-section-title">
            <span>Workbench Layers</span>
            <b>06</b>
          </div>
          <div className="layer-grid">
            <button
              className={layers.harlequin ? "active diagnostic" : ""}
              onClick={() => toggle("harlequin")}
              aria-pressed={layers.harlequin}
            >
              <Palette size={14} />
              <span>Harlequin kit</span>
              <b>{layers.harlequin ? "ON" : "OFF"}</b>
            </button>
            <button className={layers.ramp ? "active" : ""} onClick={() => toggle("ramp")} aria-pressed={layers.ramp}>
              <TrendingUp size={14} />
              <span>Launch ramp</span>
              <b>{layers.ramp ? "ON" : "OFF"}</b>
            </button>
            <button
              className={layers.anchors ? "active" : ""}
              onClick={() => toggle("anchors")}
              aria-pressed={layers.anchors}
            >
              <ScanLine size={14} />
              <span>Anchors</span>
              <b>{layers.anchors ? "ON" : "OFF"}</b>
            </button>
            <button
              className={layers.proxy ? "active diagnostic" : ""}
              onClick={() => toggle("proxy")}
              aria-pressed={layers.proxy}
            >
              <Box size={14} />
              <span>Displacement</span>
              <b>{layers.proxy ? "ON" : "OFF"}</b>
            </button>
            <button className={layers.waves ? "active" : ""} onClick={() => toggle("waves")} aria-pressed={layers.waves}>
              <Waves size={14} />
              <span>Gerstner waves</span>
              <b>{layers.waves ? "ON" : "OFF"}</b>
            </button>
            <button
              className={layers.exploded ? "active diagnostic" : ""}
              onClick={() => toggle("exploded")}
              aria-pressed={layers.exploded}
            >
              <ListTree size={14} />
              <span>Exploded</span>
              <b>{layers.exploded ? "ON" : "OFF"}</b>
            </button>
          </div>

          <div className="khr-kit-strip">
            <button type="button" onClick={onOpenSegmenter}>
              <Scissors size={13} />
              Segment Blob
            </button>
            <button
              type="button"
              disabled={exportingKhr}
              onClick={() => void exportValidatedKhrGlb()}
              title="Validate and export Khronos KHR_physics_rigid_bodies .khr.glb"
            >
              <ShieldCheck size={13} />
              {exportingKhr ? "Gating…" : "Export KHR3"}
            </button>
          </div>
          {khrGateStatus && <div className="khr-gate-banner">{khrGateStatus}</div>}

          <div className="action-grid">
            <button
              className="interact-button"
              disabled={!rig.spec.boardable && mode === "drive"}
              onClick={() => dispatchMarinaCommand("interact")}
            >
              <DoorOpen size={15} />
              {interactionLabel}
              <kbd>E</kbd>
            </button>
            <button className="reset-button" onClick={() => dispatchMarinaCommand("reset")}>
              <RotateCcw size={15} />
              Reset
              <kbd>R</kbd>
            </button>
          </div>

          <div className="assembly-heading">
            <div className="assembly-tabs" role="tablist" aria-label="Assembly data">
              <button role="tab" aria-selected={inspectorTab === "parts"} onClick={() => setInspectorTab("parts")}>
                <ListTree size={13} />
                Parts <b>{rig.parts.length}</b>
              </button>
              <button role="tab" aria-selected={inspectorTab === "sockets"} onClick={() => setInspectorTab("sockets")}>
                <ScanLine size={13} />
                Sockets <b>{rig.sockets.length}</b>
              </button>
            </div>
            <button
              className="export-button"
              title="Download assembly manifest"
              aria-label="Download assembly manifest"
              onClick={() => downloadAssemblyManifest(rig)}
            >
              <Download size={14} />
            </button>
          </div>
          <div className="assembly-list" role="tabpanel">
            {inspectorTab === "parts"
              ? rig.parts.map((part) => (
                  <div className="assembly-row" key={part.id}>
                    <span className={`part-role role-${part.role}`} />
                    <div>
                      <strong>{part.id}</strong>
                      <small>
                        {part.kitTag ?? part.role}
                        {part.walkable ? " · walkable" : ""}
                      </small>
                    </div>
                    <b>{part.massKg.toFixed(part.massKg < 10 ? 1 : 0)} kg</b>
                  </div>
                ))
              : rig.sockets.map((socket) => (
                  <div className="assembly-row" key={socket.id}>
                    <span className="socket-glyph" />
                    <div>
                      <strong>{socket.id}</strong>
                      <small>
                        {socket.kind} · {socket.clearanceM.toFixed(3)} m clearance
                      </small>
                    </div>
                    <b>{socket.position.map((value) => value.toFixed(1)).join(" / ")}</b>
                  </div>
                ))}
          </div>
          <footer className="integrity-line">
            <span className={finite ? "valid" : "fault"}>{finite ? "FINITE STATE" : "NUMERIC FAULT"}</span>
            <span>{rig.displacementCells.length} CONVEX CELLS</span>
            <span>1/128 M</span>
          </footer>
        </div>
      </section>
    </>
  );
}
