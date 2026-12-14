import React, { useEffect } from "react";
import { SITE_MODES, type TemplateId } from "./modeState.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

/**
 * Gameplay menu trigger & desktop world switcher.
 * On phones (`< 768px`), keeps top-left compact (`☰ Kolmo | .glb`) so the top-center
 * and top-right utility squircles never collide on 375px–430px portrait screens.
 */
export function KolmoModeHeader({
  activeView,
  onSelectView,
  onOpenMenu,
  onOpenStudio,
}: KolmoModeHeaderProps): React.JSX.Element {
  useEffect(() => {
    document.documentElement.style.setProperty("--kolmo-header-offset", "44px");
    return () => {
      document.documentElement.style.setProperty("--kolmo-header-offset", "0px");
    };
  }, []);

  return (
    <div className="kolmo-mode-header">
      <nav aria-label="Kolmo modes" className="kolmo-mode-pill">
        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            onOpenMenu();
          }}
          aria-label="Open Kolmo Menu"
          className="kolmo-pill-brand"
        >
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M3 5.25h14M3 10h10M3 14.75h14"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </svg>
          <span>Kolmo</span>
        </button>

        <span aria-hidden="true" className="kolmo-pill-sep kolmo-header-tabs-desktop" />

        <div className="kolmo-header-tabs-desktop">
          {SITE_MODES.map((m) => {
            const active = activeView === m.id;
            return (
              <button
                key={m.id}
                type="button"
                tabIndex={-1}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (!active) onSelectView(m.id);
                }}
                className="kolmo-pill-tab"
              >
                {m.shortLabel}
              </button>
            );
          })}
        </div>

        <span aria-hidden="true" className="kolmo-pill-sep" />

        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            onOpenStudio("catalog");
          }}
          aria-label="Open Studio & Compilers"
          className="kolmo-pill-tab kolmo-header-studio-btn"
        >
          Studio
        </button>

        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            onOpenStudio("import");
          }}
          aria-label="Open Asset Importer Gate"
          className="kolmo-pill-tab kolmo-pill-gate"
        >
          <span className="kolmo-gate-label-full">Import .glb</span>
          <span className="kolmo-gate-label-short">.glb</span>
        </button>
      </nav>
    </div>
  );
}
