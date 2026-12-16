import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Paintbrush, Redo2, RotateCcw, Undo2 } from 'lucide-react';
import type { FinishPresetId, VehicleArchetypeId, VehicleLoadout, WheelPresetId } from '../engine/vehicleSpecs';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import { ARCHETYPE_SPECS } from '../engine/vehicleSpecs';
import { WHEEL_LIBRARY_PRESETS } from '../engine/wheelMaker';

export interface GarageBuildDockProps {
  loadout: VehicleLoadout;
  rig: BuiltVehicleRig;
  doorsOpen: boolean;
  flipped: boolean;
  xray: boolean;
  showPhysicsOverlays: boolean;
  showIkDots: boolean;
  steerSweep: boolean;
  throttlePulse: boolean;
  dockCollapsed: boolean;
  selectedPartName: string | null;
  onUpdateLoadout: (patch: Partial<VehicleLoadout>) => void;
  onToggleDoors: () => void;
  onToggleFlip: () => void;
  onToggleXray: () => void;
  onTogglePhysics: () => void;
  onToggleIkDots: () => void;
  onToggleSteer: () => void;
  onToggleThrottle: () => void;
  onToggleDock: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onResetOffsets: () => void;
  onSendToPaint: () => void;
}

type SubDrawer = 'archetype' | 'airframe' | 'propulsion' | 'gear';

const FINISH_OPTIONS: { id: FinishPresetId; label: string }[] = [
  { id: 'cad-harlequin', label: 'Harlequin' },
  { id: 'factory-gloss', label: 'Gloss' },
  { id: 'matte-primer', label: 'Primer' },
  { id: 'studio-flat', label: 'Flat' },
];

const toggleChip = (active: boolean) =>
  `touch-target inline-flex items-center justify-center px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
    active
      ? 'bg-amber-400/15 border-amber-400/55 text-amber-200 font-medium'
      : 'bg-zinc-900 border-zinc-800/90 text-zinc-400 hover:text-zinc-200'
  }`;

export const GarageBuildDock: React.FC<GarageBuildDockProps> = ({
  loadout,
  rig,
  doorsOpen,
  flipped,
  xray,
  showPhysicsOverlays,
  showIkDots,
  steerSweep,
  throttlePulse,
  dockCollapsed,
  selectedPartName,
  canUndo = false,
  canRedo = false,
  onUpdateLoadout,
  onToggleDoors,
  onToggleFlip,
  onToggleXray,
  onTogglePhysics,
  onToggleIkDots,
  onToggleSteer,
  onToggleThrottle,
  onToggleDock,
  onUndo,
  onRedo,
  onResetOffsets,
  onSendToPaint,
}) => {
  const [drawer, setDrawer] = useState<SubDrawer>('archetype');
  const wSpec = loadout.wheelPuck;
  const updateWheel = (patch: Partial<typeof wSpec>) => onUpdateLoadout({ wheelPuck: { ...wSpec, ...patch } });
  const archetypeIds = Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[];

  return (
    <div className="shrink-0 bg-[#0d0e12] border-t border-zinc-800/90 z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      {/* Row 1: Drawer tabs and inspect toggles */}
      <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-zinc-800/60">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
          {onUndo && onRedo && (
            <>
              <button
                type="button"
                aria-label="Undo build change"
                onClick={onUndo}
                disabled={!canUndo}
                className="touch-target inline-flex items-center justify-center p-1.5 rounded hover:bg-zinc-800 disabled:opacity-30 text-zinc-200 shrink-0 cursor-pointer"
                title="Undo [Ctrl+Z]"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Redo build change"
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
          {([
            { id: 'archetype', label: 'Craft' },
            { id: 'airframe', label: 'Airframe' },
            { id: 'propulsion', label: `Thrusters (${rig.thrusters.length})` },
            { id: 'gear', label: `Gear (${rig.wheels.length})` },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setDrawer(t.id);
                if (dockCollapsed) onToggleDock();
              }}
              className={`touch-target inline-flex items-center justify-center px-2.5 py-1 rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                !dockCollapsed && drawer === t.id
                  ? 'bg-zinc-100 text-zinc-950 font-semibold'
                  : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t.label}
            </button>
          ))}
          <div className="w-px h-4 bg-zinc-800 mx-0.5 shrink-0" />
          <button type="button" onClick={onToggleDoors} className={toggleChip(doorsOpen)} title="Toggle canopy, doors, flaps & cargo ramp [D]">
            Doors
          </button>
          <button type="button" onClick={onToggleFlip} className={toggleChip(flipped)} title="Invert craft to inspect underside [U]">
            Flip
          </button>
          <button type="button" onClick={onToggleXray} className={toggleChip(xray)} title="X-Ray airframe skin [T]">
            X-Ray
          </button>
          <button type="button" onClick={onToggleThrottle} className={toggleChip(throttlePulse)} title="Spin rotors & preview thrust [Space]">
            Spin
          </button>
          <button type="button" onClick={onToggleSteer} className={toggleChip(steerSweep)} title="Sweep steering gear [S]">
            Steer
          </button>
          <button type="button" onClick={onTogglePhysics} className={toggleChip(showPhysicsOverlays)} title="Show Center of Mass & thrust vectors">
            Vectors
          </button>
          <button type="button" onClick={onToggleIkDots} className={toggleChip(showIkDots)} title="Show pilot IK sockets [I]">
            IK
          </button>
          {selectedPartName && (
            <button
              type="button"
              onClick={onResetOffsets}
              className="touch-target inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-amber-400/15 border border-amber-400/45 text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
              title="Reset part offsets"
            >
              <RotateCcw className="w-3 h-3" /> {selectedPartName}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 font-mono tabular-nums text-zinc-400 shrink-0 pl-2 border-l border-zinc-800/80">
          <span className="whitespace-nowrap text-[11px]">{rig.mass.totalMassKg} kg</span>
          <button
            type="button"
            aria-label={dockCollapsed ? 'Expand build dock' : 'Collapse build dock'}
            onClick={onToggleDock}
            className="touch-target inline-flex items-center justify-center p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
            title="Collapse or expand dock [H]"
          >
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Row 2: Parameter drawer */}
      {!dockCollapsed && (
        <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          {drawer === 'archetype' && (
            <>
              <div className="flex items-center gap-1 shrink-0">
                {archetypeIds.map((id, idx) => (
                  <button
                    key={id}
                    type="button"
                    title={`${ARCHETYPE_SPECS[id].label} [${idx + 1}]`}
                    onClick={() => onUpdateLoadout({ archetype: id })}
                    className={`touch-target inline-flex items-center justify-center px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      loadout.archetype === id
                        ? 'bg-amber-400 text-zinc-950 border-amber-300 font-semibold'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <span className="opacity-55 font-mono tabular-nums mr-1">{idx + 1}</span>
                    {ARCHETYPE_SPECS[id].shortLabel}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {FINISH_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => onUpdateLoadout({ finish: f.id })}
                    className={`touch-target inline-flex items-center justify-center px-2 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      loadout.finish === f.id
                        ? 'bg-zinc-800 text-zinc-100 border-zinc-600 font-medium'
                        : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={onSendToPaint}
                  className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer"
                  title="Load this craft into Face Paint"
                >
                  <Paintbrush className="w-3 h-3" /> Paint
                </button>
              </div>
            </>
          )}

          {drawer === 'airframe' && (
            <div className="flex items-center gap-3 w-full min-w-max">
              <label className="touch-target-y flex items-center gap-1.5 flex-1 min-w-[130px]">
                <span className="text-zinc-400 whitespace-nowrap">Wingspan</span>
                <input
                  type="range"
                  min={0.75}
                  max={1.4}
                  step={0.02}
                  value={loadout.wingspanScale}
                  onChange={(e) => onUpdateLoadout({ wingspanScale: Number(e.target.value) })}
                  className="flex-1 w-20 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-9 whitespace-nowrap">{loadout.wingspanScale.toFixed(2)}×</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 flex-1 min-w-[130px]">
                <span className="text-zinc-400 whitespace-nowrap">Fuselage</span>
                <input
                  type="range"
                  min={0.8}
                  max={1.35}
                  step={0.02}
                  value={loadout.fuselageScale}
                  onChange={(e) => onUpdateLoadout({ fuselageScale: Number(e.target.value) })}
                  className="flex-1 w-16 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-9 whitespace-nowrap">{loadout.fuselageScale.toFixed(2)}×</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 flex-1 min-w-[120px]">
                <span className="text-zinc-400 whitespace-nowrap">Clearance</span>
                <input
                  type="range"
                  min={0}
                  max={0.4}
                  step={0.01}
                  value={loadout.rideHeightM}
                  onChange={(e) => onUpdateLoadout({ rideHeightM: Number(e.target.value) })}
                  className="flex-1 w-16 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">+{Math.round(loadout.rideHeightM * 100)}cm</span>
              </label>
              <label className="touch-target inline-flex items-center gap-1.5 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadout.landingGear}
                  onChange={(e) => onUpdateLoadout({ landingGear: e.target.checked })}
                  className="accent-amber-400"
                />
                Gear
              </label>
              <label className="touch-target inline-flex items-center gap-1.5 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadout.wingtipPods}
                  onChange={(e) => onUpdateLoadout({ wingtipPods: e.target.checked })}
                  className="accent-amber-400"
                />
                Pods
              </label>
            </div>
          )}

          {drawer === 'propulsion' && (
            <div className="flex items-center gap-3 w-full min-w-max">
              <label className="touch-target-y flex items-center gap-1.5 flex-1 min-w-[130px]">
                <span className="text-zinc-400 whitespace-nowrap">Thrust</span>
                <input
                  type="range"
                  min={0.6}
                  max={2.0}
                  step={0.05}
                  value={loadout.thrusterScale}
                  onChange={(e) => onUpdateLoadout({ thrusterScale: Number(e.target.value) })}
                  className="flex-1 w-20 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{loadout.thrusterScale.toFixed(2)}×</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 flex-1 min-w-[130px]">
                <span className="text-zinc-400 whitespace-nowrap">Boost</span>
                <input
                  type="range"
                  min={1.1}
                  max={2.5}
                  step={0.05}
                  value={loadout.boostMultiplier}
                  onChange={(e) => onUpdateLoadout({ boostMultiplier: Number(e.target.value) })}
                  className="flex-1 w-20 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{loadout.boostMultiplier.toFixed(2)}×</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 shrink-0">
                <span className="text-zinc-400 whitespace-nowrap">Blades</span>
                <input
                  type="range"
                  min={2}
                  max={6}
                  step={1}
                  value={loadout.rotorBladeCount}
                  onChange={(e) => onUpdateLoadout({ rotorBladeCount: Number(e.target.value) })}
                  className="w-20 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-8 whitespace-nowrap">{loadout.rotorBladeCount}-bl</span>
              </label>
              <label className="touch-target inline-flex items-center gap-1.5 text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadout.addRcsPods}
                  onChange={(e) => onUpdateLoadout({ addRcsPods: e.target.checked })}
                  className="accent-amber-400"
                />
                Aux RCS
              </label>
              <select
                value={loadout.seatStyle}
                onChange={(e) => onUpdateLoadout({ seatStyle: e.target.value as 'bucket' | 'bench' })}
                className="touch-target-y bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <option value="bucket">Bucket Seat</option>
                <option value="bench">Utility Bench</option>
              </select>
            </div>
          )}

          {drawer === 'gear' && (
            <div className="flex items-center gap-2.5 w-full min-w-max">
              <label className="touch-target inline-flex items-center gap-1.5 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadout.landingGear}
                  onChange={(e) => onUpdateLoadout({ landingGear: e.target.checked })}
                  className="accent-amber-400"
                />
                Deployed
              </label>
              <select
                value={wSpec.preset ?? 'rally'}
                onChange={(e) => updateWheel({ preset: e.target.value as WheelPresetId })}
                className="touch-target-y bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {WHEEL_LIBRARY_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
              <label className="touch-target-y flex items-center gap-1.5 shrink-0">
                <span className="text-zinc-400 whitespace-nowrap">Sides</span>
                <input
                  type="range"
                  min={5}
                  max={20}
                  step={1}
                  value={wSpec.sides}
                  onChange={(e) => updateWheel({ sides: Number(e.target.value) })}
                  className="w-16 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{wSpec.sides}-gon</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 shrink-0">
                <span className="text-zinc-400">Radius</span>
                <input
                  type="range"
                  min={0.14}
                  max={0.55}
                  step={0.01}
                  value={wSpec.radius}
                  onChange={(e) => updateWheel({ radius: Number(e.target.value) })}
                  className="w-16 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{wSpec.radius.toFixed(2)}m</span>
              </label>
              <label className="touch-target-y flex items-center gap-1.5 shrink-0">
                <span className="text-zinc-400">Travel</span>
                <input
                  type="range"
                  min={0.08}
                  max={0.36}
                  step={0.01}
                  value={loadout.suspensionTravelM}
                  onChange={(e) => onUpdateLoadout({ suspensionTravelM: Number(e.target.value) })}
                  className="w-16 accent-amber-400"
                />
                <span className="font-mono tabular-nums text-zinc-200 w-10 whitespace-nowrap">{Math.round(loadout.suspensionTravelM * 100)}cm</span>
              </label>
              <div className="flex items-center gap-1 shrink-0">
                {([
                  { id: 'rwd', label: 'Main' },
                  { id: 'fwd', label: 'Nose' },
                  { id: 'awd', label: 'All' },
                ] as const).map((dt) => (
                  <button
                    key={dt.id}
                    type="button"
                    onClick={() => onUpdateLoadout({ drivetrain: dt.id })}
                    className={`touch-target inline-flex items-center justify-center px-2 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
                      loadout.drivetrain === dt.id
                        ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                        : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {dt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
