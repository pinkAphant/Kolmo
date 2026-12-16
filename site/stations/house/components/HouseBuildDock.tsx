import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Dices, FileCode2, FolderUp, Redo2, RotateCw, Trash2, Undo2 } from 'lucide-react';
import {
  SETTLEMENT_TIERS,
  SIDE_METRES,
  STOREY_METRES,
  instanceBatches,
  planSettlement,
  type PieceKind,
  type SettlementTier,
} from '@khr3/c12';
import {
  OPENING_PRESETS,
  type C12SkinThemeId,
  type ColliderShapeKind,
  type FloorplanCutawayMode,
  type InteriorStyleId,
  type JointDriveChoice,
  type JointKindChoice,
  type OpeningPanelMode,
  type RoofStyle,
} from '../types/houseSchema';
import { C12_SKIN_THEME_LIST } from '../engine/cad/rgb555Materials';
import { PIECE_LABELS } from '../engine/c12Geometries';
import { INTERIOR_STYLE_LIST } from '../engine/c12Interiors';
import { HOUSE_PRESET_RECIPES, createSplineRoad } from '../engine/houseRecipes';
import { useHouseStore, useShallow } from '../engine/houseStore';
import { FurnishCatalogPanel } from './FurnishCatalogPanel';
import { getPieceStoreyIndex } from './PlacedPropsLayer';

const GLTF_FILE_ACCEPT = '.glb,.gltf';

const CUTAWAY_MODES: ReadonlyArray<{ id: FloorplanCutawayMode; label: string }> = [
  { id: 'full', label: 'Full' },
  { id: 'cutaway', label: 'Cutaway' },
  { id: 'plan', label: 'Plan' },
];

const BUILD_PALETTE: readonly PieceKind[] = [
  'FoundationSquare',
  'FoundationTriangle',
  'Wall',
  'Doorway',
  'Floor',
  'FloorTriangle',
  'Roof',
  'RoofTriangle',
  'Stairs',
  'Street',
];

function WallCutoutPad() {
  const { openingDraft, updateOpeningDraft } = useHouseStore(
    useShallow((s) => ({
      openingDraft: s.openingDraft,
      updateOpeningDraft: s.updateOpeningDraft,
    })),
  );
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStartRef = useRef<{ xM: number; yM: number } | null>(null);

  const toWallCoords = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { xM: 1.5, yM: 1.0 };
    const u = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
    return { xM: u * SIDE_METRES, yM: v * STOREY_METRES };
  };

  const applyDragRect = (a: { xM: number; yM: number }, b: { xM: number; yM: number }) => {
    const y0 = Math.min(a.yM, b.yM);
    const y1 = Math.max(a.yM, b.yM);
    const halfSpan = Math.max(Math.abs(a.xM - 1.5), Math.abs(b.xM - 1.5), Math.abs(b.xM - a.xM) * 0.5);
    const sillM = y0 < 0.18 ? 0 : y0;
    const heightM = Math.max(0.35, y1 - sillM);
    const widthM = Math.max(0.35, Math.min(2.8, halfSpan * 2));
    updateOpeningDraft({ widthM, heightM, sillM });
  };

  const x0Pct = ((1.5 - openingDraft.widthM * 0.5) / SIDE_METRES) * 100;
  const wPct = (openingDraft.widthM / SIDE_METRES) * 100;
  const yTopPct = ((STOREY_METRES - (openingDraft.sillM + openingDraft.heightM)) / STOREY_METRES) * 100;
  const hPct = (openingDraft.heightM / STOREY_METRES) * 100;

  return (
    <div className="flex flex-col gap-2 pt-2 border-t border-white/[0.08]">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-zinc-300 font-medium">
          Cutout {openingDraft.widthM.toFixed(2)}m × {openingDraft.heightM.toFixed(2)}m
          {openingDraft.sillM > 0 ? ` · sill ${openingDraft.sillM.toFixed(2)}m` : ''}
        </span>
        <span className="text-zinc-500">Drag on 3×3m wall</span>
      </div>

      <div className="flex items-start gap-2.5">
        <svg
          ref={svgRef}
          role="img"
          aria-label={`Wall cutout sketch: ${openingDraft.widthM.toFixed(2)} meters wide by ${openingDraft.heightM.toFixed(2)} meters high`}
          viewBox="0 0 100 100"
          className="w-24 h-24 shrink-0 rounded border border-white/15 bg-zinc-900 cursor-crosshair touch-none select-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            dragStartRef.current = toWallCoords(e);
          }}
          onPointerMove={(e) => {
            if (!dragStartRef.current) return;
            applyDragRect(dragStartRef.current, toWallCoords(e));
          }}
          onPointerUp={(e) => {
            if (dragStartRef.current) {
              applyDragRect(dragStartRef.current, toWallCoords(e));
              dragStartRef.current = null;
            }
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
        >
          <line x1="33.3" y1="0" x2="33.3" y2="100" stroke="#27272a" strokeWidth="0.8" />
          <line x1="66.6" y1="0" x2="66.6" y2="100" stroke="#27272a" strokeWidth="0.8" />
          <line x1="0" y1="33.3" x2="100" y2="33.3" stroke="#27272a" strokeWidth="0.8" />
          <line x1="0" y1="66.6" x2="100" y2="66.6" stroke="#27272a" strokeWidth="0.8" />
          <rect
            x={x0Pct}
            y={yTopPct}
            width={wPct}
            height={hPct}
            fill="rgba(56, 189, 248, 0.22)"
            stroke="#38bdf8"
            strokeWidth="1.5"
          />
        </svg>

        <div className="flex-1 flex flex-col gap-1.5 min-w-0">
          <div className="flex flex-wrap gap-1">
            {OPENING_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => updateOpeningDraft(p.spec)}
                className="px-1.5 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-zinc-200 cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            {(['hinged', 'overhead', 'sash', 'casement', 'open'] as OpeningPanelMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={openingDraft.panelMode === mode}
                onClick={() => updateOpeningDraft({ panelMode: mode })}
                className={`px-1.5 py-0.5 rounded cursor-pointer ${
                  openingDraft.panelMode === mode
                    ? 'bg-zinc-100 text-zinc-950 font-medium'
                    : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function HouseBuildDock() {
  const [collapsed, setCollapsed] = useState(false);
  const skinInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const state = useHouseStore(
    useShallow((s) => ({
      workspace: s.workspace,
      buildMode: s.buildMode,
      cutawayMode: s.cutawayMode,
      activeStorey: s.activeStorey,
      pieces: s.pieces,
      piecesCount: s.pieces.length,
      propsCount: s.props.length,
      furnishBusy: s.furnishBusy,
      canUndo: s.undoStack.length > 0,
      canRedo: s.redoStack.length > 0,
      selectedKind: s.selectedKind,
      snapSpin: s.snapSpin,
      roofStyle: s.roofStyle,
      skinTheme: s.skinTheme,
      interiorStyle: s.interiorStyle,
      deleteMode: s.deleteMode,
      doorsOpen: s.doorsOpen,
      pieceSkinNames: s.pieceSkinNames,
      settlementTier: s.settlementTier,
      settlementSeed: s.settlementSeed,
      roadCurveM: s.roadCurveM,
      importedFileName: s.importedFileName,
      importedMeshNames: s.importedMeshNames,
      importedSizeM: s.importedSizeM,
      importedEmbeddedRecipeCount: s.importedEmbeddedRecipe?.length ?? 0,
      importNormalize: s.importNormalize,
      nodeTags: s.nodeTags,
      selectedNodeName: s.selectedNodeName,
      setBuildMode: s.setBuildMode,
      setCutawayMode: s.setCutawayMode,
      setActiveStorey: s.setActiveStorey,
      scrambleFurnish: s.scrambleFurnish,
      setSelectedKind: s.setSelectedKind,
      cycleSnapSpin: s.cycleSnapSpin,
      setRoofStyle: s.setRoofStyle,
      setSkinTheme: s.setSkinTheme,
      setInteriorStyle: s.setInteriorStyle,
      setDeleteMode: s.setDeleteMode,
      toggleDoorsOpen: s.toggleDoorsOpen,
      undo: s.undo,
      redo: s.redo,
      bindSkinFileToKind: s.bindSkinFileToKind,
      bindImportedToSelectedKind: s.bindImportedToSelectedKind,
      clearSkinForKind: s.clearSkinForKind,
      loadPresetRecipe: s.loadPresetRecipe,
      clearPieces: s.clearPieces,
      setSettlementTier: s.setSettlementTier,
      rerollSettlementSeed: s.rerollSettlementSeed,
      setRoadCurveM: s.setRoadCurveM,
      bakeSettlementIntoBuild: s.bakeSettlementIntoBuild,
      ingestImportFile: s.ingestImportFile,
      updateImportNormalize: s.updateImportNormalize,
      rotateImportAxis90: s.rotateImportAxis90,
      selectImportedNode: s.selectImportedNode,
      updateNodeTag: s.updateNodeTag,
      restoreEmbeddedRecipeToBuild: s.restoreEmbeddedRecipeToBuild,
      clearImportedScene: s.clearImportedScene,
      setRecipeModalOpen: s.setRecipeModalOpen,
      setManifestOpen: s.setManifestOpen,
    })),
  );

  const maxStoreyIndex = useMemo(() => {
    let maxIdx = 0;
    for (const p of state.pieces) {
      if (p.kind === 'Roof' || p.kind === 'RoofTriangle') continue;
      const idx = getPieceStoreyIndex(p);
      if (idx > maxIdx) maxIdx = idx;
    }
    return maxIdx;
  }, [state.pieces]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey
      ) {
        return;
      }
      if (e.code === 'KeyH') {
        setCollapsed((c) => !c);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const settlementStats = useMemo(() => {
    if (state.workspace !== 'settlement') return null;
    const plan = planSettlement(createSplineRoad(720, state.roadCurveM), state.settlementTier, state.settlementSeed);
    const batches = instanceBatches(plan.pieces);
    return {
      buildings: plan.buildings.length,
      streets: plan.streets.length,
      pieces: plan.pieces.length,
      batches: batches.length,
    };
  }, [state.workspace, state.roadCurveM, state.settlementTier, state.settlementSeed]);

  if (state.workspace === 'walk') return null;

  if (collapsed) {
    return (
      <aside
        aria-label="Workspace controls"
        className="fixed bottom-3 left-3 z-20 rounded-lg bg-zinc-950/95 border border-white/[0.12] px-2.5 py-1.5 text-xs text-zinc-200 flex items-center gap-2 ui-chrome shadow-xl"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Show controls (H)"
          className="inline-flex items-center gap-1.5 text-[11px] text-zinc-200 hover:text-white cursor-pointer tabular-nums"
        >
          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          <span>
            {state.buildMode === 'furnish'
              ? `Furnish · ${state.propsCount} items`
              : `${PIECE_LABELS[state.selectedKind]} · ${state.piecesCount} pcs`}
          </span>
        </button>
      </aside>
    );
  }

  const activeSkinName = state.pieceSkinNames[state.selectedKind];
  const activeTag = state.selectedNodeName ? state.nodeTags[state.selectedNodeName] : null;

  return (
    <aside
      aria-label="Workspace controls"
      className="fixed bottom-3 left-3 right-3 sm:right-auto sm:w-[496px] max-h-[60dvh] overflow-y-auto z-20 rounded-xl bg-zinc-950/95 border border-white/[0.12] p-3 text-xs text-zinc-200 flex flex-col gap-2.5 ui-chrome shadow-2xl"
    >
      {state.workspace === 'build' && (
        <>
          {/* Top Mode & Floorplan Cutaway / Storey Slicer Bar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 pb-2 border-b border-white/[0.08]">
            <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-zinc-900 border border-white/10">
              <button
                type="button"
                aria-pressed={state.buildMode === 'structure'}
                onClick={() => state.setBuildMode('structure')}
                className={`px-2.5 py-1 rounded-md text-[11px] cursor-pointer whitespace-nowrap shrink-0 transition-colors tabular-nums ${
                  state.buildMode === 'structure'
                    ? 'bg-zinc-100 text-zinc-950 font-semibold'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Structure · {state.piecesCount}
              </button>
              <button
                type="button"
                aria-pressed={state.buildMode === 'furnish'}
                onClick={() => state.setBuildMode('furnish')}
                className={`px-2.5 py-1 rounded-md text-[11px] cursor-pointer whitespace-nowrap shrink-0 transition-colors tabular-nums ${
                  state.buildMode === 'furnish'
                    ? 'bg-zinc-100 text-zinc-950 font-semibold'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Furnish{state.propsCount > 0 ? ` · ${state.propsCount}` : ''}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <div
                role="group"
                aria-label="Floorplan cutaway view"
                className="flex items-center gap-0.5 p-0.5 rounded-lg bg-zinc-900 border border-white/10"
              >
                {CUTAWAY_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={state.cutawayMode === m.id}
                    onClick={() => state.setCutawayMode(m.id)}
                    className={`px-2 py-0.5 rounded text-[10px] cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      state.cutawayMode === m.id
                        ? 'bg-zinc-200 text-zinc-950 font-semibold'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {maxStoreyIndex >= 1 && (
                <div
                  role="group"
                  aria-label="Active storey slice"
                  className="flex items-center gap-0.5 p-0.5 rounded-lg bg-zinc-900 border border-white/10"
                >
                  <button
                    type="button"
                    aria-pressed={state.activeStorey === 'all'}
                    onClick={() => state.setActiveStorey('all')}
                    className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer whitespace-nowrap shrink-0 ${
                      state.activeStorey === 'all'
                        ? 'bg-zinc-200 text-zinc-950 font-semibold'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    All
                  </button>
                  {Array.from({ length: maxStoreyIndex + 1 }, (_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={state.activeStorey === idx}
                      aria-label={`Show storey level ${idx + 1}`}
                      onClick={() => state.setActiveStorey(idx)}
                      className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                        state.activeStorey === idx
                          ? 'bg-zinc-200 text-zinc-950 font-semibold'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      L{idx + 1}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setCollapsed(true)}
                aria-label="Collapse dock (H)"
                className="p-1 rounded bg-white/[0.05] hover:bg-white/[0.12] text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
              >
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {state.buildMode === 'furnish' ? (
            <>
              <FurnishCatalogPanel />

              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-white/[0.08] text-[11px]">
                <select
                  aria-label="Starter recipe"
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value === '__clear__') state.clearPieces();
                    else if (e.target.value) state.loadPresetRecipe(e.target.value);
                    e.target.value = '';
                  }}
                  className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-200 cursor-pointer max-w-[168px]"
                >
                  <option value="" disabled>
                    Templates…
                  </option>
                  {HOUSE_PRESET_RECIPES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                  <option value="__clear__">Blank grid (0 pcs)</option>
                </select>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => state.setRecipeModalOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => state.setManifestOpen(true)}
                    className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    KHR
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1">
                {BUILD_PALETTE.map((kind) => {
                  const active = !state.deleteMode && state.selectedKind === kind;
                  const hasSkin = Boolean(state.pieceSkinNames[kind]);
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={active}
                      onClick={() => state.setSelectedKind(kind)}
                      className={`px-2 py-1 rounded-md text-[11px] cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-zinc-100 text-zinc-950 font-semibold'
                          : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
                      }`}
                    >
                      {PIECE_LABELS[kind]}
                      {hasSkin ? ' · glb' : ''}
                    </button>
                  );
                })}
              </div>

              {state.selectedKind === 'Doorway' && <WallCutoutPad />}

              {(state.selectedKind === 'Roof' || state.selectedKind === 'RoofTriangle') && (
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.08] text-[11px]">
                  <span className="text-zinc-400">Roof pitch</span>
                  <div className="flex items-center gap-1">
                    {(['flat', 'shed', 'gable'] as RoofStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        aria-pressed={state.roofStyle === style}
                        onClick={() => state.setRoofStyle(style)}
                        className={`px-2 py-0.5 rounded capitalize cursor-pointer whitespace-nowrap shrink-0 ${
                          state.roofStyle === style
                            ? 'bg-zinc-100 text-zinc-950 font-medium'
                            : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        {style}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-white/[0.08]">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => state.cycleSnapSpin(1)}
                    aria-label={`Rotate C12 snap yaw (${state.snapSpin * 30} degrees)`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0 tabular-nums"
                  >
                    <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{state.snapSpin * 30}°</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={state.doorsOpen}
                    onClick={state.toggleDoorsOpen}
                    className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {state.doorsOpen ? 'Close panels' : 'Open panels'}
                  </button>
                  <button
                    type="button"
                    disabled={!state.canUndo}
                    onClick={state.undo}
                    aria-label="Undo"
                    className="p-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-35 cursor-pointer shrink-0"
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={!state.canRedo}
                    onClick={state.redo}
                    aria-label="Redo"
                    className="p-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-35 cursor-pointer shrink-0"
                  >
                    <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={state.deleteMode}
                    onClick={() => state.setDeleteMode(!state.deleteMode)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded cursor-pointer whitespace-nowrap shrink-0 ${
                      state.deleteMode ? 'bg-rose-500/25 text-rose-200 border border-rose-400/40' : 'bg-white/[0.06] hover:bg-white/[0.12]'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Erase</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={state.furnishBusy}
                  onClick={() => void state.scrambleFurnish()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Dices className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Scramble Rooms</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-white/[0.08] text-[11px]">
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  <select
                    aria-label="Material theme"
                    value={state.skinTheme}
                    onChange={(e) => state.setSkinTheme(e.target.value as C12SkinThemeId)}
                    className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-200 cursor-pointer"
                  >
                    {C12_SKIN_THEME_LIST.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Interior layout"
                    value={state.interiorStyle}
                    onChange={(e) => state.setInteriorStyle(e.target.value as InteriorStyleId)}
                    className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-200 cursor-pointer"
                  >
                    {INTERIOR_STYLE_LIST.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.label}
                      </option>
                    ))}
                  </select>

                  <input
                    ref={skinInputRef}
                    type="file"
                    accept={GLTF_FILE_ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void state.bindSkinFileToKind(state.selectedKind, file);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => skinInputRef.current?.click()}
                    aria-label={`Bind custom .glb/.gltf skin to ${PIECE_LABELS[state.selectedKind]}`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FolderUp className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>.glb</span>
                  </button>
                  {activeSkinName && (
                    <button
                      type="button"
                      aria-label={`Remove custom skin ${activeSkinName}`}
                      onClick={() => state.clearSkinForKind(state.selectedKind)}
                      className="px-1.5 py-1 rounded bg-white/[0.05] text-zinc-400 hover:text-zinc-100 cursor-pointer truncate max-w-[96px]"
                    >
                      × {activeSkinName}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <select
                    aria-label="Starter recipe"
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value === '__clear__') state.clearPieces();
                      else if (e.target.value) state.loadPresetRecipe(e.target.value);
                      e.target.value = '';
                    }}
                    className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-200 cursor-pointer max-w-[138px]"
                  >
                    <option value="" disabled>
                      Templates…
                    </option>
                    {HOUSE_PRESET_RECIPES.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                    <option value="__clear__">Blank grid (0 pcs)</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => state.setRecipeModalOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => state.setManifestOpen(true)}
                    className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    KHR
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {state.workspace === 'import' && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <input
              ref={importInputRef}
              type="file"
              accept={GLTF_FILE_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void state.ingestImportFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-100 text-zinc-950 font-semibold cursor-pointer"
            >
              <FolderUp className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{state.importedFileName ?? 'Load .glb / .gltf'}</span>
            </button>

            <div className="flex flex-wrap items-center gap-1">
              {state.importedEmbeddedRecipeCount > 0 && (
                <button
                  type="button"
                  onClick={() => state.restoreEmbeddedRecipeToBuild()}
                  className="px-2 py-1 rounded bg-sky-500/20 text-sky-200 border border-sky-400/35 hover:bg-sky-500/30 text-[11px] cursor-pointer"
                >
                  Edit C12 ({state.importedEmbeddedRecipeCount} pcs)
                </button>
              )}
              {state.importedMeshNames.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={state.bindImportedToSelectedKind}
                    className="px-2 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] text-[11px] cursor-pointer"
                  >
                    Use as {PIECE_LABELS[state.selectedKind]} skin
                  </button>
                  <button
                    type="button"
                    onClick={() => state.setManifestOpen(true)}
                    className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[11px] cursor-pointer"
                  >
                    KHR
                  </button>
                  <button
                    type="button"
                    aria-label="Clear imported scene"
                    onClick={state.clearImportedScene}
                    className="p-1 rounded bg-white/[0.06] hover:bg-rose-500/25 hover:text-rose-200 text-zinc-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </div>

          {state.importedMeshNames.length === 0 ? (
            <p className="text-[11px] text-zinc-400 m-0">
              Drop any .glb or .gltf file to align on SO(3) axes, scale to 3m C12 modules, and author KHR_physics_rigid_bodies joints.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-white/[0.08] text-[11px]">
                <div className="flex items-center gap-1">
                  {(['X', 'Y', 'Z'] as const).map((ax, idx) => (
                    <button
                      key={ax}
                      type="button"
                      onClick={() => state.rotateImportAxis90(idx as 0 | 1 | 2)}
                      className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] font-mono cursor-pointer"
                    >
                      R{ax} {state.importNormalize.rot90[idx] * 90}°
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {[
                    { m: 0, label: 'SI 1:1' },
                    { m: 1, label: '3m' },
                    { m: 2, label: '6m' },
                    { m: 3, label: '9m' },
                  ].map((opt) => (
                    <button
                      key={opt.m}
                      type="button"
                      aria-pressed={state.importNormalize.targetModules === opt.m}
                      onClick={() => state.updateImportNormalize({ targetModules: opt.m })}
                      className={`px-1.5 py-0.5 rounded cursor-pointer ${
                        state.importNormalize.targetModules === opt.m
                          ? 'bg-zinc-100 text-zinc-950 font-medium'
                          : 'bg-white/[0.05] text-zinc-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-white/[0.08]">
                <select
                  aria-label="Mesh node"
                  value={state.selectedNodeName ?? ''}
                  onChange={(e) => state.selectImportedNode(e.target.value || null)}
                  className="flex-1 px-2 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-100 font-mono"
                >
                  {state.importedMeshNames.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <span className="font-mono text-zinc-400 whitespace-nowrap">
                  {state.importedSizeM[0]}×{state.importedSizeM[1]}×{state.importedSizeM[2]}m
                </span>
              </div>

              {state.selectedNodeName && activeTag && (
                <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-1 border-t border-white/[0.08]">
                  <label className="col-span-2 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-zinc-300">
                      <input
                        type="checkbox"
                        checked={activeTag.enabled}
                        onChange={(e) =>
                          state.updateNodeTag(state.selectedNodeName!, { enabled: e.target.checked })
                        }
                      />
                      <span>Physics enabled</span>
                    </span>
                    <input
                      type="text"
                      aria-label="Node role"
                      placeholder="role (door, rotor…)"
                      value={activeTag.role}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(e) =>
                        state.updateNodeTag(state.selectedNodeName!, { role: e.target.value })
                      }
                      className="w-36 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-[10px] text-zinc-200"
                    />
                  </label>

                  {activeTag.enabled && (
                    <>
                      <label className="flex items-center justify-between gap-1">
                        <span className="text-zinc-400">Body</span>
                        <select
                          value={activeTag.bodyMode}
                          onChange={(e) =>
                            state.updateNodeTag(state.selectedNodeName!, {
                              bodyMode: e.target.value as 'static' | 'dynamic',
                          ...(e.target.value === 'dynamic' && activeTag.colliderKind === 'trimesh'
                            ? { colliderKind: 'convexHull' as const }
                            : null),
                            })
                          }
                          className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10"
                        >
                          <option value="static">static</option>
                          <option value="dynamic">dynamic</option>
                        </select>
                      </label>

                      <label className="flex items-center justify-between gap-1">
                        <span className="text-zinc-400">Shape</span>
                        <select
                          value={activeTag.colliderKind}
                          onChange={(e) =>
                            state.updateNodeTag(state.selectedNodeName!, {
                              colliderKind: e.target.value as ColliderShapeKind,
                            })
                          }
                          className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10"
                        >
                          <option value="box">box</option>
                          <option value="convexHull">convexHull</option>
                          {activeTag.bodyMode === 'static' && <option value="trimesh">trimesh</option>}
                          <option value="cylinder">cylinder</option>
                          <option value="capsule">capsule</option>
                          <option value="sphere">sphere</option>
                        </select>
                      </label>
                    </>
                  )}

                  {activeTag.enabled && activeTag.bodyMode === 'dynamic' && (
                    <>
                      <label className="flex items-center justify-between gap-1">
                        <span className="text-zinc-400">Mass kg</span>
                        <input
                          type="number"
                          min={0.05}
                          step={0.5}
                          value={activeTag.mass}
                          onChange={(e) =>
                            state.updateNodeTag(state.selectedNodeName!, {
                              mass: Math.max(0.05, Number(e.target.value) || 0.05),
                            })
                          }
                          className="w-20 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-1">
                        <span className="text-zinc-400">Joint</span>
                        <select
                          value={activeTag.jointKind}
                          onChange={(e) =>
                            state.updateNodeTag(state.selectedNodeName!, {
                              jointKind: e.target.value as JointKindChoice,
                            })
                          }
                          className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10"
                        >
                          <option value="none">none</option>
                          <option value="revolute">revolute</option>
                          <option value="prismatic">prismatic</option>
                          <option value="fixed">fixed</option>
                        </select>
                      </label>

                      {activeTag.jointKind !== 'none' && (
                        <label className="col-span-2 flex items-center justify-between gap-1">
                          <span className="text-zinc-400">Parent</span>
                          <select
                            value={activeTag.connectedNodeName || 'Structure_Static'}
                            onChange={(e) =>
                              state.updateNodeTag(state.selectedNodeName!, {
                                connectedNodeName: e.target.value,
                              })
                            }
                            className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono max-w-[230px]"
                          >
                            <option value="Structure_Static">Structure_Static (root)</option>
                            {state.importedMeshNames
                              .filter(
                                (n) =>
                                  n !== state.selectedNodeName &&
                                  state.nodeTags[n]?.enabled &&
                                  state.nodeTags[n]?.bodyMode === 'dynamic',
                              )
                              .map((n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}

                      {(activeTag.jointKind === 'revolute' || activeTag.jointKind === 'prismatic') && (
                        <>
                          <div className="col-span-2 flex items-center justify-between gap-1">
                            <span className="text-zinc-400">Axis</span>
                            <div className="flex gap-1">
                              {(
                                [
                                  { label: '+X', v: [1, 0, 0] },
                                  { label: '-X', v: [-1, 0, 0] },
                                  { label: '+Y', v: [0, 1, 0] },
                                  { label: '-Y', v: [0, -1, 0] },
                                  { label: '+Z', v: [0, 0, 1] },
                                  { label: '-Z', v: [0, 0, -1] },
                                ] as const
                              ).map((a) => {
                                const isAxisActive =
                                  Math.abs(activeTag.axis[0] - a.v[0]) < 0.05 &&
                                  Math.abs(activeTag.axis[1] - a.v[1]) < 0.05 &&
                                  Math.abs(activeTag.axis[2] - a.v[2]) < 0.05;
                                return (
                                  <button
                                    key={a.label}
                                    type="button"
                                    aria-pressed={isAxisActive}
                                    onClick={() =>
                                      state.updateNodeTag(state.selectedNodeName!, {
                                        axis: [...a.v] as [number, number, number],
                                      })
                                    }
                                    className={`px-1.5 py-0.5 rounded font-mono cursor-pointer ${
                                      isAxisActive
                                        ? 'bg-zinc-100 text-zinc-950 font-semibold'
                                        : 'bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300'
                                    }`}
                                  >
                                    {a.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="col-span-2 flex items-center justify-between gap-1.5">
                            <label className="inline-flex items-center gap-1.5 text-zinc-400">
                              <input
                                type="checkbox"
                                checked={activeTag.hasLimits}
                                onChange={(e) =>
                                  state.updateNodeTag(state.selectedNodeName!, {
                                    hasLimits: e.target.checked,
                                  })
                                }
                              />
                              <span>Limits ({activeTag.jointKind === 'revolute' ? 'rad' : 'm'})</span>
                            </label>
                            {activeTag.hasLimits && (
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  aria-label="Joint min limit"
                                  step={0.1}
                                  value={activeTag.limits[0]}
                                  onChange={(e) =>
                                    state.updateNodeTag(state.selectedNodeName!, {
                                      limits: [Number(e.target.value) || 0, activeTag.limits[1]],
                                    })
                                  }
                                  className="w-16 px-1 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                                />
                                <span className="text-zinc-500">..</span>
                                <input
                                  type="number"
                                  aria-label="Joint max limit"
                                  step={0.1}
                                  value={activeTag.limits[1]}
                                  onChange={(e) =>
                                    state.updateNodeTag(state.selectedNodeName!, {
                                      limits: [activeTag.limits[0], Number(e.target.value) || 0],
                                    })
                                  }
                                  className="w-16 px-1 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                                />
                              </div>
                            )}
                          </div>

                          <label className="flex items-center justify-between gap-1">
                            <span className="text-zinc-400">Drive</span>
                            <select
                              value={activeTag.driveMode}
                              onChange={(e) =>
                                state.updateNodeTag(state.selectedNodeName!, {
                                  driveMode: e.target.value as JointDriveChoice,
                                })
                              }
                              className="px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10"
                            >
                              <option value="none">free</option>
                              <option value="position">position</option>
                              <option value="velocity">velocity</option>
                            </select>
                          </label>

                          {activeTag.driveMode === 'position' && (
                            <label className="flex items-center justify-between gap-1">
                              <span className="text-zinc-400">Target</span>
                              <input
                                type="number"
                                step={0.1}
                                value={activeTag.positionTarget}
                                onChange={(e) =>
                                  state.updateNodeTag(state.selectedNodeName!, {
                                    positionTarget: Number(e.target.value) || 0,
                                  })
                                }
                                className="w-20 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                              />
                            </label>
                          )}

                          {activeTag.driveMode === 'velocity' && (
                            <label className="flex items-center justify-between gap-1">
                              <span className="text-zinc-400">Vel</span>
                              <input
                                type="number"
                                step={0.2}
                                value={activeTag.velocityTarget}
                                onChange={(e) =>
                                  state.updateNodeTag(state.selectedNodeName!, {
                                    velocityTarget: Number(e.target.value) || 0,
                                  })
                                }
                                className="w-20 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                              />
                            </label>
                          )}

                          {activeTag.driveMode !== 'none' && (
                            <>
                              {activeTag.driveMode === 'position' && (
                                <label className="flex items-center justify-between gap-1">
                                  <span className="text-zinc-400">Stiff</span>
                                  <input
                                    type="number"
                                    min={0}
                                    step={10}
                                    value={activeTag.stiffness}
                                    onChange={(e) =>
                                      state.updateNodeTag(state.selectedNodeName!, {
                                        stiffness: Math.max(0, Number(e.target.value) || 0),
                                      })
                                    }
                                    className="w-20 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                                  />
                                </label>
                              )}
                              <label className="flex items-center justify-between gap-1">
                                <span className="text-zinc-400">Damp</span>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={activeTag.damping}
                                  onChange={(e) =>
                                    state.updateNodeTag(state.selectedNodeName!, {
                                      damping: Math.max(0, Number(e.target.value) || 0),
                                    })
                                  }
                                  className="w-20 px-1.5 py-0.5 rounded bg-zinc-900 border border-white/10 font-mono text-right"
                                />
                              </label>
                            </>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {state.workspace === 'settlement' && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <select
                aria-label="Settlement tier"
                value={state.settlementTier}
                onChange={(e) => state.setSettlementTier(e.target.value as SettlementTier)}
                className="px-2 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-100"
              >
                {SETTLEMENT_TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {tier}
                  </option>
                ))}
              </select>

              <select
                aria-label="Material theme"
                value={state.skinTheme}
                onChange={(e) => state.setSkinTheme(e.target.value as C12SkinThemeId)}
                className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-zinc-200 cursor-pointer"
              >
                {C12_SKIN_THEME_LIST.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={state.rerollSettlementSeed}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] font-mono cursor-pointer"
              >
                <Dices className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{state.settlementSeed}</span>
              </button>
              <button
                type="button"
                onClick={state.bakeSettlementIntoBuild}
                className="px-2.5 py-1 rounded bg-zinc-100 text-zinc-950 font-semibold cursor-pointer"
              >
                Edit / Walk
              </button>
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                aria-label="Collapse dock (H)"
                className="p-1 rounded bg-white/[0.05] hover:bg-white/[0.12] text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 text-[11px]">
            <span className="text-zinc-400 whitespace-nowrap">Road curve {state.roadCurveM}m</span>
            <input
              type="range"
              min={0}
              max={60}
              step={2}
              value={state.roadCurveM}
              onChange={(e) => state.setRoadCurveM(Number(e.target.value))}
              className="flex-1"
            />
          </label>

          {settlementStats && (
            <div className="text-[11px] font-mono text-zinc-400 pt-1 border-t border-white/[0.08]">
              {settlementStats.buildings} buildings · {settlementStats.streets} streets · {settlementStats.pieces} pieces · {settlementStats.batches} draw batches
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
