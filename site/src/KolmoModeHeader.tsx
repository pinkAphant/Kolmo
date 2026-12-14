import React, { useEffect } from "react";
import { SITE_MODES, type TemplateId } from "./modeState.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onOpenMenu: () => void;
}

/**
 * Unified, zero-blur top navigation shell shared across all live Kolmo experiences.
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
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 5h4v5.5L13.5 5H19l-6.4 6.7L19.5 19h-5.3l-4.7-5.3L8 15.2V19H4V5Z"
              fill="currentColor"
            />
          </svg>
          <span>KOLMO</span>
        </button>

        <span aria-hidden="true" className="kolmo-pill-sep" />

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
      </nav>
    </div>
  );
}
