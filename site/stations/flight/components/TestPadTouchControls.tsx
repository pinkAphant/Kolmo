import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, DoorOpen, Flame, RotateCcw, Zap } from 'lucide-react';
import { resetTouchFlightInput, touchFlightInput, type StickAxis } from '../engine/flightControls';
import type { FlightEnvironmentMode } from '../engine/vehicleSpecs';

export interface TestPadTouchControlsProps {
  envMode: FlightEnvironmentMode;
  hasTailRotor: boolean;
  tailRotorOut: boolean;
  doorsOpen: boolean;
  onToggleTailRotorOut: () => void;
  onToggleDoors: () => void;
  onFireSlug: () => void;
  onResetPad: () => void;
}

interface ThumbStickProps {
  side: 'left' | 'right';
  targetAxis: StickAxis;
  topLabel: string;
  bottomLabel: string;
  sideLabel: string;
  ariaLabel: string;
}

const ThumbStick: React.FC<ThumbStickProps> = ({
  side,
  targetAxis,
  topLabel,
  bottomLabel,
  sideLabel,
  ariaLabel,
}) => {
  const padRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const pointerIdRef = useRef<number | null>(null);
  const [engaged, setEngaged] = useState(false);

  const updateStick = (clientX: number, clientY: number) => {
    const pad = padRef.current;
    const knob = knobRef.current;
    if (!pad || !knob) return;
    const rect = pad.getBoundingClientRect();
    const maxR = Math.max(24, rect.width * 0.34);
    const dx = clientX - (rect.left + rect.width * 0.5);
    const dy = clientY - (rect.top + rect.height * 0.5);
    const dist = Math.hypot(dx, dy);
    const scale = dist > maxR ? maxR / dist : 1;
    const clampedX = dx * scale;
    const clampedY = dy * scale;

    targetAxis.x = clampedX / maxR;
    targetAxis.y = -clampedY / maxR; // screen-up => +1
    knob.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0)`;
  };

  const releaseStick = () => {
    pointerIdRef.current = null;
    targetAxis.x = 0;
    targetAxis.y = 0;
    setEngaged(false);
    if (knobRef.current) {
      knobRef.current.style.transform = 'translate3d(0px, 0px, 0)';
    }
  };

  useEffect(() => () => {
    targetAxis.x = 0;
    targetAxis.y = 0;
  }, [targetAxis]);

  return (
    <div
      ref={padRef}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={-1}
      aria-valuemax={1}
      aria-valuenow={0}
      data-touch-stick={side}
      onPointerDown={(e) => {
        if (pointerIdRef.current !== null) return;
        e.preventDefault();
        e.stopPropagation();
        pointerIdRef.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        setEngaged(true);
        updateStick(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        updateStick(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        releaseStick();
      }}
      onPointerCancel={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        releaseStick();
      }}
      onLostPointerCapture={() => {
        if (pointerIdRef.current !== null) releaseStick();
      }}
      className={`pointer-events-auto relative w-28 h-28 sm:w-32 sm:h-32 rounded-full border backdrop-blur-md flex items-center justify-center touch-none select-none transition-colors ${
        engaged
          ? 'bg-zinc-950/75 border-amber-400/70'
          : 'bg-zinc-950/55 border-white/15'
      }`}
    >
      {/* Subtle etched crosshairs */}
      <div className="pointer-events-none absolute inset-4 rounded-full border border-white/8" />
      <div className="pointer-events-none absolute left-3 right-3 top-1/2 h-px bg-white/8" />
      <div className="pointer-events-none absolute top-3 bottom-3 left-1/2 w-px bg-white/8" />

      {/* Axis labels */}
      <span className="pointer-events-none absolute top-1.5 text-[9px] font-medium tracking-wider uppercase text-zinc-400">
        {topLabel}
      </span>
      <span className="pointer-events-none absolute bottom-1.5 text-[9px] font-medium tracking-wider uppercase text-zinc-500">
        {bottomLabel}
      </span>
      <span className="pointer-events-none absolute right-2 text-[8px] font-medium tracking-wider uppercase text-zinc-500">
        {sideLabel}
      </span>

      {/* Thumb puck */}
      <div
        ref={knobRef}
        className={`pointer-events-none w-11 h-11 rounded-full border shadow-lg flex items-center justify-center transition-colors ${
          engaged
            ? 'bg-amber-400 border-amber-200'
            : 'bg-zinc-800/90 border-white/25'
        }`}
      >
        <span className={`w-2 h-2 rounded-full ${engaged ? 'bg-zinc-950' : 'bg-zinc-400'}`} />
      </div>
    </div>
  );
};

const triggerBtn =
  'pointer-events-auto min-w-[44px] min-h-[44px] px-2.5 rounded-lg border backdrop-blur-md text-[11px] font-medium flex items-center justify-center gap-1 select-none touch-none active:scale-95 cursor-pointer transition-colors';

export const TestPadTouchControls: React.FC<TestPadTouchControlsProps> = ({
  envMode,
  hasTailRotor,
  tailRotorOut,
  doorsOpen,
  onToggleTailRotorOut,
  onToggleDoors,
  onFireSlug,
  onResetPad,
}) => {
  const [boosting, setBoosting] = useState(false);
  const boostPointerRef = useRef<number | null>(null);

  useEffect(() => () => {
    resetTouchFlightInput();
  }, []);

  const setBoostState = (active: boolean) => {
    touchFlightInput.boost = active;
    setBoosting(active);
  };

  return (
    <div className="absolute inset-0 z-10 pointer-events-none select-none">
      {/* Top-right compact touch trigger rail */}
      <div className="absolute top-[max(0.625rem,env(safe-area-inset-top))] right-[max(0.625rem,env(safe-area-inset-right))] flex items-center gap-1.5">
        <button
          type="button"
          aria-label="Hold to boost"
          data-touch-boost="true"
          onPointerDown={(e) => {
            if (boostPointerRef.current !== null) return;
            e.preventDefault();
            e.stopPropagation();
            boostPointerRef.current = e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
            setBoostState(true);
          }}
          onPointerUp={(e) => {
            if (boostPointerRef.current !== e.pointerId) return;
            e.preventDefault();
            e.stopPropagation();
            boostPointerRef.current = null;
            setBoostState(false);
          }}
          onPointerCancel={() => {
            boostPointerRef.current = null;
            setBoostState(false);
          }}
          onLostPointerCapture={() => {
            boostPointerRef.current = null;
            setBoostState(false);
          }}
          className={`${triggerBtn} ${
            boosting
              ? 'bg-amber-400 border-amber-200 text-zinc-950 font-semibold'
              : 'bg-zinc-950/75 border-white/15 text-zinc-100'
          }`}
        >
          <Zap className="w-3.5 h-3.5" />
          <span>Boost</span>
        </button>

        <button
          type="button"
          aria-label="Fire kinetic slug"
          onClick={onFireSlug}
          className={`${triggerBtn} bg-zinc-950/75 border-white/15 text-zinc-100`}
        >
          <Crosshair className="w-3.5 h-3.5" />
          <span className="hidden xs:inline">Fire</span>
        </button>

        <button
          type="button"
          aria-label={doorsOpen ? 'Close doors and flaps' : 'Open doors and flaps'}
          onClick={onToggleDoors}
          className={`${triggerBtn} ${
            doorsOpen
              ? 'bg-amber-400 border-amber-200 text-zinc-950 font-semibold'
              : 'bg-zinc-950/75 border-white/15 text-zinc-100'
          }`}
        >
          <DoorOpen className="w-3.5 h-3.5" />
        </button>

        {hasTailRotor && (
          <button
            type="button"
            aria-label={tailRotorOut ? 'Repair tail rotor' : 'Disable tail rotor'}
            onClick={onToggleTailRotorOut}
            className={`${triggerBtn} ${
              tailRotorOut
                ? 'bg-rose-600 border-rose-400 text-white font-semibold'
                : 'bg-zinc-950/75 border-white/15 text-zinc-200'
            }`}
          >
            <Flame className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          aria-label="Reset craft position"
          onClick={onResetPad}
          className={`${triggerBtn} bg-zinc-950/75 border-white/15 text-zinc-200`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Bottom-left Mode-2 Left Stick: Throttle / Climb & Yaw */}
      <div className="absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))]">
        <ThumbStick
          side="left"
          targetAxis={touchFlightInput.left}
          topLabel={envMode === '0g-vacuum' ? 'Up' : 'Climb'}
          bottomLabel={envMode === '0g-vacuum' ? 'Down' : 'Desc'}
          sideLabel="Yaw"
          ariaLabel="Throttle and yaw thumbstick"
        />
      </div>

      {/* Bottom-right Mode-2 Right Stick: Pitch / Forward & Roll / Strafe */}
      <div className="absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))]">
        <ThumbStick
          side="right"
          targetAxis={touchFlightInput.right}
          topLabel={envMode === '0g-vacuum' ? 'Fwd' : 'Pitch'}
          bottomLabel="Back"
          sideLabel="Roll"
          ariaLabel="Pitch and roll thumbstick"
        />
      </div>
    </div>
  );
};
