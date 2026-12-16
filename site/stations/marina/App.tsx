import { useEffect, useMemo, useState } from "react";
import { KitAuthorModal } from "./components/KitAuthorModal.js";
import { TouchControls } from "./components/TouchControls.js";
import { VesselDock, type LayerState } from "./components/VesselDock.js";
import { World } from "./components/World.js";
import { installDriveControls } from "./engine/input.js";
import { telemetryDomRefs } from "./engine/signals.js";
import { telemetry, type ControlMode } from "./engine/telemetry.js";
import { createVesselRig, disposeVesselRig } from "./engine/vessels/registry.js";
import type { VesselId, VesselLoadout, VesselRig } from "./engine/vessels/types.js";


export default function App() {
  const [selectedId, setSelectedId] = useState<VesselId>("jetski");
  const [mode, setMode] = useState<ControlMode>("drive");
  const [segmenterOpen, setSegmenterOpen] = useState(false);
  const [customRig, setCustomRig] = useState<VesselRig | null>(null);
  const [layers, setLayers] = useState<LayerState>({
    anchors: false,
    proxy: false,
    waves: true,
    exploded: false,
    ramp: true,
    harlequin: false,
  });
  const [loadouts, setLoadouts] = useState<Partial<Record<VesselId, VesselLoadout>>>({});
  const baseRig = useMemo(() => createVesselRig(selectedId, loadouts[selectedId]), [selectedId, loadouts]);
  const activeRig = customRig ?? baseRig;

  useEffect(() => () => disposeVesselRig(baseRig), [baseRig]);
  useEffect(() => () => {
    if (customRig) disposeVesselRig(customRig);
  }, [customRig]);
  useEffect(installDriveControls, []);

  const select = (id: VesselId) => {
    setCustomRig(null);
    setSelectedId(id);
    setMode("drive");
  };
  const selectVariant = (socketId: string, variantId: string) => {
    setCustomRig(null);
    setLoadouts((current) => ({ ...current, [selectedId]: { ...current[selectedId], [socketId]: variantId } }));
  };

  return (
    <main
      ref={(el) => {
        telemetryDomRefs.main = el;
      }}
      className="workbench"
      data-craft-id={selectedId}
      data-control-mode={mode}
      data-loadout={activeRig.loadoutKey}
      data-exploded={layers.exploded}
      data-finish-mode={layers.harlequin ? "harlequin" : "marine"}
      data-nozzle-submersion={telemetry.nozzlePercent.toFixed(1)}
      data-forward-thrust={telemetry.forwardThrustNewton.toFixed(1)}
      data-reverse-thrust={telemetry.reverseThrustNewton.toFixed(1)}
      data-throttle-command={telemetry.throttleCommand}
      data-boost-command={telemetry.boostCommand}
      data-rudder-deg={telemetry.rudderAngleDeg.toFixed(1)}
      data-rudder-force={telemetry.rudderForceNewton.toFixed(1)}
      data-player-local={telemetry.playerLocal?.map((value) => value.toFixed(3)).join(",") ?? ""}
    >
      <div className="viewport" aria-label={`Interactive three-dimensional ${activeRig.spec.label} wave tank`}>
        <World
          rig={activeRig}
          showAnchors={layers.anchors}
          showProxy={layers.proxy}
          showExploded={layers.exploded}
          showRamp={layers.ramp}
          waves={layers.waves}
          finishMode={layers.harlequin ? "harlequin" : "marine"}
          mode={mode}
          onModeChange={setMode}
        />
      </div>
      <VesselDock
        rig={activeRig}
        selectedId={selectedId}
        hasCustomRig={Boolean(customRig)}
        onSelect={select}
        onVariantSelect={selectVariant}
        onOpenSegmenter={() => setSegmenterOpen(true)}
        mode={mode}
        layers={layers}
        onLayersChange={setLayers}
      />
      <KitAuthorModal
        open={segmenterOpen}
        baseRig={baseRig}
        onClose={() => setSegmenterOpen(false)}
        onDeployRig={(deployed) => {
          setCustomRig(deployed);
          setMode("drive");
        }}
      />
      <TouchControls mode={mode} boardable={activeRig.spec.boardable} />
      <footer className="drive-help">
        <span>
          <kbd>W</kbd>
          <kbd>S</kbd> THROTTLE / REVERSE
        </span>
        <span>
          <kbd>A</kbd>
          <kbd>D</kbd> STEER / MOVE
        </span>
        <span>
          <kbd>SHIFT</kbd> BOOST / RUN
        </span>
        <span>
          <kbd>SPACE</kbd> BRAKE / JUMP
        </span>
        <span>
          <kbd>E</kbd> BOARD / HELM / EXIT
        </span>
        <span>
          <kbd>C</kbd> CAMERA ASTERN
        </span>
        <span>DRAG TO ORBIT · SCROLL TO ZOOM</span>
      </footer>
      <div className="corner corner-tl" />
      <div className="corner corner-br" />
    </main>
  );
}
