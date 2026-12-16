import { lazy, Suspense, useRef } from 'react';
import * as THREE from 'three';
import { Viewport3D } from './components/Viewport3D';
import { ControlPanel } from './components/ControlPanel';
import { useMeleeStore } from './store/useMeleeStore';

const FpsSmashArena = lazy(() =>
  import('./components/FpsSmashArena').then((module) => ({ default: module.FpsSmashArena })),
);

export function App() {
  const exportGroupRef = useRef<THREE.Group | null>(null);
  const workspaceMode = useMeleeStore((s) => s.workspaceMode);

  if (workspaceMode === 'fps') {
    return (
      <Suspense
        fallback={
          <div className="flex h-screen w-screen items-center justify-center bg-[#060b16] font-mono text-xs text-cyan-300">
            Loading FPS Smash Yard…
          </div>
        }
      >
        <FpsSmashArena />
      </Suspense>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#050810] text-slate-100">
      <main className="relative min-w-0 flex-1">
        <Viewport3D exportGroupRef={exportGroupRef} />
        <div className="pointer-events-none absolute left-3 top-3 rounded border border-slate-800/90 bg-[#0c1220]/90 px-3 py-2 font-mono text-[10px] tracking-wide text-slate-400 shadow-xl backdrop-blur-md">
          <div className="mb-1 text-[9px] font-bold uppercase tracking-[0.2em] text-slate-500">KHR melee convention · SI meters</div>
          <span className="font-bold text-amber-300">+Y</span> tip / working end ·{' '}
          <span className="font-bold text-amber-300">−Y</span> grip<br />
          <span className="font-bold text-cyan-300">+Z</span> edge / forward bias ·{' '}
          <span className="font-bold text-slate-200">0,0,0</span> primary palm
        </div>
        <div className="pointer-events-none absolute bottom-3 left-3 font-mono text-[9px] uppercase tracking-[0.18em] text-slate-600">
          Kolmogorov assembly · flat shaded · R3F
        </div>
      </main>
      <ControlPanel exportGroupRef={exportGroupRef} />
    </div>
  );
}

export default App;
