import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Dices,
  Lock,
  LockOpen,
  MousePointer,
  Redo2,
  RotateCcw,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { FurnishThemeId } from '../types/houseSchema';
import { PIECE_LABELS } from '../engine/c12Geometries';
import {
  GLB_CATEGORY_LABELS,
  GLB_SLOT_LABELS,
  ensureGlbCatalogLoaded,
  getCachedGlbCatalog,
  getGlbCatalogItem,
  queryGlbCatalog,
  type GlbCatalogItem,
  type GlbCategoryId,
  type GlbPlacementSlot,
} from '../engine/glbCatalog';
import { useHouseStore, useShallow } from '../engine/houseStore';

const FURNISH_THEME_OPTIONS: ReadonlyArray<{ id: FurnishThemeId; label: string }> = [
  { id: 'auto', label: 'Auto Match' },
  { id: 'living', label: 'Living & Lounge' },
  { id: 'diner', label: 'Diner & Tavern' },
  { id: 'arcade', label: 'Arcade & Game' },
  { id: 'alchemy', label: 'Alchemy & Arcane' },
  { id: 'airlock', label: 'Airlock & Hab' },
  { id: 'kitchen', label: 'Kitchen' },
  { id: 'workshop', label: 'Garage & Workshop' },
  { id: 'bodega', label: 'Shop & Bank' },
  { id: 'music', label: 'Audio & Stage' },
  { id: 'chaos', label: 'Wild Mix' },
];

const PAGE_STEP = 80;

export function FurnishCatalogPanel() {
  const [catalog, setCatalog] = useState<readonly GlbCatalogItem[]>(() => getCachedGlbCatalog());
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | GlbCategoryId>('all');
  const [slot, setSlot] = useState<'all' | GlbPlacementSlot | 'khr'>('all');
  const [limit, setLimit] = useState(PAGE_STEP);
  const [aiBarOpen, setAiBarOpen] = useState(false);
  const [aiBrief, setAiBrief] = useState('');

  const state = useHouseStore(
    useShallow((s) => ({
      props: s.props,
      canUndo: s.undoStack.length > 0,
      canRedo: s.redoStack.length > 0,
      deleteMode: s.deleteMode,
      selectedCatalogFile: s.selectedCatalogFile,
      selectedPropId: s.selectedPropId,
      propSnapDeg: s.propSnapDeg,
      furnishTheme: s.furnishTheme,
      furnishBusy: s.furnishBusy,
      setSelectedCatalogFile: s.setSelectedCatalogFile,
      selectProp: s.selectProp,
      rotatePropDraftOrSelected: s.rotatePropDraftOrSelected,
      togglePinProp: s.togglePinProp,
      duplicateProp: s.duplicateProp,
      removePropById: s.removePropById,
      clearProps: s.clearProps,
      setFurnishTheme: s.setFurnishTheme,
      scrambleFurnish: s.scrambleFurnish,
      runAiDirectorFurnish: s.runAiDirectorFurnish,
      applyCatalogGlbAsSkin: s.applyCatalogGlbAsSkin,
      setDeleteMode: s.setDeleteMode,
      undo: s.undo,
      redo: s.redo,
    })),
  );

  useEffect(() => {
    let active = true;
    if (catalog.length > 0) return;
    ensureGlbCatalogLoaded()
      .then((loaded) => {
        if (active) {
          setCatalog(loaded);
          setCatalogError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setCatalogError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [catalog.length]);

  const { totalMatches, results } = useMemo(
    () =>
      queryGlbCatalog(catalog, {
        query,
        category,
        slot,
        limit,
      }),
    [catalog, query, category, slot, limit],
  );

  const selectedProp = useMemo(
    () => (state.selectedPropId ? state.props.find((p) => p.id === state.selectedPropId) ?? null : null),
    [state.props, state.selectedPropId],
  );

  const selectedPropMeta = selectedProp ? getGlbCatalogItem(selectedProp.file) : undefined;
  const activePlacementMeta = state.selectedCatalogFile
    ? getGlbCatalogItem(state.selectedCatalogFile)
    : undefined;

  const isSelectMoveTool = !state.selectedCatalogFile && !state.deleteMode;

  const handleAiSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = aiBrief.trim();
    if (!trimmed || state.furnishBusy) return;
    void state.runAiDirectorFurnish(trimmed);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Row 1: Auto-Furnish, Scramble & Direct Tool Strip */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <select
            aria-label="Furnish theme"
            value={state.furnishTheme}
            onChange={(e) => state.setFurnishTheme(e.target.value as FurnishThemeId)}
            className="px-2 py-1 rounded bg-zinc-900 border border-white/10 text-[11px] text-zinc-200 cursor-pointer"
          >
            {FURNISH_THEME_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={state.furnishBusy}
            onClick={() => void state.scrambleFurnish()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 font-semibold text-[11px] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <Dices className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{state.furnishBusy ? 'Solving…' : 'Scramble'}</span>
          </button>

          <button
            type="button"
            aria-expanded={aiBarOpen}
            onClick={() => setAiBarOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              aiBarOpen
                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/35'
                : 'bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>AI Brief</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={isSelectMoveTool}
            aria-label="Select and drag placed items"
            onClick={() => {
              if (state.selectedCatalogFile) state.setSelectedCatalogFile(null);
              if (state.deleteMode) state.setDeleteMode(false);
            }}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
              isSelectMoveTool
                ? 'bg-zinc-200 text-zinc-950 font-semibold'
                : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
            }`}
          >
            <MousePointer className="w-3 h-3" aria-hidden="true" />
            <span>Move</span>
          </button>

          <button
            type="button"
            onClick={() => state.rotatePropDraftOrSelected(-1)}
            aria-label={`Rotate item counter-clockwise ${state.propSnapDeg} degrees`}
            className="p-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => state.rotatePropDraftOrSelected(1)}
            aria-label={`Rotate item clockwise ${state.propSnapDeg} degrees`}
            className="p-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 cursor-pointer shrink-0"
          >
            <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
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
            aria-label="Erase items on click"
            onClick={() => state.setDeleteMode(!state.deleteMode)}
            className={`p-1.5 rounded cursor-pointer shrink-0 ${
              state.deleteMode
                ? 'bg-rose-500/25 text-rose-200 border border-rose-400/40'
                : 'bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          {state.props.length > 0 && (
            <button
              type="button"
              onClick={() => state.clearProps(true)}
              aria-label="Clear unpinned interior items"
              className="px-2 py-1 rounded bg-white/[0.05] hover:bg-rose-500/20 hover:text-rose-200 text-[11px] text-zinc-400 cursor-pointer whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Expandable AI Interior Director Brief */}
      {aiBarOpen && (
        <form
          onSubmit={handleAiSubmit}
          className="flex items-center gap-1.5 pt-1.5 border-t border-white/[0.08]"
        >
          <input
            type="text"
            aria-label="Interior design brief"
            value={aiBrief}
            onChange={(e) => setAiBrief(e.target.value)}
            placeholder="Describe rooms (e.g. retro arcade lounge downstairs, alchemy lab upstairs)…"
            className="flex-1 min-w-0 px-2.5 py-1 rounded bg-zinc-900 border border-white/12 text-[11px] text-zinc-100 placeholder:text-zinc-500"
          />
          <button
            type="submit"
            disabled={state.furnishBusy || aiBrief.trim().length === 0}
            className="px-2.5 py-1 rounded bg-sky-400 hover:bg-sky-300 text-zinc-950 font-semibold text-[11px] disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            {state.furnishBusy ? 'Directing…' : 'Direct'}
          </button>
        </form>
      )}

      {/* Active Placement Banner or Selected Prop Inspector */}
      {selectedProp ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-900/90 border border-white/12">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold text-zinc-100 truncate">
              {selectedPropMeta?.label ?? selectedProp.file}
            </div>
            <div className="text-[10px] text-zinc-400 tabular-nums truncate">
              {selectedPropMeta
                ? `${selectedPropMeta.widthM}×${selectedPropMeta.heightM}×${selectedPropMeta.depthM}m · ${selectedPropMeta.category}`
                : selectedProp.file}
              {selectedProp.hostId ? ' · On surface' : ''}
              {selectedProp.pinned ? ' · Pinned' : ''}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-pressed={Boolean(selectedProp.pinned)}
              onClick={() => state.togglePinProp(selectedProp.id)}
              aria-label={
                selectedProp.pinned
                  ? `Unpin ${selectedPropMeta?.label ?? selectedProp.file}`
                  : `Pin ${selectedPropMeta?.label ?? selectedProp.file} so Scramble keeps it`
              }
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
                selectedProp.pinned
                  ? 'bg-amber-400/20 text-amber-200 border border-amber-400/35'
                  : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
              }`}
            >
              {selectedProp.pinned ? (
                <Lock className="w-3 h-3" aria-hidden="true" />
              ) : (
                <LockOpen className="w-3 h-3" aria-hidden="true" />
              )}
              <span>{selectedProp.pinned ? 'Pinned' : 'Pin'}</span>
            </button>

            <button
              type="button"
              onClick={() => state.duplicateProp(selectedProp.id)}
              aria-label={`Duplicate ${selectedPropMeta?.label ?? selectedProp.file}`}
              className="p-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 cursor-pointer shrink-0"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => state.removePropById(selectedProp.id)}
              aria-label={`Delete ${selectedPropMeta?.label ?? selectedProp.file}`}
              className="p-1.5 rounded bg-white/[0.06] hover:bg-rose-500/25 hover:text-rose-200 text-zinc-300 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : activePlacementMeta ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-950/50 border border-sky-400/25 text-[11px]">
          <div className="min-w-0 truncate text-sky-100">
            <span className="font-semibold">Placing {activePlacementMeta.label}</span>
            <span className="text-sky-300/80">
              {' '}
              · Click floor, wall, or tabletop · Q/E rotate · Shift free snap
            </span>
          </div>
          <button
            type="button"
            onClick={() => state.setSelectedCatalogFile(null)}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-zinc-100 text-[10px] cursor-pointer whitespace-nowrap shrink-0"
          >
            Done
          </button>
        </div>
      ) : null}

      {/* Row 3: Search & Category / Role Filters */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-white/[0.08]">
        <div className="relative flex-1 min-w-[150px]">
          <Search
            className="w-3.5 h-3.5 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search 3,268 GLB models"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE_STEP);
            }}
            placeholder="Search 3,268 GLBs (sofa, pinball, alembic, lamp)…"
            className="w-full pl-7 pr-2 py-1 rounded bg-zinc-900 border border-white/10 text-[11px] text-zinc-100 placeholder:text-zinc-500"
          />
        </div>

        <select
          aria-label="Asset category"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value as 'all' | GlbCategoryId);
            setLimit(PAGE_STEP);
          }}
          className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-[11px] text-zinc-200 cursor-pointer max-w-[126px]"
        >
          {GLB_CATEGORY_LABELS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Placement role"
          value={slot}
          onChange={(e) => {
            setSlot(e.target.value as 'all' | GlbPlacementSlot | 'khr');
            setLimit(PAGE_STEP);
          }}
          className="px-1.5 py-1 rounded bg-zinc-900 border border-white/10 text-[11px] text-zinc-200 cursor-pointer max-w-[124px]"
        >
          {GLB_SLOT_LABELS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      {/* Asset Match Summary */}
      <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400 tabular-nums">
        <span>
          {catalogError
            ? `Catalog error: ${catalogError}`
            : catalog.length === 0
              ? 'Loading 3,268 GLB models…'
              : `Showing ${results.length.toLocaleString()} of ${totalMatches.toLocaleString()} models`}
        </span>
        <span className="truncate">
          {state.props.length > 0
            ? `${state.props.length} placed · Click item in 3D to drag`
            : 'Click model to place or press Scramble'}
        </span>
      </div>

      {/* Scrollable 2-Column GLB Grid */}
      <div
        role="region"
        aria-label="GLB model catalog"
        className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-48 overflow-y-auto pr-0.5"
      >
        {results.map((item) => {
          const active = state.selectedCatalogFile === item.file;
          return (
            <div
              key={item.file}
              className={`flex items-stretch rounded-md border transition-colors ${
                active
                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 border-white/[0.07]'
              }`}
            >
              <button
                type="button"
                aria-pressed={active}
                onClick={() => state.setSelectedCatalogFile(item.file)}
                className="flex-1 min-w-0 px-2 py-1.5 text-left cursor-pointer"
              >
                <div className="text-[11px] font-medium truncate">{item.label}</div>
                <div
                  className={`text-[10px] tabular-nums truncate ${
                    active ? 'text-zinc-700' : 'text-zinc-400'
                  }`}
                >
                  {item.widthM}×{item.heightM}×{item.depthM}m · {item.category}
                  {item.jointCount > 0
                    ? ` · ${item.jointCount} joint${item.jointCount === 1 ? '' : 's'}`
                    : item.isSurfaceHost
                      ? ' · surface'
                      : ''}
                </div>
              </button>

              {item.skinPieceKind && (
                <button
                  type="button"
                  onClick={() => void state.applyCatalogGlbAsSkin(item.file, item.skinPieceKind!)}
                  aria-label={`Bind ${item.label} as ${PIECE_LABELS[item.skinPieceKind]} 3m skin`}
                  className={`px-2 text-[10px] border-l cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-zinc-300 text-zinc-800 hover:bg-zinc-200'
                      : 'border-white/[0.08] text-sky-300 hover:bg-sky-500/15'
                  }`}
                >
                  Bind {PIECE_LABELS[item.skinPieceKind]}
                </button>
              )}
            </div>
          );
        })}

        {catalog.length > 0 && results.length === 0 && (
          <div className="col-span-full py-4 text-center text-[11px] text-zinc-400">
            No GLB models match "{query}". Clear filters to browse all {catalog.length.toLocaleString()} models.
          </div>
        )}
      </div>

      {results.length < totalMatches && (
        <button
          type="button"
          onClick={() => setLimit((prev) => prev + PAGE_STEP)}
          className="w-full py-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-zinc-300 cursor-pointer tabular-nums"
        >
          Show more ({(totalMatches - results.length).toLocaleString()} remaining)
        </button>
      )}
    </div>
  );
}
