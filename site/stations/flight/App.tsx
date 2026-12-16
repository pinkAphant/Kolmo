import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Code2, Plane, Upload } from 'lucide-react';
import type {
  ExportForwardAxis,
  FlightEnvironmentMode,
  GarageMode,
  GlbValidationReport,
  PartOffsetMap,
  VehicleArchetypeId,
  VehicleLoadout,
  VehicleSemanticRole,
} from './engine/vehicleSpecs';
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT } from './engine/vehicleSpecs';
import { disposeObjectTree } from './engine/massInertia';
import { buildProceduralVehicle, type BuiltVehicleRig } from './engine/vehicleBuilder';
import { exportVehicleGlb } from './engine/glbExporter';
import {
  buildPaintSessionFromObject, buildProceduralImportStarter, ingestUniversalGarageFile,
  isolatePaintPart, mergePaintParts, pickDistinctPartColor, redoPaint, rotatePaintSession,
  setPaintDisplayMode, syncPaintColors, undoPaint,
  UNIVERSAL_CAD_ACCEPT, type PaintableMeshSession, type UniversalCadImportResult,
} from './engine/paintSegmenter';
import { autoSegmentUncutVehicle, compilePaintSessionToVehicleRig } from './engine/paintVehicleRig';
import { compileTracedShellToVehicleRig, RING_SEQUENCE } from './engine/shellTracer';
import { GarageScene, type PaintToolMode } from './components/GarageScene';
import { GarageHeader } from './components/GarageHeader';
import { GarageBuildDock } from './components/GarageBuildDock';
import { TraceDock } from './components/TraceDock';
import { TestPadDock } from './components/TestPadDock';
import { TestPadTouchControls } from './components/TestPadTouchControls';
import { ImportGateModal, type ImportGateModalConfig } from './components/ImportGateModal';
import { PaintDock } from './components/PaintDock';
import { useGarageShortcuts } from './hooks/useGarageShortcuts';
import { useTraceController } from './hooks/useTraceController';
import { useBuildHistory } from './hooks/useBuildHistory';

function shouldAutoShowTouchControls(): boolean {
  if (typeof window === 'undefined') return false;
  return navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 768;
}

function downloadBuffer(buffer: ArrayBuffer, fileName: string): void {
  const url = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const ARCHETYPE_LIST = Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[];

function hasPaintedPropulsionOrGear(session: PaintableMeshSession): boolean {
  return Array.from(session.parts.values()).some(
    (p) =>
      p.visible &&
      p.triCount > 0 &&
      (p.role === 'wheel' || p.role === 'propeller' || p.role === 'booster' || p.role === 'thruster')
  );
}

export default function App() {
  const [mode, setMode] = useState<GarageMode>('build');
  const [testSource, setTestSource] = useState<'procedural' | 'imported' | 'traced'>('procedural');
  const testTelemetryRef = useRef<HTMLSpanElement>(null);
  const [ditherStyle, setDitherStyle] = useState(true);
  const [envMode, setEnvMode] = useState<FlightEnvironmentMode>(ARCHETYPE_SPECS[DEFAULT_LOADOUT.archetype].defaultEnv);
  const [tailRotorOut, setTailRotorOut] = useState(false);
  const handleArchetypeEnvSync = useCallback((nextEnv: FlightEnvironmentMode) => {
    setEnvMode(nextEnv);
    setTailRotorOut(false);
  }, []);
  const build = useBuildHistory(DEFAULT_LOADOUT, handleArchetypeEnvSync);
  const groundLoadout = build.loadout;
  const groundOffsets = build.offsets;
  const selectedPartName = build.selectedPartName;
  const setSelectedPartName = build.setSelectedPartName;
  const updateLoadout = build.updateLoadout;
  const [doorsOpen, setDoorsOpen] = useState(false), [flipped, setFlipped] = useState(false), [xray, setXray] = useState(false);
  const [showPhysicsOverlays, setShowPhysicsOverlays] = useState(false), [showIkDots, setShowIkDots] = useState(false);
  const [steerSweep, setSteerSweep] = useState(false), [throttlePulse, setThrottlePulse] = useState(false);
  const [fireSlugNonce, setFireSlugNonce] = useState(0), [resetPadNonce, setResetPadNonce] = useState(0);
  const [dockCollapsed, setDockCollapsed] = useState(() => typeof window !== 'undefined' && window.innerHeight <= 450);
  const manualTouchRef = useRef(false);
  const [touchControlsOn, setTouchControlsOn] = useState(() => shouldAutoShowTouchControls());
  useEffect(() => {
    const sync = () => { if (!manualTouchRef.current) setTouchControlsOn(shouldAutoShowTouchControls()); };
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  const [forwardAxis, setForwardAxis] = useState<ExportForwardAxis>('+Z');
  const [exporting, setExporting] = useState(false);
  const [lastValidation, setLastValidation] = useState<GlbValidationReport | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null), [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [importGate, setImportGate] = useState<(ImportGateModalConfig & { targetMode: 'paint' | 'trace' }) | null>(null);
  const parsedImportRootRef = useRef<THREE.Group | null>(null), paintSessionRef = useRef<PaintableMeshSession | null>(null);
  const [paintVersion, setPaintVersion] = useState(0);
  const [paintTool, setPaintTool] = useState<PaintToolMode>('face');
  const [paintWireframe, setPaintWireframe] = useState(false);
  const [brushThrough, setBrushThrough] = useState(false);
  const [activePaintPartId, setActivePaintPartId] = useState(1), [brushRadiusM, setBrushRadiusM] = useState(0.28);

  const resetTestRange = useCallback(() => {
    setTailRotorOut(false);
    setResetPadNonce((n) => n + 1);
  }, []);

  useEffect(() => () => {
    paintSessionRef.current?.dispose();
    disposeObjectTree(parsedImportRootRef.current);
  }, []);

  useEffect(() => {
    if (!statusMessage) return;
    const ms = /error/i.test(statusMessage) ? 7000 : 4000;
    const t = setTimeout(() => setStatusMessage(null), ms);
    return () => clearTimeout(t);
  }, [statusMessage]);

  const rig = useMemo(() => buildProceduralVehicle(groundLoadout, groundOffsets), [groundLoadout, groundOffsets]);
  useEffect(() => () => rig.dispose(), [rig]);
  const trace = useTraceController(rig.root);

  const importedRig = useMemo<BuiltVehicleRig | null>(() => {
    void paintVersion;
    if (!paintSessionRef.current || mode !== 'test' || testSource !== 'imported') return null;
    return compilePaintSessionToVehicleRig(paintSessionRef.current);
  }, [paintVersion, mode, testSource]);
  useEffect(() => () => importedRig?.dispose(), [importedRig]);

  const tracedRig = useMemo<BuiltVehicleRig | null>(() => {
    if (trace.traceState.panels.length === 0 || mode !== 'test' || testSource !== 'traced') return null;
    return compileTracedShellToVehicleRig(trace.traceState, trace.guide?.boundsSizeM ?? null);
  }, [trace.traceState, trace.guide, mode, testSource]);
  useEffect(() => () => tracedRig?.dispose(), [tracedRig]);

  const activeTestRig =
    testSource === 'imported' && importedRig
      ? importedRig
      : testSource === 'traced' && tracedRig
        ? tracedRig
        : rig;

  const hasTailRotor = useMemo(
    () => activeTestRig.thrusters.some((t) => t.name === 'tail_rotor'),
    [activeTestRig]
  );

  const applyIngestedToGate = useCallback((res: UniversalCadImportResult, targetMode: 'paint' | 'trace') => {
    if (parsedImportRootRef.current && parsedImportRootRef.current !== res.root) {
      disposeObjectTree(parsedImportRootRef.current);
    }
    parsedImportRootRef.current = res.root;
    const nativeM = Math.max(0.08, Math.round(Math.max(res.sizeM[0], res.sizeM[2]) * 100) / 100);
    const defaultLen = res.format === 'procedural' ? nativeM : 6.4;
    const defaultBudget = res.rawTriCount && res.rawTriCount > 120_000 ? 10_000 : 0;
    setImportGate({
      fileName: res.fileName, rawBuffer: res.rawBuffer,
      rotDeg: res.sizeM[0] > res.sizeM[2] * 1.35 && res.format === 'glb' ? [0, 90, 0] : [0, 0, 0],
      targetLengthM: defaultLen, useOriginalUv: true, rawSizeM: res.sizeM, rawTriCount: res.rawTriCount,
      maxTargetTris: defaultBudget,
      targetMode,
    });
  }, []);

  const closeImportGate = useCallback(() => {
    disposeObjectTree(parsedImportRootRef.current);
    parsedImportRootRef.current = null;
    setImportGate(null);
  }, []);

  const loadProceduralIntoPainter = useCallback(() => {
    paintSessionRef.current?.dispose();
    const s = buildPaintSessionFromObject(rig.root, { rotDeg: [0, 0, 0], targetLengthM: 0, maxTargetTris: 0, sourceName: rig.root.name });
    paintSessionRef.current = s; setActivePaintPartId(s.parts.keys().next().value ?? 1);
    setPaintVersion((v) => v + 1); setMode('paint'); setStatusMessage(`Loaded ${rig.root.name} (${s.triCount.toLocaleString()} tris)`);
  }, [rig]);

  const handleUploadFile = useCallback(async (file: File, targetMode: 'paint' | 'trace') => {
    try { applyIngestedToGate(await ingestUniversalGarageFile(file), targetMode); }
    catch (err) { setStatusMessage(`Import error: ${String(err)}`); }
  }, [applyIngestedToGate]);

  const openStarterGate = useCallback((targetMode: 'paint' | 'trace') => {
    try { applyIngestedToGate(buildProceduralImportStarter(`flight:${groundLoadout.archetype}`), targetMode); }
    catch (err) { setStatusMessage(`Starter error: ${String(err)}`); }
  }, [applyIngestedToGate, groundLoadout.archetype]);

  const handleConfirmImportGate = useCallback(async (opts: { rotDeg: [number, number, number]; targetLengthM: number; useOriginalUv: boolean; maxTargetTris: number }) => {
    if (!importGate) return;
    let root: THREE.Object3D | null = null;
    let texturesTransferredToPaint = false;
    try {
      root = parsedImportRootRef.current ?? (await ingestUniversalGarageFile({ name: importGate.fileName, data: importGate.rawBuffer })).root;
      parsedImportRootRef.current = null;
      if (importGate.targetMode === 'trace') {
        const bvh = trace.loadGuideFromObject(root, opts);
        setImportGate(null); setMode('trace');
        setStatusMessage(`Ghost (${bvh.triCount.toLocaleString()} tris)`);
        return;
      }
      paintSessionRef.current?.dispose();
      const s = buildPaintSessionFromObject(root, { ...opts, sourceName: importGate.fileName.replace(/\.(glb|gltf|usd|usda|usdc|usdz|py|procedural)$/i, '') });
      paintSessionRef.current = s;
      texturesTransferredToPaint = true;
      setActivePaintPartId(s.parts.keys().next().value ?? 1);
      setPaintWireframe(s.triCount <= 16_000);
      setPaintVersion((v) => v + 1);
      setImportGate(null);
      setMode('paint');
      const wheelIslands = Array.from(s.parts.values()).filter((p) => p.role === 'wheel').length;
      const propIslands = Array.from(s.parts.values()).filter((p) => p.role === 'propeller' || p.role === 'booster' || p.role === 'thruster').length;
      setStatusMessage(
        `Loaded ${importGate.fileName} (${s.triCount.toLocaleString()} tris${propIslands > 0 ? ` · ${propIslands} thruster islands` : ''}${wheelIslands > 0 ? ` · ${wheelIslands} gear wheels` : ''})`
      );
    } catch (err) { setStatusMessage(`Bake error: ${String(err)}`); }
    finally {
      disposeObjectTree(root, { disposeTextures: !texturesTransferredToPaint });
    }
  }, [importGate, trace]);

  const handleExportGlb = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    try {
      let res;
      let fname;
      if (mode === 'trace' || (mode === 'test' && testSource === 'traced' && trace.traceState.panels.length > 0)) {
        const compiled = compileTracedShellToVehicleRig(trace.traceState, trace.guide?.boundsSizeM ?? null);
        try {
          res = await exportVehicleGlb(compiled, forwardAxis);
        } finally {
          compiled.dispose();
        }
        fname = 'khr_hangar_traced.glb';
      } else if ((mode === 'paint' || (mode === 'test' && testSource === 'imported')) && paintSessionRef.current) {
        const s = paintSessionRef.current;
        if (!hasPaintedPropulsionOrGear(s)) {
          autoSegmentUncutVehicle(s);
          setPaintVersion((v) => v + 1);
        }
        const compiled = compilePaintSessionToVehicleRig(s);
        try {
          res = await exportVehicleGlb(compiled, forwardAxis);
        } finally {
          compiled.dispose();
        }
        fname = `${s.sourceName.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}_khr.glb`;
      } else {
        res = await exportVehicleGlb(rig, forwardAxis);
        fname = `${rig.root.name.toLowerCase()}.glb`;
      }
      setLastValidation(res.validation);
      if (!res.validation.valid) {
        setStatusMessage(`Export rejected: ${res.validation.errors.join(' · ')}`);
        return;
      }
      downloadBuffer(res.buffer, fname);
      setStatusMessage(`Exported ${fname} (${Math.round(res.buffer.byteLength / 1024)} KB)`);
    } catch (err) { setStatusMessage(`Export error: ${String(err)}`); }
    finally { setExporting(false); }
  }, [exporting, mode, testSource, rig, forwardAxis, trace.traceState, trace.guide]);

  const handleGlobalUndo = useCallback(() => {
    if (mode === 'paint') {
      if (paintSessionRef.current && undoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1);
    } else if (mode === 'trace') {
      trace.undo();
    } else if (mode === 'build') {
      build.undo();
    }
  }, [mode, trace, build]);

  const handleGlobalRedo = useCallback(() => {
    if (mode === 'paint') {
      if (paintSessionRef.current && redoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1);
    } else if (mode === 'trace') {
      trace.redo();
    } else if (mode === 'build') {
      build.redo();
    }
  }, [mode, trace, build]);

  useGarageShortcuts({
    mode,
    onUndo: handleGlobalUndo,
    onRedo: handleGlobalRedo,
    onToggleDoors: () => setDoorsOpen((v) => !v), onToggleFlip: () => setFlipped((v) => !v), onToggleXray: () => setXray((v) => !v),
    onToggleSteer: () => setSteerSweep((v) => !v), onToggleThrottle: () => setThrottlePulse((v) => !v), onToggleIkDots: () => setShowIkDots((v) => !v),
    onToggleDock: () => setDockCollapsed((v) => !v), onFireSlug: () => setFireSlugNonce((n) => n + 1), onResetPad: resetTestRange,
    onToggleTailRotor: () => { if (hasTailRotor) setTailRotorOut((v) => !v); },
    onToggleEnvMode: () => setEnvMode((m) => (m === '1g-atmo' ? '0g-vacuum' : '1g-atmo')),
    onSelectArchetypeIndex: (idx) => { const arch = ARCHETYPE_LIST[idx]; if (arch) updateLoadout({ archetype: arch }); },
    onTraceSeal: trace.sealCurrentPanel, onTraceCycleEdge: trace.cycleEdge, onTracePopDot: trace.popDraftDot,
    onTogglePaintWire: () => setPaintWireframe((v) => !v),
    onEscape: () => { setSelectedPartName(null); closeImportGate(); },
  });

  const paintParts = useMemo(() => { void paintVersion; return paintSessionRef.current ? Array.from(paintSessionRef.current.parts.values()) : []; }, [paintVersion]);
  const curTraceSpec = RING_SEQUENCE[trace.stepIdx % RING_SEQUENCE.length], minTraceDots = curTraceSpec.bridgeCenter ? 2 : 3;
  const sharedBuildProps = {
    rig, doorsOpen, flipped, xray, showPhysicsOverlays, showIkDots, steerSweep, throttlePulse, dockCollapsed, selectedPartName,
    onToggleDoors: () => setDoorsOpen((v) => !v), onToggleFlip: () => setFlipped((v) => !v), onToggleXray: () => setXray((v) => !v),
    onTogglePhysics: () => setShowPhysicsOverlays((v) => !v), onToggleIkDots: () => setShowIkDots((v) => !v),
    onToggleSteer: () => setSteerSweep((v) => !v), onToggleThrottle: () => setThrottlePulse((v) => !v),
    onToggleDock: () => setDockCollapsed((v) => !v), onSendToPaint: loadProceduralIntoPainter,
  };

  return (
    <div
      className="w-full h-dvh flex flex-col bg-[#09090b] text-zinc-100 relative overflow-hidden"
      onDragEnter={(e) => { e.preventDefault(); dragDepthRef.current += 1; setDragOver(true); }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (dragDepthRef.current === 0) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); dragDepthRef.current = 0; setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) handleUploadFile(f, mode === 'trace' ? 'trace' : 'paint'); }}
    >
      <GarageHeader mode={mode} ditherStyle={ditherStyle} forwardAxis={forwardAxis} exporting={exporting} lastValidation={lastValidation} onSetMode={(m) => { setMode(m); if (m === 'trace' && !trace.guide) trace.useProceduralAsGuide(); }} onToggleDitherStyle={() => setDitherStyle((v) => !v)} onSetForwardAxis={setForwardAxis} onExportGlb={handleExportGlb} />

      <div className="relative flex-1 min-h-0 flex">
        {statusMessage && (
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className={`absolute top-2.5 left-1/2 -translate-x-1/2 z-30 max-w-[90vw] truncate px-3 py-1 rounded-md border text-[11px] font-mono tabular-nums shadow-xl cursor-pointer ${
              /error|reject/i.test(statusMessage)
                ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                : 'bg-zinc-950/95 border-zinc-700 text-zinc-200'
            }`}
            title="Click to dismiss"
          >
            {statusMessage}
          </button>
        )}
        <GarageScene
          ditherStyle={ditherStyle} testTelemetryRef={testTelemetryRef} mode={mode} envMode={envMode} tailRotorOut={tailRotorOut} rig={rig} testRig={activeTestRig}
          paintSession={paintSessionRef.current} paintWireframe={paintWireframe} doorsOpen={doorsOpen} flipped={flipped} xray={xray}
          showPhysicsOverlays={showPhysicsOverlays} showIkDots={showIkDots} steerSweep={steerSweep} throttlePulse={throttlePulse}
          fireSlugNonce={fireSlugNonce} resetPadNonce={resetPadNonce} selectedPartName={selectedPartName} onSelectPart={setSelectedPartName}
          onToggleDoors={() => setDoorsOpen((v) => !v)} onPartOffsetCommit={build.commitPartOffset}
          paintTool={paintTool} brushThrough={brushThrough} activePaintPartId={activePaintPartId} brushRadiusM={brushRadiusM}
          onPickPaintPartId={setActivePaintPartId} onPaintMutated={() => setPaintVersion((v) => v + 1)}
          traceGuide={trace.guide} traceState={trace.traceState} onTraceDot={trace.addSurfaceDot}
        />

        {mode === 'test' && touchControlsOn && (
          <TestPadTouchControls
            envMode={envMode}
            hasTailRotor={hasTailRotor}
            tailRotorOut={tailRotorOut}
            doorsOpen={doorsOpen}
            onToggleTailRotorOut={() => setTailRotorOut((v) => !v)}
            onToggleDoors={() => setDoorsOpen((v) => !v)}
            onFireSlug={() => setFireSlugNonce((n) => n + 1)}
            onResetPad={resetTestRange}
          />
        )}

        {mode === 'trace' && (
          <div className="absolute top-[max(0.625rem,env(safe-area-inset-top))] left-[max(0.625rem,env(safe-area-inset-left))] max-w-[calc(100%-1.25rem)] z-10 pointer-events-none flex items-center gap-2 px-2.5 py-1 rounded-md bg-zinc-950/90 backdrop-blur-sm border border-zinc-800/90 text-[11px]">
            <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: curTraceSpec.colorHex }} />
            <span className="font-semibold text-zinc-100 whitespace-nowrap">{curTraceSpec.label}</span>
            <span className="text-zinc-400 whitespace-nowrap hidden sm:inline">
              · Place {minTraceDots}+ points to seal
            </span>
          </div>
        )}

        {mode === 'paint' && paintParts.length === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center p-3 overflow-y-auto pointer-events-none">
            <div className="pointer-events-auto max-w-xs w-full max-h-full overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950/95 p-4 text-center space-y-2.5 shadow-2xl">
              <div className="text-xs font-semibold text-zinc-100">Face Paint &amp; Part Rigging</div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                Import a <code className="text-zinc-200">.glb</code> or <code className="text-zinc-200">.gltf</code> to orient, assign parts, and fly.
              </p>
              <label className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold whitespace-nowrap cursor-pointer">
                <Upload className="w-4 h-4" /> Load .glb / .gltf
                <input
                  type="file"
                  accept={UNIVERSAL_CAD_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadFile(f, 'paint');
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={loadProceduralIntoPainter}
                className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <Plane className="w-3.5 h-3.5" /> Load Current Craft
              </button>
              <button
                type="button"
                onClick={() => openStarterGate('paint')}
                className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-xs whitespace-nowrap cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" /> Starters
              </button>
            </div>
          </div>
        )}

        {dragOver && (
          <div className="absolute inset-0 z-40 bg-amber-400/10 border-2 border-dashed border-amber-400 flex items-center justify-center pointer-events-none">
            <div className="px-4 py-2 rounded-lg bg-zinc-950/90 text-amber-300 text-xs font-semibold whitespace-nowrap">Drop .glb or .gltf to open Import Gate</div>
          </div>
        )}
      </div>

      {mode === 'build' && (
        <GarageBuildDock
          {...sharedBuildProps}
          loadout={groundLoadout}
          canUndo={build.canUndo}
          canRedo={build.canRedo}
          onUndo={build.undo}
          onRedo={build.redo}
          onUpdateLoadout={updateLoadout}
          onResetOffsets={build.resetOffsets}
        />
      )}

      {mode === 'trace' && (
        <TraceDock
          hasGuide={Boolean(trace.guide)} traceState={trace.traceState} stepIdx={trace.stepIdx} wallThicknessCm={trace.wallThicknessCm}
          ghostOpacity={trace.ghostOpacity} doorsOpen={doorsOpen} dockCollapsed={dockCollapsed}
          canUndo={trace.canUndo} canRedo={trace.canRedo} onUndo={trace.undo} onRedo={trace.redo}
          onSelectStep={trace.setStepIdx} onSealCurrentPanel={trace.sealCurrentPanel} onCycleSharedEdge={trace.cycleEdge}
          onUndoDraftDot={trace.popDraftDot} onClearDraft={trace.clearDraft} onResetAll={trace.resetAll}
          onSetWallThicknessCm={trace.setWallThicknessCm} onSetGhostOpacity={trace.updateGhostOpacity}
          onToggleDoors={() => setDoorsOpen((v) => !v)} onToggleDock={() => setDockCollapsed((v) => !v)}
          onUploadGuideGlb={(f) => handleUploadFile(f, 'trace')} onUseProceduralAsGuide={trace.useProceduralAsGuide}
          onOpenStarterGate={() => openStarterGate('trace')}
          onTestDrive={() => { setTestSource('traced'); setMode('test'); }}
        />
      )}

      {mode === 'paint' && (
        <PaintDock
          parts={paintParts} activePartId={activePaintPartId} paintTool={paintTool} paintWireframe={paintWireframe} brushThrough={brushThrough}
          displayMode={paintSessionRef.current?.displayMode ?? 'segments'} brushRadiusM={brushRadiusM}
          canUndo={(paintSessionRef.current?.undoStack.length ?? 0) > 0} canRedo={(paintSessionRef.current?.redoStack.length ?? 0) > 0}
          boundsSizeM={paintSessionRef.current?.boundsSizeM ?? null} totalTris={paintSessionRef.current?.triCount ?? 0} dockCollapsed={dockCollapsed}
          onSelectPartId={setActivePaintPartId}
          onToggleVisibility={(id, isolate) => {
            const s = paintSessionRef.current;
            if (!s) return;
            if (isolate) { isolatePaintPart(s, id); setPaintVersion((v) => v + 1); return; }
            const p = s.parts.get(id);
            if (p) { p.visible = !p.visible; syncPaintColors(s); setPaintVersion((v) => v + 1); }
          }}
          onToggleLock={(id) => { const s = paintSessionRef.current; const p = s?.parts.get(id); if (p) { p.locked = !p.locked; setPaintVersion((v) => v + 1); } }}
          onChangePartRole={(id, role: VehicleSemanticRole) => { const s = paintSessionRef.current; const p = s?.parts.get(id); if (s && p) { p.role = role; syncPaintColors(s); setPaintVersion((v) => v + 1); } }}
          onAddNewPart={() => {
            const s = paintSessionRef.current; if (!s) return;
            const id = s.nextPartId++;
            const colorHex = pickDistinctPartColor(Array.from(s.parts.values()).map((p) => p.colorHex), id);
            s.parts.set(id, { id, name: `part_${id}`, role: 'static_part', colorHex, visible: true, locked: false, triCount: 0 });
            setActivePaintPartId(id); setPaintVersion((v) => v + 1);
          }}
          onMergeParts={(ids) => { const s = paintSessionRef.current; if (!s || ids.length < 2) return; mergePaintParts(s, ids, ids[0]); setActivePaintPartId(ids[0]); setPaintVersion((v) => v + 1); }}
          onSetTool={setPaintTool}
          onToggleWireframe={() => setPaintWireframe((v) => !v)}
          onToggleBrushThrough={() => setBrushThrough((v) => !v)}
          onToggleDisplayMode={() => {
            const s = paintSessionRef.current; if (!s) return;
            setPaintDisplayMode(s, s.displayMode === 'original' ? 'segments' : 'original');
            setPaintVersion((v) => v + 1);
          }}
          onSetBrushRadius={setBrushRadiusM}
          onAutoCut={() => {
            const s = paintSessionRef.current; if (!s) return;
            const { wheelCount } = autoSegmentUncutVehicle(s);
            setPaintVersion((v) => v + 1);
            setStatusMessage(`Auto-cut ${wheelCount} gear wheels + airframe`);
          }}
          onRotateY={(deg) => {
            const s = paintSessionRef.current; if (!s) return;
            rotatePaintSession(s, 0, deg, 0);
            setPaintVersion((v) => v + 1);
          }}
          onTestDrive={() => {
            const s = paintSessionRef.current;
            if (!s) return;
            if (!hasPaintedPropulsionOrGear(s)) {
              autoSegmentUncutVehicle(s);
              setPaintVersion((v) => v + 1);
            }
            setTestSource('imported');
            setMode('test');
          }}
          onUndo={() => { if (paintSessionRef.current && undoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); }}
          onRedo={() => { if (paintSessionRef.current && redoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); }}
          onToggleDock={() => setDockCollapsed((v) => !v)} onUploadFile={(f) => handleUploadFile(f, 'paint')}
          onLoadProceduralIntoPainter={loadProceduralIntoPainter} onOpenStarterGate={() => openStarterGate('paint')}
        />
      )}

      {mode === 'test' && (
        <TestPadDock
          envMode={envMode} hasTailRotor={hasTailRotor} tailRotorOut={tailRotorOut}
          telemetryRef={testTelemetryRef} doorsOpen={doorsOpen} dockCollapsed={dockCollapsed} touchControlsOn={touchControlsOn}
          hasImportedCar={paintParts.length > 0} hasTracedCar={trace.traceState.panels.length > 0}
          testSource={testSource} onSetTestSource={setTestSource}
          onToggleEnvMode={() => setEnvMode((m) => (m === '1g-atmo' ? '0g-vacuum' : '1g-atmo'))}
          onToggleTailRotorOut={() => setTailRotorOut((v) => !v)}
          onToggleDoors={() => setDoorsOpen((v) => !v)} onFireSlug={() => setFireSlugNonce((n) => n + 1)}
          onResetPad={resetTestRange} onToggleDock={() => setDockCollapsed((v) => !v)}
          onToggleTouchControls={() => { manualTouchRef.current = true; setTouchControlsOn((v) => !v); }}
        />
      )}

      <ImportGateModal
        config={importGate}
        previewRoot={parsedImportRootRef.current}
        onSelectStarter={(pid) => { if (importGate) applyIngestedToGate(buildProceduralImportStarter(pid), importGate.targetMode); }}
        onCancel={closeImportGate}
        onConfirm={handleConfirmImportGate}
      />
    </div>
  );
}
