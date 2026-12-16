import { Download } from 'lucide-react';
import type { HouseWorkspace } from '../types/houseSchema';
import { useHouseStore, useShallow } from '../engine/houseStore';

const TABS: ReadonlyArray<{ id: HouseWorkspace; label: string }> = [
  { id: 'build', label: 'Build' },
  { id: 'import', label: 'Import' },
  { id: 'settlement', label: 'Settlement' },
  { id: 'walk', label: 'Walk' },
];

export function HouseHeader({ onExportGlb }: { onExportGlb: () => void }) {
  const { workspace, statusMessage, setWorkspace } = useHouseStore(
    useShallow((s) => ({
      workspace: s.workspace,
      statusMessage: s.statusMessage,
      setWorkspace: s.setWorkspace,
    })),
  );

  return (
    <header className="h-10 shrink-0 flex items-center justify-between gap-3 px-3 bg-zinc-950 border-b border-white/[0.08] z-30 text-xs ui-chrome overflow-x-auto">
      <div className="flex items-center gap-5 shrink-0">
        <h1 className="text-xs font-semibold tracking-tight text-zinc-100 whitespace-nowrap m-0">
          C12 House
        </h1>

        <nav aria-label="Primary" className="flex items-center gap-4">
          {TABS.map((tab) => {
            const active = workspace === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setWorkspace(tab.id)}
                className={`py-1 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'text-zinc-100 underline decoration-zinc-100 decoration-2 underline-offset-8 font-medium'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {statusMessage && (
          <span role="status" aria-live="polite" className="hidden md:inline text-[11px] text-zinc-400 truncate max-w-[260px]">
            {statusMessage}
          </span>
        )}
        <button
          type="button"
          onClick={onExportGlb}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 font-semibold cursor-pointer whitespace-nowrap transition-colors"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Export .glb</span>
        </button>
      </div>
    </header>
  );
}
