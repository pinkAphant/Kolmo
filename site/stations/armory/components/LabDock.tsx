import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check, ChevronDown, ChevronUp, Code2, Crosshair, Focus,
  Pause, PenTool, Play, Radio, RotateCcw, SkipForward, SlidersHorizontal,
  Upload, Volume2, VolumeX,
} from 'lucide-react';
import { getDefaultZeroForOptic, getSightZeroPresets } from '../engine/ballistics';
import { exportTrimSheetPng, getTrimSheetBundle } from '../engine/materials';
import { bindScopeRangeElement, formatScopeOpticHeader } from './pipScopeOptic';
import {
  IMPORTED_ROLE_SPECS, resolveActivePresetLabel, WEAPON_ARCHETYPES, WEAPON_CATALOG,
  type WeaponCatalogPreset, type WeaponCategoryId,
} from '../engine/weaponSpecs';
import { useArmoryStore, useShallow } from '../store/useArmoryStore';
import type {
  AmmoVariantId, BvhExplodeMode, CameraPresetView, ExportForwardAxis, IkAnchorId,
  ImportedRoleId, LabCommandHandle, ModularLoadout, OpticAttachmentId, ScopeZoomLevel,
  ShotgunLoadId, SightZeroPresetM, ThermalPaletteId, UploadedSegmentationMode,
  UvInspectMode, WeaponArchetypeId,
} from '../types/physicsSchema';

export interface UseFireHoldOptions {
  onFireOnce: () => void;
  onFullAutoChange: (held: boolean) => void;
  active?: boolean;
}

export function useFireHold({ onFireOnce, onFullAutoChange, active = true }: UseFireHoldOptions) {
  const holdTimerRef = useRef<number | null>(null);
  const didAutoRef = useRef(false);
  const isAutoActiveRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const onFullAutoChangeRef = useRef(onFullAutoChange);

  useLayoutEffect(() => {
    onFullAutoChangeRef.current = onFullAutoChange;
  }, [onFullAutoChange]);

  const clearHold = useCallback((suppressClick = false) => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (didAutoRef.current) {
      if (suppressClick) suppressNextClickRef.current = true;
      didAutoRef.current = false;
    }
    if (isAutoActiveRef.current) {
      isAutoActiveRef.current = false;
      onFullAutoChangeRef.current(false);
    }
  }, []);

  useEffect(() => {
    if (!active) clearHold(false);
  }, [active, clearHold]);

  useEffect(() => () => clearHold(false), [clearHold]);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointerId
    }
    didAutoRef.current = false;
    suppressNextClickRef.current = false;
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
    }
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      didAutoRef.current = true;
      isAutoActiveRef.current = true;
      onFullAutoChangeRef.current(true);
    }, 170);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer events
    }
    clearHold(true);
  };

  const onPointerCancel = () => clearHold(false);
  const onLostPointerCapture = () => clearHold(false);

  const onClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    onFireOnce();
  };

  return { onPointerDown, onPointerUp, onPointerCancel, onLostPointerCapture, onClick };
}

export interface TelemetryDomRefs {
  ammoRef: React.RefObject<HTMLSpanElement | null>;
  jointsRef: React.RefObject<HTMLSpanElement | null>;
  casingsRef: React.RefObject<HTMLSpanElement | null>;
  hoverRef: React.RefObject<HTMLSpanElement | null>;
}

export interface LabDockProps {
  sceneRef: React.RefObject<LabCommandHandle | null>;
  telemetryRefs: TelemetryDomRefs;
  onOpenCadSketch: () => void;
  onOpenJson: () => void;
  onDownloadJson: () => void;
}

export const DOCK_BTN_CLS =
  'touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[var(--surface-1)] hover:bg-zinc-800 text-zinc-200 border border-white/[0.08] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0';

export const DOCK_TOGGLE_ACTIVE_CLS =
  'touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-500 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0';

export const ZOOM_SEG_ITEMS: { id: `${ScopeZoomLevel}`; label: string }[] = [
  { id: '2', label: '2×' },
  { id: '4', label: '4×' },
  { id: '8', label: '8×' },
  { id: '16', label: '16×' },
  { id: '20', label: '20×' },
];

export const SHOTGUN_LOAD_ITEMS: { id: ShotgunLoadId; label: string; title: string }[] = [
  { id: 'slug', label: 'Slug', title: '12-Gauge Rifled Slug for sighting-in' },
  { id: 'buckshot', label: 'Buck', title: '12-Gauge 8-pellet Buckshot' },
];

export const THERMAL_SEG_ITEMS: { id: ThermalPaletteId; label: string }[] = [
  { id: 'ironbow', label: 'Iron' },
  { id: 'white-hot', label: 'W-Hot' },
  { id: 'nv-green', label: 'NV' },
];

export const UV_ITEMS: { id: UvInspectMode; label: string }[] = [
  { id: 'pbr', label: 'PBR' },
  { id: 'uv-mask', label: 'UV ID' },
  { id: 'uv-checker', label: 'Checker' },
  { id: 'wireframe', label: 'Wire' },
];

export const EXPLODE_ITEMS: { id: BvhExplodeMode; label: string }[] = [
  { id: 'assembly', label: 'Parts' },
  { id: 'bvh-cluster', label: 'BVH' },
  { id: 'every-tri', label: 'Tris' },
];

export function getRackActionLabel(archetypeId: WeaponArchetypeId): string {
  if (archetypeId === 'shotgun') return 'Pump';
  if (archetypeId === 'bolt-rifle') return 'Bolt';
  if (archetypeId === 'revolver' || archetypeId === 'rotary-gl') return 'Index';
  if (archetypeId === 'rpg') return 'Breech';
  return 'Rack';
}

export const UvAtlasThumb: React.FC<{ channel: 'mask' | 'albedo' | 'normal' | 'roughness' }> = ({
  channel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const dst = canvasRef.current;
    const bundle = getTrimSheetBundle();
    if (!dst || !bundle) return;
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    const src =
      channel === 'mask'
        ? bundle.maskCanvas
        : channel === 'albedo'
          ? bundle.albedoCanvas
          : channel === 'roughness'
            ? bundle.roughnessCanvas
            : bundle.normalCanvas;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(src, 0, 0, dst.width, dst.height);
  }, [channel]);

  return (
    <canvas
      ref={canvasRef}
      width={64}
      height={64}
      className="w-9 h-9 shrink-0 rounded border border-white/[0.12] bg-[var(--surface-0)] block"
    />
  );
};

export const CompactSlider: React.FC<{
  label: string;
  display: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onReset?: () => void;
  onChange: (val: number) => void;
}> = ({ label, display, min, max, step, value, onReset, onChange }) => (
  <label className="flex flex-col gap-1 min-w-[100px] flex-1 shrink-0">
    <div className="flex justify-between gap-2 text-[11px]">
      <span className="text-zinc-400 whitespace-nowrap">{label}</span>
      <span className="font-mono text-zinc-200 tabular-nums whitespace-nowrap">{display}</span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onDoubleClick={onReset}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="pf-slider w-full"
    />
  </label>
);

export function SegmentedGroup<T extends string>({
  items,
  value,
  onSelect,
}: {
  items: { id: T; label: string; title?: string }[];
  value: T;
  onSelect: (id: T) => void;
}) {
  return (
    <div className="inline-flex items-center p-0.5 bg-zinc-900 border border-zinc-800 rounded-md shrink-0">
      {items.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            title={item.title}
            onClick={() => onSelect(item.id)}
            className={`touch-target inline-flex items-center justify-center px-2 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              active ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

const CATEGORY_ORDER: { id: WeaponCategoryId; label: string }[] = [
  { id: 'handguns', label: 'Sidearms' },
  { id: 'smgs', label: 'Compact / SMG' },
  { id: 'rifles', label: 'Rifles & Shotguns' },
  { id: 'launchers', label: 'Launchers' },
];

export interface ArmorySelectorProps {
  archetypeId: WeaponArchetypeId;
  loadout: ModularLoadout;
  onSelectPreset: (preset: WeaponCatalogPreset) => void;
}

function isPresetActive(
  preset: WeaponCatalogPreset,
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout
): boolean {
  if (preset.archetypeId !== archetypeId) return false;
  const p = preset.loadoutPatch;
  if (p.pistolChassis && loadout.pistolChassis !== p.pistolChassis) return false;
  if (p.revolverChassis && loadout.revolverChassis !== p.revolverChassis) return false;
  if (p.smgChassis && loadout.smgChassis !== p.smgChassis) return false;
  if (p.rifleChassis && loadout.rifleChassis !== p.rifleChassis) return false;
  return true;
}

/**
 * Compact categorized Armory Platform & Variant selector decoupled from attachment/action controls.
 * Keeps the bottom dock single-row and unobstructed (>85% 3D viewport visibility).
 */
export const ArmorySelector: React.FC<ArmorySelectorProps> = ({
  archetypeId,
  loadout,
  onSelectPreset,
}) => {
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{
    left: number;
    bottom: number;
    maxHeight: number;
    compact: boolean;
  }>({
    left: 12,
    bottom: 72,
    maxHeight: 280,
    compact: false,
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const syncPosition = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const compact = window.innerWidth <= 900 || window.innerHeight <= 500;
    const dockRect = rootRef.current?.closest('[data-lab-dock]')?.getBoundingClientRect();
    const anchorTop = dockRect ? Math.min(rect.top, dockRect.top) : rect.top;
    const fallbackWidth = compact
      ? Math.min(248, window.innerWidth * 0.84)
      : Math.min(640, window.innerWidth * 0.92);
    const menuWidth = menuRef.current?.getBoundingClientRect().width || fallbackWidth;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12));
    const bottom = Math.max(12, window.innerHeight - anchorTop + 8);
    const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 48;
    const telemetryBottom =
      document.querySelector('[data-lab-telemetry]')?.getBoundingClientRect().bottom ?? headerBottom + 28;
    const minTop = Math.max(headerBottom, telemetryBottom) + 8;
    const availableH = Math.max(110, anchorTop - 8 - minTop);
    const maxHeight = compact
      ? availableH
      : Math.min(Math.round(window.innerHeight * 0.52), availableH);
    setPopoverPos({ left, bottom, maxHeight, compact });
  };

  useLayoutEffect(() => {
    if (!open) return;
    syncPosition();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', syncPosition);
    window.addEventListener('scroll', syncPosition, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', syncPosition);
      window.removeEventListener('scroll', syncPosition, true);
    };
  }, [open]);

  const activeLabel = resolveActivePresetLabel(archetypeId, loadout);
  const caliberShort = WEAPON_ARCHETYPES[archetypeId].caliberLabel.split(' ')[0];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="Select Weapon Platform & Variant (1-7)"
        className={`touch-target inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
          open
            ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
            : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-100 border-zinc-700'
        }`}
      >
        <Crosshair className="w-3.5 h-3.5 shrink-0 opacity-80" />
        <span className="font-semibold">{activeLabel}</span>
        <span
          className={`text-[10px] font-mono ${open ? 'text-zinc-700' : 'text-zinc-400'}`}
        >
          {caliberShort}
        </span>
        <ChevronUp
          className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{ left: popoverPos.left, bottom: popoverPos.bottom, maxHeight: popoverPos.maxHeight }}
            className={`fixed ${
              popoverPos.compact ? 'w-[min(248px,84vw)]' : 'w-[min(640px,92vw)]'
            } overflow-y-auto pf-scroll bg-[var(--surface-0)] border border-white/[0.12] rounded-lg p-3 z-50`}
          >
            <div className={`grid gap-3 ${popoverPos.compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
              {CATEGORY_ORDER.map((cat) => {
                const items = WEAPON_CATALOG.filter((p) => p.category === cat.id);
                return (
                  <div key={cat.id} className="flex flex-col gap-1">
                    <div className="px-2 py-1 text-[11px] font-medium text-zinc-400 border-b border-zinc-800/80">
                      {cat.label}
                    </div>
                    {items.map((preset) => {
                      const active = isPresetActive(preset, archetypeId, loadout);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            onSelectPreset(preset);
                            setOpen(false);
                          }}
                          className={`touch-target flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-zinc-100 text-zinc-950'
                              : 'text-zinc-200 hover:bg-zinc-900'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {active && <Check className="w-3 h-3 shrink-0" />}
                            <span className="text-xs font-medium truncate">
                              {preset.name}
                            </span>
                          </div>
                          <span
                            className={`text-[10px] font-mono shrink-0 ${
                              active ? 'text-zinc-700' : 'text-zinc-500'
                            }`}
                          >
                            {preset.caliber}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

export const LabTouchActionCluster: React.FC<{
  sceneRef: React.RefObject<LabCommandHandle | null>;
}> = ({ sceneRef }) => {
  const {
    workspace,
    archetypeId,
    optic,
    scopeZoom,
    thermalPalette,
    zeroDistanceM,
    adsMode,
    dockCollapsed,
    hasUploadedGlb,
    toggleAds,
  } = useArmoryStore(
    useShallow((s) => ({
      workspace: s.workspace,
      archetypeId: s.archetypeId,
      optic: s.loadout.optic,
      scopeZoom: s.loadout.scopeZoom ?? 8,
      thermalPalette: s.loadout.thermalPalette ?? 'ironbow',
      zeroDistanceM: s.loadout.zeroDistanceM ?? getDefaultZeroForOptic(s.loadout.optic),
      adsMode: s.adsMode,
      dockCollapsed: s.dockCollapsed,
      hasUploadedGlb: Boolean(s.uploadedGlb),
      toggleAds: s.toggleAds,
    }))
  );

  const canShowCluster = workspace !== 'ammo' && !hasUploadedGlb && (dockCollapsed || adsMode);
  const fireHoldProps = useFireHold({
    onFireOnce: () => sceneRef.current?.fireOnce(),
    onFullAutoChange: (held) => sceneRef.current?.setFullAuto(held),
    active: canShowCluster,
  });

  if (!canShowCluster) return null;

  const isPipScopeAds = adsMode && (optic === 'zoom-scope' || optic === 'thermal-ir');
  const scopeHeaderText = isPipScopeAds
    ? formatScopeOpticHeader(optic, scopeZoom, thermalPalette, zeroDistanceM)
    : '';

  const posClass = dockCollapsed
    ? 'bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))]'
    : 'top-[max(2.75rem,calc(env(safe-area-inset-top)+2.25rem))] right-[max(0.75rem,env(safe-area-inset-right))]';

  const visibilityClass = adsMode ? 'flex' : 'touch-or-compact-only';
  const secondaryBtn =
    'min-w-[44px] min-h-[44px] inline-flex items-center justify-center px-3 py-2 text-xs font-medium bg-[var(--surface-0)]/90 hover:bg-zinc-800 text-zinc-200 border border-white/[0.12] rounded-lg cursor-pointer whitespace-nowrap select-none touch-none';

  return (
    <>
      {isPipScopeAds && (
        <button
          type="button"
          onClick={toggleAds}
          title="Click to exit Aim (V)"
          className="absolute top-[max(2.75rem,calc(env(safe-area-inset-top)+2.25rem))] left-1/2 -translate-x-1/2 z-20 flex flex-col items-center px-3 py-1 rounded-md bg-[var(--surface-0)]/95 border border-white/[0.14] text-center cursor-pointer select-none pointer-events-auto"
        >
          <span className="text-[11px] font-semibold text-zinc-100 whitespace-nowrap leading-tight tabular-nums">
            {scopeHeaderText}
          </span>
          <span
            ref={bindScopeRangeElement}
            className="text-[10px] font-mono text-zinc-300 whitespace-nowrap leading-tight tabular-nums"
          />
        </button>
      )}

      <div
        className={`absolute ${posClass} ${visibilityClass} z-20 items-center gap-1.5 pointer-events-auto`}
        aria-label="Touch weapon action cluster"
      >
      <button
        type="button"
        onClick={toggleAds}
        title="Toggle Aim (V)"
        className={
          adsMode
            ? 'min-w-[44px] min-h-[44px] inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-500 rounded-lg cursor-pointer whitespace-nowrap select-none touch-none'
            : secondaryBtn
        }
      >
        <Crosshair className="w-3.5 h-3.5 shrink-0" />
        <span>{adsMode ? 'Exit Aim' : 'Aim'}</span>
      </button>

      <button
        type="button"
        onClick={() => sceneRef.current?.rackAction()}
        title="Cycle Action (F)"
        className={secondaryBtn}
      >
        {getRackActionLabel(archetypeId)}
      </button>

      <button
        type="button"
        onClick={() => sceneRef.current?.reloadAction()}
        title="Reload (R)"
        className={secondaryBtn}
      >
        {archetypeId === 'rpg' ? 'Load' : 'Reload'}
      </button>

      <button
        type="button"
        {...fireHoldProps}
        title="Tap to fire · Hold for full-auto"
        className="min-w-[56px] min-h-[44px] inline-flex items-center justify-center px-3.5 py-2 text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 rounded-lg cursor-pointer whitespace-nowrap select-none touch-none"
      >
        Fire
      </button>
      </div>
    </>
  );
};

export const WorkbenchPhysicsPopover: React.FC<{
  sceneRef: React.RefObject<LabCommandHandle | null>;
  jointsRef: React.RefObject<HTMLSpanElement | null>;
  onOpenJson: () => void;
  onDownloadJson: () => void;
}> = ({ sceneRef, jointsRef, onOpenJson, onDownloadJson }) => {
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ right: number; bottom: number }>({
    right: 12,
    bottom: 72,
  });
  const btnWrapRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const {
    archetypeId,
    loadout,
    tuning,
    exportForwardAxis,
    selectedIkAnchor,
    updateLoadout,
    updateTuning,
    setExportForwardAxis,
    selectIkAnchor,
    toggleSlowMo,
  } = useArmoryStore(
    useShallow((s) => ({
      archetypeId: s.archetypeId,
      loadout: s.loadout,
      tuning: s.tuning,
      exportForwardAxis: s.exportForwardAxis,
      selectedIkAnchor: s.selectedIkAnchor,
      updateLoadout: s.updateLoadout,
      updateTuning: s.updateTuning,
      setExportForwardAxis: s.setExportForwardAxis,
      selectIkAnchor: s.selectIkAnchor,
      toggleSlowMo: s.toggleSlowMo,
    }))
  );
  const cfg = WEAPON_ARCHETYPES[archetypeId];

  const syncPos = useCallback(() => {
    const rect = btnWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dockRect = btnWrapRef.current?.closest('[data-lab-dock]')?.getBoundingClientRect();
    const anchorTop = dockRect ? Math.min(rect.top, dockRect.top) : rect.top;
    const right = Math.max(12, window.innerWidth - rect.right);
    const bottom = Math.max(12, window.innerHeight - anchorTop + 8);
    setPopoverPos({ right, bottom });
  }, []);

  useLayoutEffect(() => {
    if (open) syncPos();
  }, [open, syncPos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        btnWrapRef.current &&
        !btnWrapRef.current.contains(target) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', syncPos);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', syncPos);
    };
  }, [open, syncPos]);

  const elevMoa = loadout.zeroElevationMoa ?? 0;
  const windMoa = loadout.zeroWindageMoa ?? 0;

  return (
    <div ref={btnWrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="KHR Physics Springs, Sight Zero Trim & Schema Manifest"
        className={open ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
        <span className="hidden lg:inline">Physics</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{ right: popoverPos.right, bottom: popoverPos.bottom }}
            className="fixed w-[min(560px,94vw)] max-h-[60dvh] overflow-y-auto pf-scroll bg-[var(--surface-0)] border border-white/[0.12] rounded-lg p-3 z-50 flex flex-col gap-3"
          >
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <CompactSlider
                label="Stiffness"
                display={`${tuning.stiffnessScale.toFixed(2)}×`}
                min={0.3}
                max={2.4}
                step={0.05}
                value={tuning.stiffnessScale}
                onReset={() => updateTuning({ stiffnessScale: 1.0 })}
                onChange={(stiffnessScale) => updateTuning({ stiffnessScale })}
              />
              <CompactSlider
                label="Damping"
                display={`${tuning.dampingScale.toFixed(2)}×`}
                min={0.3}
                max={2.4}
                step={0.05}
                value={tuning.dampingScale}
                onReset={() => updateTuning({ dampingScale: 1.0 })}
                onChange={(dampingScale) => updateTuning({ dampingScale })}
              />
              <CompactSlider
                label="Impulse"
                display={`${tuning.blowbackImpulse.toFixed(1)} m/s`}
                min={1.5}
                max={11.0}
                step={0.2}
                value={tuning.blowbackImpulse}
                onReset={() => updateTuning({ blowbackImpulse: cfg.defaultBlowbackImpulse })}
                onChange={(blowbackImpulse) => updateTuning({ blowbackImpulse })}
              />
              <CompactSlider
                label="Time Scale"
                display={`${tuning.timeScale.toFixed(2)}×`}
                min={0.1}
                max={1.0}
                step={0.05}
                value={tuning.timeScale}
                onReset={() => updateTuning({ timeScale: 1.0 })}
                onChange={(timeScale) => updateTuning({ timeScale })}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-zinc-800/80 items-end">
              <CompactSlider
                label="Sight Elev"
                display={`${elevMoa >= 0 ? '+' : ''}${elevMoa.toFixed(2)} MOA`}
                min={-12}
                max={12}
                step={0.25}
                value={elevMoa}
                onReset={() => updateLoadout({ zeroElevationMoa: 0 })}
                onChange={(zeroElevationMoa) => updateLoadout({ zeroElevationMoa })}
              />
              <CompactSlider
                label="Sight Wind"
                display={`${windMoa >= 0 ? '+' : ''}${windMoa.toFixed(2)} MOA`}
                min={-12}
                max={12}
                step={0.25}
                value={windMoa}
                onReset={() => updateLoadout({ zeroWindageMoa: 0 })}
                onChange={(zeroWindageMoa) => updateLoadout({ zeroWindageMoa })}
              />
              <button
                type="button"
                onClick={() =>
                  updateLoadout({ precisionSightIn: loadout.precisionSightIn === false })
                }
                className={
                  loadout.precisionSightIn !== false ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS
                }
                title="Lock mechanical dispersion to 0 MOA for exact sight-in proof"
              >
                {loadout.precisionSightIn !== false ? 'Sight-In Lock' : 'Free Dispersion'}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
              <span
                ref={jointsRef}
                className="text-[11px] font-mono text-zinc-400 tabular-nums whitespace-nowrap"
              >
                Slide 0.0mm · Breech 0° · Trig 0°
              </span>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    toggleSlowMo();
                    sceneRef.current?.triggerSlowMoInspect();
                  }}
                  className={tuning.timeScale < 0.3 ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
                >
                  Slow-Mo
                </button>
                <button
                  type="button"
                  onClick={() => sceneRef.current?.clearCasings()}
                  className={DOCK_BTN_CLS}
                >
                  Clear Casings
                </button>
                <button
                  type="button"
                  onClick={() => updateTuning({ showIkAnchors: !tuning.showIkAnchors })}
                  className={tuning.showIkAnchors ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
                >
                  Sockets
                </button>
                {tuning.showIkAnchors && (
                  <>
                    <select
                      aria-label="Select IK socket"
                      value={selectedIkAnchor ?? ''}
                      onChange={(e) =>
                        selectIkAnchor(e.target.value ? (e.target.value as IkAnchorId) : null)
                      }
                      className="touch-target pf-select py-1.5 pl-2.5 text-xs text-zinc-200 border border-white/[0.08] rounded-md cursor-pointer"
                    >
                      <option value="">Socket...</option>
                      {cfg.anchors.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => sceneRef.current?.resetIkOffsets()}
                      className={DOCK_BTN_CLS}
                      title="Reset IK"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <select
                  aria-label="GLB export forward axis"
                  value={exportForwardAxis}
                  onChange={(e) => setExportForwardAxis(e.target.value as ExportForwardAxis)}
                  title="Export forward axis convention"
                  className="touch-target pf-select py-1.5 pl-2 text-xs font-mono text-zinc-200 border border-white/[0.08] rounded-md cursor-pointer"
                >
                  <option value="+Z">+Z</option>
                  <option value="-Z">-Z</option>
                </select>
                <button type="button" onClick={onOpenJson} className={DOCK_BTN_CLS}>
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Manifest</span>
                </button>
                <button type="button" onClick={onDownloadJson} className={DOCK_BTN_CLS}>
                  JSON
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

export const LabArmoryControls: React.FC<{
  sceneRef: React.RefObject<LabCommandHandle | null>;
  jointsRef: React.RefObject<HTMLSpanElement | null>;
  cameraPreset: Exclude<CameraPresetView, 'ads' | 'ammo'>;
  onChangeCameraPreset: (next: Exclude<CameraPresetView, 'ads' | 'ammo'>) => void;
  onOpenFilePicker: () => void;
  onOpenCadSketch: () => void;
  onOpenJson: () => void;
  onDownloadJson: () => void;
  onCameraView: (v: CameraPresetView) => void;
}> = ({
  sceneRef,
  jointsRef,
  cameraPreset,
  onChangeCameraPreset,
  onOpenFilePicker,
  onOpenCadSketch,
  onOpenJson,
  onDownloadJson,
  onCameraView,
}) => {
  const {
    archetypeId,
    loadout,
    simPaused,
    adsMode,
    hasCustomCad,
    muted,
    selectPreset,
    updateLoadout,
    toggleSimPause,
    toggleAds,
    clearCustomCad,
    toggleMute,
  } = useArmoryStore(
    useShallow((s) => ({
      archetypeId: s.archetypeId,
      loadout: s.loadout,
      simPaused: s.tuning.simPaused,
      adsMode: s.adsMode,
      hasCustomCad: Boolean(s.customCadPart),
      muted: s.muted,
      selectPreset: s.selectPreset,
      updateLoadout: s.updateLoadout,
      toggleSimPause: s.toggleSimPause,
      toggleAds: s.toggleAds,
      clearCustomCad: s.clearCustomCad,
      toggleMute: s.toggleMute,
    }))
  );

  const fireHoldProps = useFireHold({
    onFireOnce: () => sceneRef.current?.fireOnce(),
    onFullAutoChange: (held) => sceneRef.current?.setFullAuto(held),
  });

  const zeroPresets = getSightZeroPresets(loadout.optic);
  const activeZero = loadout.zeroDistanceM ?? getDefaultZeroForOptic(loadout.optic);
  const zeroItems = zeroPresets.map((z) => ({
    id: `${z}`,
    label: `${z}m`,
    title: `Zero sight & laser to ${z}m target`,
  }));

  return (
    <div className="compact-scroll-row justify-between gap-2 pf-scroll">
      <div className="flex items-center gap-1.5 shrink-0">
        <ArmorySelector
          archetypeId={archetypeId}
          loadout={loadout}
          onSelectPreset={selectPreset}
        />
        <select
          aria-label="Optic attachment"
          value={loadout.optic}
          onChange={(e) => updateLoadout({ optic: e.target.value as OpticAttachmentId })}
          className="touch-target pf-select py-1.5 pl-2.5 text-xs font-medium text-zinc-200 border border-zinc-800 rounded-md cursor-pointer"
        >
          <option value="iron">Irons</option>
          <option value="red-dot">Red Dot</option>
          <option value="holographic">Holo</option>
          <option value="zoom-scope">Scope 2-20×</option>
          <option value="thermal-ir">Thermal IR</option>
        </select>
        {loadout.optic === 'zoom-scope' && (
          <SegmentedGroup
            items={ZOOM_SEG_ITEMS}
            value={`${loadout.scopeZoom ?? 8}` as `${ScopeZoomLevel}`}
            onSelect={(z) => updateLoadout({ scopeZoom: Number(z) as ScopeZoomLevel })}
          />
        )}
        {loadout.optic === 'thermal-ir' && (
          <SegmentedGroup
            items={THERMAL_SEG_ITEMS}
            value={loadout.thermalPalette ?? 'ironbow'}
            onSelect={(thermalPalette) => updateLoadout({ thermalPalette })}
          />
        )}
        <SegmentedGroup
          items={zeroItems}
          value={`${activeZero}`}
          onSelect={(z) => updateLoadout({ zeroDistanceM: Number(z) as SightZeroPresetM })}
        />
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {archetypeId === 'shotgun' && (
          <SegmentedGroup
            items={SHOTGUN_LOAD_ITEMS}
            value={loadout.shotgunLoad ?? 'slug'}
            onSelect={(shotgunLoad) => updateLoadout({ shotgunLoad })}
          />
        )}
        <select
          aria-label="Ammo type"
          value={loadout.ammoType ?? 'tracer'}
          onChange={(e) => updateLoadout({ ammoType: e.target.value as AmmoVariantId })}
          className="touch-target pf-select py-1.5 pl-2 text-xs font-medium text-zinc-200 border border-zinc-800 rounded-md cursor-pointer"
        >
          <option value="tracer">Tracer</option>
          <option value="incendiary">Incen</option>
          <option value="ball">Ball</option>
        </select>
        <button
          type="button"
          onClick={toggleAds}
          title="Aim Down Sights (V)"
          className={adsMode ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span>{adsMode ? 'Exit Aim' : 'Aim'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (loadout.underbarrel !== 'laser-lam') {
              updateLoadout({ underbarrel: 'laser-lam', laserActive: true });
            } else {
              updateLoadout({ laserActive: loadout.laserActive === false });
            }
          }}
          title="Toggle Converging Aiming Laser (L)"
          className={
            loadout.underbarrel === 'laser-lam' && loadout.laserActive !== false
              ? DOCK_TOGGLE_ACTIVE_CLS
              : DOCK_BTN_CLS
          }
        >
          <Radio className="w-3.5 h-3.5" />
          <span>Laser</span>
        </button>
        <button
          type="button"
          {...fireHoldProps}
          title="Click to fire · Hold for full-auto (Space)"
          className="touch-target inline-flex items-center justify-center px-3 py-1.5 text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 rounded-md cursor-pointer whitespace-nowrap select-none touch-none"
        >
          Fire
        </button>
        <button
          type="button"
          onClick={() => sceneRef.current?.rackAction()}
          title="Cycle Action (F)"
          className={DOCK_BTN_CLS}
        >
          {getRackActionLabel(archetypeId)}
        </button>
        <button
          type="button"
          onClick={() => sceneRef.current?.reloadAction()}
          title="Reload (R)"
          className={DOCK_BTN_CLS}
        >
          {archetypeId === 'rpg' ? 'Load' : 'Reload'}
        </button>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={toggleSimPause}
          aria-label={simPaused ? 'Resume physics' : 'Pause physics'}
          title="Pause / Resume Physics (P)"
          className={simPaused ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
        >
          {simPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          <span className="hidden 2xl:inline">{simPaused ? 'Play' : 'Pause'}</span>
        </button>
        <button
          type="button"
          onClick={() => sceneRef.current?.stepFrame30Fps()}
          aria-label="Step 1/30s frame"
          title="Step Simulation 1 Frame at 30 FPS (.)"
          className={DOCK_BTN_CLS}
        >
          <SkipForward className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">1/30s</span>
        </button>
        <button
          type="button"
          onClick={onOpenCadSketch}
          title="Side-Elevation 2D Extruder"
          className={hasCustomCad ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
        >
          <PenTool className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{hasCustomCad ? 'Edit 2D' : 'Side 2D'}</span>
        </button>
        {hasCustomCad && (
          <button type="button" onClick={clearCustomCad} className={DOCK_BTN_CLS}>
            Clear 2D
          </button>
        )}
        <WorkbenchPhysicsPopover
          sceneRef={sceneRef}
          jointsRef={jointsRef}
          onOpenJson={onOpenJson}
          onDownloadJson={onDownloadJson}
        />
        <button
          type="button"
          onClick={onOpenFilePicker}
          aria-label="Import 3D model"
          title="Import .glb or .gltf"
          className={DOCK_BTN_CLS}
        >
          <Upload className="w-3.5 h-3.5" />
        </button>
        <select
          aria-label="Camera preset"
          value={cameraPreset}
          onChange={(e) => {
            const next = e.target.value as Exclude<CameraPresetView, 'ads' | 'ammo'>;
            onChangeCameraPreset(next);
            onCameraView(next);
          }}
          className="touch-target pf-select py-1.5 pl-2 text-xs font-medium text-zinc-200 border border-zinc-800 rounded-md cursor-pointer"
        >
          <option value="iso">3/4</option>
          <option value="right">Right</option>
          <option value="left">Left</option>
          <option value="top">Top</option>
          <option value="grip">Grip</option>
        </select>
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? 'Unmute audio' : 'Mute audio'}
          className={DOCK_BTN_CLS}
        >
          {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};

export const LabAmmoControls: React.FC<{
  onCameraView: (v: CameraPresetView) => void;
}> = ({ onCameraView }) => {
  const { ammoSpec, uvInspectMode, lodTriCounts, updateAmmoSpec, updateTuning } = useArmoryStore(
    useShallow((s) => ({
      ammoSpec: s.ammoSpec,
      uvInspectMode: s.tuning.uvInspectMode,
      lodTriCounts: s.lodTriCounts,
      updateAmmoSpec: s.updateAmmoSpec,
      updateTuning: s.updateTuning,
    }))
  );

  return (
    <div className="compact-scroll-row justify-between gap-3 pf-scroll">
      <CompactSlider
        label="Diameter"
        display={`${ammoSpec.caliberScale.toFixed(2)}×`}
        min={0.65}
        max={1.75}
        step={0.05}
        value={ammoSpec.caliberScale}
        onReset={() => updateAmmoSpec({ caliberScale: 1.0 })}
        onChange={(caliberScale) => updateAmmoSpec({ caliberScale })}
      />
      <CompactSlider
        label="Length"
        display={`${ammoSpec.lengthScale.toFixed(2)}×`}
        min={0.7}
        max={1.65}
        step={0.05}
        value={ammoSpec.lengthScale}
        onReset={() => updateAmmoSpec({ lengthScale: 1.0 })}
        onChange={(lengthScale) => updateAmmoSpec({ lengthScale })}
      />
      <CompactSlider
        label="Sides"
        display={`${ammoSpec.radialSides}-gon`}
        min={4}
        max={20}
        step={1}
        value={ammoSpec.radialSides}
        onReset={() => updateAmmoSpec({ radialSides: 20 })}
        onChange={(radialSides) => updateAmmoSpec({ radialSides: Math.round(radialSides) })}
      />
      <SegmentedGroup
        items={UV_ITEMS}
        value={uvInspectMode}
        onSelect={(nextMode) => updateTuning({ uvInspectMode: nextMode })}
      />
      <span className="text-[11px] font-mono text-zinc-400 tabular-nums whitespace-nowrap shrink-0">
        {ammoSpec.radialSides}-gon → 2-gon · {lodTriCounts.lod0}→2t
      </span>
      <button type="button" onClick={() => onCameraView('ammo')} className={DOCK_BTN_CLS}>
        <Focus className="w-3.5 h-3.5" />
        <span>Frame</span>
      </button>
    </div>
  );
};

export const LabUvControls: React.FC<{
  atlasChannel: 'mask' | 'albedo' | 'normal' | 'roughness';
  onChangeAtlasChannel: (ch: 'mask' | 'albedo' | 'normal' | 'roughness') => void;
}> = ({ atlasChannel, onChangeAtlasChannel }) => {
  const {
    uvInspectMode,
    explodeMode,
    explodeAmount,
    showBvhBounds,
    bvhStats,
    lastValidation,
    updateTuning,
  } = useArmoryStore(
    useShallow((s) => ({
      uvInspectMode: s.tuning.uvInspectMode,
      explodeMode: s.tuning.explodeMode,
      explodeAmount: s.tuning.explodeAmount,
      showBvhBounds: s.tuning.showBvhBounds,
      bvhStats: s.bvhStats,
      lastValidation: s.lastValidation,
      updateTuning: s.updateTuning,
    }))
  );

  return (
    <div className="compact-scroll-row justify-between gap-2 pf-scroll">
      <div className="flex items-center gap-2 shrink-0">
        <UvAtlasThumb channel={atlasChannel} />
        <SegmentedGroup
          items={[
            { id: 'mask', label: 'Mask' },
            { id: 'albedo', label: 'Albedo' },
            { id: 'normal', label: 'Normal' },
            { id: 'roughness', label: 'Rough' },
          ]}
          value={atlasChannel}
          onSelect={(ch) => {
            onChangeAtlasChannel(ch);
            if (ch === 'mask') updateTuning({ uvInspectMode: 'uv-mask' });
            else if (uvInspectMode === 'uv-mask') updateTuning({ uvInspectMode: 'pbr' });
          }}
        />
      </div>

      <SegmentedGroup
        items={UV_ITEMS}
        value={uvInspectMode}
        onSelect={(nextMode) => updateTuning({ uvInspectMode: nextMode })}
      />

      <SegmentedGroup
        items={EXPLODE_ITEMS}
        value={explodeMode}
        onSelect={(nextMode) => updateTuning({ explodeMode: nextMode })}
      />

      <CompactSlider
        label="Explode"
        display={`${Math.round(explodeAmount * 100)}%`}
        min={0}
        max={1}
        step={0.01}
        value={explodeAmount}
        onReset={() => updateTuning({ explodeAmount: 0 })}
        onChange={(nextAmount) => updateTuning({ explodeAmount: nextAmount })}
      />

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => updateTuning({ showBvhBounds: !showBvhBounds })}
          className={showBvhBounds ? DOCK_TOGGLE_ACTIVE_CLS : DOCK_BTN_CLS}
        >
          BVH {bvhStats ? `(${bvhStats.totalTriangles.toLocaleString()}t)` : ''}
        </button>
        <button
          type="button"
          onClick={() =>
            exportTrimSheetPng(atlasChannel === 'roughness' ? 'albedo' : atlasChannel)
          }
          className={DOCK_BTN_CLS}
        >
          PNG
        </button>
        {lastValidation && (
          <span className="text-[11px] font-mono text-zinc-400 tabular-nums hidden lg:inline whitespace-nowrap">
            {lastValidation.valid ? 'Valid' : 'Invalid'}
          </span>
        )}
      </div>
    </div>
  );
};

export const IMPORTED_SEGMENTATION_ITEMS: {
  id: UploadedSegmentationMode;
  label: string;
  title: string;
}[] = [
  { id: 'islands', label: 'Islands', title: 'Split disconnected mesh shells' },
  {
    id: 'anatomical',
    label: 'Auto-Segment',
    title: 'Partition fused AI mesh into mechanical CAD parts',
  },
  { id: 'original', label: 'Original', title: 'Preserve original glTF mesh nodes' },
];

export const LabImportedControls: React.FC<{
  sceneRef: React.RefObject<LabCommandHandle | null>;
  onOpenFilePicker: () => void;
}> = ({ sceneRef, onOpenFilePicker }) => {
  const {
    uploadedGlbName,
    uploadedSegmentationMode,
    importedPartTags,
    selectedImportedSegmentId,
    explodeAmount,
    updateTuning,
    clearUploadedGlb,
    setUploadedSegmentationMode,
    assignImportedRole,
    autoRigImportedParts,
    renameImportedSegment,
    setSelectedImportedSegmentId,
  } = useArmoryStore(
    useShallow((s) => ({
      uploadedGlbName: s.uploadedGlb?.name ?? '',
      uploadedSegmentationMode: s.uploadedSegmentationMode,
      importedPartTags: s.importedPartTags,
      selectedImportedSegmentId: s.selectedImportedSegmentId,
      explodeAmount: s.tuning.explodeAmount,
      updateTuning: s.updateTuning,
      clearUploadedGlb: s.clearUploadedGlb,
      setUploadedSegmentationMode: s.setUploadedSegmentationMode,
      assignImportedRole: s.assignImportedRole,
      autoRigImportedParts: s.autoRigImportedParts,
      renameImportedSegment: s.renameImportedSegment,
      setSelectedImportedSegmentId: s.setSelectedImportedSegmentId,
    }))
  );

  const importedList = Object.values(importedPartTags);
  const taggedCount = importedList.filter((s) => s.role !== 'untagged').length;
  const untaggedCount = importedList.length - taggedCount;
  const activeImportedTag = selectedImportedSegmentId
    ? importedPartTags[selectedImportedSegmentId] ?? null
    : importedList[0] ?? null;

  const focusSegment = (segmentId: string) => {
    setSelectedImportedSegmentId(segmentId);
    sceneRef.current?.focusImportedSegment(segmentId);
  };

  const jumpNextUntagged = () => {
    if (!importedList.length) return;
    const curIdx = activeImportedTag
      ? importedList.findIndex((s) => s.segmentId === activeImportedTag.segmentId)
      : -1;
    for (let step = 1; step <= importedList.length; step++) {
      const cand = importedList[(curIdx + step) % importedList.length];
      if (cand.role === 'untagged') return focusSegment(cand.segmentId);
    }
    focusSegment(importedList[0].segmentId);
  };

  return (
    <div className="compact-scroll-row justify-between gap-2 pf-scroll">
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        <span className="text-xs font-semibold text-zinc-100 truncate max-w-[140px]">
          {uploadedGlbName}
        </span>
        <span className="text-[11px] font-mono text-zinc-400 tabular-nums shrink-0">
          {taggedCount}/{importedList.length} parts
        </span>
        <SegmentedGroup
          items={IMPORTED_SEGMENTATION_ITEMS}
          value={uploadedSegmentationMode}
          onSelect={setUploadedSegmentationMode}
        />
      </div>

      {activeImportedTag && (
        <div className="flex items-center gap-1.5 shrink-0">
          <select
            aria-label="Segment physics role"
            value={activeImportedTag.role}
            onChange={(e) =>
              assignImportedRole(
                activeImportedTag.segmentId,
                e.target.value as ImportedRoleId
              )
            }
            className="touch-target pf-select py-1.5 pl-2 text-xs font-medium text-zinc-200 border border-zinc-800 rounded-md cursor-pointer"
          >
            {IMPORTED_ROLE_SPECS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.shortLabel}
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="Segment node name"
            value={activeImportedTag.customName}
            onChange={(e) => renameImportedSegment(activeImportedTag.segmentId, e.target.value)}
            placeholder="Node name..."
            className="touch-target w-32 shrink-0 px-2 py-1 text-xs font-mono text-zinc-100 bg-zinc-900 border border-zinc-800 rounded-md focus:outline-none focus:border-zinc-500"
          />
        </div>
      )}

      <CompactSlider
        label="Spread"
        display={`${Math.round(explodeAmount * 100)}%`}
        min={0}
        max={1}
        step={0.01}
        value={explodeAmount}
        onReset={() => updateTuning({ explodeMode: 'assembly', explodeAmount: 0 })}
        onChange={(nextAmount) => updateTuning({ explodeMode: 'assembly', explodeAmount: nextAmount })}
      />

      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={autoRigImportedParts} className={DOCK_BTN_CLS}>
          Auto-Rig
        </button>
        <button type="button" onClick={jumpNextUntagged} className={DOCK_BTN_CLS}>
          {untaggedCount > 0 ? `Next (${untaggedCount})` : 'Cycle'}
        </button>
        <button type="button" onClick={onOpenFilePicker} className={DOCK_BTN_CLS}>
          <Upload className="w-3.5 h-3.5" />
          <span>Open</span>
        </button>
        <button type="button" onClick={clearUploadedGlb} className={DOCK_BTN_CLS}>
          Close
        </button>
      </div>
    </div>
  );
};

export const LabDock: React.FC<LabDockProps> = ({
  sceneRef,
  telemetryRefs,
  onOpenCadSketch,
  onOpenJson,
  onDownloadJson,
}) => {
  const {
    workspace,
    archetypeId,
    adsMode,
    uploadedGlbName,
    dockCollapsed,
    statusMessage,
    toggleDock,
    uploadGlbFile,
  } = useArmoryStore(
    useShallow((s) => ({
      workspace: s.workspace,
      archetypeId: s.archetypeId,
      adsMode: s.adsMode,
      uploadedGlbName: s.uploadedGlb?.name ?? null,
      dockCollapsed: s.dockCollapsed,
      statusMessage: s.statusMessage,
      toggleDock: s.toggleDock,
      uploadGlbFile: s.uploadGlbFile,
    }))
  );

  const [atlasChannel, setAtlasChannel] = useState<'mask' | 'albedo' | 'normal' | 'roughness'>('mask');
  const [cameraPreset, setCameraPreset] = useState<Exclude<CameraPresetView, 'ads' | 'ammo'>>('iso');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setCameraPreset('iso');
  }, [archetypeId]);

  const handleCameraView = useCallback(
    (v: CameraPresetView) => {
      if (v === 'ads') {
        useArmoryStore.getState().setAdsMode(true);
        return;
      }
      useArmoryStore.getState().setAdsMode(false);
      sceneRef.current?.resetCamera(v);
    },
    [sceneRef]
  );

  const cfg = WEAPON_ARCHETYPES[archetypeId];

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void uploadGlbFile(f);
          e.target.value = '';
        }}
        className="hidden"
      />

      <div
        data-lab-telemetry="true"
        className="absolute top-[max(0.5rem,env(safe-area-inset-top))] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] z-10 pointer-events-none flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-400 tabular-nums"
      >
        <div className="inline-flex items-center gap-2 min-w-0">
          {workspace !== 'ammo' && !uploadedGlbName && (
            <span ref={telemetryRefs.ammoRef} className="text-zinc-300 truncate">
              {cfg.shortName} · Mag {cfg.magCapacity}/{cfg.magCapacity} · Ready
            </span>
          )}
          {workspace !== 'ammo' && !uploadedGlbName && archetypeId !== 'rpg' && (
            <>
              <span className="text-zinc-600 hidden sm:inline" aria-hidden="true">·</span>
              <span ref={telemetryRefs.casingsRef} className="text-zinc-500 shrink-0 hidden sm:inline">
                Casings 0
              </span>
            </>
          )}
          <span ref={telemetryRefs.hoverRef} className="text-zinc-400 truncate hidden md:inline" />
        </div>
        {statusMessage && (
          <span className="bg-[var(--surface-0)]/85 px-2 py-0.5 rounded border border-white/[0.08] text-zinc-200 truncate max-w-[42vw]">
            {statusMessage}
          </span>
        )}
      </div>

      <LabTouchActionCluster sceneRef={sceneRef} />

      {!adsMode && (
        <div
          data-lab-dock="true"
          className={`absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 flex flex-col items-center pointer-events-none ${
            dockCollapsed
              ? 'left-[max(0.75rem,env(safe-area-inset-left))] min-[901px]:left-1/2 min-[901px]:-translate-x-1/2 w-fit'
              : 'left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] mx-auto w-fit max-w-[calc(100vw-1.5rem)]'
          }`}
        >
          {dockCollapsed ? (
            <button
              type="button"
              onClick={toggleDock}
              title="Show Controls (H)"
              className="touch-target pointer-events-auto inline-flex items-center justify-center gap-1 px-3 py-1 text-[11px] font-medium text-zinc-300 hover:text-zinc-100 bg-[var(--surface-0)]/95 border border-white/[0.08] rounded-md cursor-pointer"
            >
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Controls</span>
            </button>
          ) : (
            <div className="pointer-events-auto w-full max-h-[42dvh] overflow-y-auto pf-scroll bg-[var(--surface-0)]/95 border border-white/[0.08] rounded-lg p-2 sm:px-2.5 sm:py-2 flex items-start gap-2">
              <div className="flex-1 min-w-0 flex flex-col gap-2">
                {workspace === 'workbench' && uploadedGlbName && (
                  <LabImportedControls
                    sceneRef={sceneRef}
                    onOpenFilePicker={() => fileInputRef.current?.click()}
                  />
                )}

                {workspace === 'workbench' && !uploadedGlbName && (
                  <LabArmoryControls
                    sceneRef={sceneRef}
                    jointsRef={telemetryRefs.jointsRef}
                    cameraPreset={cameraPreset}
                    onChangeCameraPreset={setCameraPreset}
                    onOpenFilePicker={() => fileInputRef.current?.click()}
                    onOpenCadSketch={onOpenCadSketch}
                    onOpenJson={onOpenJson}
                    onDownloadJson={onDownloadJson}
                    onCameraView={handleCameraView}
                  />
                )}

                {workspace === 'ammo' && <LabAmmoControls onCameraView={handleCameraView} />}

                {workspace === 'uv' && (
                  <LabUvControls
                    atlasChannel={atlasChannel}
                    onChangeAtlasChannel={setAtlasChannel}
                  />
                )}
              </div>
              <button
                type="button"
                onClick={toggleDock}
                aria-label="Hide controls"
                title="Hide Controls (H)"
                className="touch-target inline-flex items-center justify-center p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-md transition-colors cursor-pointer shrink-0"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
};
