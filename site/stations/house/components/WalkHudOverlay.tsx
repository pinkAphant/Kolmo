import { useHouseStore, useShallow } from '../engine/houseStore';

export function WalkHudOverlay() {
  const { doorsOpen, physicsDebug, pilotKind, toggleDoorsOpen, togglePhysicsDebug, setPilotKind } =
    useHouseStore(
      useShallow((s) => ({
        doorsOpen: s.doorsOpen,
        physicsDebug: s.physicsDebug,
        pilotKind: s.pilotKind,
        toggleDoorsOpen: s.toggleDoorsOpen,
        togglePhysicsDebug: s.togglePhysicsDebug,
        setPilotKind: s.setPilotKind,
      })),
    );

  return (
    <div className="fixed top-12 left-3 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950/92 border border-white/10 text-[11px] text-zinc-200 ui-chrome shadow-lg">
      <button
        type="button"
        aria-pressed={doorsOpen}
        onClick={toggleDoorsOpen}
        className="px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] cursor-pointer"
      >
        {doorsOpen ? 'Close joints (O)' : 'Open joints (O)'}
      </button>
      <button
        type="button"
        aria-pressed={physicsDebug}
        onClick={togglePhysicsDebug}
        className={`px-2.5 py-1 rounded cursor-pointer ${
          physicsDebug ? 'bg-zinc-100 text-zinc-950 font-medium' : 'bg-white/[0.06] hover:bg-white/[0.12]'
        }`}
      >
        Colliders
      </button>
      <button
        type="button"
        aria-label={`Switch pilot character (currently ${pilotKind})`}
        onClick={() => setPilotKind(pilotKind === 'male' ? 'female' : 'male')}
        className="px-2.5 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] capitalize cursor-pointer"
      >
        {pilotKind}
      </button>
      <span className="hidden sm:inline text-zinc-400 pl-1">
        WASD · Space · Click doors/panels
      </span>
    </div>
  );
}
