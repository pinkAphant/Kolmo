import React from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, Code2, Play, Redo2, Shuffle, Trash2, Undo2, Upload } from 'lucide-react';
import { RING_SEQUENCE, type TraceShellState } from '../engine/shellTracer';
import { UNIVERSAL_CAD_ACCEPT } from '../engine/paintSegmenter';

interface TraceDockProps {
  hasGuide: boolean;
  traceState: TraceShellState;
  stepIdx: number;
  wallThicknessCm: number;
  ghostOpacity: number;
  doorsOpen: boolean;
  dockCollapsed: boolean;
  onSelectStep: (idx: number) => void;
  onSealCurrentPanel: () => void;
  onCycleSharedEdge: () => void;
  onUndoDraftDot: () => void;
  onClearDraft: () => void;
  onResetAll: () => void;
  onSetWallThicknessCm: (cm: number) => void;
  onSetGhostOpacity: (op: number) => void;
  onToggleDoors: () => void;
  onToggleDock: () => void;
  onUploadGuideGlb: (file: File) => void;
  onUseProceduralAsGuide: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onOpenStarterGate?: () => void;
  onTestDrive?: () => void;
}

const SHORT_RING_LABELS = [
  '1. Canopy', '2. Radome', '3. Door L', '4. Wing L',
  '5. Flap L', '6. Spine', '7. Tail Fin', '8. Bay Ramp', '9. Nacelle',
];

export const TraceDock: React.FC<TraceDockProps> = ({
  hasGuide,
  traceState,
  stepIdx,
  wallThicknessCm,
  ghostOpacity,
  doorsOpen,
  dockCollapsed,
  canUndo = false,
  canRedo = false,
  onSelectStep,
  onSealCurrentPanel,
  onCycleSharedEdge,
  onUndoDraftDot,
  onClearDraft,
  onResetAll,
  onSetWallThicknessCm,
  onSetGhostOpacity,
  onToggleDoors,
  onToggleDock,
  onUploadGuideGlb,
  onUseProceduralAsGuide,
  onUndo,
  onRedo,
  onOpenStarterGate,
  onTestDrive,
}) => {
  const seq = RING_SEQUENCE;
  const shortLabels = SHORT_RING_LABELS;
  const curIdx = stepIdx % seq.length;
  const curStep = seq[curIdx];
  const minDots = curStep.bridgeCenter ? 2 : 3;
  const canSeal = traceState.draftVertexIds.length >= minDots;
  const activeEdge = traceState.openEdges[traceState.activeOpenEdgeIdx % Math.max(1, traceState.openEdges.length)];
  const sharedLocked = Boolean(
    activeEdge &&
      traceState.draftVertexIds.length >= 2 &&
      traceState.draftVertexIds[0] === activeEdge.v0 &&
      traceState.draftVertexIds[1] === activeEdge.v1
  );

  return (
    <div className="shrink-0 bg-[#0d0e12] border-t border-zinc-800/90 z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-zinc-800/60">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
          {seq.map((s, idx) => {
            const done = traceState.panels.some((p) => p.name === s.name);
            const active = idx === curIdx;
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => onSelectStep(idx)}
                title={s.label}
                className={`touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-amber-400 text-zinc-950 border-amber-300 font-semibold'
                    : done
                      ? 'bg-zinc-800 text-zinc-100 border-zinc-600'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                }`}
              >
                <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: s.colorHex }} />
                {shortLabels[idx] ?? s.name}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 pl-2 border-l border-zinc-800/80">
          <button
            type="button"
            onClick={onUseProceduralAsGuide}
            className={`touch-target inline-flex items-center justify-center px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
              hasGuide
                ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                : 'bg-zinc-100 hover:bg-white border-zinc-100 text-zinc-950 font-semibold'
            }`}
            title="Sync ghost guide to current Build craft"
          >
            {hasGuide ? 'Sync Ghost' : 'Ghost Craft'}
          </button>
          {onOpenStarterGate && (
            <button
              type="button"
              onClick={() => onOpenStarterGate()}
              className="touch-target inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
              title="Open starter craft as ghost guide"
            >
              <Code2 className="w-3.5 h-3.5" /> Starters
            </button>
          )}
          <label
            className="touch-target inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
            title="Load .glb or .gltf guide"
          >
            <Upload className="w-3.5 h-3.5" /> .glb
            <input
              type="file"
              accept={UNIVERSAL_CAD_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadGuideGlb(f);
                e.target.value = '';
              }}
            />
          </label>
          {onTestDrive && traceState.panels.length > 0 && (
            <button
              type="button"
              onClick={onTestDrive}
              className="touch-target inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              title="Compile traced shell and launch Test mode"
            >
              <Play className="w-3.5 h-3.5" /> Test
            </button>
          )}
          <button
            type="button"
            aria-label={dockCollapsed ? 'Expand trace dock' : 'Collapse trace dock'}
            onClick={onToggleDock}
            className="touch-target inline-flex items-center justify-center p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
            title="Collapse or expand dock [H]"
          >
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!dockCollapsed && (
        <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2.5 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1.5 shrink-0">
            {onUndo && onRedo && (
              <>
                <button
                  type="button"
                  aria-label="Undo trace"
                  onClick={onUndo}
                  disabled={!canUndo}
                  className="touch-target inline-flex items-center justify-center p-1.5 rounded hover:bg-zinc-800 disabled:opacity-30 text-zinc-200 shrink-0 cursor-pointer"
                  title="Undo [Ctrl+Z]"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Redo trace"
                  onClick={onRedo}
                  disabled={!canRedo}
                  className="touch-target inline-flex items-center justify-center p-1.5 rounded hover:bg-zinc-800 disabled:opacity-30 text-zinc-200 shrink-0 cursor-pointer"
                  title="Redo [Ctrl+Shift+Z]"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
                <div className="w-px h-4 bg-zinc-800 mx-0.5 shrink-0" />
              </>
            )}
            <span className="font-mono tabular-nums text-zinc-400 whitespace-nowrap">
              Dots <strong className="text-amber-300">{traceState.draftVertexIds.length}/{minDots}+</strong>
            </span>
            {sharedLocked && (
              <span
                className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-200 font-mono tabular-nums text-[10px] whitespace-nowrap shrink-0"
                title={`Locked onto shared boundary edge from ${activeEdge?.fromPanel}`}
              >
                Edge #{(traceState.activeOpenEdgeIdx % traceState.openEdges.length) + 1}
              </span>
            )}
            <button
              type="button"
              disabled={!canSeal}
              onClick={onSealCurrentPanel}
              title="Seal current panel [Enter]"
              className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 disabled:opacity-30 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" /> Seal <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={traceState.openEdges.length === 0}
              onClick={onCycleSharedEdge}
              className="touch-target inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 disabled:opacity-30 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
              title="Cycle open boundary edge [Tab]"
            >
              <Shuffle className="w-3.5 h-3.5" /> Edge ({traceState.openEdges.length})
            </button>
            <button
              type="button"
              disabled={traceState.draftVertexIds.length === 0}
              onClick={onUndoDraftDot}
              title="Remove last draft dot [Backspace]"
              className="touch-target inline-flex items-center justify-center px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 disabled:opacity-30 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Undo Dot
            </button>
            {sharedLocked && (
              <button
                type="button"
                onClick={onClearDraft}
                className="touch-target inline-flex items-center justify-center px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 whitespace-nowrap shrink-0 cursor-pointer"
                title="Detach from shared edge"
              >
                Unpin
              </button>
            )}
            <button
              type="button"
              onClick={onToggleDoors}
              title="Toggle hinged panels [D]"
              className={`touch-target inline-flex items-center justify-center px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                doorsOpen
                  ? 'bg-amber-400/15 border-amber-400/55 text-amber-200 font-medium'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              Doors
            </button>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <label className="touch-target-y flex items-center gap-1.5 shrink-0">
              <span className="text-zinc-400 whitespace-nowrap">Wall</span>
              <input
                type="range"
                min={1}
                max={20}
                step={1}
                value={wallThicknessCm}
                onChange={(e) => onSetWallThicknessCm(Number(e.target.value))}
                className="w-20 accent-amber-400"
              />
              <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{wallThicknessCm} cm</span>
            </label>
            <label className="touch-target-y flex items-center gap-1.5 shrink-0">
              <span className="text-zinc-400 whitespace-nowrap">Ghost</span>
              <input
                type="range"
                min={0}
                max={0.85}
                step={0.05}
                value={ghostOpacity}
                onChange={(e) => onSetGhostOpacity(Number(e.target.value))}
                className="w-16 accent-amber-400"
              />
              <span className="font-mono tabular-nums text-zinc-200 w-8 whitespace-nowrap">{Math.round(ghostOpacity * 100)}%</span>
            </label>
            {traceState.panels.length > 0 && (
              <button
                type="button"
                onClick={onResetAll}
                className="touch-target inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-zinc-900 hover:bg-rose-950 border border-zinc-800 text-rose-400 whitespace-nowrap shrink-0 cursor-pointer"
                title="Clear all traced panels"
              >
                <Trash2 className="w-3.5 h-3.5" /> ({traceState.panels.length})
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
