import React from 'react';
import { ChevronDown, ChevronUp, Crosshair, DoorOpen, Flame, Gamepad2, Orbit, RotateCcw, Wind } from 'lucide-react';
import type { FlightEnvironmentMode } from '../engine/vehicleSpecs';

export interface TestPadDockProps {
  envMode: FlightEnvironmentMode;
  hasTailRotor: boolean;
  tailRotorOut: boolean;
  doorsOpen: boolean;
  dockCollapsed: boolean;
  touchControlsOn?: boolean;
  hasImportedCar?: boolean;
  hasTracedCar?: boolean;
  testSource?: 'procedural' | 'imported' | 'traced';
  onSetTestSource?: (src: 'procedural' | 'imported' | 'traced') => void;
  telemetryRef: React.Ref<HTMLSpanElement>;
  onToggleEnvMode: () => void;
  onToggleTailRotorOut: () => void;
  onToggleDoors: () => void;
  onFireSlug: () => void;
  onResetPad: () => void;
  onToggleDock: () => void;
  onToggleTouchControls?: () => void;
}

export const TestPadDock: React.FC<TestPadDockProps> = ({
  envMode,
  hasTailRotor,
  tailRotorOut,
  doorsOpen,
  dockCollapsed,
  touchControlsOn = false,
  hasImportedCar = false,
  hasTracedCar = false,
  testSource = 'procedural',
  onSetTestSource,
  telemetryRef,
  onToggleEnvMode,
  onToggleTailRotorOut,
  onToggleDoors,
  onFireSlug,
  onResetPad,
  onToggleDock,
  onToggleTouchControls,
}) => (
  <div className="shrink-0 bg-[#0d0e12] border-t border-zinc-800/90 z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
    <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggleEnvMode}
          className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
            envMode === '0g-vacuum'
              ? 'bg-amber-400/15 border-amber-400/50 text-amber-200'
              : 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
          }`}
          title="Switch between 1g Atmosphere and 0g Vacuum [G]"
        >
          {envMode === '0g-vacuum' ? <Orbit className="w-3.5 h-3.5" /> : <Wind className="w-3.5 h-3.5" />}
          <span>{envMode === '0g-vacuum' ? '0g Vacuum' : '1g Atmo'}</span>
        </button>

        {(hasImportedCar || hasTracedCar) && onSetTestSource && (
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded bg-zinc-900 border border-zinc-800 shrink-0">
            {hasImportedCar && (
              <button
                type="button"
                onClick={() => onSetTestSource('imported')}
                className={`touch-target px-2 py-0.5 rounded cursor-pointer ${
                  testSource === 'imported' ? 'bg-amber-400 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Painted
              </button>
            )}
            {hasTracedCar && (
              <button
                type="button"
                onClick={() => onSetTestSource('traced')}
                className={`touch-target px-2 py-0.5 rounded cursor-pointer ${
                  testSource === 'traced' ? 'bg-amber-400 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Traced
              </button>
            )}
            <button
              type="button"
              onClick={() => onSetTestSource('procedural')}
              className={`touch-target px-2 py-0.5 rounded cursor-pointer ${
                testSource === 'procedural' ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Hangar
            </button>
          </div>
        )}

        {/* Hide redundant dock action buttons when floating touch controls already show them */}
        {!touchControlsOn && (
          <>
            <div className="w-px h-4 bg-zinc-800 mx-0.5 shrink-0" />

            {hasTailRotor && (
              <button
                type="button"
                onClick={onToggleTailRotorOut}
                className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  tailRotorOut
                    ? 'bg-rose-600 border-rose-400 text-white font-semibold'
                    : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                }`}
                title="Disable or restore tail rotor [X]"
              >
                <Flame className="w-3.5 h-3.5" />
                <span>{tailRotorOut ? 'Repair Tail' : 'Tail Out'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleDoors}
              className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                doorsOpen
                  ? 'bg-amber-400 border-amber-300 text-zinc-950 font-semibold'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:bg-zinc-800'
              }`}
              title="Open or close canopy, doors, and flaps [O]"
            >
              <DoorOpen className="w-3.5 h-3.5" />
              <span>Doors</span>
            </button>

            <button
              type="button"
              onClick={onFireSlug}
              className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              title="Fire kinetic slug at breakaway parts [F]"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Fire</span>
            </button>

            <button
              type="button"
              onClick={onResetPad}
              className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              title="Reset craft to launch pad [R]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </>
        )}

        {onToggleTouchControls && (
          <button
            type="button"
            onClick={onToggleTouchControls}
            aria-pressed={touchControlsOn}
            className={`touch-target inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              touchControlsOn
                ? 'bg-amber-400/15 border-amber-400/50 text-amber-200 font-medium'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
            title="Toggle dual-thumb touch flight controls"
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            <span>Touch</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 font-mono tabular-nums text-zinc-200 shrink-0 pl-2 border-l border-zinc-800/80">
        <span
          ref={telemetryRef}
          className={`inline-block ${touchControlsOn ? 'max-w-[54vw]' : 'max-w-[40vw]'} sm:max-w-none truncate whitespace-nowrap text-[10.5px] text-zinc-200 tabular-nums`}
        />
        {!touchControlsOn && (
          <button
            type="button"
            aria-label={dockCollapsed ? 'Show keyboard controls' : 'Hide keyboard controls'}
            onClick={onToggleDock}
            className="hidden sm:inline-flex touch-target items-center justify-center p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>
    </div>

    {!dockCollapsed && !touchControlsOn && (
      <div className="hidden sm:flex min-h-9 py-1 px-2.5 border-t border-zinc-800/60 items-center gap-3 overflow-x-auto no-scrollbar text-zinc-400">
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200">Space</kbd> Climb / Throttle
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-amber-300">Shift</kbd> Boost
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200">WASD</kbd> Pitch &amp; Roll
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200">Q / E</kbd> Yaw
          </span>
          <span className="text-zinc-700">·</span>
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200">C</kbd> Brake / Descend
          </span>
        </div>
      </div>
    )}
  </div>
);

export default TestPadDock;
