import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, X } from 'lucide-react';
import { LabDock } from './components/LabDock';
import { buildKhrPhysicsManifest, WEAPON_ARCHETYPES } from './engine/weaponSpecs';
import { useArmoryStore, useShallow } from './store/useArmoryStore';
import type {
  CustomCadPartSpec,
  GlbValidationReport,
  LabCommandHandle,
  ScopeZoomLevel,
  SimTelemetry,
  ThermalPaletteId,
  WeaponArchetypeId,
  WorkspaceMode,
} from './types/physicsSchema';

const ArmoryScene = React.lazy(() =>
  import('./components/ArmoryScene').then((m) => ({ default: m.ArmoryScene }))
);
const CadSketchModal = React.lazy(() =>
  import('./components/CadSketchModal').then((m) => ({ default: m.CadSketchModal }))
);

const NAV_ITEMS: { id: WorkspaceMode; label: string }[] = [
  { id: 'workbench', label: 'Workbench' },
  { id: 'ammo', label: 'Ammo' },
  { id: 'uv', label: 'Mesh' },
];

const DIGIT_TO_ARCHETYPE: Record<string, WeaponArchetypeId> = {
  Digit1: 'pistol',
  Digit2: 'revolver',
  Digit3: 'smg',
  Digit4: 'shotgun',
  Digit5: 'bolt-rifle',
  Digit6: 'rotary-gl',
  Digit7: 'rpg',
};

const ZOOM_CYCLE: ScopeZoomLevel[] = [2, 4, 8, 16, 20];
const THERMAL_CYCLE: ThermalPaletteId[] = ['ironbow', 'white-hot', 'nv-green'];

export const LabHeader: React.FC<{ onPrimaryExport: () => void }> = ({ onPrimaryExport }) => {
  const { workspace, hasUploadedGlb, setWorkspace } = useArmoryStore(
    useShallow((s) => ({
      workspace: s.workspace,
      hasUploadedGlb: Boolean(s.uploadedGlb),
      setWorkspace: s.setWorkspace,
    }))
  );

  return (
    <header className="h-10 touch-header shrink-0 flex items-center justify-between gap-3 sm:gap-8 bg-[var(--surface-0)] border-b border-white/[0.08] z-20 pt-[env(safe-area-inset-top)] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] overflow-x-auto pf-scroll">
      <span className="text-xs sm:text-sm font-semibold tracking-tight text-zinc-100 whitespace-nowrap shrink-0">
        KHR Armory
      </span>

      <nav className="flex items-center gap-3 sm:gap-6 text-xs font-medium overflow-x-auto pf-scroll min-w-0">
        {NAV_ITEMS.map((item) => {
          const active = workspace === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setWorkspace(item.id)}
              className={`touch-target inline-flex items-center justify-center px-1.5 sm:px-0 py-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active
                  ? 'text-zinc-100 underline decoration-zinc-100 decoration-2 underline-offset-8'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onPrimaryExport}
          className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1 text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>
            {workspace === 'ammo'
              ? 'Export Ammo'
              : hasUploadedGlb
                ? 'Export Rig'
                : 'Export .glb'}
          </span>
        </button>
      </div>
    </header>
  );
};

export const JsonDrawer: React.FC<{
  open: boolean;
  jsonText: string;
  onClose: () => void;
  onCopy: () => void;
}> = ({ open, jsonText, onClose, onCopy }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="studio-dialog w-[min(640px,96vw)] max-h-[85dvh] rounded-lg border border-white/[0.12] bg-[var(--surface-0)] text-zinc-100 p-0 overflow-hidden"
    >
      <div className="flex flex-col max-h-[85dvh]">
        <div className="h-10 px-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <span className="text-xs font-mono text-zinc-200">
            KHR_physics_rigid_bodies · KHR_implicit_shapes
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopy}
              className="touch-target inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-[var(--surface-1)] hover:bg-zinc-800 text-zinc-200 border border-white/[0.08] rounded-md cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="touch-target p-1.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <pre className="flex-1 overflow-auto p-4 text-[11px] leading-relaxed font-mono text-zinc-300 pf-scroll">
          {jsonText}
        </pre>
      </div>
    </dialog>
  );
};

export function App() {
  const sceneRef = useRef<LabCommandHandle | null>(null);
  const ammoDomRef = useRef<HTMLSpanElement | null>(null);
  const jointsDomRef = useRef<HTMLSpanElement | null>(null);
  const casingsDomRef = useRef<HTMLSpanElement | null>(null);
  const hoverDomRef = useRef<HTMLSpanElement | null>(null);

  const [jsonOpen, setJsonOpen] = useState(false);
  const [cadModalOpen, setCadModalOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const customCadPart = useArmoryStore((s) => s.customCadPart);

  const getManifestJsonString = useCallback(() => {
    const s = useArmoryStore.getState();
    return JSON.stringify(
      buildKhrPhysicsManifest(
        s.archetypeId,
        s.tuning,
        sceneRef.current?.getIkWorldOffsets(),
        s.loadout,
        s.partOffsets as Record<string, [number, number, number]>,
        s.customCadPart,
        s.exportForwardAxis,
        s.partScales as Record<string, [number, number, number]>
      ),
      null,
      2
    );
  }, []);

  const jsonManifestText = useMemo(
    () => (jsonOpen ? getManifestJsonString() : ''),
    [jsonOpen, getManifestJsonString]
  );

  const handleCopyJson = useCallback(() => {
    const { setStatusMessage } = useArmoryStore.getState();
    navigator.clipboard
      ?.writeText(getManifestJsonString())
      .then(() => setStatusMessage('Copied KHR_physics_rigid_bodies schema JSON'))
      .catch(() => setStatusMessage('Clipboard blocked — open JSON drawer to copy'));
  }, [getManifestJsonString]);

  const handleDownloadJson = useCallback(() => {
    const { archetypeId, setStatusMessage } = useArmoryStore.getState();
    const blob = new Blob([getManifestJsonString()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `khr_armory_${archetypeId}_manifest.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMessage(`Saved khr_armory_${archetypeId}_manifest.json`);
  }, [getManifestJsonString]);

  const runGlbExport = useCallback(
    async <T extends { filename: string; byteSize: number; validation: GlbValidationReport }>(
      pendingMsg: string,
      task: () => Promise<T>,
      formatDone: (res: T, kb: string) => string
    ) => {
      const { setStatusMessage, setLastValidation } = useArmoryStore.getState();
      setStatusMessage(pendingMsg);
      try {
        const res = await task();
        setLastValidation(res.validation);
        if (!res.validation.valid) {
          setStatusMessage(
            `Export blocked — ${res.validation.errors[0] ?? 'GLB validation failed'}`
          );
          return;
        }
        setStatusMessage(formatDone(res, (res.byteSize / 1024).toFixed(1)));
      } catch (err) {
        setStatusMessage(`Export error: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    },
    []
  );

  const handlePrimaryExport = useCallback(() => {
    const s = useArmoryStore.getState();
    if (s.workspace === 'ammo') {
      void runGlbExport(
        'Packing upright multi-LOD ammo .glb...',
        async () => {
          const { exportAmmoLodsGlb } = await import('./engine/glbPhysicsExporter');
          return exportAmmoLodsGlb(s.archetypeId, s.ammoSpec.radialSides, s.ammoSpec);
        },
        (res, kb) =>
          `Exported ${res.filename} · ${kb} KB · ${res.validation.stats.triangles} tris · Capsule Collider`
      );
      return;
    }
    if (s.uploadedGlb) {
      const uploaded = s.uploadedGlb;
      void runGlbExport(
        `Rigging & exporting ${uploaded.name} with KHR_physics_rigid_bodies...`,
        async () => {
          const { exportTaggedExternalGlb } = await import('./engine/glbPhysicsExporter');
          return exportTaggedExternalGlb(
            uploaded.buffer,
            uploaded.name,
            s.importedPartTags,
            s.tuning,
            s.exportForwardAxis,
            s.uploadedSegmentationMode
          );
        },
        (res, kb) =>
          `Exported ${res.filename} · ${kb} KB · ${res.renamedCount} parts · ${res.jointCount} KHR joints`
      );
      return;
    }
    void runGlbExport(
      'Packing binary .glb + KHR_physics_rigid_bodies...',
      async () => {
        const { exportWeaponKhrGlb } = await import('./engine/glbPhysicsExporter');
        return exportWeaponKhrGlb(
          s.archetypeId,
          s.loadout,
          s.tuning,
          sceneRef.current?.getIkWorldOffsets(),
          s.partOffsets,
          s.customCadPart,
          s.exportForwardAxis,
          s.partScales
        );
      },
      (res, kb) =>
        `Exported ${res.filename} · ${kb} KB · ${res.validation.stats.triangles} tris · ${res.jointCount} joints`
    );
  }, [runGlbExport]);

  const handleExportCustomCadSpec = useCallback(
    (spec: CustomCadPartSpec) => {
      const { exportForwardAxis } = useArmoryStore.getState();
      void runGlbExport(
        `Extruding ${spec.name}.glb...`,
        async () => {
          const { exportCustomCadGlb } = await import('./engine/glbPhysicsExporter');
          return exportCustomCadGlb(spec, exportForwardAxis);
        },
        (res, kb) => `Exported ${res.filename} · ${kb} KB · ${res.validation.stats.triangles} tris`
      );
    },
    [runGlbExport]
  );

  // Imperative DOM telemetry callback (mutates span textContent directly; zero React state updates)
  const handleTelemetry = useCallback((t: SimTelemetry) => {
    const { archetypeId } = useArmoryStore.getState();
    const cfg = WEAPON_ARCHETYPES[archetypeId];
    if (ammoDomRef.current) {
      const status =
        t.reloadState !== 'ready'
          ? t.reloadState
          : t.needsPump
            ? archetypeId === 'bolt-rifle'
              ? 'Cycle Bolt (F)'
              : 'Pump (F)'
            : t.chambered
              ? 'Ready'
              : 'Empty (R)';
      ammoDomRef.current.textContent = `${cfg.shortName} · Mag ${t.magAmmo}/${t.magCapacity} · ${status}`;
    }
    if (jointsDomRef.current) {
      jointsDomRef.current.textContent = `Slide ${t.slideMm.toFixed(1)}mm · Breech ${t.breechDeg.toFixed(0)}° · Trig ${t.triggerDeg.toFixed(0)}°`;
    }
    if (casingsDomRef.current) {
      casingsDomRef.current.textContent = `Casings ${t.activeCasings}`;
    }
  }, []);

  // Global keyboard shortcuts reading latest store state via getState()
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (cadModalOpen || jsonOpen || e.repeat) return;

      const s = useArmoryStore.getState();
      if (e.ctrlKey || e.metaKey) {
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) s.redoPartOffset();
          else s.undoPartOffset();
        } else if (e.code === 'KeyY') {
          e.preventDefault();
          s.redoPartOffset();
        }
        return;
      }
      if (e.altKey) return;

      const arch = DIGIT_TO_ARCHETYPE[e.code];
      if (arch) return s.selectArchetype(arch);

      if (e.code === 'Space') {
        e.preventDefault();
        sceneRef.current?.fireOnce();
      } else if (e.code === 'KeyR') sceneRef.current?.reloadAction();
      else if (e.code === 'KeyF') sceneRef.current?.rackAction();
      else if (e.code === 'KeyP') s.toggleSimPause();
      else if (e.code === 'Period') {
        e.preventDefault();
        sceneRef.current?.stepFrame30Fps();
      } else if (e.code === 'KeyV') s.toggleAds();
      else if (e.code === 'KeyL') {
        s.updateLoadout(
          s.loadout.underbarrel !== 'laser-lam'
            ? { underbarrel: 'laser-lam', laserActive: true }
            : { laserActive: s.loadout.laserActive === false }
        );
      } else if (e.code === 'KeyZ') {
        if (s.loadout.optic === 'zoom-scope') {
          const idx = ZOOM_CYCLE.indexOf(s.loadout.scopeZoom ?? 8);
          s.updateLoadout({ scopeZoom: ZOOM_CYCLE[(idx + 1) % ZOOM_CYCLE.length] });
        } else if (s.loadout.optic === 'thermal-ir') {
          const idx = THERMAL_CYCLE.indexOf(s.loadout.thermalPalette ?? 'ironbow');
          s.updateLoadout({ thermalPalette: THERMAL_CYCLE[(idx + 1) % THERMAL_CYCLE.length] });
        } else {
          s.updateLoadout({ optic: 'zoom-scope', scopeZoom: 8 });
        }
      } else if (e.code === 'KeyX') {
        s.updateTuning({ xrayReceiver: !s.tuning.xrayReceiver });
      } else if (e.code === 'KeyC') {
        s.setAdsMode(false);
        sceneRef.current?.resetCamera(s.workspace === 'ammo' ? 'ammo' : 'iso');
      } else if (e.code === 'KeyG') {
        if (s.moveGizmoEnabled && s.selectedPart && s.gizmoMode === 'scale') {
          s.setGizmoMode('translate');
        } else {
          s.setGizmoMode('translate');
          s.toggleMoveGizmo();
        }
      } else if (e.code === 'KeyS') {
        if (s.selectedPart) {
          s.setGizmoMode('scale');
          s.setMoveGizmoEnabled(true);
        }
      } else if (e.code === 'KeyT') {
        s.toggleSlowMo();
        sceneRef.current?.triggerSlowMoInspect();
      } else if (e.code === 'KeyH') {
        s.toggleDock();
      } else if (e.code === 'Escape') {
        s.setAdsMode(false);
        setJsonOpen(false);
        s.selectIkAnchor(null);
        s.selectPart(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cadModalOpen, jsonOpen]);

  return (
    <div
      className="w-full h-dvh flex flex-col overflow-hidden bg-[var(--surface-0)]"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void useArmoryStore.getState().uploadGlbFile(file);
      }}
    >
      <LabHeader onPrimaryExport={handlePrimaryExport} />

      <main className="flex-1 relative min-w-0 min-h-0">
        <Suspense
          fallback={
            <div className="w-full h-full flex items-center justify-center bg-[var(--surface-0)] text-xs font-mono text-zinc-400">
              Initializing KHR Armory viewport...
            </div>
          }
        >
          <ArmoryScene
            ref={sceneRef}
            hoverDomRef={hoverDomRef}
            onTelemetry={handleTelemetry}
          />
        </Suspense>

        <LabDock
          sceneRef={sceneRef}
          telemetryRefs={{
            ammoRef: ammoDomRef,
            jointsRef: jointsDomRef,
            casingsRef: casingsDomRef,
            hoverRef: hoverDomRef,
          }}
          onOpenCadSketch={() => setCadModalOpen(true)}
          onOpenJson={() => setJsonOpen(true)}
          onDownloadJson={handleDownloadJson}
        />
      </main>

      {dragOver && (
        <div className="fixed inset-[max(1rem,env(safe-area-inset-top))] z-40 pointer-events-none border border-dashed border-white/25 bg-[var(--surface-0)]/90 rounded-lg flex items-center justify-center p-4 text-center">
          <div className="text-xs font-mono text-zinc-200">
            Drop .glb or .gltf to load and rig
          </div>
        </div>
      )}

      {cadModalOpen && (
        <Suspense fallback={null}>
          <CadSketchModal
            open={cadModalOpen}
            initialSpec={customCadPart}
            onClose={() => setCadModalOpen(false)}
            onApply={(spec) => {
              useArmoryStore.getState().applyCustomCad(spec);
              setCadModalOpen(false);
            }}
            onExportGlb={handleExportCustomCadSpec}
            onClearPart={() => {
              useArmoryStore.getState().clearCustomCad();
              setCadModalOpen(false);
            }}
          />
        </Suspense>
      )}

      <JsonDrawer
        open={jsonOpen}
        jsonText={jsonManifestText}
        onClose={() => setJsonOpen(false)}
        onCopy={handleCopyJson}
      />
    </div>
  );
}

export default App;
