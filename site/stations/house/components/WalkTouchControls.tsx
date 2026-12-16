import React, { useState } from 'react';
import { Joystick, VirtualButton } from '@pinkaphant/ecctrl/input';

const relative: React.CSSProperties = {
  position: 'relative',
  left: 'auto',
  right: 'auto',
  bottom: 'auto',
  top: 'auto',
};

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
}

export function WalkTouchControls({ onActuate }: { onActuate: () => void }) {
  const [visible] = useState(() => detectTouchDevice());
  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-20 pointer-events-none select-none">
      <div className="pointer-events-auto fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))]">
        <Joystick joystickWrapperStyle={relative} />
      </div>

      <div className="pointer-events-auto fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))] flex gap-1.5 items-center">
        <VirtualButton id="run" label="Sprint" buttonWrapperStyle={relative} />
        <VirtualButton id="jump" label="Jump" buttonWrapperStyle={relative} />
        <button
          type="button"
          onClick={onActuate}
          className="w-[60px] h-[60px] rounded-full bg-zinc-950/80 border border-white/20 text-[11px] font-semibold text-zinc-100 active:scale-95 cursor-pointer"
        >
          Use
        </button>
      </div>
    </div>
  );
}
