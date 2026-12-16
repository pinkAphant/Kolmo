import React, { useState } from 'react';
import {
  Box, ChevronDown, ChevronUp, CircleDot, Code2, Combine, Eye, EyeOff,
  Layers, Lock, MousePointerClick, PaintBucket, Paintbrush, Pipette, Plane, Play,
  Plus, Redo2, RotateCw, Scissors, Triangle, Undo2, Unlock, Upload,
} from 'lucide-react';
import type { PaintPartEntry, VehicleSemanticRole } from '../engine/vehicleSpecs';
import type { PaintToolMode } from './GarageScene';
import { PAINT_ROLE_OPTIONS } from '../engine/vehicleSpecs';
import { UNIVERSAL_CAD_ACCEPT, type PaintDisplayMode } from '../engine/paintSegmenter';

interface PaintDockProps {
  parts: PaintPartEntry[];
  activePartId: number;
  paintTool: PaintToolMode;
  paintWireframe?: boolean;
  brushThrough: boolean;
  displayMode: PaintDisplayMode;
  brushRadiusM: number;
  canUndo: boolean;
  canRedo: boolean;
  boundsSizeM: [number, number, number] | null;
  totalTris: number;
  dockCollapsed: boolean;
  onSelectPartId: (id: number) => void;
  onToggleVisibility: (id: number, isolate?: boolean) => void;
  onToggleLock: (id: number) => void;
  onChangePartRole: (id: number, role: VehicleSemanticRole) => void;
  onAddNewPart: () => void;
  onMergeParts: (ids: number[]) => void;
  onSetTool: (tool: PaintToolMode) => void;
  onToggleWireframe?: () => void;
  onToggleBrushThrough: () => void;
  onToggleDisplayMode: () => void;
  onSetBrushRadius: (r: number) => void;
  onAutoCut: () => void;
  onRotateY: (deg: number) => void;
  onTestDrive: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleDock: () => void;
  onUploadFile: (file: File) => void;
  onLoadProceduralIntoPainter: () => void;
  onOpenStarterGate?: () => void;
}

export const PaintDock: React.FC<PaintDockProps> = ({
  parts,
  activePartId,
  paintTool,
  paintWireframe = false,
  brushThrough,
  displayMode,
  brushRadiusM,
  canUndo,
  canRedo,
  boundsSizeM,
  totalTris,
  dockCollapsed,
  onSelectPartId,
  onToggleVisibility,
  onToggleLock,
  onChangePartRole,
  onAddNewPart,
  onMergeParts,
  onSetTool,
  onToggleWireframe,
  onToggleBrushThrough,
  onToggleDisplayMode,
  onSetBrushRadius,
  onAutoCut,
  onRotateY,
  onTestDrive,
  onUndo,
  onRedo,
  onToggleDock,
  onUploadFile,
  onLoadProceduralIntoPainter,
  onOpenStarterGate,
}) => {
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const validCheckedIds = checkedIds.filter((id) => parts.some((p) => p.id === id));
  const activePart = parts.find((p) => p.id === activePartId) ?? parts[0] ?? null;

  const toggleChecked = (id: number) =>
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const tools: { id: PaintToolMode; label: string; title: string; icon: React.ReactNode }[] = [
    { id: 'face', label: 'Tri', title: 'Click or drag exact triangles (Alt+Click erases to Chassis)', icon: <MousePointerClick className="w-3.5 h-3.5" /> },
    { id: 'island', label: 'Island', title: 'Select entire connected 3D mesh island', icon: <Box className="w-3.5 h-3.5" /> },
    { id: 'brush', label: 'Brush', title: 'Sphere triangle brush (Alt+Drag erases)', icon: <Paintbrush className="w-3.5 h-3.5" /> },
    { id: 'fill', label: 'Fill', title: 'Flood-fill connected same-part faces', icon: <PaintBucket className="w-3.5 h-3.5" /> },
    { id: 'wheel', label: 'Wheel', title: 'Cylinder-cut a wheel from a fused mesh', icon: <CircleDot className="w-3.5 h-3.5" /> },
    { id: 'hole', label: 'Hole', title: 'Click 3+ mesh vertices to cap a hole', icon: <Triangle className="w-3.5 h-3.5" /> },
    { id: 'eyedropper', label: 'Pick', title: 'Pick part or right-click to isolate/lock', icon: <Pipette className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="shrink-0 bg-[#0d0e12] border-t border-zinc-800/90 z-20 text-[11px] relative pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      {drawerOpen && parts.length > 0 && (
        <div className="absolute right-2.5 bottom-full mb-2 w-80 max-w-[calc(100vw-1.25rem)] max-h-[min(16rem,48dvh)] rounded-xl border border-zinc-800 bg-[#121318] shadow-2xl flex flex-col overflow-hidden z-30">
          <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-zinc-200 tabular-nums">
              Parts ({parts.length}) · {totalTris.toLocaleString()} tris
            </span>
            <button type="button" onClick={() => setDrawerOpen(false)} className="touch-target inline-flex items-center justify-center text-zinc-400 hover:text-zinc-100 cursor-pointer">
              Done
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
            {parts.map((part) => (
              <div
                key={part.id}
                onClick={() => onSelectPartId(part.id)}
                className={`px-2.5 py-1.5 flex items-center gap-1.5 cursor-pointer ${
                  part.id === activePartId ? 'bg-amber-400/15' : 'hover:bg-zinc-900/80'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checkedIds.includes(part.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleChecked(part.id)}
                  className="accent-amber-400 shrink-0"
                />
                <span className="w-2.5 h-2.5 rounded-xs shrink-0 border border-white/20" style={{ backgroundColor: part.colorHex }} />
                <span className="truncate font-mono text-[11px] text-zinc-100 flex-1">{part.name}</span>
                <span className="font-mono tabular-nums text-[10px] text-zinc-500 shrink-0">{part.triCount}t</span>
                <button
                  type="button"
                  aria-label={`${part.locked ? 'Unlock' : 'Lock'} ${part.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleLock(part.id);
                  }}
                  className="touch-target inline-flex items-center justify-center p-0.5 text-zinc-400 hover:text-amber-300 cursor-pointer shrink-0"
                  title={part.locked ? 'Unlock part' : 'Lock part against painting'}
                >
                  {part.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5 text-zinc-600" />}
                </button>
                <button
                  type="button"
                  aria-label={`${part.visible ? 'Hide' : 'Show'} ${part.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleVisibility(part.id, e.altKey || e.metaKey);
                  }}
                  className="touch-target inline-flex items-center justify-center p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                  title="Click to hide/show · Alt/Cmd+Click to isolate"
                >
                  {part.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-600" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {parts.length === 0 ? (
        <div className="min-h-12 py-1 px-3 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onLoadProceduralIntoPainter}
              className="touch-target inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plane className="w-3.5 h-3.5" /> Load Current Craft
            </button>
            {onOpenStarterGate && (
              <button
                type="button"
                onClick={() => onOpenStarterGate()}
                className="touch-target inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" /> Starters
              </button>
            )}
          </div>
          <label className="touch-target inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 font-medium whitespace-nowrap shrink-0 cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Load .glb
            <input
              type="file"
              accept={UNIVERSAL_CAD_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      ) : (
        <>
          <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-zinc-800/60 overflow-x-auto no-scrollbar text-[11px]">
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="Undo paint"
                onClick={onUndo}
                disabled={!canUndo}
                className="touch-target inline-flex items-center justify-center p-1.5 rounded hover:bg-zinc-800 disabled:opacity-30 text-zinc-200 shrink-0 cursor-pointer"
                title="Undo [Ctrl+Z]"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Redo paint"
                onClick={onRedo}
                disabled={!canRedo}
                className="touch-target inline-flex items-center justify-center p-1.5 rounded hover:bg-zinc-800 disabled:opacity-30 text-zinc-200 shrink-0 cursor-pointer"
                title="Redo [Ctrl+Shift+Z]"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <div className="w-px h-4 bg-zinc-800 mx-0.5 shrink-0" />
              {tools.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSetTool(t.id)}
                  className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    paintTool === t.id ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                  title={t.title}
                >
                  {t.icon} {t.label}
                </button>
              ))}
              {(paintTool === 'brush' || paintTool === 'wheel') && (
                <label className="touch-target-y flex items-center gap-1.5 pl-1 shrink-0">
                  <input
                    type="range"
                    min={0.04}
                    max={0.65}
                    step={0.02}
                    value={brushRadiusM}
                    onChange={(e) => onSetBrushRadius(Number(e.target.value))}
                    className="w-16 accent-amber-400"
                  />
                  <span className="font-mono tabular-nums text-[10px] text-zinc-200 w-8 whitespace-nowrap">{Math.round(brushRadiusM * 100)}cm</span>
                </label>
              )}
              {paintTool === 'brush' && (
                <button
                  type="button"
                  onClick={onToggleBrushThrough}
                  className={`touch-target px-2 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                    brushThrough ? 'bg-amber-400/15 border-amber-400/55 text-amber-200' : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                  title="Paint across sharp creases"
                >
                  Through
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onAutoCut}
                className="touch-target inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 font-medium whitespace-nowrap shrink-0 cursor-pointer"
                title="Auto-segment landing gear and airframe"
              >
                <Scissors className="w-3.5 h-3.5" /> Auto-Cut
              </button>
              <button
                type="button"
                onClick={() => onRotateY(90)}
                className="touch-target inline-flex items-center gap-0.5 px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer"
                title="Rotate +90° Y"
              >
                <RotateCw className="w-3 h-3" /> 90°
              </button>
              <button
                type="button"
                onClick={() => onRotateY(180)}
                className="touch-target px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer"
                title="Flip 180° Y"
              >
                180°
              </button>
              <button
                type="button"
                onClick={onToggleDisplayMode}
                className={`touch-target px-2 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                  displayMode === 'original' ? 'bg-amber-400/15 border-amber-400/55 text-amber-200' : 'bg-zinc-900 border-zinc-800 text-zinc-300'
                }`}
                title="Toggle original textures vs segment colors"
              >
                {displayMode === 'original' ? 'Original' : 'Segments'}
              </button>
              {onToggleWireframe && (
                <button
                  type="button"
                  onClick={onToggleWireframe}
                  className={`touch-target px-2 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                    paintWireframe ? 'bg-amber-400/15 border-amber-400/55 text-amber-200 font-medium' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Toggle triangle wireframe overlay [W]"
                >
                  Wire
                </button>
              )}
              <button
                type="button"
                onClick={onAddNewPart}
                className="touch-target inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer"
                title="Add new part"
              >
                <Plus className="w-3.5 h-3.5" /> Part
              </button>
              {validCheckedIds.length >= 2 && (
                <button
                  type="button"
                  onClick={() => {
                    onMergeParts(validCheckedIds);
                    setCheckedIds([]);
                  }}
                  className="touch-target inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Combine className="w-3.5 h-3.5" /> Merge ({validCheckedIds.length})
                </button>
              )}
              <button
                type="button"
                onClick={onTestDrive}
                className="touch-target inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                title="Compile and fly this craft"
              >
                <Play className="w-3.5 h-3.5" /> Test
              </button>
              <button
                type="button"
                aria-label={dockCollapsed ? 'Expand paint dock' : 'Collapse paint dock'}
                onClick={onToggleDock}
                className="touch-target inline-flex items-center justify-center p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                title="Collapse or expand dock [H]"
              >
                {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {!dockCollapsed && (
            <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
              <div className="flex items-center gap-1.5 shrink-0 min-w-0">
                {activePart && (
                  <>
                    <span className="w-3 h-3 rounded-xs shrink-0 border border-white/25" style={{ backgroundColor: activePart.colorHex }} />
                    <select
                      aria-label="Active paint target part"
                      value={activePart.id}
                      onChange={(e) => onSelectPartId(Number(e.target.value))}
                      className="touch-target-y bg-zinc-900 border border-zinc-800 rounded px-2 py-1 font-mono tabular-nums text-zinc-100 max-w-[135px] shrink-0 cursor-pointer"
                      title="Active paint target part"
                    >
                      {parts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.triCount}t)
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Part role"
                      value={activePart.role}
                      onChange={(e) => onChangePartRole(activePart.id, e.target.value as VehicleSemanticRole)}
                      className="touch-target-y bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-zinc-200 max-w-[165px] shrink-0 cursor-pointer"
                      title="Assign part role"
                    >
                      {PAINT_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.role} value={opt.role}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={activePart.locked ? 'Unlock active part' : 'Lock active part'}
                      onClick={() => onToggleLock(activePart.id)}
                      className="touch-target inline-flex items-center justify-center p-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-amber-300 shrink-0 cursor-pointer"
                      title={activePart.locked ? 'Unlock active part' : 'Lock active part'}
                    >
                      {activePart.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5 text-zinc-500" />}
                    </button>
                    <button
                      type="button"
                      aria-label={activePart.visible ? 'Hide active part' : 'Show active part'}
                      onClick={(e) => onToggleVisibility(activePart.id, e.altKey || e.metaKey)}
                      className="touch-target inline-flex items-center justify-center p-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 shrink-0 cursor-pointer"
                      title="Click to hide/show · Alt/Cmd+Click to isolate"
                    >
                      {activePart.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-500" />}
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setDrawerOpen((v) => !v)}
                  className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                    drawerOpen ? 'bg-amber-400/15 border-amber-400/55 text-amber-200' : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" /> List ({parts.length})
                </button>
                <button
                  type="button"
                  onClick={onLoadProceduralIntoPainter}
                  className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plane className="w-3.5 h-3.5" /> Hangar Craft
                </button>
                <label
                  className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                  title={boundsSizeM ? `${boundsSizeM[0]}×${boundsSizeM[1]}×${boundsSizeM[2]}m` : 'Load .glb or .gltf'}
                >
                  <Upload className="w-3.5 h-3.5" /> .glb
                  <input
                    type="file"
                    accept={UNIVERSAL_CAD_ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onUploadFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
