import React, { useEffect } from "react";
import { SITE_MODES, type TemplateId } from "./modeState.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onOpenMenu: () => void;
}

/**
 * Gameplay menu trigger & desktop world switcher.
 * On phones (`< 768px`), collapses to a single compact top-left menu pill (`☰ KOLMO`)
 * so the top-center and top-right remain 100% clear for gameplay sightlines and touch icons.
 */
export function KolmoModeHeader({
  activeView,
  onSelectView,
  onOpenMenu,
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
            window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", { detail: { tab: "catalog" } }));
          }}
          aria-label="Open Studio & Compilers"
          className="kolmo-pill-tab"
        >
          Studio
        </button>

        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            window.dispatchEvent(new CustomEvent("kolmo:open-gate"));
          }}
          aria-label="Open Asset Importer Gate"
          className="kolmo-pill-tab"
          style={{ color: "#7dd3fc", fontWeight: 650 }}
        >
          Import .glb
        </button>
      </nav>
    </div>
  );
}
